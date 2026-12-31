// Comparing two versions of a file inside an editor tab. The right side is the open file itself, so it
// can be edited there; a deleted file or a staged version is shown read-only.
'use strict';

const DiffView = {
  // change: { file, from, kind, staged }
  async show(tab, change) {
    const { file, staged } = change;
    const name = file.split(/[\\/]/).pop();
    const gone = change.kind === 'deleted' && !staged;
    await tab.created;
    if (!staged && !gone) {
      await tab.open(file);
      if (tab.tab.file !== window.EditorDocs.docPath(file)) return; // not text: open() said why
    }
    const [then, index] = await Promise.all([window.ws.git.show(file, 'HEAD', change.from), staged ? window.ws.git.show(file, '') : null]);
    if (!then.root) { tab.flash('This file is not in a Git repository.'); return; }
    if (then.binary || (index && index.binary)) { tab.flash(`${name} is not a text file.`); return; }
    DiffView.close(tab);
    const { monaco } = tab, D = window.EditorDocs;
    const doc = !staged && !gone && D.docs.get(D.docPath(file));
    const lang = D.languageFor(monaco, file, then.text || '');
    const original = monaco.editor.createModel(then.text || '', lang);
    const modified = doc ? doc.model : monaco.editor.createModel((index && index.text) || '', lang);

    const el = document.createElement('div');
    el.className = 'diffview';
    const bar = document.createElement('div');
    bar.className = 'diff-bar';
    const box = document.createElement('div');
    box.className = 'diff-box';
    el.append(bar, box);
    tab.surface.append(el);
    const wide = localStorage.getItem('diffInline') !== '1';
    const ed = monaco.editor.createDiffEditor(box, {
      ...tab.editorOptions(), renderSideBySide: wide, readOnly: !doc, originalEditable: false, minimap: { enabled: false },
      hideUnchangedRegions: { enabled: true }, renderOverviewRuler: true, useInlineViewWhenSpaceIsLimited: true,
    });
    ed.setModel({ original, modified });
    const title = document.createElement('span');
    title.className = 'diff-title';
    title.textContent = `${name}: last commit → ${staged ? 'staged' : gone ? 'deleted' : 'now'}`;
    const flip = mkButton(wide ? 'Inline' : 'Side by side', 'Show the two versions beside each other or in one column', () => {
      const side = localStorage.getItem('diffInline') === '1';
      localStorage.setItem('diffInline', side ? '0' : '1');
      ed.updateOptions({ renderSideBySide: side });
      flip.textContent = side ? 'Inline' : 'Side by side';
    }, 'ghost small');
    bar.append(title, mkButton('↑', 'Previous change', () => ed.goToDiff('previous')), mkButton('↓', 'Next change', () => ed.goToDiff('next')), flip,
      mkButton('×', 'Close the comparison (Esc)', () => { DiffView.close(tab); if (tab.editor.getModel()) tab.editor.focus(); }));
    const right = ed.getModifiedEditor();
    if (doc) {
      right.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => tab.save());
      right.onDidFocusEditorText(() => { EditorTab.last = tab; });
    }
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      DiffView.close(tab);
      if (tab.editor.getModel()) tab.editor.focus();
    });
    tab.diff = {
      file, dispose() {
        const pos = doc && right.getPosition();
        ed.dispose(); original.dispose();
        if (!doc) modified.dispose();
        else if (pos && tab.editor.getModel() === doc.model) { tab.editor.setPosition(pos); tab.editor.revealPositionInCenterIfOutsideViewport(pos); }
        el.remove();
      },
    };
    right.focus();
  },

  close(tab) {
    if (!tab.diff) return;
    const d = tab.diff;
    tab.diff = null;
    d.dispose();
  },
};

window.DiffView = DiffView;
