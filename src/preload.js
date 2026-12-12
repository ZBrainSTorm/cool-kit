'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('coolkit', {
  pickFile: (kind) => ipcRenderer.invoke('pick-file', kind),
  pathOf: (file) => webUtils.getPathForFile(file),
  presubmit: (file, options) => ipcRenderer.invoke('presubmit', file, options),
  balance: (files) => ipcRenderer.invoke('balance', files),
  clean: (file, strength) => ipcRenderer.invoke('clean', file, strength),
  showFile: (file) => ipcRenderer.invoke('show-file', file),
  dl: {
    script: (file) => ipcRenderer.invoke('dl-script', file),
    folder: (which) => ipcRenderer.invoke('dl-folder', which),
    start: (options) => ipcRenderer.invoke('dl-start', options),
    skip: (key) => ipcRenderer.invoke('dl-skip', key),
    reopen: (key) => ipcRenderer.invoke('dl-reopen', key),
    assign: (key) => ipcRenderer.invoke('dl-assign', key),
    stop: () => ipcRenderer.invoke('dl-stop'),
    show: () => ipcRenderer.invoke('dl-show'),
    onChange: (fn) => ipcRenderer.on('dl-change', (_e, v) => fn(v)),
    onError: (fn) => ipcRenderer.on('dl-error', (_e, t) => fn(t)),
  },
  find: {
    state: () => ipcRenderer.invoke('find-state'),
    folder: (which, given) => ipcRenderer.invoke('find-folder', which, given),
    index: () => ipcRenderer.invoke('find-index'),
    stop: () => ipcRenderer.invoke('find-stop'),
    search: (line, where, show) => ipcRenderer.invoke('find-search', line, where, show),
    still: (i) => ipcRenderer.invoke('find-still', i),
    show: (i) => ipcRenderer.invoke('find-show', i),
    onStep: (fn) => ipcRenderer.on('find-step', (_e, t) => fn(t)),
  },
  preset: () => ipcRenderer.invoke('preset'),
  copy: (t) => ipcRenderer.invoke('copy', t),
  stop: () => ipcRenderer.invoke('stop'),
  version: () => ipcRenderer.invoke('version'),
  onStep: (fn) => ipcRenderer.on('step', (_e, text) => fn(text)),
  onUpdateReady: (fn) => ipcRenderer.on('update-ready', () => fn()),
});
