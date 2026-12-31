// A lazy folder tree: folders load their contents the first time they are opened.
// Used by the explorer drawer and by editor tabs.
'use strict';

const FILE_COLOURS = {
  js: '#e8d44d', mjs: '#e8d44d', cjs: '#e8d44d', jsx: '#61dafb', ts: '#4a9eff', tsx: '#61dafb',
  json: '#cbcb41', md: '#8ab4f8', css: '#c099ff', scss: '#ff79c6', html: '#ff8a65', java: '#f89820',
  kt: '#a97bff', py: '#5fa8d3', gradle: '#7cc47c', yml: '#f07178', yaml: '#f07178', sql: '#e0a96d',
  ps1: '#5f9ed3', sh: '#a6da95', txt: '#c8ccd4', png: '#a6da95', jpg: '#a6da95', svg: '#ffb86c',
};

function fileColour(name) {
  const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
  return FILE_COLOURS[ext] || '#8a909c';
}

class FileTree {
  static DRAG_TYPE = 'application/x-rekih-path';

  // opts: { onSelect(entry), onOpen(entry), onContext(entry, event), onRoot(root) }
  constructor(container, root, opts = {}) {
    this.container = container;
    this.opts = opts;
    this.selected = null;
    this.expanded = new Set();
    this.trail = []; // the top folders before this one, for goBack()
    this.turn = 0; // counts loads: only the newest one is shown
    this.el = document.createElement('div');
    this.el.className = 'filetree';
    this.el.tabIndex = 0;
    container.appendChild(this.el);
    FileTree.all.add(this);
    // The empty space below the files, and the keyboard: arrows, Enter, F2, Delete.
    this.el.addEventListener('contextmenu', (e) => { if (e.target === this.el && opts.onContext) { e.preventDefault(); opts.onContext(null, e); } });
    this.el.addEventListener('keydown', (e) => this.onKey(e));
    this.setRoot(root);
  }

