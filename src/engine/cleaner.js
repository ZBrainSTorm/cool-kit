'use strict';
// The VO cleaner. Shortens long gaps and takes out breaths.
// It only ever touches the spaces between speech. Speech itself is copied
// across sample for sample, so no word can be cut.
const fs = require('node:fs');
const path = require('node:path');
const { probe } = require('./probe');
const { decodeStream, WavWriter, WAV_LIMIT } = require('./wav');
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

// Measures loudness as the sound goes past.
function loudnessMeter() {
  const n = Math.floor(RATE * STEP);
  const out = [];
  let sum = 0; let have = 0; let samples = 0;
  return {
    add(mono) {
      samples += mono.length;
      for (let i = 0; i < mono.length; i++) {
        sum += mono[i] * mono[i];
        if (++have === n) { out.push(Math.sqrt(sum / n)); sum = 0; have = 0; }
      }
    },
    steps: () => Float32Array.from(out),
    seconds: () => samples / RATE,
  };
}
function rmsSteps(mono) { const m = loudnessMeter(); m.add(mono); return m.steps(); }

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

// Reads stretches of a stream in order. Holds on to the last second, because the plan
// can step back by a few milliseconds between one part and the next.
class ForwardReader {
  constructor(stream, channels, keep) { this.it = stream[Symbol.asyncIterator](); this.ch = channels; this.keep = keep; this.held = []; this.first = 0; this.last = 0; }

  async read(a, b) { // frames a to b; shorter if the sound ends first
    while (this.last < b) {
      const { done, value } = await this.it.next();
      if (done) break;
      this.held.push({ at: this.last, data: value });
      this.last += value.length / this.ch;
      while (this.held.length > 1 && this.held[1].at <= Math.min(a, this.last) - this.keep) this.held.shift();
      this.first = this.held[0].at;
    }
    if (a < this.first) throw new Error('the plan went backwards');
    const end = Math.min(b, this.last);
    const out = new Float32Array(Math.max(0, end - a) * this.ch);
    for (const h of this.held) {
      const from = Math.max(a, h.at); const to = Math.min(end, h.at + h.data.length / this.ch);
      if (from < to) out.set(h.data.subarray((from - h.at) * this.ch, (to - h.at) * this.ch), (from - a) * this.ch);
    }
    return out;
  }

  async close() { if (this.it.return) await this.it.return(); }
}

// Builds the cleaned sound from the plan and hands it to write() a piece at a time.
async function assembleStream(stream, rate, channels, parts, write) {
  const fade = Math.max(1, Math.round(FADE * rate));
  const reader = new ForwardReader(stream, channels, rate);
  let tail = new Float32Array(0); // the last few ms, kept back for the next crossfade
  try {
    for (const p of parts) {
      const a = Math.round(p.from * rate);
      const b = Math.max(a, Math.round(p.to * rate));
      const gain = p.gain === undefined ? 1 : p.gain;
      const overlap = Math.min(fade, b - a, tail.length / channels);
      for (let at = a; at < b; at += rate) {
        const piece = await reader.read(at, Math.min(b, at + rate));
        if (gain !== 1) for (let i = 0; i < piece.length; i++) piece[i] *= gain;
        const mix = at === a ? Math.min(overlap * channels, piece.length) : 0;
        const keep = tail.length - mix;
        const all = new Float32Array(keep + piece.length);
        all.set(tail.subarray(0, keep), 0);
        all.set(piece, keep);
        for (let i = 0; i < mix; i++) {
          const up = (Math.floor(i / channels) + 1) / (overlap + 1);
          all[keep + i] = tail[keep + i] * (1 - up) + piece[i] * up;
        }
        const out = Math.max(0, all.length - fade * channels);
        if (out) write(all.subarray(0, out));
        tail = all.slice(out);
      }
    }
    if (tail.length) write(tail);
  } finally { await reader.close(); }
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
  const rate = info.audio.sampleRate || 48000;
  const channels = Math.min(2, info.audio.channels || 1);
  if (info.duration * rate * channels * 3 > WAV_LIMIT) return { ok: false, error: 'This file is too long to save as one WAV. Split it in two and clean each half.' };
  const listen = (from, label, length, meter) => {
    const sound = (async function* () { for await (const p of decodeStream(from, { rate: RATE, channels: 1, signal })) { if (meter) meter.add(p); yield p; } })();
    return speechChances(sound, { signal, onSeconds: (s) => { if (length) step(`${label}, ${Math.min(99, Math.round(100 * s / length))}%`); } });
  };

  step('Finding the speech');
  const meter = loudnessMeter();
  const chances = await listen(file, 'Finding the speech', info.duration, meter);
  const total = meter.seconds();
  const speech = speechStretches(chances, { total });
  if (speech.length === 0) return { ok: false, error: 'No speech was found in this file. Check that you picked the voice over.' };

  step('Cleaning');
  const { parts, cuts } = plan(speech, meter.steps(), total, strength);
  const out = output || outputPath(file);
  const part = `${out}.part`; // only becomes the real file once it is whole and checked
  let after; let newLength;
  try {
    const wav = new WavWriter(part, rate, channels);
    try {
      await assembleStream(decodeStream(file, { rate, channels, signal }), rate, channels, parts, (s) => wav.write(s));
    } finally { wav.close(); }
    newLength = wav.bytes / 3 / channels / rate;

    // Proof that no speech was lost: find the speech again in the cleaned file.
    step('Checking that no speech was lost');
    after = speechStretches(await listen(part, 'Checking that no speech was lost', newLength), {});
    try { fs.renameSync(part, out); } catch {
      const e = new Error('could not save'); e.plain = `Cool Kit could not save "${path.basename(out)}". If it is open in another program, close it and try again.`; throw e;
    }
  } catch (e) { fs.rmSync(part, { force: true }); throw e; }
  const sum = (list) => list.reduce((t, [a, b]) => t + (b - a), 0);
  const before = sum(speech);
  const kept = sum(after);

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

module.exports = { cleanVoice, plan, assembleStream, rmsSteps, STRENGTH };
