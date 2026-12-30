// Main process: the window, the saved layout and the terminals (one pseudo-terminal per tab).
'use strict';
const { app, BrowserWindow, ipcMain, Menu, shell, dialog, desktopCapturer, webContents } = require('electron');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const pty = require('@lydell/node-pty');
const {
  defaultWorkspace, isWorkspace, migrateWorkspace, resolveCwd, expandHome, sortEntries, looksBinary, shellFor, commandLine,
} = require('./core');
const { safeModel, safeHost } = require('./renderer/layout');
const { startOverseer } = require('./overseer/capture');
const { createLogger } = require('./logger');
const { APP_ID, windowDetails, repairShortcuts } = require('./taskbar');
const { openAtClose, order, toOpen } = require('./reopen');
const { listFiles, searchFiles, rootFor } = require('./search');
const { createVsMicro } = require('./vsmicro/host');
const { snapshot } = require('./vsmicro/snapshot');
const { createCsharp } = require('./csharp/host');
const edits = require('./edits');
const git = require('./git');
const fileops = require('./fileops');
const { createCs } = require('./newcs');
const { createTests } = require('./tests');
const { toRun } = require('./runproject');
const { createSettings } = require('./settings');

// The `rekih` command (bin/) is on the PATH of REKIH's own terminals. In the installed app it sits
// outside the app archive (asarUnpack), where a plain Node can run it.
const BIN_DIR = path.join(__dirname, '..', 'bin').replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked');

function terminalEnv(model, host) {
  const env = { ...process.env, COLORTERM: 'truecolor', TERM_PROGRAM: 'rekih', QWEN_MODEL: model, OLLAMA_HOST: host, REKIH_ELECTRON: process.execPath };
  // Windows spells it Path; adding a second PATH key would leave the shell to pick one.
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  env[key] = BIN_DIR + path.delimiter + (env[key] || '');
  return env;
}

// Windows shows .ico best in the taskbar; macOS and Linux take the PNG.
const ICON = path.join(__dirname, '..', 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
const MAX_OPEN_BYTES = 5 * 1024 * 1024; // the editor and the preview refuse bigger files
const terms = new Map(); // tab id -> pty
const termOwner = new Map(); // tab id -> id of the webContents (window) that runs it
// Every REKIH window: webContents id -> { win, key, project }. key '' is the main window
// (workspace.json); a project opened in a window of its own has key 'p-<hash>' (workspace-<key>.json).
const windows = new Map();
let focus = null; // the window last focused: the overseer watches it, menus act on it
let quitting = false;
let overseer = null;
let logger = null; // session logging (src/logger.js), set up when the app is ready
let vsmicro = null; // VSMicro form previews (src/vsmicro), set up when the app is ready

const stateFile = (key = '') => path.join(app.getPath('userData'), key ? `workspace-${key}.json` : 'workspace.json');
const windowsFile = () => path.join(app.getPath('userData'), 'windows.json');
const keyOf = (sender) => (windows.get(sender.id) || {}).key || '';
const windowOf = (sender) => BrowserWindow.fromWebContents(sender) || focus;
const projectKey = (folder) => 'p-' + crypto.createHash('sha1').update(path.resolve(folder).toLowerCase()).digest('hex').slice(0, 10);

// The windows open when REKIH last closed come back at the next start (src/reopen.js).
const closed = []; // windows closed so far: { key, at, used }
function savedWindowKeys() {
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(windowsFile(), 'utf8')); } catch { /* first start */ }
  return toOpen(saved, (key) => fs.existsSync(stateFile(key)));
}
function rememberWindows(keys = order([...windows.values()])) {
  try { fs.writeFileSync(windowsFile(), JSON.stringify(keys)); } catch { /* not important */ }
}

function loadWorkspace(key = '') {
  try {
    const ws = JSON.parse(fs.readFileSync(stateFile(key), 'utf8'));
    if (isWorkspace(ws)) return migrateWorkspace(ws);
  } catch { /* no saved layout yet, or unreadable: use the default */ }
  return defaultWorkspace();
}

function saveWorkspace(ws, key = '') {
  if (!isWorkspace(ws)) return;
  fs.mkdirSync(path.dirname(stateFile(key)), { recursive: true });
  const tmp = stateFile(key) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(ws, null, 2));
  fs.renameSync(tmp, stateFile(key));
}

