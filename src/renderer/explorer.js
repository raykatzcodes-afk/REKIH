// The Files drawer on the left. Hidden until the folder icon in the top bar is clicked (or
// Ctrl+Shift+E); hovering never opens it. It closes on the icon again, a click outside it, or Esc.
// The pin keeps it open beside the panes. Top half: folder tree. Bottom half: preview of the
// selected file. Double-click a file (or Edit) to open it in an editor tab.
'use strict';

class Explorer {
  // hooks: { state (saved object), save(), openInEditor(path), openTerminal(folder) }
  constructor(hooks) {
    this.hooks = hooks;
    this.state = hooks.state;
    this.el = document.getElementById('explorer');
    this.button = document.getElementById('files');
    this.previewPath = null;

    const head = div('ex-head');
    this.rootLabel = div('root-label');
    this.rootLabel.title = 'Click to choose another folder';
    this.rootLabel.addEventListener('click', () => this.pickRoot());
    this.pinBtn = button('📌', 'Keep the Files drawer open beside the panes', () => this.setPinned(!this.state.pinned));
    head.append(
      span('ex-title', 'Files'),
      ...(this.hooks.find ? [button('⌕', 'Find in files (Ctrl+Shift+F)', () => this.hooks.find())] : []),
      ...(this.hooks.changes ? [button('±', 'Git changes (Ctrl+Shift+G)', () => this.hooks.changes())] : []),
      button('↑', 'Up one folder', () => this.tree.goUp()),
      this.backBtn = button('←', '', () => this.tree.goBack()),
      button('⟳', 'Refresh', () => this.tree.refresh()),
      this.pinBtn,
    );
    const treeBox = div('ex-tree');
    this.split = div('ex-split');
    this.split.title = 'Drag to resize';
    this.preview = div('ex-preview');
    this.previewHead = div('pv-head');
    this.previewBody = document.createElement('pre');
    this.previewBody.className = 'pv-body';
    this.preview.append(this.previewHead, this.previewBody);
    this.resizer = div('ex-resizer');
    this.el.append(head, this.rootLabel, treeBox, this.split, this.preview, this.resizer);

    this.tree = new FileTree(treeBox, this.state.root, {
      onSelect: (e) => { if (!e.dir) this.showPreview(e.path); },
      onOpen: (e) => this.hooks.openInEditor(e.path),
      onContext: (e, ev) => this.contextMenu(e, ev),
      onRoot: (root) => { this.state.root = root; this.renderRoot(); this.hooks.save(); },
    });
    this.tree.setRoot(this.state.root).then(() => this.renderRoot());
    this.clearPreview();

    // Unpinned, a click anywhere else (not on the icon, not in a menu it opened) or Esc closes it.
    document.addEventListener('pointerdown', (e) => {
      if (!this.isOpen() || this.state.pinned || this.keepOpen) return;
      if (this.el.contains(e.target) || this.button.contains(e.target) || e.target.closest('.menu')) return;
      this.hide();
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen() && !this.state.pinned) this.hide();
    });

