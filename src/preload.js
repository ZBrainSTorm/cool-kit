'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('coolkit', {
  pickFile: () => ipcRenderer.invoke('pick-file'),
  pathOf: (file) => webUtils.getPathForFile(file),
  presubmit: (file, options) => ipcRenderer.invoke('presubmit', file, options),
  balance: (files) => ipcRenderer.invoke('balance', files),
  clean: (file, strength) => ipcRenderer.invoke('clean', file, strength),
  showFile: (file) => ipcRenderer.invoke('show-file', file),
  stop: () => ipcRenderer.invoke('stop'),
  version: () => ipcRenderer.invoke('version'),
  onStep: (fn) => ipcRenderer.on('step', (_e, text) => fn(text)),
  onUpdateReady: (fn) => ipcRenderer.on('update-ready', () => fn()),
});