// Stops the terminals of one window (its webContents id), or of every window.
function killAll(ownerId) {
  for (const [id, p] of terms) {
    if (ownerId != null && termOwner.get(id) !== ownerId) continue;
    terms.delete(id);
    termOwner.delete(id);
    try { p.kill(); } catch { /* already gone */ }
  }
}

// True if something already listens on the port (IPv4 or IPv6 localhost).
function portInUse(port) {
  const probe = (host) => new Promise((resolve) => {
    const s = net.connect({ port, host });
    const done = (v) => { s.destroy(); resolve(v); };
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
    s.setTimeout(500, () => done(false));
  });
  return Promise.all([probe('127.0.0.1'), probe('::1')]).then((r) => r.some(Boolean));
}

ipcMain.handle('ws:load', (e) => loadWorkspace(keyOf(e.sender)));
ipcMain.on('ws:save', (e, ws) => { saveWorkspace(ws, keyOf(e.sender)); noteProject(e.sender, ws); });
// Answers only once the file is written: the page reloads right after (switching projects).
ipcMain.handle('ws:saveNow', (e, ws) => { saveWorkspace(ws, keyOf(e.sender)); noteProject(e.sender, ws); return true; });
function noteProject(sender, ws) {
  const w = windows.get(sender.id);
  if (w && ws && typeof ws === 'object') w.project = ws.project || null;
}
// Opens a project in a window of its own and leaves this one as it is. A window already showing
// that project comes forward instead. The project's own saved layout is used when it has one,
// else `ws` (this window's layout pointed at the folder, prepared by the page).
ipcMain.handle('ws:openWindow', (_e, folder, ws) => {
  const same = (a, b) => (a ? path.resolve(a).toLowerCase() : null) === (b ? path.resolve(b).toLowerCase() : null);
  for (const w of windows.values()) {
    if (!w.win.isDestroyed() && same(w.project, folder)) {
      if (w.win.isMinimized()) w.win.restore();
      w.win.focus();
      return 'focused';
    }
  }
  const key = projectKey(folder || '~all-projects');
  if (!fs.existsSync(stateFile(key)) && isWorkspace(ws)) saveWorkspace(ws, key);
  createWindow(key);
  return 'opened';
});
ipcMain.on('app:quit', () => app.quit());
// The page cannot reload itself: location.reload() counts as a navigation, which will-navigate
// below refuses (that guard keeps the app window from leaving its own page). The main process can.
ipcMain.on('ui:reload', (e) => e.sender.reload());
ipcMain.handle('ws:reset', (e) => {
  try { fs.rmSync(stateFile(keyOf(e.sender))); } catch { /* nothing saved */ }
  return true;
});

ipcMain.handle('pty:spawn', async (e, o) => {
  const old = terms.get(o.id);
  if (old) { terms.delete(o.id); try { old.kill(); } catch { /* gone */ } }

  const notes = [];
  let command = o.command || '';
  if (command && o.skipIfPort && await portInUse(o.skipIfPort)) {
    notes.push(`Port ${o.skipIfPort} is already in use, so "${command}" was not started.`);
    command = '';
  }
  const where = resolveCwd(o.cwd);
  if (where.note) notes.push(where.note);
  // The local model and its server, as chosen in the app (checked: they end up in a command line).
  const model = safeModel(o.model);
  const host = safeHost(o.host);
  const { file, args } = shellFor(commandLine(command, process.platform, process.execPath, path.join(__dirname, '..'), model));

  const send = (...a) => { if (!e.sender.isDestroyed()) e.sender.send(...a); };
  for (const n of notes) send('pty:data', o.id, `\x1b[33m${n}\x1b[0m\r\n`);

  let p;
  try {
    p = pty.spawn(file, args, {
      name: 'xterm-256color',
      cols: Math.max(2, o.cols | 0),
      rows: Math.max(2, o.rows | 0),
      cwd: where.cwd,
      env: terminalEnv(model, host),
    });
  } catch (err) {
    send('pty:data', o.id, `\x1b[31mCould not start ${file}: ${err.message}\x1b[0m\r\n`);
    return { ok: false };
  }
  terms.set(o.id, p);
  termOwner.set(o.id, e.sender.id);
  // Only the current terminal of a tab talks to the page. A replaced or killed one (a reload keeps
  // the tab ids) would otherwise mark the new tab "exited" when its old shell goes away.
  p.onData((d) => { if (terms.get(o.id) === p) send('pty:data', o.id, d); });
  p.onExit(({ exitCode }) => {
    if (terms.get(o.id) !== p) return;
    terms.delete(o.id);
    termOwner.delete(o.id);
    send('pty:exit', o.id, exitCode);
  });
  return { ok: true };
});

