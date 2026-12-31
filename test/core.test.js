'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const {
  defaultWorkspace, isWorkspace, migrateWorkspace, resolveCwd, shellFor, sortEntries, looksBinary,
} = require('../src/core');
const {
  sideWidth, SIDE_WIDTH, resizePair, normaliseUrl, splitPane, removePane, openProject, workFolder, HOME_URL, QWEN_COMMAND,
  dropZone, moveTab, findSource, clampPip,
} = require('../src/renderer/layout');

test('picture-in-picture finds last time\'s window by id, else by title, and stays on screen', () => {
  const list = [{ id: 'window:11:0', name: 'Song A - Artist' }, { id: 'window:22:0', name: 'Subway Game' }];
  assert.strictEqual(findSource(list, { id: 'window:11:0', name: 'Spotify Premium' }).name, 'Song A - Artist', 'same window, new title');
  assert.strictEqual(findSource(list, { id: 'window:99:0', name: 'Subway Game' }).id, 'window:22:0', 'reopened window, same title');
  assert.strictEqual(findSource(list, { id: 'window:99:0', name: 'Gone' }), null);
  assert.deepStrictEqual(clampPip({ w: 5000, h: 50, right: -40, bottom: 9000 }, { width: 1600, height: 900 }, 200, 120),
    { w: 1584, h: 120, right: 0, bottom: 780 });
  assert.deepStrictEqual(clampPip({ w: 420, h: 260, right: 16, bottom: 16 }, { width: 1600, height: 900 }, 200, 120),
    { w: 420, h: 260, right: 16, bottom: 16 });
});

test('dropping a dragged tab: tab bar joins, the middle joins, outer quarters make a side', () => {
  const pane = { left: 0, top: 0, right: 400, bottom: 434 };
  const bar = { left: 0, top: 0, right: 400, bottom: 34 }; // the body below is 400 x 400
  assert.strictEqual(dropZone(pane, bar, 200, 20), 'tabs');
  assert.strictEqual(dropZone(pane, bar, 200, 234), 'center');
  assert.strictEqual(dropZone(pane, bar, 30, 234), 'left');
  assert.strictEqual(dropZone(pane, bar, 380, 234), 'right');
  assert.strictEqual(dropZone(pane, bar, 200, 60), 'top');
  assert.strictEqual(dropZone(pane, bar, 200, 420), 'bottom');
  assert.strictEqual(dropZone(pane, bar, 20, 300), 'left', 'in a corner the nearer edge wins');
  assert.strictEqual(dropZone(pane, bar, 20, 425), 'bottom', 'in a corner the nearer edge wins');
  assert.strictEqual(dropZone(pane, bar, 500, 234), null, 'outside the pane');
});

test('moving tabs between panes keeps the tree sound', () => {
  const tab = (title) => ({ title, kind: 'terminal' });
  const a = { type: 'pane', active: 0, tabs: [tab('a1'), tab('a2')] };
  const b = { type: 'pane', active: 0, tabs: [tab('b1')] };
  let root = { type: 'split', dir: 'row', sizes: [50, 50], children: [a, b] };

  // Join b's tab bar at the front.
  let res = moveTab(root, a, a.tabs[1], b, 'tabs', 0);
  root = res.root;
  assert.strictEqual(res.pane, b);
  assert.deepStrictEqual(b.tabs.map((t) => t.title), ['a2', 'b1']);
  assert.strictEqual(b.active, 0);

  // b's first tab to b's own left edge: a new pane left of b, inside a column-free row.
  res = moveTab(root, b, b.tabs[0], b, 'left');
  root = res.root;
  assert.deepStrictEqual(root.children.map((n) => n.tabs.map((t) => t.title)), [['a1'], ['a2'], ['b1']]);
  assert.strictEqual(Math.round(root.sizes.reduce((x, y) => x + y)), 100);

  // A pane's only tab onto its own edge changes nothing.
  assert.strictEqual(moveTab(root, a, a.tabs[0], a, 'right'), null);

  // Moving the last tab out of a pane removes that pane.
  const lone = root.children[1];
  res = moveTab(root, lone, lone.tabs[0], a, 'bottom');
  root = res.root;
  assert.strictEqual(root.children.length, 2);
  assert.strictEqual(root.children[0].type, 'split');
  assert.strictEqual(root.children[0].dir, 'col');
  assert.deepStrictEqual(root.children[0].children.map((n) => n.tabs[0].title), ['a1', 'a2']);

  // Reordering inside one tab bar.
  const c = { type: 'pane', active: 0, tabs: [tab('x'), tab('y'), tab('z')] };
  moveTab(c, c, c.tabs[0], c, 'tabs', 3);
  assert.deepStrictEqual(c.tabs.map((t) => t.title), ['y', 'z', 'x']);
});

