'use strict';
// Finds the Google Drive links in a Word script. Reads the .docx itself (a zip of
// XML files), so nothing extra has to be installed.
const fs = require('node:fs/promises');
const zlib = require('node:zlib');
const path = require('node:path');

const MAX_PART = 100 * 1024 * 1024; // no real script part is near this; stops a zip bomb
const DRIVE_HOSTS = new Set(['drive.google.com', 'drive.usercontent.google.com']);
const URL_RE = /https?:\/\/[^\s<>"“”]+/gi;
const FIELD_RE = /\bHYPERLINK\s+"?(https?:\/\/[^\s"<>]+)/gi;

function plainError(text) { const e = new Error(text); e.plain = text; return e; }

// --- zip -------------------------------------------------------------------
function zipEntries(buf) {
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error('not a zip');
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('broken zip list');
    const nameLen = buf.readUInt16LE(at + 28);
    out.set(buf.toString('utf8', at + 46, at + 46 + nameLen), {
      flags: buf.readUInt16LE(at + 8), method: buf.readUInt16LE(at + 10),
      packed: buf.readUInt32LE(at + 20), size: buf.readUInt32LE(at + 24), offset: buf.readUInt32LE(at + 42),
    });
    at += 46 + nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return out;
}

function zipRead(buf, entry) {
  if (entry.flags & 1) throw new Error('locked zip');
  if (entry.size > MAX_PART) throw new Error('part too big');
  const at = entry.offset;
  if (buf.readUInt32LE(at) !== 0x04034b50) throw new Error('broken zip part');
  const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
  const raw = buf.subarray(start, start + entry.packed);
  if (entry.method === 0) return raw.toString('utf8');
  if (entry.method === 8) return zlib.inflateRawSync(raw, { maxOutputLength: MAX_PART }).toString('utf8');
  throw new Error('unknown zip method');
}

