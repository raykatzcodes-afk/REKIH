// Places in files that programs print in a terminal, as links: a stack trace (`in C:\app\Slot.cs:line 12`),
// a compiler error (`C:\app\Slot.cs(12,5)`) or `C:\app\Slot.cs:12:5`. A click opens the file there.
'use strict';

const TermLinks = (() => {
  const PLACE = /((?:[A-Za-z]:[\\/]|\/)[^\s:*?"<>|()][^:*?"<>|()\r\n]*\.[A-Za-z]\w{0,9})(?::line (\d+)|\((\d+)(?:,(\d+))?[^)]*\)|:(\d+)(?::(\d+))?)/g;

  // -> [{ start, end, file, line, col }], start and end as places in the text.
  function find(text) {
    return [...text.matchAll(PLACE)]
      .filter((m) => m.index === 0 || !/[\w:/\\.]/.test(text[m.index - 1])) // not the tail of a web address or relative path
      .map((m) => ({ start: m.index, end: m.index + m[0].length, file: m[1], line: +(m[2] || m[3] || m[5]), col: +(m[4] || m[6] || 1) }));
  }

  // The whole line a row (from 0) of the screen belongs to: long ones go on over several rows.
  function lineAt(buf, row) {
    let top = row;
    while (top > 0 && buf.getLine(top) && buf.getLine(top).isWrapped) top--;
    let text = '';
    for (let y = top; ; y++) {
      const l = buf.getLine(y), next = buf.getLine(y + 1), more = !!(next && next.isWrapped);
      if (!l) break;
      text += l.translateToString(!more);
      if (!more || y - top > 20) break;
    }
    return { top, text };
  }

  // open(file, { line, col, len }) is called on a click.
  function add(term, open) {
    return term.registerLinkProvider({
      provideLinks(y, done) {
        const { top, text } = lineAt(term.buffer.active, y - 1), cols = term.cols;
        const at = (i) => ({ x: (i % cols) + 1, y: top + Math.floor(i / cols) + 1 });
        done(find(text).map((l) => ({
          text: text.slice(l.start, l.end), range: { start: at(l.start), end: at(l.end - 1) },
          activate: () => open(l.file, { line: l.line, col: l.col, len: 0 }),
        })));
      },
    });
  }

  return { find, lineAt, add };
})();

if (typeof module !== 'undefined') module.exports = TermLinks;
else window.TermLinks = TermLinks;
