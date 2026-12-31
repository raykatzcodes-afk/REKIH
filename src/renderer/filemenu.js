// New, rename and delete for the file trees (the Files drawer and the editor's list), and what they mean
// for files that are open: a renamed file stays open with its unsaved edits, a deleted one closes.
'use strict';

const FileOps = {
  onMoved: null, // (from, to) => {}: `to` is null for a deleted file

  base: (p) => p.split(/[\\/]/).pop(),
  dir: (p) => p.replace(/[\\/][^\\/]*$/, ''),
  tell(text) { if (FileOps.say) FileOps.say(text); },
  // The open files at a path: the file itself, or everything under a folder.
  openUnder(p) {
    const { docs, pathKey } = window.EditorDocs;
    const k = pathKey(p);
    return [...docs.keys()].filter((f) => { const x = pathKey(f); return x === k || (x.startsWith(k) && /[\\/]/.test(x[k.length])); });
  },
  async refreshTrees() { await Promise.all([...FileTree.all].map((t) => t.refresh())); },

  async create(tree, entry, folder) {
    const dir = !entry ? tree.root : entry.dir ? entry.path : FileOps.dir(entry.path);
    const name = await tree.askName(dir, folder ? 'Folder name' : 'File name');
    if (!name) return;
    const r = await window.ws.files.create(dir, name, folder);
    if (!r.ok) { FileOps.tell(r.error); return; }
    await FileOps.refreshTrees();
    await tree.reveal(r.path);
    if (!folder && FileOps.openFile) FileOps.openFile(r.path);
  },

  // New C# files: [kind, menu text, what the name box says].
  kinds: [['class', 'Class', 'Class name, e.g. Slot or Buffer<T>'], ['interface', 'Interface', 'Interface name, e.g. ISlot'], ['record', 'Record', 'Record name'],
    ['enum', 'Enum', 'Enum name'], ['test', 'xUnit test class', 'Test class name, e.g. SlotTests'], ['empty', 'Empty file', 'File name, e.g. notes.txt']],

  // Asks for the name, makes the file, shows it in the list and opens it with the cursor in the body.
  async createKind(tree, entry, kind) {
    const dir = !entry ? tree.root : entry.dir ? entry.path : FileOps.dir(entry.path);
    const name = await tree.askName(dir, FileOps.kinds.find(([k]) => k === kind)[2]);
    if (!name) return;
    const r = await (kind === 'empty' ? window.ws.files.create(dir, name, false, true) : window.ws.files.createCs(dir, kind, name));
    if (!r.ok) { FileOps.tell(r.error); return; }
    await FileOps.refreshTrees();
    await tree.reveal(r.path);
    if (FileOps.openFile) await FileOps.openFile(r.path, r.line && { line: r.line, col: r.col, len: 0 });
    if (r.note) FileOps.tell(r.note);
  },

  async askRename(tree, entry) {
    const name = await tree.askName(null, entry.name, entry);
    if (!name || name === entry.name) return;
    const to = entry.path.slice(0, -entry.name.length) + name;
    if (await FileOps.rename(entry.path, to) && !entry.dir) window.CSharp.fileRenamed(entry.path, to);
  },

  async rename(from, to) {
    const r = await window.ws.files.rename(from, to);
    if (!r.ok) { FileOps.tell(`Not renamed: ${r.error}`); return false; }
    for (const f of FileOps.openUnder(from)) {
      const next = to + f.slice(from.length);
      await EditorTab.moved(f, next);
      if (FileOps.onMoved) FileOps.onMoved(f, next);
    }
    if (window.logEvent) window.logEvent(`Renamed ${from} to ${to}.`);
    for (const t of FileTree.all) t.renamed(from, to);
    await FileOps.refreshTrees();
    return true;
  },

  async remove(entry) {
    const open = FileOps.openUnder(entry.path);
    const unsaved = open.filter((f) => window.EditorDocs.isDirty(window.EditorDocs.docs.get(f)));
    const bin = window.ws.platform === 'win32' ? 'the Recycle Bin' : 'the trash';
    if (!confirm(`Move ${entry.dir ? `the folder ${entry.name} and everything in it` : entry.name} to ${bin}?` + (unsaved.length ? `\n\nUnsaved edits in ${unsaved.map(FileOps.base).join(', ')} will be lost.` : ''))) return;
    const r = await window.ws.files.trash(entry.path);
    if (!r.ok) { FileOps.tell(`Not deleted: ${r.error}`); return; }
    for (const f of open) { EditorTab.gone(f); if (FileOps.onMoved) FileOps.onMoved(f, null); }
    if (window.logEvent) window.logEvent(`Moved ${entry.path} to ${bin}.`);
    await FileOps.refreshTrees();
  },

  // The menu part both trees share. entry null: the empty space below the files. ev: the right-click.
  items(tree, entry, ev) {
    return [
      ['New ▸', () => showMenu([['New'], ...FileOps.kinds.flatMap(([kind, text]) => [...(kind === 'empty' ? ['-'] : []), [text, () => FileOps.createKind(tree, entry, kind)]])], ev.clientX, ev.clientY),
        { title: 'A class, interface, record, enum, xUnit test class or empty file' }],
      ['New file…', () => FileOps.create(tree, entry, false)],
      ['New folder…', () => FileOps.create(tree, entry, true)],
      ...(entry ? [['Rename…', () => FileOps.askRename(tree, entry), { key: 'F2' }], ['Delete', () => FileOps.remove(entry), { key: 'Del' }]] : []),
    ];
  },
};

window.FileOps = FileOps;
