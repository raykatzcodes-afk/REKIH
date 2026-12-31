// The editor settings: what they are now, applying them to every editor, auto-save, and the dialog.
'use strict';

const Settings = {
  now: { fontSize: 13, tabSize: 'auto', wordWrap: false, minimap: true, formatOnSave: false, autoSave: 'off', csharp: true },

  async start() {
    window.ws.settings.onChange((s) => Settings.apply(s));
    const { hooks, docs, isDirty, saveDoc } = window.EditorDocs;
    const timers = new Map();
    const auto = async (file) => {
      const d = docs.get(file);
      if (!d || !isDirty(d) || d.conflict) return;
      const r = await saveDoc(file);
      if (!r.ok && r.error) FileOps.tell(`Not saved: ${r.error}`);
    };
    hooks.push({
      changed(file) {
        if (Settings.now.autoSave !== 'delay') return;
        clearTimeout(timers.get(file));
        timers.set(file, setTimeout(() => { timers.delete(file); if (Settings.now.autoSave === 'delay') auto(file); }, 1000));
      },
      closed(file) { clearTimeout(timers.get(file)); timers.delete(file); },
    });
    const all = () => { if (Settings.now.autoSave !== 'off') for (const f of docs.keys()) auto(f); };
    window.addEventListener('blur', all);
    EditorTab.setups.push((tab) => tab.editor.onDidBlurEditorWidget(() => { if (Settings.now.autoSave === 'focus') for (const f of tab.tab.files) auto(f); }));
    Settings.apply(await window.ws.settings.get());
  },

  // Monaco's options for these settings.
  options() {
    const s = Settings.now;
    return { fontSize: s.fontSize, wordWrap: s.wordWrap ? 'on' : 'off', minimap: { enabled: s.minimap } };
  },

  // The indent for a file that has none of its own yet; one that does keeps its own.
  indent(lang) {
    if (Settings.now.tabSize !== 'auto') return Settings.now.tabSize;
    return ['csharp', 'razor', 'java', 'python', 'kotlin', 'cpp', 'c', 'rust', 'go', 'powershell', 'php'].includes(lang) ? 4 : 2;
  },

  apply(s) {
    const was = Settings.now;
    Settings.now = s;
    for (const t of EditorTab.all) if (t.editor) t.editor.updateOptions(Settings.options());
    if (was.tabSize !== s.tabSize) for (const d of window.EditorDocs.docs.values()) d.model.detectIndentation(true, Settings.indent(d.model.getLanguageId()));
    if (was.csharp !== s.csharp) CSharp.setOn(s.csharp);
  },

  set(patch) { return window.ws.settings.set(patch); },

  open() {
    if (document.querySelector('.settings-panel')) return;
    const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
    const back = document.activeElement;
    const sheet = make('div', 'pip-picker');
    const panel = make('div', 'pip-panel model-panel settings-panel');
    const head = make('div', 'pip-panel-head', 'Settings');
    const close = () => { sheet.remove(); if (back && back.isConnected) back.focus(); };
    head.append(mkButton('×', 'Close (Esc)', close));
    const body = make('div', 'pip-panel-body settings-body');
    const s = Settings.now;
    const row = (label, note, input) => { const l = make('label', 'settings-row'); const t = make('span'); t.append(make('div', '', label), make('div', 'dim', note)); l.append(t, input); body.append(l); };
    const check = (key) => { const i = make('input'); i.type = 'checkbox'; i.checked = s[key]; i.addEventListener('change', () => Settings.set({ [key]: i.checked })); return i; };
    const select = (key, options) => {
      const i = make('select');
      for (const [v, text] of options) { const o = make('option', '', text); o.value = String(v); i.append(o); }
      i.value = String(s[key]);
      i.addEventListener('change', () => Settings.set({ [key]: options.find(([v]) => String(v) === i.value)[0] }));
      return i;
    };
    const size = make('input');
    size.type = 'number'; size.min = 8; size.max = 32; size.value = s.fontSize;
    size.addEventListener('change', async () => { const n = Math.round(Math.max(8, Math.min(32, Number(size.value) || 13))); size.value = n; Settings.set({ fontSize: n }); });
    row('Font size', 'The code editor’s, in pixels', size);
    row('Indent', 'For files with no indent of their own yet', select('tabSize', [['auto', 'By language'], [2, '2 spaces'], [4, '4 spaces'], [8, '8 spaces']]));
    row('Wrap long lines', 'Alt+Z', check('wordWrap'));
    row('Minimap', 'The small picture of the file at the right', check('minimap'));
    row('Format when saving', 'With Ctrl+S. C#, JavaScript, TypeScript, JSON, CSS and HTML', check('formatOnSave'));
    row('Save by itself', 'Never over a change on disk to the same lines', select('autoSave', [['off', 'Off'], ['delay', 'One second after typing'], ['focus', 'When you leave the editor']]));
    row('C# help', 'Errors, completions, rename and the rest. Runs a helper program while C# files are open', check('csharp'));
    panel.append(head, body);
    sheet.append(panel);
    sheet.addEventListener('pointerdown', (e) => { if (e.target === sheet) close(); });
    sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    document.body.append(sheet);
    size.focus();
  },
};

window.Settings = Settings;
Settings.start();
