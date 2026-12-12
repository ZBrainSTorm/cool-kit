'use strict';
// Downloads the Drive links from a script through the editor's own browser.
//
// Cool Kit opens each link in the browser the editor is already signed in to. The
// browser does the download. Windows notes the web address every downloaded file came
// from (the "mark of the web"), and that address holds the Drive file id, so each file
// is matched to its link by id. A file without a matching id is never guessed at.
// No passwords, cookies or tokens are read, stored or sent.
const fs = require('node:fs/promises');
const path = require('node:path');
const { plainError } = require('./docx-links');

const MEDIA = new Set(['.mp4', '.mkv', '.mov', '.avi', '.webm', '.m4v', '.wmv', '.flv', '.mpeg', '.mpg', '.ts', '.m2ts', '.mts', '.3gp', '.mxf', '.vob',
  '.zip', '.rar', '.7z', '.mp3', '.wav', '.aac', '.m4a', '.ogg']);
const PARTIAL = /\.(part|crdownload|tmp|opdownload|download)$/i;
const MANIFEST = 'download_manifest.json'; // same name and shape as John's script, so its folders carry on
const STEADY_MS = 3000;
const STUCK_MS = 2 * 60 * 1000;

// The web address that starts this item's download, or the folder's own page.
// Only ever built from a checked id, never from the raw text in the script.
function openUrl(item, account) {
  const q = new URLSearchParams();
  if (item.kind === 'file') { q.set('export', 'download'); q.set('id', item.id); }
  if (item.resourcekey) q.set('resourcekey', item.resourcekey);
  if (Number.isInteger(account)) q.set('authuser', String(account));
  const base = item.kind === 'file' ? 'https://drive.google.com/uc' : `https://drive.google.com/drive/folders/${item.id}`;
  return q.size ? `${base}?${q}` : base;
}

// The Drive file id in the browser's note on a downloaded file, or null.
function idFromMark(mark) {
  const m = /^HostUrl=(.+)$/mi.exec(mark.replace(/\0/g, ''));
  if (!m) return null;
  let u;
  try { u = new URL(m[1].trim()); } catch { return null; }
  if (u.protocol !== 'https:' || !(u.hostname === 'drive.google.com' || u.hostname === 'drive.usercontent.google.com')) return null;
  const id = u.searchParams.get('id') || '';
  return /^[\w-]{10,200}$/.test(id) ? id : null;
}
async function readMark(file) {
  try { return await fs.readFile(`${file}:Zone.Identifier`, 'utf8'); } catch { return ''; }
}

const exists = (p) => fs.access(p).then(() => true, () => false);

async function freeName(dir, name, id) {
  const { name: stem, ext } = path.parse(name);
  for (let i = 0; ; i++) {
    const tail = i === 0 ? '' : i === 1 ? `_${id.slice(0, 8)}` : `_${id.slice(0, 8)}_${i}`;
    const p = path.join(dir, `${stem}${tail}${ext}`);
    if (!(await exists(p))) return p;
  }
}

// Moves a file without ever writing over another one. Across drives it copies,
// checks the size, and only then removes the first copy.
async function moveFile(from, dir, id) {
  const { size } = await fs.stat(from);
  const to = await freeName(dir, path.basename(from), id);
  try { await fs.rename(from, to); } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    const part = `${to}.part`;
    try {
      await fs.copyFile(from, part);
      if ((await fs.stat(part)).size !== size) throw new Error('copy came out a different size');
      await fs.rename(part, to);
    } catch (err) { await fs.rm(part, { force: true }); throw err; }
    await fs.unlink(from).catch(() => {}); // a leftover copy in Downloads does no harm
  }
  return { name: path.basename(to), bytes: size };
}

