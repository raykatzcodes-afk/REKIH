// The page: builds the split layout, then manages tabs (terminals, browsers, editors) inside each pane.
// The layout object is the saved state; every change to it is written back (debounced) by save().
// Pane elements are built once and kept (paneOf); splitting or removing a pane rebuilds only the
// split boxes around them (a browser tab whose pane moves reloads its page, terminals carry on).
'use strict';

// Uncaught errors are kept here (and logged) so a debug run can read them back.
window.__errors = [];
window.addEventListener('error', (e) => window.__errors.push(String(e.message)));
window.addEventListener('unhandledrejection', (e) => window.__errors.push(String(e.reason && e.reason.stack || e.reason)));

const W = window.ws;
const { resizePair, normaliseUrl, splitPane, removePane, dropZone, moveTab, openProject, workFolder, HOME_URL, QWEN_COMMAND, QWEN_CHAT_COMMAND, ALL_PROJECTS,
  safeModel, safeHost, DEFAULT_OLLAMA_HOST } = window.Layout;
const tabs = new Map(); // tab id -> runtime { tab, pane, el, term?, fit?, webview?, editor?, exited? }
const paneOf = new WeakMap(); // pane node -> pane runtime { node, root, tabsEl, body }
let workspace = null;
let saveTimer = null;
let lastPane = null; // the pane last clicked or typed in: new terminals and opened files go there
let explorer = null;
let search = null; // Find in files, inside the explorer drawer
let changes = null; // Git changes, in the same drawer

const TERM_THEME = {
  background: '#0f1115', foreground: '#d7dae0', cursor: '#4fd1a5', cursorAccent: '#0f1115',
  selectionBackground: '#2f4f4588',
  black: '#1b1f27', red: '#f07178', green: '#a6da95', yellow: '#eed49f', blue: '#7aa2f7',
  magenta: '#c099ff', cyan: '#7dcfff', white: '#c8ccd4',
  brightBlack: '#5c6370', brightRed: '#ff8b92', brightGreen: '#c3e88d', brightYellow: '#ffd580',
  brightBlue: '#9ab8ff', brightMagenta: '#d7b4ff', brightCyan: '#a5e4ff', brightWhite: '#ffffff',
};
const FONT = '"Cascadia Mono", "Cascadia Code", Consolas, Menlo, "DejaVu Sans Mono", monospace';

const NEW_TAB_KINDS = [
  { label: 'Shell', kind: 'terminal', command: '' },
  { label: 'Claude Code', kind: 'terminal', command: 'claude', hint: 'claude' },
  { label: 'Codex', kind: 'terminal', command: 'codex', hint: 'codex' },
  { label: 'Editor', kind: 'editor', hint: 'files + code editor' },
  { label: 'Qwen', kind: 'terminal', command: QWEN_COMMAND, hint: 'local agent: reads files' },
  { label: 'Qwen chat', kind: 'terminal', command: QWEN_CHAT_COMMAND, hint: 'chat only' },
  { label: 'Browser', kind: 'browser', url: HOME_URL },
  { label: 'VSMicro', kind: 'vsmicro', hint: 'form preview (.cs, .razor)' },
];

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => W.save(workspace), 300);
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function iconButton(text, title, onClick) {
  const b = el('button', 'iconbtn', text);
  b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

function newId() {
  return crypto.randomUUID();
}

function ensureIds(node) {
  if (node.type === 'pane') {
    node.id = node.id || newId();
    node.tabs.forEach((t) => { t.id = t.id || newId(); });
    node.active = Math.min(Math.max(0, node.active | 0), Math.max(0, node.tabs.length - 1));
  } else {
    node.children.forEach(ensureIds);
  }
}

// ---------- splits ----------

function buildNode(node) {
  return node.type === 'split' ? buildSplit(node) : buildPane(node);
}

function buildSplit(node) {
  const box = el('div', `split ${node.dir}`);
  const kids = node.children.map(buildNode);
  kids.forEach((kid, i) => {
    if (i > 0) box.appendChild(gutter(node, i - 1, kids));
    kid.style.flex = `${node.sizes[i]} 1 0`;
    box.appendChild(kid);
  });
  return box;
}

function gutter(node, i, kids) {
  const g = el('div', 'gutter');
  const horizontal = node.dir === 'row';
  g.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    g.setPointerCapture(e.pointerId);
    g.classList.add('active');
    document.body.classList.add('dragging', horizontal ? 'drag-x' : 'drag-y');
    const box = g.parentElement;
    const total = (horizontal ? box.clientWidth : box.clientHeight) || 1;
    const sum = node.sizes.reduce((a, b) => a + b, 0);
    const start = horizontal ? e.clientX : e.clientY;
    const startSizes = node.sizes.slice();
    const move = (ev) => {
      const delta = ((horizontal ? ev.clientX : ev.clientY) - start) / total * sum;
      node.sizes = resizePair(startSizes, i, delta);
      kids[i].style.flex = `${node.sizes[i]} 1 0`;
      kids[i + 1].style.flex = `${node.sizes[i + 1]} 1 0`;
    };
    const up = () => {
      g.removeEventListener('pointermove', move);
      g.removeEventListener('pointerup', up);
      g.removeEventListener('pointercancel', up);
      g.classList.remove('active');
      document.body.classList.remove('dragging', 'drag-x', 'drag-y');
      save();
    };
    g.addEventListener('pointermove', move);
    g.addEventListener('pointerup', up);
    g.addEventListener('pointercancel', up);
  });
  return g;
}

// ---------- panes and tabs ----------

function buildPane(node) {
  const known = paneOf.get(node);
  if (known) return known.root;
  const root = el('section', 'pane');
  const bar = el('div', 'tabbar');
  const tabsEl = el('div', 'tabs');
  const body = el('div', 'body');
  const pane = { node, root, tabsEl, body };
  paneOf.set(node, pane);

  const add = iconButton('+', 'New tab (Ctrl+Shift+T opens a shell)', () => showNewTabMenu(pane, add));
  const right = iconButton('◫', 'Split right: a new shell beside this pane', () => splitWithShell(pane, 'row'));
  const down = iconButton('⬓', 'Split down: a new shell below this pane', () => splitWithShell(pane, 'col'));
  const max = iconButton('⤢', 'Fill the window with this pane (click again to put it back)', () => {
    root.classList.toggle('maximized');
    requestAnimationFrame(() => fitActive(pane));
  });
  bar.append(tabsEl, add, el('span', 'grow'), right, down, max);
  root.append(bar, body);
  const mark = () => { lastPane = pane; };
  root.addEventListener('pointerdown', mark, true);
  root.addEventListener('focusin', mark);
  acceptFileDrops(pane);

  // A tab that already runs (dragged here from another pane) keeps its terminal, page or editor.
  node.tabs.forEach((t) => { const r = tabs.get(t.id); if (r) adoptTab(pane, r); else createTab(pane, t); });
  renderTabs(pane);
  return root;
}

function adoptTab(pane, r) {
  r.pane = pane;
  // A tab shown in the picture-in-picture box stays there; it comes back to its (new) pane later.
  if (!r.pip && r.el.parentElement !== pane.body) pane.body.appendChild(r.el);
}

