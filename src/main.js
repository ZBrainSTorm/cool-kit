'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard } = require('electron');
const path = require('node:path');
const { presubmitCheck } = require('./engine/presubmit');
const { balanceCheck } = require('./engine/balance');
const { cleanVoice } = require('./engine/cleaner');
const { compareExports } = require('./engine/compare');
const { scriptLinks } = require('./engine/docx-links');
const { startRun, readManifest, isDone } = require('./engine/downloads');
const { browsers, openWith } = require('./browsers');
const { Looker, hasModel } = require('./engine/look');
const { buildIndex, indexesIn, searchIndex, stillFrom, videosIn, FOLDER } = require('./engine/clip-index');
const { makePreset, PRESET_NAME } = require('./engine/preset');
const fs = require('node:fs');
const pkg = require('../package.json');

let win = null;
let running = null; // AbortController of the check in progress

function createWindow() {
  win = new BrowserWindow({
    width: 980,
    height: 720,
    minWidth: 760,
    minHeight: 560,
    backgroundColor: '#F6F6F3',
    autoHideMenuBar: true,
    title: 'CCC, Clickable Cool Kit',
    icon: path.join(__dirname, 'renderer', 'brand', 'app-icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // The app shows local pages only. Links never open inside it.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

const MEDIA = [{ name: 'Video and audio', extensions: ['mp4', 'mov', 'mkv', 'mxf', 'avi', 'webm', 'wav', 'mp3', 'aac', 'm4a', 'aif', 'aiff', 'flac'] }];

const KINDS = {
  script: { properties: ['openFile'], filters: [{ name: 'Word script', extensions: ['docx'] }] },
  pack: { properties: ['openFile'], filters: [{ name: 'Grok pre-cut XML', extensions: ['xml'] }] },
  footage: { properties: ['openDirectory'] },
  project: { properties: ['openFile'], filters: [{ name: 'Premiere project', extensions: ['prproj'] }] },
};

ipcMain.handle('pick-file', async (_e, kind) => {
  const r = await dialog.showOpenDialog(win, KINDS[kind] || { properties: ['openFile'], filters: MEDIA });
  return r.canceled ? null : r.filePaths[0];
});

async function guarded(job) {
  if (running) running.abort();
  const mine = new AbortController();
  running = mine;
  const onStep = (text) => { if (win && running === mine) win.webContents.send('step', text); };
  try {
    return { ok: true, report: await job(mine.signal, onStep) };
  } catch (e) {
    if (mine.signal.aborted) return { ok: false, stopped: true };
    if (e.plain) return { ok: false, error: e.plain };
    return { ok: false, error: 'CCC could not read that file. Is it a finished video or audio file?', technical: String(e.message || e).slice(0, 300) };
  } finally {
    if (running === mine) running = null;
  }
}

function text(v) { return typeof v === 'string' && v.length > 0 && v.length < 2000 ? v : null; }

ipcMain.handle('presubmit', (_e, file, options) => {
  const f = text(file);
  if (!f) return { ok: false, error: 'Pick a video first.' };
  const o = options && typeof options === 'object' ? options : {};
  const clean = {};
  if (Number.isInteger(o.width) && Number.isInteger(o.height)) { clean.width = o.width; clean.height = o.height; }
  const project = text(o.project); if (project) clean.project = project;
  const pack = text(o.pack); const footage = text(o.footage);
  clean.type = ['jar', 'cartoon', 'bodycam', 'other'].includes(o.type) ? o.type : 'auto';
  if (pack) { clean.pack = pack; if (footage) clean.footage = footage; }
  if (o.fps === null || (typeof o.fps === 'number' && o.fps > 0 && o.fps < 241)) clean.fps = o.fps;
  return guarded((signal, onStep) => presubmitCheck(f, clean, { signal, onStep }));
});

ipcMain.handle('balance', (_e, files) => {
  const picked = {};
  for (const k of ['mix', 'voice', 'music', 'clips']) { const f = text(files && files[k]); if (f) picked[k] = f; }
  if (!picked.mix && !picked.voice) return { ok: false, error: 'Add the full mix, or the voice with the music or clips.' };
  return guarded((signal, onStep) => balanceCheck(picked, {}, { signal, onStep }));
});

ipcMain.handle('compare', (_e, before, after) => {
  const a = text(before); const b = text(after);
  if (!a || !b) return { ok: false, error: 'Add both versions first.' };
  return guarded((signal, onStep) => compareExports(a, b, { signal, onStep }));
});

const cleaned = new Set(); // files this run of the app made; only these can be shown
ipcMain.handle('clean', (_e, file, strength) => {
  const f = text(file);
  if (!f) return { ok: false, error: 'Pick a voice over first.' };
  const s = ['light', 'normal', 'tight'].includes(strength) ? strength : 'normal';
  return guarded(async (signal, onStep) => {
    const r = await cleanVoice(f, { strength: s }, { signal, onStep });
    if (!r.ok) { const e = new Error(r.error); e.plain = r.error; throw e; }
    cleaned.add(r.output);
    return r;
  });
});
ipcMain.handle('show-file', (_e, file) => { if (cleaned.has(file)) shell.showItemInFolder(file); });

// --- Episode downloader ---
// It can run for hours, so it has its own state and the checks on other tabs never stop it.
let script = null;   // the links read from the dropped script
let folders = { out: null, watch: null };
let run = null;
let timer = null;

function plainly(job) {
  return job().then((v) => ({ ok: true, ...v }), (e) => ({ ok: false, error: e.plain || 'Something went wrong. Try again.', technical: e.plain ? undefined : String(e.message || e).slice(0, 300) }));
}
async function savedKeys() {
  if (!script || !folders.out) return [];
  const manifest = await readManifest(folders.out);
  const done = [];
  for (const i of script.items) if (await isDone(folders.out, manifest[i.key])) done.push(i.key);
  return done;
}
function endRun() {
  clearInterval(timer);
  const old = run;
  run = null;
  if (old) old.stop();
}

ipcMain.handle('dl-script', (_e, file) => plainly(async () => {
  const f = text(file);
  if (!f) throw Object.assign(new Error(), { plain: 'Pick a script first.' });
  const read = await scriptLinks(f);
  endRun();
  script = read;
  folders = { out: path.join(path.dirname(f), 'Footages'), watch: folders.watch || app.getPath('downloads') };
  return { ...read, folders, saved: await savedKeys(), browsers: browsers().map((b) => b.name) };
}));
ipcMain.handle('dl-folder', (_e, which) => plainly(async () => {
  if (run) throw Object.assign(new Error(), { plain: 'Stop the download before you change a folder.' });
  if (which !== 'out' && which !== 'watch') return { folders, saved: await savedKeys() };
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: folders[which] || undefined });
  if (!r.canceled) folders[which] = r.filePaths[0];
  return { folders, saved: await savedKeys() };
}));
ipcMain.handle('dl-start', (_e, options) => plainly(async () => {
  const o = options && typeof options === 'object' ? options : {};
  const keys = new Set(Array.isArray(o.keys) ? o.keys : []);
  const items = script ? script.items.filter((i) => keys.has(i.key)) : [];
  if (!items.length) throw Object.assign(new Error(), { plain: 'Tick at least one link.' });
  endRun();
  const browser = browsers().find((b) => b.name === o.browser) || null;
  const mine = await startRun({
    items, outDir: folders.out, watchDir: folders.watch,
    account: [0, 1, 2, 3].includes(o.account) ? o.account : null,
    atOnce: [1, 3, 5, 10].includes(o.atOnce) ? o.atOnce : 5,
    open: (url) => (browser ? openWith(browser, url) : shell.openExternal(url)),
    onChange: (v) => { if (win && run === mine) win.webContents.send('dl-change', v); },
  });
  run = mine;
  const beat = () => mine.tick().then(() => {
    if (run === mine && mine.view().finished) endRun();
  }, (e) => {
    if (run !== mine) return;
    endRun();
    if (win) win.webContents.send('dl-error', e.plain || 'The download stopped. Check both folders are still there, then press Download to carry on.');
  });
  timer = setInterval(beat, 1000);
  return { view: mine.view() };
}));
const onRun = (fn) => plainly(async () => {
  if (!run) throw Object.assign(new Error(), { plain: 'Nothing is downloading. Press Download first.' });
  await fn(run);
  return {};
});
ipcMain.handle('dl-skip', (_e, key) => onRun((r) => r.skip(key)));
ipcMain.handle('dl-reopen', (_e, key) => onRun((r) => r.reopen(key)));
ipcMain.handle('dl-assign', (_e, key) => onRun(async (r) => {
  const p = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], defaultPath: folders.watch });
  if (!p.canceled) await r.assign(key, p.filePaths);
}));
ipcMain.handle('dl-stop', () => { endRun(); });
ipcMain.handle('dl-show', () => { if (folders.out) shell.openPath(folders.out); });

