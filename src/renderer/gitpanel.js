// Git in the page: marks beside lines changed since the last commit, the Changes list in the Files
// drawer (Ctrl+Shift+G), and comparing a file with its committed version. The work is in src/git.js.
'use strict';

const GitMarks = {
  // { kind: 'add' | 'mod' | 'del', from, to }: 1-based lines of `now` that differ from `then`.
  lines(then, now) {
    const a = LineDiff.splitLines(then.replace(/\r\n/g, '\n')), b = LineDiff.splitLines(now.replace(/\r\n/g, '\n'));
    // A last line with and without its line ending is the same line.
    for (const l of [a, b]) if (l.length && !l[l.length - 1].endsWith('\n')) l[l.length - 1] += '\n';
    return LineDiff.diff(a, b).map((h) => (h.b0 === h.b1 ? { kind: 'del', from: Math.max(1, h.b0), to: Math.max(1, h.b0), top: h.b0 === 0 }
      : { kind: h.a0 === h.a1 ? 'add' : 'mod', from: h.b0 + 1, to: h.b1 }));
  },

  start() {
    const { docs, hooks } = window.EditorDocs;
    const timers = new Map();
    const soon = (file, ms) => { clearTimeout(timers.get(file)); timers.set(file, setTimeout(() => { timers.delete(file); GitMarks.draw(file); }, ms)); };
    hooks.push({
      opened: (file) => GitMarks.fetch(file),
      changed: (file) => soon(file, 250),
      closed: (file) => { clearTimeout(timers.get(file)); timers.delete(file); },
    });
    // A commit, a checkout or a pull elsewhere changes what "last commit" means.
    const again = () => { if (document.visibilityState === 'visible') for (const t of EditorTab.all) if (docs.has(t.tab.file)) GitMarks.fetch(t.tab.file); };
    window.addEventListener('focus', again);
    setInterval(again, 20000);
    this.again = again;
  },

  async fetch(file) {
    const doc = window.EditorDocs.docs.get(file);
    if (!doc) return;
    const r = await window.ws.git.show(file);
    const head = r.root ? r.text : undefined; // null: a new file; undefined: not in a repository
    if (doc.head === head && doc.headKnown) return;
    doc.head = head;
    doc.headKnown = true;
    GitMarks.draw(file);
  },

  draw(file) {
    const doc = window.EditorDocs.docs.get(file), monaco = window.EditorDocs.monaco();
    if (!doc || !monaco || doc.model.isDisposed()) return;
    doc.gitLines = typeof doc.head === 'string' ? GitMarks.lines(doc.head, doc.model.getValue()) : [];
    const last = doc.model.getLineCount();
    const colour = { add: '#4fd1a5', mod: '#7aa2f7', del: '#f07178' };
    doc.gitMarks = doc.model.deltaDecorations(doc.gitMarks || [], doc.gitLines.map((l) => ({
      range: { startLineNumber: Math.min(l.from, last), startColumn: 1, endLineNumber: Math.min(l.to, last), endColumn: 1 },
      options: { linesDecorationsClassName: `git-${l.kind}${l.top ? ' git-top' : ''}`, overviewRuler: { color: colour[l.kind] + '99', position: monaco.editor.OverviewRulerLane.Left } },
    })));
  },

  // To the next changed place in the file (by: 1) or the one before (-1).
  step(tab, by) {
    const doc = window.EditorDocs.docs.get(tab.tab.file);
    const list = (doc && doc.gitLines) || [];
    if (!list.length) { tab.flash('No changes since the last commit.'); return; }
    const line = tab.editor.getPosition().lineNumber;
    const l = by > 0 ? list.find((x) => x.from > line) || list[0] : [...list].reverse().find((x) => x.to < line) || list[list.length - 1];
    tab.openAt(tab.tab.file, { line: l.from, col: 1, len: 0 });
  },
};

