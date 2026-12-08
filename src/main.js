'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('node:path');
const { presubmitCheck } = require('./engine/presubmit');
const { balanceCheck } = require('./engine/balance');
const { cleanVoice } = require('./engine/cleaner');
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
    title: 'Cool Kit by Clickable',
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

ipcMain.handle('pick-file', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: MEDIA });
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
    return { ok: false, error: 'Cool Kit could not read that file. Is it a finished video or audio file?', technical: String(e.message || e).slice(0, 300) };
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
  app.on('window-all-closed', () => { if (running) running.abort(); app.quit(); });
}