// ---------- dragging tabs ----------
// Press on a tab and move: a sheet covers the window (browser pages and terminals would take the
// mouse otherwise), a box shows where it will land, and letting go moves the tab there:
// another pane's tab bar or middle joins that pane, an edge makes a new pane on that side.

let justDragged = false;

function panesOnScreen() {
  const max = document.querySelector('.pane.maximized');
  const out = [];
  const walk = (n) => {
    if (n.type === 'split') return n.children.forEach(walk);
    const p = paneOf.get(n);
    if (p && p.root.isConnected && (!max || p.root === max)) out.push(p);
  };
  walk(workspace.root);
  return out;
}

function findDrop(x, y) {
  for (const p of panesOnScreen()) {
    const box = p.root.getBoundingClientRect();
    const bar = p.root.querySelector('.tabbar').getBoundingClientRect();
    const zone = dropZone(box, bar, x, y);
    if (!zone) continue;
    let index;
    let mark = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
    const mid = { x: (box.left + box.right) / 2, y: (bar.bottom + box.bottom) / 2 };
    if (zone === 'tabs') {
      index = [...p.tabsEl.children].filter((tb) => {
        const r = tb.getBoundingClientRect();
        return r.left + r.width / 2 < x;
      }).length;
    }
    if (zone === 'left') mark.right = mid.x;
    if (zone === 'right') mark.left = mid.x;
    if (zone === 'top') { mark.top = bar.bottom; mark.bottom = mid.y; }
    if (zone === 'bottom') mark.top = mid.y;
    return { pane: p, zone, index, mark };
  }
  return null;
}

function startTabDrag(pane, t, b, e) {
  if (e.button !== 0 || e.target.closest('.x, input')) return;
  const sx = e.clientX, sy = e.clientY;
  const mark = document.getElementById('dropmark');
  const ghost = document.getElementById('dragghost');
  let dragging = false;
  let drop = null;
  b.setPointerCapture(e.pointerId);
  const move = (ev) => {
    if (!dragging) {
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
      dragging = true;
      document.body.classList.add('dragging', 'drag-tab');
      b.classList.add('dragging-src');
      ghost.textContent = t.title;
      ghost.style.display = 'block';
    }
    ghost.style.left = ev.clientX + 14 + 'px';
    ghost.style.top = ev.clientY + 12 + 'px';
    drop = findDrop(ev.clientX, ev.clientY);
    if (drop) {
      Object.assign(mark.style, {
        display: 'block', left: drop.mark.left + 'px', top: drop.mark.top + 'px',
        width: drop.mark.right - drop.mark.left + 'px', height: drop.mark.bottom - drop.mark.top + 'px',
      });
    } else {
      mark.style.display = 'none';
    }
  };
  const up = () => {
    b.removeEventListener('pointermove', move);
    b.removeEventListener('pointerup', up);
    b.removeEventListener('pointercancel', cancel);
    document.body.classList.remove('dragging', 'drag-tab');
    b.classList.remove('dragging-src');
    mark.style.display = 'none';
    ghost.style.display = 'none';
    if (!dragging) return;
    justDragged = true;
    setTimeout(() => { justDragged = false; }, 0);
    if (drop) dropTab(pane, t, drop);
  };
  const cancel = () => { drop = null; up(); };
  b.addEventListener('pointermove', move);
  b.addEventListener('pointerup', up);
  b.addEventListener('pointercancel', cancel);
}

function dropTab(from, t, drop) {
  const res = moveTab(workspace.root, from.node, t, drop.pane.node, drop.zone, drop.index);
  if (!res) return;
  workspace.root = res.root;
  const r = tabs.get(t.id);
  const known = paneOf.get(res.pane);
  if (known && r) adoptTab(known, r);
  renderLayout();
  const target = paneOf.get(res.pane);
  if (from.root.isConnected) renderTabs(from);
  else if (lastPane === from) lastPane = null;
  lastPane = target;
  activate(target, res.pane.active);
  save();
}

// Rebuilds the split boxes from the saved tree, reusing every pane element.
function renderLayout() {
  document.getElementById('workspace').replaceChildren(buildNode(workspace.root));
  requestAnimationFrame(() => {
    for (const r of tabs.values()) fitTerm(r);
  });
}

function splitWithShell(pane, dir) {
  const node = { type: 'pane', id: newId(), active: 0, tabs: [] };
  workspace.root = splitPane(workspace.root, pane.node, dir, node);
  renderLayout();
  const added = paneOf.get(node);
  addTab(added, { title: 'Shell', kind: 'terminal', command: '', cwd: workFolder(workspace) });
  save();
}

// A pane whose last tab closed goes away, unless it is the only one.
function dropPaneIfEmpty(pane) {
  if (pane.node.tabs.length || workspace.root === pane.node) return false;
  workspace.root = removePane(workspace.root, pane.node);
  if (lastPane === pane) lastPane = null;
  renderLayout();
  return true;
}

function firstPane(node = workspace.root) {
  return node.type === 'pane' ? paneOf.get(node) : firstPane(node.children[0]);
}

// Where new things go: the pane last used, if it is still on screen.
function targetPane() {
  if (lastPane && lastPane.root.isConnected) return lastPane;
  return firstPane();
}

function addTab(pane, fields) {
  const t = { id: newId(), ...fields };
  logEvent(`Opened tab "${t.title}" (${describeTab(t)}).`);
  pane.node.tabs.push(t);
  createTab(pane, t);
  activate(pane, pane.node.tabs.length - 1);
  save();
  return t;
}

function newTerminal(cwd = workFolder(workspace)) {
  addTab(targetPane(), { title: 'Shell', kind: 'terminal', command: '', cwd });
}

// ---------- dropping files on a pane ----------
// From the Files drawer, an editor's file list, or Windows Explorer. A C# form or user control opens
// in VSMicro; any other file opens in the editor. On a terminal the path is typed instead (quoted),
// so an agent can be pointed at a file by dropping it.

function isFileDrag(e) {
  const types = [...(e.dataTransfer ? e.dataTransfer.types : [])];
  return types.includes(FileTree.DRAG_TYPE) || types.includes('Files');
}

function droppedPaths(e) {
  const own = e.dataTransfer.getData(FileTree.DRAG_TYPE);
  if (own) return [own];
  return [...e.dataTransfer.files].map((f) => W.files.pathFor(f)).filter(Boolean);
}

function acceptFileDrops(pane) {
  const { root } = pane;
  // Capture phase: the editor (Monaco) and the terminal would otherwise take the drop as text.
  root.addEventListener('dragover', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    const r = activeRun(pane);
    root.dataset.dropHint = r && r.term && !r.exited ? 'Drop to type the path' : 'Drop to open: forms and .razor in VSMicro, the rest in the editor';
    root.classList.add('file-over');
  }, true);
  root.addEventListener('dragleave', (e) => { if (!root.contains(e.relatedTarget)) root.classList.remove('file-over'); }, true);
  root.addEventListener('drop', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    root.classList.remove('file-over');
    dropFiles(pane, droppedPaths(e));
  }, true);
}

