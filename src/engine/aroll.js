'use strict';
// "A-roll clips placed": which clips from the Grok pre-cut are in the export, and which are not.
const fs = require('node:fs/promises');
const path = require('node:path');
const { readPack } = require('./precut-xml');
const { openVideo, findClip } = require('./match');
const { timecode } = require('./format');

const PLACED = 0.85;  // tuned on a made-up edit: placed clips scored 0.88 and up, missing ones under 0.75
const MAYBE = 0.75;
const VIDEO = /\.(mp4|mov|mkv|m4v|avi|webm|mxf|ts|m2ts|wmv|flv|mpg|mpeg)$/i;
const SLATE = /^missing video\b/i;

async function videosUnder(dir, depth = 4) {
  const out = [];
  for (const d of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, d.name);
    if (d.isDirectory() && depth > 0) out.push(...await videosUnder(p, depth - 1));
    else if (d.isFile() && VIDEO.test(d.name)) out.push(p);
  }
  return out;
}

const stem = (f) => path.basename(f, path.extname(f)).toLowerCase();
const plainStem = (f) => stem(f).replace(/\.cfr30$/, '').replace(/[^a-z0-9]+/g, ' ').trim();
// "S01E03", "1x03", "Season 1 Episode 3" to "1-3"
function episodeOf(text) {
  const m = text.match(/\bs(\d{1,2})[\s._-]*e(\d{1,4})\b/i) || text.match(/\bseason\s*(\d{1,2})\W+episode\s*(\d{1,4})\b/i) || text.match(/\b(\d{1,2})x(\d{2,4})\b/i);
  return m ? `${Number(m[1])}-${Number(m[2])}` : null;
}

// Where to look at a piece's picture: { file, from }. Null when it is not on this computer,
// or when more than one file could be the one.
function locate(clip, piece, videos) {
  if (!SLATE.test(piece.media.name)) {
    const same = videos.find((v) => path.basename(v).toLowerCase() === piece.media.name.toLowerCase());
    if (same) return { file: same, from: piece.from };
    // A pack file is a stretch of an episode, named with where it starts: "Show S1E02 [00-05-39].mp4"
    const cut = piece.media.name.match(/^(.*?)\s*\[(\d+)-(\d+)-(\d+)\]\.\w+$/);
    if (cut) {
      const whole = videos.filter((v) => plainStem(v) === plainStem(`${cut[1]}.mp4`));
      if (whole.length === 1) return { file: whole[0], from: Number(cut[2]) * 3600 + Number(cut[3]) * 60 + Number(cut[4]) + piece.from };
    }
    return null;
  }
  // An empty slot in the pre-cut. The editor's own footage may have the episode.
  if (!clip.written) return null;
  const ep = episodeOf(clip.label) || episodeOf(clip.source);
  let fits;
  if (ep) fits = videos.filter((v) => episodeOf(path.basename(v)) === ep);
  else {
    const words = clip.source.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w.length > 2);
    fits = words.length ? videos.filter((v) => { const has = new Set(plainStem(v).split(' ')); return words.every((w) => has.has(w)); }) : [];
  }
  return fits.length === 1 ? { file: fits[0], from: clip.written.from, length: clip.written.to - clip.written.from } : null;
}

// Clips that sit out of script order: everything outside the longest run that is in order.
function outOfOrder(placed) {
  const best = placed.map(() => 1); const prev = placed.map(() => -1);
  let last = -1;
  placed.forEach((c, i) => {
    for (let j = 0; j < i; j++) if (placed[j].found <= c.found && best[j] + 1 > best[i]) { best[i] = best[j] + 1; prev[i] = j; }
    if (last < 0 || best[i] > best[last]) last = i;
  });
  const keep = new Set();
  for (let i = last; i >= 0; i = prev[i]) keep.add(i);
  return placed.filter((_, i) => !keep.has(i));
}

