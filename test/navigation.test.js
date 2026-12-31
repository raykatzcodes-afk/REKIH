// Quick open's matching, the shortcut table, and back/forward.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Fuzzy = require('../src/renderer/fuzzy');
const NavHistory = require('../src/renderer/navhistory');
const Commands = require('../src/renderer/commands');

const best = (q, files) => Fuzzy.filter(q, files, (f) => f, { path: true }).map((m) => m.item);

test('finds files by name, initials, folder and words in any order', () => {
  const files = ['src/main.js', 'src/renderer/domain.js', 'docs/main/readme.md', 'Forms/MainStationForm.cs', 'Forms/MainStationForm.Designer.cs', 'test/main.test.js'];
  assert.strictEqual(best('main.js', files)[0], 'src/main.js');
  assert.strictEqual(best('msf', files)[0], 'Forms/MainStationForm.cs');
  assert.strictEqual(best('test main', files)[0], 'test/main.test.js');
  assert.strictEqual(best('docs/read', files)[0], 'docs/main/readme.md');
  assert.deepStrictEqual(best('zzz', files), []);
  assert.strictEqual(best('MAIN', files)[0], 'src/main.js', 'case does not matter, shorter first');
  assert.deepStrictEqual(Fuzzy.match('dom', 'src/renderer/domain.js', { path: true }).hits, [13, 14, 15]);
});

test('reads a line and column after the name', () => {
  assert.deepStrictEqual(Fuzzy.place('Main.cs:12:5'), { query: 'Main.cs', line: 12, col: 5 });
  assert.deepStrictEqual(Fuzzy.place('Main.cs'), { query: 'Main.cs', line: null, col: 1 });
  assert.deepStrictEqual(Fuzzy.place(':7'), { query: '', line: 7, col: 1 });
  assert.deepStrictEqual(Fuzzy.place('Main.cs:'), { query: 'Main.cs', line: null, col: 1 });
});

test('back and forward: near moves merge, a new place drops the forward ones, renames follow', () => {
  const h = new NavHistory();
  const p = (file, line) => ({ file, line, col: 1 });
  h.visit(p('a', 1)); h.visit(p('a', 5)); h.visit(p('a', 90)); h.visit(p('b', 3));
  assert.deepStrictEqual(h.list.map((x) => x.file + x.line), ['a5', 'a90', 'b3']);
  assert.strictEqual(h.back().line, 90);
  assert.strictEqual(h.back().line, 5);
  assert.strictEqual(h.back(), null);
  assert.strictEqual(h.forward().line, 90);
  h.visit(p('c', 1));
  assert.strictEqual(h.forward(), null);
  h.moved('a', 'z');
  assert.strictEqual(h.back().file, 'z');
  h.moved('z', null);
  assert.deepStrictEqual(h.list.map((x) => x.file), ['c']);
  assert.strictEqual(h.at, 0);
});

test('shortcuts depend on what has the keyboard, and terminals keep their own keys', () => {
  Commands.add('T', [['open', 'Open', 'Ctrl+P', () => {}], ['term', 'Term', 'Ctrl+Shift+T', () => {}, 'always'], ['close', 'Close', 'Ctrl+W', () => {}, 'editor'], ['save', 'Save', 'Ctrl+S', null, 'shown']]);
  const key = (k, mods = {}) => ({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods });
  const id = (e, where) => (Commands.find(e, where) || {}).id;
  assert.strictEqual(id(key('p', { ctrlKey: true }), 'app'), 'open');
  assert.strictEqual(id(key('p', { ctrlKey: true }), 'terminal'), undefined);
  assert.strictEqual(id(key('P', { ctrlKey: true, shiftKey: true }), 'app'), undefined, 'Ctrl+Shift+P is not Ctrl+P');
  assert.strictEqual(id(key('T', { ctrlKey: true, shiftKey: true }), 'terminal'), 'term');
  assert.strictEqual(id(key('w', { ctrlKey: true }), 'app'), undefined);
  assert.strictEqual(id(key('w', { ctrlKey: true }), 'editor'), 'close');
  assert.strictEqual(id(key('s', { ctrlKey: true }), 'editor'), undefined);
});