function activeRun(pane) {
  const t = pane.node.tabs[pane.node.active];
  return t && tabs.get(t.id);
}

async function dropFiles(pane, paths) {
  if (!paths.length) return;
  lastPane = pane;
  const r = activeRun(pane);
  if (r && r.term && !r.exited) {
    const quote = (p) => (/[\s'"&()]/.test(p) ? `"${p}"` : p);
    W.write(r.tab.id, paths.map(quote).join(' ') + ' ');
    r.term.focus();
    return;
  }
  for (const p of paths) {
    const st = await W.files.stat(p);
    if (!st) continue;
    if (await W.vsmicro.renderable(p)) openInVsMicro(p, pane);
    else openInEditor(p, pane);
  }
}

// Opens a file in an editor tab: the target pane's editor if it has one, else any editor,
// else a new editor tab in the target pane. With `here` (a drop), only that pane's editor counts.
async function openInEditor(file, here, at) {
  const pane = here || targetPane();
  const editors = [...tabs.values()].filter((r) => r.editor);
  let r = editors.find((x) => x.pane === pane) || (here ? null : editors[0]);
  if (!r) {
    const t = addTab(pane, { title: 'Editor', kind: 'editor', root: explorer ? explorer.tree.root : workFolder(workspace), files: [] });
    r = tabs.get(t.id);
  } else {
    activate(r.pane, r.pane.node.tabs.indexOf(r.tab));
  }
  await (at ? r.editor.openAt(file, at) : r.editor.open(file));
}

// Shows a C# form or Blazor component in VSMicro: the target pane's VSMicro tab if it has one, else any, else a new one.
function openInVsMicro(file, here) {
  const pane = here || targetPane();
  const all = [...tabs.values()].filter((r) => r.vsmicro);
  const r = all.find((x) => x.pane === pane) || (here ? null : all[0]);
  if (!r) { addTab(pane, { title: 'VSMicro', kind: 'vsmicro', file }); return; }
  activate(r.pane, r.pane.node.tabs.indexOf(r.tab));
  r.vsmicro.load(file);
}
EditorTab.onDesign = (file) => openInVsMicro(file);
// A file dropped outside every pane must not make the window navigate to it.
document.addEventListener('dragover', (e) => { if (isFileDrag(e)) e.preventDefault(); });
document.addEventListener('drop', (e) => { if (isFileDrag(e)) e.preventDefault(); });

function renderTabs(pane) {
  const { node } = pane;
  pane.tabsEl.replaceChildren(...node.tabs.map((t, i) => {
    const r = tabs.get(t.id);
    const b = el('div', 'tab' + (i === node.active ? ' active' : '') + (r && r.exited ? ' exited' : ''));
    b.title = (t.kind === 'browser' ? t.url : t.kind === 'editor' ? 'Files and code editor'
      : t.kind === 'vsmicro' ? `VSMicro: form preview${t.file ? '\n' + t.file : ''}`
      : `${t.command || 'shell'} in ${t.cwd || '~'}`) + '\nDouble-click to rename';
    const label = el('span', 'label', t.title);
    const close = el('button', 'x', '×');
    close.title = 'Close tab';
    b.append(el('span', 'icon', { browser: '◎', editor: '{}', vsmicro: '▣' }[t.kind] || '>_'), label, close);
    b.addEventListener('click', () => { if (!justDragged) activate(pane, node.tabs.indexOf(t)); });
    b.addEventListener('pointerdown', (e) => startTabDrag(pane, t, b, e));
    b.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const run = tabs.get(t.id);
      showMenu([
        ['Show in picture-in-picture', () => run && Pip.showTab(run), { title: 'Keep an eye on this tab in the small box at the bottom right' }],
        ['Rename', () => rename(pane, t, label)],
        '-',
        ['Close', () => closeTab(pane, t)],
      ], e.clientX, e.clientY);
    });
    b.addEventListener('auxclick', (e) => { if (e.button === 1) closeTab(pane, t); });
    label.addEventListener('dblclick', (e) => { e.stopPropagation(); rename(pane, t, label); });
    close.addEventListener('click', (e) => { e.stopPropagation(); closeTab(pane, t); });
    return b;
  }));
  node.tabs.forEach((t, i) => {
    const r = tabs.get(t.id);
    if (r) r.el.classList.toggle('shown', !!r.pip || i === node.active);
  });
  pane.body.querySelectorAll(':scope > .empty').forEach((e) => e.remove());
  const shown = node.tabs[node.active] && tabs.get(node.tabs[node.active].id);
  if (!node.tabs.length) pane.body.appendChild(el('div', 'empty', 'No tabs. Use + to open one.'));
  else if (shown && shown.pip) pane.body.appendChild(Pip.paneNote(shown));
}

function activate(pane, i) {
  if (i < 0 || i >= pane.node.tabs.length) return;
  pane.node.active = i;
  renderTabs(pane);
  save();
  requestAnimationFrame(() => {
    fitActive(pane);
    const r = tabs.get(pane.node.tabs[i].id);
    if (r && r.pending) { r.pending = false; spawn(r); }
    if (r && r.term) r.term.focus();
  });
}

function rename(pane, t, label) {
  const input = el('input');
  input.value = t.title;
  label.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = (keep) => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    if (keep && v && v.slice(0, 40) !== t.title) {
      const r = tabs.get(t.id);
      if (r) flushTab(r); // its lines so far go under the old name
      logEvent(`Renamed tab "${t.title}" to "${v.slice(0, 40)}".`);
      t.title = v.slice(0, 40);
      save();
    }
    renderTabs(pane);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
    e.stopPropagation();
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', (e) => e.stopPropagation());
}

function closeTab(pane, t) {
  const r = tabs.get(t.id);
  if (r && r.pip) Pip.closeIfTab(r);
  if (t.kind === 'terminal' && r && !r.exited &&
      !confirm(`Close "${t.title}"? Whatever runs in it will be stopped.`)) return;
  if (t.kind === 'editor' && r && r.editor && r.editor.hasUnsaved() &&
      !confirm(`"${t.title}" has files with unsaved changes. Close it anyway?`)) return;
  if (r) flushTab(r);
  logEvent(`Closed tab "${t.title}".`);
  if (r) {
    if (r.term) { W.kill(t.id); r.term.dispose(); }
    if (r.editor) r.editor.dispose();
    if (r.vsmicro) r.vsmicro.dispose();
    r.el.remove();
    tabs.delete(t.id);
  }
  const i = pane.node.tabs.indexOf(t);
  pane.node.tabs.splice(i, 1);
  if (pane.node.active >= pane.node.tabs.length) pane.node.active = Math.max(0, pane.node.tabs.length - 1);
  if (!dropPaneIfEmpty(pane)) {
    renderTabs(pane);
    requestAnimationFrame(() => fitActive(pane));
  }
  save();
}

function showNewTabMenu(pane, anchor) {
  const box = anchor.getBoundingClientRect();
  showMenu(NEW_TAB_KINDS.map((k) => [k.label, () => {
    const fields = { title: k.label === 'Claude Code' ? 'Claude' : k.label, kind: k.kind };
    if (k.kind === 'terminal') Object.assign(fields, { command: k.command, cwd: workFolder(workspace) });
    if (k.kind === 'browser') fields.url = k.url;
    if (k.kind === 'editor') Object.assign(fields, { root: explorer ? explorer.tree.root : workFolder(workspace), files: [] });
    addTab(pane, fields);
  }]), box.left, box.bottom + 4);
}