test('the default layout is valid and has the named tabs', () => {
  const ws = defaultWorkspace();
  assert.ok(isWorkspace(ws));
  const titles = [];
  const walk = (n) => (n.type === 'pane' ? n.tabs.forEach((t) => titles.push(t.title)) : n.children.forEach(walk));
  walk(ws.root);
  assert.deepStrictEqual(titles, ['Browser', 'Claude_Worker', 'Claude_Main1', 'Terminal1', 'ASTRATERM', 'Qwen']);
});

test('a broken saved file is not taken for a workspace', () => {
  assert.ok(!isWorkspace(null));
  assert.ok(!isWorkspace({ version: 1, root: { type: 'split', dir: 'row', sizes: [1], children: [] } }));
  assert.ok(!isWorkspace({ version: 4, root: { type: 'pane', tabs: [] } }), 'an unknown newer version');
});

test('~ folders resolve to home, missing folders fall back to home with a note', () => {
  const home = path.join(path.sep, 'home', 'me');
  assert.deepStrictEqual(resolveCwd('~/Projects/x', home, () => true), { cwd: path.join(home, 'Projects', 'x') });
  assert.deepStrictEqual(resolveCwd('~', home, () => true), { cwd: path.normalize(home) });
  const missing = resolveCwd('~/nope', home, () => false);
  assert.strictEqual(missing.cwd, home);
  assert.match(missing.note, /not found/);
  assert.deepStrictEqual(resolveCwd(undefined, home), { cwd: home });
});

test('each OS gets a shell that runs the command and stays open', () => {
  const win = shellFor('claude', 'win32', {});
  assert.strictEqual(win.file, 'powershell.exe');
  assert.ok(win.args.includes('-NoExit'));
  assert.strictEqual(win.args[win.args.length - 1], 'claude');

  const mac = shellFor('codex', 'darwin', {});
  assert.strictEqual(mac.file, '/bin/zsh');
  assert.strictEqual(mac.args[mac.args.length - 1], 'codex; exec "/bin/zsh" -l');

  const linux = shellFor('', 'linux', { SHELL: '/usr/bin/fish' });
  assert.deepStrictEqual(linux, { file: '/usr/bin/fish', args: ['-l'] });
});

test('dragging a gutter keeps the pair total and the 5% minimum', () => {
  assert.deepStrictEqual(resizePair([50, 30, 20], 0, 10), [60, 20, 20]);
  const squeezed = resizePair([50, 30, 20], 0, 100);
  assert.deepStrictEqual(squeezed, [75, 5, 20]);
  const other = resizePair([50, 50], 0, -100);
  assert.deepStrictEqual(other, [5, 95]);
});

test('a saved layout gets the settings added since it was written, and keeps its own', () => {
  const ws = migrateWorkspace({ version: 3, root: { type: 'pane', tabs: [{ title: 'Mine', kind: 'terminal', command: 'claude', cwd: '~/Projects/x' }] } });
  assert.deepStrictEqual(ws.explorer, { pinned: false, root: '~/Projects', width: 320 });
  assert.strictEqual(ws.project, null);
  assert.deepStrictEqual(ws.root.tabs[0], { title: 'Mine', kind: 'terminal', command: 'claude', cwd: '~/Projects/x' });
  assert.ok(isWorkspace(ws));
  assert.ok(!isWorkspace({ version: 2, root: { type: 'pane', tabs: [] } }), 'layouts from before the first release start over');
});

