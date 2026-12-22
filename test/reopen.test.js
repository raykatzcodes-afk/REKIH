const test = require('node:test');
const assert = require('node:assert');
const { openAtClose, toOpen } = require('../src/reopen');
const A = 'p-0123456789', B = 'p-abcdefabcd';

test('closing every window one after another brings them all back, last used on top', () => {
  assert.deepStrictEqual(openAtClose([{ key: A, at: 1000, used: 900 }, { key: '', at: 6000, used: 500 }]), ['', A]);
});

test('a window closed well before the rest stays closed', () => {
  assert.deepStrictEqual(openAtClose([{ key: B, at: 1000, used: 900 }, { key: '', at: 90000, used: 95 }]), ['']);
  assert.deepStrictEqual(openAtClose([{ key: '', at: 1000, used: 900 }, { key: A, at: 90000, used: 95 }]), [A]);
});

test('with nothing usable saved the main window opens', () => {
  for (const bad of [undefined, null, [], ['../x'], [A], 'x']) assert.deepStrictEqual(toOpen(bad, () => false), ['']);
  assert.deepStrictEqual(toOpen(['', A, A, B], (k) => k === A), ['', A]);
});
