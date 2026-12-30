'use strict';
// Undo and redo when a file open in the editor changes on disk (LineDiff.takeIn).
const test = require('node:test');
const assert = require('node:assert');
const LineDiff = require('../src/renderer/linediff');

// Undo as Monaco does it: a step holds the places and texts it changed, so it only fits the text it was
// made in. Carrying steps over to another text without making them again garbles it.
class Model {
  constructor(text) { this.text = text; this.past = []; this.future = []; this.alt = 1; this.last = 1; }
  getValue() { return this.text; }
  getAlternativeVersionId() { return this.alt; }
  canUndo() { return this.past.length > 0; }
  canRedo() { return this.future.length > 0; }
  swap(changes) { for (const c of [...changes].reverse()) { assert.strictEqual(this.text.slice(c.at, c.at + c.old.length), c.old, 'the step fits the text'); this.text = this.text.slice(0, c.at) + c.now + this.text.slice(c.at + c.old.length); } }
  put(edits, asStep) {
    const before = this.alt;
    let by = 0;
    const step = edits.map((e) => { const c = { at: e.start, old: this.text.slice(e.start, e.end), now: e.text, to: e.start + by }; by += e.text.length - (e.end - e.start); return c; });
    this.swap(step);
    this.alt = ++this.last;
    if (asStep) { this.past.push({ step, before, after: this.alt }); this.future = []; }
  }
  undo() { const s = this.past.pop(); this.swap(s.step.map((c) => ({ at: c.to, old: c.now, now: c.old }))); this.alt = s.before; this.future.push(s); }
  redo() { const s = this.future.pop(); this.swap(s.step); this.alt = s.after; this.past.push(s); }
}
const put = (m, text, edits, asStep) => { assert.strictEqual(text, m.getValue()); m.put(edits, asStep); };
const type = (m, from, to) => { const at = m.text.indexOf(from); m.put([{ start: at, end: at + from.length, text: to }], true); };
const walk = (m, how) => { const out = []; while (m[how === 'undo' ? 'canUndo' : 'canRedo']()) { m[how](); out.push(m.text); } return out; };

const BASE = 'a\nb\nc\nd\ne\nf\ng\n';

test('steps undone before a change on disk can still be redone, in order', () => {
  const m = new Model(BASE);
  type(m, 'a', 'a1'); type(m, 'a1', 'a12'); type(m, 'a12', 'a123'); m.undo(); m.undo(); m.undo();
  LineDiff.takeIn(m, BASE, BASE.replace('f', 'AGENT\nf'), put);
  assert.strictEqual(m.text, 'a\nb\nc\nd\ne\nAGENT\nf\ng\n');
  assert.deepStrictEqual(walk(m, 'redo'), ['a1', 'a12', 'a123'].map((x) => x + '\nb\nc\nd\ne\nAGENT\nf\ng\n'));
});

test('undo goes through your own steps and leaves the change on disk in', () => {
  const m = new Model(BASE);
  type(m, 'g', 'g1'); type(m, 'g1', 'g12');
  LineDiff.takeIn(m, BASE, 'NEW\n' + BASE, put);
  assert.strictEqual(m.text, 'NEW\na\nb\nc\nd\ne\nf\ng12\n');
  const texts = walk(m, 'undo');
  assert.deepStrictEqual(texts, ['NEW\na\nb\nc\nd\ne\nf\ng1\n', 'NEW\n' + BASE]);
  assert.strictEqual(walk(m, 'redo').pop(), 'NEW\na\nb\nc\nd\ne\nf\ng12\n');
});

test('with no steps of your own, a change on disk is nothing to undo', () => {
  const m = new Model(BASE);
  const r = LineDiff.takeIn(m, BASE, 'x\n' + BASE, put);
  assert.deepStrictEqual([m.text, m.canUndo(), m.canRedo(), r.alt === m.alt], ['x\n' + BASE, false, false, true]);
});

test('the version on disk is known again after undoing back to it', () => {
  const m = new Model(BASE);
  type(m, 'g', 'mine');
  const r = LineDiff.takeIn(m, BASE, 'x\n' + BASE, put);
  assert.notStrictEqual(m.alt, r.alt); // unsaved edits
  m.undo();
  assert.deepStrictEqual([m.text, m.alt === r.alt], ['x\n' + BASE, true]);
});

test('a step on the very lines the disk changed keeps your text for them, and the other changes', () => {
  const m = new Model(BASE);
  type(m, 'b', 'mine'); m.undo();
  LineDiff.takeIn(m, BASE, 'a\nTHEIRS\nc\nd\ne\nf\nG\n', put);
  assert.strictEqual(m.text, 'a\nTHEIRS\nc\nd\ne\nf\nG\n');
  assert.deepStrictEqual(walk(m, 'redo'), ['a\nmine\nc\nd\ne\nf\nG\n']);
});

test('a very long history stays sound: every step still fits its text', () => {
  const m = new Model(BASE);
  for (let i = 0; i < 450; i++) type(m, 'g', 'xg');
  for (let i = 0; i < 10; i++) m.undo();
  LineDiff.takeIn(m, BASE, 'NEW\n' + BASE, put);
  assert.ok(m.text.startsWith('NEW\n'));
  assert.strictEqual(walk(m, 'redo').length, 10);
  assert.strictEqual(walk(m, 'undo').pop(), BASE);
});

test('positions move along with the changes around them', () => {
  const edits = [{ start: 0, end: 0, text: 'NEW\n' }, { start: 4, end: 6, text: 'z' }];
  assert.deepStrictEqual([0, 3, 4, 5, 8].map((p) => LineDiff.shift(p, edits)), [4, 7, 8, 9, 11]);
});