// The page calls this as it starts: a reload (Ctrl+R, Reset layout) rebuilds every tab,
// so the terminals of the previous page go first.
ipcMain.handle('pty:reset', (e) => { killAll(e.sender.id); return true; });
ipcMain.on('pty:write', (_e, id, data) => { const p = terms.get(id); if (p) p.write(data); });
ipcMain.on('pty:resize', (_e, id, cols, rows) => {
  const p = terms.get(id);
  if (p && cols > 1 && rows > 1) { try { p.resize(cols, rows); } catch { /* exited meanwhile */ } }
});
ipcMain.on('pty:kill', (_e, id) => {
  const p = terms.get(id);
  if (p) { terms.delete(id); try { p.kill(); } catch { /* gone */ } }
});
// ---------- files (explorer, preview, editor) ----------

ipcMain.handle('fs:list', async (_e, dir) => {
  const full = expandHome(dir);
  try {
    const items = await fs.promises.readdir(full, { withFileTypes: true });
    const entries = items.map((d) => {
      let isDir = d.isDirectory();
      // Symlinks and junctions: follow them to know whether to show a folder.
      if (d.isSymbolicLink()) { try { isDir = fs.statSync(path.join(full, d.name)).isDirectory(); } catch { /* broken */ } }
      return { name: d.name, path: path.join(full, d.name), dir: isDir };
    });
    const parent = path.dirname(full);
    return { path: full, parent: parent === full ? null : parent, entries: sortEntries(entries) };
  } catch (err) {
    return { path: full, error: err.code === 'EPERM' || err.code === 'EACCES' ? 'No permission to open this folder.' : err.message };
  }
});

ipcMain.handle('fs:read', async (_e, file) => {
  try {
    const st = await fs.promises.stat(file);
    if (st.isDirectory()) return { path: file, error: 'This is a folder.' };
    if (st.size > MAX_OPEN_BYTES) return { path: file, tooBig: true, size: st.size, mtimeMs: st.mtimeMs };
    const buf = await fs.promises.readFile(file);
    if (looksBinary(buf)) return { path: file, binary: true, size: st.size, mtimeMs: st.mtimeMs };
    return { path: file, text: buf.toString('utf8'), size: st.size, mtimeMs: st.mtimeMs };
  } catch (err) {
    return { path: file, error: err.message };
  }
});

