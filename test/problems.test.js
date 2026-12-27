'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { nextPlace } = require('../src/renderer/problems');

test('next and previous problem go across files and round the end', () => {
  const a = { file: 'a.cs', line: 3, col: 1 }, b = { file: 'a.cs', line: 9, col: 5 }, c = { file: 'b.cs', line: 1, col: 1 };
  const all = [a, b, c];
  assert.strictEqual(nextPlace(all, { file: 'a.cs', line: 3, col: 1 }, 1), b);
  assert.strictEqual(nextPlace(all, { file: 'a.cs', line: 9, col: 6 }, 1), c);
  assert.strictEqual(nextPlace(all, c, 1), a);
  assert.strictEqual(nextPlace(all, a, -1), c);
  assert.strictEqual(nextPlace(all, { file: 'a.cs', line: 9, col: 6 }, -1), b);
});
