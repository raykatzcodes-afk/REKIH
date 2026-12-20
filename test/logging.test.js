'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const T = require('../src/renderer/termlog');
const { createLogger } = require('../src/logger');

// A fake xterm buffer: rows of text, the first `baseY` are scrollback. wrapped: set of row indexes.
function buf(rows, baseY, wrapped = new Set(), type = 'normal') {
  return { type, baseY, length: rows.length, row: (i) => (i < rows.length ? { text: rows[i], wrapped: wrapped.has(i) } : null) };
}
const quiet = { now: 10000, lastOutputAt: 0, limit: 20000 };
// Output still arriving, and too soon after the start for the 10 s look at a busy screen.
const busy = { now: 5000, lastOutputAt: 4900, limit: 20000 };

test('scrollback lines are logged once each, in order', () => {
  const s = T.newState();
  assert.deepStrictEqual(T.collect(s, buf(['a', 'b', 'c', 'screen'], 3), busy), ['a', 'b', 'c']);
  assert.deepStrictEqual(T.collect(s, buf(['a', 'b', 'c', 'd', 'screen'], 4), busy), ['d']);
  assert.deepStrictEqual(T.collect(s, buf(['a', 'b', 'c', 'd', 'screen'], 4), busy), []);
});

test('a wrapped line is joined, and not split across two looks', () => {
  const s = T.newState();
  // row 2 continues row 1 and is the first screen row: rows 1-2 wait until both have scrolled up.
  assert.deepStrictEqual(T.collect(s, buf(['x', 'long li', 'ne here', 'y'], 2, new Set([2])), busy), ['x']);
  assert.deepStrictEqual(T.collect(s, buf(['x', 'long li', 'ne here', 'y'], 3, new Set([2])), busy), ['long line here']);
});

test('a line wrapped right after a space keeps the space', () => {
  // xterm rows are full width: "parser into " ends in a space that belongs to the sentence.
  const s = T.newState();
  assert.deepStrictEqual(T.collect(s, buf(['parser into ', 'a lexer     ', 'scr'], 2, new Set([1])), busy), ['parser into a lexer']);
});

test('the screen is logged when quiet, only what changed, and not again when it scrolls up', () => {
  const s = T.newState();
  assert.deepStrictEqual(T.collect(s, buf(['$ dir', 'file1', '$ '], 0), quiet), ['$ dir', 'file1', '$']);
  assert.deepStrictEqual(T.collect(s, buf(['$ dir', 'file1', '$ '], 0), quiet), []); // unchanged
  // Two lines scroll up, new output below: the scrolled lines were logged already.
  const next = buf(['$ dir', 'file1', '$ echo hi', 'hi', '$ '], 2);
  assert.deepStrictEqual(T.collect(s, next, quiet), ['$ echo hi', 'hi']);
});

test('a busy screen is logged at most every 10 s; a quiet one at once', () => {
  const s = T.newState();
  const at = (now) => ({ now, lastOutputAt: now - 100, limit: 20000 });
  assert.deepStrictEqual(T.collect(s, buf(['✻ Thinking… 1s'], 0), at(20000)), ['✻ Thinking… 1s']); // first look
  assert.deepStrictEqual(T.collect(s, buf(['✻ Thinking… 3s'], 0), at(23000)), []);
  assert.deepStrictEqual(T.collect(s, buf(['✻ Thinking… 10s'], 0), at(30000)), ['✻ Thinking… 10s']);
  assert.deepStrictEqual(T.collect(s, buf(['Done.'], 0), { now: 31000, lastOutputAt: 29000, limit: 20000 }), ['Done.']);
  // A last look (tab closing) does not stop the 10 s looks if the tab carries on.
  T.collect(s, buf(['bye'], 0), { now: Infinity, lastOutputAt: 31000, limit: 20000 });
  assert.deepStrictEqual(T.collect(s, buf(['again'], 0), at(41000)), ['again']);
});

test('blank runs collapse to one blank line', () => {
  const s = T.newState();
  assert.deepStrictEqual(T.collect(s, buf(['', 'a', '', '', '', 'b', 'scr'], 6), busy), ['a', '', 'b']);
});