test('the default layout opens terminals in ~/Projects', () => {
  const walk = (n, out) => (n.type === 'pane' ? out.push(...n.tabs) : n.children.forEach((c) => walk(c, out)), out);
  const terms = walk(defaultWorkspace().root, []).filter((t) => t.kind === 'terminal' && !t.skipIfPort);
  assert.ok(terms.length >= 3);
  for (const t of terms) assert.strictEqual(t.cwd, '~/Projects');
});

test('folders sort first, names A-Z ignoring case, numbers in order', () => {
  const sorted = sortEntries([
    { name: 'b.txt', dir: false }, { name: 'src', dir: true }, { name: 'A.md', dir: false },
    { name: 'file10', dir: false }, { name: 'file9', dir: false }, { name: '.git', dir: true },
  ]).map((e) => e.name);
  assert.deepStrictEqual(sorted, ['.git', 'src', 'A.md', 'b.txt', 'file9', 'file10']);
});

test('a NUL byte marks a file as binary', () => {
  assert.ok(!looksBinary(Buffer.from('const x = 1;\n')));
  assert.ok(looksBinary(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])));
});

test('splitting a pane in the same direction shares its space, otherwise nests a split', () => {
  const a = { type: 'pane', tabs: [] };
  const b = { type: 'pane', tabs: [] };
  const c = { type: 'pane', tabs: [] };
  let root = { type: 'split', dir: 'row', sizes: [60, 40], children: [a, b] };
  root = splitPane(root, a, 'row', c);
  assert.deepStrictEqual(root.children, [a, c, b]);
  assert.deepStrictEqual(root.sizes, [30, 30, 40]);

  const d = { type: 'pane', tabs: [] };
  root = splitPane(root, b, 'col', d);
  assert.strictEqual(root.children[2].type, 'split');
  assert.deepStrictEqual(root.children[2].children, [b, d]);

  const lone = { type: 'pane', tabs: [] };
  const e = { type: 'pane', tabs: [] };
  const top = splitPane(lone, lone, 'col', e);
  assert.deepStrictEqual(top, { type: 'split', dir: 'col', sizes: [50, 50], children: [lone, e] });
});

test('removing a pane gives its space to a neighbour and unwraps one-child splits', () => {
  const a = { type: 'pane', tabs: [] };
  const b = { type: 'pane', tabs: [] };
  const c = { type: 'pane', tabs: [] };
  const inner = { type: 'split', dir: 'col', sizes: [50, 50], children: [b, c] };
  let root = { type: 'split', dir: 'row', sizes: [70, 30], children: [a, inner] };
  root = removePane(root, c);
  assert.deepStrictEqual(root.children, [a, b], 'the col split with only b left is replaced by b');
  assert.deepStrictEqual(root.sizes, [70, 30]);
  root = removePane(root, a);
  assert.strictEqual(root, b, 'a split left with one pane becomes that pane');
  assert.strictEqual(removePane(root, b), b, 'the last pane stays');
});

test('the address bar: local hosts get http, sites https, words a search, empty the home page', () => {
  assert.strictEqual(normaliseUrl('localhost:5173'), 'http://localhost:5173');
  assert.strictEqual(normaliseUrl('127.0.0.1:3000/x'), 'http://127.0.0.1:3000/x');
  assert.strictEqual(normaliseUrl('github.com/electron'), 'https://github.com/electron');
  assert.strictEqual(normaliseUrl('https://example.com'), 'https://example.com');
  assert.strictEqual(normaliseUrl('about:blank'), 'about:blank');
  assert.strictEqual(normaliseUrl('electron webview'), 'https://www.google.com/search?q=electron%20webview');
  assert.strictEqual(normaliseUrl('monaco'), 'https://www.google.com/search?q=monaco');
  assert.strictEqual(normaliseUrl('  '), HOME_URL);
});