async function readManifest(outDir) {
  let text;
  try { text = await fs.readFile(path.join(outDir, MANIFEST), 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw plainError('Cool Kit could not read its download list in that folder.');
  }
  try {
    const m = JSON.parse(text);
    if (m && typeof m === 'object' && !Array.isArray(m)) return m;
  } catch { /* fall through */ }
  throw plainError(`The ${MANIFEST} file in that folder is damaged. Pick another folder, or move that file out and try again.`);
}
async function writeManifest(outDir, data) {
  const p = path.join(outDir, MANIFEST);
  await fs.writeFile(`${p}.tmp`, JSON.stringify(data, null, 2));
  await fs.rename(`${p}.tmp`, p);
}

// Finished means every file is still in the folder at the size it was saved with.
async function isDone(outDir, entry) {
  if (!entry || entry.status !== 'downloaded' || !Array.isArray(entry.files) || !entry.files.length) return false;
  for (const f of entry.files) {
    if (!f || typeof f.name !== 'string' || path.basename(f.name) !== f.name) return false;
    const st = await fs.stat(path.join(outDir, f.name)).catch(() => null);
    if (!st || !st.isFile() || st.size !== f.bytes) return false;
  }
  return true;
}

/* One run over a script's links.
   States: queued, waiting (open in the browser), saved, skipped, review (odd file), failed. */
async function startRun({ items, outDir, watchDir, account = null, atOnce = 5, open, onChange = () => {}, now = Date.now, markOf = readMark }) {
  const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  if (same(outDir, watchDir)) throw plainError('Pick a different folder to save into. It cannot be the one your browser downloads to.');
  const watched = await fs.stat(watchDir).catch(() => null);
  if (!watched || !watched.isDirectory()) throw plainError('Cool Kit could not find your browser\'s download folder. Pick it and try again.');
  await fs.mkdir(outDir, { recursive: true });
  const manifest = await readManifest(outDir);

  const rows = new Map();
  for (const item of items) {
    const old = manifest[item.key];
    const done = await isDone(outDir, old);
    rows.set(item.key, {
      item, state: done ? 'saved' : 'queued', files: done ? old.files : [], note: '',
      // Opened in an earlier run: that download may have finished while Cool Kit was closed.
      openedAt: !done && old && Number.isFinite(old.opened_at) ? old.opened_at : null,
    });
  }

  const seen = new Map();    // file name -> { sig, since }
  const odd = new Set();     // file signatures already reported as the wrong type
  let running = { files: 0, bytes: 0 };
  let stopped = false;
  let chain = Promise.resolve(); // one thing at a time, so a file is never moved twice
  const locked = (fn) => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };

  const view = () => ({
    stopped, running, outDir,
    finished: [...rows.values()].every((r) => ['saved', 'skipped'].includes(r.state)),
    rows: [...rows.values()].map((r) => ({ key: r.item.key, kind: r.item.kind, label: r.item.label, id: r.item.id, state: r.state, note: r.note, files: r.files })),
  });
  const save = (r, status, reason) => {
    const entry = { status, url: openUrl(r.item, null), files: r.files };
    if (reason) entry.reason = reason;
    if (r.openedAt) entry.opened_at = r.openedAt;
    manifest[r.item.key] = entry;
    return writeManifest(outDir, manifest);
  };

  async function openRow(r) {
    r.state = 'waiting'; r.note = ''; r.shownAt = now();
    r.openedAt = r.openedAt || now();
    await save(r, 'in_progress');
    try { await open(openUrl(r.item, account)); } catch {
      r.state = 'failed'; r.note = 'Your browser did not open.';
      await save(r, 'pending', r.note);
    }
  }

  // Whole files in the browser's folder that have stopped changing, plus what is still coming down.
  async function look() {
    const files = new Map();
    for (const d of await fs.readdir(watchDir, { withFileTypes: true })) {
      if (!d.isFile()) continue;
      const st = await fs.stat(path.join(watchDir, d.name)).catch(() => null);
      if (st) files.set(d.name, st);
    }
    const oldest = Math.min(...[...rows.values()].map((r) => r.openedAt || Infinity));
    running = { files: 0, bytes: 0 };
    const ready = [];
    for (const [name, st] of files) {
      const when = Math.max(st.mtimeMs, st.birthtimeMs);
      if (PARTIAL.test(name)) {
        if (now() - st.mtimeMs < 10 * 60 * 1000) { running.files++; running.bytes += st.size; }
        continue;
      }
      if (when < oldest - 5000 || st.size === 0 || files.has(`${name}.part`)) continue;
      const sig = `${name}|${st.size}|${st.mtimeMs}`;
      const was = seen.get(name);
      if (!was || was.sig !== sig) { seen.set(name, { sig, since: now() }); continue; }
      if (now() - was.since < STEADY_MS) continue;
      if (was.id === undefined) was.id = idFromMark(await markOf(path.join(watchDir, name)));
      if (was.id) ready.push({ name, id: was.id, when, sig });
    }
    return ready;
  }

  async function take(r, paths) {
    const got = [];
    try {
      for (const p of paths) { got.push(await moveFile(p, outDir, r.item.id)); }
    } catch (e) {
      r.files = r.files.concat(got);
      r.state = 'failed';
      r.note = e.code === 'ENOSPC' ? 'There is no space left in the folder you save to.' : 'It downloaded, but Cool Kit could not move it. It is still in your downloads folder.';
      await save(r, 'pending', r.note);
      return;
    }
    r.files = r.files.concat(got);
    r.state = 'saved'; r.note = '';
    await save(r, 'downloaded');
  }

  async function tick() {
    if (stopped) return;
    for (const f of await look()) {
      const r = rows.get(`file:${f.id}`);
      if (!r || !r.openedAt || f.when < r.openedAt - 5000 || ['saved', 'failed'].includes(r.state)) continue;
      if (odd.has(f.sig)) continue;
      if (!MEDIA.has(path.extname(f.name).toLowerCase())) {
        odd.add(f.sig);
        r.state = 'review'; r.note = `The browser saved "${f.name}", which is not a video, audio or zip file. Cool Kit left it in your downloads folder.`;
        await save(r, 'needs_review', 'Unexpected download type.');
        continue;
      }
      await take(r, [path.join(watchDir, f.name)]);
    }
    // A link nobody has dealt with for a while, with nothing coming down, stops holding up the rest.
    const stuck = (r) => running.files === 0 && now() - r.shownAt > STUCK_MS;
    const waiting = [...rows.values()].filter((r) => r.state === 'waiting' && !stuck(r));
    let busy = waiting.filter((r) => r.item.kind === 'file').length;
    let folder = waiting.some((r) => r.item.kind === 'folder'); // folders need the editor, so one at a time
    for (const r of rows.values()) {
      if (stopped) break;
      if (r.state !== 'queued' || (r.item.kind === 'folder' ? folder : busy >= atOnce)) continue;
      // Give a download left over from last time a moment to be noticed before opening it again.
      if (r.openedAt && !r.checked) { r.checked = now(); continue; }
      if (r.checked && now() - r.checked < STEADY_MS * 2) continue;
      await openRow(r);
      if (r.item.kind === 'folder') folder = true; else busy++;
    }
  }

  const need = (key) => { const r = rows.get(key); if (!r) throw plainError('That link is not in this list.'); return r; };
  const act = (fn) => locked(async () => { if (stopped) throw plainError('The download was stopped. Press Download to carry on.'); await fn(); onChange(view()); });

  return {
    view,
    tick: () => locked(async () => { await tick(); onChange(view()); }),
    reopen: (key) => act(async () => { const r = need(key); if (r.state !== 'saved') await openRow(r); }),
    skip: (key) => act(async () => {
      const r = need(key);
      if (r.state === 'saved') return;
      r.state = 'skipped'; r.note = '';
      await save(r, 'skipped', 'Skipped by user.');
    }),
    // The editor says which files belong to a link: for folders, and for browsers that leave no note.
    assign: (key, files) => act(async () => {
      const r = need(key);
      if (r.state === 'saved' || !files.length) return;
      for (const f of files) {
        const name = path.basename(f);
        if (PARTIAL.test(name) || await exists(`${f}.part`)) throw plainError(`"${name}" is still downloading.`);
        if (!MEDIA.has(path.extname(name).toLowerCase())) throw plainError(`"${name}" is not a video, audio or zip file.`);
        if (same(path.dirname(f), outDir)) throw plainError(`"${name}" is already in the folder you save to.`);
        const id = idFromMark(await markOf(f));
        if (r.item.kind === 'file' && id && id !== r.item.id) throw plainError(`"${name}" came from a different Drive link.`);
        const st = await fs.stat(f).catch(() => null);
        if (!st || !st.isFile() || st.size === 0) throw plainError(`Cool Kit could not read "${name}".`);
      }
      await take(r, files);
    }),
    stop: () => { stopped = true; return locked(async () => onChange(view())); },
  };
}

module.exports = { startRun, openUrl, idFromMark, readManifest, isDone, MANIFEST };
