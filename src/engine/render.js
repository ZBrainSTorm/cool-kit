'use strict';
// The local render check: signs that the export itself went wrong.
// The rules follow the render check Kirill approved on 12 Dec 2026: a held picture alone is
// normal in anime, but a held picture together with complete silence is a broken render.
const specs = require('./export-spec');
const { ffprobePath, ffmpegPath, run } = require('./ffmpeg');
const { spawn } = require('node:child_process');
const { timecode, range } = require('./format');

// "JarToon 258 v2.mp4" to 'jar'. Null when the name does not say, or says two things.
function typeFromName(name) {
  const hits = Object.keys(specs).filter((k) => specs[k].match.test(name));
  return hits.length === 1 ? hits[0] : null;
}

function specFindings(info, type) {
  const s = specs[type];
  const out = [];
  const add = (level, title, detail = '') => out.push({ level, title, detail });
  const v = info.video; const a = info.audio;
  const noted = [];
  if (v) {
    if (!s.videoCodec) noted.push(`video format ${v.codec}`);
    else if (v.codec === s.videoCodec) add('ok', `Video format is ${v.codec}`);
    else add('fail', `Wrong video format: ${v.codec}`, `Export as ${s.videoCodec}.`);
    const bits = v.bitrate || (info.bitrate && info.bitrate - ((a && a.bitrate) || 0));
    if (bits) {
      const mb = Math.round(bits / 1e5) / 10;
      if (s.minVideoMbps && mb < s.minVideoMbps) {
        if (mb >= s.minVideoMbps * s.justUnder) add('warn', `Video bitrate is a little low: ${mb} Mbps`, 'Check the export was set to 12 Mbps VBR 1 pass or 20 Mbps CBR.');
        else add('fail', `Video bitrate is too low: ${mb} Mbps`, 'Export again at 20 Mbps CBR, or at least 12 Mbps VBR 1 pass.');
      }
      else if (s.maxVideoMbps && mb > s.maxVideoMbps) add('warn', `Video bitrate is higher than it needs to be: ${mb} Mbps`, `Keep it under ${s.maxVideoMbps} Mbps.`);
      else if (s.minVideoMbps) add('ok', `Video bitrate is ${mb} Mbps`);
      else noted.push(`video bitrate ${mb} Mbps`);
    }
  }
  if (a) {
    if (s.audioCodec && a.codec !== s.audioCodec) add('fail', `Wrong sound format: ${a.codec}`, `Export the sound as ${s.audioCodec.toUpperCase()}.`);
    else if (!s.audioCodec) noted.push(`sound format ${a.codec}`);
    if (s.sampleRate && a.sampleRate !== s.sampleRate) add('warn', `Sound is at ${a.sampleRate} Hz`, `It should be ${s.sampleRate} Hz.`);
    else if (!s.sampleRate && a.sampleRate) noted.push(`${a.sampleRate} Hz`);
    if (a.bitrate) {
      const kb = Math.round(a.bitrate / 1000);
      if (s.minAudioKbps && kb < s.minAudioKbps) add('fail', `Sound bitrate is too low: ${kb} kbps`, `It should be at least ${s.minAudioKbps} kbps.`);
      else if (!s.minAudioKbps) noted.push(`sound bitrate ${kb} kbps`);
    }
    if (v && v.duration && a.duration && Math.abs(v.duration - a.duration) > s.lengthGap) {
      add('warn', 'The sound and the picture are different lengths', `Picture ${timecode(v.duration)}, sound ${timecode(a.duration)}. Check the end of the timeline.`);
    }
  }
  if (noted.length) add('info', 'Export settings CCC can\'t judge yet', `This file has ${noted.join(', ')}. Clickable's numbers for these are not in CCC yet.`);
  return out;
}

// Frames that are missing from the file, found by the gaps between frame times.
async function frameGaps(file, fps, signal) {
  const out = await run(ffprobePath(), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file], { signal });
  const t = out.split(/\r?\n/).map(parseFloat).filter(Number.isFinite).sort((x, y) => x - y);
  const gaps = [];
  for (let i = 1; i < t.length; i++) if (t[i] - t[i - 1] > 2.5 / fps) gaps.push({ start: t[i - 1], end: t[i] });
  return gaps;
}

// held: every stretch the picture stands still, dead: every stretch of complete silence.
function brokenFindings({ held, dead, errors, gaps, duration }) {
  const out = [];
  const add = (level, title, detail = '') => out.push({ level, title, detail });
  if (errors.length) add('fail', `The file is damaged in ${errors.length === 1 ? 'one place' : 'places'}`, 'Some of the picture or sound can\'t be read. Export it again.');
  const broken = [];
  for (const h of held) for (const d of dead) {
    const start = Math.max(h.start, d.start); const end = Math.min(h.end, d.end);
    if (end - start < 0.15 || start < 1 || end > duration - 2) continue; // the very start and end are often like this on purpose
    const last = broken[broken.length - 1];
    if (last && start - last.end < 1) last.end = Math.max(last.end, end); else broken.push({ start, end });
  }
  for (const b of broken) add('fail', `The render looks broken at ${range(b.start, b.end)}`, 'The picture freezes and the sound cuts out completely at the same moment. Watch this spot, then export it again.');
  if (gaps.length) add('warn', `Frames are missing at ${gaps.slice(0, 6).map((g) => timecode(g.start)).join(', ')}${gaps.length > 6 ? ` and ${gaps.length - 6} more places` : ''}`, 'The video will jump there. Export it again.');
  const alone = dead.filter((d) => d.start > 1 && d.end < duration - 2 && d.end - d.start < 2 && !broken.some((b) => d.start < b.end && d.end > b.start));
  if (alone.length) add('info', `The sound drops out completely ${alone.length === 1 ? 'once' : `${alone.length} times`}`, `At ${alone.slice(0, 8).map((d) => timecode(d.start)).join(', ')}${alone.length > 8 ? ' and more' : ''}. Fine if it is on purpose.`);
  if (!out.some((f) => f.level !== 'info')) add('ok', 'No broken render spots');
  return out;
}

