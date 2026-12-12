'use strict';
// VO cleaner tests. The voice is a computer voice made by ffmpeg, with soft
// noise bursts standing in for breaths. No real voice over is used.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ffmpegPath } = require('../src/engine/ffmpeg');
const { cleanVoice, plan, assembleStream, rmsSteps } = require('../src/engine/cleaner');
const { speechStretches, RATE } = require('../src/engine/vad');
const { decode } = require('../src/engine/wav');

const tmp = path.join(__dirname, 'tmp', 'cleaner');
const f = (n) => path.join(tmp, n);
const ff = (args) => execFileSync(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
let hasVoice = false;
try { hasVoice = execFileSync(ffmpegPath(), ['-hide_banner', '-filters']).toString().includes(' flite '); } catch { /* no ffmpeg */ }

const LINES = [
  'We create videos designed for unbeatable clickability.',
  'The detective walked into the room and nobody said a word.',
  'Three weeks later, the case was closed for good.',
  'But that was only the beginning of the story.',
];

// Windows has a voice of its own for when ffmpeg has none.
const winVoice = !hasVoice && process.platform === 'win32';
if (winVoice) hasVoice = true;
function say(text, file) {
  if (!winVoice) return ff(['-f', 'lavfi', '-i', `flite=text='${text}':voice=slt`, '-ar', '48000', '-ac', '1', file]);
  const raw = `${file}.raw.wav`;
  execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.SetOutputToWaveFile('${raw}'); $s.Speak('${text}'); $s.Dispose()`]);
  return ff(['-i', raw, '-ar', '48000', '-ac', '1', file]);
}

test.before(() => {
  if (!hasVoice) return;
  fs.mkdirSync(tmp, { recursive: true });
  LINES.forEach((t, i) => say(t, f(`s${i}.wav`)));
  ff(['-f', 'lavfi', '-i', 'anoisesrc=c=pink:d=0.35:seed=5,highpass=800,lowpass=5000,volume=-30dB,afade=t=in:d=0.1,afade=t=out:st=0.2:d=0.15', '-ar', '48000', '-ac', '1', f('br.wav')]);
  for (const [n, d] of [['q2', 0.2], ['q3', 0.3], ['q18', 1.8]]) ff(['-f', 'lavfi', '-i', `anullsrc=r=48000:cl=mono:d=${d}`, f(`${n}.wav`)]);
  const order = ['q3', 's0', 'q2', 'br', 'q2', 's1', 'q18', 's2', 'q3', 'br', 's3', 'q18'];
  fs.writeFileSync(f('list.txt'), order.map((n) => `file ${n}.wav`).join('\n'));
  ff(['-f', 'concat', '-safe', '0', '-i', f('list.txt'), '-af', 'volume=6dB', f('vo.wav')]);
});

test('the plan leaves short clean gaps alone and shortens long ones', () => {
  const steps = new Float32Array(500).fill(0.0001); // 10 s of near silence
  const speech = [[1, 2], [2.2, 3], [5, 6]];
  for (const [a, b] of speech) for (let i = a * 50; i < b * 50; i++) steps[i] = 0.2;
  const p = plan(speech, steps, 10, 'normal');
  const mid = p.cuts.filter((c) => c.kind === 'gap');
  assert.equal(mid.length, 1, 'only the 2 second gap is touched');
  assert.ok(Math.abs(mid[0].removed - 1.6) < 0.01, `removed ${mid[0].removed}`);
  // every speech stretch is inside one untouched part
  for (const [a, b] of speech) assert.ok(p.parts.some((x) => x.gain === undefined && x.from <= a && x.to >= b), `speech ${a}-${b} kept whole`);
});

test('a breath in a gap is found and turned down', () => {
  const steps = new Float32Array(300).fill(0.0001);
  for (let i = 50; i < 100; i++) steps[i] = 0.2;   // speech 1 to 2 s
  for (let i = 105; i < 120; i++) steps[i] = 0.01; // breath
  for (let i = 125; i < 200; i++) steps[i] = 0.2;  // speech 2.5 to 4 s
  const p = plan([[1, 2], [2.5, 4]], steps, 6, 'normal');
  const c = p.cuts.find((x) => x.kind === 'gap');
  assert.ok(c && c.breath);
  assert.ok(Math.abs(c.removed - 0.25) < 0.01);
});

test('tight removes more than light', () => {
  const steps = new Float32Array(500).fill(0.0001);
  const speech = [[1, 2], [3, 4]];
  const removed = (s) => plan(speech, steps, 10, s).cuts.filter((c) => c.kind === 'gap')[0].removed;
  assert.ok(removed('tight') > removed('normal') && removed('normal') > removed('light'));
});

async function join(data, rate, channels, parts, piece) {
  const got = [];
  async function* stream() { for (let i = 0; i < data.length; i += piece * channels) yield data.subarray(i, i + piece * channels); }
  await assembleStream(stream(), rate, channels, parts, (s) => got.push(...s));
  return got;
}

test('joining parts keeps the samples of untouched parts exactly', async () => {
  const data = Float32Array.from({ length: 3000 }, (_, i) => i / 3000);
  const out = await join(data, 1000, 1, [{ from: 0, to: 1 }, { from: 2, to: 3 }], 3000);
  assert.equal(out.length, 2000 - 8);
  assert.equal(out[500], data[500]);
  assert.equal(out[out.length - 1], data[2999]);
});

test('a long file read in small pieces comes out the same as in one go', async () => {
  const data = Float32Array.from({ length: 24000 }, (_, i) => Math.sin(i / 7) * 0.8);
  const parts = [{ from: 0, to: 1.04 }, { from: 2.5, to: 2.503, gain: 0.5 }, { from: 3, to: 7.31 }, { from: 7.3, to: 7.5, gain: 0.2 }, { from: 8, to: 12 }];
  const whole = await join(data, 1000, 2, parts, 12000);
  for (const piece of [1, 7, 333, 1000]) assert.deepEqual(await join(data, 1000, 2, parts, piece), whole);
});

test('the speech finder gives the same answer in pieces as in one go', async () => {
  const { speechChances } = require('../src/engine/vad');
  const s = Float32Array.from({ length: 16000 }, (_, i) => Math.sin(i * i / 9000) * 0.5);
  async function* bits() { for (let i = 0; i < s.length; i += 777) yield s.subarray(i, i + 777); }
  const whole = await speechChances(s);
  assert.equal(whole.length, 31);
  assert.deepEqual(await speechChances(bits()), whole);
});

test('speech stretches are padded and merged', () => {
  const chances = new Float32Array(100);
  for (let i = 10; i < 30; i++) chances[i] = 0.9;
  for (let i = 32; i < 50; i++) chances[i] = 0.9; // a 64 ms dip is not a pause
  const s = speechStretches(chances, {});
  assert.equal(s.length, 1);
  assert.ok(s[0][0] < 0.32 && s[0][1] > 1.6);
});

test('a real run: gaps shortened, breaths gone, every bit of speech kept', { skip: !hasVoice && 'this ffmpeg has no built-in voice' }, async () => {
  const r = await cleanVoice(f('vo.wav'), { strength: 'normal' });
  assert.ok(r.ok);
  assert.equal(r.result, 'ok', JSON.stringify(r.findings));
  assert.ok(r.before - r.after > 3.5, `only ${r.before - r.after} s removed`);
  assert.ok(Math.abs(r.speechBefore - r.speechAfter) < 0.15, 'same amount of speech before and after');
  const breaths = r.cuts.filter((c) => c.breath).length;
  if (winVoice) assert.ok(breaths >= 2); // the Windows voice trails off with a sound of its own
  else assert.equal(breaths, 2);
  assert.ok(fs.existsSync(r.output));
  // The original is untouched and the breaths are gone from the copy.
  const mono = await decode(r.output, { rate: RATE, channels: 1 });
  const steps = rmsSteps(mono);
  const { speechChances } = require('../src/engine/vad');
  const speech = speechStretches(await speechChances(mono), {});
  let loudestGap = 0;
  for (let i = 0; i < steps.length; i++) {
    const t = i * 0.02;
    if (!speech.some(([a, b]) => t >= a - 0.06 && t <= b + 0.06)) loudestGap = Math.max(loudestGap, steps[i]);
  }
  assert.ok(loudestGap < 0.004, `something is still audible between lines: ${loudestGap}`);
  for (let k = 1; k < speech.length; k++) assert.ok(speech[k][0] - speech[k - 1][1] <= 0.45, 'no long gap left');
});

test('a file with no speech is refused politely', { skip: !hasVoice && 'this ffmpeg has no built-in voice' }, async () => {
  const r = await cleanVoice(f('q18.wav'), {}, {});
  assert.equal(r.ok, false);
  assert.match(r.error, /No speech/);
});
