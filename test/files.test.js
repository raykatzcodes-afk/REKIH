// New files, renames and the settings file.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { create, rename, badName } = require('../src/fileops');
const { createSettings, clean, DEFAULTS } = require('../src/settings');

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rekih-files-')));

test('refuses names the system cannot use', () => {
  for (const n of ['', ' ', '..', 'a:b', 'what?', 'end.', 'nul', 'CON.txt', 'a/b']) assert.ok(badName(n, { platform: 'win32' }), n);
  for (const n of ['a.cs', '.gitignore', 'two words.txt', 'console.cs', 'é.txt']) assert.strictEqual(badName(n, { platform: 'win32' }), null, n);
  assert.strictEqual(badName('a:b', { platform: 'linux' }), null);
  assert.strictEqual(badName('Models/A.cs', { slashes: true }), null);
  assert.ok(badName('../out.cs', { slashes: true }));
});

test('creates files with folders on the way, never over another, and starts C# with its namespace', () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'My-App.csproj'), '<Project/>');
  const r = create(root, 'Models/IStation.cs');
  assert.strictEqual(r.path, path.join(root, 'Models', 'IStation.cs'));
  assert.strictEqual(fs.readFileSync(r.path, 'utf8'), 'namespace My_App.Models;\n\npublic interface IStation\n{\n}\n');
  assert.match(fs.readFileSync(create(root, 'Item.cs').path, 'utf8'), /namespace My_App;\n\npublic class Item\n/);
  assert.strictEqual(fs.readFileSync(create(root, 'notes.md').path, 'utf8'), '');
  assert.match(create(root, 'Item.cs').error, /already exists/);
  assert.ok(create(root, 'Views', true).ok);
  assert.match(create(root, 'Views', true).error, /already exists/);
});

test('renames, also when only the capitals change, never over another', () => {
  const root = tmp();
  const a = path.join(root, 'a.txt'), b = path.join(root, 'b.txt');
  fs.writeFileSync(a, 'a'); fs.writeFileSync(b, 'b');
  assert.match(rename(a, b).error, /already exists/);
  assert.strictEqual(fs.readFileSync(b, 'utf8'), 'b');
  assert.ok(rename(a, path.join(root, 'A.txt')).ok);
  assert.deepStrictEqual(fs.readdirSync(root).sort(), ['A.txt', 'b.txt']);
  assert.ok(rename(path.join(root, 'A.txt'), path.join(root, 'x?')).error || process.platform !== 'win32');
});

test('settings: bad values fall back, changes are kept', () => {
  assert.deepStrictEqual(clean({ fontSize: 900, tabSize: 5, autoSave: 'always', wordWrap: 'yes', other: 1 }), DEFAULTS);
  assert.strictEqual(DEFAULTS.autoSave, 'off');
  const dir = path.join(tmp(), 'data');
  createSettings(dir).set({ fontSize: 16 });
  const s = createSettings(dir);
  assert.strictEqual(s.get().fontSize, 16);
  assert.strictEqual(s.set({ wordWrap: true }).fontSize, 16);
  fs.writeFileSync(path.join(dir, 'settings.json'), 'oops');
  assert.deepStrictEqual(createSettings(dir).get(), DEFAULTS);
});
