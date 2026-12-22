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

  // opts: { onSelect(entry), onOpen(entry), onContext(entry, event) }
  constructor(container, root, opts = {}) {
    this.container = container;
    this.opts = opts;
    this.selected = null;
    this.expanded = new Set();
    this.el = document.createElement('div');
    this.el.className = 'filetree';
    this.el.tabIndex = 0;
    container.appendChild(this.el);
    this.setRoot(root);
  }

  async setRoot(root) {
    this.root = await window.ws.files.expand(root);
    this.expanded = new Set();
    this.el.replaceChildren();
    await this.fill(this.el, this.root, 0);
  }

  // Reloads every open folder, keeping what was open and selected.
  async refresh() {
    const open = new Set(this.expanded);
    const selected = this.selected;
    this.el.replaceChildren();
    this.expanded = open;
    await this.fill(this.el, this.root, 0);
    if (selected) this.markSelected(selected);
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