// --- Clip finder ---
// Indexing can run for hours, so like the downloader it has its own state.
const store = () => path.join(app.getPath('userData'), 'settings.json');
function remembered() { try { return JSON.parse(fs.readFileSync(store(), 'utf8')); } catch { return {}; } }
function remember(more) { fs.writeFileSync(store(), JSON.stringify({ ...remembered(), ...more }, null, 2)); }
let looker = null;
let indexing = null;
const plain = (t) => Object.assign(new Error(t), { plain: t });
function eyes() {
  const dir = remembered().model;
  if (!hasModel(dir)) throw plain('Pick the search model folder first.');
  if (!looker || looker.dir !== dir) looker = new Looker(dir);
  return looker;
}
async function finderState() {
  const r = remembered();
  const cartoon = r.cartoon ? await indexesIn(r.cartoon) : [];
  const own = r.footage ? await indexesIn(path.join(r.footage, FOLDER)) : [];
  return {
    model: hasModel(r.model), footage: r.footage || null, cartoonFolder: r.cartoon || null, indexing: Boolean(indexing),
    videos: r.footage ? (await videosIn(r.footage).catch(() => [])).length : 0, indexed: own.length,
    shows: cartoon.map((c) => ({ name: c.name, episodes: c.episodes.length })),
  };
}
ipcMain.handle('find-state', () => plainly(finderState));
ipcMain.handle('find-folder', (_e, which, given) => plainly(async () => {
  if (!['model', 'footage', 'cartoon'].includes(which)) return finderState();
  let dir = text(given);
  if (dir && !fs.statSync(dir).isDirectory()) dir = path.dirname(dir);
  if (!dir) {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    if (r.canceled) return finderState();
    dir = r.filePaths[0];
  }
  if (which === 'model' && !hasModel(dir)) throw plain('That folder does not hold the search model.');
  if (which === 'cartoon' && !(await indexesIn(dir)).length) throw plain('That folder does not hold a cartoon index.');
  if (which === 'footage' && indexing) throw plain('Stop the indexing before you change the folder.');
  remember({ [which]: dir });
  return finderState();
}));
ipcMain.handle('find-index', () => plainly(async () => {
  if (indexing) throw plain('It is already indexing.');
  const dir = remembered().footage;
  if (!dir) throw plain('Pick your footage folder first.');
  const eye = eyes();
  const mine = new AbortController();
  indexing = mine;
  try {
    const r = await buildIndex(dir, eye, { signal: mine.signal, onStep: (t) => { if (win) win.webContents.send('find-step', t); } });
    indexing = null;
    return { ...r, state: await finderState() };
  } catch (e) {
    indexing = null;
    if (mine.signal.aborted) return { stopped: true, state: await finderState() };
    throw e;
  } finally { indexing = null; }
}));
ipcMain.handle('find-stop', () => { if (indexing) indexing.abort(); });
let hits = [];
ipcMain.handle('find-search', (_e, line, where, show) => plainly(async () => {
  const q = text(line) && line.trim().slice(0, 400);
  if (!q) throw plain('Type what you are looking for.');
  const r = remembered();
  const eye = eyes();
  const cartoon = where === 'cartoon';
  let list = cartoon ? (r.cartoon ? await indexesIn(r.cartoon) : []) : (r.footage ? await indexesIn(path.join(r.footage, FOLDER)) : []);
  if (cartoon && show) list = list.filter((x) => x.name === show);
  if (!list.length) throw plain(cartoon ? 'Pick the cartoon index folder first.' : 'Index your footage first.');
  const found = await searchIndex(list, await eye.text(q));
  // A cartoon result gets a picture only when that episode is in the footage folder.
  const here = cartoon && r.footage ? new Map((await videosIn(r.footage).catch(() => [])).map((v) => [path.parse(v).name.toLowerCase(), v])) : new Map();
  hits = found.map((h) => ({ ...h, path: cartoon ? here.get(h.episode.toLowerCase()) || null : path.join(r.footage, h.file) }));
  return { hits: hits.map(({ path: p, score, ...h }) => ({ ...h, here: Boolean(p) })) };
}));
ipcMain.handle('find-still', (_e, i) => { const h = hits[i]; return h && h.path ? stillFrom(h.path, (h.from + h.to) / 2) : null; });
ipcMain.handle('find-show', (_e, i) => { const h = hits[i]; if (h && h.path) shell.showItemInFolder(h.path); });

