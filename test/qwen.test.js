'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const T = require('../src/qwen/tools');
const { commandLine } = require('../src/core');

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qwen-tools-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.mkdirSync(path.join(dir, 'node_modules', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'chess.py'), 'def knight_moves(x, y):\n    return []\n');
  fs.writeFileSync(path.join(dir, 'src', 'game.js'), 'const board = 8;\nfunction moveKnight() {}\n');
  fs.writeFileSync(path.join(dir, 'node_modules', 'lib', 'x.js'), 'function moveKnight() {}\n');
  return dir;
}

test('Qwen tools: list, read with line numbers, search skipping node_modules', () => {
  const dir = sandbox();
  assert.strictEqual(T.run(dir, 'list_dir', { path: '.' }), 'node_modules/\nsrc/\nchess.py');
  assert.strictEqual(T.run(dir, 'read_file', { path: 'chess.py', start_line: 2 }), '    2      return []\n    3  ');
  assert.strictEqual(T.run(dir, 'search', { pattern: 'moveknight' }), `${path.join('src', 'game.js')}:2: function moveKnight() {}`);
  assert.strictEqual(T.run(dir, 'search', { pattern: 'move(' }).startsWith('No matches'), true, 'a broken regex is searched as text');
});

test('Qwen tools never reach outside the working folder', () => {
  const dir = sandbox();
  assert.throws(() => T.run(dir, 'read_file', { path: '../secret.txt' }), /outside the working folder/);
  assert.throws(() => T.writeFile(dir, { path: path.join(os.tmpdir(), 'x.txt'), content: 'x' }), /outside the working folder/);
  assert.match(T.describeWrite(dir, { path: 'chess.py', content: 'a\nb\nc\nd' }), /Replace chess.py: 3 lines now, 4 lines after/);
  T.writeFile(dir, { path: 'new/notes.txt', content: 'hi' });
  assert.strictEqual(fs.readFileSync(path.join(dir, 'new', 'notes.txt'), 'utf8'), 'hi');
  assert.throws(() => T.run(dir, 'write_file', { path: 'x', content: 'y' }), /no tool called write_file/, 'writing only through the asking path');
});

test('the qwen command runs the app\'s agent: Node on Windows, the app\'s Electron elsewhere', () => {
  // On Windows electron.exe is a windowed program: PowerShell does not wait for it and shows no output.
  const win = commandLine('qwen', 'win32', 'C:\\Apps\\REKIH\\electron.exe', 'C:\\Apps\\app');
  // Called bare: inside `if { }` PowerShell re-reads the output in the console code page (· → Â·).
  assert.strictEqual(win, `node '${path.join('C:\\Apps\\app', 'src', 'qwen', 'agent.js')}'`);
  assert.ok(!win.includes('electron.exe'));
  const mac = commandLine('qwen', 'darwin', '/Applications/REKIH.app/x', '/opt/app');
  assert.ok(mac.startsWith(`ELECTRON_RUN_AS_NODE=1 '/Applications/REKIH.app/x' '`));
  // Packaged: Node cannot read inside app.asar, so the script comes from the unpacked copy.
  assert.ok(commandLine('qwen', 'win32', 'x', path.join('C:\\P', 'resources', 'app.asar')).includes(path.join('resources', 'app.asar.unpacked', 'src')));
  assert.strictEqual(commandLine('claude', 'win32', 'x', 'y'), 'claude');
  assert.strictEqual(T.SCHEMAS.map((s) => s.function.name).join(), 'list_dir,read_file,search,write_file,run_command');
});
