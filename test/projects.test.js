'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const P = require('../src/overseer/projects');
const Cmd = require('../src/overseer/commands');
const B = require('../src/overseer/board');
const { journalSince, focusLine } = require('../src/overseer/client');

const strip = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');
const H = path.join(os.tmpdir(), 'rekih-home');

function reg3() {
  const reg = P.emptyRegistry();
  P.addProject(reg, { folder: path.join(H, 'Projects', 'web-dashboard'), now: 1, home: H });
  P.addProject(reg, { folder: path.join(H, 'Projects', 'calc-lang'), now: 1, home: H });
  P.addProject(reg, { folder: path.join(H, 'Projects', 'web-dashboard', 'packages', 'ui'), name: 'ui kit', now: 1, home: H });
  return reg;
}

test('projects: added once per folder, named after it, found by number, name or start of name', () => {
  const reg = reg3();
  assert.deepStrictEqual(reg.projects.map((p) => p.name), ['web-dashboard', 'calc-lang', 'ui-kit']);
  assert.strictEqual(P.addProject(reg, { folder: path.join(H, 'Projects', 'calc-lang') + path.sep, now: 2, home: H }).added, false);
  assert.strictEqual(P.findProject(reg, '2').name, 'calc-lang');
  assert.strictEqual(P.findProject(reg, 'CALC').name, 'calc-lang');
  assert.strictEqual(P.findProject(reg, 'web-dashboard').name, 'web-dashboard');
  assert.strictEqual(P.findProject(reg, 'nope'), null);
  // Same folder name elsewhere gets a different name.
  assert.strictEqual(P.addProject(reg, { folder: path.join(H, 'old', 'calc-lang'), now: 3, home: H }).project.name, 'calc-lang-2');
});

test('projects: a tab belongs to the deepest tracked folder that holds it', () => {
  const reg = reg3();
  const at = (f) => (P.projectForPath(reg, f, process.platform, H) || {}).name || null;
  assert.strictEqual(at(path.join(H, 'Projects', 'web-dashboard', 'src')), 'web-dashboard');
  assert.strictEqual(at(path.join(H, 'Projects', 'web-dashboard', 'packages', 'ui', 'src')), 'ui-kit');
  assert.strictEqual(at('~/Projects/calc-lang'), 'calc-lang');
  assert.strictEqual(at(path.join(H, 'Projects', 'calc-language')), null); // a longer name is not inside
  assert.strictEqual(at(path.join(H, 'Projects')), null);
});

test('projects: to-dos tick off by number among the open ones, by #id or by words', () => {
  const p = reg3().projects[0];
  P.addTodo(p, 'wire the toggle', 10);
  P.addTodo(p, 'write tests', 11);
  P.addTodo(p, 'update the docs', 12);
  assert.strictEqual(P.completeTodo(p, '2', 20).text, 'write tests');
  assert.strictEqual(P.completeTodo(p, '2', 21).text, 'update the docs'); // now the 2nd open one
  assert.strictEqual(P.completeTodo(p, 'toggle', 22).text, 'wire the toggle');
  assert.strictEqual(P.completeTodo(p, '1', 23), null);
  P.addTodo(p, 'ship it', 30);
  assert.strictEqual(P.openTodos(p)[0].id, 4);
});

test('focus: one at a time, timed per day across sessions', () => {
  const reg = reg3();
  const day = new Date(2026, 11, 20, 9, 0).getTime();
  P.setFocus(reg, 'web-dashboard', day);
  P.setFocus(reg, 'calc-lang', day + 30 * 60e3); // 30 min on web
  P.setFocus(reg, 'web-dashboard', day + 45 * 60e3); // 15 min on calc
  const now = day + 105 * 60e3; // 60 more on web
  assert.strictEqual(P.focusTime(reg, 'web-dashboard', P.startOfDay(now), now), 90 * 60e3);
  assert.strictEqual(P.focusTime(reg, 'calc-lang', P.startOfDay(now), now), 15 * 60e3);
  assert.strictEqual(P.focusTime(reg, 'web-dashboard', day + 100 * 60e3, now), 5 * 60e3);
  P.removeProject(reg, reg.projects[0], now);
  assert.strictEqual(reg.focus, null);
});

