// Editor tabs: a file tree on the left, open files along the top, Monaco (VS Code's editor) below.
// Files are shared between editor tabs (one model per file). Every second open files are checked
// against the disk, so edits Claude Code, Codex or Qwen make show up: only the changed lines are
// replaced (the cursor and scroll stay) and are marked for a few seconds. With unsaved edits of
// your own, the agent's changes are merged in when they touch other lines (src/renderer/linediff.js);
// only when both changed the same lines does the "changed on disk" bar ask which to keep. Saving
// takes in the disk's newer changes first, so a save never wipes out an agent's edit unseen.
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
            'input.foreground': '#d7dae0', 'input.background': '#0f1115', 'input.border': '#3a4050', 'focusBorder': '#4fd1a5',
            'editorWidget.background': '#171b22', 'editorWidget.foreground': '#d7dae0', 'editorSuggestWidget.background': '#171b22', 'editorHoverWidget.background': '#171b22',
          },
        });
        monacoApi = monaco;
        for (const [id, label, order] of [['undo', 'Undo', 1], ['redo', 'Redo', 2]]) {
          monaco.editor.addEditorAction({ id: `rekih.${id}`, label, contextMenuGroupId: '0_undo', contextMenuOrder: order, run: (ed) => ed.trigger('menu', id) });
        }
        // Ctrl+D duplicates the line (or the selection), as in JetBrains editors; what Monaco had there,
        // selecting the next match too, moves to Alt+J, also as in JetBrains.
        const nextMatch = 'editor.action.addSelectionToNextFindMatch';
        const ctrlD = monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyD;
        monaco.editor.addKeybindingRules([
          { keybinding: ctrlD, command: `-${nextMatch}` },
          { keybinding: monaco.KeyMod.Alt | monaco.KeyCode.KeyJ, command: nextMatch, when: 'editorTextFocus' },
        ]);
        monaco.editor.addEditorAction({
          id: 'rekih.duplicate', label: 'Duplicate line or selection', keybindings: [ctrlD], keybindingContext: 'editorTextFocus',
          contextMenuGroupId: '0_undo', contextMenuOrder: 3, run: (ed) => ed.trigger('keyboard', 'editor.action.duplicateSelection'),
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

const docs = new Map(); // path -> { model, savedAlt, mtimeMs, users, conflict, base }
// base: the text last loaded from or saved to the disk (the common ancestor for merging).
let monacoApi = null;

// The key an open file is stored under, for a path that may be spelled another way (Windows ignores case).
const pathKey = (p) => (window.ws.platform === 'win32' ? p.replace(/\//g, '\\').toLowerCase() : p);
function docPath(file) {
  if (docs.has(file)) return file;
  const k = pathKey(file);
  for (const f of docs.keys()) if (pathKey(f) === k) return f;
  return file;
}

// Told about open files (csharp.js, git marks): { opened(file, doc), changed(file, doc), closed(file, doc), saved(file, doc) }.
const docHooks = [];
const tellHooks = (what, file, doc) => { for (const h of docHooks) if (h[what]) h[what](file, doc); };

function isDirty(doc) {
  return doc.model.getAlternativeVersionId() !== doc.savedAlt;
}

// Extensions Monaco does not know, by what they really are.
const EXTRA_LANGUAGES = {
  '.csproj': 'xml', '.vbproj': 'xml', '.fsproj': 'xml', '.props': 'xml', '.targets': 'xml', '.resx': 'xml',
  '.xaml': 'xml', '.config': 'xml', '.manifest': 'xml', '.nuspec': 'xml', '.settings': 'xml', '.runsettings': 'xml',
  '.cshtml': 'razor', '.razor': 'razor', '.csx': 'csharp', '.gradle': 'java', '.kts': 'kotlin', '.mjs': 'javascript',
  '.cjs': 'javascript', '.mts': 'typescript', '.cts': 'typescript', '.jsonc': 'json', '.env': 'ini', '.properties': 'ini',
  '.editorconfig': 'ini', '.gitignore': 'ini', '.h': 'cpp', '.ino': 'cpp', '.sln': 'ini', '.psm1': 'powershell',
};

function languageFor(monaco, file, text) {
  const name = file.split(/[\\/]/).pop().toLowerCase();
  const ext = name.includes('.') ? '.' + name.split('.').pop() : '';
  if (EXTRA_LANGUAGES[ext]) return EXTRA_LANGUAGES[ext];
  if (EXTRA_LANGUAGES[name]) return EXTRA_LANGUAGES[name];
  for (const lang of monaco.languages.getLanguages()) {
    if ((lang.filenames || []).map((f) => f.toLowerCase()).includes(name)) return lang.id;
    if (ext && (lang.extensions || []).includes(ext)) return lang.id;
  }
  // No known extension: look at the first line (#!/usr/bin/env node, <?xml, {...}).
  const first = String(text || '').slice(0, 200).split('\n')[0];
  const bang = /^#!.*\b(node|bash|sh|zsh|python3?|pwsh|ruby|perl)\b/.exec(first);
  if (bang) return { node: 'javascript', bash: 'shell', sh: 'shell', zsh: 'shell', python: 'python', python3: 'python', pwsh: 'powershell', ruby: 'ruby', perl: 'perl' }[bang[1]];
  if (/^\s*<(\?xml|Project\b)/.test(first)) return 'xml';
  if (/^\s*<!doctype html|^\s*<html/i.test(first)) return 'html';
  if (/^\s*[{[]\s*$|^\s*\{\s*"/.test(first)) return 'json';
  return 'plaintext';
}

async function openDoc(monaco, file) {
  let doc = docs.get(file);
  if (doc) { doc.users++; return { doc }; }
  const res = await window.ws.files.read(file);
  if (res.error) return { error: res.error };
  if (res.binary) return { error: 'This is a binary file, so it cannot be edited here.' };
  if (res.tooBig) return { error: `This file is ${(res.size / 1048576).toFixed(1)} MB; the editor opens files up to 5 MB.` };
  if (docs.has(file)) { doc = docs.get(file); doc.users++; return { doc }; } // opened twice at once
  // The byte order mark many Visual Studio files start with is kept aside and written back on saving.
  const bom = res.text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const uri = monaco.Uri.file(file);
  let model = monaco.editor.getModel(uri); // left by a look at a definition (lookModel)
  if (model) model.setValue(res.text.slice(bom.length));
  else model = monaco.editor.createModel(res.text.slice(bom.length), languageFor(monaco, file, res.text), uri);
  model.detectIndentation(true, Settings.indent(model.getLanguageId()));
  doc = { model, savedAlt: model.getAlternativeVersionId(), mtimeMs: res.mtimeMs, users: 1, conflict: false, base: model.getValue(), bom };
  docs.set(file, doc);
  model.onDidChangeContent(() => { if (docs.get(file) === doc) tellHooks('changed', file, doc); });
  tellHooks('opened', file, doc);
  return { doc };
}

function releaseDoc(file) {
  const doc = docs.get(file);
  if (!doc) return;
  doc.users--;
  if (doc.users <= 0) { docs.delete(file); tellHooks('closed', file, doc); doc.model.dispose(); }
}

// A model of a file nobody has open, so the editor can show a definition in it (Ctrl+hover, peek).
async function lookModel(file) {
  const uri = monacoApi.Uri.file(file);
  if (monacoApi.editor.getModel(uri)) return true;
  const res = await window.ws.files.read(file);
  if (res.text == null) return false;
  if (!monacoApi.editor.getModel(uri)) {
    const m = monacoApi.editor.createModel(res.text.replace(/^\uFEFF/, ''), languageFor(monacoApi, file, res.text), uri);
    setTimeout(() => { if (!m.isDisposed() && docs.get(docPath(file))?.model !== m) m.dispose(); }, 60000);
  }
  return true;
}

async function saveDoc(file) {
  const doc = docs.get(file);
  if (!doc) return { ok: false };
  // Newer on disk (an agent wrote it since): take its changes in first, or stop if they clash.
  const st = await window.ws.files.stat(file);
  if (st && st.mtimeMs > doc.mtimeMs) {
    await syncDoc(file);
    if (doc.conflict) {
      return { ok: false, error: 'the file changed on disk on the same lines you edited. Choose Reload from disk or Keep mine first.' };
    }
  }
  const text = doc.model.getValue();
  const res = await window.ws.files.write(file, doc.bom + text);
  if (res.ok) {
    doc.savedAlt = doc.model.getAlternativeVersionId();
    doc.mtimeMs = res.mtimeMs;
    doc.conflict = false;
    doc.base = text;
    tellHooks('saved', file, doc);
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
  applyEdits(doc, LineDiff.edits(doc.model.getValue(), sameEol(doc, res.text)));
  doc.savedAlt = doc.model.getAlternativeVersionId();
  doc.mtimeMs = res.mtimeMs;
  doc.conflict = false;
  doc.base = doc.model.getValue();
  EditorTab.refreshAll();
}

// "Keep mine": the disk's version becomes the base, so the next save (yours) wins on those lines,
// and later agent edits elsewhere still merge.
async function keepMine(file) {
  const doc = docs.get(file);
  if (!doc) return;
  const res = await window.ws.files.read(file);
  if (res.text != null) { doc.base = sameEol(doc, res.text); doc.mtimeMs = res.mtimeMs; }
  doc.conflict = false;
  EditorTab.refreshAll();
}

// The disk's text with the model's line endings, so a CRLF file does not differ on every line.
function sameEol(doc, text) {
  return text.replace(/^\uFEFF/, '').replace(/\r?\n/g, doc.model.getEOL());
}

// Replaces only the changed ranges (cursor and scroll stay), then marks the new lines for a while.
function applyEdits(doc, list) {
  if (!list.length) return;
  const m = doc.model;
  m.pushStackElement();
  m.pushEditOperations([], list.map((e) => {
    const a = m.getPositionAt(e.start), b = m.getPositionAt(e.end);
    return { range: { startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column }, text: e.text };
  }), () => null);
  m.pushStackElement();
  markChanged(doc, list);
}

// Puts in what changed on disk, leaving your own undo and redo steps as they are (LineDiff.takeIn).
// The cursor stays on its text and nothing scrolls.
function takeDisk(doc, theirs, list) {
  const m = doc.model;
  const views = monacoApi.editor.getEditors().filter((e) => e.getModel() === m).map((e) => ({
    e, top: e.getScrollTop(), left: e.getScrollLeft(),
    sel: e.getSelections().map((s) => [[s.selectionStartLineNumber, s.selectionStartColumn], [s.positionLineNumber, s.positionColumn]]
      .map(([lineNumber, column]) => LineDiff.shift(m.getOffsetAt({ lineNumber, column }), list))),
  }));
  const spot = (p) => new monacoApi.Selection(p.lineNumber, p.column, p.lineNumber, p.column);
  const put = (model, _text, edits, asStep) => {
    const ops = edits.map((e) => ({ range: monacoApi.Range.fromPositions(model.getPositionAt(e.start), model.getPositionAt(e.end)), text: e.text }));
    if (!asStep) { model.applyEdits(ops); return; }
    model.pushStackElement();
    const last = edits[edits.length - 1];
    model.pushEditOperations([spot(model.getPositionAt(last.end))], ops, () => [spot(model.getPositionAt(LineDiff.shift(last.end, edits)))]);
    model.pushStackElement();
  };
  EditorTab.hold = true;
  try { doc.savedAlt = LineDiff.takeIn(m, doc.base, theirs, put).alt; } finally { EditorTab.hold = false; }
  for (const v of views) {
    v.e.setSelections(v.sel.map(([a, b]) => { const p = m.getPositionAt(a), q = m.getPositionAt(b); return new monacoApi.Selection(p.lineNumber, p.column, q.lineNumber, q.column); }));
    v.e.setScrollPosition({ scrollTop: v.top, scrollLeft: v.left }, 1);
  }
  markChanged(doc, list);
}

function markChanged(doc, list) {
  if (!monacoApi) return;
  const lane = monacoApi.editor.OverviewRulerLane.Right;
  const last = doc.model.getLineCount();
  const decos = list.map((e) => {
    const from = Math.min(last, e.line + 1);
    const to = Math.min(last, Math.max(from, e.line + e.lines));
    return {
      range: { startLineNumber: from, startColumn: 1, endLineNumber: to, endColumn: 1 },
      options: {
        isWholeLine: true, className: e.lines ? 'agent-change' : 'agent-delete', linesDecorationsClassName: 'agent-change-gutter',
        overviewRuler: { color: '#b48cff', position: lane }, minimap: { color: '#b48cff', position: 1 },
      },
    };
  });
  const ids = doc.model.deltaDecorations(doc.marks || [], decos);
  doc.marks = ids;
  clearTimeout(doc.markTimer);
  doc.markTimer = setTimeout(() => { if (!doc.model.isDisposed()) doc.marks = doc.model.deltaDecorations(doc.marks || [], []); }, 6000);
}

// Takes in what changed on disk. Unchanged buffer: the changed lines are replaced. Unsaved edits:
// merged when they touch other lines, else the "changed on disk" bar.
async function syncDoc(file) {
  const doc = docs.get(file);
  if (!doc) return;
  const res = await window.ws.files.read(file);
  if (res.text == null || docs.get(file) !== doc) return;
  const theirs = sameEol(doc, res.text);
  const mine = doc.model.getValue();
  const dirty = isDirty(doc);
  if (theirs === mine) {
    if (dirty) doc.savedAlt = doc.model.getAlternativeVersionId(); // the disk caught up with the editor
  } else {
    const r = LineDiff.merge3(doc.base, mine, theirs);
    if (!r.ok) {
      doc.conflictMtime = res.mtimeMs;
      if (!doc.conflict) { doc.conflict = true; EditorTab.refreshAll(); }
      return;
    }
    takeDisk(doc, theirs, r.edits);
    const lines = r.edits.map((e) => e.line + 1);
    const where = lines.length === 1 ? `line ${lines[0]}` : `lines ${lines.slice(0, 4).join(', ')}${lines.length > 4 ? '…' : ''}`;
    for (const t of EditorTab.all) if (t.tab.file === file) t.flash(`${baseName(file)} changed on disk: took in ${r.edits.length} change${r.edits.length === 1 ? '' : 's'} at ${where}${dirty ? ', merged with your unsaved edits' : ''}`);
    if (window.logEvent) window.logEvent(`Editor took in ${r.edits.length} change(s) to ${file} from disk${dirty ? ' (merged with unsaved edits)' : ''}.`);
  }
  doc.base = theirs;
  doc.mtimeMs = res.mtimeMs;
  doc.conflict = false;
  EditorTab.refreshAll();
}

let syncing = false;
setInterval(async () => {
  if (syncing) return;
  syncing = true;
  try {
    for (const [file, doc] of [...docs]) {
      const st = await window.ws.files.stat(file);
      if (!st || st.mtimeMs <= doc.mtimeMs) continue;
      if (doc.conflict && st.mtimeMs <= (doc.conflictMtime || 0)) continue; // already asked about this one
      await syncDoc(file);
    }
  } finally {
    syncing = false;
  }
}, 1000);

// ---------- the tab ----------

class EditorTab {
  // tab: the saved tab object { root, files: [paths], file, sidebar, sideWidth }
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
      mkButton('↑', 'Up one folder', () => this.tree.goUp()),
      this.backBtn = mkButton('←', '', () => this.tree.goBack()),
      mkButton('⟳', 'Refresh', () => this.tree.refresh()));
    this.side.appendChild(sideHead);
    this.tree = new FileTree(this.side, tab.root, {
      onRoot: (root) => { tab.root = root; this.renderRoot(); this.onChange(); },
      onSelect: (e) => { if (!e.dir) this.open(e.path); },
      onContext: (e, ev) => showMenu([...(e && !e.dir ? [['Open', () => this.open(e.path)]] : []), ...FileOps.items(this.tree, e, ev), ...(e ? ['-', ['Show in file manager', () => window.ws.files.reveal(e.path)], ['Copy path', () => navigator.clipboard.writeText(e.path)]] : [])], ev.clientX, ev.clientY),
    });
    this.tree.setRoot(tab.root).then(() => this.renderRoot());
    this.sideGrip = document.createElement('div');
    this.sideGrip.className = 'side-grip';
    this.sideGrip.title = 'Drag to resize, double-click for the usual width';
    this.side.appendChild(this.sideGrip);
    if (Number.isFinite(tab.sideWidth)) this.side.style.width = `${tab.sideWidth}px`;
    this.dragSide();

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
    this.panel = new ResultsPanel({
      open: (p) => this.openAt(p.file, p),
      closed: () => { if (this.editor && this.editor.getModel()) this.editor.focus(); },
    });
    mainCol.append(this.strip, this.bar, this.surface, this.panel.el, this.status);
    this.el.append(this.side, mainCol);
    hostEl.appendChild(this.el);

    // Two steps: `created` = Monaco is up (open() waits only for this), `ready` = saved files reopened.
    // open() must not wait for `ready`: reopening the saved files calls open(), which would wait on itself.
    this.created = loadMonaco().then((monaco) => {
      this.monaco = monaco;
      this.editor = monaco.editor.create(this.surface, { ...this.editorOptions(), model: null });
      this.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => this.save());
      // C# and Razor: Ctrl+Shift+B builds the file's project (dotnet build), F7 shows the form in VSMicro.
      this.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyB, () => this.buildCs());
      this.editor.addCommand(monaco.KeyCode.F7, () => this.design());
      for (const f of EditorTab.setups) f(this, monaco);
      this.editor.onDidFocusEditorText(() => { EditorTab.last = this; });
      this.editor.onDidChangeCursorPosition(() => { this.renderStatus(); this.notePlace(); });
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

  editorOptions() {
    return {
      theme: 'aiws', automaticLayout: true, ...Settings.options(),
      fontFamily: '"Cascadia Code", "Cascadia Mono", Consolas, Menlo, monospace',
      scrollBeyondLastLine: false, renderWhitespace: 'selection', tabSize: 2,
    };
  }

  renderRoot() {
    this.rootLabel.textContent = this.tree.root;
    this.rootLabel.title = this.tree.root;
    this.tree.syncBack(this.backBtn);
  }

  // The edge between the file list and the code: drag it to make the list wider or narrower.
  dragSide() {
    const grip = this.sideGrip;
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      grip.classList.add('active');
      document.body.classList.add('dragging', 'drag-x');
      const from = this.side.getBoundingClientRect().width;
      const move = (ev) => {
        if (ev.clientX === e.clientX && this.tab.sideWidth == null) return; // a click is not a drag
        this.tab.sideWidth = window.Layout.sideWidth(from + ev.clientX - e.clientX, this.el.clientWidth);
        this.side.style.width = `${this.tab.sideWidth}px`;
      };
      const up = () => {
        grip.removeEventListener('pointermove', move);
        for (const end of ['pointerup', 'pointercancel']) grip.removeEventListener(end, up);
        grip.classList.remove('active');
        document.body.classList.remove('dragging', 'drag-x');
        this.onChange();
      };
      grip.addEventListener('pointermove', move);
      for (const end of ['pointerup', 'pointercancel']) grip.addEventListener(end, up);
    });
    grip.addEventListener('dblclick', () => {
      delete this.tab.sideWidth;
      this.side.style.width = '';
      this.onChange();
    });
  }

  toggleSidebar() {
    this.tab.sidebar = !this.tab.sidebar;
    this.el.classList.toggle('no-sidebar', !this.tab.sidebar);
    this.onChange();
  }

  async open(file, quiet) {
    await this.created;
    if (!this.monaco) return;
    file = docPath(file);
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

  // Opens a file with a place selected: at = { line, col, len } or { line, col, endLine, endCol }.
  async openAt(file, at) {
    file = docPath(file);
    await this.open(file);
    if (this.tab.file !== file || !this.editor) return;
    this.editor.setSelection({ startLineNumber: at.line, startColumn: at.col, endLineNumber: at.endLine || at.line, endColumn: at.endCol || at.col + (at.len || 0) });
    this.editor.revealLineInCenter(at.line);
  }

  // For Back and Forward. A file just being shown counts once its cursor is where it was.
  notePlace() {
    if (EditorTab.hold) return; // stepping through the undo history (takeDisk) is not moving around
    const pos = this.editor && this.editor.getModel() && this.editor.getPosition();
    if (pos && this.tab.file && !this.showing && EditorTab.onPlace) EditorTab.onPlace(this, { file: this.tab.file, line: pos.lineNumber, col: pos.column });
  }

  // The next file along the top (by: 1) or the one before (-1).
  cycle(by) {
    const { files, file } = this.tab;
    if (files.length > 1) this.show(files[(files.indexOf(file) + by + files.length) % files.length]);
  }

  // What Find in files starts from: the selected text, else the word at the cursor.
  searchSeed() {
    const model = this.editor && this.editor.getModel();
    if (!model) return { file: this.tab.file };
    const picked = model.getValueInRange(this.editor.getSelection());
    const word = model.getWordAtPosition(this.editor.getPosition());
    return { file: this.tab.file, text: picked && !picked.includes('\n') ? picked : word ? word.word : '' };
  }

  show(file) {
    const doc = docs.get(file);
    if (!doc || !this.editor) return;
    DiffView.close(this);
    if (this.tab.file && this.editor.getModel()) this.viewStates.set(this.tab.file, this.editor.saveViewState());
    this.tab.file = file;
    this.showing = true;
    this.editor.setModel(doc.model);
    const vs = this.viewStates.get(file);
    if (vs) this.editor.restoreViewState(vs);
    this.showing = false;
    this.notePlace();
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
    DiffView.close(this);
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
    if (!this.tab.file) return { ok: false, error: 'no file is open' };
    const file = this.tab.file;
    if (Settings.now.formatOnSave && isDirty(docs.get(file))) {
      const format = this.editor.getAction('editor.action.formatDocument');
      if (format && format.isSupported()) await Promise.race([format.run().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
    }
    const res = await saveDoc(file);
    this.flash(res.ok ? `Saved ${baseName(file)}` : `Not saved: ${res.error}`);
    return res;
  }

  hasUnsaved() {
    return this.tab.files.some((f) => { const d = docs.get(f); return d && isDirty(d) && d.users <= 1; });
  }

  dispose() {
    EditorTab.all.delete(this);
    DiffView.close(this);
    this.tree.dispose();
    for (const f of this.tab.files) releaseDoc(f);
    if (EditorTab.last === this) EditorTab.last = null;
    if (this.editor) this.editor.dispose();
  }

  design() {
    if (hasDesign(this.tab.file) && EditorTab.onDesign) EditorTab.onDesign(this.tab.file);
  }

  // file: a .cs file, or the project itself. -> did it build?
  async buildCs(file = this.tab.file) {
    if (!hasDesign(this.tab.file)) return false;
    const saved = await this.saveForBuild();
    if (saved == null) return false;
    this.flash(`${saved}Building…`, null, 600000);
    const r = await window.ws.vsmicro.build(file);
    if (this.panel.mode === 'build') this.panel.hide();
    if (r.ok) { this.flash(`${saved}Built ${baseName(r.project)}`, null, 4000); return true; }
    this.showBuildErrors(r);
    return false;
  }

  // A build and a test run read the files on disk, so everything open is saved first.
  // -> what to say about it ('' when nothing had to be saved), or null when one could not be.
  async saveForBuild() {
    const dirty = [...docs].filter(([, d]) => isDirty(d)).map(([f]) => f);
    for (const f of dirty) {
      const r = f === this.tab.file ? await this.save() : await saveDoc(f);
      if (!r.ok) { this.flash(`Not started: ${baseName(f)} could not be saved: ${r.error}`, null, 10000); return null; }
    }
    return dirty.length ? `Saved ${dirty.length === 1 ? baseName(dirty[0]) : `${dirty.length} files`}. ` : '';
  }

  // r: { project, output, error, problems } of a build that failed.
  showBuildErrors(r) {
    const errors = (r.problems || []).filter((p) => p.severity === 'error');
    if (!errors.length) errors.push({ severity: 'error', id: '', text: (r.error || r.output || 'The build failed.').trim().slice(0, 2000), project: r.project ? baseName(r.project) : '' });
    this.flash(`Build failed: ${errors.length} error${errors.length === 1 ? '' : 's'}`, null, 6000);
    this.panel.problems(errors, '', [], 'build', `Build failed${r.project ? `: ${baseName(r.project)}` : ''}`);
  }

  // A short message in the status line; `action` ({ text, run }) puts a button beside it.
  flash(text, action, ms = action ? 12000 : 2500) {
    this.flashText = text;
    this.flashAction = action;
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => { this.flashText = null; this.flashAction = null; this.renderStatus(); }, ms);
    this.renderStatus();
  }

  render() {
    const names = TabNames.of([...docs.keys(), ...this.tab.files]);
    this.strip.replaceChildren(
      mkButton(this.tab.sidebar ? '⟨' : '⟩', 'Show or hide the file list', () => { this.toggleSidebar(); this.render(); }),
      ...this.tab.files.map((f) => {
        const doc = docs.get(f);
        const b = document.createElement('div');
        b.className = 'ftab' + (f === this.tab.file ? ' active' : '') + (doc && isDirty(doc) ? ' dirty' : '');
        b.title = f + (doc && isDirty(doc) ? '\nNot saved yet (Ctrl+S)' : '');
        const name = document.createElement('span');
        name.textContent = names.get(f).name;
        if (names.get(f).folder) { const w = textSpan(names.get(f).folder); w.className = 'where'; name.append(' ', w); }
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
    if (hasDesign(this.tab.file)) {
      const sp = document.createElement('span');
      sp.style.flex = '1';
      this.strip.append(sp,
        mkButton('Build', 'Build this C# project with dotnet (Ctrl+Shift+B)', () => this.buildCs(), 'ghost'),
        mkButton('▣ Design', 'Show this form or component in VSMicro (F7)', () => this.design(), 'ghost'));
    }
    const doc = this.tab.file && docs.get(this.tab.file);
    if (doc && doc.conflict) {
      this.bar.replaceChildren(
        textSpan(`${baseName(this.tab.file)} changed on disk on the same lines as your unsaved edits.`),
        mkButton('Reload from disk', 'Throw away your edits and load the file again', () => reloadDoc(this.tab.file), 'ghost'),
        mkButton('Keep mine', 'Keep your edits; saving will overwrite the file', () => keepMine(this.tab.file), 'ghost'),
      );
      this.bar.hidden = false;
    } else {
      this.bar.hidden = true;
    }
    this.renderStatus();
  }

  renderStatus() {
    const parts = [];
    const unsaved = [...docs].filter(([, d]) => isDirty(d)).map(([f]) => f);
    if (unsaved.includes(this.tab.file)) parts.push({ text: '● Not saved', title: 'Save this file (Ctrl+S)', cls: 'unsaved', run: () => this.save() });
    const more = unsaved.filter((f) => f !== this.tab.file);
    if (more.length) parts.push({ text: `${more.length} other file${more.length === 1 ? '' : 's'} not saved`, title: `Save all\n${more.join('\n')}`, cls: 'unsaved', run: () => EditorTab.onSaveAll && EditorTab.onSaveAll() });
    if (this.tab.file) parts.push(this.tab.file);
    if (this.editor && this.editor.getModel()) {
      const pos = this.editor.getPosition();
      if (pos) parts.push(`Ln ${pos.lineNumber}, Col ${pos.column}`);
      parts.push(this.editor.getModel().getLanguageId());
    }
    if (!this.flashText) for (const f of EditorTab.statusParts) { const p = f(this); if (p) parts.push(p); }
    this.status.replaceChildren(this.flashText || (parts.length ? '' : 'Ctrl+S saves'));
    // Parts are text, or { text, title, run, cls } for one that can be clicked.
    if (this.flashText) { if (this.flashAction) this.status.append(' ', mkButton(this.flashAction.text, '', () => { const a = this.flashAction; this.flash('…'); a.run(); }, 'ghost small')); return; }
    parts.forEach((p, i) => {
      if (i) this.status.append('   ·   ');
      if (typeof p === 'string') { this.status.append(p); return; }
      const b = mkButton(p.text, p.title || '', p.run, 'st-part ' + (p.cls || ''));
      this.status.append(b);
    });
  }

  // An open file was renamed: every tab shows it under its new name, unsaved edits and undo-able text kept.
  static async moved(from, to) {
    const old = docs.get(from);
    if (!old || !monacoApi) return;
    const text = old.model.getValue(), dirty = isDirty(old), users = old.users;
    const r = await openDoc(monacoApi, to);
    if (r.error) return;
    r.doc.users += users - 1;
    if (dirty) {
      applyEdits(r.doc, LineDiff.edits(r.doc.model.getValue(), text));
      // Still compared with what was on disk when these edits began, so a change made since is not lost.
      Object.assign(r.doc, { base: old.base, mtimeMs: old.mtimeMs, conflict: old.conflict });
    }
    for (const t of EditorTab.all) {
      const i = t.tab.files.indexOf(from);
      if (i < 0) continue;
      const shown = t.tab.file === from;
      const view = shown ? t.editor.saveViewState() : t.viewStates.get(from);
      if (shown) DiffView.close(t);
      t.viewStates.delete(from);
      if (view) t.viewStates.set(to, view);
      t.tab.files[i] = to;
      if (shown) { t.tab.file = to; t.showing = true; t.editor.setModel(r.doc.model); if (view) t.editor.restoreViewState(view); t.showing = false; }
      t.onChange();
    }
    docs.delete(from);
    tellHooks('closed', from, old);
    old.model.dispose();
    EditorTab.refreshAll();
  }

  // An open file was deleted: it closes everywhere, without asking again.
  static gone(file) {
    const doc = docs.get(file);
    if (doc) doc.savedAlt = doc.model.getAlternativeVersionId();
    for (const t of [...EditorTab.all]) if (t.tab.files.includes(file)) t.close(file);
  }

  static refreshAll() {
    if (EditorTab.hold) return;
    for (const t of EditorTab.all) t.render();
  }
}
EditorTab.all = new Set();
EditorTab.last = null; // the one typed in last
EditorTab.setups = []; // (tab, monaco) => {}: run for every new editor
EditorTab.statusParts = []; // (tab) => text or { text, title, run, cls }, shown in the status line

function baseName(p) {
  return p.split(/[\\/]/).pop();
}

function textSpan(t) {
  const s = document.createElement('span');
  s.textContent = t;
  return s;
}

// Files VSMicro can show: C# forms and Blazor components.
function hasDesign(file) { return !!file && /\.(cs|razor)$/i.test(file); }

function mkButton(text, title, onClick, cls = 'iconbtn') {
  const b = document.createElement('button');
  b.className = cls;
  b.textContent = text;
  b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

// Edit > Undo and Redo. The code editor keeps its own history, which the page's own undo cannot reach.
window.ws.onEdit((what) => {
  const at = document.activeElement;
  const inText = at && at.matches('.monaco-editor .inputarea, .monaco-editor .native-edit-context');
  const editor = inText && monacoApi.editor.getEditors().find((e) => e.getDomNode().contains(at));
  if (editor) editor.trigger('menu', what);
  else document.execCommand(what);
});

window.EditorTab = EditorTab;
window.EditorDocs = { docs, hooks: docHooks, docPath, pathKey, isDirty, saveDoc, applyEdits, lookModel, languageFor, monaco: () => monacoApi };
window.loadMonaco = loadMonaco;