test('a full, trimmed scrollback is followed by finding the last rows seen', () => {
  const limit = 10;
  const rows = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `r${from + i}`);
  const s = T.newState();
  assert.strictEqual(T.collect(s, buf([...rows(1, 10), 'screen'], 10), { ...busy, limit }).length, 10);
  // Two more lines: xterm dropped r1, r2 at the top, so baseY did not move.
  assert.deepStrictEqual(T.collect(s, buf([...rows(3, 12), 'screen'], 10), { ...busy, limit }), ['r11', 'r12']);
  assert.deepStrictEqual(T.collect(s, buf([...rows(3, 12), 'screen'], 10), { ...busy, limit }), []);
});

test('a cleared terminal starts over at the top', () => {
  const s = T.newState();
  T.collect(s, buf(['a', 'b', 'c', 'scr'], 3), busy);
  assert.deepStrictEqual(T.collect(s, buf(['new', 'scr'], 1), busy), ['new']);
});

test('turned on mid-run: the old scrollback is skipped, the screen is logged once', () => {
  const b = buf(['old1', 'old2', 'on screen'], 2);
  const s = T.stateFromNow(b);
  assert.deepStrictEqual(T.collect(s, b, quiet), ['on screen']);
  const alt = buf(['full screen app'], 0, new Set(), 'alternate');
  alt.normal = b;
  assert.strictEqual(T.stateFromNow(alt).base, 2);
});

test('log lines carry the time and the source, without control characters', () => {
  const d = new Date(2026, 11, 20, 9, 5, 7);
  assert.strictEqual(T.formatLines(d, 'Claude', ['hi\x07', 'there']), '09:05:07 [Claude] hi\n09:05:07 [Claude] there');
  assert.strictEqual(T.logFileName(d), 'REKIH_2026-12-20_09-05-07.txt');
});

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'rekih-log-')); }
const flush = (s) => new Promise((r) => setTimeout(r, 50 + 0 * s));

test('logger: off by default, one file per run, settings kept, folder can change', async () => {
  const data = tmp();
  const t0 = new Date(2026, 11, 20, 14, 3, 22);
  let changes = 0;
  const lg = createLogger({ dataDir: data, defaultDir: path.join(data, 'logs'), now: () => t0, onChange: () => changes++ });
  lg.start();
  assert.strictEqual(lg.state().enabled, false);
  lg.event('not written');
  assert.ok(!fs.existsSync(path.join(data, 'logs')));

  const st = lg.setEnabled(true);
  assert.strictEqual(st.file, path.join(data, 'logs', 'REKIH_2026-12-20_14-03-22.txt'));
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(data, 'current-log.json'), 'utf8')).file, st.file);
  lg.lines([{ source: 'Claude_Main1', lines: ['hello'] }, { source: 'Empty', lines: [] }]);
  lg.setEnabled(false);
  assert.ok(!fs.existsSync(path.join(data, 'current-log.json')));
  lg.setEnabled(true); // same run: same file
  assert.strictEqual(lg.state().file, st.file);

  const other = path.join(data, 'elsewhere');
  const moved = lg.setDir(other);
  assert.strictEqual(path.dirname(moved.file), other);
  lg.stop();
  await flush();

  const text = fs.readFileSync(st.file, 'utf8');
  assert.match(text, /^REKIH session log/);
  assert.match(text, /14:03:22 \[Claude_Main1\] hello/);
  assert.match(text, /\[app\] Logging turned off\./);
  assert.match(text, /\[app\] Log folder changed to/);
  assert.doesNotMatch(text, /not written|Empty/);
  const second = fs.readFileSync(moved.file, 'utf8');
  assert.match(second, /Continued from/);
  assert.match(second, /\[app\] REKIH closed\./);
  assert.ok(changes >= 4);

  // The next run remembers both settings and starts a file of its own.
  const lg2 = createLogger({ dataDir: data, defaultDir: path.join(data, 'logs'), now: () => new Date(2026, 11, 21, 8, 0, 0) });
  lg2.start();
  assert.deepStrictEqual([lg2.state().enabled, path.dirname(lg2.state().file)], [true, other]);
  assert.notStrictEqual(lg2.state().file, moved.file);
  lg2.stop();
  await flush();
});

test('logger: a folder it cannot write to is reported, not thrown', () => {
  const data = tmp();
  const blocker = path.join(data, 'a-file');
  fs.writeFileSync(blocker, 'x');
  const lg = createLogger({ dataDir: data, defaultDir: path.join(blocker, 'logs') });
  const st = lg.setEnabled(true);
  assert.ok(st.error);
  lg.lines([{ source: 'x', lines: ['y'] }]); // no stream: ignored
});