test('Qwen tabs run the agent on the 32k-context model, also ones saved with an old command', () => {
  assert.strictEqual(QWEN_COMMAND, 'qwen');
  const ws = {
    version: 3,
    root: { type: 'pane', tabs: [
      { title: 'Qwen', kind: 'terminal', command: 'ollama run qwen4', cwd: '~/Projects', lazy: true },
      { title: 'Mine', kind: 'terminal', command: 'ollama run qwen4:35b-a3b', cwd: '~/Projects' },
      { title: 'Qwen', kind: 'terminal', command: 'ollama run qwen4-workspace', cwd: '~/Projects', lazy: true },
      { title: 'Qwen chat', kind: 'terminal', command: 'ollama run qwen4-workspace', cwd: '~/Projects' },
      { title: 'Q', kind: 'terminal', command: 'codex --oss --local-provider ollama -m qwen4-workspace:latest', cwd: '~/Projects' },
    ] },
  };
  migrateWorkspace(ws);
  assert.strictEqual(ws.root.tabs[4].command, QWEN_COMMAND, 'the Codex-based Qwen tab moves to the agent');
  assert.strictEqual(ws.root.tabs[0].command, QWEN_COMMAND);
  assert.strictEqual(ws.root.tabs[1].command, 'ollama run qwen4:35b-a3b', 'a command the user typed is left alone');
  assert.strictEqual(ws.root.tabs[2].command, QWEN_COMMAND, 'the Qwen tab from the last version becomes the agent');
  assert.strictEqual(ws.root.tabs[3].command, 'ollama run qwen4-workspace', 'a Qwen chat tab stays a chat');
  const modelfile = require('fs').readFileSync(require('path').join(__dirname, '..', 'tools', 'qwen.Modelfile'), 'utf8');
  assert.match(modelfile, /^FROM qwen4:35b-a3b$/m);
  assert.match(modelfile, /^PARAMETER num_ctx 32768$/m);
  assert.match(modelfile, /^PARAMETER num_predict \d+$/m, 'a reply cap, so it cannot run forever');
});

test('opening a project moves every terminal, editor and the drawer there and remembers it', () => {
  const ws = defaultWorkspace();
  ws.root.children[1].tabs.push({ title: 'Ed', kind: 'editor', root: '~/Projects', files: ['a.js'], file: 'a.js' });
  openProject(ws, 'C:/Users/me/Projects/my-app');
  const tabsOf = [];
  const walk = (n) => (n.type === 'pane' ? tabsOf.push(...n.tabs) : n.children.forEach(walk));
  walk(ws.root);
  for (const t of tabsOf.filter((x) => x.kind === 'terminal')) assert.strictEqual(t.cwd, 'C:/Users/me/Projects/my-app');
  const ed = tabsOf.find((t) => t.kind === 'editor');
  assert.deepStrictEqual([ed.root, ed.files, ed.file], ['C:/Users/me/Projects/my-app', [], null]);
  assert.strictEqual(ws.explorer.root, 'C:/Users/me/Projects/my-app');
  assert.strictEqual(workFolder(ws), 'C:/Users/me/Projects/my-app');

  openProject(ws, 'C:/x');
  openProject(ws, 'C:/Users/me/Projects/my-app');
  assert.deepStrictEqual(ws.recentProjects, ['C:/Users/me/Projects/my-app', 'C:/x'], 'most recent first, no repeats');

  openProject(ws, '~/Projects');
  assert.strictEqual(ws.project, null, 'back to all projects');
  assert.strictEqual(workFolder(ws), '~/Projects');
  assert.strictEqual(ws.recentProjects.length, 2);
});

test('the editor file list follows a drag, but leaves room for its names and for the code', () => {
  assert.strictEqual(sideWidth(360, 1200), 360);
  assert.strictEqual(sideWidth(10, 1200), 120);
  assert.strictEqual(sideWidth(5000, 1200), 960);
  assert.strictEqual(sideWidth(300, 200), 120);
  assert.strictEqual(sideWidth(undefined, 1200), SIDE_WIDTH);
});
