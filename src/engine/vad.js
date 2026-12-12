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

// sound: mono, 16 kHz. One Float32Array, or a stream of them for a long file.
// Returns one speech chance (0 to 1) per 32 ms. onSeconds gets how far it has read.
async function speechChances(sound, { onSeconds, signal } = {}) {
  const ort = require('onnxruntime-node');
  const session = await ort.InferenceSession.create(modelPath());
  const sr = new ort.Tensor('int64', BigInt64Array.from([BigInt(RATE)]), []);
  let state = new ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
  const out = [];
  const buf = new Float32Array(CONTEXT + WINDOW); // the end of the last window, then this one
  let filled = 0;
  for await (const piece of sound instanceof Float32Array ? [sound] : sound) {
    let at = 0;
    while (at < piece.length) {
      const n = Math.min(WINDOW - filled, piece.length - at);
      buf.set(piece.subarray(at, at + n), CONTEXT + filled);
      at += n; filled += n;
      if (filled < WINDOW) break;
      if (signal && signal.aborted) throw new Error('stopped');
      const res = await session.run({ input: new ort.Tensor('float32', buf, [1, CONTEXT + WINDOW]), state, sr });
      out.push(res.output.data[0]);
      state = res.stateN;
      buf.copyWithin(0, WINDOW, WINDOW + CONTEXT);
      filled = 0;
      if (onSeconds && out.length % 500 === 0) onSeconds(out.length * WINDOW / RATE);
    }
  }
  return Float32Array.from(out);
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
