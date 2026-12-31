// The box at the top: go to a file (Ctrl+P), run a command (F1, or type >), go to a line (:) or find a
// C# name in the project (Ctrl+T, or type #).
'use strict';

const Palette = {
  // hooks: { root() -> folder, open(file, at), recent() -> [files], editor() -> EditorTab or null }
  init(hooks) { this.hooks = hooks; },

  open(prefix = '') {
    if (this.el) this.close();
    const make = (cls, tag = 'div') => { const e = document.createElement(tag); e.className = cls; return e; };
    this.back = document.activeElement;
    this.el = make('palette');
    this.input = make('palette-input', 'input');
    this.input.spellcheck = false;
    this.input.value = prefix;
    this.list = make('palette-list');
    this.el.append(this.input, this.list);
    document.body.append(this.el);
    this.outside = (e) => { if (!this.el.contains(e.target)) this.close(); };
    document.addEventListener('pointerdown', this.outside, true);
    this.input.addEventListener('blur', () => setTimeout(() => { if (this.el && !this.el.contains(document.activeElement)) this.close(true); }));
    this.input.addEventListener('input', () => this.update());
    this.input.addEventListener('keydown', (e) => {
      const n = this.rows.length;
      if (e.key === 'Escape') this.close();
      else if (e.key === 'ArrowDown') this.pick(n ? (this.at + 1) % n : 0);
      else if (e.key === 'ArrowUp') this.pick(n ? (this.at + n - 1) % n : 0);
      else if (e.key === 'PageDown') this.pick(Math.min(n - 1, this.at + 12));
      else if (e.key === 'PageUp') this.pick(Math.max(0, this.at - 12));
      else if (e.key === 'Enter') this.run(this.at);
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    this.files = null;
    this.rows = [];
    this.at = 0;
    this.input.focus();
    this.update();
  },

  close(keepFocus) {
    if (!this.el) return;
    document.removeEventListener('pointerdown', this.outside, true);
    this.el.remove();
    this.el = null;
    if (!keepFocus && this.back && this.back.isConnected) this.back.focus();
  },

  async update() {
    const text = this.input.value, el = this.el;
    const show = (rows, empty) => { if (this.el === el && this.input.value === text) this.render(rows, empty); };
    if (text.startsWith('>')) return show(this.commands(text.slice(1)), 'No command by that name.');
    if (text.startsWith(':')) return show(this.lines(text.slice(1)), 'Type a line number.');
    if (text.startsWith('#')) return this.symbols(text.slice(1), show);
    if (!this.files) {
      this.render([], 'Reading the file list…');
      this.root = await this.hooks.root();
      const r = await window.ws.search.list(this.root);
      if (this.el !== el) return null;
      this.files = r.files;
    }
    if (this.el !== el || this.input.value !== text) return null;
    return show(this.fileRows(text), this.files.length ? 'No file by that name. Type > for commands, # for C# names, : for a line.' : `No files in ${this.root}.`);
  },

  fileRows(text) {
    const { query, line, col } = Fuzzy.place(text);
    const recent = this.hooks.recent();
    const sep = window.ws.platform === 'win32' ? '\\' : '/';
    const base = this.root.replace(/[\\/]$/, '') + sep;
    const go = (rel, abs) => () => this.hooks.open(abs || base + rel, line ? { line, col, len: 0 } : null);
    const row = (rel, hits, abs) => {
      const cut = Math.max(rel.lastIndexOf('/'), rel.lastIndexOf('\\')) + 1;
      return { text: rel.slice(cut), hits: hits.filter((h) => h >= cut).map((h) => h - cut), dim: rel.slice(0, cut).replace(/[\\/]$/, ''), dimHits: hits.filter((h) => h < cut), run: go(rel, abs) };
    };
    if (!query) return recent.slice(0, 20).map((f) => (f.toLowerCase().startsWith(base.toLowerCase()) ? row(f.slice(base.length), []) : row(f, [], f)));
    const rank = new Map(recent.map((f, i) => [f.toLowerCase(), Math.max(1, 15 - i)]));
    return Fuzzy.filter(query, this.files, (f) => f, { path: true, max: 60, bonus: (f) => rank.get((base + f).toLowerCase()) || 0 }).map((m) => row(m.item, m.hits));
  },

  commands(text) {
    const tab = this.hooks.editor();
    const all = Commands.list.filter((c) => c.run && !c.hidden && (!c.when || c.when())).map((c) => ({ title: c.title, group: c.group, key: c.keys[0], run: c.run }));
    if (tab && tab.editor && tab.editor.getModel()) {
      const have = new Set(all.map((c) => c.title.toLowerCase()));
      for (const a of tab.editor.getSupportedActions()) {
        if (a.label && !have.has(a.label.toLowerCase()) && !/quickCommand/.test(a.id)) all.push({ title: a.label, group: 'Editor', run: () => { tab.editor.focus(); a.run(); } });
      }
    }
    const row = (c, hits) => ({ text: c.title, hits, dim: c.group, key: c.key, run: c.run });
    if (!text.trim()) return all.map((c) => row(c, []));
    return Fuzzy.filter(text, all, (c) => c.title, { max: 80, bonus: (c) => (c.group === 'Editor' ? 0 : 5) }).map((m) => row(m.item, m.hits));
  },

  lines(text) {
    const tab = this.hooks.editor();
    const model = tab && tab.editor && tab.editor.getModel();
    const { line, col } = Fuzzy.place(':' + text);
    if (!model || !line) return [];
    const n = Math.min(line, model.getLineCount());
    return [{ text: `Go to line ${n}`, hits: [], dim: `of ${model.getLineCount()}`, run: () => tab.openAt(tab.tab.file, { line: n, col, len: 0 }) }];
  },

  async symbols(text, show) {
    const file = this.hooks.csFile();
    if (!file) return show([], 'Open a C# file first: its project is the one searched.');
    if (!text.trim()) return show([], 'Type part of a class, method or property name.');
    clearTimeout(this.symbolTimer);
    await new Promise((r) => { this.symbolTimer = setTimeout(r, 120); });
    const r = await CSharp.ask('find', file, { query: text.trim() }, 'find');
    if (r.cancelled) return null;
    if (r.error) return show([], r.error);
    return show(r.result.map((s) => ({ text: s.name, hits: (Fuzzy.match(text, s.name) || { hits: [] }).hits, dim: `${s.kind}${s.inside ? ` in ${s.inside}` : ''}, ${s.place.file.split(/[\\/]/).pop()}:${s.place.line}`, run: () => this.hooks.open(s.place.file, s.place) })), 'Nothing in the project has that name.');
  },

  render(rows, empty) {
    this.rows = rows;
    const mark = (cls, text, hits) => {
      const s = document.createElement('span');
      s.className = cls;
      const on = new Set(hits);
      for (let i = 0; i < text.length;) {
        const hit = on.has(i);
        let j = i;
        while (j < text.length && on.has(j) === hit) j++;
        if (hit) { const b = document.createElement('b'); b.textContent = text.slice(i, j); s.append(b); } else s.append(text.slice(i, j));
        i = j;
      }
      return s;
    };
    this.list.replaceChildren(...rows.map((r, i) => {
      const e = document.createElement('div');
      e.className = 'palette-row';
      e.append(mark('palette-name', r.text, r.hits), mark('palette-dim', r.dim || '', r.dimHits || []));
      if (r.key) e.append(mark('palette-key', Shortcuts.label(r.key, window.ws.platform === 'darwin'), []));
      e.addEventListener('pointerdown', (ev) => ev.preventDefault()); // keeps the keyboard in the box
      e.addEventListener('click', () => this.run(i));
      return e;
    }));
    if (!rows.length) { const e = document.createElement('div'); e.className = 'palette-empty'; e.textContent = empty; this.list.append(e); }
    this.pick(0);
  },

  pick(i) {
    this.at = i;
    [...this.list.children].forEach((e, n) => e.classList.toggle('sel', n === i && !!this.rows.length));
    const e = this.list.children[i];
    if (e) e.scrollIntoView({ block: 'nearest' });
  },

  run(i) {
    const r = this.rows[i];
    if (!r) return;
    this.close();
    r.run();
  },
};

window.Palette = Palette;
