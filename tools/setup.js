// One-time setup after `npm install`:  npm run setup   (add -- --no-shortcut to skip the shortcut)
// 1. makes sure the Electron runtime was downloaded (some npm setups skip install scripts),
// 2. checks which AI tools are installed and says how to get the missing ones,
// 3. prepares the local Qwen model if Ollama and the base model are there,
// 4. creates ~/Projects (where terminals start) and a REKIH shortcut (Desktop + app menu),
// 5. installs the `rekih` command (rekih client: the overseer) for every terminal.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';
const ok = (s) => console.log(`  \x1b[32m✓\x1b[0m ${s}`);
const warn = (s) => console.log(`  \x1b[33m!\x1b[0m ${s}`);
const step = (s) => console.log(`\n\x1b[1m${s}\x1b[0m`);
// where.exe, which and ollama are real programs, so no shell is needed (and none is wanted).
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...opts });
const has = (cmd) => {
  const r = run(WIN ? 'where' : 'which', [cmd]);
  return r.status === 0 && r.stdout.trim().length > 0;
};

step('1. App runtime (Electron)');
let electron = '';
try { electron = require(path.join(ROOT, 'node_modules', 'electron')); } catch { /* not downloaded yet */ }
if (!electron || !fs.existsSync(electron)) {
  console.log('  Downloading the Electron runtime (about 100 MB)...');
  const r = run(process.execPath, [path.join(ROOT, 'node_modules', 'electron', 'install.js')], { stdio: 'inherit', shell: false });
  if (r.status !== 0) { console.log('  Download failed. Check the internet connection and run `npm run setup` again.'); process.exit(1); }
  delete require.cache[require.resolve(path.join(ROOT, 'node_modules', 'electron'))];
  electron = require(path.join(ROOT, 'node_modules', 'electron'));
}
ok(`Electron ready (${path.relative(ROOT, electron)})`);

step('2. AI tools');
const tools = [
  ['claude', 'Claude Code', 'https://claude.com/claude-code  (or: npm install -g @anthropic-ai/claude-code)'],
  ['codex', 'Codex (the ASTRATERM tab)', 'npm install -g @openai/codex   (optional)'],
  ['ollama', 'Ollama, for the local Qwen agent', 'https://ollama.com/download   (optional; needs a strong PC)'],
];
for (const [cmd, name, how] of tools) {
  if (has(cmd)) ok(`${name}: installed`);
  else warn(`${name}: not found. To add it: ${how}`);
}
if (WIN && !has('node')) warn('Node.js is not on the PATH: the Qwen tab needs it on Windows (https://nodejs.org).');

step('3. Local Qwen model');
if (has('ollama')) {
  const list = run('ollama', ['list']);
  const models = list.stdout || '';
  if (/^qwen4-workspace[:\s]/m.test(models)) ok('qwen4-workspace is ready');
  else if (/^qwen4:35b-a3b\s/m.test(models)) {
    const r = run('ollama', ['create', 'qwen4-workspace', '-f', path.join(ROOT, 'tools', 'qwen.Modelfile')], { stdio: 'inherit', shell: false });
    if (r.status === 0) ok('qwen4-workspace created (Qwen with a 32k context)');
    else warn('Could not create qwen4-workspace; see the message above.');
  } else {
    warn('qwen4:35b-a3b (36 GB) is not downloaded. Any Ollama model works instead: pull one (e.g. ollama pull llama3.2) and pick it in REKIH under bird menu → Local AI model…');
  }
} else {
  warn('Skipped: Ollama is not installed. Everything else works without it.');
}

step('4. Projects folder and shortcut');
const projects = path.join(os.homedir(), 'Projects');
if (!fs.existsSync(projects)) { fs.mkdirSync(projects, { recursive: true }); ok(`Created ${projects} (terminals start here)`); }
else ok(`${projects} exists (terminals start here)`);