function createTab(pane, t) {
  const r = { tab: t, pane, el: el('div', 'tabbody') };
  pane.body.appendChild(r.el);
  tabs.set(t.id, r);
  if (t.kind === 'browser') startBrowser(r);
  else if (t.kind === 'editor') r.editor = new EditorTab(r.el, t, save);
  else if (t.kind === 'vsmicro') r.vsmicro = new VsMicroTab(r.el, t, { onChange: save, openCode: openInEditor });
  else startTerminal(r);
}

// ---------- terminals ----------

function startTerminal(r) {
  const host = el('div', 'termhost');
  r.el.appendChild(host);
  const term = new Terminal({
    fontFamily: FONT, fontSize: 13, lineHeight: 1.1, cursorBlink: true, scrollback: 20000,
    theme: TERM_THEME, allowProposedApi: true, macOptionIsMeta: true,
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(host);
  r.term = term;
  TermLinks.add(term, (file, at) => openInEditor(file, null, at));
  r.fit = fit;

  term.onData((d) => {
    if (r.exited) { if (d === '\r') spawn(r); return; }
    W.write(r.tab.id, d);
  });

  // Ctrl+C copies when text is selected (otherwise it interrupts, as usual).
  // Ctrl+V / Cmd+V is left to the browser's own paste, which xterm turns into terminal input.
  term.attachCustomKeyEventHandler((ev) => {
    if (ev.type !== 'keydown') return true;
    const mod = ev.ctrlKey || ev.metaKey;
    const key = ev.key.toLowerCase();
    if (mod && key === 'c' && term.hasSelection()) {
      navigator.clipboard.writeText(term.getSelection());
      term.clearSelection();
      return false;
    }
    if (mod && !ev.shiftKey && !ev.altKey && key === 'v') return false;
    return true;
  });
  // Right-click: copy the selection, or paste when nothing is selected.
  host.addEventListener('contextmenu', async (e) => {
    e.preventDefault();
    if (term.hasSelection()) {
      await navigator.clipboard.writeText(term.getSelection());
      term.clearSelection();
    } else {
      const text = await navigator.clipboard.readText();
      if (text) term.paste(text);
    }
  });

  new ResizeObserver(() => fitTerm(r)).observe(host);
  // A lazy tab (Qwen: a 36 GB model) starts only once it is shown, not with the window.
  const active = r.pane.node.tabs[r.pane.node.active] === r.tab;
  if (r.tab.lazy && !active) r.pending = true;
  else spawn(r);
}

function fitTerm(r) {
  if (!r.term || !r.el.classList.contains('shown')) return;
  const d = r.fit.proposeDimensions();
  if (!d || !Number.isFinite(d.cols) || !Number.isFinite(d.rows) || d.cols < 2 || d.rows < 2) return;
  if (d.cols !== r.term.cols || d.rows !== r.term.rows) {
    r.fit.fit();
    W.resize(r.tab.id, r.term.cols, r.term.rows);
  }
}

function fitActive(pane) {
  const t = pane.node.tabs[pane.node.active];
  const r = t && tabs.get(t.id);
  if (r) fitTerm(r);
}

async function spawn(r) {
  r.exited = false;
  renderTabs(r.pane);
  // Hidden tabs cannot measure themselves yet; they start at a guess and fit when first shown.
  const d = r.el.classList.contains('shown') ? r.fit.proposeDimensions() : null;
  const cols = d && Number.isFinite(d.cols) ? d.cols : 120;
  const rows = d && Number.isFinite(d.rows) ? d.rows : 30;
  r.term.resize(Math.max(2, cols), Math.max(2, rows));
  const t = r.tab;
  logEvent(`"${t.title}" started: ${t.command || 'a shell'} (in ${t.cwd || '~'})`);
  await W.spawn({
    id: t.id, command: t.command, cwd: t.cwd, cols: r.term.cols, rows: r.term.rows, skipIfPort: t.skipIfPort,
    model: workspace.localModel, host: workspace.ollamaHost,
  });
}

W.onData((id, data) => {
  const r = tabs.get(id);
  if (r && r.term) { r.term.write(data); r.lastOutputAt = Date.now(); }
});

// ---------- the overseer (`rekih client`) ----------
// While it runs, the main process asks for this once a minute, alongside a screenshot.

const TAIL_LINES = 80;

// The last lines a terminal shows (its scrollback included), without trailing empty lines.
function terminalTail(term) {
  const buf = term.buffer.active;
  const lines = [];
  for (let i = Math.max(0, buf.length - 400); i < buf.length; i++) {
    const line = buf.getLine(i);
    lines.push(line ? line.translateToString(true) : '');
  }
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines.slice(-TAIL_LINES).join('\n');
}

window.__overseerSnapshot = () => ({
  project: workspace && workspace.project || null,
  tabs: [...tabs.values()].map((r) => {
    const t = r.tab;
    const o = { id: t.id, title: t.title, kind: t.kind, shown: r.el.classList.contains('shown') };
    if (r.term) Object.assign(o, {
      command: t.command || '', cwd: t.cwd || '', exited: !!r.exited, pending: !!r.pending,
      lastOutputAt: r.lastOutputAt || 0, text: terminalTail(r.term),
    });
    if (r.webview) o.url = t.url;
    if (r.editor) Object.assign(o, { files: (t.files || []).slice(0, 20), unsaved: r.editor.hasUnsaved() });
    if (r.vsmicro) Object.assign(o, { file: t.file || null, preview: r.vsmicro.summary() });
    return o;
  }),
});

W.onOverseer((on) => { document.getElementById('overseer').hidden = !on; });

// ---------- session logging (bird menu > Logging; the file itself is written by src/logger.js) ----------
// Every LOG_EVERY_MS each terminal's new lines go to the log under the tab's name (see termlog.js
// for how screen text becomes lines). App events (tabs opened, closed, renamed, programs started and
// exited, pages visited, files saved) go in as [app] lines.

const LOG_EVERY_MS = 1500;
const SCROLLBACK = 20000; // the terminals' scrollback size (startTerminal)
let logging = { enabled: false, dir: '', file: null };

function bufferView(b) {
  return {
    type: b.type, baseY: b.baseY, length: b.length,
    // Not trimmed here: a wrapped line's space at the edge belongs to it (termlog trims after joining).
    row: (i) => { const l = b.getLine(i); return l ? { text: l.translateToString(false), wrapped: l.isWrapped } : null; },
  };
}
function termView(term) {
  const v = bufferView(term.buffer.active);
  if (v.type === 'alternate') v.normal = bufferView(term.buffer.normal);
  return v;
}

function logEvent(text) {
  if (logging.enabled) W.log.event(text);
}
window.logEvent = logEvent;

// The lines a terminal added since last time, for the log (also used for its last words on close).
// `final`: the tab is closing or its program ended, so its screen is logged now, quiet or not.
function logBatch(r, final) {
  if (!r.term) return null;
  const view = termView(r.term);
  if (!r.logState) r.logState = r.logFromNow ? TermLog.stateFromNow(view) : TermLog.newState();
  r.logFromNow = false;
  const now = final ? Infinity : Date.now();
  const lines = TermLog.collect(r.logState, view, { now, lastOutputAt: r.lastOutputAt, limit: SCROLLBACK });
  return lines.length ? { source: r.tab.title, lines } : null;
}

function flushTab(r) {
  if (!logging.enabled) return;
  try { const b = logBatch(r, true); if (b) W.log.lines([b]); } catch (err) { window.__errors.push('log: ' + err.message); }
}

function flushLog() {
  if (!logging.enabled) return;
  const batch = [];
  for (const r of tabs.values()) {
    try { const b = logBatch(r); if (b) batch.push(b); } catch (err) { window.__errors.push('log: ' + err.message); }
  }
  if (batch.length) W.log.lines(batch);
}
setInterval(flushLog, LOG_EVERY_MS);

function applyLogState(st, fromNow) {
  const was = logging.enabled;
  logging = st;
  // Turned on while terminals already hold text: start from now, not from their whole history.
  if (st.enabled && !was) for (const r of tabs.values()) { r.logState = null; r.logFromNow = fromNow; }
  const pill = document.getElementById('logpill');
  pill.hidden = !st.enabled;
  pill.title = st.error ? `Logging failed: ${st.error}` : `Logging everything to ${st.file || st.dir}\nClick to open the log folder.`;
  pill.textContent = st.error ? '● Logging failed' : '● Logging';
}
W.log.onState((st) => applyLogState(st, true));

function describeTab(t) {
  if (t.kind === 'browser') return `browser at ${t.url}`;
  if (t.kind === 'editor') return `editor in ${t.root || ''}`;
  if (t.kind === 'vsmicro') return `VSMicro preview of ${t.file || 'nothing yet'}`;
  return `${t.command || 'shell'} in ${t.cwd || '~'}`;
}

async function toggleLogging() {
  const st = await W.log.enable(!logging.enabled);
  applyLogState(st, true);
  if (st.enabled) {
    logEvent(`Open tabs: ${[...tabs.values()].map((r) => `"${r.tab.title}" (${describeTab(r.tab)})`).join(', ')}.`);
  }
  if (st.error) alert(`Logging could not start: ${st.error}`);
}

async function pickLogFolder() {
  const st = await W.log.pickDir();
  applyLogState(st, true);
  if (st.error) alert(`Logging could not use that folder: ${st.error}`);
}

async function openLogFolder() {
  const err = await W.log.openDir();
  if (err) alert(`Could not open the log folder: ${err}`);
}

W.onExit((id, code) => {
  const r = tabs.get(id);
  if (!r || !r.term) return;
  flushTab(r);
  logEvent(`"${r.tab.title}" exited with code ${code}.`);
  r.exited = true;
  r.term.write(`\r\n\x1b[90m[exited with code ${code}. Press Enter to start it again.]\x1b[0m\r\n`);
  renderTabs(r.pane);
});

// ---------- browser tabs ----------

function startBrowser(r) {
  const t = r.tab;
  const nav = el('div', 'nav');
  const view = el('div', 'viewhost');
  const wv = document.createElement('webview');
  const waiting = el('div', 'waiting');
  waiting.hidden = true;
  waiting.append(el('div', 'spinner'), el('div', null, ''));
  const address = el('input');
  address.value = t.url;
  address.spellcheck = false;

  nav.append(
    iconButton('←', 'Back', () => wv.canGoBack() && wv.goBack()),
    iconButton('→', 'Forward', () => wv.canGoForward() && wv.goForward()),
    iconButton('⟳', 'Reload', () => wv.reload()),
    address,
    iconButton('↗', 'Open in your browser', () => W.openExternal(wv.getURL())),
  );
  view.append(wv, waiting);
  r.el.append(nav, view);
  r.webview = wv;

  address.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    t.url = normaliseUrl(address.value);
    address.value = t.url;
    wv.loadURL(t.url);
    save();
  });
  address.addEventListener('focus', () => address.select());

  // A local server that is not up yet (it is starting in another tab) is retried every 2 s.
  let failed = false;
  let retry = null;
  wv.addEventListener('did-start-loading', () => { failed = false; });
  wv.addEventListener('did-fail-load', (e) => {
    if (!e.isMainFrame || e.errorCode === -3) return; // -3: aborted by a newer navigation
    failed = true;
    waiting.lastChild.textContent = `Waiting for ${t.url} …`;
    waiting.hidden = false;
    clearTimeout(retry);
    retry = setTimeout(() => wv.loadURL(t.url), 2000);
  });
  wv.addEventListener('did-stop-loading', () => { if (!failed) waiting.hidden = true; });
  wv.addEventListener('did-navigate', (e) => {
    if (failed || !/^https?:|^about:/.test(e.url)) return;
    if (logging.enabled) W.log.lines([{ source: t.title, lines: [`went to ${e.url}`] }]);
    t.url = e.url;
    if (document.activeElement !== address) address.value = e.url;
    save();
  });
  wv.addEventListener('did-navigate-in-page', (e) => {
    if (!e.isMainFrame) return;
    t.url = e.url;
    if (document.activeElement !== address) address.value = e.url;
    save();
  });
  wv.src = t.url;
}