test('git: porcelain v2 status and log are read', () => {
  const g = P.parseGitStatus([
    '# branch.oid abc', '# branch.head feature/dark-mode', '# branch.upstream origin/feature/dark-mode', '# branch.ab +2 -3',
    '1 M. N... 100644 100644 100644 a b src/a.ts', '1 .M N... 100644 100644 100644 a b src/b.ts', '1 MM N... 1 1 1 a b c',
    'u UU N... 1 1 1 1 a b c d', '? new.txt', '? other.txt',
  ].join('\n'));
  assert.deepStrictEqual(g, { branch: 'feature/dark-mode', upstream: 'origin/feature/dark-mode', ahead: 2, behind: 3, staged: 2, changed: 2, untracked: 2, conflicts: 1 });
  assert.deepStrictEqual(P.parseLog('1700000000\tFix: a\tb\n\n'), [{ at: 1700000000000, subject: 'Fix: a\tb' }]);
});

test('health and flow alerts: waiting agents, conflicts, a stalled focus, a checkpoint due', () => {
  const reg = reg3();
  const now = 10 * 3600e3;
  P.setFocus(reg, 'web-dashboard', now - 3600e3);
  const gits = {
    'web-dashboard': { repo: true, staged: 0, changed: 12, untracked: 1, conflicts: 0, behind: 0, last: { at: now - 3 * 3600e3, subject: 'x' } },
    'calc-lang': { repo: true, staged: 0, changed: 0, untracked: 0, conflicts: 2, behind: 0, last: { at: now - 60e3, subject: 'y' } },
  };
  const byProject = new Map([
    ['web-dashboard', [{ title: 'Claude_Main1', agent: true, status: 'idle', since: now - 25 * 60e3 }]],
    ['calc-lang', [{ title: 'Codex', agent: true, status: 'needs_you', since: now - 5 * 60e3 }]],
  ]);
  assert.strictEqual(P.health(reg.projects[1], gits['calc-lang'], byProject.get('calc-lang'), now).state, 'conflict');
  const alerts = P.flowAlerts(reg, gits, byProject, now).join('\n');
  assert.match(alerts, /calc-lang: 2 merge conflicts/);
  assert.match(alerts, /calc-lang: Codex is waiting for you \(5m\)/);
  assert.match(alerts, /web-dashboard: 13 uncommitted changes, last commit 3h ago: commit a checkpoint\?/);
  assert.match(alerts, /web-dashboard \(your focus\): nothing has moved for 25m/);
  reg.projects[1].status = 'paused';
  assert.doesNotMatch(P.flowAlerts(reg, gits, byProject, now).join('\n'), /calc-lang/);
});

test('tables fit the width, with box lines, and cut long cells', () => {
  const lines = P.table([{ label: '#', right: true }, { label: 'Name' }, { label: 'Next', shrink: 1 }],
    [['1', 'web', 'a very long next step '.repeat(10)], ['22', 'calc', 'short']], 50);
  for (const l of lines) assert.ok(strip(l).length <= 49, `too wide: ${strip(l)}`);
  assert.match(strip(lines[0]), /^┌─+┬─+┬─+┐$/);
  assert.match(strip(lines[3]), /│  1 │ web  │ a very long .*…/);
  const reg = reg3();
  const t = P.projectsTable(reg, {}, new Map(), Date.now(), 120).map(strip);
  assert.strictEqual(t.length, 3 + 1 + 3);
  assert.ok(t.every((l) => l.length <= 119));
});