class ChangesPanel {
  // hooks: { root() -> a path in the project, diff(change), open(file) }
  constructor(drawer, hooks) {
    this.drawer = drawer;
    this.hooks = hooks;
    const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
    this.make = make;
    const btn = (text, title, run, cls = 'iconbtn') => { const b = make('button', cls, text); b.title = title; b.addEventListener('click', (e) => { e.stopPropagation(); run(); }); return b; };
    this.btn = btn;
    this.el = make('div', 'gp');
    const head = make('div', 'ex-head');
    this.branch = make('span', 'gp-branch');
    head.append(btn('←', 'Back to the files', () => this.close()), make('span', 'ex-title', 'Changes'), this.branch, btn('⟳', 'Refresh', () => this.refresh(true)));
    this.message = make('textarea', 'sr-input gp-message');
    this.message.placeholder = 'Message for the commit (Ctrl+Enter commits what is staged)';
    this.message.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) this.commit(); });
    this.commitBtn = btn('Commit', '', () => this.commit(), 'ghost small');
    const bar = make('div', 'gp-bar');
    bar.append(this.message, this.commitBtn);
    this.info = make('div', 'sr-info');
    this.list = make('div', 'sr-list');
    this.el.append(head, bar, this.info, this.list);
    drawer.el.prepend(this.el);
    setInterval(() => { if (this.isShown() && !this.busy && document.visibilityState === 'visible') this.refresh(); }, 3000);
  }

  isShown() { return this.drawer.isOpen() && this.drawer.el.classList.contains('changes'); }

  toggle() {
    if (this.isShown()) { this.close(); if (!this.drawer.state.pinned) this.drawer.hide(); return; }
    this.drawer.show();
    this.drawer.el.classList.remove('searching');
    this.drawer.el.classList.add('changes');
    this.refresh(true);
  }

  close() { this.drawer.el.classList.remove('changes'); }

  async refresh(force) {
    const run = this.run = (this.run || 0) + 1;
    const s = await window.ws.git.status(await this.hooks.root());
    if (run !== this.run) return;
    const key = JSON.stringify(s);
    if (key === this.key && !force) return;
    this.key = key;
    this.state = s;
    this.commitBtn.disabled = !(s.staged && s.staged.length);
    this.commitBtn.title = this.commitBtn.disabled ? 'Stage a file first, with its + button' : 'Commit the staged files';
    this.branch.textContent = s.branch ? `${s.branch}${s.ahead ? ` ↑${s.ahead}` : ''}${s.behind ? ` ↓${s.behind}` : ''}` : '';
    this.list.replaceChildren();
    if (!s.root || s.error) { this.info.textContent = s.error || 'This folder is not in a Git repository.'; return; }
    const n = new Set([...s.staged, ...s.changes].map((c) => c.path)).size;
    this.info.textContent = n ? `${n} file${n === 1 ? '' : 's'} changed in ${s.root.split(/[\\/]/).pop()}` : 'No changes since the last commit.';
    if (s.staged.length) this.section('Staged', s.staged, true);
    if (s.changes.length) this.section(s.staged.length ? 'Not staged' : 'Changes', s.changes, false);
  }

  section(title, items, staged) {
    const { make } = this;
    const all = items.map((c) => c.path).concat(items.map((c) => c.from).filter(Boolean));
    const head = make('div', 'gp-section', title);
    head.append(staged ? this.btn('−', 'Unstage all', () => this.act('unstage', all)) : this.btn('+', 'Stage all', () => this.act('stage', all)));
    this.list.append(head);
    for (const c of items) {
      const name = c.path.split('/').pop();
      const row = make('div', `gp-row ${c.kind}`);
      row.title = (c.from ? `${c.from} → ` : '') + `${c.path}\n${c.kind}. Click to compare with the last commit.`;
      const files = c.from ? [c.path, c.from] : [c.path];
      row.append(make('span', 'gp-kind', { changed: 'M', added: 'A', new: 'N', deleted: 'D', renamed: 'R', copied: 'C', conflict: '!' }[c.kind] || '?'),
        make('span', 'gp-name', name), make('span', 'dim', c.path.slice(0, -name.length - 1)),
        staged ? this.btn('−', 'Unstage', () => this.act('unstage', files)) : this.btn('+', 'Stage: include in the next commit', () => this.act('stage', files)));
      const sep = window.ws.platform === 'win32' ? '\\' : '/';
      const file = this.state.root + sep + c.path.split('/').join(sep);
      row.addEventListener('click', () => {
        this.list.querySelectorAll('.sel').forEach((e) => e.classList.remove('sel'));
        row.classList.add('sel');
        this.hooks.diff({ file, from: c.from, kind: c.kind, staged });
      });
      this.list.append(row);
    }
  }

  async act(what, files) {
    this.busy = true;
    const r = await window.ws.git[what](this.state.root, files);
    this.busy = false;
    await this.refresh(true);
    if (!r.ok) this.info.textContent = r.error;
  }

  async commit() {
    if (this.commitBtn.disabled || this.busy) return;
    this.busy = true;
    this.info.textContent = 'Committing…';
    const r = await window.ws.git.commit(this.state.root, this.message.value);
    this.busy = false;
    if (r.ok) { this.message.value = ''; GitMarks.again(); if (window.logEvent) window.logEvent(`Committed ${r.id} in ${this.state.root}.`); }
    await this.refresh(true);
    this.info.textContent = r.ok ? `Committed as ${r.id}. Nothing was pushed.` : r.error;
  }
}

if (typeof module !== 'undefined') module.exports = GitMarks;
else { window.ChangesPanel = ChangesPanel; window.GitMarks = GitMarks; GitMarks.start(); }
