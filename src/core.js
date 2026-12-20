// Pure helpers for the main process: no Electron here, so they can be unit tested with `node --test`.
'use strict';
const os = require('os');
const path = require('path');
const fs = require('fs');

const {
  HOME_URL, QWEN_COMMAND, QWEN_CHAT_COMMAND, OLD_QWEN_COMMANDS, DEFAULT_LOCAL_MODEL, safeModel,
} = require('./renderer/layout');

// The layout from the Claude desktop view the workspace was modelled on:
//
//   +------------------------------+---------------+--------------+
//   | Browser                      | Claude_Worker | ASTRATERM    |
//   |                              |               | (Codex)      |
//   +------------------------------+---------------+ Qwen (tab)   |
//   | Claude_Main1 | Terminal1                     |              |
//   +----------------------------------------------+--------------+
//
// Folders use ~ so the same layout works on Windows, macOS and Linux. Terminals start in
// ~/Projects, or in the project folder once one is opened (File menu, the bird).
// Qwen is a local Ollama model (36 GB), so its tab starts only when first shown (lazy).
const PROJECTS = '~/Projects';
const WORKSPACE_VERSION = 3;

function defaultWorkspace() {
  const dir = PROJECTS;
  return {
    version: WORKSPACE_VERSION,
    project: null,
    recentProjects: [],
    explorer: { pinned: false, root: PROJECTS, width: 320 },
    root: split('row', [79, 21], [
      split('col', [65, 35], [
        split('row', [78, 22], [
          pane([{ title: 'Browser', kind: 'browser', url: HOME_URL }]),
          pane([{ title: 'Claude_Worker', kind: 'terminal', command: 'claude', cwd: dir }]),
        ]),
        pane([
          { title: 'Claude_Main1', kind: 'terminal', command: 'claude', cwd: dir },
          { title: 'Terminal1', kind: 'terminal', command: '', cwd: dir },
        ]),
      ]),
      pane([
        { title: 'ASTRATERM', kind: 'terminal', command: 'codex', cwd: dir },
        { title: 'Qwen', kind: 'terminal', command: QWEN_COMMAND, cwd: dir, lazy: true },
      ]),
    ]),
  };
}

function split(dir, sizes, children) {
  return { type: 'split', dir, sizes, children };
}

function pane(tabs) {
  return { type: 'pane', active: 0, tabs };
}

// A saved workspace is used only if it looks like one; anything else falls back to the default.
function isWorkspace(ws) {
  const okNode = (n) => n && (
    (n.type === 'pane' && Array.isArray(n.tabs)) ||
    (n.type === 'split' && (n.dir === 'row' || n.dir === 'col') && Array.isArray(n.children) &&
      Array.isArray(n.sizes) && n.sizes.length === n.children.length && n.children.every(okNode))
  );
  // Layouts older than version 3 came from before the first release; they start over from the default.
  return !!ws && ws.version === WORKSPACE_VERSION && okNode(ws.root);
}

function eachPane(node, fn) {
  if (node.type === 'pane') fn(node);
  else node.children.forEach((c) => eachPane(c, fn));
}

// Brings a saved layout up to date. Names, sizes and other tabs are kept as they are.
function migrateWorkspace(ws) {
  // Qwen tabs made with an older command run the current one (the agent on the
  // 32k-context model). A "Qwen chat" tab keeps its plain chat; only the tab called Qwen moves.
  eachPane(ws.root, (p) => {
    for (const t of p.tabs) {
      if (t.kind !== 'terminal' || !OLD_QWEN_COMMANDS.includes(t.command)) continue;
      if (t.command === QWEN_CHAT_COMMAND && t.title !== 'Qwen') continue;
      t.command = QWEN_COMMAND;
    }
  });
  if (!ws.explorer) ws.explorer = { pinned: false, root: PROJECTS, width: 320 };
  if (ws.project === undefined) ws.project = null;
  if (!Array.isArray(ws.recentProjects)) ws.recentProjects = [];
  return ws;
}

// ~ and ~/x become the home folder; other paths are only normalised.
function expandHome(p, home = os.homedir()) {
  if (!p || p === '~') return home;
  return path.normalize(p.replace(/^~[\\/]/, home + path.sep));
}

// Folders first, then files, each A-Z ignoring case; "a10" after "a9".
function sortEntries(entries) {
  return entries.slice().sort((a, b) =>
    (a.dir === b.dir ? 0 : a.dir ? -1 : 1) ||
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
}

// A NUL byte in the first 8 KB means it is not text (the same test git uses).
function looksBinary(buf) {
  return buf.subarray(0, 8000).includes(0);
}

// ~ and ~/x become the home folder. A folder that does not exist falls back to home, with a note.
function resolveCwd(cwd, home = os.homedir(), exists = fs.existsSync) {
  if (!cwd) return { cwd: home };
  const p = expandHome(cwd, home);
  if (!exists(p)) return { cwd: home, note: `Folder ${p} not found, so this tab opened in ${home}.` };
  return { cwd: p };
}

// The program a terminal tab runs. With a command, the shell runs it and then stays open,
// so quitting Claude Code or Codex leaves you at a prompt in the same folder.
function shellFor(command, platform = process.platform, env = process.env) {
  if (platform === 'win32') {
    const args = ['-NoLogo', '-NoExit', '-ExecutionPolicy', 'Bypass'];
    if (command) args.push('-Command', command);
    return { file: 'powershell.exe', args };
  }
  const sh = env.SHELL || (platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  // -l: a login shell, so a GUI-launched app still gets the PATH from the user's profile (macOS).
  if (!command) return { file: sh, args: ['-l'] };
  return { file: sh, args: ['-l', '-i', '-c', `${command}; exec "${sh}" -l`] };
}

// The Qwen tab's command `qwen` runs the app's own agent (src/qwen/agent.js).
// - macOS / Linux: the app's Electron acting as Node, so nothing else needs installing. The switch
//   is set for that one command only, not left in the shell afterwards.
// - Windows: Node from the PATH. electron.exe is a windowed program there, so PowerShell does not
//   wait for it and its console output never shows (seen on 2026-12-20).
// In a packaged app the script is unpacked next to app.asar (build.asarUnpack), where Node can read it.
// `model` (checked by safeModel) is the local model chosen in the app; the plain chat runs it too.
function commandLine(command, platform = process.platform, execPath = process.execPath, appDir = path.join(__dirname, '..'), model = DEFAULT_LOCAL_MODEL) {
  if (command === QWEN_CHAT_COMMAND) return `ollama run ${safeModel(model)}`;
  if (command !== QWEN_COMMAND) return command;
  const script = path.join(appDir.replace(/app\.asar$/, 'app.asar.unpacked'), 'src', 'qwen', 'agent.js');
  if (platform === 'win32') {
    const q = (s) => `'${s.replace(/'/g, "''")}'`;
    // Called directly, not inside `if { }`: in a block PowerShell reads the output back as text in
    // the console code page, which garbles UTF-8 (· became Â·) and holds each line until it ends.
    return `node ${q(script)}`;
  }
  const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
  return `ELECTRON_RUN_AS_NODE=1 ${q(execPath)} ${q(script)}`;
}

module.exports = {
  commandLine, defaultWorkspace, isWorkspace, migrateWorkspace, resolveCwd, expandHome, sortEntries, looksBinary,
  shellFor, PROJECTS, WORKSPACE_VERSION,
};
