'use strict';
// The render check on made-up videos with made-up faults.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ffmpegPath } = require('../src/engine/ffmpeg');
const { presubmitCheck } = require('../src/engine/presubmit');
const { typeFromName, specFindings, brokenFindings } = require('../src/engine/render');
const specs = require('../src/engine/export-spec');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccc-render-'));
const at = (n) => path.join(dir, n);
const ff = (...a) => execFileSync(ffmpegPath(), ['-loglevel', 'error', '-y', ...a]);
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const titles = (r) => r.findings.map((f) => `${f.level}: ${f.title}`);

// A wandering tone over noise, different at every moment, like talk and music.
const VOICE = "aevalsrc='0.3*sin(2*PI*t*(400+200*sin(t*1.7)+90*sin(t*4.3)))+0.2*sin(2*PI*t*(900+300*sin(t*0.9)))+0.1*(random(0)-0.5)':s=48000:d=60";

test.before(() => {
  ff('-f', 'lavfi', '-i', VOICE, '-ac', '2', at('voice.wav'));
  // 10 to 15 s is pasted in again at 40 s.
  ff('-i', at('voice.wav'), '-filter_complex', '[0]asplit=3[a][b][c];[a]atrim=0:40[x];[b]atrim=10:15.013,asetpts=PTS-STARTPTS[y];[c]atrim=45:60,asetpts=PTS-STARTPTS[z];[x][y][z]concat=n=3:v=0:a=1', at('twice.wav'));
  const video = ['-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest'];
  // Frozen with no sound at 20 to 21 s. Only frozen at 30 to 31 s. Only silent at 50 s.
  ff('-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30:d=60', '-i', at('twice.wav'), '-filter_complex',
    "[0:v]split=3[p][q][r];[p]trim=0:20,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=1[v1];[q]trim=21:30,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=1[v2];[r]trim=31:60,setpts=PTS-STARTPTS[v3];[v1][v2][v3]concat=n=3[v];[1:a]volume='if(between(t,20,21)+between(t,50,50.5),0,1)':eval=frame[a]",
    '-map', '[v]', '-map', '[a]', ...video, at('JarToon 258 v2.mp4'));
});

test('the file name says what kind of video it is', () => {
  for (const [n, t] of [['JarToon 258 v2.mp4', 'jar'], ['SuperJar 3.mp4', 'jar'], ['jargames_36.mp4', 'jar'], ['Scribbl 214.mp4', 'cartoon'], ['NVAS 237 final.mp4', 'cartoon'], ['Ex Cop X41.mp4', 'bodycam'], ['Redtree Hilyard.mp4', 'bodycam'], ['final v3.mp4', null], ['Scribbl vs JarToon.mp4', null]]) assert.equal(typeFromName(n), t, n);
});

test('finds a broken render spot and a repeated stretch, and lets a held picture be', async () => {
  const r = await presubmitCheck(at('JarToon 258 v2.mp4'), { type: 'auto' });
  const t = titles(r);
  const all = t.join('\n');
  assert.ok(t.includes('info: Checked as a Jar video'));
  assert.match(all, /fail: The render looks broken at 00:20/);
  assert.equal(t.filter((x) => /render looks broken/.test(x)).length, 1);
  assert.match(all, /info: The sound drops out completely once/);
  assert.equal(t.filter((x) => /plays twice/.test(x)).length, 1, all);
  assert.match(all, /warn: The same sound plays twice: 00:(09|10) and 00:(39|40)/);
  assert.match(all, /info: A-roll clips were not checked/);
  assert.match(all, /info: Export settings CCC can't judge yet/);
  assert.equal(r.parts.find((p) => p.name === 'Picture').result, 'fail');
});

test('a damaged file is called damaged', async () => {
  const b = fs.readFileSync(at('JarToon 258 v2.mp4'));
  for (let k = 0; k < 40; k++) b.fill(0xa5, Math.floor(b.length * 0.3) + k * 9000, Math.floor(b.length * 0.3) + k * 9000 + 3000);
  fs.writeFileSync(at('hurt.mp4'), b);
  const r = await presubmitCheck(at('hurt.mp4'), { type: 'auto' });
  assert.match(titles(r).join('\n'), /fail: The file is damaged/);
  assert.match(titles(r).join('\n'), /warn: CCC can't tell what kind of video/);
});

test('a spec value is only judged once it is filled in', () => {
  const info = { video: { codec: 'hevc', bitrate: 4e6, duration: 60 }, audio: { codec: 'aac', sampleRate: 48000, bitrate: 128000, duration: 61 } };
  const t = specFindings(info, 'jar');
  assert.deepEqual(t.map((f) => f.level), ['fail', 'warn', 'info']);
  assert.match(t[0].title, /bitrate is too low: 4 Mbps/);
  assert.match(t[2].detail, /video format hevc, sound format aac/);
  const rated = (n) => specFindings({ video: { codec: 'h264', bitrate: n * 1e6 }, audio: null }, 'cartoon')[0].level;
  assert.deepEqual([10, 11.4, 12, 20].map(rated), ['fail', 'warn', 'ok', 'ok']);
  specs.cartoon.videoCodec = 'h264';
  try { assert.match(specFindings(info, 'cartoon')[0].title, /Wrong video format/); } finally { specs.cartoon.videoCodec = null; }
});

test('the very start and end may be still and silent', () => {
  const f = brokenFindings({ held: [{ start: 0, end: 2 }, { start: 95, end: 100 }], dead: [{ start: 0, end: 1 }, { start: 96, end: Infinity }], errors: [], gaps: [], duration: 100 });
  assert.deepEqual(f.map((x) => x.level), ['ok']);
});