if (process.argv.includes('--no-shortcut')) {
  ok('Shortcut skipped (--no-shortcut)');
} else if (WIN) {
  const ps = `
$s = New-Object -ComObject WScript.Shell
foreach ($dir in @([Environment]::GetFolderPath('Desktop'), (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs'))) {
  $l = $s.CreateShortcut((Join-Path $dir 'REKIH.lnk'))
  $l.TargetPath = $env:REKIH_EXE
  $l.Arguments = '"' + $env:REKIH_DIR + '"'
  $l.WorkingDirectory = $env:REKIH_DIR
  $l.IconLocation = $env:REKIH_ICON
  $l.Description = 'REKIH - REKTEK IDE & Harness'
  $l.Save()
}`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8',
    env: { ...process.env, REKIH_EXE: electron, REKIH_DIR: ROOT, REKIH_ICON: path.join(ROOT, 'build', 'icon.ico') },
  });
  if (r.status === 0) ok('Shortcut "REKIH" on the Desktop and in the Start menu');
  else warn('Could not make the shortcut: ' + (r.stderr || '').trim());
} else if (MAC) {
  const file = path.join(os.homedir(), 'Desktop', 'REKIH.command');
  fs.writeFileSync(file, `#!/bin/sh\ncd "${ROOT}" && exec "${electron}" "${ROOT}"\n`, { mode: 0o755 });
  ok(`Shortcut ${file} (double-click it; macOS may ask once to allow it)`);
} else {
  const entry = `[Desktop Entry]\nType=Application\nName=REKIH\nComment=REKTEK IDE & Harness\nExec="${electron}" "${ROOT}"\nIcon=${path.join(ROOT, 'build', 'icon.png')}\nTerminal=false\nCategories=Development;\n`;
  const apps = path.join(os.homedir(), '.local', 'share', 'applications');
  fs.mkdirSync(apps, { recursive: true });
  fs.writeFileSync(path.join(apps, 'rekih.desktop'), entry, { mode: 0o755 });
  const desk = path.join(os.homedir(), 'Desktop');
  if (fs.existsSync(desk)) fs.writeFileSync(path.join(desk, 'rekih.desktop'), entry, { mode: 0o755 });
  ok('Shortcut "REKIH" in the app menu (and on the Desktop if there is one)');
}

step('5. The rekih command (rekih client: the overseer)');
// REKIH's own terminals always have it. This makes it work in every other terminal too, from a
// folder that is already on the PATH, so no system setting changes.
const onPath = (dir) => (process.env.PATH || '').split(path.delimiter).some((p) => path.resolve(p).toLowerCase() === path.resolve(dir).toLowerCase());
try {
  if (WIN) {
    const dir = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Microsoft', 'WindowsApps');
    fs.writeFileSync(path.join(dir, 'rekih.cmd'), `@echo off\r\nnode "${path.join(ROOT, 'bin', 'rekih.js')}" %*\r\n`);
    if (onPath(dir)) ok('Type "rekih client" in any terminal');
    else warn(`Made ${path.join(dir, 'rekih.cmd')}, but that folder is not on the PATH; "rekih client" works in REKIH's own terminals.`);
  } else {
    const dir = path.join(os.homedir(), '.local', 'bin');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'rekih'), `#!/bin/sh\nexec "${path.join(ROOT, 'bin', 'rekih')}" "$@"\n`, { mode: 0o755 });
    fs.chmodSync(path.join(ROOT, 'bin', 'rekih'), 0o755);
    if (onPath(dir)) ok('Type "rekih client" in any terminal');
    else warn(`Made ${path.join(dir, 'rekih')}; add ${dir} to your PATH to use it everywhere. It already works in REKIH's own terminals.`);
  }
} catch (err) {
  warn(`Could not install the rekih command (${err.message}). It still works in REKIH's own terminals.`);
}

console.log('\nDone. Start REKIH from the shortcut, or with: npm start\n');
