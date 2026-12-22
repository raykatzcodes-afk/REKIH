// Find in files: what counts as a match, which files are searched, and which folder.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { searchFiles, rootFor } = require('../src/search');

function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rekih-search-'));
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
  return root;
}
const names = (r) => r.files.map((f) => f.rel.replace(/\\/g, '/'));

test('finds a name with its line and column, whole word and case as asked', async () => {
  const root = project({ 'a.cs': 'x\r\n\tint SerialNumber = 1; // serialnumber\r\n', 'b.razor': '<dd>@State.SerialNumberText</dd>' });
  const any = await searchFiles(root, 'SerialNumber');
  assert.deepStrictEqual(names(any), ['a.cs', 'b.razor']);
  assert.strictEqual(any.count, 3);
  const h = any.files[0].hits[0];
  assert.deepStrictEqual([h.line, h.col, h.len], [2, 6, 12]);
  assert.strictEqual(h.text.slice(h.at, h.at + h.len), 'SerialNumber');
  assert.strictEqual((await searchFiles(root, 'SerialNumber', { word: true })).count, 2);
  assert.strictEqual((await searchFiles(root, 'SerialNumber', { word: true, matchCase: true })).count, 1);
});

test('treats the query as plain text and shows a match far along a long line', async () => {
  const root = project({ 'a.js': 'a.b(c)\naxb(c)', 'min.js': 'y'.repeat(5000) + 'needle' + 'z'.repeat(5000) });
  assert.strictEqual((await searchFiles(root, 'a.b(c)')).count, 1);
  const h = (await searchFiles(root, 'needle')).files[0].hits[0];
  assert.strictEqual(h.col, 5001);
  assert.strictEqual(h.text.slice(h.at, h.at + h.len), 'needle');
});

test('skips build output and binaries; in a repository follows .gitignore', async () => {
  const files = { 'src/a.cs': 'foo', 'bin/a.cs': 'foo', 'obj/a.cs': 'foo', 'node_modules/x/a.js': 'foo', 'data.bin': 'foo\0', 'logs/a.txt': 'foo' };
  const plain = project(files);
  assert.deepStrictEqual(names(await searchFiles(plain, 'foo')), ['logs/a.txt', 'src/a.cs']);
  const repo = project({ ...files, '.gitignore': 'bin/\nobj/\nnode_modules/\nlogs/\n' });
  execFileSync('git', ['init', '-q', repo]);
  assert.deepStrictEqual(names(await searchFiles(repo, 'foo')), ['src/a.cs']);
});

test('stops at the limit and says there is more', async () => {
  const r = await searchFiles(project({ 'a.txt': 'k\n'.repeat(3000) }), 'k');
  assert.strictEqual(r.count, 2000);
  assert.strictEqual(r.more, true);
});

test('searches the solution or repository a file belongs to', () => {
  const root = project({ 'All.slnx': '', 'App/App.csproj': '', 'App/GUIs/Main.razor': '' });
  assert.strictEqual(rootFor(path.join(root, 'App', 'GUIs', 'Main.razor'), 'x'), root);
  assert.strictEqual(rootFor(null, 'x'), 'x');
});