ipcMain.handle('fs:stat', async (_e, file) => {
  try {
    const st = await fs.promises.stat(file);
    return { mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    return null;
  }
});

ipcMain.handle('fs:write', async (_e, file, text) => {
  try {
    await fs.promises.writeFile(file, text, 'utf8');
    const st = await fs.promises.stat(file);
    return { ok: true, mtimeMs: st.mtimeMs };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('fs:create', (_e, dir, name, folder, empty) => fileops.create(dir, String(name), !!folder, !!empty));
ipcMain.handle('fs:createCs', (_e, dir, kind, name) => createCs(dir, kind, String(name)));
ipcMain.handle('fs:rename', (_e, from, to) => fileops.rename(from, to));
ipcMain.handle('fs:trash', async (_e, p) => {
  try { await shell.trashItem(path.normalize(p)); return { ok: true }; } catch (err) { return { ok: false, error: err.message || 'It is in use or protected.' }; }
});
let settings = null;
const prefs = () => settings || (settings = createSettings(app.getPath('userData')));
ipcMain.handle('settings:get', () => prefs().get());
ipcMain.handle('settings:set', (_e, patch) => { const s = prefs().set(patch); sendAll('settings:changed', s); return s; });
ipcMain.on('fs:reveal', (_e, file) => shell.showItemInFolder(file));
ipcMain.handle('fs:expand', (_e, p) => expandHome(p));
ipcMain.handle('fs:pickFolder', async (e, start) => {
  const r = await dialog.showOpenDialog(windowOf(e.sender), { defaultPath: expandHome(start), properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

// Find in files. A newer search from the same window stops the one before.
const searches = new Map(); // webContents id -> number of its latest search
ipcMain.handle('search:files', async (e, root, query, opts) => {
  const id = e.sender.id, n = (searches.get(id) || 0) + 1;
  searches.set(id, n);
  try { return await searchFiles(expandHome(root), String(query), opts || {}, () => searches.get(id) !== n); } catch (err) { return { error: err.message, files: [], count: 0 }; }
});
ipcMain.handle('search:list', (_e, root) => listFiles(expandHome(root)));
ipcMain.handle('search:rootFor', (_e, file, fallback) => rootFor(file && expandHome(file), expandHome(fallback)));

ipcMain.handle('fs:pickFile', async (e, start, filters) => {
  const r = await dialog.showOpenDialog(windowOf(e.sender), { defaultPath: expandHome(start || '~'), properties: ['openFile'], filters: filters || [] });
  return r.canceled ? null : r.filePaths[0];
});

// ---------- C# in the editor (rename, definitions, errors), and changes to many files ----------
let csharp = null;
const cs = () => csharp || (csharp = createCsharp(app.getPath('userData'), { onEvent: (target, state) => sendAll('csharp:state', target, state) }));
ipcMain.handle('csharp:ask', (e, method, params, key) => cs().ask(String(method), { ...params, file: path.normalize(params.file) }, key && `${e.sender.id}:${key}`));
ipcMain.on('csharp:stop', () => { if (csharp) csharp.stop(); });
ipcMain.handle('csharp:restore', (_e, file) => cs().restore(path.normalize(file)));
ipcMain.on('csharp:text', (_e, file, text) => cs().setText(path.normalize(file), text));
const tests = createTests();
ipcMain.handle('tests:run', (_e, file, what) => tests.run(path.normalize(file), what));
ipcMain.handle('run:projects', (_e, file) => toRun(path.normalize(file)));
ipcMain.on('tests:stop', () => tests.stop());
ipcMain.handle('edits:apply', (_e, files) => edits.applyToFiles(files));
ipcMain.handle('edits:undo', (_e, id) => edits.undo(id));
ipcMain.handle('git:status', (_e, p) => git.status(expandHome(p)));
ipcMain.handle('git:show', (_e, file, at, from) => git.show(file, at === '' ? '' : 'HEAD', from));
ipcMain.handle('git:stage', (_e, root, files) => git.stage(root, files));
ipcMain.handle('git:unstage', (_e, root, files) => git.unstage(root, files));
ipcMain.handle('git:commit', (_e, root, message) => git.commit(root, message));

// ---------- VSMicro: WinForms and Blazor previews ----------
const vsm = () => vsmicro || (vsmicro = createVsMicro(app.getPath('userData'), { snapshot }));
ipcMain.handle('vsmicro:render', (_e, file) => vsm().render(expandHome(file)));
ipcMain.handle('vsmicro:build', (_e, file) => vsm().build(expandHome(file)));
// Whether a dropped file is worth sending to VSMicro: C# that defines a designer form or control
// (it, or its .Designer.cs, has InitializeComponent), or a Blazor component. Anything else opens in the editor.
ipcMain.handle('vsmicro:renderable', async (_e, file) => {
  file = expandHome(file);
  if (/\.razor$/i.test(file)) return !/^_imports\.razor$/i.test(path.basename(file));
  if (!/\.cs$/i.test(file)) return false;
  const designer = /\.designer\.cs$/i.test(file) ? file : file.replace(/\.cs$/i, '.Designer.cs');
  for (const f of [designer, file]) {
    try {
      const st = await fs.promises.stat(f);
      if (st.size > MAX_OPEN_BYTES) continue;
      if (/\bvoid\s+InitializeComponent\s*\(/.test(await fs.promises.readFile(f, 'utf8'))) return true;
    } catch { /* no such file */ }
  }
  return false;
});
ipcMain.handle('vsmicro:assembly', async (_e, file) => {
  const dll = vsm().newestBuild(expandHome(file));
  if (!dll) return null;
  try { return { path: dll, mtimeMs: fs.statSync(dll).mtimeMs }; } catch { return null; }
});

// The models an Ollama server has, for the Local AI model dialog. { models: [names] } or { error }.
ipcMain.handle('ollama:models', async (_e, host) => {
  try {
    const res = await fetch(safeHost(host) + '/api/tags', { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return { error: `the server answered ${res.status}` };
    const data = await res.json();
    return { models: (data.models || []).map((m) => m.name).filter(Boolean).sort() };
  } catch (err) {
    return { error: err.name === 'TimeoutError' ? 'no answer (is Ollama running?)' : err.message };
  }
});

// Picture-in-picture: the windows and screens that can be shown (not this app's own window), with
// a thumbnail each. The page then captures the chosen one with getUserMedia (desktop source id).
ipcMain.handle('pip:sources', async (e) => {
  const own = windowOf(e.sender) ? windowOf(e.sender).getMediaSourceId() : '';
  const list = await desktopCapturer.getSources({
    types: ['window', 'screen'], thumbnailSize: { width: 320, height: 180 }, fetchWindowIcons: true,
  });
  return list.filter((s) => s.id !== own && s.name).map((s) => ({
    id: s.id,
    name: s.name,
    screen: s.id.startsWith('screen:'),
    thumb: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : null,
    icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
  }));
});

// ---------- session logging (bird menu > Logging) ----------

const logState = () => (logger ? logger.state() : { enabled: false, dir: '', file: null });
ipcMain.handle('log:state', () => logState());
ipcMain.handle('log:enable', (_e, on) => (logger ? logger.setEnabled(!!on) : logState()));
ipcMain.handle('log:pickDir', async (e) => {
  if (!logger) return logState();
  const r = await dialog.showOpenDialog(windowOf(e.sender), {
    title: 'Folder for REKIH logs', defaultPath: logger.dir(), properties: ['openDirectory', 'createDirectory'],
  });
  return r.canceled ? logState() : logger.setDir(r.filePaths[0]);
});
// Opens the log folder in Explorer (Finder, the file manager on Linux). '' on success, else why not.
ipcMain.handle('log:open', async () => {
  if (!logger) return 'Logging is not ready yet.';
  const dir = logger.dir();
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* openPath says what went wrong */ }
  return shell.openPath(dir);
});
ipcMain.on('log:lines', (_e, batch) => { if (logger) logger.lines(batch); });
ipcMain.on('log:event', (_e, text) => { if (logger) logger.event(String(text).slice(0, 2000)); });

ipcMain.on('open:external', (_e, url) => {
  if (/^https?:\/\//i.test(url)) shell.openExternal(url);
});

// Sends to every open window (logging state, the overseer badge).
function sendAll(...args) {
  for (const w of windows.values()) if (!w.win.isDestroyed()) w.win.webContents.send(...args);
}

function createWindow(key = '') {
  const win = new BrowserWindow({
    width: 1600,
    height: 1000,
    show: false,
    title: 'REKIH',
    backgroundColor: '#0b0d11',
    autoHideMenuBar: true,
    ...(fs.existsSync(ICON) ? { icon: ICON } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      webviewTag: true,
      ...(process.env.AIWS_OFFSCREEN ? { backgroundThrottling: false } : {}),
    },
  });
  const wcId = win.webContents.id;
  windows.set(wcId, { win, key, project: null, used: Date.now() });
  rememberWindows();
  // Run from source, the program is electron.exe: tell Windows what a pinned window should start.
  if (process.platform === 'win32' && !app.isPackaged) win.setAppDetails(windowDetails(process.execPath, path.join(__dirname, '..')));
  focus = win;
  win.on('focus', () => { focus = win; const w = windows.get(wcId); if (w) { w.used = Date.now(); if (!quitting) rememberWindows(); } });
  win.once('ready-to-show', () => {
    // A test copy (AIWS_PROFILE) opens behind other windows without taking the focus.
    if (process.env.AIWS_PROFILE && process.env.AIWS_OFFSCREEN) { win.setSkipTaskbar(true); win.setPosition(-12000, -12000); win.showInactive(); }
    else if (process.env.AIWS_PROFILE) win.showInactive();
    else { win.maximize(); win.show(); }
  });
  // Not 'did-start-loading' for killing old terminals: it also fires when a browser tab loads,
  // which killed every terminal right after start. The page asks for it instead (pty:reset).
  win.webContents.on('render-process-gone', (_e, d) => {
    killAll(wcId);
    if (logger) logger.event(`The window's page stopped (${d && d.reason}); its terminals were closed.`);
  });
  win.webContents.on('will-navigate', (ev) => ev.preventDefault());
  // A reloaded page (Reset layout, switching projects) asks again whether the overseer watches.
  win.webContents.on('did-finish-load', () => {
    if (overseer && overseer.isWatching()) win.webContents.send('overseer:watching', true);
  });
  win.on('closed', () => {
    killAll(wcId);
    closed.push({ key, at: Date.now(), used: (windows.get(wcId) || {}).used });
    windows.delete(wcId);
    // Closed by hand while others stay: it does not come back next start. Closed by quitting, or
    // as one of all of them: it does.
    if (!quitting) rememberWindows(windows.size ? undefined : openAtClose(closed));
    if (focus === win) focus = ([...windows.values()].pop() || {}).win || null;
  });
  // The test hooks below drive the main window only.
  if (key) { win.loadFile(path.join(__dirname, 'renderer', 'index.html')); return win; }

  // Debugging: AIWS_DEBUG=1 prints the page's console; AIWS_SCREENSHOT=<file.png> saves a
  // screenshot 15 s after start (used to check the layout without looking at the screen).
  const debugLog = (line) => {
    console.log(line);
    if (process.env.AIWS_PROFILE) fs.appendFileSync(path.join(process.env.AIWS_PROFILE, 'debug.log'), line + '\n');
  };
  if (process.env.AIWS_DEBUG) {
    win.webContents.on('console-message', (e, ...old) => {
      const level = e.level != null ? e.level : old[0];
      const message = e.message != null ? e.message : old[1];
      debugLog(`[page ${level}] ${message}`);
    });
    win.webContents.on('preload-error', (_e, p, err) => debugLog(`[preload] ${err.message}`));
  }
  // AIWS_EVAL=<js> runs in the page 6 s after start (drives the UI for checks, e.g. open the drawer).
  if (process.env.AIWS_EVAL) {
    setTimeout(() => {
      if (win.isDestroyed()) return;
      win.webContents.executeJavaScript(process.env.AIWS_EVAL)
        .then((r) => debugLog('eval result: ' + JSON.stringify(r)))
        .catch((err) => debugLog('eval failed: ' + err.message));
    }, 6000);
  }
  // AIWS_SCRIPT=<file.js> (test copies only): a module `async (win, log) => {}` run in the main
  // process 8 s after start. It can send real mouse and key input (win.webContents.sendInputEvent),
  // which page scripts cannot fake, to check dragging the way a hand does.
  if (process.env.AIWS_SCRIPT && process.env.AIWS_PROFILE) {
    setTimeout(async () => {
      if (win.isDestroyed()) return;
      try { await require(path.resolve(process.env.AIWS_SCRIPT))(win, debugLog); } catch (err) { debugLog('script failed: ' + err.stack); }
    }, Number(process.env.AIWS_SCRIPT_DELAY) || 8000);
  }
  if (process.env.AIWS_SCREENSHOT) {
    setTimeout(async () => {
      if (win.isDestroyed()) return;
      const img = await win.webContents.capturePage();
      fs.writeFileSync(process.env.AIWS_SCREENSHOT, img.toPNG());
      console.log('screenshot saved');
    }, 15000);
  }
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  return win;
}

// Pages inside browser tabs get no Node and no preload; pop-ups open in the system browser.
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (_ev, prefs) => {
    delete prefs.preload;
    prefs.nodeIntegration = false;
    prefs.contextIsolation = true;
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
});

// Undo or redo where the focus is: in a web page in a browser tab, or in REKIH's own page.
function editDo(what) {
  const wc = webContents.getFocusedWebContents() || (focus && focus.webContents);
  if (!wc) return;
  if (windows.has(wc.id)) wc.send('edit:do', what);
  else wc[what]();
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'Edit',
      submenu: [
        // Not the built-in roles: those never reach the code editor's own history. The keys are the
        // page's business; the menu only shows them (macOS sends them through the menu).
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', registerAccelerator: isMac, click: () => editDo('undo') },
        { label: 'Redo', accelerator: isMac ? 'Shift+Cmd+Z' : 'Ctrl+Y', registerAccelerator: isMac, click: () => editDo('redo') },
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'delete' },
        { type: 'separator' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Reset layout…', click: () => focus && focus.webContents.send('ui:reset') },
        { type: 'separator' },
        { role: 'toggleDevTools' },
        { role: 'togglefullscreen' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
      ],
    },
    { role: 'windowMenu' },
  ]));
}

// Any number of copies can run. Each needs a data folder to itself (two would overwrite each other's
// layout and browser data), so the lock here only finds a free one: the usual folder, else
// copies/2, copies/3... inside it. A new one starts with the first copy's layout and log settings.
function claimDataFolder() {
  if (process.env.AIWS_PROFILE || app.requestSingleInstanceLock()) return true;
  const main = app.getPath('userData');
  for (let n = 2; n <= 50; n++) {
    const dir = path.join(main, 'copies', String(n));
    fs.mkdirSync(dir, { recursive: true });
    app.setPath('userData', dir);
    if (!app.requestSingleInstanceLock()) continue;
    for (const f of ['workspace.json', 'logging.json', 'settings.json']) {
      try { fs.copyFileSync(path.join(main, f), path.join(dir, f), fs.constants.COPYFILE_EXCL); } catch { /* has its own, or none to copy */ }
    }
    return true;
  }
  return false;
}

if (!claimDataFolder()) {
  app.quit();
} else {
  // AIWS_PROFILE=<folder>: a separate copy with its own saved layout (tests run beside the real one).
if (process.env.AIWS_PROFILE) app.setPath('userData', process.env.AIWS_PROFILE);
// AIWS_OFFSCREEN=1 (with AIWS_PROFILE): the test copy's window stays off the screen but still draws.
if (process.env.AIWS_OFFSCREEN) app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

// Browser tabs present themselves as plain Chrome: with "Electron/..." and the app name in the
// user agent, sites such as Google treat the tab as an unknown browser (and push Chrome on it).
app.userAgentFallback = app.userAgentFallback
  .replace(/\s(rekih|REKIH|ai-workspace|AI Workspace)\/\S+/gi, '')
  .replace(/\sElectron\/\S+/, '');

// The app was called "AI Workspace" before REKIH; its saved layout moves over once.
function adoptOldLayout() {
  if (process.env.AIWS_PROFILE) return;
  const now = path.join(app.getPath('userData'), 'workspace.json');
  const old = path.join(app.getPath('appData'), 'AI Workspace', 'workspace.json');
  try {
    if (!fs.existsSync(now) && fs.existsSync(old)) {
      fs.mkdirSync(path.dirname(now), { recursive: true });
      fs.copyFileSync(old, now);
    }
  } catch { /* start with the default layout */ }
}

// Windows groups taskbar buttons by this id and shows the app's own icon for it.
  if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
  app.whenReady().then(() => {
    adoptOldLayout();
    logger = createLogger({
      dataDir: app.getPath('userData'),
      defaultDir: path.join(app.getPath('documents'), 'REKIH Logs'),
      header: [`Version   REKIH ${app.getVersion()} on ${process.platform}`],
      onChange: (st) => sendAll('log:state', st),
    });
    logger.start();
    buildMenu();
    if (process.platform === 'win32' && !app.isPackaged && !process.env.AIWS_PROFILE) {
      const roaming = app.getPath('appData');
      repairShortcuts(shell, [
        app.getPath('desktop'),
        path.join(roaming, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
        path.join(roaming, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar'),
      ], process.execPath, path.join(__dirname, '..'));
    }
    const reopened = savedWindowKeys().map((key) => createWindow(key));
    const top = reopened[reopened.length - 1]; // the one used last
    Promise.all(reopened.map((w) => new Promise((done) => { w.once('show', done); w.once('closed', done); })))
      .then(() => { if (reopened.length > 1 && !process.env.AIWS_PROFILE && !top.isDestroyed()) top.focus(); });
    // The overseer: screenshots and tab text, only while `rekih client` runs (see src/overseer).
    overseer = startOverseer(path.join(app.getPath('userData'), 'overseer'), () => focus, (on) => {
      sendAll('overseer:watching', on);
      logger.event(on ? 'The overseer (rekih client) started watching.' : 'The overseer stopped watching.');
    });
    app.on('activate', () => { if (!windows.size) createWindow(); });
  });
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => { killAll(); app.quit(); });
  app.on('will-quit', () => { if (logger) logger.stop(); if (csharp) csharp.stop(); tests.stop(); });
}