test('commands: focus, goal, step, todo and done work on the focus project when none is named', async () => {
  const reg = reg3();
  const ctx = { reg, gits: {}, byProject: new Map(), now: 1000, width: 100, home: H };
  const r = (c, a) => Cmd.run(ctx, c, a);
  assert.match(strip((await r('todo', 'write tests')).lines[0]), /Which project\?/);
  assert.match(strip((await r('focus', 'calc')).lines[0]), /Focus: calc-lang/);
  assert.strictEqual(reg.focus.name, 'calc-lang');
  await r('goal', 'parser split into lexer + parser, all 40 tests green');
  await r('step', 'make tokenize() handle empty input');
  await r('todo', 'write tests for empty input');
  await r('todo', '@web add the dark mode toggle');
  await r('todo', 'web-dashboard ship the settings page');
  const calc = reg.projects[1];
  assert.strictEqual(calc.goal, 'parser split into lexer + parser, all 40 tests green');
  assert.strictEqual(calc.next, 'make tokenize() handle empty input');
  assert.deepStrictEqual(calc.todos.map((t) => t.text), ['write tests for empty input']);
  assert.deepStrictEqual(reg.projects[0].todos.map((t) => t.text), ['add the dark mode toggle', 'ship the settings page']);
  const done = await r('done', '1');
  assert.ok(done.changed);
  assert.match(strip(done.lines.join('\n')), /Done on calc-lang: write tests for empty input[\s\S]*No to-dos left/);
  assert.match(strip((await r('status', 'web paused waiting on design')).lines[0]), /web-dashboard is paused: waiting on design/);
  assert.match(reg.projects[0].notes[0].text, /paused: waiting on design/);
  const card = strip((await r('p', 'calc')).lines.join('\n'));
  assert.match(card, /Goal\s+parser split/);
  assert.match(card, /Next\s+make tokenize/);
  const off = await r('focus', 'off');
  assert.match(off.journal, /focus off: calc-lang/);
  assert.strictEqual(await r('nonsense', ''), null);
});

test('commands: /track takes the tabs\' folders, not home or ~/Projects itself; /scan finds repos', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rekih-proj-'));
  const projects = path.join(home, 'Projects');
  for (const n of ['alpha', 'beta', 'notes']) fs.mkdirSync(path.join(projects, n), { recursive: true });
  let git = true;
  try { for (const n of ['alpha', 'beta']) execFileSync('git', ['init', '-q', path.join(projects, n)]); } catch { git = false; }
  const reg = P.emptyRegistry();
  const snapshot = { tabs: [
    { kind: 'terminal', cwd: '~/Projects', command: 'claude' },
    { kind: 'terminal', cwd: home, command: '' },
    { kind: 'terminal', cwd: path.join(projects, 'alpha'), command: 'claude' },
    { kind: 'terminal', cwd: path.join(projects, 'alpha'), command: 'codex' },
  ] };
  const ctx = { reg, gits: {}, byProject: new Map(), snapshot, now: 5, width: 100, home };
  const t = await Cmd.run(ctx, 'track', '');
  assert.deepStrictEqual(reg.projects.map((p) => p.name), ['alpha']);
  assert.ok(t.refresh && t.changed);
  if (git) {
    const s = await Cmd.run(ctx, 'scan', '');
    assert.strictEqual(s.scan.length, 2);
    ctx.scan = s.scan;
    assert.match(strip(s.lines.join('\n')), /alpha \(tracked as alpha\)[\s\S]*beta/);
    await Cmd.run(ctx, 'track', 'all');
    assert.deepStrictEqual(reg.projects.map((p) => p.name), ['alpha', 'beta']);
    const info = await P.gitInfo(path.join(projects, 'beta'), home);
    assert.strictEqual(info.repo, true);
  }
  await Cmd.run(ctx, 'track', 'notes as Notebook');
  assert.strictEqual(reg.projects[reg.projects.length - 1].name, 'Notebook');
  assert.strictEqual((await P.gitInfo(path.join(projects, 'notes'), home)).repo, git ? false : false);
});

