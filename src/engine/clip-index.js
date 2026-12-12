'use strict';
// The clip finder's index: one pair of files per video (or per show for the cartoon index).
//   name.ccc.json  { version, model, dim, name, episodes: [{ episode, file, shots: [[from, to], ...] }] }
//   name.ccc.bin   for every shot in that order, dim signed bytes
const fs = require('node:fs/promises');
const fss = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { ffmpegPath } = require('./ffmpeg');
const { probe } = require('./probe');
const { plainError } = require('./docx-links');
const { MODEL, SIDE, DIM } = require('./look');

const FPS = 2;            // how often the footage is looked at
const LONGEST = 6;        // seconds; a longer shot is split
const CUT = 22;           // how different two looks must be to count as a new shot, 0 to 255
const PLAIN = 6;          // a picture with less contrast than this (black, a fade) is left out
const SAME = 5;           // a shot this close to one just seen reuses its numbers, which saves most of the time
const FOLDER = 'CCC index';
const VIDEO = /\.(mp4|mov|mkv|m4v|avi|webm|mxf|ts|m2ts|wmv|flv|mpg|mpeg)$/i;

function toBytes(v) {
  let top = 0; for (const x of v) top = Math.max(top, Math.abs(x));
  return Int8Array.from(v, (x) => Math.round((x / (top || 1)) * 127));
}

// A tiny version in colour, for telling shots apart.
function tiny(rgb) {
  const w = 16; const step = SIDE / w; const out = new Float32Array(w * w * 3); const per = (step / 4) ** 2;
  for (let y = 0; y < SIDE; y += 4) for (let x = 0; x < SIDE; x += 4) {
    const p = (y * SIDE + x) * 3; const o = (Math.floor(y / step) * w + Math.floor(x / step)) * 3;
    for (let c = 0; c < 3; c++) out[o + c] += rgb[p + c] / per;
  }
  return out;
}
const apart = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };
const contrast = (a) => {
  const g = []; for (let i = 0; i < a.length; i += 3) g.push(0.3 * a[i] + 0.59 * a[i + 1] + 0.11 * a[i + 2]);
  const m = g.reduce((x, y) => x + y, 0) / g.length;
  return Math.sqrt(g.reduce((x, y) => x + (y - m) ** 2, 0) / g.length);
};

