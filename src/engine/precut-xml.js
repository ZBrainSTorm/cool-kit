'use strict';
// Reads the A-roll clips out of a Grok pre-cut pack: the PRECUT.xml, and the
// clip-list CSV beside it for the script line each clip sits under.
const fs = require('node:fs/promises');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { plainError } = require('./docx-links');

const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
const inner = (xml, tag) => { const m = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`)); return m ? unxml(m[1].trim()) : null; };

function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let quoted = false;
  const t = text.replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quoted) { if (c !== '"') cell += c; else if (t[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// "1:02:03" or "02:03" to seconds
const clock = (s) => s.split(':').reduce((t, n) => t * 60 + Number(n), 0);

function pathFromUrl(url) {
  try { return fileURLToPath(url.replace(/^file:\/\/localhost\//i, 'file:///')); } catch { return null; }
}

// Returns [{ number, label, at, length, pieces: [{ media, from, length }], written }] in script order.
function clipsInXml(xml) {
  if (!/<xmeml/i.test(xml)) throw new Error('not a Premiere XML');
  const files = new Map();
  for (const m of xml.matchAll(/<file id="([^"]+)">([\s\S]*?)<\/file>/g)) {
    if (!files.has(m[1])) files.set(m[1], { name: inner(m[2], 'name') || '', path: pathFromUrl(inner(m[2], 'pathurl') || '') });
  }
  const sections = [...xml.matchAll(/<marker>\s*<name>SECTION: ([^<]*)<\/name>[\s\S]*?<in>(-?\d+)<\/in>/g)].map((m) => ({ name: unxml(m[1]), frame: Number(m[2]) }));
  const clips = new Map();
  for (const m of xml.matchAll(/<clipitem\b[^>]*>([\s\S]*?)<\/clipitem>/g)) {
    const body = m[1];
    const name = (inner(body, 'name') || '').match(/^CLIP\s+(\d+)\s*-\s*(.*)$/i);
    if (!name || /<sourcetrack>\s*<mediatype>audio/.test(body)) continue;
    const num = (tag) => Number(inner(body, tag));
    const rate = (Number(inner(body, 'timebase')) || 30) * (inner(body, 'ntsc') === 'TRUE' ? 1000 / 1001 : 1);
    const id = (body.match(/<file id="([^"]+)"/) || [])[1];
    const start = num('start'); const from = num('in'); const to = num('out');
    if (![start, from, to].every(Number.isFinite) || to <= from) continue;
    const label = name[2].replace(/^Play clip\s+\d+\s*/i, '').trim() || name[2];
    const piece = { media: files.get(id) || { name: '', path: null }, at: start / rate, from: from / rate, length: (to - from) / rate };
    const had = clips.get(name[1]);
    if (had) { if (!had.pieces.some((p) => p.at === piece.at)) had.pieces.push(piece); had.at = Math.min(had.at, piece.at); continue; }
    const range = label.match(/(\d+(?::\d{2}){1,2})\s*-\s*(\d+(?::\d{2}){1,2})\s*$/);
    const sec = sections.filter((s) => s.frame <= start).pop();
    clips.set(name[1], { number: name[1], label, at: piece.at, pieces: [piece], section: sec ? sec.name : '', line: '', source: '', written: range ? { from: clock(range[1]), to: clock(range[2]) } : null });
  }
  return [...clips.values()].sort((a, b) => a.at - b.at);
}

async function addScriptLines(clips, dir) {
  const name = (await fs.readdir(dir)).find((f) => /^clip-list.*\.csv$/i.test(f));
  if (!name) return;
  const [head, ...rows] = parseCsv(await fs.readFile(path.join(dir, name), 'utf8'));
  const col = (re) => head.findIndex((h) => re.test(h.trim()));
  const [c, line, source, section] = [col(/^clip$/i), col(/vo.?line/i), col(/^(film|episode|source)/i), col(/section/i)];
  if (c < 0) return;
  for (const r of rows) {
    const clip = clips.find((x) => Number(x.number) === Number(r[c]));
    if (!clip) continue;
    if (line >= 0) clip.line = (r[line] || '').replace(/\s+/g, ' ').trim();
    if (source >= 0) clip.source = (r[source] || '').trim();
    if (!clip.section && section >= 0) clip.section = r[section] || '';
  }
}

async function readPack(xmlFile) {
  let clips;
  try { clips = clipsInXml(await fs.readFile(xmlFile, 'utf8')); } catch { throw plainError('CCC could not read that pre-cut. Pick the file that ends in PRECUT.xml from the Grok Precut folder.'); }
  if (!clips.length) throw plainError('There are no A-roll clips in that XML. Pick the file that ends in PRECUT.xml from the Grok Precut folder.');
  await addScriptLines(clips, path.dirname(xmlFile)).catch(() => {}); // the script line is a help, not a must
  return clips;
}

module.exports = { readPack, clipsInXml, parseCsv };
