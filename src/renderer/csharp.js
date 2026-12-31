// C# in the editor (.cs, and the C# in .razor): rename (F2), go to definition (F12), references
// (Shift+F12), implementations (Ctrl+F12), errors as you type, completions, hover, parameter hints,
// quick fixes (Ctrl+.) and formatting. The answers come from a Roslyn helper (src/csharp).
'use strict';

const CSharp = (() => {
  const LANGS = ['csharp', 'razor'];
  const isCs = (file) => /\.(cs|razor)$/i.test(file || '');
  const D = () => window.EditorDocs;
  const pending = new Set(); // files whose text the helper does not have yet
  const states = new Map(); // solution or project -> what the helper says about it
  const results = new Map(); // solution or project -> { items, needsRestore, error }
  const targetOf = new Map(); // file -> its solution or project
  const watchers = new Set(); // told when the problems change

  const fileOf = (model) => { for (const [f, d] of D().docs) if (d.model === model) return f; return null; };
  const posOf = (p) => ({ line: p.lineNumber, col: p.column });
  const rangeOf = (r) => ({ startLineNumber: r.line, startColumn: r.col, endLineNumber: r.endLine, endColumn: r.endCol });

  function sendText() {
    for (const f of pending) { const d = D().docs.get(f); if (d) window.ws.csharp.text(f, d.model.getValue()); }
    pending.clear();
  }

  let on = true; // Settings > C# help
  async function ask(method, file, params = {}, key) {
    if (!on) return { error: 'C# help is turned off in the settings (Ctrl+,).' };
    sendText();
    const r = await window.ws.csharp.ask(method, { file, ...params }, key);
    if (r.target) targetOf.set(file, r.target);
    return r;
  }

  // ---------- errors and warnings ----------

  let timer = null;
  const due = new Set();
  function checkSoon(file, ms = 700) {
    if (!on) return;
    due.add(file);
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const files = [...due].filter((f) => D().docs.has(f));
      due.clear();
      const done = new Set();
      for (const f of files) {
        if (targetOf.has(f) && done.has(targetOf.get(f))) continue;
        const r = await ask('diagnostics', f, {}, 'diagnostics');
        if (r.cancelled) continue;
        const target = r.target || targetOf.get(f) || f;
        done.add(target);
        results.set(target, r.error ? { items: [], error: r.error } : r.result);
        mark();
      }
    }, ms);
  }

  // Squiggles in the open files, then everyone who shows problems.
  function mark() {
    const monaco = D().monaco();
    if (!monaco) return;
    const byFile = new Map();
    for (const r of results.values()) for (const i of r.items) if (i.file) { const k = D().pathKey(i.file); byFile.set(k, (byFile.get(k) || []).concat(i)); }
    for (const [file, d] of D().docs) {
      if (!isCs(file)) continue;
      monaco.editor.setModelMarkers(d.model, 'csharp', (byFile.get(D().pathKey(file)) || []).map((i) => ({
        ...rangeOf(i), message: i.text, code: i.id, source: 'C#',
        severity: i.severity === 'error' ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
      })));
    }
    for (const w of watchers) w();
  }

  // ---------- commands ----------

  const at = (tab) => ({ file: tab.tab.file, ...posOf(tab.editor.getPosition()) });

  async function places(tab, method, empty) {
    const { file, ...p } = at(tab);
    tab.flash('Looking…', null, 60000);
    const r = await ask(method, file, p);
    tab.flash('', null, 1);
    if (r.error || r.cancelled) { tab.flash(r.error || 'Stopped.', null, 5000); return null; }
    if (!r.result.places.length) { tab.flash(r.result.outside ? `${r.result.name} is in ${r.result.outside}, which has no source here.` : empty, null, 5000); return null; }
    return r.result;
  }

  async function definition(tab, method = 'definition') {
    const r = await places(tab, method, method === 'definition' ? 'No definition found.' : 'Nothing implements or overrides this.');
    if (!r) return;
    // A partial type (a form and its .Designer.cs) goes to its hand-written file, which comes first.
    if (method === 'definition' || r.places.length === 1) tab.openAt(r.places[0].file, r.places[0]);
    else tab.panel.places(`Implementations of ${r.name}`, r.places);
  }

  async function references(tab) {
    const r = await places(tab, 'references', 'No references found.');
    if (r) tab.panel.places(`References to ${r.name}`, r.places);
  }

  const tabOf = (model) => [...EditorTab.all].find((t) => t === EditorTab.last && t.editor && t.editor.getModel() === model)
    || [...EditorTab.all].find((t) => t.editor && t.editor.getModel() === model);

  async function rename(tab, file, pos, name) {
    tab.flash(`Working out the rename to ${name}…`, null, 60000);
    const r = await ask('rename', file, { ...posOf(pos), name });
    if (r.error || r.cancelled) { tab.flash(r.error || 'Stopped.', null, 8000); return; }
    tab.flash('', null, 1);
    const { result } = r;
    const notes = result.clashes.map((c) => `This would cause an error${c.file ? ` in ${c.file.split(/[\\/]/).pop()}:${c.line}` : ''}: ${c.message}`);
    if (result.missed) notes.push(`${result.missed} use${result.missed === 1 ? '' : 's'} in generated code could not be traced to a place in your files. Build afterwards to check.`);
    const base = (f) => f.split(/[\\/]/).pop();
    const picked = await tab.panel.preview(`Rename ${result.from} to ${result.to}`, await Refactor.previewRows(result.files), {
      apply: 'Rename', notes,
      extra: result.fileRename && window.FileOps ? { label: `Also rename the file ${base(result.fileRename.from)} to ${base(result.fileRename.to)}` } : null,
    });
    if (!picked) { tab.flash('Nothing was renamed.'); return; }
    const done = await Refactor.applyAndTell(tab, `Renamed ${result.from} to ${result.to}`, result.files);
    if (done.ok && picked.extra) await window.FileOps.rename(result.fileRename.from, result.fileRename.to);
  }

  // A .cs file was renamed: a type in it that had the file's name can go along, with the usual preview.
  async function fileRenamed(from, to) {
    const name = (f) => f.split(/[\\/]/).pop().replace(/\.cs$/i, '');
    const was = name(from), now = name(to), word = /^[\p{L}_][\p{L}\p{N}_]*$/u;
    const tab = EditorTab.last;
    if (!on || !tab || !/\.cs$/i.test(from) || !/\.cs$/i.test(to) || was === now || !word.test(was) || !word.test(now)) return;
    const types = (items) => (items || []).flatMap((s) => (s.kind === 'namespace' ? types(s.kids) : ['class', 'struct', 'interface', 'enum'].includes(s.kind) ? [s] : []));
    const find = async () => { const r = await ask('symbols', to); return r.error || r.cancelled ? [] : types(r.result); };
    // The helper needs a moment to see the file under its new name.
    let all = [];
    for (let i = 0; i < 20 && !all.length; i++) { if (i) await new Promise((r) => setTimeout(r, 500)); all = await find(); }
    const bare = (s) => s.name.replace(/<.*/s, '');
    if (!all.some((s) => bare(s) === was) || all.some((s) => bare(s) === now)) return;
    tab.flash(`The file is now ${now}.cs; ${was} in it keeps its name.`, {
      text: `Rename ${was} to ${now} too`,
      run: async () => {
        const s = (await find()).find((x) => bare(x) === was);
        if (!s) { tab.flash(`${was} is no longer in ${now}.cs.`); return; }
        if (tab.tab.file !== to) await tab.openAt(to, s.at);
        rename(tab, to, { lineNumber: s.at.line, column: s.at.col }, now);
      },
    }, 20000);
  }

  // range: the selection a refactoring is for; without it, a fix for the error at the cursor.
  async function fix(tab, title, range) {
    const { file, ...p } = at(tab);
    const r = await ask('action', file, { ...p, ...range, title });
    if (r.error || r.cancelled) { tab.flash(r.error || 'Stopped.', null, 6000); return; }
    const files = r.result.files;
    // A change to this file alone shows itself; one that reaches further is shown first.
    if (files.length === 1 && D().docPath(files[0].file) === file) {
      const doc = D().docs.get(file);
      let list;
      try { list = TextEdits.locate(doc.model.getValue(), files[0].edits); } catch (err) { tab.flash(`Not changed: ${err.message}.`); return; }
      doc.model.pushStackElement();
      tab.editor.executeEdits('quick-fix', list.map((e) => ({ range: spanOf(doc.model, e), text: e.text, forceMoveMarkers: true })));
      doc.model.pushStackElement();
      return;
    }
    if (await tab.panel.preview(title, await Refactor.previewRows(files), { apply: 'Apply' })) await Refactor.applyAndTell(tab, title, files);
  }

  async function usings(tab) {
    const file = tab.tab.file, model = tab.editor.getModel(), version = model.getVersionId();
    tab.flash('Looking at the usings…', null, 60000);
    const r = await ask('usings', file, { line: 1, col: 1 });
    if (r.error || r.cancelled) { tab.flash(r.error || 'Stopped.', null, 8000); return; }
    if (!r.result || !r.result.edits.length) { tab.flash('The usings are tidy already.'); return; }
    if (model !== tab.editor.getModel() || version !== model.getVersionId()) { tab.flash('Not changed: the file was edited meanwhile. Try again.'); return; }
    model.pushStackElement();
    tab.editor.executeEdits('usings', r.result.edits.map((e) => ({ range: rangeOf(e), text: e.newText })));
    model.pushStackElement();
    const n = r.result.removed;
    tab.flash(n ? `Removed ${n} unused using${n === 1 ? '' : 's'}.` : 'Sorted the usings.');
  }

  const rangeAt = (r) => ({ line: r.startLineNumber, col: r.startColumn, endLine: r.endLineNumber, endCol: r.endColumn });
  const spanOf = (model, e) => {
    const a = model.getPositionAt(e.start), b = model.getPositionAt(e.end);
    return { startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column };
  };

  // ---------- what Monaco asks for ----------

  let registered = false;
  function register(monaco) {
    if (registered) return;
    registered = true;
    const K = monaco.languages.CompletionItemKind;
    const kinds = { method: K.Method, extensionmethod: K.Method, property: K.Property, field: K.Field, event: K.Event, class: K.Class, structure: K.Struct,
      interface: K.Interface, enum: K.Enum, enummember: K.EnumMember, delegate: K.Function, namespace: K.Module, keyword: K.Keyword, local: K.Variable,
      parameter: K.Variable, rangevariable: K.Variable, constant: K.Constant, snippet: K.Snippet, typeparameter: K.TypeParameter, operator: K.Operator };
    const S = monaco.languages.SymbolKind;
    const symbols = { namespace: S.Namespace, class: S.Class, struct: S.Struct, interface: S.Interface, enum: S.Enum, enummember: S.EnumMember,
      method: S.Method, constructor: S.Constructor, property: S.Property, field: S.Field, event: S.Event, constant: S.Constant };
    // An answer for a model that changed or went away meanwhile is dropped.
    const quiet = async (model, token, method, params, key) => {
      const file = fileOf(model);
      if (!file) return null;
      const r = await ask(method, file, params, key);
      return r.error || r.cancelled || token.isCancellationRequested || model.isDisposed() ? null : r.result;
    };

    monaco.languages.registerCompletionItemProvider(LANGS, {
      triggerCharacters: ['.', ' ', '(', '<', '[', '#', ':', '~', '>', '"'],
      async provideCompletionItems(model, pos, ctx, token) {
        const typed = ctx.triggerKind === monaco.languages.CompletionTriggerKind.TriggerCharacter ? ctx.triggerCharacter : null;
        const r = await quiet(model, token, 'completion', { ...posOf(pos), trigger: typed }, 'completion');
        // An answer that comes after more typing still counts: the editor filters it by what is there now.
        if (!r) return { suggestions: [] };
        const range = { startLineNumber: pos.lineNumber, endLineNumber: pos.lineNumber, startColumn: Math.max(1, pos.column - r.back), endColumn: pos.column + r.ahead };
        const named = new Set(r.items.filter((i) => i.kind === 'keyword').map((i) => i.label));
        const line = model.getLineContent(pos.lineNumber).slice(0, range.startColumn - 1);
        const extra = model.getLanguageId() !== 'csharp' || typed ? [] : Snippets.extra(r.items, line, model.getValue(), model.getLineContent(pos.lineNumber).slice(line.length, pos.column - 1)).map((s) => ({
          label: { label: s.label, description: s.detail }, kind: K.Snippet, insertText: s.insert, filterText: s.label, sortText: Snippets.before(s.label), range,
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
        }));
        return {
          incomplete: r.more,
          suggestions: extra.concat(r.items.map((i) => {
            const text = i.insert ?? (i.label || '');
            const s = { label: i.detail ? { label: i.label, description: i.detail } : i.label, kind: kinds[i.kind] ?? K.Text, insertText: text, filterText: i.filter ?? i.label, sortText: i.kind === 'snippet' && named.has(i.label) ? Snippets.before(i.label) : i.sort, preselect: !!i.preselect, range, index: i.i, at: posOf(pos) };
            const e = i.edit;
            if (e && e.line === pos.lineNumber && e.endLine === pos.lineNumber && e.col <= pos.column) {
              s.range = rangeOf(e);
              s.filterText = model.getValueInRange(s.range) + (i.filter ?? i.label);
            }
            if (i.caret != null && i.caret < text.length) {
              const esc = (t) => t.replace(/[\\$}]/g, '\\$&');
              s.insertText = esc(text.slice(0, i.caret)) + '$0' + esc(text.slice(i.caret));
              s.insertTextRules = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;
            }
            // Roslyn has indented the lines already; the editor would do it a second time.
            if (text.includes('\n')) s.insertTextRules = (s.insertTextRules || 0) | monaco.languages.CompletionItemInsertTextRule.KeepWhitespace;
            return s;
          })),
        };
      },
      async resolveCompletionItem(item, token) {
        if (item.index == null) return item; // one of our own snippets
        const model = EditorTab.last && EditorTab.last.editor && EditorTab.last.editor.getModel();
        const r = model && await quiet(model, token, 'completionDetail', { ...item.at, item: item.index });
        return r ? { ...item, detail: r.detail, documentation: r.doc || undefined } : item;
      },
    });

    monaco.languages.registerHoverProvider(LANGS, {
      async provideHover(model, pos, token) {
        const r = await quiet(model, token, 'hover', posOf(pos), 'hover');
        if (!r || !r.parts.length) return null;
        const plain = (t) => t.replace(/\r/g, '').replace(/[\\`*_{}[\]<>#|~]/g, '\\$&').replace(/\n/g, '  \n');
        return { range: r.range ? rangeOf(r.range) : undefined, contents: r.parts.map((p) => ({ value: p.code ? '```csharp\n' + p.text + '\n```' : plain(p.text) })) };
      },
    });

    monaco.languages.registerSignatureHelpProvider(LANGS, {
      signatureHelpTriggerCharacters: ['(', ',', '['], signatureHelpRetriggerCharacters: [')', ']'],
      async provideSignatureHelp(model, pos, token, ctx) {
        const r = await quiet(model, token, 'signature', posOf(pos), 'signature');
        if (!r) return null;
        // While typing on in the same call, keep the overload picked with the arrow keys.
        const kept = ctx.isRetrigger && ctx.activeSignatureHelp && ctx.activeSignatureHelp.signatures.length === r.signatures.length && r.arg > 0;
        return {
          value: {
            activeSignature: kept ? ctx.activeSignatureHelp.activeSignature : r.active, activeParameter: r.arg,
            signatures: r.signatures.map((s) => {
              let label = s.head + s.open;
              const parameters = s.args.map((a, i) => { if (i) label += ', '; const from = label.length; label += a.text; return { label: [from, label.length], documentation: a.doc || undefined }; });
              return { label: label + s.close, parameters, documentation: s.doc || undefined, activeParameter: s.isParams ? Math.min(r.arg, s.args.length - 1) : r.arg };
            }),
          },
          dispose() {},
        };
      },
    });

    monaco.languages.registerDefinitionProvider(LANGS, {
      async provideDefinition(model, pos, token) {
        const r = await quiet(model, token, 'definition', posOf(pos), 'link');
        const p = r && r.places[0];
        if (!p || !await D().lookModel(p.file)) return null;
        return { uri: monaco.Uri.file(p.file), range: rangeOf(p) };
      },
    });
    // Ctrl+click into another file opens it in the same editor tab.
    monaco.editor.registerEditorOpener({
      openCodeEditor(source, uri, where) {
        const tab = [...EditorTab.all].find((t) => t.editor === source);
        if (!tab || uri.scheme !== 'file') return false;
        const w = where || { lineNumber: 1, column: 1 };
        tab.openAt(uri.fsPath, { line: w.startLineNumber || w.lineNumber, col: w.startColumn || w.column, endLine: w.endLineNumber, endCol: w.endColumn });
        return true;
      },
    });

    monaco.languages.registerRenameProvider(LANGS, {
      async resolveRenameLocation(model, pos, token) {
        const file = fileOf(model);
        const word = model.getWordAtPosition(pos);
        const range = word ? { startLineNumber: pos.lineNumber, endLineNumber: pos.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn } : { startLineNumber: pos.lineNumber, endLineNumber: pos.lineNumber, startColumn: pos.column, endColumn: pos.column };
        const r = await ask('prepareRename', file, posOf(pos));
        if (r.error || !word) return { range, text: '', rejectReason: r.error || 'Put the cursor on a name to rename it.' };
        return { range, text: r.result.name };
      },
      // Monaco's own box asks for the new name; what follows (preview, files not open) is ours.
      provideRenameEdits(model, pos, name) {
        const tab = tabOf(model), file = fileOf(model);
        if (tab && file) setTimeout(() => rename(tab, file, pos, name));
        return { edits: [] };
      },
    });

    monaco.languages.registerDocumentSymbolProvider('csharp', {
      displayName: 'C#',
      async provideDocumentSymbols(model, token) {
        const r = await quiet(model, token, 'symbols', {});
        const one = (s) => ({ name: s.name, detail: '', kind: symbols[s.kind] ?? S.Variable, tags: [], range: rangeOf(s), selectionRange: rangeOf(s.at), children: (s.kids || []).map(one) });
        return (r || []).map(one);
      },
    });

    monaco.languages.registerDocumentFormattingEditProvider('csharp', {
      displayName: 'C#',
      async provideDocumentFormattingEdits(model, options, token) {
        const r = await quiet(model, token, 'format', { line: 1, col: 1 });
        return r ? r.edits.map((e) => ({ range: rangeOf(e), text: e.newText })) : [];
      },
    });

    monaco.editor.registerCommand('rekih.csharp.fix', (_a, title, range) => { if (EditorTab.last) fix(EditorTab.last, title, range); });
    monaco.languages.registerCodeActionProvider('csharp', {
      async provideCodeActions(model, range, ctx, token) {
        // Refactorings only when asked for (Ctrl+.): the light bulb would have them looked up at every step.
        const asked = ctx.trigger === monaco.languages.CodeActionTriggerType.Invoke;
        if (!ctx.markers.length && !asked) return { actions: [], dispose() {} };
        const where = asked ? rangeAt(range) : null;
        const r = await quiet(model, token, 'actions', where || { line: range.startLineNumber, col: range.startColumn }, 'actions');
        return { actions: (r || []).map((title) => ({ title, kind: 'quickfix', diagnostics: ctx.markers, command: { id: 'rekih.csharp.fix', title, arguments: [title, where] } })), dispose() {} };
      },
    }, { providedCodeActionKinds: ['quickfix'] });
  }

  // ---------- wiring ----------

  function start() {
    D().hooks.push({
      opened(file) { if (isCs(file)) { pending.add(file); checkSoon(file, 100); } },
      changed(file) { if (isCs(file)) { pending.add(file); checkSoon(file); } },
      saved(file) { if (isCs(file) || /\.(csproj|props|targets|slnx?|editorconfig)$/i.test(file)) for (const f of D().docs.keys()) if (isCs(f)) { checkSoon(f, 300); } },
      closed(file) { if (isCs(file)) { pending.delete(file); window.ws.csharp.text(file, null); } },
    });
    window.ws.csharp.onState((target, state) => {
      const was = states.get(target);
      states.set(target, state);
      if (was && was.loading && !state.loading) for (const f of D().docs.keys()) if (isCs(f) && (!targetOf.has(f) || targetOf.get(f) === target)) checkSoon(f, 100);
      EditorTab.refreshAll();
      for (const w of watchers) w();
    });
    EditorTab.setups.push((tab, monaco) => {
      register(monaco);
      const when = 'editorTextFocus && (editorLangId == csharp || editorLangId == razor)';
      const add = (id, label, keys, run) => tab.editor.addAction({ id, label, keybindings: [keys], precondition: when, contextMenuGroupId: 'navigation', run: () => run(tab) });
      add('rekih.definition', 'Go to Definition', monaco.KeyCode.F12, (t) => definition(t));
      add('rekih.references', 'Find All References', monaco.KeyMod.Shift | monaco.KeyCode.F12, references);
      add('rekih.implementations', 'Go to Implementations', monaco.KeyMod.CtrlCmd | monaco.KeyCode.F12, (t) => definition(t, 'implementations'));
    });
    EditorTab.statusParts.push((tab) => {
      const file = tab.tab.file;
      if (!isCs(file)) return null;
      const target = targetOf.get(file) || [...states.keys()].pop();
      const st = states.get(target);
      if (st && st.loading) return 'C#: loading the project…';
      const r = results.get(targetOf.get(file) || file);
      if (r && r.error) return { text: 'C#: not available', title: r.error, cls: 'warning', run: () => window.Problems && window.Problems.toggle(tab) };
      return null;
    });
  }

  function setOn(v) {
    on = v;
    results.clear(); states.clear(); targetOf.clear();
    if (!on) window.ws.csharp.stop();
    else for (const f of D().docs.keys()) if (isCs(f)) { pending.add(f); checkSoon(f, 100); }
    mark();
  }

  // Everything known, for the Problems panel.
  const problems = () => ({ items: [...results.values()].flatMap((r) => r.items), needsRestore: [...results.values()].some((r) => r.needsRestore), error: [...results.values()].map((r) => r.error).find(Boolean),
    loading: [...states.values()].some((s) => s.loading) });

  return { start, setOn, ask, fileRenamed, usings, definition, references, problems, checkSoon, isCs, onProblems: (f) => watchers.add(f) };
})();

window.CSharp = CSharp;
CSharp.start();