// Roughly when a clip should show up in the export, going by the placed clips around it.
function expectedAt(clip, steady, videoSeconds) {
  const before = steady.filter((c) => c.at < clip.at).pop();
  const after = steady.find((c) => c.at > clip.at);
  let t;
  if (before && after) t = before.found + ((clip.at - before.at) / (after.at - before.at)) * (after.found - before.found);
  else if (before) t = before.found + clip.at - before.at;
  else if (after) t = after.found - (after.at - clip.at);
  else t = clip.at;
  return Math.min(Math.max(0, t), videoSeconds);
}

async function arollFindings(exportFile, xmlFile, footageDir, { signal, onStep = () => {} } = {}) {
  onStep('Reading the pre-cut');
  const clips = await readPack(xmlFile);
  const videos = await videosUnder(path.dirname(xmlFile), 1);
  if (footageDir) for (const v of await videosUnder(footageDir)) if (!videos.includes(v) && path.resolve(v) !== path.resolve(exportFile)) videos.push(v);
  onStep('Reading the export for the A-roll check');
  const video = await openVideo(exportFile, { signal });

  for (const [i, c] of clips.entries()) {
    if (signal && signal.aborted) throw new Error('stopped');
    onStep(`Looking for A-roll clip ${i + 1} of ${clips.length}`);
    c.score = null;
    for (const p of c.pieces) {
      const src = locate(c, p, videos);
      if (!src) continue;
      const r = await findClip(video, src.file, src.from, Math.min(src.length || p.length, 30), { signal }).catch((e) => { if (signal && signal.aborted) throw e; return null; });
      if (r && (c.score === null || r.score > c.score)) { c.score = r.score; c.found = r.at; }
      if (c.score >= PLACED) break;
    }
  }
  const slate = videos.find((v) => SLATE.test(path.basename(v)));
  const left = slate ? await findClip(video, slate, 0, 3, { signal }).catch(() => null) : null;
  return report(clips, video.seconds, left && left.score > 0.95 ? left.at : null);
}

function report(clips, videoSeconds, slateAt) {
  const out = [];
  const add = (level, title, detail = '') => out.push({ level, title, detail });
  const checked = clips.filter((c) => c.score !== null);
  const placed = checked.filter((c) => c.score >= PLACED);
  const maybe = checked.filter((c) => c.score >= MAYBE && c.score < PLACED);
  const missing = checked.filter((c) => c.score < MAYBE);
  const unseen = clips.filter((c) => c.score === null);
  const odd = outOfOrder(placed);
  const steady = placed.filter((c) => !odd.includes(c));
  const when = (c) => timecode(expectedAt(c, steady, videoSeconds));
  const where = (c) => [c.section && `Script section: ${c.section}.`, c.line && `It goes with the line "${c.line.length > 140 ? `...${c.line.slice(-140).replace(/^\S*\s/, '')}` : c.line}"`].filter(Boolean).join(' ');

  if (slateAt !== null) add('fail', `The "Missing video" card is still in the video at ${timecode(slateAt)}`, 'Put the real clip over it.');
  const level = missing.length >= 3 ? 'fail' : 'warn';
  if (checked.length) add(missing.length ? level : maybe.length ? 'warn' : 'ok', `${placed.length} of ${clips.length} A-roll clips placed`);
  for (const c of missing) add(level, `A-roll clip ${c.number} is missing: ${c.label}`, `It should be at about ${when(c)}. ${where(c)}`.trim());
  for (const c of maybe) add('warn', `Check A-roll clip ${c.number}: ${c.label}`, `Something like it is at ${timecode(c.found)}, but it is not a clear match. ${where(c)}`.trim());
  for (const c of odd) add('warn', `A-roll clip ${c.number} is out of script order: ${c.label}`, `It is at ${timecode(c.found)}. The script puts it at about ${when(c)}.`);
  if (unseen.length) {
    add('warn', `${unseen.length} A-roll clip${unseen.length === 1 ? '' : 's'} could not be checked`,
      `CCC does not have the picture for: ${unseen.map((c) => `${c.number} (${c.label}, about ${when(c)})`).join(', ')}. Add your footage folder, or look at these yourself.`);
  }
  return out;
}

module.exports = { arollFindings, report, locate, outOfOrder, episodeOf };