// Walks a video once and gives back each shot with the picture from its middle.
async function* shotsOf(file, signal) {
  const child = spawn(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-i', file, '-an', '-sn', '-map', '0:v:0', '-vf', `fps=${FPS},scale=${SIDE}:${SIDE}:flags=bilinear,format=rgb24`, '-f', 'rawvideo', '-'], { windowsHide: true, signal });
  const ended = new Promise((resolve) => { child.on('error', resolve); child.on('close', resolve); });
  let err = ''; child.stderr.on('data', (d) => { err += d; });
  const size = SIDE * SIDE * 3;
  let bits = []; let have = 0; let n = 0;
  let shot = null;
  const done = (s) => { const mid = s.frames[Math.floor(s.frames.length / 2)]; return contrast(mid.small) < PLAIN ? null : { from: s.start / FPS, to: (s.start + s.frames.length) / FPS, rgb: mid.rgb, small: mid.small }; };
  try {
    for await (const d of child.stdout) {
      bits.push(d); have += d.length;
      if (have < size) continue;
      let all = Buffer.concat(bits, have);
      while (all.length >= size) {
        const rgb = Buffer.from(all.subarray(0, size)); all = all.subarray(size);
        const small = tiny(rgb);
        if (shot && (shot.frames.length >= LONGEST * FPS || apart(shot.frames[shot.frames.length - 1].small, small) > CUT)) { const s = done(shot); shot = null; if (s) yield s; }
        shot ||= { start: n, frames: [] };
        shot.frames.push({ rgb, small });
        n++;
      }
      bits = [all]; have = all.length;
    }
    if (shot) { const s = done(shot); if (s) yield s; }
    const how = await ended;
    if (how instanceof Error) throw how;
    if (how !== 0 && n === 0) throw new Error(`ffmpeg stopped with code ${how}: ${err.slice(-200)}`);
  } finally { if (child.exitCode === null) child.kill(); }
}

async function videosIn(dir, depth = 4) {
  const out = [];
  for (const d of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory() && depth > 0 && d.name !== FOLDER) out.push(...await videosIn(p, depth - 1).catch(() => []));
    else if (d.isFile() && VIDEO.test(d.name)) out.push(p);
  }
  return out.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

const indexName = (dir, file) => path.relative(dir, file).replace(/[\\/:*?"<>|]+/g, '_');

async function writePair(base, head, bytes) {
  await fs.writeFile(`${base}.ccc.bin`, bytes);
  await fs.writeFile(`${base}.ccc.json.tmp`, JSON.stringify(head));
  await fs.rename(`${base}.ccc.json.tmp`, `${base}.ccc.json`); // the .json going in last marks it whole
}

async function upToDate(base, st) {
  try {
    const h = JSON.parse(await fs.readFile(`${base}.ccc.json`, 'utf8'));
    return h.model === MODEL && h.size === st.size && (await fs.stat(`${base}.ccc.bin`)).size === h.episodes[0].shots.length * h.dim;
  } catch { return false; }
}

// Indexes every video in a footage folder. Videos already done are passed over, so it can
// be stopped and started again. looker.picture(rgb) gives the numbers for one picture.
async function buildIndex(dir, looker, { signal, onStep = () => {} } = {}) {
  const videos = await videosIn(dir).catch(() => { throw plainError('CCC could not open that footage folder.'); });
  if (!videos.length) throw plainError('There are no videos in that folder.');
  const out = path.join(dir, FOLDER);
  await fs.mkdir(out, { recursive: true });
  const bad = []; let made = 0; let pictures = 0; let spent = 0;
  for (const [i, file] of videos.entries()) {
    const base = path.join(out, indexName(dir, file));
    const st = await fs.stat(file);
    if (await upToDate(base, st)) continue;
    const label = `Video ${i + 1} of ${videos.length}`;
    onStep(`${label}: ${path.basename(file)}`);
    try {
      const { duration } = await probe(file);
      const shots = []; const bytes = []; let recent = [];
      for await (const s of shotsOf(file, signal)) {
        const seen = recent.find((r) => apart(r.small, s.small) < SAME);
        let b = seen && seen.b;
        if (!b) {
          const t = Date.now();
          b = Buffer.from(toBytes(await looker.picture(s.rgb)).buffer);
          spent += Date.now() - t; pictures++;
          recent = [{ small: s.small, b }, ...recent].slice(0, 20);
        }
        bytes.push(b);
        shots.push([s.from, s.to]);
        if (signal && signal.aborted) throw new Error('stopped');
        onStep(`${label}: ${path.basename(file)}, ${Math.min(99, Math.round((100 * s.to) / (duration || s.to)))}%`);
      }
      await writePair(base, { version: 1, model: MODEL, dim: DIM, size: st.size, name: path.basename(file), episodes: [{ episode: path.parse(file).name, file: path.relative(dir, file), shots }] }, Buffer.concat(bytes));
      made++;
    } catch (e) {
      if (signal && signal.aborted) throw e;
      bad.push(path.basename(file));
    }
  }
  return { videos: videos.length, made, bad, perPicture: pictures ? spent / pictures : null };
}

async function indexesIn(dir) {
  const names = (await fs.readdir(dir).catch(() => [])).filter((n) => n.endsWith('.ccc.json'));
  const out = [];
  for (const n of names) {
    try {
      const h = JSON.parse(await fs.readFile(path.join(dir, n), 'utf8'));
      const total = h.episodes.reduce((s, e) => s + e.shots.length, 0);
      const bin = path.join(dir, n.replace(/json$/, 'bin'));
      if (h.model !== MODEL || h.dim !== DIM || (await fs.stat(bin)).size !== total * DIM) continue;
      out.push({ ...h, bin, total });
    } catch { /* half copied or not ours */ }
  }
  return out;
}

// The closest shots to a line. q is the line's numbers, length 1.
async function searchIndex(indexes, q, { top = 24, signal } = {}) {
  let best = []; let bar = -Infinity;
  const BLOCK = 4096;
  for (const ix of indexes) {
    const fh = await fs.open(ix.bin, 'r');
    try {
      const buf = Buffer.alloc(BLOCK * DIM);
      for (let at = 0; at < ix.total; at += BLOCK) {
        if (signal && signal.aborted) throw new Error('stopped');
        const n = Math.min(BLOCK, ix.total - at);
        const { bytesRead } = await fh.read(buf, 0, n * DIM, at * DIM);
        if (bytesRead !== n * DIM) throw new Error('index cut short');
        const v = new Int8Array(buf.buffer, buf.byteOffset, n * DIM);
        for (let i = 0; i < n; i++) {
          let dot = 0; let sq = 0;
          for (let k = 0, o = i * DIM; k < DIM; k++, o++) { dot += q[k] * v[o]; sq += v[o] * v[o]; }
          const score = sq ? dot / Math.sqrt(sq) : -1;
          if (score <= bar) continue;
          best.push({ score, ix, n: at + i });
          if (best.length > top * 8) { best = best.sort((a, b) => b.score - a.score).slice(0, top * 4); bar = best[best.length - 1].score; }
        }
      }
    } finally { await fh.close(); }
  }
  const out = [];
  for (const b of best.sort((x, y) => y.score - x.score)) {
    let n = b.n; const e = b.ix.episodes.find((x) => { if (n < x.shots.length) return true; n -= x.shots.length; return false; });
    const [from, to] = e.shots[n];
    // Shots side by side are one moment to an editor.
    if (out.some((o) => o.episode === e.episode && o.show === b.ix.name && from <= o.to + 3 && to >= o.from - 3)) continue;
    out.push({ show: b.ix.name, episode: e.episode, file: e.file, from, to, score: b.score });
    if (out.length === top) break;
  }
  return out;
}

// One small picture from a video, as a data address the window can show.
function stillFrom(file, at) {
  return new Promise((resolve) => {
    const child = spawn(ffmpegPath(), ['-hide_banner', '-loglevel', 'error', '-ss', String(at), '-i', file, '-frames:v', '1', '-vf', 'scale=320:-2', '-f', 'mjpeg', '-'], { windowsHide: true });
    const bits = [];
    child.stdout.on('data', (d) => bits.push(d)); child.stderr.resume();
    child.on('error', () => resolve(null));
    child.on('close', () => { const b = Buffer.concat(bits); resolve(b.length ? `data:image/jpeg;base64,${b.toString('base64')}` : null); });
  });
}

module.exports = { buildIndex, indexesIn, searchIndex, shotsOf, toBytes, writePair, stillFrom, videosIn, FOLDER, exists: fss.existsSync };
