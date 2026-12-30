'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Snippets = require('../src/renderer/snippets');

const kw = (...l) => l.map((label) => ({ label, kind: 'keyword' }));
const names = (...a) => Snippets.extra(...a).map((s) => s.label);

test('offers the missing snippets only where they fit', () => {
  assert.deepEqual(names(kw('try', 'switch', 'for'), '    ', ''), ['try', 'tryf', 'switch']);
  assert.deepEqual(names(kw('try', 'switch'), '    var x = ', ''), []); // in the middle of a statement
  assert.deepEqual(names(kw('public'), '    ', 'class A { }'), []); // between members, not a test file
  assert.deepEqual(names(kw('public'), '    ', 'public class SlotTests { }'), ['fact', 'theory']);
  assert.deepEqual(names(kw('for', 'try'), '    ', 'public class SlotTests { }'), ['try', 'tryf']); // in a test's body
  assert.deepEqual(names([...kw('try'), { label: 'try', kind: 'snippet' }], '', ''), ['tryf']); // Roslyn has it by now
  assert.deepEqual(names([], '    ', '', 'tryf'), ['tryf']); // typed past the keyword before Roslyn answered
});

test('a snippet sorts before the keyword of the same name, after shorter ones', () => {
  assert.ok(Snippets.before('for') < 'for');
  assert.ok(Snippets.before('for') > 'fo');
  assert.ok(Snippets.before('foreach') > 'for');
});