// ---------- start ----------

async function resetLayout() {
  if (!confirm('Put the default layout back? Every terminal restarts.')) return;
  flushLog();
  logEvent('Layout reset to the default; every terminal restarts.');
  await W.reset();
  W.reload();
}

// ---------- projects: the bird's File menu ----------

function folderName(p) {
  return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
}

// Re-opens the workspace in one folder: same layout, every terminal restarts there.
async function switchProject(folder) {
  const unsaved = [...tabs.values()].some((r) => r.editor && r.editor.hasUnsaved());
  const name = folder === ALL_PROJECTS ? 'all projects (~/Projects)' : folderName(folder);
  if (!confirm(`Re-open the workspace in ${name}? Every terminal restarts there` +
      (unsaved ? ', and unsaved editor changes are lost.' : '.'))) return;
  flushLog();
  logEvent(`Re-opening the workspace in ${folder}; every terminal restarts.`);
  openProject(workspace, folder);
  clearTimeout(saveTimer);
  await W.saveNow(workspace);
  W.reload();
}

// Opens a project in a new REKIH window and leaves this one as it is. The new window starts from
// this window's layout (fresh tab ids, so no terminal is shared), or from the layout that project
// had last time. A window that already shows the project comes forward instead.
async function openProjectWindow(folder) {
  const ws = JSON.parse(JSON.stringify(workspace));
  eachPaneNode(ws.root, (p) => { for (const t of p.tabs) t.id = newId(); });
  delete ws.pip;
  openProject(ws, folder);
  const how = await W.openWindow(folder === ALL_PROJECTS ? null : folder, ws);
  logEvent(how === 'focused' ? `${folder} is already open in another window; brought it forward.` : `Opened ${folder} in a new window.`);
  if (folder !== ALL_PROJECTS) {
    workspace.recentProjects = [folder].concat((workspace.recentProjects || []).filter((p) => p !== folder)).slice(0, 8);
    save();
  }
}

