'use strict';
// The folder tree of the Files drawer and the editor, on a small stand-in for the page and real folders.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { sortEntries, expandHome } = require('../src/core');

const ROW = 22;

class El {
  constructor() { this.children = []; this.dataset = {}; this.style = {}; this.on = {}; this.className = ''; this.hidden = false; this.top = 0; this.parent = null; }
  get classList() {
    const all = () => this.className.split(' ').filter(Boolean);
    return {
      contains: (c) => all().includes(c),
      add: (c) => { if (!all().includes(c)) this.className = [...all(), c].join(' '); },
      remove: (c) => { this.className = all().filter((x) => x !== c).join(' '); },
    };
  }
  get childNodes() { return this.children; }
  get childElementCount() { return this.children.length; }
  append(...els) { for (const e of els) { if (e.parent) e.parent.children = e.parent.children.filter((x) => x !== e); e.parent = this; this.children.push(e); } }
  appendChild(e) { this.append(e); return e; }
  replaceChildren(...els) { for (const c of this.children) c.parent = null; this.children = []; this.append(...els); }
  focus() {}
  addEventListener(type, fn) { (this.on[type] = this.on[type] || []).push(fn); }
  fire(type) { for (const fn of this.on[type] || []) fn({ stopPropagation() {}, preventDefault() {} }); }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(sel) { const need = sel.split('.').filter(Boolean); return this.all().filter((e) => need.every((c) => e.classList.contains(c))); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  scrollIntoView() { this.seen = true; }
  // Like a browser: the scroll position never points past the content, and emptying a box resets it.
  get height() { return this.hidden ? 0 : (this.classList.contains('tree-row') ? ROW : this.children.reduce((n, c) => n + c.height, 0)); }
  get scrollTop() { return (this.top = Math.min(this.top, this.height)); }
  set scrollTop(v) { this.top = Math.max(0, Math.min(v, this.height)); }
}

function setup(t, files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rekih-tree-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const at = (p) => path.join(dir, ...p.split('/'));
  const put = (p) => { fs.mkdirSync(path.dirname(at(p)), { recursive: true }); fs.writeFileSync(at(p), 'x'); };
  files.forEach(put);
  const lists = { before: null };
  const list = async (d) => {
    if (lists.before) await lists.before(d);
    try {
      return { path: d, entries: sortEntries(fs.readdirSync(d, { withFileTypes: true }).map((e) => ({ name: e.name, path: path.join(d, e.name), dir: e.isDirectory() }))) };
    } catch (err) { return { path: d, error: err.message }; }
  };
  const window = { ws: { files: { list, expand: async (p) => expandHome(p) } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'filetree.js'), 'utf8'), { window, document: { createElement: () => new El() } });
  const box = new El();
  const roots = [];
  const make = async (root = dir) => { const tree = new window.FileTree(box, root, { onRoot: (r) => roots.push(r) }); await tree.setRoot(root); return tree; };
  const rows = (tree) => tree.el.querySelectorAll('.tree-row').filter((r) => { for (let e = r; e; e = e.parent) if (e.hidden) return false; return true; });
  const names = (tree) => rows(tree).map((r) => r.querySelector('.fname').textContent);
  const row = (tree, p) => rows(tree).find((r) => r.dataset.path === at(p));
  const settle = () => new Promise((r) => setTimeout(r, 30));
  const click = async (tree, p) => { row(tree, p).fire('click'); await settle(); };
  return { dir, at, put, make, names, row, click, settle, lists, roots, box };
}

const many = Array.from({ length: 40 }, (_, i) => `a${i}.txt`);

test('refresh shows new files and drops deleted ones in open folders, and keeps folders, selection and scroll', async (t) => {
  const s = setup(t, ['App/SecsGem/Host.cs', 'App/SecsGem/Old.cs', ...many]);
  const tree = await s.make();
  await s.click(tree, 'App'); await s.click(tree, 'App/SecsGem'); await s.click(tree, 'App/SecsGem/Host.cs');
  tree.el.scrollTop = 300; s.box.scrollTop = 200; // the editor scrolls the tree, the drawer the box around it
  s.put('App/SecsGem/ToolStateMachine.cs'); fs.rmSync(s.at('App/SecsGem/Old.cs'));
  s.lists.before = async () => { void tree.el.scrollTop; void s.box.scrollTop; }; // the browser lays the page out while the disk is read
  await tree.refresh();
  assert.deepStrictEqual(s.names(tree).slice(0, 4), ['App', 'SecsGem', 'Host.cs', 'ToolStateMachine.cs']);
  assert.ok(!s.names(tree).includes('Old.cs'));
  assert.ok(s.row(tree, 'App/SecsGem/Host.cs').classList.contains('selected'));
  assert.deepStrictEqual([tree.el.scrollTop, s.box.scrollTop], [300, 200]);
});

