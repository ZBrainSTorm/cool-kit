'use strict';
// The VO cleaner. Shortens long gaps and takes out breaths.
// It only ever touches the spaces between speech. Speech itself is copied
// across sample for sample, so no word can be cut.
const path = require('node:path');
const { probe } = require('./probe');
const { decode, writeWav24 } = require('./wav');
const { speechChances, speechStretches, RATE } = require('./vad');
const { timecode } = require('./format');

const STRENGTH = {
  light:  { maxGap: 0.60, breathGap: 0.35 },
  normal: { maxGap: 0.40, breathGap: 0.25 },
  tight:  { maxGap: 0.25, breathGap: 0.16 },
};
const EDGE = 0.04;      // seconds of the gap kept untouched next to speech
const FADE = 0.008;     // crossfade at every join
const STEP = 0.02;      // loudness is measured in 20 ms steps

function rmsSteps(mono) {
  const n = Math.floor(RATE * STEP);
  const out = new Float32Array(Math.floor(mono.length / n));
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (let j = i * n; j < (i + 1) * n; j++) sum += mono[j] * mono[j];
    out[i] = Math.sqrt(sum / n);
  }
  return out;
}

const toDb = (x) => (x > 1e-7 ? 20 * Math.log10(x) : -140);

// Pure. Decides what to do with each gap. All times in seconds.
// speech: [[start, end]...], steps: loudness per 20 ms, total: length of the file.
function plan(speech, steps, total, strength = 'normal') {
  const s = STRENGTH[strength] || STRENGTH.normal;
  const inSpeech = new Uint8Array(steps.length);
  for (const [a, b] of speech) for (let i = Math.floor(a / STEP); i < Math.min(steps.length, Math.ceil(b / STEP)); i++) inSpeech[i] = 1;
  const quiet = [];
  for (let i = 0; i < steps.length; i++) if (!inSpeech[i]) quiet.push(steps[i]);
  quiet.sort((a, b) => a - b);
  const floor = quiet.length ? Math.max(quiet[Math.floor(quiet.length * 0.1)], 1e-5) : 1e-5;
  const breathAbove = Math.max(floor * 4, 0.0015); // 12 dB over the room, and never under -56 dB

  const gaps = [];
  let prev = 0;
  const bounds = speech.concat([[total, total]]);
  for (let k = 0; k < bounds.length; k++) {
    const [a, b] = bounds[k];
    if (a - prev > 0.001) gaps.push({ start: prev, end: a, lead: k === 0, tail: k === bounds.length - 1 });
    prev = b;
  }

  const parts = []; // what the cleaned file is made of, in order
  const cuts = [];
  let cursor = 0;
  for (const g of gaps) {
    const len = g.end - g.start;
    const i0 = Math.ceil(g.start / STEP);
    const i1 = Math.floor(g.end / STEP);
    let breath = 0;
    for (let i = i0; i < i1; i++) if (steps[i] > breathAbove) breath++;
    const hasBreath = breath * STEP >= 0.08;
    const limit = g.lead || g.tail ? Math.max(s.maxGap, 0.3) : (hasBreath ? s.breathGap : s.maxGap);
    if (len <= limit && !hasBreath) continue; // short and clean: leave it alone
    const keep = Math.min(len, limit);
    const edge = Math.min(EDGE, keep / 2);
    const fill = keep - 2 * edge;
    // The fill is the quietest stretch found inside the gap ("room tone").
    let best = null;
    if (fill > 0.001) {
      const w = Math.max(1, Math.round(fill / STEP));
      const lo = Math.ceil((g.start + edge) / STEP);
      const hi = Math.floor((g.end - edge) / STEP) - w;
      let sum = 0;
      for (let i = lo; i <= hi; i++) {
        if (i === lo) { sum = 0; for (let j = i; j < i + w; j++) sum += steps[j]; } else sum += steps[i + w - 1] - steps[i - 1];
        if (best === null || sum < best.sum) best = { sum, at: i * STEP, level: sum / w };
      }
    }
    parts.push({ from: cursor, to: g.start + edge });
    if (best) {
      const gain = best.level > floor * 1.5 ? Math.max(0.05, (floor * 1.5) / best.level) : 1;
      parts.push({ from: best.at, to: best.at + fill, gain });
    }
    cursor = g.end - edge;
    cuts.push({ at: g.start, removed: len - keep, breath: hasBreath, kind: g.lead ? 'start' : g.tail ? 'end' : 'gap' });
  }
  parts.push({ from: cursor, to: total });
  return { parts, cuts, floorDb: toDb(floor) };
}

// Builds the cleaned audio from the plan. data is interleaved at any rate.
function assemble(data, rate, channels, parts) {
  const fade = Math.max(1, Math.round(FADE * rate));
  let frames = 0;
  const idx = parts.map((p) => { const a = Math.round(p.from * rate); const b = Math.max(a, Math.round(p.to * rate)); frames += b - a; return [a, b, p.gain === undefined ? 1 : p.gain]; });
  frames -= fade * (idx.length - 1);
  const out = new Float32Array(Math.max(0, frames) * channels);
  let w = 0; // write position, in frames
  idx.forEach(([a, b, gain], n) => {
    const len = b - a;
    const overlap = n === 0 ? 0 : Math.min(fade, len, w);
    w -= overlap;
    for (let i = 0; i < len; i++) {
      const up = i < overlap ? (i + 1) / (overlap + 1) : 1;
      for (let c = 0; c < channels; c++) {
        const v = (data[(a + i) * channels + c] || 0) * gain;
        const o = (w + i) * channels + c;
        if (o >= out.length) continue;
        out[o] = i < overlap ? out[o] * (1 - up) + v * up : v;
      }
    }
    w += len;
  });
  return out.subarray(0, Math.min(out.length, w * channels));
}

