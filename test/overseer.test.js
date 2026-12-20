'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const B = require('../src/overseer/board');
const { parseArgs, readKeys } = require('../src/overseer/client');

const term = (id, title, command, text, extra = {}) => ({ id, title, kind: 'terminal', command, cwd: '~/Projects/app', text, ...extra });

test('finds REKIH\'s data folder on each system', () => {
  assert.strictEqual(B.dataDir('win32', { APPDATA: 'C:/Users/me/AppData/Roaming' }, 'C:/Users/me'), path.join('C:/Users/me/AppData/Roaming', 'REKIH'));
  assert.strictEqual(B.dataDir('darwin', {}, '/Users/me'), path.join('/Users/me', 'Library', 'Application Support', 'REKIH'));
  assert.strictEqual(B.dataDir('linux', {}, '/home/me'), path.join('/home/me', '.config', 'REKIH'));
  assert.strictEqual(B.dataDir('linux', { XDG_CONFIG_HOME: '/cfg' }, '/home/me'), path.join('/cfg', 'REKIH'));
  assert.strictEqual(B.dataDir('win32', { REKIH_DATA: 'D:/test' }, 'C:/Users/me'), 'D:/test');
});

test('names what runs in a tab', () => {
  assert.strictEqual(B.agentKind(''), 'Shell');
  assert.strictEqual(B.agentKind('claude'), 'Claude Code');
  assert.strictEqual(B.agentKind('claude --resume'), 'Claude Code');
  assert.strictEqual(B.agentKind('codex'), 'Codex');
  assert.strictEqual(B.agentKind('qwen'), 'Qwen agent');
  assert.strictEqual(B.agentKind('ollama run llama3.2'), 'Qwen chat');
  assert.strictEqual(B.agentKind('npm run dev'), 'npm');
});

test('spots an agent asking you something, only near the bottom of its text', () => {
  assert.ok(B.looksWaiting('Edit src/a.js\nDo you want to make this edit to a.js?\n❯ 1. Yes\n  2. No'));
  assert.ok(B.looksWaiting('Run `npm test`? [y/N] '));
  assert.ok(!B.looksWaiting('All 21 tests pass.\n> '));
  const old = 'Run `npm test`? [y/N] y\n' + Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');
  assert.ok(!B.looksWaiting(old), 'an answered question far up the screen is not waiting');
});

test('a shell at its prompt is idle; one printing a build is working', () => {
  assert.ok(B.atPrompt('PS C:\\Users\\me\\Projects>'));
  assert.ok(B.atPrompt('me@box:~/app$ '));
  assert.ok(!B.atPrompt('  vite v5 dev server running at http://localhost:5173'));
  const { tracked } = B.track({}, { tabs: [term('1', 'T1', '', 'PS C:\\x>'), term('2', 'T2', '', 'compiling 12/40'), term('3', 'C', 'claude', '> ')] }, 0);
  assert.strictEqual(tracked['1'].status, 'idle');
  assert.strictEqual(tracked['2'].status, 'working');
  assert.strictEqual(tracked['3'].status, 'working', 'the prompt rule is only for shells');
});

test('tracks when each terminal changed and tells status changes', () => {
  const t0 = 1_000_000;
  const a = B.track({}, { tabs: [term('1', 'Claude_Main1', 'claude', 'working on it'), { id: 'b', title: 'Web', kind: 'browser' }] }, t0);
  assert.deepStrictEqual(Object.keys(a.tracked).sort(), ['1', '__seen']);
  assert.strictEqual(a.tracked['1'].status, 'working');
  assert.strictEqual(a.events.length, 0, 'the first look reports no changes');

  // Same text 3 minutes later: idle, and the change is told.
  const b = B.track(a.tracked, { tabs: [term('1', 'Claude_Main1', 'claude', 'working on it')] }, t0 + 3 * 60 * 1000);
  assert.strictEqual(b.tracked['1'].status, 'idle');
  assert.strictEqual(b.tracked['1'].changedAt, t0);
  assert.deepStrictEqual(b.events.map((e) => [e.tab, e.from, e.to]), [['Claude_Main1', 'working', 'idle']]);

  // A permission prompt, then the program exits, then the tab closes; a new tab appears.
  const c = B.track(b.tracked, { tabs: [term('1', 'Claude_Main1', 'claude', 'Allow this command?\n❯ 1. Yes')] }, t0 + 4 * 60 * 1000);
  assert.strictEqual(c.tracked['1'].status, 'needs_you');
  const d = B.track(c.tracked, { tabs: [term('1', 'Claude_Main1', 'claude', 'bye', { exited: true })] }, t0 + 5 * 60 * 1000);
  assert.strictEqual(d.tracked['1'].status, 'stopped');
  const e = B.track(d.tracked, { tabs: [term('2', 'Codex', 'codex', 'hi')] }, t0 + 6 * 60 * 1000);
  assert.deepStrictEqual(e.events.map((x) => [x.tab, x.to]), [['Codex', 'working'], ['Claude_Main1', 'closed']]);
});

