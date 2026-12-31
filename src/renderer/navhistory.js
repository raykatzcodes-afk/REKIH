// Where you have been in the editor, for Back and Forward (Alt+Left, Alt+Right), as in VS Code: a move
// of more than ten lines or into another file is a new place, a smaller one updates the current place.
// Pure: loaded by the page as a script, and by the tests with require().
'use strict';

class NavHistory {
  constructor(max = 50) { this.max = max; this.list = []; this.at = -1; }

  // place: { file, line, col }
  visit(place) {
    const now = this.list[this.at];
    if (now && now.file === place.file && Math.abs(now.line - place.line) <= 10) { this.list[this.at] = place; return; }
    this.list = this.list.slice(0, this.at + 1).concat(place).slice(-this.max);
    this.at = this.list.length - 1;
  }

  back() { return this.at > 0 ? this.list[--this.at] : null; }
  forward() { return this.at < this.list.length - 1 ? this.list[++this.at] : null; }

  // A file was renamed (to a path) or deleted (to null).
  moved(from, to) {
    const keep = [];
    let at = this.at;
    this.list.forEach((p, i) => { if (p.file !== from) keep.push(p); else if (to) keep.push({ ...p, file: to }); else if (i <= this.at) at--; });
    this.list = keep;
    this.at = Math.min(Math.max(at, keep.length ? 0 : -1), keep.length - 1);
  }
}

if (typeof module !== 'undefined') module.exports = NavHistory;
