'use strict';
// Every test file here is made up on the spot with ffmpeg. No real videos are used.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ffmpegPath } = require('../src/engine/ffmpeg');
const { presubmitCheck } = require('../src/engine/presubmit');
const { balanceCheck, compareTracks } = require('../src/engine/balance');
const { loudnessParser, perSecond } = require('../src/engine/loudness');
const { stretches } = require('../src/engine/verdicts');
const { timecode, range } = require('../src/engine/format');

const tmp = path.join(__dirname, 'tmp');
const f = (name) => path.join(tmp, name);
function make(name, args) {
  if (fs.existsSync(f(name))) return;
  execFileSync(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', ...args, f(name)]);
}
const lavfi = (g) => ['-f', 'lavfi', '-i', g];
const h264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest'];

test.before(() => {
  fs.mkdirSync(tmp, { recursive: true });
  make('good.mp4', [...lavfi('testsrc2=s=1920x1080:r=30:d=12'), ...lavfi('anoisesrc=c=pink:d=12:seed=1,volume=1.2dB,aformat=channel_layouts=stereo'), ...h264]);
  make('bad.mp4', [...lavfi("testsrc2=s=1280x720:r=25:d=20,drawbox=enable='between(t,5,8)':color=black:t=fill"), ...lavfi("sine=f=300:d=20,volume='if(between(t,10,14),0,1)':eval=frame,pan=stereo|c0=c0|c1=0*c0"), ...h264]);
  make('noaudio.mp4', [...lavfi('testsrc2=s=1920x1080:r=30:d=4'), '-c:v', 'libx264', '-preset', 'ultrafast']);
  make('vo.wav', [...lavfi("anoisesrc=c=pink:d=40:seed=1,highpass=200,lowpass=3000,volume='if(between(t,20,25),0,1)':eval=frame,volume=-8dB"), '-ac', '2']);
  make('music.wav', [...lavfi("sine=f=110:d=40,volume='if(between(t,10,16),0.5,0.03)':eval=frame"), '-ac', '2']);
  make('music_ok.wav', [...lavfi('sine=f=110:d=40,volume=0.02'), '-ac', '2']);
  make('clips.wav', [...lavfi("anoisesrc=c=white:d=40:seed=2,volume='if(between(t,21,24),0.9,0)':eval=frame"), '-ac', '2']);
  make('loud.wav', [...lavfi('anoisesrc=c=pink:d=10:seed=3,volume=12dB'), '-ac', '2']);
});

const titles = (r, level) => r.findings.filter((x) => !level || x.level === level).map((x) => x.title).join(' | ');

test('timecodes read like a clock', () => {
  assert.equal(timecode(192.4), '03:12');
  assert.equal(timecode(3792), '1:03:12');
  assert.equal(range(10, 14), '00:10 to 00:14');
  assert.equal(range(10, 10.4), '00:10');
});

test('a clean 1080p 30 fps video passes', async () => {
  const r = await presubmitCheck(f('good.mp4'));
  assert.equal(r.result, 'ok', titles(r));
  assert.match(titles(r, 'ok'), /Size is 1920x1080/);
  assert.match(titles(r, 'ok'), /Overall loudness is good/);
});

test('a broken video gets every problem named', async () => {
  const r = await presubmitCheck(f('bad.mp4'));
  assert.equal(r.result, 'fail');
  const all = titles(r);
  assert.match(all, /Wrong size: 1280x720/);
  assert.match(all, /Wrong frame rate: 25 fps/);
  assert.match(all, /only on the left side/);
  assert.match(all, /Silence at 00:10 to 00:14/);
  assert.match(all, /Black frames at 00:05 to 00:08/);
  assert.match(all, /Too quiet overall/);
});

test('a video with no sound fails', async () => {
  const r = await presubmitCheck(f('noaudio.mp4'));
  assert.equal(r.result, 'fail');
  assert.match(titles(r, 'fail'), /No sound/);
});

test('the expected size and frame rate can be changed', async () => {
  const r = await presubmitCheck(f('bad.mp4'), { width: 1280, height: 720, fps: 25 });
  assert.doesNotMatch(titles(r), /Wrong size|Wrong frame rate/);
});

test('music over the voice and a clip spike are found, with a fix', async () => {
  const r = await balanceCheck({ voice: f('vo.wav'), music: f('music.wav'), clips: f('clips.wav') });
  const music = r.findings.find((x) => /Music drowns the voice/.test(x.title));
  assert.ok(music, titles(r));
  const m = music.title.match(/at (\d\d):(\d\d) to (\d\d):(\d\d)/);
  assert.ok(Math.abs(Number(m[2]) - 10) <= 2 && Math.abs(Number(m[4]) - 16) <= 2, music.title);
  assert.match(music.detail, /Drop the music about \d+ dB/);
  const clip = r.findings.find((x) => /Clip spikes/.test(x.title));
  assert.ok(clip, titles(r));
  assert.match(clip.title, /00:2[0-2] to 00:2[3-5]/);
  assert.equal(r.findings.filter((x) => x.level === 'warn').length, 2, titles(r));
});

test('quiet music under the voice passes', async () => {
  const r = await balanceCheck({ voice: f('vo.wav'), music: f('music_ok.wav') });
  assert.equal(r.result, 'ok', titles(r));
});

test('a mix that is too loud and clips is flagged', async () => {
  const r = await balanceCheck({ mix: f('loud.wav') });
  assert.match(titles(r), /Too loud overall/);
  assert.match(titles(r, 'fail'), /The sound clips/);
});

test('the loudness reader copes with silence and odd values', () => {
  const p = loudnessParser();
  p.line('[Parsed_ebur128_0 @ 0x1] t: 0.4        TARGET:-23 LUFS    M: -inf S:-120.7     I: -70.0 LUFS       LRA:   0.0 LU  FTPK: -inf -inf dBFS  TPK: -inf -inf dBFS');
  p.line('[Parsed_ebur128_0 @ 0x1] t: 1          TARGET:-23 LUFS    M: -20.1 S: -22.5     I: -20.1 LUFS       LRA:   0.0 LU');
  p.line('[Parsed_ebur128_0 @ 0x1] Summary:');
  p.line('    I:         -20.1 LUFS');
  p.line('    LRA:         1.2 LU');
  p.line('    Peak:       -3.4 dBFS');
  const r = p.done();
  assert.equal(r.series.length, 2);
  assert.equal(r.series[0].m, -120);
  assert.equal(r.integrated, -20.1);
  assert.equal(r.truePeak, -3.4);
  assert.equal(perSecond(r.series).length, 2);
});

test('short blips are ignored and near neighbours are joined', () => {
  const s = stretches([{ t: 5, value: 1 }, { t: 30, value: 1 }, { t: 31, value: 1 }, { t: 34, value: 1 }], { joinSeconds: 2, minSeconds: 2 });
  assert.deepEqual(s.map((x) => [x.start, x.end]), [[30, 34]]);
});

test('a voice file with no voice says so', () => {
  const quiet = Array.from({ length: 10 }, (_, t) => ({ t, m: -120, s: -120 }));
  const r = compareTracks(quiet, quiet, 'music');
  assert.match(r.findings[0].title, /No voice found/);
});
