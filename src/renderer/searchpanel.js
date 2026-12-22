// Find in files, in the Files drawer (Ctrl+Shift+F). Starts from the variable or word you were on;
// a click on a result opens the file in an editor at that line.
'use strict';

class SearchPanel {
  // drawer: the Explorer; hooks: { openAt(file, hit), fallbackRoot() }
  constructor(drawer, hooks) {
    this.drawer = drawer;
    this.hooks = hooks;
    this.word = false;
    this.matchCase = false;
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
    head.append(back, make('span', 'ex-title', 'Find in files'));
    const bar = make('div', 'sr-bar');
    this.input = make('input', 'sr-input');
    this.input.placeholder = 'Search the project’s files';
    this.input.spellcheck = false;
    this.wordBtn = toggle('ab|', 'Whole word', 'word');
    this.caseBtn = toggle('Aa', 'Match upper and lower case', 'matchCase');
    bar.append(this.input, this.wordBtn, this.caseBtn);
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
    this.el.append(head, bar, this.where, this.info, this.list);
    drawer.el.prepend(this.el);
    this.input.addEventListener('input', () => { clearTimeout(this.timer); this.timer = setTimeout(() => this.run(), 200); });
    this.input.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.run(); });
    this.sync();
  }

  sync() {
    this.wordBtn.classList.toggle('on', this.word);
    this.caseBtn.classList.toggle('on', this.matchCase);
  }

  // seed: { text, file } from the tab in use; without a text the last search stays.
  async open(seed = {}) {
    this.drawer.show();
    this.drawer.el.classList.add('searching');
    this.root = await window.ws.search.rootFor(seed.file || null, this.hooks.fallbackRoot());
    if (seed.text) { this.input.value = seed.text; this.word = /^[\p{L}\p{N}_]+$/u.test(seed.text); this.sync(); }
    this.input.focus();
    this.input.select();
    this.run();
  }

  close() { this.drawer.el.classList.remove('searching'); }

  async run() {
    clearTimeout(this.timer);
    const q = this.input.value, id = ++this.runs;
    this.where.textContent = this.root || '';
    if (!q) { this.info.textContent = 'Type a name to find it in every file.'; this.list.replaceChildren(); return; }
    this.info.textContent = 'Searching…';
    const r = await window.ws.search.files(this.root, q, { word: this.word, matchCase: this.matchCase });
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
