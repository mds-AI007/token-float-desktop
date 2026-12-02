'use strict';
// contextBridge API for both renderer windows. It runs in a sandboxed
// preload, so it may only require 'electron'; shared formatting and
// translation code is loaded by the pages as ordinary scripts
// (../shared/format.js and ../shared/i18n.js).

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  ready: () => ipcRenderer.invoke('app:ready'),
  getState: () => ipcRenderer.invoke('state:get'),
  patchSettings: (patch) => ipcRenderer.invoke('settings:patch', patch),
  chooseDir: (provider) => ipcRenderer.invoke('settings:choose-dir', provider),
  resetDir: (provider) => ipcRenderer.invoke('settings:reset-dir', provider),
  findWsl: (provider) => ipcRenderer.invoke('settings:find-wsl', provider),
  useWsl: (provider, index) => ipcRenderer.invoke('settings:use-wsl', provider, index),
  rescan: () => ipcRenderer.invoke('settings:rescan'),
  getUsage: (provider) => ipcRenderer.invoke('settings:usage', provider ?? null),
  toggleLogin: () => ipcRenderer.invoke('settings:toggle-login'),
  expandBall: () => ipcRenderer.send('ball:expand'),
  collapse: () => ipcRenderer.send('ball:collapse'),
  drag: (x, y) => ipcRenderer.send('ball:drag', { x, y }),
  dragStart: (x, y) => ipcRenderer.send('ball:drag-start', { x, y }),
  dragEnd: () => ipcRenderer.send('ball:drag-end'),
  fitHeight: (height) => ipcRenderer.send('ball:fit-height', height),
  contextMenu: () => ipcRenderer.send('ball:menu'),
  openSettings: (page) => ipcRenderer.send('ball:open-settings', page ?? null),
  quit: () => ipcRenderer.send('ball:quit'),
  openExternal: (url) => ipcRenderer.send('open-external', url),
  onSnapshot: (callback) => ipcRenderer.on('snapshot', (_event, payload) => callback(payload)),
  onMode: (callback) => ipcRenderer.on('ball:mode', (_event, payload) => callback(payload)),
  onNavigate: (callback) => ipcRenderer.on('settings:navigate', (_event, page) => callback(page)),
  onStateChanged: (callback) =>
    ipcRenderer.on('settings:state-changed', () => callback()),
  onUsageChanged: (callback) => ipcRenderer.on('settings:usage-changed', () => callback()),
});