test('a look by the model is worth it only when something moved', () => {
  const a = B.track({}, { tabs: [term('1', 'A', 'claude', 'x')] }, 0);
  assert.ok(B.worthALook({}, a.tracked));
  const b = B.track(a.tracked, { tabs: [term('1', 'A', 'claude', 'x')] }, 1000);
  assert.ok(!B.worthALook(a.tracked, b.tracked));
  const c = B.track(b.tracked, { tabs: [term('1', 'A', 'claude', 'y')] }, 2000);
  assert.ok(B.worthALook(b.tracked, c.tracked));
});

test('the prompt carries each tab, the last board and the screenshot', () => {
  const snap = { project: 'C:/Users/me/Projects/app', tabs: [
    term('1', 'Claude_Main1', 'claude', 'x'.repeat(10000)),
    { id: 'b', title: 'Web', kind: 'browser', url: 'https://example.com' },
    { id: 'e', title: 'Editor', kind: 'editor', files: ['a.js'], unsaved: true },
  ] };
  const { tracked } = B.track({}, snap, 0);
  const board = { headline: 'All quiet', agents: [], projects: [], alerts: [] };
  const [sys, user] = B.buildMessages(snap, tracked, board, 0, 'BASE64');
  assert.strictEqual(sys.role, 'system');
  assert.deepStrictEqual(user.images, ['BASE64']);
  assert.match(user.content, /Tab "Claude_Main1" \(Claude Code, folder ~\/Projects\/app/);
  assert.match(user.content, /Tab "Web" \(browser\) at https:\/\/example.com/);
  assert.match(user.content, /a\.js open, unsaved changes/);
  assert.match(user.content, /All quiet/);
  assert.ok(user.content.length < 6000, 'long terminal text is cut');
  const [, noImage] = B.buildMessages(snap, tracked, null, 0, null);
  assert.strictEqual(noImage.images, undefined);
  assert.match(noImage.content, /No screenshot this time/);
});

test('reads the model\'s board and drops what is malformed', () => {
  assert.strictEqual(B.parseBoard('not json'), null);
  const b = B.parseBoard('```json\n' + JSON.stringify({
    headline: 'Two agents busy', agents: [{ tab: 'A', status: 'working', doing: 'tests' }, { tab: 'B', status: 'dancing', doing: 'x' }, { status: 'idle' }],
    projects: [{ name: 'app', state: 'halfway' }, { state: 'no name' }], alerts: ['Codex waits', 42, ''],
  }) + '\n```');
  assert.strictEqual(b.headline, 'Two agents busy');
  assert.deepStrictEqual(b.agents.map((a) => [a.tab, a.status]), [['A', 'working'], ['B', 'idle']]);
  assert.deepStrictEqual(b.projects, [{ name: 'app', state: 'halfway' }]);
  assert.deepStrictEqual(b.alerts, ['Codex waits']);
});

test('a status the terminal shows for certain wins over the model', () => {
  const snap = { tabs: [
    term('1', 'Main', 'claude', 'Do you want to proceed?\n❯ 1. Yes'),
    term('2', 'Worker', 'claude', 'done', { exited: true }),
    term('3', 'Codex', 'codex', 'finished'),
    term('4', 'Shell', '', 'PS> '),
  ] };
  const { tracked } = B.track({}, snap, 0);
  tracked['3'].status = 'idle'; // quiet for a while
  const board = { agents: [
    { tab: 'main', status: 'working', doing: 'refactor' },
    { tab: 'Worker', status: 'working', doing: 'tests' },
    { tab: 'Codex', status: 'working', doing: 'still going?' },
  ] };
  const r = B.rows(snap, tracked, board, 0);
  const by = Object.fromEntries(r.map((x) => [x.title, x]));
  assert.strictEqual(by.Main.status, 'needs_you');
  assert.strictEqual(by.Main.doing, 'refactor', 'titles match without regard to case');
  assert.strictEqual(by.Worker.status, 'stopped');
  assert.strictEqual(by.Codex.status, 'idle', 'the model cannot call a quiet tab working');
  assert.strictEqual(r[r.length - 1].title, 'Shell', 'shells come after the agents');
  board.agents[2].status = 'done';
  assert.strictEqual(B.rows(snap, tracked, board, 0).find((x) => x.title === 'Codex').status, 'done');
});

test('draws the board within the terminal width', () => {
  const snap = { tabs: [term('1', 'Claude_Main1', 'claude', 'x')] };
  const { tracked } = B.track({}, snap, 0);
  const board = { headline: 'Busy', agents: [{ tab: 'Claude_Main1', status: 'working', doing: 'y'.repeat(300) }], projects: [{ name: 'app', state: 'ok' }], alerts: ['Look at Codex'] };
  const out = B.render({ snapshot: snap, tracked, board, events: [{ at: 0, tab: 'Claude_Main1', from: 'idle', to: 'working' }], info: { model: 'm' }, now: 0 }, 60);
  const plain = out.replace(/\x1b\[[0-9;]*m/g, '');
  for (const line of plain.split('\n')) assert.ok([...line].length <= 60, `too wide: ${line}`);
  for (const word of ['Agents', 'Projects', 'Needs you', 'Recent changes', 'Claude_Main1', 'Look at Codex']) assert.ok(plain.includes(word), word);
  assert.match(B.render({ info: {} }, 80), /Waiting for REKIH/);
});

test('the keyboard: typing, Enter, Backspace, Ctrl+R, Esc and PgUp come out as actions', () => {
  assert.deepStrictEqual(readKeys('who is stuck?\r'), [{ text: 'who is stuck?' }, { key: 'enter' }]);
  assert.deepStrictEqual(readKeys('ab\x7f'), [{ text: 'ab' }, { key: 'backspace' }]);
  assert.deepStrictEqual(readKeys('\x12'), [{ key: 'ctrl-r' }]);
  assert.deepStrictEqual(readKeys('\x1b'), [{ key: 'escape' }]);
  assert.deepStrictEqual(readKeys('\x1b[5~\x1b[6~'), [{ key: 'pageup' }, { key: 'pagedown' }]);
  assert.deepStrictEqual(readKeys('\x1b[A'), [], 'arrows are ignored, not typed');
  assert.deepStrictEqual(readKeys('r'), [{ text: 'r' }], 'r is a letter for questions now (look now is Ctrl+R)');
  assert.deepStrictEqual(readKeys('x\r\n'), [{ text: 'x' }, { key: 'enter' }], 'CR LF is one Enter');
});

test('wraps answers to the width and keeps their line breaks', () => {
  assert.deepStrictEqual(B.wrap('one two three four', 10), ['one two', 'three four']);
  assert.deepStrictEqual(B.wrap('first\n\nsecond', 20), ['first', '', 'second']);
  assert.deepStrictEqual(B.wrap('x'.repeat(25), 10), ['x'.repeat(10), 'x'.repeat(10), 'x'.repeat(5)]);
});

test('answers lose their Markdown marks and get terminal colours instead', () => {
  const plain = (s) => B.markdownLine(s).replace(/\x1b\[[0-9;]*m/g, '');
  assert.strictEqual(plain('**First:** approve `npm install` in Claude_Main1'), 'First: approve npm install in Claude_Main1');
  assert.strictEqual(plain('## Your moves'), 'Your moves');
  assert.strictEqual(plain('a **bold start that wraps'), 'a bold start that wraps');
  assert.match(B.markdownLine('**x**'), /\x1b\[1mx/);
});

test('a question carries the workspace, the board, recent changes, the conversation and the screenshot', () => {
  const snap = { tabs: [term('1', 'Claude_Main1', 'claude', 'Do you want to proceed?\n❯ 1. Yes')] };
  const { tracked } = B.track({}, snap, 0);
  const board = { headline: 'One blocked', agents: [], projects: [], alerts: ['Main waits'], next: { action: 'Approve Main', why: 'it waits' } };
  const history = [{ q: 'q1', a: 'a1' }, { q: 'unanswered' }];
  const msgs = B.buildQuestion(snap, tracked, board, [{ at: 0, tab: 'Claude_Main1', from: 'working', to: 'needs_you' }], history, 'What next?', 0, 'IMG');
  assert.strictEqual(msgs[0].role, 'system');
  for (const bit of ['Claude_Main1', 'Do you want to proceed?', 'Approve Main', 'working -> needs_you', 'first, second and third']) {
    assert.ok(msgs[0].content.includes(bit) || B.NEXT_QUESTION.includes(bit), bit);
  }
  assert.deepStrictEqual(msgs.slice(1).map((m) => [m.role, m.content]), [['user', 'q1'], ['assistant', 'a1'], ['user', 'What next?']]);
  assert.deepStrictEqual(msgs[3].images, ['IMG']);
  assert.match(B.buildQuestion(null, {}, null, [], [], 'hi', 0, null)[0].content, /no snapshot yet/);
});

test('the board has a next move with its reason', () => {
  const b = B.parseBoard(JSON.stringify({ headline: 'h', agents: [], projects: [], alerts: [], next_move: { action: 'Approve the install in Claude_Main1', why: 'it has waited 3 min and blocks the dark mode work' } }));
  assert.deepStrictEqual(b.next, { action: 'Approve the install in Claude_Main1', why: 'it has waited 3 min and blocks the dark mode work' });
  assert.strictEqual(B.parseBoard(JSON.stringify({ headline: 'h' })).next, null);
  const snap = { tabs: [term('1', 'Claude_Main1', 'claude', 'x')] };
  const plain = B.render({ snapshot: snap, tracked: B.track({}, snap, 0).tracked, board: b, info: {}, now: 0 }, 80).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(plain, /Next move {2}Approve the install in Claude_Main1/);
  assert.match(plain, /because it has waited 3 min/);
});

test('keeps only the newest screenshots', () => {
  const names = ['shot-20261220-100000.jpg', 'shot-20261220-100200.jpg', 'shot-20261220-100100.jpg', 'notes.txt'];
  assert.deepStrictEqual(B.oldShots(names, 2), ['shot-20261220-100000.jpg']);
  assert.deepStrictEqual(B.oldShots(names, 5), []);
  assert.match(B.shotName(new Date(2026, 11, 20, 9, 5, 7).getTime()), /^shot-20261220-090507\.jpg$/);
});

test('reads the client\'s options', () => {
  assert.deepStrictEqual(parseArgs([]), { every: 60, bell: true, once: false });
  const o = parseArgs(['--model', 'llama3.2', '--every', '5', '--no-bell', '--once']);
  assert.strictEqual(o.model, 'llama3.2');
  assert.strictEqual(o.every, 20, 'no faster than every 20 s');
  assert.strictEqual(o.bell, false);
  assert.strictEqual(o.once, true);
  assert.strictEqual(parseArgs(['--every', 'soon']).every, 60);
  assert.strictEqual(parseArgs(['--ask', 'who is stuck?']).ask, 'who is stuck?');
  assert.strictEqual(parseArgs(['--ask', '']).ask, B.NEXT_QUESTION, 'an empty --ask asks for the next move');
  assert.match(parseArgs(['--bogus']).error, /Unknown option/);
});
