'use strict';
// What changed between two exports of the same video, by picture and by sound level.
const { greyFrames } = require('./match');
const { decodeStream } = require('./wav');
const { probe } = require('./probe');
const { plainError } = require('./docx-links');
const { timecode, range } = require('./format');

const FPS = 4; const W = 32; const H = 18; const N = W * H;
const SAME = 5;          // average difference, 0 to 255, that a new export alone can cause
const RUN = 8;           // frames in step (2 seconds) that count as back on track
const LOUDER = 3;        // dB

// Pairs up the frames of two videos. Returns the changed stretches and, for each new frame
// that is unchanged, the old frame it matches.
function lineUp(a, b, reach = 120 * FPS) { // a: old, b: new, { data, count }
  const same = (i, j) => { let s = 0; for (let k = 0, p = i * N, q = j * N; k < N; k++) s += Math.abs(a.data[p + k] - b.data[q + k]); return s / N < SAME; };
  const run = (i, j) => { for (let k = 0; k < RUN; k++) { if (i + k >= a.count || j + k >= b.count) return k > 0 && i + k >= a.count && j + k >= b.count; if (!same(i + k, j + k)) return false; } return true; };
  const pairs = new Map(); const changes = [];
  let i = 0; let j = 0;
  while (i < a.count && j < b.count) {
    if (same(i, j)) { pairs.set(j, i); i++; j++; continue; }
    let hit = null;
    for (let d = 1; d <= reach * 2 && !hit; d++) {
      // Nearest to even first: a swapped shot keeps the timing, and that is the usual fix.
      const mid = d / 2; const tries = [];
      for (let x = Math.max(0, d - reach); x <= Math.min(d, reach); x++) tries.push(x);
      tries.sort((p, q) => Math.abs(p - mid) - Math.abs(q - mid));
      for (const x of tries) if (i + x <= a.count && j + d - x <= b.count && i + x < a.count && j + d - x < b.count && run(i + x, j + d - x)) { hit = [x, d - x]; break; }
    }
    const [x, y] = hit || [a.count - i, b.count - j];
    changes.push({ oldFrom: i, oldTo: i + x, from: j, to: j + y });
    i += x; j += y;
  }
  if (i < a.count || j < b.count) changes.push({ oldFrom: i, oldTo: a.count, from: j, to: b.count });
  return { changes, pairs };
}

// Loudness for every quarter second, in dB.
async function levels(file, signal) {
  const rate = 8000; const per = rate / FPS; const out = []; let sum = 0; let n = 0;
  for await (const p of decodeStream(file, { rate, channels: 1, signal })) for (const v of p) { sum += v * v; if (++n === per) { out.push(10 * Math.log10(sum / per + 1e-7)); sum = 0; n = 0; } }
  return out;
}

function soundChanges(old, now, pairs) {
  const off = []; const smooth = (l, i) => { let s = 0; let n = 0; for (let k = i - 2; k <= i + 2; k++) if (l[k] !== undefined) { s += 10 ** (l[k] / 10); n++; } return 10 * Math.log10(s / n); };
  for (const [j, i] of pairs) if (now[j] !== undefined && old[i] !== undefined) { const d = smooth(now, j) - smooth(old, i); if (Math.abs(d) >= LOUDER) off.push({ j, d }); }
  const out = [];
  for (const x of off) { const l = out[out.length - 1]; if (l && x.j - l.to <= FPS && Math.sign(l.d) === Math.sign(x.d)) { l.to = x.j; l.d = Math.abs(x.d) > Math.abs(l.d) ? x.d : l.d; } else out.push({ from: x.j, to: x.j, d: x.d }); }
  return out.filter((x) => x.to - x.from >= 2);
}

async function compareExports(oldFile, newFile, { signal, onStep = () => {} } = {}) {
  const [p, q] = [await probe(oldFile), await probe(newFile)];
  if (!p.video || !q.video) throw plainError('Both files need a picture. Pick two exported videos.');
  onStep('Reading the old version');
  const a = await greyFrames(oldFile, { fps: FPS, w: W, h: H, signal });
  onStep('Reading the new version');
  const b = await greyFrames(newFile, { fps: FPS, w: W, h: H, signal });
  onStep('Comparing the picture');
  const { changes, pairs } = lineUp(a, b);
  onStep('Comparing the sound');
  const sound = p.audio && q.audio ? soundChanges(await levels(oldFile, signal), await levels(newFile, signal), pairs) : [];

  const findings = [];
  const add = (at, title, detail) => findings.push({ level: 'info', at, title, detail });
  const t = (f) => f / FPS;
  for (const c of changes) {
    const gained = c.to - c.from; const lost = c.oldTo - c.oldFrom;
    if (Math.max(gained, lost) < 2) continue; // one odd quarter second is the encoder
    const secs = (n) => `${Math.round(t(n) * 10) / 10} seconds`;
    if (gained < 2) add(t(c.from), `Taken out at ${timecode(t(c.from))}`, `${secs(lost)} are gone. They were at ${range(t(c.oldFrom), t(c.oldTo))} in the old version.`);
    else if (lost < 2) add(t(c.from), `Added at ${range(t(c.from), t(c.to))}`, `${secs(gained)} that were not in the old version.`);
    else add(t(c.from), `Picture changed at ${range(t(c.from), t(c.to))}`, `It was at ${range(t(c.oldFrom), t(c.oldTo))} in the old version.`);
  }
  for (const s of sound) add(t(s.from), `Sound is ${s.d > 0 ? 'louder' : 'quieter'} at ${range(t(s.from), t(s.to + 1))}`, `By about ${Math.round(Math.abs(s.d))} dB. The picture is the same.`);
  findings.sort((x, y) => x.at - y.at);
  const n = findings.length;
  return { result: 'ok', keepOrder: true, headline: n ? `${n} change${n === 1 ? '' : 's'} found` : 'No changes found', length: `${timecode(p.duration)}, now ${timecode(q.duration)}`, findings };
}

module.exports = { compareExports, lineUp };
