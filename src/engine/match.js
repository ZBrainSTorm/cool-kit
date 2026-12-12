'use strict';
// Finds a clip inside a longer video by its picture alone.
//
// Both are turned into tiny grey pictures. Each clip frame is compared with every moment
// of the video, allowing for the things editors do: zoom in, crop from the bottom, shrink,
// flip, recolour. A match has to hold over a run of frames in step, so one similar
// looking frame is not enough.
const { spawn } = require('node:child_process');
const { ffmpegPath } = require('./ffmpeg');
const { probe } = require('./probe');

const W = 32; const H = 18;      // size of the tiny pictures
const VIDEO_FPS = 4; const CLIP_FPS = 2;
const CLIP_W = 160;              // clips are read bigger, because they get zoomed
const RUN = 6;                   // frames in a row that must agree (3 seconds)
const FLAT = 5;                  // a frame with less contrast than this says nothing
const PLACES = [[1, 0.5], [1.1, 0.5], [1.2, 0.5], [1.35, 0.5], [1.5, 0.5], [1.1, 0], [1.2, 0], [1.35, 0], [0.75, 0.5], [0.87, 0.5]]; // [zoom, how far down the crop sits]

function greyFrames(file, { from, length, fps, w, h, signal }) {
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-loglevel', 'error'];
    if (from) args.push('-ss', String(from));
    if (length) args.push('-t', String(length));
    args.push('-i', file, '-an', '-sn', '-map', '0:v:0', '-vf', `fps=${fps},scale=${w}:${h}:flags=area,format=gray`, '-f', 'rawvideo', '-');
    const child = spawn(ffmpegPath(), args, { windowsHide: true, signal });
    const bits = []; let err = '';
    child.stdout.on('data', (d) => bits.push(d));
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      const all = Buffer.concat(bits);
      const count = Math.floor(all.length / (w * h));
      if (code !== 0 && !count) return reject(new Error(`ffmpeg stopped with code ${code}: ${err.slice(-200)}`));
      resolve({ data: all, count, w, h });
    });
  });
}

// Takes out the average and scales to length 1, so brightness and contrast changes drop out.
function normalise(v, at, n) {
  let mean = 0;
  for (let i = 0; i < n; i++) mean += v[at + i];
  mean /= n;
  let sq = 0;
  for (let i = 0; i < n; i++) { v[at + i] -= mean; sq += v[at + i] ** 2; }
  const dev = Math.sqrt(sq / n);
  const k = dev < FLAT ? 0 : 1 / Math.sqrt(sq);
  for (let i = 0; i < n; i++) v[at + i] *= k;
  return k > 0;
}

// The long video, ready to be searched. Keeps one set of pictures per part of the screen.
async function openVideo(file, { signal } = {}) {
  const f = await greyFrames(file, { fps: VIDEO_FPS, w: W, h: H, signal });
  const cache = new Map();
  const half = Buffer.alloc(f.count * (W / 2) * (H / 2));
  for (let n = 0; n < f.count; n++) for (let y = 0; y < H / 2; y++) for (let x = 0; x < W / 2; x++) {
    const p = n * W * H + y * 2 * W + x * 2;
    half[n * (W / 2) * (H / 2) + y * (W / 2) + x] = (f.data[p] + f.data[p + 1] + f.data[p + W] + f.data[p + W + 1]) >> 2;
  }
  return {
    count: f.count,
    seconds: f.count / VIDEO_FPS,
    part(small, [x0, y0, x1, y1]) {
      const key = `${small}|${x0}|${y0}|${x1}|${y1}`;
      if (!cache.has(key)) {
        const data = small ? half : f.data; const w = small ? W / 2 : W; const h = small ? H / 2 : H;
        const n = (x1 - x0) * (y1 - y0);
        const out = new Float32Array(f.count * n);
        for (let i = 0, o = 0; i < f.count; i++) {
          for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) out[o++] = data[i * w * h + y * w + x];
          normalise(out, i * n, n);
        }
        cache.set(key, out);
      }
      return cache.get(key);
    },
  };
}

// One clip frame laid on the screen at a zoom, as a w x h picture of the part it covers.
function layouts(frames, w, h, cut) {
  const ratio = (frames.w / frames.h) / (16 / 9);
  const fit = ratio >= 1 ? [1, 1 / ratio] : [ratio, 1]; // share of the screen it fills, whole picture showing
  const fill = Math.max(1 / fit[0], 1 / fit[1]);
  const zooms = PLACES.map(([z, a]) => [z, a]);
  if (fill > 1.02) for (const [z, a] of PLACES) if (z >= 1) zooms.push([z * fill, a]);
  return zooms.map(([z, anchor]) => {
    const sw = fit[0] * z; const sh = fit[1] * z;
    const left = (1 - sw) / 2; const top = sh > 1 ? (1 - sh) * anchor : (1 - sh) / 2;
    const rect = [Math.max(0, Math.ceil(left * w - 0.01)), Math.max(0, Math.ceil(top * h - 0.01)), Math.min(w, Math.floor((left + sw) * w + 0.01)), Math.min(h, Math.floor((top + sh) * h + 0.01))];
    if (cut) rect[3] = Math.min(rect[3], Math.floor(h * 0.7)); // leave out where captions sit
    return { sw, sh, left, top, rect };
  });
}

