// The Problems panel (Ctrl+Shift+M): every C# error and warning of the project, and what Monaco finds in
// the open files of other languages (JavaScript, TypeScript, JSON, CSS). A click goes to the line.
'use strict';

const Problems = {
  // -> { items, info, restore }: everything known now, errors first.
  collect() {
    const cs = CSharp.problems();
    const items = cs.items.slice();
    const monaco = window.EditorDocs.monaco();
    if (monaco) {
      for (const [file, d] of window.EditorDocs.docs) {
        for (const m of monaco.editor.getModelMarkers({ resource: d.model.uri })) {
          if (m.owner === 'csharp' || m.severity < monaco.MarkerSeverity.Warning) continue;
          items.push({ severity: m.severity === monaco.MarkerSeverity.Error ? 'error' : 'warning', id: String((m.code && m.code.value) || m.code || ''), text: m.message,
            file, line: m.startLineNumber, col: m.startColumn, endLine: m.endLineNumber, endCol: m.endColumn });
        }
      }
    }
    items.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1) || String(a.file).localeCompare(String(b.file)) || a.line - b.line || a.col - b.col);
    const info = cs.needsRestore ? 'This project’s packages have not been restored yet, so its C# cannot be checked.'
      : cs.error && !items.length ? cs.error : cs.loading && !items.length ? 'Loading the C# project…' : '';
    return { items, info, restore: cs.needsRestore };
  },

  toggle(tab) {
    if (!tab) return;
    if (tab.panel.mode === 'problems') tab.panel.close();
    else Problems.show(tab);
  },

  show(tab) {
    const { items, info, restore } = Problems.collect();
    tab.panel.problems(items, info, restore ? [['Restore packages', 'Runs dotnet restore on this project', async () => {
      tab.flash('Restoring packages…', null, 120000);
      const r = await window.ws.csharp.restore(tab.tab.file);
      tab.flash(r.ok ? 'Packages restored.' : `Not restored: ${r.error}`, null, 8000);
      CSharp.checkSoon(tab.tab.file, 100);
    }]] : []);
  },

  // F8 and Shift+F8 (Monaco's own keys) stay inside a file; this goes on to the next file with an error.
  next(tab, by = 1) {
    const items = Problems.collect().items.filter((i) => i.file).sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col);
    if (!items.length) { tab.flash('No problems found.'); return; }
    const pos = tab.editor && tab.editor.getPosition();
    const here = tab.tab.file && pos ? { file: tab.tab.file, line: pos.lineNumber, col: pos.column } : { file: '', line: 0, col: 0 };
    const p = nextPlace(items, here, by);
    tab.openAt(p.file, p);
    tab.flash(p.text, null, 6000);
  },

  start() {
    let timer = null;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        for (const t of EditorTab.all) { if (t.panel.mode === 'problems') Problems.show(t); t.renderStatus(); }
      }, 100);
    };
    CSharp.onProblems(refresh);
    let hooked = false;
    EditorTab.setups.push((tab, monaco) => {
      if (!hooked) { hooked = true; monaco.editor.onDidChangeMarkers(refresh); }
    });
    EditorTab.statusParts.push((tab) => {
      const { items, info } = Problems.collect();
      const e = items.filter((i) => i.severity === 'error').length, w = items.length - e;
      if (!items.length && !info) return null;
      return { text: items.length ? `✖ ${e}  ▲ ${w}` : '▲ C#', title: info || 'Show the problems (Ctrl+Shift+M)', cls: e ? 'error' : 'warning', run: () => Problems.toggle(tab) };
    });
  },
};

// The place after (or before) `here` in a sorted list, going round at the end.
function nextPlace(items, here, by) {
  const after = (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col;
  if (by > 0) return items.find((i) => after(i, here) > 0) || items[0];
  return [...items].reverse().find((i) => after(i, here) < 0) || items[items.length - 1];
}

if (typeof module !== 'undefined') module.exports = { nextPlace };
else { window.Problems = Problems; Problems.start(); }
