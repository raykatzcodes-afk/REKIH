// Editor tabs: a file tree on the left, open files along the top, Monaco (VS Code's editor) below.
// Files are shared between editor tabs (one model per file). Every 2 s open files are checked
// against the disk: an unchanged buffer reloads quietly (so edits Claude Code or Codex make show
// up), a buffer with unsaved changes gets a "changed on disk" bar instead.
'use strict';

const MONACO_BASE = new URL('../../node_modules/monaco-editor/min/vs', location.href).href;
let monacoReady = null;

function loadMonaco() {
  if (monacoReady) return monacoReady;
  monacoReady = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = MONACO_BASE + '/loader.js';
    s.onload = () => {
      window.require.config({ paths: { vs: MONACO_BASE } });
      window.require(['vs/editor/editor.main'], () => {
        const monaco = window.monaco;
        monaco.editor.defineTheme('aiws', {
          base: 'vs-dark', inherit: true, rules: [],
          colors: {
            'editor.background': '#0f1115', 'editorGutter.background': '#0f1115',
            'editor.lineHighlightBackground': '#171b22', 'editorLineNumber.foreground': '#4b5260',
          },
        });
        resolve(monaco);
      }, reject);
    };
    s.onerror = () => reject(new Error('Monaco did not load'));
    document.head.appendChild(s);
  });
  return monacoReady;
}

// ---------- shared file models ----------

const docs = new Map(); // path -> { model, savedAlt, mtimeMs, users, conflict }

function isDirty(doc) {
  return doc.model.getAlternativeVersionId() !== doc.savedAlt;
}

function languageFor(monaco, file) {
  const name = file.split(/[\\/]/).pop().toLowerCase();
  const ext = name.includes('.') ? '.' + name.split('.').pop() : '';
  for (const lang of monaco.languages.getLanguages()) {
    if ((lang.filenames || []).map((f) => f.toLowerCase()).includes(name)) return lang.id;
    if (ext && (lang.extensions || []).includes(ext)) return lang.id;
  }
  return 'plaintext';
}

async function openDoc(monaco, file) {
  let doc = docs.get(file);
  if (doc) { doc.users++; return { doc }; }
  const res = await window.ws.files.read(file);
  if (res.error) return { error: res.error };
  if (res.binary) return { error: 'This is a binary file, so it cannot be edited here.' };
  if (res.tooBig) return { error: `This file is ${(res.size / 1048576).toFixed(1)} MB; the editor opens files up to 5 MB.` };
  const model = monaco.editor.createModel(res.text, languageFor(monaco, file), monaco.Uri.file(file));
  doc = { model, savedAlt: model.getAlternativeVersionId(), mtimeMs: res.mtimeMs, users: 1, conflict: false };
  docs.set(file, doc);
  return { doc };
}

function releaseDoc(file) {
  const doc = docs.get(file);
  if (!doc) return;
  doc.users--;
  if (doc.users <= 0) { doc.model.dispose(); docs.delete(file); }
}

async function saveDoc(file) {
  const doc = docs.get(file);
  if (!doc) return { ok: false };
  const res = await window.ws.files.write(file, doc.model.getValue());
  if (res.ok) {
    doc.savedAlt = doc.model.getAlternativeVersionId();
    doc.mtimeMs = res.mtimeMs;
    doc.conflict = false;
  }
  if (window.logEvent) {
    const lines = doc.model.getLineCount();
    window.logEvent(res.ok ? `Editor saved ${file} (${lines} line${lines === 1 ? '' : 's'}).` : `Editor could not save ${file}: ${res.error}`);
  }
  EditorTab.refreshAll();
  return res;
}

async function reloadDoc(file) {
  const doc = docs.get(file);
  if (!doc) return;
  const res = await window.ws.files.read(file);
  if (res.text == null) return;
  doc.model.pushEditOperations([], [{ range: doc.model.getFullModelRange(), text: res.text }], () => null);
  doc.savedAlt = doc.model.getAlternativeVersionId();
  doc.mtimeMs = res.mtimeMs;
  doc.conflict = false;
  EditorTab.refreshAll();
}

setInterval(async () => {
  for (const [file, doc] of docs) {
    const st = await window.ws.files.stat(file);
    if (!st || st.mtimeMs <= doc.mtimeMs) continue;
    if (isDirty(doc)) {
      if (!doc.conflict) { doc.conflict = true; EditorTab.refreshAll(); }
    } else {
      await reloadDoc(file);
    }
  }
}, 2000);

// ---------- the tab ----------

