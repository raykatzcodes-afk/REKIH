// Applies changes that touch many files (rename, quick fixes, replace in files) after the preview.
// A file open in the editor is changed there, as one undo step, so its unsaved edits stay: it is saved
// if it had none, and left unsaved if it did. Other files are changed on disk (src/edits.js).
'use strict';

const Refactor = {
  // files: [{ file, edits }] -> rows for ResultsPanel.preview, from what the editor or the disk holds.
  async previewRows(files) {
    const { docs, docPath, isDirty } = window.EditorDocs;
    return Promise.all(files.map(async (f) => {
      const doc = docs.get(docPath(f.file));
      const text = doc ? doc.model.getValue() : ((await window.ws.files.read(f.file)).text || '').replace(/^\uFEFF/, '');
      return { file: f.file, rows: TextEdits.preview(text, f.edits), unsaved: !!(doc && isDirty(doc)) };
    }));
  },

  // -> { ok, error, files, unsaved: [names], undo() }. Nothing is changed unless every file can be.
  async apply(files) {
    const { docs, docPath, isDirty, saveDoc, applyEdits } = window.EditorDocs;
    const open = [], closed = [];
    for (const f of files) {
      const file = docPath(f.file), doc = docs.get(file);
      if (!doc) { closed.push(f); continue; }
      if (doc.conflict) return { ok: false, error: `Nothing was changed: ${file} also changed on disk. Choose Reload or Keep mine first.` };
      open.push({ file, doc, edits: f.edits, was: doc.model.getValue(), dirty: isDirty(doc) });
    }
    try { for (const o of open) o.after = TextEdits.apply(o.was, o.edits); } catch (err) { return { ok: false, error: `Nothing was changed: ${err.message}. Try again.` }; }
    let batch = null;
    if (closed.length) {
      batch = await window.ws.edits.apply(closed);
      if (!batch.ok) return batch;
    }
    const put = (o, from, to) => {
      const eol = o.doc.model.getEOL();
      applyEdits(o.doc, LineDiff.edits(from, to.replace(/\r?\n/g, eol)));
    };
    const unsaved = [], failed = [];
    for (const o of open) {
      put(o, o.doc.model.getValue(), o.after);
      if (o.dirty) { unsaved.push(o.file); continue; }
      const r = await saveDoc(o.file);
      if (!r.ok) failed.push(`${o.file}: ${r.error}`);
    }
    const undo = async () => {
      for (const o of open) if (docs.get(o.file) !== o.doc || o.doc.model.getValue() !== o.after) return { ok: false, error: `Not undone: ${o.file} has changed since.` };
      if (batch) { const r = await window.ws.edits.undo(batch.id); if (!r.ok) return r; }
      for (const o of open) { put(o, o.after, o.was); if (!o.dirty) await saveDoc(o.file); }
      return { ok: true };
    };
    return { ok: true, files: files.length, unsaved, failed, undo };
  },

  // Applies, then says what happened in the tab's status line, with an Undo button.
  async applyAndTell(tab, what, files) {
    const r = await Refactor.apply(files);
    if (!r.ok) { tab.flash(r.error, null, 8000); return r; }
    const names = r.unsaved.map((f) => f.split(/[\\/]/).pop());
    const note = r.failed.length ? ` Could not save ${r.failed[0]}` : names.length ? ` ${names.join(', ')} had unsaved edits, so save ${names.length === 1 ? 'it' : 'them'} yourself.` : '';
    if (window.logEvent) window.logEvent(`${what} in ${r.files} file(s).${note}`);
    tab.flash(`${what} in ${r.files} file${r.files === 1 ? '' : 's'}.${note}`, { text: 'Undo', run: async () => { const u = await r.undo(); tab.flash(u.ok ? 'Undone.' : u.error, null, 6000); } });
    return r;
  },
};

window.Refactor = Refactor;
