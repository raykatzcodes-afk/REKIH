// Running C# tests from the editor (Alt+T the one at the cursor, Shift+Alt+T the file's), with pass or
// fail, the message and a click to the line, under the editor. src/tests.js does the running.
'use strict';

const CsTests = (() => {
  const MARK = /\[[^\]]*\b(\w*Fact|\w*Theory|Test|TestCase|TestCaseSource|TestMethod|DataTestMethod)\b/;

  // The tests in a file. symbols: csharp.js's outline of it; text: what it holds.
  // -> [{ cls: 'Ns.SlotTests', name: 'Adds', method: 'Ns.SlotTests.Adds', line, endLine }]
  function find(symbols, text) {
    const lines = text.split(/\r?\n/), out = [];
    const walk = (items, space, cls) => {
      for (const s of items || []) {
        const name = s.name.replace(/[<(].*/s, '');
        if (s.kind === 'namespace') walk(s.kids, space ? `${space}.${s.name}` : s.name, '');
        else if (s.kind === 'class' || s.kind === 'struct') walk(s.kids, space, cls ? `${cls}+${name}` : name);
        else if (s.kind === 'method' && cls && MARK.test(lines.slice(s.line - 1, s.at.line).join('\n'))) {
          const full = space ? `${space}.${cls}` : cls;
          out.push({ cls: full, name, method: `${full}.${name}`, line: s.line, endLine: s.endLine, at: s.at.line });
        }
      }
    };
    walk(symbols, '', '');
    return out;
  }

  // What to run: the test the line is in, or every test class of the file.
  function pick(tests, line) {
    const one = line && tests.find((t) => t.line <= line && line <= t.endLine);
    return one ? { method: one.method, title: one.name } : { classes: [...new Set(tests.map((t) => t.cls))] };
  }

  let last = null; // { file, what, title }, for running the same again
  let busy = false;

  async function run(tab, atCursor) {
    const file = tab.tab.file, model = tab.editor.getModel();
    const r = await CSharp.ask('symbols', file);
    if (r.error || r.cancelled) { tab.flash(r.error || 'Stopped.', null, 6000); return; }
    const tests = find(r.result, model.getValue());
    if (!tests.length) { tab.flash('There are no tests in this file.', last && { text: `Run ${last.title} again`, run: () => go(tab, last) }, 8000); return; }
    const what = pick(tests, atCursor && tab.editor.getPosition().lineNumber);
    await go(tab, { file, what, title: what.title || file.split(/[\\/]/).pop(), tests });
  }

  async function go(tab, it) {
    if (busy) { tab.flash('Tests are already running.'); return; }
    busy = true;
    try {
      const saved = await tab.saveForBuild();
      if (saved == null) return;
      last = it;
      tab.flash(`${saved}Running the tests…`, null, 4000);
      tab.panel.tests(`Testing ${it.title}…`, null, { stop: () => window.ws.tests.stop() });
      const r = await window.ws.tests.run(it.file, it.what);
      const again = () => go(tab, it);
      if (r.stopped) { tab.panel.tests(`Tests of ${it.title}`, [], { note: 'stopped', again }); return; }
      if (!r.ok && !(r.problems && r.problems.length)) { tab.panel.tests(`Tests of ${it.title}`, [], { note: 'did not run', info: r.error || r.output, again }); return; }
      if (!r.ok) { tab.showBuildErrors(r); return; }
      // A test that passed, or failed without a place, goes to its own line.
      for (const t of r.tests) {
        const own = it.tests.find((x) => x.method === t.method);
        if (!t.file && own) Object.assign(t, { file: it.file, line: own.at });
      }
      const n = (o) => r.tests.filter((t) => t.outcome === o).length;
      const note = [[n('failed'), 'failed'], [n('passed'), 'passed'], [n('skipped'), 'skipped']].filter(([c]) => c).map(([c, w]) => `${c} ${w}`).join(', ');
      tab.panel.tests(`Tests of ${it.title}`, r.tests, { note: note || 'none ran', info: r.tests.length ? '' : r.output || 'No tests were found.', again });
      tab.flash(`Tests: ${note || 'none ran'}`, null, 5000);
      if (window.logEvent) window.logEvent(`Ran the tests of ${it.title}: ${note || 'none ran'}.`);
    } finally { busy = false; }
  }

  return { find, pick, run };
})();

if (typeof module !== 'undefined') module.exports = CsTests;
else {
  window.CsTests = CsTests;
  EditorTab.setups.push((tab, monaco) => {
    const when = 'editorTextFocus && editorLangId == csharp';
    const add = (id, label, keys, order, run) => tab.editor.addAction({ id, label, keybindings: [keys], precondition: when, contextMenuGroupId: '1_tests', contextMenuOrder: order, run });
    add('rekih.test', 'Run Test at Cursor', monaco.KeyMod.Alt | monaco.KeyCode.KeyT, 1, () => CsTests.run(tab, true));
    add('rekih.tests', 'Run Tests in File', monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyT, 2, () => CsTests.run(tab, false));
  });
}
