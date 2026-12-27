// The only bridge between the page and the main process.
'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('ws', {
  platform: process.platform,
  load: () => ipcRenderer.invoke('ws:load'),
  save: (workspace) => ipcRenderer.send('ws:save', workspace),
  saveNow: (workspace) => ipcRenderer.invoke('ws:saveNow', workspace),
  openWindow: (folder, workspace) => ipcRenderer.invoke('ws:openWindow', folder, workspace),
  quit: () => ipcRenderer.send('app:quit'),
  reload: () => ipcRenderer.send('ui:reload'),
  reset: () => ipcRenderer.invoke('ws:reset'),
  resetTerminals: () => ipcRenderer.invoke('pty:reset'),
  spawn: (opts) => ipcRenderer.invoke('pty:spawn', opts),
  write: (id, data) => ipcRenderer.send('pty:write', id, data),
  resize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
  kill: (id) => ipcRenderer.send('pty:kill', id),
  files: {
    list: (dir) => ipcRenderer.invoke('fs:list', dir),
    read: (file) => ipcRenderer.invoke('fs:read', file),
    stat: (file) => ipcRenderer.invoke('fs:stat', file),
    write: (file, text) => ipcRenderer.invoke('fs:write', file, text),
    reveal: (file) => ipcRenderer.send('fs:reveal', file),
    expand: (p) => ipcRenderer.invoke('fs:expand', p),
    pickFolder: (start) => ipcRenderer.invoke('fs:pickFolder', start),
    pickFile: (start, filters) => ipcRenderer.invoke('fs:pickFile', start, filters),
    // The path of a file dropped from Windows Explorer (Finder): pages only get a File object.
    pathFor: (file) => { try { return webUtils.getPathForFile(file) || null; } catch { return null; } },
  },
  search: {
    list: (root) => ipcRenderer.invoke('search:list', root),
    files: (root, query, opts) => ipcRenderer.invoke('search:files', root, query, opts),
    rootFor: (file, fallback) => ipcRenderer.invoke('search:rootFor', file, fallback),
  },
  edits: {
    apply: (files) => ipcRenderer.invoke('edits:apply', files),
    undo: (id) => ipcRenderer.invoke('edits:undo', id),
  },
  csharp: {
    ask: (method, params, key) => ipcRenderer.invoke('csharp:ask', method, params, key),
    restore: (file) => ipcRenderer.invoke('csharp:restore', file),
    text: (file, text) => ipcRenderer.send('csharp:text', file, text),
    onState: (cb) => ipcRenderer.on('csharp:state', (_e, target, state) => cb(target, state)),
  },
  vsmicro: {
    render: (file) => ipcRenderer.invoke('vsmicro:render', file),
    build: (file) => ipcRenderer.invoke('vsmicro:build', file),
    assembly: (file) => ipcRenderer.invoke('vsmicro:assembly', file),
    renderable: (file) => ipcRenderer.invoke('vsmicro:renderable', file),
  },
  openExternal: (url) => ipcRenderer.send('open:external', url),
  pipSources: () => ipcRenderer.invoke('pip:sources'),
  ollamaModels: (host) => ipcRenderer.invoke('ollama:models', host),
  onData: (cb) => ipcRenderer.on('pty:data', (_e, id, data) => cb(id, data)),
  onExit: (cb) => ipcRenderer.on('pty:exit', (_e, id, code) => cb(id, code)),
  onReset: (cb) => ipcRenderer.on('ui:reset', () => cb()),
  onOverseer: (cb) => ipcRenderer.on('overseer:watching', (_e, on) => cb(on)),
  log: {
    state: () => ipcRenderer.invoke('log:state'),
    enable: (on) => ipcRenderer.invoke('log:enable', on),
    pickDir: () => ipcRenderer.invoke('log:pickDir'),
    openDir: () => ipcRenderer.invoke('log:open'),
    lines: (batch) => ipcRenderer.send('log:lines', batch),
    event: (text) => ipcRenderer.send('log:event', text),
    onState: (cb) => ipcRenderer.on('log:state', (_e, st) => cb(st)),
  },
});
