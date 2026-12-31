// The shortcuts list.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Shortcuts = require('../src/renderer/shortcuts.js');

const list = [
  { group: 'Go', title: 'Go to file…', keys: ['Ctrl+P'] },
  { group: 'Go', title: 'Go back', keys: ['Alt+ArrowLeft'] },
  { group: 'File', title: 'Save all', keys: [] },
];

test('lists commands with a key by group, and finds them by name or key', () => {
  const all = Shortcuts.groups(list);
  assert.deepStrictEqual(all[0], { name: 'Go', rows: [{ title: 'Go to file', keys: ['Ctrl+P'] }, { title: 'Go back', keys: ['Alt+Left'] }] });
  assert.ok(!all.some((g) => g.name === 'File'));
  assert.deepStrictEqual(Shortcuts.groups(list, 'ctrl+p').map((g) => g.rows.length), [1]);
  assert.deepStrictEqual(Shortcuts.groups(list, 'GO left')[0].rows.map((r) => r.title), ['Go back']);
  assert.deepStrictEqual(Shortcuts.groups(list, 'nothing like it'), []);
  assert.deepStrictEqual(Shortcuts.groups(list, 'file', true)[0].rows[0].keys, ['Cmd+P']);
});

test('no two commands of the app share a key', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
  const keys = [...src.matchAll(/^  \['[a-z]+\.\w+', '[^']+', '([^']+)'/gm)].map((m) => m[1]);
  assert.ok(keys.length > 25);
  assert.deepStrictEqual(keys.filter((k, i) => keys.indexOf(k) !== i), []);
});