function eachPaneNode(node, fn) {
  if (node.type === 'pane') fn(node);
  else node.children.forEach((c) => eachPaneNode(c, fn));
}

async function pickProject() {
  const folder = await W.files.pickFolder(workspace.project || ALL_PROJECTS);
  if (folder) openProjectWindow(folder);
}

async function pickProjectHere() {
  const folder = await W.files.pickFolder(workspace.project || ALL_PROJECTS);
  if (folder) switchProject(folder);
}

function showBirdMenu() {
  const bird = document.getElementById('birdmenu');
  const box = bird.getBoundingClientRect();
  const recent = (workspace.recentProjects || []).map((p) =>
    [folderName(p), () => (p === workspace.project ? null : openProjectWindow(p)), { title: p + (p === workspace.project ? '\n(this window)' : '\nOpens in a new window'), current: p === workspace.project }]);
  bird.classList.add('open');
  showMenu([
    ['Open project folder…', pickProject, { title: 'Pick a folder; it opens in a new window and this one stays as it is' }],
    ['Open folder in this window…', pickProjectHere, { title: 'Pick a folder; this window re-opens in it (its terminals restart)' }],
    ['All projects (~/Projects)', () => (workspace.project ? openProjectWindow(ALL_PROJECTS) : null), { current: !workspace.project, title: 'Opens in a new window' }],
    ...(recent.length ? ['-', ['Recent projects'], ...recent] : []),
    '-',
    ['Go to file…', () => Palette.open(), { key: 'Ctrl+P' }],
    ['Command palette…', () => Palette.open('>'), { key: 'F1' }],
    ['New terminal', () => newTerminal(), { key: 'Ctrl+Shift+T' }],
    ['Files', () => explorer.toggle(), { key: 'Ctrl+Shift+E' }],
    ['Find in files…', () => findInFiles(), { key: 'Ctrl+Shift+F' }],
    ['Replace in files…', () => findInFiles(true), { key: 'Ctrl+Shift+H' }],
    ['Git changes', () => changes.toggle(), { key: 'Ctrl+Shift+G' }],
    ['Picture-in-picture…', () => Pip.open(), { key: 'Ctrl+Shift+P' }],
    ['Settings…', () => Settings.open(), { key: 'Ctrl+,' }],
    ['Shortcuts…', () => Shortcuts.open(), { key: 'Shift+F1' }],
    ['Local AI model…', showModelDialog, { title: `Which Ollama model the Qwen tabs use (now: ${safeModel(workspace.localModel)})` }],
    ['Reset layout…', resetLayout],
    '-',
    ['Logging'],
    [logging.enabled ? '✓ Log everything to a file' : 'Log everything to a file', toggleLogging, {
      current: logging.enabled,
      title: logging.enabled ? `On: writing to ${logging.file}\nClick to stop logging.`
        : 'Each time REKIH starts, a new text file records every tab: terminal text, programs started and stopped, pages, saved files.',
    }],
    ['Log folder…', pickLogFolder, { title: `Now: ${logging.dir}\nClick to choose another folder.` }],
    ['Open log folder', openLogFolder, { title: logging.dir }],
    '-',
    ['Quit', () => W.quit()],
  ], box.left, box.bottom + 4, () => bird.classList.remove('open'));
}

// ---------- the local model (Qwen tabs) ----------
// Any Ollama model: pick one the server has, or type a name. Optionally another Ollama server.

async function showModelDialog() {
  const sheet = el('div', 'pip-picker');
  const panel = el('div', 'pip-panel model-panel');
  const head = el('div', 'pip-panel-head', 'Local AI model');
  head.appendChild(iconButton('×', 'Cancel', () => sheet.remove()));
  const body = el('div', 'pip-panel-body model-body');
  const intro = el('p', '', 'The Qwen tabs can run any model from Ollama. Pick one you have, or type the name of another ' +
    '(for example llama3.2 or qwen3:8b; get new ones with "ollama pull <name>").');
  const list = el('div', 'model-list', 'Asking Ollama which models it has…');
  const name = el('input');
  name.placeholder = 'Model name';
  name.value = safeModel(workspace.localModel);
  const host = el('input');
  host.placeholder = DEFAULT_OLLAMA_HOST;
  host.value = workspace.ollamaHost || '';
  const err = el('div', 'model-error');
  const useBtn = el('button', 'ghost', 'Use this model');
  const row = (label, input) => { const d = el('label', 'model-row'); d.append(el('span', '', label), input); return d; };
  body.append(intro, list, row('Model', name), row('Ollama server (leave empty for this PC)', host), err, useBtn);
  panel.append(head, body);
  sheet.appendChild(panel);
  sheet.addEventListener('pointerdown', (e) => { if (e.target === sheet) sheet.remove(); });
  sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') sheet.remove(); });
  document.body.appendChild(sheet);
  name.focus();
  name.select();

  const load = async () => {
    const r = await W.ollamaModels(host.value);
    list.replaceChildren();
    if (r.error) { list.textContent = `Could not list models: ${r.error}. You can still type a name.`; return; }
    if (!r.models.length) { list.textContent = 'Ollama has no models yet. Download one with "ollama pull <name>".'; return; }
    for (const m of r.models) {
      // "name" and "name:latest" are the same model to Ollama.
      const same = (a, b) => a.replace(/:latest$/, '') === b.replace(/:latest$/, '');
      const b = el('button', 'model-chip' + (same(m, name.value) ? ' current' : ''), m);
      b.addEventListener('click', () => {
        name.value = m;
        list.querySelectorAll('.model-chip').forEach((x) => x.classList.toggle('current', x === b));
      });
      list.appendChild(b);
    }
  };
  host.addEventListener('change', load);
  load();

  const apply = () => {
    const m = name.value.trim();
    if (safeModel(m) !== m) { err.textContent = 'That is not a model name Ollama would use (letters, numbers, . - : / only).'; return; }
    const h = host.value.trim();
    if (h && safeHost(h) !== h.replace(/\/+$/, '')) { err.textContent = 'The server should look like http://192.168.1.20:11434'; return; }
    workspace.localModel = m;
    workspace.ollamaHost = h ? safeHost(h) : '';
    logEvent(`Local AI model set to ${m}${h ? ` on ${workspace.ollamaHost}` : ''}.`);
    save();
    sheet.remove();
    const running = [...tabs.values()].filter((r) => r.term && !r.exited && (r.tab.command === QWEN_COMMAND || r.tab.command === QWEN_CHAT_COMMAND));
    if (running.length && confirm(`Restart the open Qwen tab${running.length > 1 ? 's' : ''} with ${m} now?`)) running.forEach(spawn);
  };
  useBtn.addEventListener('click', apply);
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') apply(); });
}

function renderProject() {
  const pill = document.getElementById('project');
  const p = workspace.project;
  pill.hidden = !p;
  pill.textContent = p ? folderName(p) : '';
  pill.title = p || '';
  document.title = p ? `${folderName(p)} - REKIH` : 'REKIH';
}