  // Shows a box for a name in the tree: in place of an entry's name, or at the top of a folder.
  // -> the name, or null when cancelled (Esc, or a click elsewhere).
  async askName(dir, text, entry) {
    const input = document.createElement('input');
    input.className = 'tree-input';
    input.spellcheck = false;
    const holder = document.createElement('div');
    let undo;
    if (entry) {
      const row = this.rowOf(entry.path);
      if (!row) return null;
      const label = row.querySelector('.fname');
      input.value = text;
      label.replaceWith(input);
      undo = () => input.replaceWith(label);
    } else {
      input.placeholder = text;
      const row = dir === this.root ? null : this.rowOf(dir);
      if (row && row.entry.kidsEl.hidden) await this.open(row.entry);
      const box = row ? row.entry.kidsEl : this.el;
      holder.className = 'tree-row';
      holder.style.paddingLeft = `${22 + (row ? row.entry.depth + 1 : 0) * 14}px`;
      holder.append(input);
      box.prepend(holder);
      undo = () => holder.remove();
    }
    input.focus();
    const dot = entry && !entry.dir ? text.lastIndexOf('.') : -1;
    input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
    return new Promise((resolve) => {
      let over = false;
      const done = (v) => { if (over) return; over = true; undo(); resolve(v); if (v == null) this.el.focus(); };
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') done(input.value.trim() || null);
        if (e.key === 'Escape') done(null);
      });
      input.addEventListener('click', (e) => e.stopPropagation());
      input.addEventListener('blur', () => done(null));
    });
  }

  rowOf(p) { return [...this.el.querySelectorAll('.tree-row')].find((r) => r.dataset.path === p) || null; }

  onKey(e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const rows = [...this.el.querySelectorAll('.tree-row')].filter((r) => r.offsetParent);
    const row = this.selected && this.rowOf(this.selected);
    const entry = row && row.entry;
    const go = (r) => { if (r) { this.markSelected(r.dataset.path); r.scrollIntoView({ block: 'nearest' }); } };
    if (e.key === 'ArrowDown') go(rows[rows.indexOf(row) + 1]);
    else if (e.key === 'ArrowUp') go(rows[Math.max(0, rows.indexOf(row) - 1)]);
    else if (!entry) return;
    else if (e.key === 'ArrowRight' && entry.dir) { if (entry.kidsEl.hidden) this.open(entry); else go(rows[rows.indexOf(row) + 1]); }
    else if (e.key === 'ArrowLeft') { if (entry.dir && !entry.kidsEl.hidden) this.close(entry); else go(this.rowOf(entry.path.replace(/[\\/][^\\/]*$/, ''))); }
    else if (e.key === 'Enter') { if (entry.dir) this.toggle(entry); else if (this.opts.onOpen) this.opts.onOpen(entry); else if (this.opts.onSelect) this.opts.onSelect(entry); }
    else if (e.key === 'F2') FileOps.askRename(this, entry);
    else if (e.key === 'Delete') FileOps.remove(entry);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  dispose() { FileTree.all.delete(this); }

  async setRoot(root) {
    this.root = await window.ws.files.expand(root);
    this.expanded = new Set();
    await this.load([0, 0]);
  }

  // Reads the top folder and every open folder again, keeping what was open, selected and in view.
  async refresh() {
    await this.load();
  }

  // The new list is built out of sight and swapped in whole, so the old one stays up (and keeps its
  // scroll position) while the disk is read. scroll: where to scroll to; left out, it stays put.
  // Overtaken by a newer load, it is done when that one is.
  load(scroll) { return (this.loading = this.loadNow(scroll)); }

  async loadNow(scroll) {
    const turn = ++this.turn;
    const openNow = () => [...this.expanded].sort().join('\n');
    let box, open;
    do { // again if a folder was opened or closed meanwhile
      open = openNow();
      box = document.createElement('div');
      await this.fill(box, this.root, 0);
      if (turn !== this.turn) return this.loading;
    } while (open !== openNow());
    const [own, outer] = scroll || this.scrollPos();
    this.el.replaceChildren(...box.childNodes);
    if (this.selected) this.markSelected(this.selected);
    this.el.scrollTop = own;
    this.container.scrollTop = outer;
  }

  // In the editor the tree itself scrolls, in the Files drawer the box around it.
  scrollPos() { return [this.el.scrollTop, this.container.scrollTop]; }

  // Makes another folder the top one; goBack() returns to this one as it was.
  async goTo(folder) {
    const root = await window.ws.files.expand(folder);
    if (root === this.root) return;
    this.trail.push({ root: this.root, expanded: this.expanded, selected: this.selected, scroll: this.scrollPos() });
    await this.show({ root, expanded: new Set(), selected: null, scroll: [0, 0] });
  }

  // Up one folder, with the folder just left selected and in view.
  async goUp() {
    const from = this.root;
    await this.goTo(from + '/..');
    if (this.root === from) return;
    this.markSelected(from);
    const row = this.el.querySelector('.tree-row.selected');
    if (row) row.scrollIntoView({ block: 'nearest' });
  }

  canGoBack() { return this.trail.length > 0; }

  async goBack() {
    if (this.canGoBack()) await this.show(this.trail.pop());
  }

  async show({ root, expanded, selected, scroll }) {
    Object.assign(this, { root, expanded, selected });
    if (this.opts.onRoot) this.opts.onRoot(root);
    await this.load(scroll);
  }

  // A "back" button for the bar above the tree; it is grey when there is nowhere to go back to.
  syncBack(btn) {
    const last = this.trail[this.trail.length - 1];
    btn.disabled = !last;
    btn.title = last ? `Back to ${last.root}` : 'Back to the folder you were in';
  }

  async fill(box, dir, depth) {
    const res = await window.ws.files.list(dir);
    box.replaceChildren();
    if (res.error) {
      box.appendChild(this.note(res.error, depth));
      return;
    }
    if (!res.entries.length) box.appendChild(this.note('Empty folder', depth));
    for (const entry of res.entries) box.appendChild(this.row(entry, depth));
    for (const entry of res.entries) {
      if (entry.dir && this.expanded.has(entry.path)) await this.open(entry, true);
    }
  }

  note(text, depth) {
    const n = document.createElement('div');
    n.className = 'tree-note';
    n.style.paddingLeft = `${12 + depth * 14}px`;
    n.textContent = text;
    return n;
  }

  row(entry, depth) {
    const wrap = document.createElement('div');
    wrap.className = 'tree-item';
    const row = document.createElement('div');
    row.className = 'tree-row' + (entry.dir ? ' dir' : '');
    row.dataset.path = entry.path;
    row.style.paddingLeft = `${6 + depth * 14}px`;
    row.title = entry.path;
    const twisty = document.createElement('span');
    twisty.className = 'twisty';
    twisty.textContent = entry.dir ? '▸' : '';
    const icon = document.createElement('span');
    icon.className = 'ficon';
    if (entry.dir) icon.textContent = '▰';
    else { icon.textContent = '●'; icon.style.color = fileColour(entry.name); }
    const name = document.createElement('span');
    name.className = 'fname';
    name.textContent = entry.name;
    row.append(twisty, icon, name);
    if (entry.dir) {
      const top = document.createElement('button');
      top.className = 'iconbtn tree-top';
      top.textContent = '⇥';
      top.title = 'Make this the top folder';
      top.addEventListener('click', (e) => { e.stopPropagation(); this.el.focus(); this.goTo(entry.path); });
      row.append(top);
    }
    const kids = document.createElement('div');
    kids.className = 'tree-kids';
    kids.hidden = true;
    wrap.append(row, kids);
    entry.depth = depth;
    entry.rowEl = row;
    entry.kidsEl = kids;
    row.entry = entry;

    row.addEventListener('click', () => {
      this.markSelected(entry.path);
      if (entry.dir) this.toggle(entry);
      if (this.opts.onSelect) this.opts.onSelect(entry);
    });
    // Files can be dragged onto a pane: forms and Blazor components open in VSMicro, other files in the editor.
    if (!entry.dir) {
      row.draggable = true;
      row.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData(FileTree.DRAG_TYPE, entry.path);
        e.dataTransfer.effectAllowed = 'copy';
      });
    }
    row.addEventListener('dblclick', () => {
      if (!entry.dir && this.opts.onOpen) this.opts.onOpen(entry);
    });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.markSelected(entry.path);
      if (this.opts.onContext) this.opts.onContext(entry, e);
    });
    return wrap;
  }

  // Selects a file, opening the folders it is in.
  async reveal(p) {
    let at = this.root.replace(/[\\/]$/, '');
    if (!p.startsWith(at)) return;
    for (const part of p.slice(at.length + 1).split(/[\\/]/).slice(0, -1)) {
      at += p[at.length] + part;
      const row = this.rowOf(at);
      if (!row) return;
      if (row.entry.kidsEl.hidden) await this.open(row.entry);
    }
    this.markSelected(p);
    const row = this.rowOf(p);
    if (row) row.scrollIntoView({ block: 'nearest' });
  }

  // A file or folder has a new path: what was open and selected in it stays so.
  renamed(from, to) {
    const next = (p) => (p && (p === from || (p.startsWith(from) && /[\\/]/.test(p[from.length]))) ? to + p.slice(from.length) : p);
    for (const t of [this, ...this.trail]) {
      t.expanded = new Set([...t.expanded].map(next));
      t.selected = next(t.selected);
    }
    for (const t of this.trail) t.root = next(t.root);
  }

  markSelected(p) {
    this.selected = p;
    this.el.querySelectorAll('.tree-row.selected').forEach((r) => r.classList.remove('selected'));
    const row = [...this.el.querySelectorAll('.tree-row')].find((r) => r.dataset.path === p);
    if (row) row.classList.add('selected');
  }

  toggle(entry) {
    if (entry.kidsEl.hidden) this.open(entry);
    else this.close(entry);
  }

  async open(entry, quiet) {
    this.expanded.add(entry.path);
    entry.rowEl.querySelector('.twisty').textContent = '▾';
    entry.kidsEl.hidden = false;
    if (!quiet || !entry.kidsEl.childElementCount) await this.fill(entry.kidsEl, entry.path, entry.depth + 1);
  }

  close(entry) {
    this.expanded.delete(entry.path);
    entry.rowEl.querySelector('.twisty').textContent = '▸';
    entry.kidsEl.hidden = true;
  }
}

FileTree.all = new Set();
window.FileTree = FileTree;
