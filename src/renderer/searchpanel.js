// Find and replace in files, in the Files drawer (Ctrl+Shift+F, Ctrl+Shift+H). Starts from the variable or word you were on;
// a click on a result opens the file in an editor at that line.
'use strict';

class SearchPanel {
  // drawer: the Explorer; hooks: { openAt(file, hit), fallbackRoot(), editor() -> an EditorTab for the preview }
  constructor(drawer, hooks) {
    this.drawer = drawer;
    this.hooks = hooks;
    this.word = false;
    this.matchCase = false;
    this.regex = false;
    this.root = null;
    this.runs = 0;
    const make = (tag, cls, text) => { const e = document.createElement(tag); e.className = cls; if (text != null) e.textContent = text; return e; };
    this.make = make;
    const toggle = (text, title, key) => {
      const b = make('button', 'iconbtn', text);
      b.title = title;
      b.addEventListener('click', () => { this[key] = !this[key]; this.sync(); this.run(); });
      return b;
    };
    this.el = make('div', 'sr');
    const head = make('div', 'ex-head');
    const back = make('button', 'iconbtn', '←');
    back.title = 'Back to the files';
    back.addEventListener('click', () => this.close());
    head.append(back, make('span', 'ex-title', 'Find and replace in files'));
    const bar = make('div', 'sr-bar');
    this.input = make('input', 'sr-input');
    this.input.placeholder = 'Search the project’s files';
    this.input.spellcheck = false;
    this.wordBtn = toggle('ab|', 'Whole word', 'word');
    this.caseBtn = toggle('Aa', 'Match upper and lower case', 'matchCase');
    this.regexBtn = toggle('.*', 'Regular expression', 'regex');
    bar.append(this.input, this.wordBtn, this.caseBtn, this.regexBtn);
    const field = (hint, title) => { const i = make('input', 'sr-input'); i.placeholder = hint; i.title = title; i.spellcheck = false; return i; };
    const bar2 = make('div', 'sr-bar sr-more');
    this.replacement = field('Replace with', 'With a regular expression, $1 is its first group');
    this.replaceBtn = make('button', 'ghost small', 'Replace…');
    this.replaceBtn.title = 'Shows every change first (Enter)';
    this.replaceBtn.addEventListener('click', () => this.replaceAll());
    this.replacement.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.replaceAll(); });
    bar2.append(this.replacement, this.replaceBtn);
    const bar3 = make('div', 'sr-bar sr-more');
    this.only = field('Only in files, e.g. *.cs, !*.Designer.cs', 'Patterns with commas between them; ! leaves files out');
    this.only.addEventListener('input', () => { clearTimeout(this.timer); this.timer = setTimeout(() => this.run(), 300); });
    bar3.append(this.only);
    this.where = make('div', 'root-label');
    this.where.title = 'Click to search another folder';
    this.where.addEventListener('click', async () => {
      drawer.keepOpen = true;
      const p = await window.ws.files.pickFolder(this.root);
      drawer.keepOpen = false;
      if (p) { this.root = p; this.run(); }
    });
    this.info = make('div', 'sr-info');
    this.list = make('div', 'sr-list');
    this.el.append(head, bar, bar2, bar3, this.where, this.info, this.list);
    drawer.el.prepend(this.el);
    this.input.addEventListener('input', () => { clearTimeout(this.timer); this.timer = setTimeout(() => this.run(), 200); });
    this.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.run(); });
    this.sync();
  }

  sync() {
    this.wordBtn.classList.toggle('on', this.word);
    this.caseBtn.classList.toggle('on', this.matchCase);
    this.regexBtn.classList.toggle('on', this.regex);
  }

  // seed: { text, file } from the tab in use; without a text the last search stays.
  async open(seed = {}, replace = false) {
    this.drawer.show();
    this.drawer.el.classList.remove('changes');
    this.drawer.el.classList.add('searching');
    this.root = await window.ws.search.rootFor(seed.file || null, this.hooks.fallbackRoot());
    if (seed.text) { this.regex = false; this.input.value = seed.text; this.word = /^[\p{L}\p{N}_]+$/u.test(seed.text); this.sync(); }
    const box = replace && this.input.value ? this.replacement : this.input;
    box.focus();
    box.select();
    this.run();
  }

  opts() { return { word: this.word, matchCase: this.matchCase, regex: this.regex, only: this.only.value }; }

  // Works out every change, shows it under the editor, and makes it on "Replace". Files open in the
  // editor are searched as they are on screen, unsaved edits included.
  async replaceAll() {
    const q = this.input.value, to = this.replacement.value, opts = this.opts(), root = this.root;
    if (!q) { this.input.focus(); return; }
    const r = await window.ws.search.files(root, q, opts);
    if (r.error) { this.info.textContent = r.error; return; }
    if (r.more) { this.info.textContent = `Over ${r.count} results: too many to replace at once. Narrow it with "Only in files".`; return; }
    const { docs, docPath, pathKey } = window.EditorDocs;
    const files = new Map(r.files.map((f) => [pathKey(f.path), f.path]));
    const under = pathKey(root.replace(/[\\/]$/, '') + (window.ws.platform === 'win32' ? '\\' : '/'));
    const wanted = TextMatch.fileFilter(opts.only);
    for (const f of docs.keys()) if (pathKey(f).startsWith(under) && wanted(f.slice(under.length))) files.set(pathKey(f), f);
    const changes = [], skipped = [];
    for (const file of files.values()) {
      const doc = docs.get(docPath(file));
      const res = doc ? { text: doc.model.getValue() } : await window.ws.files.read(file);
      if (res.text == null || (!doc && res.text.includes('\uFFFD'))) { skipped.push(file.split(/[\\/]/).pop()); continue; }
      const edits = TextMatch.replaceEdits(res.text.replace(/^\uFEFF/, ''), q, to, opts);
      if (edits.length) changes.push({ file, edits });
    }
    if (!changes.length) { this.info.textContent = 'Nothing to replace.'; return; }
    changes.sort((a, b) => a.file.localeCompare(b.file));
    const tab = await this.hooks.editor();
    if (!this.drawer.state.pinned) this.drawer.hide();
    const n = changes.reduce((s, c) => s + c.edits.length, 0);
    const picked = await tab.panel.preview(`Replace "${q}" with "${to}"`, await Refactor.previewRows(changes), {
      apply: `Replace ${n}`, pick: true, notes: skipped.length ? [`Left out, not saved as UTF-8 text: ${skipped.join(', ')}`] : [],
    });
    if (!picked || !picked.files.length) { tab.flash('Nothing was replaced.'); return; }
    await Refactor.applyAndTell(tab, `Replaced "${q}"`, changes.filter((c) => picked.files.includes(c.file)));
    if (this.drawer.isOpen()) this.run();
  }

  close() { this.drawer.el.classList.remove('searching'); }

  async run() {
    clearTimeout(this.timer);
    const q = this.input.value, id = ++this.runs;
    this.where.textContent = this.root || '';
    if (!q) { this.info.textContent = 'Type a name to find it in every file.'; this.list.replaceChildren(); return; }
    this.info.textContent = 'Searching…';
    const r = await window.ws.search.files(this.root, q, this.opts());
    if (id !== this.runs) return; // a newer search
    this.info.textContent = r.error ? r.error
      : r.count ? `${r.more ? 'First ' : ''}${r.count} result${r.count === 1 ? '' : 's'} in ${r.files.length} file${r.files.length === 1 ? '' : 's'}` : 'Nothing found.';
    this.list.replaceChildren(...(r.files || []).map((f) => this.fileEl(f)));
  }

  fileEl(f) {
    const { make } = this;
    const box = make('div', 'sr-file');
    const name = f.rel.split(/[\\/]/).pop();
    const head = make('div', 'sr-name', name);
    head.title = f.path;
    head.append(make('span', 'dim', f.rel.slice(0, -name.length).replace(/[\\/]$/, '')), make('span', 'sr-n', String(f.hits.length)));
    box.append(head);
    for (const h of f.hits) {
      const row = make('div', 'sr-hit');
      row.title = `${f.rel}:${h.line}`;
      const code = make('span', 'sr-code');
      code.append(h.text.slice(0, h.at), make('mark', '', h.text.slice(h.at, h.at + h.len)), h.text.slice(h.at + h.len));
      row.append(make('span', 'sr-line', String(h.line)), code);
      row.addEventListener('click', () => {
        this.list.querySelectorAll('.sel').forEach((e) => e.classList.remove('sel'));
        row.classList.add('sel');
        this.hooks.openAt(f.path, h);
      });
      box.append(row);
    }
    return box;
  }
}

window.SearchPanel = SearchPanel;