// Ctrl+Shift+F: starts from the variable selected in VSMicro, or the word at the editor's cursor or
// selected in a terminal, in whichever tab was used last.
function findInFiles(replace = false) {
  const r = lastPane && activeRun(lastPane);
  let seed = {};
  if (r && r.vsmicro) seed = r.vsmicro.searchSeed();
  else if (r && r.editor) seed = r.editor.searchSeed();
  else if (r && r.term) { const s = r.term.getSelection().trim(); if (s && !s.includes('\n')) seed = { text: s }; }
  search.open(seed, replace);
}

// The editor tab in use: the one typed in last if it is on screen, else any on screen.
function currentEditor() {
  const shown = [...tabs.values()].filter((r) => r.editor && r.el.classList.contains('shown'));
  const r = shown.find((x) => x.editor === EditorTab.last) || shown.find((x) => x.pane === lastPane) || shown[0];
  return r ? r.editor : null;
}

// ---------- commands ----------
// One table for the keyboard, the command palette and the shortcuts list (commands.js). 'always' keys
// work even while a terminal has the keyboard; the rest leave a terminal its own keys.

const inEditor = { when: () => !!currentEditor() };
const withFile = { when: () => { const t = currentEditor(); return !!(t && t.editor && t.tab.file); } };
const withCs = { when: () => { const t = currentEditor(); return !!(t && t.editor && CSharp.isCs(t.tab.file)); } };
// An editor tab to show something in: the one in use, else one brought forward, else a new one.
async function anyEditor() {
  if (currentEditor()) return currentEditor();
  const r = [...tabs.values()].find((x) => x.editor);
  if (r) activate(r.pane, r.pane.node.tabs.indexOf(r.tab));
  else addTab(targetPane(), { title: 'Editor', kind: 'editor', root: explorer.tree.root, files: [] });
  const tab = (r || [...tabs.values()].find((x) => x.editor)).editor;
  await tab.ready;
  return tab;
}
// Runs one of Monaco's own actions in the editor in use.
const act = (id) => () => { const t = currentEditor(); if (t && t.editor) { t.editor.focus(); t.editor.trigger('rekih', id); } };

Commands.add('Go', [
  ['go.file', 'Go to file…', 'Ctrl+P', () => Palette.open()],
  ['go.command', 'Command palette…', 'F1', () => Palette.open('>'), 'app', { hidden: true }],
  ['go.line', 'Go to line…', 'Ctrl+G', () => Palette.open(':'), 'app', withFile],
  ['go.symbol', 'Go to symbol in file…', 'Ctrl+Shift+O', act('editor.action.quickOutline'), 'shown', withFile],
  ['go.symbols', 'Go to C# symbol in project…', 'Ctrl+T', () => Palette.open('#')],
  ['go.definition', 'Go to definition', 'F12', act('editor.action.revealDefinition'), 'shown', withFile],
  ['go.back', 'Go back', 'Alt+ArrowLeft', () => goPlace(places.back())],
  ['go.forward', 'Go forward', 'Alt+ArrowRight', () => goPlace(places.forward())],
  ['go.problem', 'Go to next problem in project', '', () => Problems.next(currentEditor()), 'app', inEditor],
]);

// Ctrl+F5: saves, builds, and runs the project in a terminal tab of its own, which the next run uses again.
let running = false;
async function runProject(tab) {
  if (running) return;
  running = true;
  try {
    const found = await W.runProjects(tab.tab.file);
    if (found.error) { tab.flash(`Not run: ${found.error}`, null, 8000); return; }
    if (found.projects.length === 1) { await runIn(tab, found.projects[0]); return; }
    const at = tab.status.getBoundingClientRect();
    showMenu([['Run which project?'], ...found.projects.map((p) => [folderName(p).replace(/\.csproj$/i, ''), () => runIn(tab, p), { title: p }])], at.left + 20, at.top - 30 * found.projects.length - 60);
  } finally { running = false; }
}
async function runIn(tab, project) {
  const cut = Math.max(project.lastIndexOf('/'), project.lastIndexOf('\\'));
  const file = project.slice(cut + 1), title = `Run ${file.replace(/\.csproj$/i, '')}`;
  let r = [...tabs.values()].find((x) => x.term && x.tab.run === project);
  // The program of the last run holds on to the files the build has to write.
  if (r) { W.kill(r.tab.id); await new Promise((done) => setTimeout(done, 500)); r.term.reset(); }
  const built = await tab.buildCs(project);
  if (r) await spawn(r);
  if (!built) return;
  if (r) activate(r.pane, r.pane.node.tabs.indexOf(r.tab));
  else {
    // Beside the editor when there is room there, a pane with terminals first.
    const editors = [...tabs.values()].filter((x) => x.editor === tab).map((x) => x.pane);
    const others = [...new Set([...tabs.values()].sort((a, b) => !!b.term - !!a.term).map((x) => x.pane))].filter((p) => !editors.includes(p));
    // The tab is a plain shell that gets the command typed into it: one that ran again by itself
    // whenever REKIH starts would be a surprise.
    const t = addTab(others[0] || targetPane(), { title, kind: 'terminal', command: '', cwd: project.slice(0, cut), run: project });
    r = tabs.get(t.id);
  }
  const quoted = `'${project.replace(/'/g, W.platform === 'win32' ? "''" : "'\\''")}'`;
  W.write(r.tab.id, `dotnet run --no-build --project ${quoted}\r`);
}