    this.dragHeight(treeBox);
    this.dragWidth();
    this.el.style.width = `${this.state.width || 320}px`;
    this.setPinned(!!this.state.pinned, true);
  }

  renderRoot() {
    this.rootLabel.textContent = this.tree.root;
    this.tree.syncBack(this.backBtn);
  }

  setRoot(p) {
    return this.tree.goTo(p);
  }

  async pickRoot() {
    this.keepOpen = true;
    const p = await window.ws.files.pickFolder(this.tree.root);
    this.keepOpen = false;
    if (p) this.setRoot(p);
  }

  isOpen() {
    return this.el.classList.contains('open');
  }

  show() {
    if (this.isOpen()) return;
    this.el.classList.add('open');
    this.button.classList.add('on');
    this.tree.refresh();
  }

  hide() {
    this.el.classList.remove('open');
    this.button.classList.remove('on');
  }

  // The folder icon: opens it, or closes it (unpinning first if it was pinned).
  toggle() {
    if (this.el.classList.contains('searching') || this.el.classList.contains('changes')) { this.el.classList.remove('searching', 'changes'); this.show(); return; }
    if (this.state.pinned) { this.setPinned(false); this.hide(); return; }
    if (this.isOpen()) this.hide();
    else this.show();
  }

  setPinned(on, initial) {
    this.state.pinned = on;
    document.body.classList.toggle('explorer-pinned', on);
    this.pinBtn.classList.toggle('on', on);
    this.pinBtn.title = on ? 'Unpin: the drawer closes again when you click elsewhere' : 'Keep the Files drawer open beside the panes';
    if (on) this.show();
    if (!initial) this.hooks.save();
  }

  clearPreview() {
    this.previewPath = null;
    this.previewHead.replaceChildren(span('pv-name dim', 'Preview'));
    this.previewBody.textContent = 'Click a file to preview it here. Double-click opens it in the editor.';
    this.previewBody.classList.add('dim');
  }

  async showPreview(file) {
    this.previewPath = file;
    const res = await window.ws.files.read(file);
    if (this.previewPath !== file) return; // a newer click won
    const name = file.split(/[\\/]/).pop();
    this.previewHead.replaceChildren(
      span('pv-name', name),
      span('pv-size dim', sizeText(res.size)),
      button('Edit', 'Open in an editor tab', () => this.hooks.openInEditor(file), 'ghost small'),
      button('↗', 'Show in the system file manager', () => window.ws.files.reveal(file)),
    );
    this.previewBody.classList.toggle('dim', res.text == null);
    if (res.error) this.previewBody.textContent = res.error;
    else if (res.binary) this.previewBody.textContent = 'Binary file: no text preview.';
    else if (res.tooBig) this.previewBody.textContent = 'Too big to preview (over 5 MB).';
    else {
      const lines = res.text.split('\n');
      const shown = lines.slice(0, 3000);
      const width = String(shown.length).length;
      this.previewBody.textContent = shown.map((l, i) => `${String(i + 1).padStart(width)}  ${l}`).join('\n') +
        (lines.length > shown.length ? `\n\n… ${lines.length - shown.length} more lines (open it to see all)` : '');
      this.previewBody.scrollTop = 0;
    }
  }

  contextMenu(entry, ev) {
    if (!entry) { showMenu(FileOps.items(this.tree, null, ev), ev.clientX, ev.clientY); return; }
    const items = entry.dir
      ? [
        ['Open a terminal here', () => this.hooks.openTerminal(entry.path)],
        ['Make this the top folder', () => this.setRoot(entry.path)],
        ['Show in file manager', () => window.ws.files.reveal(entry.path)],
        ['Copy path', () => navigator.clipboard.writeText(entry.path)],
      ]
      : [
        ['Open in editor', () => this.hooks.openInEditor(entry.path)],
        ...(/\.(cs|razor)$/i.test(entry.path) && this.hooks.openInVsMicro ? [['Open in VSMicro', () => this.hooks.openInVsMicro(entry.path)]] : []),
        ['Preview', () => this.showPreview(entry.path)],
        ['Show in file manager', () => window.ws.files.reveal(entry.path)],
        ['Copy path', () => navigator.clipboard.writeText(entry.path)],
      ];
    showMenu([...items, '-', ...FileOps.items(this.tree, entry, ev)], ev.clientX, ev.clientY);
  }

  // The line between tree and preview moves; the share is saved.
  dragHeight(treeBox) {
    const apply = () => {
      const share = this.state.treeShare || 55;
      treeBox.style.flex = `${share} 1 0`;
      this.preview.style.flex = `${100 - share} 1 0`;
    };
    apply();
    this.split.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.split.setPointerCapture(e.pointerId);
      const box = this.el.getBoundingClientRect();
      const top = treeBox.getBoundingClientRect().top;
      const avail = box.bottom - top;
      const move = (ev) => {
        this.state.treeShare = Math.max(15, Math.min(85, ((ev.clientY - top) / avail) * 100));
        apply();
      };
      const up = () => {
        this.split.removeEventListener('pointermove', move);
        this.split.removeEventListener('pointerup', up);
        this.hooks.save();
      };
      this.split.addEventListener('pointermove', move);
      this.split.addEventListener('pointerup', up);
    });
  }

  dragWidth() {
    this.resizer.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.resizer.setPointerCapture(e.pointerId);
      this.keepOpen = true;
      document.body.classList.add('dragging', 'drag-x');
      const left = this.el.getBoundingClientRect().left;
      const move = (ev) => {
        this.state.width = Math.max(200, Math.min(700, ev.clientX - left));
        this.el.style.width = `${this.state.width}px`;
      };
      const up = () => {
        this.resizer.removeEventListener('pointermove', move);
        this.resizer.removeEventListener('pointerup', up);
        document.body.classList.remove('dragging', 'drag-x');
        this.keepOpen = false;
        this.hooks.save();
      };
      this.resizer.addEventListener('pointermove', move);
      this.resizer.addEventListener('pointerup', up);
    });
  }
}

function sizeText(n) {
  if (n == null) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

function div(cls) {
  const d = document.createElement('div');
  d.className = cls;
  return d;
}

function span(cls, text) {
  const s = document.createElement('span');
  s.className = cls;
  s.textContent = text;
  return s;
}

function button(text, title, onClick, cls = 'iconbtn') {
  const b = document.createElement('button');
  b.className = cls;
  b.textContent = text;
  b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

// A small pop-up menu at x, y. Items: [label, action] or [label, action, { key, title, current }];
// '-' is a divider; ['Heading'] (no action) is a grey heading. onClose runs when it goes away.
function showMenu(items, x, y, onClose) {
  document.querySelectorAll('.menu').forEach((m) => m.remove());
  const menu = div('menu');
  const close = () => {
    if (!menu.isConnected) return;
    menu.remove();
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', esc, true);
    if (onClose) onClose();
  };
  const outside = (e) => { if (!menu.contains(e.target)) close(); };
  const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  for (const item of items) {
    if (item === '-') { menu.appendChild(div('sep')); continue; }
    const [label, action, opts = {}] = item;
    if (!action) { menu.appendChild(span('heading', label)); continue; }
    const b = document.createElement('button');
    b.textContent = label;
    if (opts.key) b.appendChild(span('key', opts.key));
    if (opts.title) b.title = opts.title;
    if (opts.current) b.classList.add('current');
    b.addEventListener('click', () => { close(); action(); });
    menu.appendChild(b);
  }
  document.body.appendChild(menu);
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - r.width - 8))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - r.height - 8))}px`;
  setTimeout(() => {
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', esc, true);
  });
  return menu;
}

window.Explorer = Explorer;
window.showMenu = showMenu;
