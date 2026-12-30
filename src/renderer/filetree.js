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
    this.setRoot(root);
  }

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
  async load(scroll) {
    const turn = ++this.turn;
    const openNow = () => [...this.expanded].sort().join('\n');
    let box, open;
    do { // again if a folder was opened or closed meanwhile
      open = openNow();
      box = document.createElement('div');
      await this.fill(box, this.root, 0);
      if (turn !== this.turn) return;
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
      top.addEventListener('click', (e) => { e.stopPropagation(); this.goTo(entry.path); });
      row.append(top);
    }
    const kids = document.createElement('div');
    kids.className = 'tree-kids';
    kids.hidden = true;
    wrap.append(row, kids);
    entry.depth = depth;
    entry.rowEl = row;
    entry.kidsEl = kids;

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

window.FileTree = FileTree;