Commands.add('C#', [
  ['cs.rename', 'Rename symbol', 'F2', act('editor.action.rename'), 'shown', withFile],
  ['cs.references', 'Find all references', 'Shift+F12', () => CSharp.references(currentEditor()), 'shown', withCs],
  ['cs.implementations', 'Go to implementations and overrides', 'Ctrl+F12', () => CSharp.definition(currentEditor(), 'implementations'), 'shown', withCs],
  ['cs.fix', 'Quick fixes and refactorings', 'Ctrl+.', act('editor.action.quickFix'), 'shown', withFile],
  ['cs.format', 'Format file', 'Shift+Alt+F', act('editor.action.formatDocument'), 'shown', withFile],
  ['cs.usings', 'Remove unused usings and sort', 'Shift+Alt+O', () => CSharp.usings(currentEditor()), 'shown', { when: () => withCs.when() && /\.cs$/i.test(currentEditor().tab.file) }],
  ['cs.build', 'Build project', 'Ctrl+Shift+B', () => currentEditor().buildCs(), 'shown', withCs],
  ['cs.run', 'Run project', 'Ctrl+F5', () => runProject(currentEditor()), 'shown', withCs],
  ['cs.test', 'Run test at cursor', 'Alt+T', () => CsTests.run(currentEditor(), true), 'shown', withCs],
  ['cs.tests', 'Run tests in file', 'Shift+Alt+T', () => CsTests.run(currentEditor(), false), 'shown', withCs],
  ['cs.design', 'Show in VSMicro', 'F7', () => currentEditor().design(), 'shown', withCs],
]);
Commands.add('New', FileOps.kinds.map(([kind, text]) => [`new.${kind}`, `New ${text === 'xUnit test class' ? text : text.toLowerCase()}…`, '', async () => {
  const t = await anyEditor();
  if (!t.tab.sidebar) { t.toggleSidebar(); t.render(); }
  if (t.tab.file) await t.tree.reveal(t.tab.file); // next to the file you are in
  const row = t.tree.selected && t.tree.rowOf(t.tree.selected);
  FileOps.createKind(t.tree, row ? row.entry : null, kind);
}]));
Commands.add('Git', [
  ['git.changes', 'Git changes', 'Ctrl+Shift+G', () => changes.toggle(), 'always'],
  ['git.diff', 'Compare file with last commit', '', () => { const t = currentEditor(); DiffView.show(t, { file: t.tab.file }); }, 'app', withFile],
  ['git.next', 'Go to next change', 'Alt+F3', () => GitMarks.step(currentEditor(), 1), 'editor', withFile],
  ['git.prev', 'Go to previous change', 'Shift+Alt+F3', () => GitMarks.step(currentEditor(), -1), 'editor', withFile],
]);
Commands.add('File', [
  ['file.new', 'New file…', 'Ctrl+N', async () => {
    const t = await anyEditor();
    if (!t.tab.sidebar) { t.toggleSidebar(); t.render(); }
    const row = t.tree.selected && t.tree.rowOf(t.tree.selected);
    FileOps.create(t.tree, row ? row.entry : null, false);
  }],
  ['file.save', 'Save', 'Ctrl+S', () => currentEditor().save(), 'shown', withFile],
  ['file.saveAll', 'Save all', '', saveAll, 'app', inEditor],
  ['file.close', 'Close file', 'Ctrl+W', () => { const t = currentEditor(); if (t && t.tab.file) t.close(t.tab.file); }, 'editor'],
  ['file.next', 'Next open file', 'Ctrl+Tab', () => currentEditor().cycle(1), 'editor', withFile],
  ['file.prev', 'Previous open file', 'Ctrl+Shift+Tab', () => currentEditor().cycle(-1), 'editor', withFile],
]);
Commands.add('View', [
  ['view.terminal', 'New terminal', 'Ctrl+Shift+T', () => newTerminal(), 'always'],
  ['view.files', 'Files', 'Ctrl+Shift+E', () => explorer.toggle(), 'always'],
  ['view.find', 'Find in files…', 'Ctrl+Shift+F', () => findInFiles(), 'always'],
  ['view.replace', 'Replace in files…', 'Ctrl+Shift+H', () => findInFiles(true), 'always'],
  ['view.pip', 'Picture-in-picture…', 'Ctrl+Shift+P', () => Pip.toggle(), 'always'],
  ['view.wrap', 'Wrap long lines', 'Alt+Z', () => Settings.set({ wordWrap: !Settings.now.wordWrap }), 'editor'],
  ['view.settings', 'Settings…', 'Ctrl+,', () => Settings.open()],
  ['view.shortcuts', 'Shortcuts…', 'Shift+F1', () => Shortcuts.open()],
  ['view.problems', 'Problems', 'Ctrl+Shift+M', () => Problems.toggle(currentEditor()), 'always', inEditor],
]);

EditorTab.onSaveAll = () => saveAll();
async function saveAll() {
  const { docs, isDirty, saveDoc } = window.EditorDocs;
  let n = 0;
  for (const [file, doc] of docs) if (isDirty(doc) && (await saveDoc(file)).ok) n++;
  const left = [...docs.values()].filter(isDirty).length;
  const t = currentEditor();
  if (t) t.flash(left ? `${left} file${left === 1 ? '' : 's'} could not be saved.` : n ? `Saved ${n} file${n === 1 ? '' : 's'}.` : 'Everything is saved already.');
}

FileOps.openFile = (file, at) => openInEditor(file, null, at);
FileOps.say = (text) => { const t = currentEditor(); if (t) t.flash(text, null, 8000); else alert(text); };
FileOps.onMoved = (from, to) => {
  places.moved(from, to);
  workspace.recentFiles = (workspace.recentFiles || []).map((f) => (f === from ? to : f)).filter(Boolean);
  for (const r of tabs.values()) if (r.vsmicro && r.tab.file === from && to) r.vsmicro.load(to);
};

// Back and forward: one history for all editor tabs of the window.
const places = new NavHistory();
let travelling = false;
EditorTab.onPlace = (_tab, place) => {
  if (!travelling) places.visit(place);
  workspace.recentFiles = [place.file].concat((workspace.recentFiles || []).filter((f) => f !== place.file)).slice(0, 30);
};
async function goPlace(p) {
  if (!p) return;
  travelling = true;
  try { await openInEditor(p.file, null, { line: p.line, col: p.col, len: 0 }); } finally { travelling = false; }
}

async function start() {
  await W.resetTerminals();
  workspace = await W.load();
  ensureIds(workspace.root);
  // Before the tabs exist, so a run that starts with logging on logs every terminal from its first line.
  applyLogState(await W.log.state(), false);
  document.getElementById('logpill').addEventListener('click', openLogFolder);
  logEvent(`Workspace opened in ${workspace.project || 'all projects (~/Projects)'}.`);
  renderLayout();
  explorer = new Explorer({
    state: workspace.explorer,
    save,
    openInEditor,
    openInVsMicro,
    openTerminal: (folder) => newTerminal(folder),
    find: () => findInFiles(),
    changes: () => changes.toggle(),
  });
  search = new SearchPanel(explorer, { openAt: (file, hit) => openInEditor(file, null, hit), fallbackRoot: () => workspace.project || explorer.tree.root, editor: anyEditor });
  changes = new ChangesPanel(explorer, {
    root: () => W.search.rootFor((currentEditor() || { tab: {} }).tab.file || null, workspace.project || explorer.tree.root),
    diff: async (c) => DiffView.show(await anyEditor(), c),
  });
  renderProject();
  document.getElementById('reset').addEventListener('click', resetLayout);
  document.getElementById('birdmenu').addEventListener('click', showBirdMenu);
  document.getElementById('files').addEventListener('click', () => explorer.toggle());
  document.getElementById('newterm').addEventListener('click', () => newTerminal());
  document.getElementById('pipbtn').addEventListener('click', () => Pip.toggle());
  Pip.init();
  Palette.init({
    root: () => W.search.rootFor((currentEditor() || { tab: {} }).tab.file || null, workspace.project || explorer.tree.root),
    open: (file, at) => openInEditor(file, null, at),
    recent: () => workspace.recentFiles || [],
    editor: currentEditor,
    csFile: () => { const t = currentEditor(); return (t && [t.tab.file, ...t.tab.files].find(CSharp.isCs)) || [...window.EditorDocs.docs.keys()].find(CSharp.isCs); },
  });
  window.addEventListener('keydown', Commands.onKey, true);
  // The drawer pushes the panes over when pinned; terminals refit to the new width.
  new ResizeObserver(() => { for (const r of tabs.values()) fitTerm(r); }).observe(document.getElementById('workspace'));
  W.onReset(resetLayout);
  save();
  // Focus the first visible terminal so you can type straight away.
  const first = [...tabs.values()].find((r) => r.term && r.el.classList.contains('shown'));
  if (first) first.term.focus();
}

start();
