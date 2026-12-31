// The shortcuts list (Shift+F1): every command with a key, from the one table the keyboard itself uses, plus
// the keys that belong to the editor, terminals and file lists.
'use strict';

const Shortcuts = {
  // Keys that are not commands of their own.
  more: [
    ['Editor', [
      ['Undo / redo', 'Ctrl+Z', 'Ctrl+Y', 'Ctrl+Shift+Z'], ['Find / replace in the file', 'Ctrl+F', 'Ctrl+H'],
      ['Completions', 'Ctrl+Space'], ['Parameter hints', 'Ctrl+Shift+Space'], ['Peek definition', 'Alt+F12'],
      ['Duplicate the line or selection', 'Ctrl+D'], ['Select the next match too', 'Alt+J'], ['Another cursor above / below', 'Ctrl+Alt+ArrowUp', 'Ctrl+Alt+ArrowDown'],
      ['Move line up / down', 'Alt+ArrowUp', 'Alt+ArrowDown'], ['Copy line up / down', 'Shift+Alt+ArrowUp', 'Shift+Alt+ArrowDown'],
      ['Delete line', 'Ctrl+Shift+K'], ['Comment or uncomment', 'Ctrl+/'], ['Next / previous problem in the file', 'F8', 'Shift+F8'],
      ['Fold / unfold', 'Ctrl+Shift+[', 'Ctrl+Shift+]'], ['Jump to the matching bracket', 'Ctrl+Shift+\\'],
    ]],
    ['File lists', [['Rename', 'F2'], ['Delete', 'Delete'], ['Open', 'Enter'], ['Open / close a folder', 'ArrowRight', 'ArrowLeft']]],
    ['Terminals', [['Copy the selected text', 'Ctrl+C'], ['Paste', 'Ctrl+V']]],
  ],

  // How a key is written for people. Ctrl is Cmd on a Mac.
  label: (key, mac) => key.replace(/Arrow(Left|Right|Up|Down)/, '$1').replace('Ctrl', mac ? 'Cmd' : 'Ctrl'),

  // -> [{ name, rows: [{ title, keys }] }], only rows with every word of the query in them.
  groups(commands, query = '', mac = false) {
    const all = new Map();
    const add = (name, title, keys) => { if (!all.has(name)) all.set(name, []); all.get(name).push({ title, keys: keys.map((k) => Shortcuts.label(k, mac)) }); };
    for (const c of commands) if (c.keys.length) add(c.group, c.title.replace(/…$/, ''), c.keys);
    for (const [name, rows] of Shortcuts.more) for (const [title, ...keys] of rows) add(name, title, keys);
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const has = (name, r) => { const t = `${name} ${r.title} ${r.keys.join(' ')}`.toLowerCase(); return words.every((w) => t.includes(w)); };
    return [...all].map(([name, rows]) => ({ name, rows: rows.filter((r) => has(name, r)) })).filter((g) => g.rows.length);
  },

  open() {
    if (document.querySelector('.keys-panel')) return;
    const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
    const back = document.activeElement;
    const sheet = make('div', 'pip-picker');
    const panel = make('div', 'pip-panel keys-panel');
    const close = () => { sheet.remove(); if (back && back.isConnected) back.focus(); };
    const head = make('div', 'pip-panel-head', 'Shortcuts');
    head.append(mkButton('×', 'Close (Esc)', close));
    const find = make('input', 'keys-find');
    find.placeholder = 'Search by name or key';
    find.spellcheck = false;
    const body = make('div', 'pip-panel-body keys-body');
    const draw = () => {
      const groups = Shortcuts.groups(Commands.list, find.value, window.ws.platform === 'darwin');
      const columns = make('div', 'keys-columns');
      columns.append(...groups.map((g) => {
        const box = make('section');
        box.append(make('h4', '', g.name));
        for (const r of g.rows) {
          const row = make('div', 'keys-row');
          const keys = make('span');
          r.keys.forEach((k) => keys.append(make('kbd', '', k)));
          row.append(make('span', '', r.title), keys);
          box.append(row);
        }
        return box;
      }));
      body.replaceChildren(columns);
      if (!groups.length) body.append(make('div', '', 'No shortcut matches.'));
    };
    find.addEventListener('input', draw);
    draw();
    panel.append(head, find, body);
    sheet.append(panel);
    sheet.addEventListener('pointerdown', (e) => { if (e.target === sheet) close(); });
    sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    document.body.append(sheet);
    find.focus();
  },
};

if (typeof module !== 'undefined') module.exports = Shortcuts;