function mixDown(data, channels) {
  if (channels === 1) return data;
  const out = new Float32Array(data.length / channels);
  for (let i = 0; i < out.length; i++) { let s = 0; for (let c = 0; c < channels; c++) s += data[i * channels + c]; out[i] = s / channels; }
  return out;
}

function outputPath(file) {
  const p = path.parse(file);
  return path.join(p.dir, `${p.name} - cleaned.wav`);
}

async function cleanVoice(file, { strength = 'normal', output } = {}, { signal, onStep } = {}) {
  const step = (t) => { if (onStep) onStep(t); };
  step('Reading the voice file');
  const info = await probe(file);
  if (!info.audio) throw new Error('no audio');
  if (info.duration > 3600) return { ok: false, error: 'This file is over an hour long. Cool Kit cleans files up to one hour.' };
  const rate = info.audio.sampleRate || 48000;
  const channels = Math.min(2, info.audio.channels || 1);
  const full = await decode(file, { rate, channels, signal });
  const mono16 = await decode(file, { rate: RATE, channels: 1, signal });
  const total = full.length / channels / rate;

  step('Finding the speech');
  const chances = await speechChances(mono16, { signal, onProgress: (p) => step(`Finding the speech, ${Math.round(p * 100)}%`) });
  const speech = speechStretches(chances, { total });
  if (speech.length === 0) return { ok: false, error: 'No speech was found in this file. Check that you picked the voice over.' };

  step('Cleaning');
  const { parts, cuts } = plan(speech, rmsSteps(mono16), total, strength);
  const cleaned = assemble(full, rate, channels, parts);
  const out = output || outputPath(file);
  writeWav24(out, cleaned, rate, channels);

  // Proof that no speech was lost: find the speech again in the cleaned file.
  step('Checking that no speech was lost');
  const after = speechStretches(await speechChances(mixDownTo16k(cleaned, rate, channels), { signal }), {});
  const sum = (list) => list.reduce((t, [a, b]) => t + (b - a), 0);
  const before = sum(speech);
  const kept = sum(after);

  const newLength = cleaned.length / channels / rate;
  const breaths = cuts.filter((c) => c.breath).length;
  const gapsCut = cuts.filter((c) => !c.breath).length;
  const lost = before - kept;
  const findings = [];
  const saved = total - newLength;
  findings.push({ level: 'ok', title: `${Math.round(saved * 10) / 10} seconds taken out`, detail: `The voice over was ${timecode(total)} and is now ${timecode(newLength)}.` });
  findings.push({ level: 'ok', title: `${breaths} breath${breaths === 1 ? '' : 's'} removed, ${gapsCut} long gap${gapsCut === 1 ? '' : 's'} shortened` });
  if (lost > 0.5 + before * 0.01) {
    findings.push({ level: 'warn', title: 'Listen to this one before you use it', detail: `The check found ${Math.round(lost * 10) / 10} seconds less speech after cleaning. Try the Light setting, or use the original.` });
  } else findings.push({ level: 'ok', title: 'No speech was lost', detail: `Speech before: ${Math.round(before * 10) / 10} seconds. Speech after: ${Math.round(kept * 10) / 10} seconds.` });
  findings.push({ level: 'info', title: 'Your original file was not changed', detail: `The cleaned copy is saved next to it as "${path.basename(out)}".` });
  const first = cuts.filter((c) => c.kind === 'gap').slice(0, 200).map((c) => ({ at: timecode(c.at), removed: Math.round(c.removed * 100) / 100, breath: c.breath }));
  return {
    ok: true,
    result: findings.some((f) => f.level === 'warn') ? 'warn' : 'ok',
    headline: findings.some((f) => f.level === 'warn') ? 'Cleaned, but please listen first' : 'Voice over cleaned',
    output: out, before: total, after: newLength, speechBefore: before, speechAfter: kept, cuts: first, findings,
  };
}

// Cheap resample to 16 kHz mono for the after-check (nearest sample is fine for finding speech).
function mixDownTo16k(data, rate, channels) {
  const mono = mixDown(data, channels);
  if (rate === RATE) return mono;
  const n = Math.floor(mono.length * RATE / rate);
  const out = new Float32Array(n);
  const ratio = rate / RATE;
  const span = Math.max(1, Math.floor(ratio));
  for (let i = 0; i < n; i++) { const a = Math.floor(i * ratio); let s = 0; for (let j = 0; j < span; j++) s += mono[a + j] || 0; out[i] = s / span; }
  return out;
}

module.exports = { cleanVoice, plan, assemble, rmsSteps, STRENGTH };
