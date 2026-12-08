'use strict';
// Finds where someone is speaking, with the Silero VAD model (MIT licence).
// The model runs on this computer. Nothing is sent anywhere.
const path = require('node:path');

const RATE = 16000;
const WINDOW = 512;   // 32 ms
const CONTEXT = 64;

function modelPath() {
  return path.join(__dirname, '..', '..', 'models', 'silero_vad.onnx').replace('app.asar', 'app.asar.unpacked');
}

// samples: Float32Array, mono, 16 kHz. Returns one speech chance (0 to 1) per 32 ms.
async function speechChances(samples, { onProgress, signal } = {}) {
  const ort = require('onnxruntime-node');
  const session = await ort.InferenceSession.create(modelPath());
  const sr = new ort.Tensor('int64', BigInt64Array.from([BigInt(RATE)]), []);
  let state = new ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
  const frames = Math.floor(samples.length / WINDOW);
  const out = new Float32Array(frames);
  const buf = new Float32Array(CONTEXT + WINDOW);
  for (let i = 0; i < frames; i++) {
    if (signal && signal.aborted) throw new Error('stopped');
    const start = i * WINDOW;
    if (start >= CONTEXT) buf.set(samples.subarray(start - CONTEXT, start), 0); else buf.fill(0, 0, CONTEXT);
    buf.set(samples.subarray(start, start + WINDOW), CONTEXT);
    const res = await session.run({ input: new ort.Tensor('float32', buf, [1, CONTEXT + WINDOW]), state, sr });
    out[i] = res.output.data[0];
    state = res.stateN;
    if (onProgress && i % 500 === 0) onProgress(i / frames);
  }
  return out;
}

// Turns the chances into stretches of speech, in seconds.
function speechStretches(chances, { on = 0.5, off = 0.35, minSilence = 0.12, minSpeech = 0.09, padBefore = 0.06, padAfter = 0.12, total } = {}) {
  const frame = WINDOW / RATE;
  const raw = [];
  let start = null;
  let quiet = 0;
  for (let i = 0; i < chances.length; i++) {
    const p = chances[i];
    if (start === null) { if (p >= on) { start = i; quiet = 0; } continue; }
    if (p < off) {
      quiet++;
      if (quiet * frame >= minSilence) { raw.push([start * frame, (i - quiet + 1) * frame]); start = null; }
    } else quiet = 0;
  }
  if (start !== null) raw.push([start * frame, chances.length * frame]);
  const end = total === undefined ? chances.length * frame : total;
  const out = [];
  for (const [a, b] of raw) {
    if (b - a < minSpeech) continue;
    const s = Math.max(0, a - padBefore);
    const e = Math.min(end, b + padAfter);
    if (out.length && s <= out[out.length - 1][1]) out[out.length - 1][1] = e;
    else out.push([s, e]);
  }
  return out;
}

module.exports = { speechChances, speechStretches, RATE, WINDOW };