class EditorTab {
  // tab: the saved tab object { root, files: [paths], file, sidebar }
  constructor(hostEl, tab, onChange) {
    this.tab = tab;
    this.onChange = onChange;
    tab.root = tab.root || '~/Projects';
    tab.files = (tab.files || []).filter(Boolean);
    if (tab.sidebar == null) tab.sidebar = true;
    this.viewStates = new Map();
    EditorTab.all.add(this);

    this.el = document.createElement('div');
    this.el.className = 'editor-tab' + (tab.sidebar ? '' : ' no-sidebar');
    this.side = document.createElement('div');
    this.side.className = 'editor-side';
    const sideHead = document.createElement('div');
    sideHead.className = 'side-head';
    this.rootLabel = document.createElement('span');
    this.rootLabel.className = 'root-label';
    sideHead.append(this.rootLabel,
      mkButton('↑', 'Up one folder', () => this.setRoot(this.tree.root + '/..')),
      mkButton('⟳', 'Refresh', () => this.tree.refresh()));
    this.side.appendChild(sideHead);
    this.tree = new FileTree(this.side, tab.root, {
      onSelect: (e) => { if (!e.dir) this.open(e.path); },
    });
    this.tree.setRoot(tab.root).then(() => { this.rootLabel.textContent = this.tree.root; this.rootLabel.title = this.tree.root; });

    const mainCol = document.createElement('div');
    mainCol.className = 'editor-main';
    this.strip = document.createElement('div');
    this.strip.className = 'file-strip';
    this.bar = document.createElement('div');
    this.bar.className = 'conflict-bar';
    this.bar.hidden = true;
    this.surface = document.createElement('div');
    this.surface.className = 'editor-surface';
    this.empty = document.createElement('div');
    this.empty.className = 'editor-empty';
    this.empty.textContent = 'Pick a file on the left, or double-click one in the Files drawer.';
    this.surface.appendChild(this.empty);
    this.status = document.createElement('div');
    this.status.className = 'editor-status';
    mainCol.append(this.strip, this.bar, this.surface, this.status);
    this.el.append(this.side, mainCol);
    hostEl.appendChild(this.el);

    // Two steps: `created` = Monaco is up (open() waits only for this), `ready` = saved files reopened.
    // open() must not wait for `ready`: reopening the saved files calls open(), which would wait on itself.
    this.created = loadMonaco().then((monaco) => {
      this.monaco = monaco;
      this.editor = monaco.editor.create(this.surface, {
        theme: 'aiws', automaticLayout: true, fontSize: 13, minimap: { enabled: true },
        fontFamily: '"Cascadia Code", "Cascadia Mono", Consolas, Menlo, monospace',
        scrollBeyondLastLine: false, renderWhitespace: 'selection', tabSize: 2, model: null,
      });
      this.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => this.save());
      // C#: Ctrl+Shift+B builds the file's project (dotnet build), F7 shows the form in VSMicro.
      this.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyB, () => this.buildCs());
      this.editor.addCommand(monaco.KeyCode.F7, () => this.design());
      this.editor.onDidChangeCursorPosition(() => this.renderStatus());
      this.editor.onDidChangeModelContent(() => EditorTab.refreshAll());
    });
    const saved = { files: tab.files.slice(), file: tab.file };
    tab.files = [];
    this.ready = this.created
      .then(() => saved.files.reduce((p, f) => p.then(() => this.open(f, true)), Promise.resolve()))
      .then(() => { if (saved.file && tab.files.includes(saved.file)) this.show(saved.file); })
      .catch((err) => { this.empty.textContent = `The editor could not start: ${err.message}`; });
    this.render();
  }

  async setRoot(p) {
    await this.tree.setRoot(p);
    this.tab.root = this.tree.root;
    this.rootLabel.textContent = this.tree.root;
    this.rootLabel.title = this.tree.root;
    this.onChange();
  }

  toggleSidebar() {
    this.tab.sidebar = !this.tab.sidebar;
    this.el.classList.toggle('no-sidebar', !this.tab.sidebar);
    this.onChange();
  }

  async open(file, quiet) {
    await this.created;
    if (!this.monaco) return;
    if (!this.tab.files.includes(file)) {
      const r = await openDoc(this.monaco, file);
      if (r.error) {
        if (!quiet) this.flash(r.error);
        return;
      }
      this.tab.files.push(file);
      if (window.logEvent && !quiet) window.logEvent(`Editor opened ${file}.`);
    }
    this.show(file);
  }

  show(file) {
    const doc = docs.get(file);
    if (!doc || !this.editor) return;
    if (this.tab.file && this.editor.getModel()) this.viewStates.set(this.tab.file, this.editor.saveViewState());
    this.tab.file = file;
    this.editor.setModel(doc.model);
    const vs = this.viewStates.get(file);
    if (vs) this.editor.restoreViewState(vs);
    this.empty.hidden = true;
    this.editor.focus();
    if (this.tree.selected !== file) this.tree.markSelected(file);
    this.render();
    this.onChange();
  }

  close(file) {
    const doc = docs.get(file);
    if (doc && isDirty(doc) && doc.users <= 1 &&
        !confirm(`${baseName(file)} has unsaved changes. Close it anyway?`)) return;
    const i = this.tab.files.indexOf(file);
    if (i < 0) return;
    this.tab.files.splice(i, 1);
    this.viewStates.delete(file);
    if (this.tab.file === file) {
      const next = this.tab.files[Math.min(i, this.tab.files.length - 1)];
      this.tab.file = null;
      if (next) this.show(next);
      else { this.editor.setModel(null); this.empty.hidden = false; }
    }
    releaseDoc(file);
    this.render();
    this.onChange();
  }

  async save() {
    if (!this.tab.file) return;
    const res = await saveDoc(this.tab.file);
    this.flash(res.ok ? `Saved ${baseName(this.tab.file)}` : `Not saved: ${res.error}`);
  }

  hasUnsaved() {
    return this.tab.files.some((f) => { const d = docs.get(f); return d && isDirty(d) && d.users <= 1; });
  }

  dispose() {
    EditorTab.all.delete(this);
    for (const f of this.tab.files) releaseDoc(f);
    if (this.editor) this.editor.dispose();
  }

  design() {
    if (isCs(this.tab.file) && EditorTab.onDesign) EditorTab.onDesign(this.tab.file);
  }

  async buildCs() {
    if (!isCs(this.tab.file)) return;
    if (docs.get(this.tab.file) && isDirty(docs.get(this.tab.file))) await this.save();
    this.flash('Building…');
    const r = await window.ws.vsmicro.build(this.tab.file);
    const first = (r.output || r.error || '').split(/\r?\n/).find((l) => /error/i.test(l)) || r.error || '';
    this.flash(r.ok ? `Built ${baseName(r.project)}` : `Build failed: ${first.trim().slice(0, 200)}`);
  }

  flash(text) {
    this.flashText = text;
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => { this.flashText = null; this.renderStatus(); }, 2500);
    this.renderStatus();
  }

  render() {
    this.strip.replaceChildren(
      mkButton(this.tab.sidebar ? '⟨' : '⟩', 'Show or hide the file list', () => { this.toggleSidebar(); this.render(); }),
      ...this.tab.files.map((f) => {
        const doc = docs.get(f);
        const b = document.createElement('div');
        b.className = 'ftab' + (f === this.tab.file ? ' active' : '') + (doc && isDirty(doc) ? ' dirty' : '');
        b.title = f;
        const name = document.createElement('span');
        name.textContent = baseName(f);
        const x = document.createElement('button');
        x.className = 'x';
        x.textContent = '×';
        x.title = 'Close file';
        x.addEventListener('click', (e) => { e.stopPropagation(); this.close(f); });
        b.append(name, x);
        b.addEventListener('click', () => this.show(f));
        b.addEventListener('auxclick', (e) => { if (e.button === 1) this.close(f); });
        return b;
      }),
    );
    if (isCs(this.tab.file)) {
      const sp = document.createElement('span');
      sp.style.flex = '1';
      this.strip.append(sp,
        mkButton('Build', 'Build this C# project with dotnet (Ctrl+Shift+B)', () => this.buildCs(), 'ghost'),
        mkButton('▣ Design', 'Show this form in VSMicro (F7)', () => this.design(), 'ghost'));
    }
    const doc = this.tab.file && docs.get(this.tab.file);
    if (doc && doc.conflict) {
      this.bar.replaceChildren(
        textSpan(`${baseName(this.tab.file)} changed on disk while you had unsaved edits.`),
        mkButton('Reload from disk', 'Throw away your edits and load the file again', () => reloadDoc(this.tab.file), 'ghost'),
        mkButton('Keep mine', 'Keep your edits; saving will overwrite the file', () => {
          doc.conflict = false;
          window.ws.files.stat(this.tab.file).then((st) => { if (st) doc.mtimeMs = st.mtimeMs; EditorTab.refreshAll(); });
        }, 'ghost'),
      );
      this.bar.hidden = false;
    } else {
      this.bar.hidden = true;
    }
    this.renderStatus();
  }

  renderStatus() {
    const parts = [];
    if (this.tab.file) parts.push(this.tab.file);
    if (this.editor && this.editor.getModel()) {
      const pos = this.editor.getPosition();
      if (pos) parts.push(`Ln ${pos.lineNumber}, Col ${pos.column}`);
      parts.push(this.editor.getModel().getLanguageId());
    }
    this.status.textContent = this.flashText || parts.join('   ·   ') || 'Ctrl+S saves';
  }

  static refreshAll() {
    for (const t of EditorTab.all) t.render();
  }
}
EditorTab.all = new Set();

function baseName(p) {
  return p.split(/[\\/]/).pop();
}

function textSpan(t) {
  const s = document.createElement('span');
  s.textContent = t;
  return s;
}

function isCs(file) { return !!file && /\.cs$/i.test(file); }

function mkButton(text, title, onClick, cls = 'iconbtn') {
  const b = document.createElement('button');
  b.className = cls;
  b.textContent = text;
  b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

window.EditorTab = EditorTab;
window.loadMonaco = loadMonaco;
