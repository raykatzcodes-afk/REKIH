// Edits by line and column, and changing many files at once with nothing half done.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const TextEdits = require('../src/renderer/textedits');
const { applyToFiles, undo } = require('../src/edits');

const edit = (line, col, oldText, newText) => ({ line, col, endLine: line, endCol: col + oldText.length, oldText, newText });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rekih-edits-'));

test('applies edits in any order, keeps CRLF, and refuses text that moved', () => {
  const text = 'int a = a;\r\nb(a);\r\n';
  assert.strictEqual(TextEdits.apply(text, [edit(2, 3, 'a', 'total'), edit(1, 5, 'a', 'total'), edit(1, 9, 'a', 'total')]), 'int total = total;\r\nb(total);\r\n');
  assert.strictEqual(TextEdits.apply(text, [edit(2, 1, '', 'x\ny\n')]), 'int a = a;\r\nx\r\ny\r\nb(a);\r\n');
  assert.throws(() => TextEdits.apply(text, [edit(1, 6, 'a', 'x')]), /changed/);
  assert.throws(() => TextEdits.apply(text, [edit(9, 1, '', 'x')]), /changed/);
  assert.throws(() => TextEdits.apply('abcd', [edit(1, 1, 'abc', 'x'), edit(1, 2, 'bc', 'y')]), /overlap/);
});

test('previews each changed line once', () => {
  const rows = TextEdits.preview('a = a;\nb\n', [edit(1, 5, 'a', 'x'), edit(1, 1, 'a', 'x'), edit(2, 1, 'b', 'c\nd')]);
  assert.deepStrictEqual(rows, [{ line: 1, col: 1, before: 'a = a;', after: 'x = x;', more: 0 }, { line: 2, col: 1, before: 'b', after: 'c', more: 1 }]);
});

test('changes all files or none, keeps the byte order mark, and can be undone', () => {
  const dir = tmp();
  const a = path.join(dir, 'a.cs'), b = path.join(dir, 'b.cs');
  fs.writeFileSync(a, '\uFEFFold;\r\n');
  fs.writeFileSync(b, 'old;\n');
  const bad = applyToFiles([{ file: a, edits: [edit(1, 1, 'old', 'new')] }, { file: b, edits: [edit(1, 2, 'old', 'new')] }]);
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(fs.readFileSync(a, 'utf8'), '\uFEFFold;\r\n', 'the first file was left alone');

  const both = [{ file: a, edits: [edit(1, 1, 'old', 'new')] }, { file: b, edits: [edit(1, 1, 'old', 'new')] }];
  const r = applyToFiles(both);
  assert.ok(r.ok, r.error);
  assert.strictEqual(fs.readFileSync(a, 'utf8'), '\uFEFFnew;\r\n');
  assert.deepStrictEqual(undo(r.id), { ok: true });
  assert.strictEqual(fs.readFileSync(a, 'utf8'), '\uFEFFold;\r\n');
  assert.strictEqual(undo(r.id).ok, false, 'only once');

  const again = applyToFiles(both);
  fs.writeFileSync(b, 'someone else');
  assert.match(undo(again.id).error, /changed since/);
  assert.strictEqual(fs.readFileSync(a, 'utf8'), '\uFEFFnew;\r\n', 'nothing undone');
});

test('leaves files alone that are not UTF-8 text', () => {
  const f = path.join(tmp(), 'latin.cs');
  fs.writeFileSync(f, Buffer.from([0x6f, 0x6c, 0x64, 0x20, 0xe9]));
  assert.match(applyToFiles([{ file: f, edits: [edit(1, 1, 'old', 'new')] }]).error, /UTF-8/);
  assert.strictEqual(fs.readFileSync(f).length, 5);
});