// --- the same sound played twice ---------------------------------------------
// Each 16 ms of sound becomes a 32-bit code from how its tones rise and fall. The same
// recording gives nearly the same codes, so a repeat shows up as a run of codes that agree.
const RATE = 8000; const SIZE = 2048; const HOP = 128; const BANDS = 33;

function fftPower(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { const t = re[i]; re[i] = re[j]; re[j] = t; } }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1; const step = n / len;
    for (let i = 0; i < n; i += len) for (let k = 0; k < half; k++) {
      const c = COS[k * step]; const s = SIN[k * step]; const a = i + k; const b = a + half;
      const x = re[b] * c - im[b] * s; const y = re[b] * s + im[b] * c;
      re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
    }
  }
}
const COS = Float64Array.from({ length: SIZE / 2 }, (_, i) => Math.cos(-2 * Math.PI * i / SIZE));
const SIN = Float64Array.from({ length: SIZE / 2 }, (_, i) => Math.sin(-2 * Math.PI * i / SIZE));
const HANN = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / SIZE));
const EDGES = Array.from({ length: BANDS + 1 }, (_, i) => Math.round(300 * (3000 / 300) ** (i / BANDS) * SIZE / RATE));
for (let i = 1; i < EDGES.length; i++) EDGES[i] = Math.max(EDGES[i], EDGES[i - 1] + 1);

async function soundCodes(file, signal) {
  const child = spawn(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-map', '0:a:0', '-ac', '1', '-ar', String(RATE), '-f', 's16le', '-'], { windowsHide: true, signal });
  const ended = new Promise((resolve) => { child.on('error', resolve); child.on('close', resolve); });
  child.stderr.resume();
  const codes = []; const loud = [];
  let prev = new Float64Array(BANDS);
  let held = Buffer.alloc(0);
  const re = new Float64Array(SIZE); const im = new Float64Array(SIZE);
  for await (const d of child.stdout) {
    held = Buffer.concat([held, d]);
    let at = 0;
    for (; at + SIZE * 2 <= held.length; at += HOP * 2) {
      let sq = 0;
      for (let i = 0; i < SIZE; i++) { const v = held.readInt16LE(at + i * 2) / 32768; sq += v * v; re[i] = v * HANN[i]; im[i] = 0; }
      fftPower(re, im);
      const e = new Float64Array(BANDS);
      for (let b = 0; b < BANDS; b++) { for (let k = EDGES[b]; k < EDGES[b + 1]; k++) e[b] += re[k] * re[k] + im[k] * im[k]; }
      let code = 0;
      for (let b = 0; b < BANDS - 1; b++) if ((e[b] - e[b + 1]) - (prev[b] - prev[b + 1]) > 0) code |= 1 << b;
      prev = e;
      codes.push(code); loud.push(Math.sqrt(sq / SIZE) > 0.004);
    }
    held = held.subarray(at);
  }
  const how = await ended;
  if (how instanceof Error) throw how;
  return { codes: Int32Array.from(codes), loud };
}

const bits = (x) => { let v = x - ((x >>> 1) & 0x55555555); v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };

// Stretches of 3 seconds or more that play again, at least 20 seconds later.
function repeats({ codes, loud }) {
  const per = RATE / HOP;
  const RUN = Math.round(3 * per); const FAR = 20 * per;
  const seen = new Map(); const out = []; const covered = new Map();
  for (let i = 0; i < codes.length; i++) {
    if (!loud[i] || codes[i] === 0) continue;
    const list = seen.get(codes[i]);
    if (list) {
      for (const j of list) {
        if (i - j < FAR || (covered.get(i - j) || -1) >= i || i + RUN > codes.length) continue;
        let wrong = 0; let heard = 0;
        for (let k = 0; k < RUN; k++) { wrong += bits(codes[i + k] ^ codes[j + k]); if (loud[i + k] && loud[j + k]) heard++; if (k === 30 && wrong > 31 * 32 * 0.4) { wrong = Infinity; break; } }
        if (wrong > RUN * 32 * 0.22 || heard < RUN * 0.7) continue;
        let end = i + RUN; let bad = 0;
        while (end < codes.length && bad < 30) { bad = bits(codes[end] ^ codes[end - i + j]) > 11 ? bad + 1 : 0; end++; }
        end -= bad;
        covered.set(i - j, end);
        const t = { first: j / per, again: i / per, length: (end - i) / per };
        const same = out.find((o) => Math.abs(o.again - t.again) < 2 || (t.again < o.again + o.length && Math.abs((o.again - o.first) - (t.again - t.first)) < 1));
        if (!same) out.push(t); else if (t.length > same.length) Object.assign(same, t);
      }
      if (list.length < 12) list.push(i);
    } else seen.set(codes[i], [i]);
  }
  return out;
}

async function repeatFindings(file, signal) {
  const list = repeats(await soundCodes(file, signal));
  if (!list.length) return [{ level: 'ok', title: 'No sound plays twice', detail: '' }];
  return list.slice(0, 12).map((r) => ({ level: 'warn', title: `The same sound plays twice: ${timecode(r.first)} and ${timecode(r.again)}`, detail: `About ${Math.round(r.length)} seconds repeat. Was a line or clip pasted in twice? Fine if it is a jingle or a joke.` }));
}

module.exports = { typeFromName, specFindings, frameGaps, brokenFindings, repeatFindings, repeats, soundCodes };
