// What Find in files looks for, and the edits Replace in files makes from it. Works line by line.
// Pure functions: loaded by the page as a script, and by the main process and tests with require().
'use strict';

const TextMatch = (() => {
  // opts: { word, matchCase, regex }. Throws for a regular expression that is not one.
  function matcher(query, { word = false, matchCase = false, regex = false } = {}) {
    let src = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (word) src = `(?<![\\p{L}\\p{N}_])(?:${src})(?![\\p{L}\\p{N}_])`;
    try { return new RegExp(src, matchCase ? 'gu' : 'giu'); } catch (err) {
      throw new Error(`Not a valid regular expression: ${String(err.message).split(': ').pop()}`);
    }
  }

  // $1, $<name>, $& and $$ in a replacement, for a regular expression search.
  function expand(m, replacement) {
    return replacement.replace(/\$(\$|&|\d{1,2}|<([^>]+)>)/g, (all, what, name) => {
      if (what === '$') return '$';
      if (what === '&') return m[0];
      if (name) return m.groups && name in m.groups ? m.groups[name] || '' : all;
      return Number(what) < m.length && Number(what) > 0 ? m[Number(what)] || '' : all;
    });
  }

  // Edits (see textedits.js) replacing every match in `text`.
  function replaceEdits(text, query, replacement, opts = {}) {
    const re = matcher(query, opts);
    const out = [];
    text.split(/\r?\n/).forEach((line, n) => {
      for (const m of line.matchAll(re)) {
        if (!m[0]) continue;
        const newText = opts.regex ? expand(m, replacement) : replacement;
        if (newText !== m[0]) out.push({ line: n + 1, col: m.index + 1, endLine: n + 1, endCol: m.index + 1 + m[0].length, oldText: m[0], newText });
      }
    });
    return out;
  }

  // "*.cs, src/**, !*.Designer.cs": which files to look in. A name without a slash fits in any folder;
  // a folder's name takes in everything under it. Empty: every file.
  function fileFilter(patterns) {
    const yes = [], no = [];
    for (let p of String(patterns || '').split(',').map((s) => s.trim().replace(/\\/g, '/')).filter(Boolean)) {
      const list = p.startsWith('!') ? no : yes;
      p = p.replace(/^!/, '').replace(/^\.?\//, '').replace(/\/$/, '');
      if (!p) continue;
      const src = p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/|\*\*|\*|\?/g, (g) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' }[g]));
      list.push(new RegExp(`${p.includes('/') ? '^' : '(?:^|/)'}${src}(?:/.*)?$`, 'i'));
    }
    return (rel) => {
      const r = rel.replace(/\\/g, '/');
      return (!yes.length || yes.some((x) => x.test(r))) && !no.some((x) => x.test(r));
    };
  }

  return { matcher, replaceEdits, fileFilter };
})();

if (typeof module !== 'undefined') module.exports = TextMatch;
