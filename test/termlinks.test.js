'use strict';
const test = require('node:test');
const assert = require('node:assert');
const TermLinks = require('../src/renderer/termlinks');

const one = (text) => { const l = TermLinks.find(text); return l.length === 1 ? [l[0].file, l[0].line, l[0].col] : l.length; };

test('finds the places in files that programs print', () => {
  assert.deepEqual(one('   at Program.Main() in C:\\my app\\Slot.cs:line 12'), ['C:\\my app\\Slot.cs', 12, 1]);
  assert.deepEqual(one('C:\\app\\Slot.cs(6,23): error CS1002: ; expected [C:\\app\\App.csproj]'), ['C:\\app\\Slot.cs', 6, 23]);
  assert.deepEqual(one('/home/x/a.js:10:5'), ['/home/x/a.js', 10, 5]);
  assert.equal(one('see https://example.com/a.html:80 and 12:30'), 0);
  assert.equal(one('PS C:\\app> dotnet run'), 0);
});

test('puts a line that goes on over several rows together', () => {
  const rows = [['before', false], ['in C:\\a', false], ['pp\\S.cs', true], [':line 3', true], ['after', false]];
  const buf = { getLine: (y) => rows[y] && { isWrapped: rows[y][1], translateToString: () => rows[y][0] } };
  for (const y of [1, 2, 3]) assert.deepEqual(TermLinks.lineAt(buf, y), { top: 1, text: 'in C:\\app\\S.cs:line 3' });
});
