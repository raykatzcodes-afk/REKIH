// Edits by line and column, as renames, quick fixes and replace in files give them:
// { line, col, endLine, endCol, oldText, newText }, all starting at 1. Each edit says what text it
// replaces, so edits worked out from an older version of a file are refused, never misplaced.
// Pure functions: loaded by the page as a script, and by the main process and tests with require().
'use strict';

const TextEdits = (() => {
  const sameLines = (a, b) => a === b || a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');

  // Offsets of an edit list in `text`, first to last: [{ start, end, text }]. Throws when the text at
  // an edit is not what the edit expects, or two edits overlap.
  function locate(text, edits) {
    const starts = [0];
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
    const at = (line, col) => {
      if (line < 1 || line > starts.length) throw new Error('the file has changed');
      return starts[line - 1] + col - 1;
    };
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const out = edits.map((e) => {
      const start = at(e.line, e.col), end = at(e.endLine, e.endCol);
      if (e.oldText != null && !sameLines(text.slice(start, end), e.oldText)) throw new Error('the file has changed');
      return { start, end, text: e.newText.replace(/\r?\n/g, eol) };
    }).sort((a, b) => a.start - b.start || a.end - b.end);
    for (let i = 1; i < out.length; i++) if (out[i].start < out[i - 1].end) throw new Error('two changes overlap');
    return out;
  }

  function apply(text, edits) {
    let out = '', pos = 0;
    for (const e of locate(text, edits)) { out += text.slice(pos, e.start) + e.text; pos = e.end; }
    return out + text.slice(pos);
  }

  // For a preview: each changed line before and after, [{ line, before, after }]. Edits on one line
  // make one row; an edit over several lines shows its first line and says how many.
  function preview(text, edits) {
    const lines = text.split(/\r?\n/);
    const rows = [];
    for (const e of edits.slice().sort((a, b) => a.line - b.line || a.col - b.col)) {
      const last = rows[rows.length - 1];
      if (last && last.line === e.line && e.endLine === e.line) last.parts.push(e);
      else rows.push({ line: e.line, parts: [e] });
    }
    return rows.map(({ line, parts }) => {
      const before = lines[line - 1] || '';
      let after = '', pos = 0;
      for (const p of parts) {
        after += before.slice(pos, p.col - 1) + p.newText;
        pos = p.endLine === p.line ? p.endCol - 1 : before.length;
      }
      after += before.slice(pos);
      const cut = (s) => s.split(/\r?\n/)[0];
      return { line, col: parts[0].col, before: cut(before), after: cut(after), more: after.split('\n').length - 1 };
    });
  }

  return { locate, apply, preview };
})();

if (typeof module !== 'undefined') module.exports = TextEdits;