function integrals(frames) {
  const { w, h, data, count } = frames;
  return Array.from({ length: count }, (_, n) => {
    const s = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) { let run = 0; for (let x = 0; x < w; x++) { run += data[n * w * h + y * w + x]; s[(y + 1) * (w + 1) + x + 1] = s[y * (w + 1) + x + 1] + run; } }
    return s;
  });
}

function template(sum, frames, lay, w, h, flip) {
  const [x0, y0, x1, y1] = lay.rect;
  const out = new Float32Array((x1 - x0) * (y1 - y0));
  const fx = (x) => Math.min(frames.w, Math.max(0, Math.round(((x / w - lay.left) / lay.sw) * frames.w)));
  const fy = (y) => Math.min(frames.h, Math.max(0, Math.round(((y / h - lay.top) / lay.sh) * frames.h)));
  let o = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    let a = fx(x); let b = Math.max(a + 1, fx(x + 1)); const c = fy(y); const d = Math.max(c + 1, fy(y + 1));
    if (flip) { const t = frames.w - b; b = frames.w - a; a = t; }
    const r = frames.w + 1;
    out[o++] = (sum[d * r + b] - sum[c * r + b] - sum[d * r + a] + sum[c * r + a]) / ((b - a) * (d - c));
  }
  const ok = normalise(out, 0, out.length);
  return ok ? out : null;
}

const dot = (a, b, at, n) => { let s = 0; for (let i = 0; i < n; i++) s += a[i] * b[at + i]; return s; };

// The best run of frames in a row. null entries (flat frames) are passed over.
function bestRun(scores, need) {
  let best = 0; let start = 0;
  for (let i = 0; i + need <= scores.length; i++) {
    let s = 0; for (let k = 0; k < need; k++) s += scores[i + k];
    if (s / need > best) { best = s / need; start = i; }
  }
  return { best, start };
}

// Looks for one clip in the video. Returns null if the clip's picture says too little,
// else { score, at } where at is the second in the video the matching part begins.
async function findClip(video, file, from, length, { signal } = {}) {
  const { video: v } = await probe(file);
  if (!v) return null;
  const h = Math.max(16, Math.round((CLIP_W * v.height) / v.width));
  const frames = await greyFrames(file, { from, length: Math.max(length, 0.6), fps: CLIP_FPS, w: CLIP_W, h, signal });
  const sums = integrals(frames);
  const first = search(video, frames, sums, false);
  if (!first || first.score >= 0.85) return first;
  const second = search(video, frames, sums, true);
  return second && second.score >= 0.85 ? second : first;
}

function search(video, frames, sums, cut) {
  const step = VIDEO_FPS / CLIP_FPS;
  const tries = [];
  const small = layouts(frames, W / 2, H / 2, cut); const big = layouts(frames, W, H, cut);
  let usable = 0;
  for (let l = 0; l < small.length; l++) for (const flip of [false, true]) {
    const lay = small[l];
    const n = (lay.rect[2] - lay.rect[0]) * (lay.rect[3] - lay.rect[1]);
    if (n < 30) continue;
    const tpl = sums.map((s) => template(s, frames, lay, W / 2, H / 2, flip));
    const good = tpl.flatMap((t, k) => (t ? [k] : []));
    usable = Math.max(usable, good.length);
    if (good.length < 2) continue;
    const need = Math.min(RUN, good.length);
    const part = video.part(true, lay.rect);
    const scores = new Float32Array(good.length);
    for (let d = -good[good.length - need] * step; d < video.count; d++) {
      for (let k = 0; k < good.length; k++) { const i = d + good[k] * step; scores[k] = i >= 0 && i < video.count ? dot(tpl[good[k]], part, i * n, n) : 0; }
      const { best } = bestRun(scores, need);
      if (best > 0.6) tries.push({ l, flip, d, best });
    }
  }
  if (usable < 2) return null;
  // Look again at the most promising moments with the bigger pictures.
  tries.sort((a, b) => b.best - a.best);
  let found = { score: tries.length ? Math.min(tries[0].best, 0.6) : 0, at: 0 };
  for (const t of tries.slice(0, 60)) {
    const lay = big[t.l];
    const n = (lay.rect[2] - lay.rect[0]) * (lay.rect[3] - lay.rect[1]);
    const part = video.part(false, lay.rect);
    const tpl = sums.map((s) => template(s, frames, lay, W, H, t.flip));
    const good = tpl.flatMap((x, k) => (x ? [k] : []));
    if (good.length < 2) continue;
    const scores = good.map((k) => { const i = t.d + k * step; return i >= 0 && i < video.count ? dot(tpl[k], part, i * n, n) : 0; });
    const r = bestRun(scores, Math.min(RUN, good.length));
    if (r.best > found.score) found = { score: r.best, at: (t.d + good[r.start] * step) / VIDEO_FPS };
  }
  return found;
}

module.exports = { openVideo, findClip, greyFrames };