ipcMain.handle('preset', () => plainly(async () => {
  const made = makePreset();
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), `${PRESET_NAME}.epr`), filters: [{ name: 'Premiere export preset', extensions: ['epr'] }] });
  if (r.canceled) return { canceled: true };
  fs.writeFileSync(r.filePath, made);
  shell.showItemInFolder(r.filePath);
  return { file: r.filePath };
}));

ipcMain.handle('copy', (_e, t) => { if (typeof t === 'string' && t.length < 200000) clipboard.writeText(t); });
ipcMain.handle('stop', () => { if (running) running.abort(); });
ipcMain.handle('version', () => app.getVersion());

// Self-update. Off until an address for the installers is set in package.json
// (coolKit.updateUrl). Nothing is fetched when it is empty.
function startUpdates() {
  const url = pkg.coolKit && pkg.coolKit.updateUrl;
  if (!url || !app.isPackaged) return;
  try {
    const { autoUpdater } = require('electron-updater');
    autoUpdater.setFeedURL({ provider: 'generic', url });
    autoUpdater.on('update-downloaded', () => { if (win) win.webContents.send('update-ready'); });
    autoUpdater.on('error', () => { /* a failed update check never bothers the editor */ });
    autoUpdater.checkForUpdates();
  } catch { /* updater missing: carry on without it */ }
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => { createWindow(); startUpdates(); });
  app.on('window-all-closed', () => { if (running) running.abort(); if (indexing) indexing.abort(); endRun(); app.quit(); });
}