test('commands: /standup gathers commits, ticked to-dos and the journal into a question', async () => {
  const reg = reg3();
  const now = Date.now();
  P.addTodo(reg.projects[0], 'wire toggle', now - 3600e3);
  P.completeTodo(reg.projects[0], '1', now - 600e3);
  const r = await Cmd.run({ reg, gits: {}, byProject: new Map(), now, width: 100, home: H, journalSince: () => '10:02 Claude_Main1: working → needs_you' }, 'standup', '8');
  assert.match(r.label, /^\/standup/);
  assert.match(r.ask, /## web-dashboard[\s\S]*To-dos done:\n- wire toggle/);
  assert.match(r.ask, /What the overseer saw[\s\S]*needs_you/);
  assert.match(r.ask, /Do not invent work/);
});

test('the model hears about the tracked projects and the focus', () => {
  const reg = reg3();
  P.setFocus(reg, 'calc-lang', 0);
  reg.projects[1].goal = 'all tests green';
  const text = P.describeProjects(reg, {}, new Map(), 60e3);
  assert.match(text, /FOCUS: calc-lang/);
  assert.match(text, /calc-lang .*goal: all tests green/);
  const msgs = B.buildMessages({ tabs: [] }, {}, null, 0, null, text);
  assert.match(msgs[1].content, /FOCUS: calc-lang/);
  assert.match(msgs[0].content, /FOCUS project first/);
  const q = B.buildQuestion({ tabs: [] }, {}, null, [], [], 'next?', 0, null, text);
  assert.match(q[0].content, /FOCUS: calc-lang/);
});

test('the board shows the focus line, the projects table and the overseer\'s own alerts', () => {
  const reg = reg3();
  P.setFocus(reg, 'web-dashboard', 0);
  reg.projects[0].next = 'wire the toggle';
  const focus = strip(focusLine(reg, 100 * 60e3));
  assert.match(focus, /◉ Focus web-dashboard · 1h 40m .* next: wire the toggle .* stand up/);
  const out = strip(B.render({ snapshot: { tabs: [] }, projects: { focus, table: P.boardTable(reg, {}, new Map(), 0, 100), alerts: ['calc-lang: Codex is waiting for you'] } }, 100));
  assert.match(out, /◉ Focus web-dashboard/);
  assert.match(out, /Projects[\s\S]*┌[\s\S]*web-dashboard[\s\S]*wire the toggle/);
  assert.match(out, /Needs you\n  ! calc-lang: Codex is waiting for you/);
});

test('the board puts what needs you and the next move above the agents, and says a wait only once', () => {
  const board = { headline: 'h', agents: [], projects: [], alerts: ['Claude_Main1 is waiting for approval to run npm install', 'Tests fail in calc'], next: { action: 'Approve it', why: 'blocked' } };
  const snapshot = { tabs: [{ id: 'a', kind: 'terminal', title: 'Claude_Main1', command: 'claude', text: 'x' }] };
  const out = strip(B.render({ snapshot, board, projects: { alerts: ['web: Claude_Main1 is waiting for you (4m)'] } }, 120));
  assert.ok(out.indexOf('Needs you') < out.indexOf('Next move') && out.indexOf('Next move') < out.indexOf('Agents'));
  assert.match(out, /web: Claude_Main1 is waiting for you \(4m\)/);
  assert.doesNotMatch(out, /waiting for approval/);
  assert.match(out, /Tests fail in calc/);
});

test('the journal is read back by time for the stand-up', () => {
  const j = ['', '## 20/12/2026, 09:00:00: overseer started (m)', '- 09:05 Two agents busy', '- 10:30 Q: what next?', '  A: x',
    '- 11:00 focus: calc-lang', '## 21/12/2026, 08:00:00: overseer started (m)', '- 08:10 calc green'].join('\n');
  const since = new Date(2026, 11, 20, 10, 0).getTime();
  assert.strictEqual(journalSince(j, since), '11:00 focus: calc-lang\n08:10 calc green');
});
