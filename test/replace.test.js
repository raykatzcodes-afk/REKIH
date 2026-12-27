'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { replaceEdits, fileFilter, matcher } = require('../src/renderer/textmatch');
const TextEdits = require('../src/renderer/textedits');
const replace = (text, q, r, o) => TextEdits.apply(text, replaceEdits(text, q, r, o));

test('replaces text as typed, whole words and case when asked', () => {
  assert.strictEqual(replace('a.b a_b\r\nA.B', 'a.b', '$1'), '$1 a_b\r\n$1');
  assert.strictEqual(replace('cat concat Cat', 'cat', 'dog', { word: true, matchCase: true }), 'dog concat Cat');
  assert.deepStrictEqual(replaceEdits('same same', 'same', 'same'), [], 'nothing to do');
  assert.strictEqual(replace('x = 1;', '1', ''), 'x = ;');
});

test('regular expressions: groups, names, and no endless empty matches', () => {
  assert.strictEqual(replace('Get(a, b)', '(\\w+), (\\w+)', '$2, $1 $$ $& $9', { regex: true }), 'Get(b, a $ a, b $9)');
  assert.strictEqual(replace('id=7', '(?<n>\\d+)', '<$<n>>', { regex: true }), 'id=<7>');
  assert.strictEqual(replace('abc', 'x*', '-', { regex: true }), 'abc');
  assert.throws(() => matcher('(', { regex: true }), /Not a valid regular expression/);
});

test('picks files by pattern', () => {
  const pick = (p, files) => files.filter(fileFilter(p));
  const files = ['Main.cs', 'Forms\\Main.Designer.cs', 'src/a/b.js', 'src/c.ts', 'docs/src/x.md'];
  assert.deepStrictEqual(pick('', files), files);
  assert.deepStrictEqual(pick('*.cs, !*.Designer.cs', files), ['Main.cs']);
  assert.deepStrictEqual(pick('src/**', files), ['src/a/b.js', 'src/c.ts']);
  assert.deepStrictEqual(pick('./src/', files), ['src/a/b.js', 'src/c.ts', 'docs/src/x.md']);
  assert.deepStrictEqual(pick('src/**/*.js', files), ['src/a/b.js']);
  assert.deepStrictEqual(pick('!docs', files), files.slice(0, 4));
});