// --- xml -------------------------------------------------------------------
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decode(s) {
  return s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (all, hex, dec, name) => {
    if (name) return NAMED[name.toLowerCase()];
    const n = hex ? parseInt(hex, 16) : Number(dec);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
  });
}
const local = (name) => name.slice(name.indexOf(':') + 1);
function attrsOf(text) {
  const out = {};
  for (const m of text.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]] = decode(m[2] ?? m[3]);
  return out;
}
// Calls back for every opening tag, closing tag and run of text.
function walk(xml, { open, close, text }) {
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<(\/?)([\w:.-]+)((?:[^<>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g;
  for (const m of xml.matchAll(re)) {
    if (m[5] !== undefined) text(decode(m[5]));
    else if (m[2]) {
      const name = local(m[2]);
      if (m[1]) close(name);
      else { open(name, attrsOf(m[3])); if (m[4]) close(name); }
    }
  }
}

function hyperlinkTargets(xml) {
  const rels = new Map();
  walk(xml, {
    open: (name, a) => {
      if (name === 'Relationship' && /^external$/i.test(a.TargetMode || '') && /\/hyperlink$/.test(a.Type || '')) rels.set(a.Id, a.Target || '');
    },
    close: () => {}, text: () => {},
  });
  return rels;
}

// Every web link in one part of the document, with the words it sits on.
function linksInPart(xml, rels) {
  const found = [];
  const paras = [];  // a text box can hold paragraphs inside a paragraph
  const hidden = []; // the w:hyperlink tags we are inside
  let inText = null;
  walk(xml, {
    open: (name, a) => {
      const p = paras[paras.length - 1];
      if (name === 'p') paras.push({ text: '', field: '', links: [] });
      else if (name === 'hyperlink') {
        const link = { url: rels.get(a['r:id']) || '', label: '' };
        hidden.push(link);
        if (p && link.url) p.links.push(link);
      } else if (name === 'fldSimple' && p) {
        for (const m of (a['w:instr'] || '').matchAll(FIELD_RE)) p.links.push({ url: m[1], label: '' });
      } else if (name === 't' || name === 'instrText') inText = name;
    },
    close: (name) => {
      if (name === 't' || name === 'instrText') inText = null;
      else if (name === 'hyperlink') hidden.pop();
      else if (name === 'p') {
        const p = paras.pop();
        if (!p) return;
        for (const m of p.field.matchAll(FIELD_RE)) p.links.push({ url: m[1], label: '' });
        for (const m of p.text.matchAll(URL_RE)) p.links.push({ url: m[0], label: '', typed: true });
        const line = p.text.replace(URL_RE, ' ').replace(/\s+/g, ' ').trim();
        for (const l of p.links) {
          const own = l.label.replace(URL_RE, ' ').replace(/\s+/g, ' ').trim();
          found.push({ url: l.url, typed: Boolean(l.typed), label: (own || line).slice(0, 90) });
        }
      }
    },
    text: (s) => {
      const p = paras[paras.length - 1];
      if (!inText || !p) return;
      if (inText === 'instrText') p.field += s;
      else { p.text += s; if (hidden.length) hidden[hidden.length - 1].label += s; }
    },
  });
  // Links on pictures and shapes have no words of their own.
  for (const url of rels.values()) found.push({ url, typed: false, label: '' });
  return found.filter((l) => /^https?:\/\//i.test(l.url)).map((l) => ({ ...l, url: l.url.replace(/[.,;:!?)\]}]+$/, '') }));
}

// --- Drive -----------------------------------------------------------------
function driveItem(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  // Google sometimes wraps a link in its own redirect address.
  if (/^(www\.)?google\.com$/.test(u.hostname) && u.pathname === '/url') {
    try { u = new URL(u.searchParams.get('q') || u.searchParams.get('url') || ''); } catch { return null; }
  }
  if (!/^https?:$/.test(u.protocol) || !DRIVE_HOSTS.has(u.hostname)) return null;
  const folder = u.pathname.match(/\/folders\/([\w-]+)/);
  const file = u.pathname.match(/\/file\/(?:u\/\d+\/)?d\/([\w-]+)/);
  const id = folder ? folder[1] : file ? file[1] : u.searchParams.get('id') || '';
  if (!/^[\w-]{10,200}$/.test(id)) return null;
  const kind = folder || u.pathname.includes('/folderview') ? 'folder' : 'file';
  const key = u.searchParams.get('resourcekey') || '';
  return { key: `${kind}:${id}`, id, kind, resourcekey: /^[\w-]{1,100}$/.test(key) ? key : '' };
}

async function scriptLinks(docx) {
  if (path.extname(docx).toLowerCase() !== '.docx') throw plainError('That is not a .docx file. In Google Docs use File, Download, Microsoft Word.');
  let buf;
  try { buf = await fs.readFile(docx); } catch { throw plainError('Cool Kit could not open that script. If it is open in Word, close it and try again.'); }
  let found;
  try {
    const zip = zipEntries(buf);
    if (!zip.has('word/document.xml')) throw new Error('no document');
    const parts = [...zip.keys()].filter((n) => /^word\/[^/]+\.xml$/.test(n)).sort();
    parts.sort((a, b) => (b === 'word/document.xml') - (a === 'word/document.xml'));
    found = parts.flatMap((part) => {
      const rel = zip.get(`word/_rels/${path.posix.basename(part)}.rels`);
      return linksInPart(zipRead(buf, zip.get(part)), rel ? hyperlinkTargets(zipRead(buf, rel)) : new Map());
    });
  } catch { throw plainError('Cool Kit could not read that script. Save it as a new .docx and try again.'); }

  const items = new Map();
  const others = new Set();
  for (const l of found) {
    const item = driveItem(l.url);
    if (!item) { others.add(l.url); continue; }
    const had = items.get(item.key);
    if (!had) items.set(item.key, { ...item, label: l.label, typed: l.typed });
    else {
      if (!had.label) had.label = l.label;
      if (!had.resourcekey) had.resourcekey = item.resourcekey;
      had.typed = had.typed && l.typed;
    }
  }
  // A link shown shortened on the page ("...file/d/1AbC...") is the same link as the full one under it.
  const all = [...items.values()];
  const list = all.filter((i) => !(i.typed && all.some((o) => o !== i && o.kind === i.kind && o.id.startsWith(i.id))));
  return { items: list.map(({ typed, ...i }) => i), others: others.size };
}

module.exports = { scriptLinks, driveItem, plainError };
