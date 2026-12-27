// Every command with its shortcut, in one list: the keyboard, the command palette (F1) and the
// shortcuts list all read it.
'use strict';

const Commands = (() => {
  const list = []; // { id, title, keys: ['Ctrl+P'], where, run, group }

  // where: 'always' (a terminal has the keyboard too), 'app' (anywhere but a terminal or a dialog),
  // 'editor' (an editor tab has the keyboard), or 'shown' (listed only: the editor handles the key itself).
  function add(group, items) {
    for (const [id, title, keys, run, where = 'app', extra = {}] of items) list.push({ id, title, group, keys: [].concat(keys || []), where, run, ...extra });
  }

  // "Ctrl+Shift+F" against a key event. Ctrl is Cmd on a Mac. Letters are matched by what they type.
  function matches(combo, e) {
    const parts = combo.split('+');
    const key = parts.pop();
    if ((e.ctrlKey || e.metaKey) !== parts.includes('Ctrl') || e.shiftKey !== parts.includes('Shift') || e.altKey !== parts.includes('Alt')) return false;
    return e.key.toLowerCase() === key.toLowerCase() || (key === '/' && e.code === 'Slash');
  }

  const focus = () => {
    const a = document.activeElement;
    if (a && a.closest('.termhost')) return 'terminal';
    if (a && a.closest('.palette, .pip-picker')) return 'dialog';
    return a && a.closest('.editor-tab') ? 'editor' : 'app';
  };

  // The command a key event stands for, given what has the keyboard. null: leave the key alone.
  function find(e, place) {
    return list.find((c) => c.run && c.keys.some((k) => matches(k, e)) &&
      (c.where === 'always' || (c.where === 'app' && (place === 'app' || place === 'editor')) || (c.where === 'editor' && place === 'editor'))) || null;
  }

  function onKey(e) {
    const c = find(e, focus());
    if (!c || (c.when && !c.when())) return;
    e.preventDefault();
    e.stopPropagation();
    c.run();
  }

  return { list, add, matches, find, onKey };
})();

if (typeof module !== 'undefined') module.exports = Commands;
