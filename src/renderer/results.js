// The panel under the editor: problems, references, and what a rename or replace will change.
'use strict';

class ResultsPanel {
  // hooks: { open(place), closed() }
  constructor(hooks) {
    this.hooks = hooks;
    this.mode = null;
    const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
    this.make = make;
    this.el = make('div', 'rp');
    this.el.hidden = true;
    this.el.tabIndex = -1;
    const grip = make('div', 'rp-grip');
    const head = make('div', 'rp-head');
    this.title = make('span', 'rp-title');
    this.note = make('span', 'rp-note');
    this.tools = make('span', 'rp-tools');
    const x = make('button', 'iconbtn', '×');
    x.title = 'Close (Esc)';
    x.addEventListener('click', () => this.close());
    head.append(this.title, this.note, this.tools, x);
    this.body = make('div', 'rp-body');
    this.el.append(grip, head, this.body);
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); this.close(); }
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && this.body.contains(document.activeElement)) { e.preventDefault(); this.step(e.key === 'ArrowDown' ? 1 : -1); }
    });
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      const y = e.clientY, h = this.el.offsetHeight;
      const move = (ev) => { this.el.style.height = `${Math.max(80, Math.min(this.el.parentElement.clientHeight - 120, h + y - ev.clientY))}px`; };
      const up = () => { grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
    });
  }

  show(mode, title, note = '') {
    if (this.cancel && mode !== this.mode) { const c = this.cancel; this.cancel = null; c(); }
    this.mode = mode;
    this.title.textContent = title;
    this.note.textContent = note;
    this.tools.replaceChildren();
    this.el.hidden = false;
  }

  // Away with it, leaving the keyboard where it is.
  hide() { this.el.hidden = true; this.mode = null; }

  close() {
    this.hide();
    if (this.cancel) { const c = this.cancel; this.cancel = null; c(); }
    this.hooks.closed();
  }

  step(by) {
    const rows = [...this.body.querySelectorAll('.rp-row')];
    const next = rows[rows.indexOf(document.activeElement) + by];
    if (next) next.focus();
  }

  row(cls, place) {
    const r = this.make('div', 'rp-row ' + cls);
    r.tabIndex = 0;
    if (place) {
      const go = (keep) => {
        this.body.querySelectorAll('.sel').forEach((e) => e.classList.remove('sel'));
        r.classList.add('sel');
        this.hooks.open(place, keep);
      };
      r.addEventListener('click', () => go(false));
      r.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(false); } });
    }
    return r;
  }

  fileHead(file, n) {
    const name = file.split(/[\\/]/).pop();
    const h = this.make('div', 'rp-file', name);
    h.title = file;
    h.append(this.make('span', 'dim', file.slice(0, -name.length - 1)), this.make('span', 'sr-n', String(n)));
    return h;
  }

  // places: [{ file, line, col, endLine, endCol, text, kind }]
  places(title, places) {
    const files = new Map();
    for (const p of places) files.set(p.file, (files.get(p.file) || []).concat(p));
    this.show('places', title, `${places.length} in ${files.size} file${files.size === 1 ? '' : 's'}`);
    this.body.replaceChildren();
    for (const [file, list] of files) {
      this.body.append(this.fileHead(file, list.length));
      for (const p of list) {
        const r = this.row('code', p);
        const t = p.text || '', indent = t.length - t.trimStart().length;
        const from = Math.max(0, p.col - 1), to = p.endLine === p.line ? p.endCol - 1 : t.length;
        const code = this.make('span', 'sr-code');
        code.append(t.slice(Math.min(indent, from), from), this.make('mark', '', t.slice(from, to)), t.slice(to));
        r.append(this.make('span', 'sr-line', String(p.line)), code);
        if (p.kind) r.append(this.make('span', 'rp-kind', p.kind));
        this.body.append(r);
      }
    }
    const first = this.body.querySelector('.rp-row');
    if (first) first.focus();
  }

  // items: [{ severity, id, text, file, line, col }]; info: a line shown instead of an empty list.
  // mode: 'problems' is kept up to date as you type; 'build' stays what the last build said.
  problems(items, info, actions = [], mode = 'problems', title = 'Problems') {
    const top = this.mode === mode ? this.body.scrollTop : 0;
    const count = (s) => items.filter((i) => i.severity === s).length;
    const e = count('error'), w = count('warning');
    this.show(mode, title, items.length ? `${e} error${e === 1 ? '' : 's'}, ${w} warning${w === 1 ? '' : 's'}` : '');
    for (const [text, title, run] of actions) this.tools.append(this.button(text, title, run));
    this.body.replaceChildren();
    if (info || !items.length) this.body.append(this.make('div', 'rp-info', info || 'No problems found.'));
    for (const i of items.slice(0, 500)) {
      const r = this.row(i.severity, i.file ? i : null);
      r.title = i.text;
      r.append(this.make('span', 'rp-sev', i.severity === 'error' ? '✖' : '▲'), this.make('span', 'rp-text', i.text),
        this.make('span', 'rp-id', i.id || ''), this.make('span', 'rp-at', i.file ? `${i.file.split(/[\\/]/).pop()}:${i.line}` : i.project || ''));
      this.body.append(r);
    }
    if (items.length > 500) this.body.append(this.make('div', 'rp-info', `…and ${items.length - 500} more.`));
    this.body.scrollTop = top;
  }

  // Test results, failed ones first with their message. list null: still running.
  tests(title, list, { note = '', info = '', again, stop } = {}) {
    this.show('tests', title, note);
    if (stop) this.tools.append(this.button('Stop', 'Stop the tests', stop));
    if (again) this.tools.append(this.button('Run again', 'Save and run the same tests again', again));
    this.body.replaceChildren();
    if (info) this.body.append(this.make('div', 'rp-info rp-out', info));
    const order = { failed: 0, skipped: 1, passed: 2 };
    for (const t of [...(list || [])].sort((a, b) => order[a.outcome] - order[b.outcome])) {
      const place = t.file ? { file: t.file, line: t.line, col: 1 } : null;
      const r = this.row(`test ${t.outcome}`, place);
      r.append(this.make('span', 'rp-sev', { passed: '✔', failed: '✖', skipped: '○' }[t.outcome]), this.make('span', 'rp-text', t.name.startsWith(t.method) && t.method ? t.name.slice(t.method.lastIndexOf('.') + 1) : t.name),
        this.make('span', 'rp-id', t.outcome === 'skipped' ? 'skipped' : `${t.ms} ms`), this.make('span', 'rp-at', place ? `${t.file.split(/[\\/]/).pop()}:${t.line}` : ''));
      this.body.append(r);
      const more = [t.message, t.outcome === 'failed' && t.output ? `Output:\n${t.output}` : ''].filter(Boolean).join('\n');
      if (more) this.body.append(this.make('div', 'rp-message', more.slice(0, 4000)));
    }
  }

  button(text, title, run, cls = 'ghost small') {
    const b = this.make('button', cls, text);
    b.title = title;
    b.addEventListener('click', run);
    return b;
  }

  // What will change, before it does. files: [{ file, rows: [{ line, before, after }], off? }].
  // opts: { notes: [text], apply: 'Rename', pick: true (files can be left out), extra: { label, on } }
  // -> { files: [paths], extra } when applied, null when cancelled.
  preview(title, files, opts = {}) {
    if (this.cancel) this.cancel(); // an earlier preview nobody answered
    const n = files.reduce((s, f) => s + f.rows.length, 0);
    this.show('preview', title, `${n} line${n === 1 ? '' : 's'} in ${files.length} file${files.length === 1 ? '' : 's'}`);
    this.body.replaceChildren();
    const boxes = [];
    let extra = null;
    for (const t of opts.notes || []) this.body.append(this.make('div', 'rp-warn', '▲ ' + t));
    if (opts.extra) {
      const l = this.make('label', 'rp-extra');
      extra = this.make('input');
      extra.type = 'checkbox';
      extra.checked = opts.extra.on !== false;
      l.append(extra, opts.extra.label);
      this.body.append(l);
    }
    for (const f of files) {
      const head = this.fileHead(f.file, f.rows.length);
      if (f.unsaved) head.append(this.make('span', 'rp-kind', 'open, unsaved'));
      if (opts.pick) {
        const c = this.make('input');
        c.type = 'checkbox';
        c.checked = true;
        c.title = 'Change this file';
        head.prepend(c);
        boxes.push([f.file, c]);
      }
      this.body.append(head);
      for (const r of f.rows.slice(0, 200)) {
        const at = { file: f.file, line: r.line, col: r.col || 1, endLine: r.line, endCol: r.col || 1 };
        const a = this.row('code del', at), b = this.row('code add', at);
        a.append(this.make('span', 'sr-line', String(r.line)), this.make('span', 'sr-code', '- ' + r.before.trimStart()));
        b.append(this.make('span', 'sr-line', ''), this.make('span', 'sr-code', '+ ' + r.after.trimStart() + (r.more ? `  (+${r.more} lines)` : '')));
        this.body.append(a, b);
      }
      if (f.rows.length > 200) this.body.append(this.make('div', 'rp-info', `…and ${f.rows.length - 200} more lines in this file.`));
    }
    return new Promise((resolve) => {
      const done = (v) => { this.cancel = null; resolve(v); if (!this.el.hidden && this.mode === 'preview') this.close(); };
      this.cancel = () => done(null);
      const go = this.button(opts.apply || 'Apply', 'Make these changes (Enter)', () =>
        done({ files: opts.pick ? boxes.filter(([, c]) => c.checked).map(([f]) => f) : files.map((f) => f.file), extra: !!(extra && extra.checked) }), 'ghost small go');
      this.tools.append(go, this.button('Cancel', 'Change nothing (Esc)', () => done(null)));
      setTimeout(() => go.focus());
    });
  }
}

window.ResultsPanel = ResultsPanel;
