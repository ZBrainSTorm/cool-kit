'use strict';
// Reads a Premiere project (.prproj, a zipped XML file) and looks for trouble: files that
// have gone missing, sequence settings off spec, clips at another frame rate, the
// "Missing video" card still on the timeline. It only reads. It never changes a project.
const fs = require('node:fs/promises');
const fss = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { plainError } = require('./docx-links');
const { timecode } = require('./format');

const TICKS = 254016000000; // Premiere counts time in these; this many make a second
const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
const inner = (b, tag) => { const m = b && b.match(new RegExp(`<${tag}>([^<]*)</${tag}>`)); return m ? unxml(m[1]) : null; };
const ref = (b, tag) => { const m = b && b.match(new RegExp(`<${tag}\\b[^>]*ObjectU?Ref="([^"]+)"`)); return m ? m[1] : null; };

function parseProject(xml) {
  const all = new Map(); const sequences = [];
  for (const m of xml.matchAll(/^\t<(\w+) ObjectU?ID="([^"]+)"[^>]*>([\s\S]*?)^\t<\/\1>/gm)) {
    all.set(m[2], { kind: m[1], body: m[3] });
    if (m[1] === 'Sequence') sequences.push(m[3]);
  }
  const get = (id, kind) => { const o = id && all.get(id); return o && (!kind || o.kind === kind) ? o.body : null; };
  return sequences.map((s) => {
    const groups = [...s.matchAll(/<Second ObjectRef="([^"]+)"/g)].map((m) => all.get(m[1])).filter(Boolean);
    const video = groups.find((g) => g.kind === 'VideoTrackGroup');
    const rect = video && (inner(video.body, 'FrameRect') || '').split(',').map(Number);
    const clips = [];
    for (const g of groups) for (const t of g.body.matchAll(/<Track Index="\d+" ObjectURef="([^"]+)"/g)) {
      for (const i of (get(t[1]) || '').matchAll(/<TrackItem Index="\d+" ObjectRef="([^"]+)"/g)) {
        const item = get(i[1]);
        const sub = get(ref(item, 'SubClip'), 'SubClip');
        const clip = get(ref(sub, 'Clip'));
        const media = get(ref(get(ref(clip, 'Source')), 'Media'), 'Media');
        if (!item || !media) continue; // titles, adjustment layers and nested sequences have no file
        const rate = Number(inner(get(ref(media, 'VideoStream')), 'FrameRate'));
        clips.push({
          name: inner(sub, 'Name') || inner(media, 'Title') || '', picture: g === video,
          start: (Number(inner(item, 'Start')) || 0) / TICKS, end: (Number(inner(item, 'End')) || 0) / TICKS,
          file: inner(media, 'ActualMediaFilePath') || inner(media, 'FilePath'), near: inner(media, 'RelativePath'),
          fps: rate > 0 ? TICKS / rate : null,
        });
      }
    }
    const rate = video && Number(inner(video.body, 'FrameRate'));
    return { name: inner(s, 'Name') || 'Sequence', width: rect ? rect[2] - rect[0] : null, height: rect ? rect[3] - rect[1] : null, fps: rate ? TICKS / rate : null, clips };
  });
}

const round = (n) => Math.round(n * 1000) / 1000;
const close = (a, b) => Math.abs(a - b) < 0.02;

function projectFindings(sequences, { dir, width = 1920, height = 1080, fps = 30, exists = fss.existsSync }) {
  const out = [];
  const add = (level, title, detail = '') => out.push({ level, title, detail });
  const used = sequences.filter((s) => s.clips.length);
  if (!used.length) return [{ level: 'warn', title: 'There is nothing on a timeline in this project', detail: '' }];
  const s = used.reduce((a, b) => (b.clips.length > a.clips.length ? b : a)); // the main edit is the one with the most on it
  add('info', `Checked the sequence "${s.name}"`, used.length > 1 ? 'It has the most clips of the sequences in this project.' : '');
  if (s.width && (s.width !== width || s.height !== height)) add('fail', `The sequence is ${s.width}x${s.height}`, `It should be ${width}x${height}.`);
  if (s.fps && fps && !close(s.fps, fps) && !(fps === 30 && close(s.fps, 29.97))) add('fail', `The sequence is ${round(s.fps)} fps`, `It should be ${fps} fps.`);

  const gone = new Map(); const known = new Map();
  for (const c of s.clips) {
    if (!c.file || !/^([a-z]:[\\/]|\\\\)/i.test(c.file)) continue;
    if (!known.has(c.file)) known.set(c.file, exists(c.file) || Boolean(c.near && dir && exists(path.resolve(dir, c.near))));
    if (!known.get(c.file) && !(gone.get(c.file) <= c.start)) gone.set(c.file, c.start);
  }
  if (gone.size) add('fail', `${gone.size} file${gone.size === 1 ? '' : 's'} on the timeline can't be found`, `${[...gone].slice(0, 8).map(([f, t]) => `${path.win32.basename(f)} (first at ${timecode(t)})`).join(', ')}${gone.size > 8 ? ` and ${gone.size - 8} more` : ''}. Relink them in Premiere.`);
  else add('ok', 'Every file on the timeline is there');

  const cards = s.clips.filter((c) => c.picture && /^missing video\b/i.test(path.win32.basename(c.file || '')));
  if (cards.length) add('fail', `The "Missing video" card is still on the timeline ${cards.length === 1 ? 'once' : `${cards.length} times`}`, `At ${cards.slice(0, 10).map((c) => timecode(c.start)).join(', ')}${cards.length > 10 ? ' and more' : ''}. Put the real clips there.`);

  const other = s.clips.filter((c) => c.picture && c.fps && s.fps && !close(c.fps, s.fps) && !cards.includes(c));
  if (other.length) {
    const rates = new Map(); for (const c of other) rates.set(round(c.fps), (rates.get(round(c.fps)) || 0) + 1);
    add('info', `${other.length} clip${other.length === 1 ? ' has' : 's have'} a different frame rate from the sequence`, `${[...rates].map(([r, n]) => `${n} at ${r} fps`).join(', ')}. The sequence is ${round(s.fps)} fps. Watch these for stutter.`);
  }
  return out;
}

async function checkProject(file, options = {}) {
  let sequences;
  try {
    const raw = await fs.readFile(file);
    sequences = parseProject((raw[0] === 0x1f ? zlib.gunzipSync(raw, { maxOutputLength: 1024 ** 3 / 2 }) : raw).toString('utf8'));
    if (!sequences.length) throw new Error('no sequences');
  } catch { throw plainError('CCC could not read that Premiere project. Save it in Premiere and pick the .prproj file again.'); }
  return projectFindings(sequences, { ...options, dir: path.dirname(file) });
}

module.exports = { checkProject, parseProject, projectFindings };