test('the list stays on screen while a refresh reads the disk', async (t) => {
  const s = setup(t, ['App/a.cs', 'b.txt']);
  const tree = await s.make();
  await s.click(tree, 'App');
  const seen = [];
  s.lists.before = async () => { seen.push(s.names(tree).join()); };
  await tree.refresh();
  assert.deepStrictEqual(seen, ['App,a.cs,b.txt', 'App,a.cs,b.txt']);
});

test('a folder opened or closed while a refresh runs keeps what was clicked', async (t) => {
  const s = setup(t, ['App/a.cs', 'Lib/b.cs']);
  const tree = await s.make();
  await s.click(tree, 'App');
  let once = true;
  s.lists.before = async () => { if (once) { once = false; await s.click(tree, 'App'); await s.click(tree, 'Lib'); } };
  await tree.refresh();
  assert.deepStrictEqual(s.names(tree), ['App', 'Lib', 'b.cs']);
});

test('up one folder shows where you came from, and back returns there with its open folders', async (t) => {
  const s = setup(t, ['Projects/App/SecsGem/Host.cs', 'Projects/Zed/z.txt']);
  const tree = await s.make(s.at('Projects/App'));
  assert.strictEqual(tree.canGoBack(), false);
  await s.click(tree, 'Projects/App/SecsGem');
  await tree.goUp();
  assert.deepStrictEqual([tree.root, s.names(tree)], [s.at('Projects'), ['App', 'Zed']]);
  assert.ok(s.row(tree, 'Projects/App').classList.contains('selected') && s.row(tree, 'Projects/App').seen);
  assert.strictEqual(tree.canGoBack(), true);
  await tree.goBack();
  assert.deepStrictEqual([tree.root, s.names(tree)], [s.at('Projects/App'), ['SecsGem', 'Host.cs']]);
  assert.strictEqual(tree.canGoBack(), false);
  assert.deepStrictEqual(s.roots, [s.at('Projects'), s.at('Projects/App')]);
});

test('the button on a folder row makes that folder the top one, without opening or closing it', async (t) => {
  const s = setup(t, ['Projects/App/SecsGem/Host.cs', 'Projects/notes.txt']);
  const tree = await s.make(s.at('Projects'));
  await s.click(tree, 'Projects/App');
  assert.strictEqual(s.row(tree, 'Projects/notes.txt').querySelector('.tree-top'), null);
  s.row(tree, 'Projects/App/SecsGem').querySelector('.tree-top').fire('click');
  await s.settle();
  assert.deepStrictEqual([tree.root, s.names(tree)], [s.at('Projects/App/SecsGem'), ['Host.cs']]);
  await tree.goBack();
  assert.deepStrictEqual([tree.root, s.names(tree)], [s.at('Projects'), ['App', 'SecsGem', 'notes.txt']]);
});

test('back still finds its folder after a folder in it was renamed', async (t) => {
  const s = setup(t, ['Projects/App/a.cs']);
  const tree = await s.make(s.at('Projects/App'));
  await tree.goUp();
  fs.renameSync(s.at('Projects/App'), s.at('Projects/Shop'));
  tree.renamed(s.at('Projects/App'), s.at('Projects/Shop'));
  await tree.refresh();
  assert.ok(s.row(tree, 'Projects/Shop').classList.contains('selected'));
  await tree.goBack();
  assert.deepStrictEqual([tree.root, s.names(tree)], [s.at('Projects/Shop'), ['a.cs']]);
});

test('a refresh overtaken by a newer one is done when that one is', async (t) => {
  const s = setup(t, ['a.txt']);
  const tree = await s.make();
  let n = 0;
  s.lists.before = () => new Promise((r) => setTimeout(r, n++ ? 60 : 5)); // the second one is slower
  const first = tree.refresh();
  s.put('b.txt');
  tree.refresh();
  await first;
  assert.deepStrictEqual(s.names(tree), ['a.txt', 'b.txt']);
});

test('up at the top of the drive changes nothing', async (t) => {
  const s = setup(t, ['a.txt']);
  const tree = await s.make();
  await tree.goTo(path.parse(s.dir).root);
  await tree.goUp();
  await tree.goBack();
  assert.deepStrictEqual([tree.root, tree.canGoBack()], [s.dir, false]);
});
