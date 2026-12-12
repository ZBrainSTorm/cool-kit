'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard } = require('electron');
const path = require('node:path');
const { presubmitCheck } = require('./engine/presubmit');
const { balanceCheck } = require('./engine/balance');
const { cleanVoice } = require('./engine/cleaner');
const { scriptLinks } = require('./engine/docx-links');
const { startRun, readManifest, isDone } = require('./engine/downloads');
const { browsers, openWith } = require('./browsers');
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
  app.on('window-all-closed', () => { if (running) running.abort(); endRun(); app.quit(); });
}
