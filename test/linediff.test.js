// Keeping editor files in step with agents' edits: line diffs and the three-way merge.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { splitLines, edits, merge3, apply } = require('../src/renderer/linediff');

const L = (...lines) => lines.map((l) => l + '\n').join('');

test('lines keep their endings, so joining gives the text back', () => {
  for (const s of ['', 'a', 'a\n', 'a\r\nb', 'a\n\nb\n', '\n\n']) assert.strictEqual(splitLines(s).join(''), s);
});

test('an agent changing one line replaces only that line', () => {
  const before = L('using System;', 'class A {', '  int x = 1;', '  int y = 2;', '}');
  const after = L('using System;', 'class A {', '  int x = 42;', '  int y = 2;', '}');
  const e = edits(before, after);
  assert.strictEqual(e.length, 1);
  assert.deepStrictEqual({ text: e[0].text, line: e[0].line, lines: e[0].lines }, { text: '  int x = 42;\n', line: 2, lines: 1 });
  assert.strictEqual(apply(before, e), after);
});

test('separate changes stay separate hunks, inserts and deletes included', () => {
  const before = L('a', 'b', 'c', 'd', 'e', 'f', 'g');
  const after = L('a', 'B', 'c', 'd', 'new', 'e', 'g');
  const e = edits(before, after);
  assert.strictEqual(e.length, 3);
  assert.strictEqual(apply(before, e), after);
});

test('random edits always rebuild the new text exactly', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  for (let round = 0; round < 300; round++) {
    const a = Array.from({ length: rnd(40) }, () => 'l' + rnd(8) + '\n');
    const b = a.slice();
    for (let i = rnd(6); i > 0; i--) {
      const op = rnd(3), at = rnd(b.length + 1);
      if (op === 0) b.splice(at, 0, 'n' + rnd(8) + '\n');
      else if (op === 1 && b.length) b.splice(Math.min(at, b.length - 1), 1);
      else if (b.length) b[Math.min(at, b.length - 1)] = 'c' + rnd(8) + '\n';
    }
    if (rnd(4) === 0 && b.length) b[b.length - 1] = b[b.length - 1].replace('\n', ''); // no final newline
    const from = a.join(''), to = b.join('');
    assert.strictEqual(apply(from, edits(from, to)), to, `round ${round}`);
  }
});

test('unsaved edits and an agent edit on other lines merge, and the marked lines are the agent\'s', () => {
  const base = L('one', 'two', 'three', 'four', 'five', 'six');
  const mine = L('one', 'TWO (mine)', 'extra (mine)', 'three', 'four', 'five', 'six');
  const theirs = L('one', 'two', 'three', 'four', 'FIVE (agent)', 'six');
  const r = merge3(base, mine, theirs);
  assert.ok(r.ok);
  const merged = apply(mine, r.edits);
  assert.strictEqual(merged, L('one', 'TWO (mine)', 'extra (mine)', 'three', 'four', 'FIVE (agent)', 'six'));
  assert.strictEqual(splitLines(merged)[r.edits[0].line], 'FIVE (agent)\n');
});

test('both changing the same lines is a conflict, not a guess', () => {
  const base = L('a', 'b', 'c');
  assert.strictEqual(merge3(base, L('a', 'B1', 'c'), L('a', 'B2', 'c')).ok, false);
  assert.strictEqual(merge3(base, L('a', 'b', 'c', 'mine'), L('a', 'b', 'c', 'theirs')).ok, false, 'both appended at the end');
});

test('with no unsaved edits the merge is just the agent\'s change', () => {
  const base = L('x', 'y', 'z');
  const theirs = L('x', 'Y', 'z', 'w');
  const r = merge3(base, base, theirs);
  assert.ok(r.ok);
  assert.strictEqual(apply(base, r.edits), theirs);
});
