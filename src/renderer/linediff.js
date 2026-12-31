// Line diffs and a three-way merge, for keeping open editor files in step with the disk while
// agents (Claude Code, Codex, Qwen) edit them. Only the lines that changed are replaced, so the
// cursor, the scroll position and the rest of the file stay put; and when the editor has unsaved
// edits too, the agent's changes still go in, as long as they touch other lines.
// Pure functions: loaded by the page as a script, and by the tests with require().
'use strict';

const LineDiff = (() => {
  // Lines with their line endings kept, so joining them gives the text back exactly.
  function splitLines(text) {
    if (!text) return [];
    return text.match(/[^\n]*\n|[^\n]+$/g) || [];
  }

  const MAX_D = 3000; // past this many changed lines, one big hunk is good enough

  // The changes from a to b (arrays of lines) as hunks { a0, a1, b0, b1 }: lines a[a0..a1) became
  // b[b0..b1). Myers' O(ND) diff after trimming the common start and end.
  function diff(a, b) {
    let pre = 0;
    while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
    let suf = 0;
    while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
    const n = a.length - pre - suf, m = b.length - pre - suf;
    if (!n && !m) return [];
    const one = [{ a0: pre, a1: pre + n, b0: pre, b1: pre + m }];
    if (!n || !m) return one;
    const A = (i) => a[pre + i], B = (j) => b[pre + j];

    const max = n + m;
    const v = new Int32Array(2 * max + 2);
    const trace = [];
    let D = -1;
    outer:
    for (let d = 0; d <= Math.min(max, MAX_D); d++) {
      for (let k = -d; k <= d; k += 2) {
        let x = (k === -d || (k !== d && v[max + k - 1] < v[max + k + 1])) ? v[max + k + 1] : v[max + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && A(x) === B(y)) { x++; y++; }
        v[max + k] = x;
        if (x >= n && y >= m) { trace.push(v.slice(max - d, max + d + 1)); D = d; break outer; }
      }
      trace.push(v.slice(max - d, max + d + 1));
    }
    if (D < 0) return one;

    // Walk back through the trace collecting the matched (unchanged) line pairs.
    const at = (d, k) => trace[d][k + d];
    const matches = [];
    let x = n, y = m;
    for (let d = D; d > 0; d--) {
      const k = x - y;
      const down = k === -d || (k !== d && at(d - 1, k - 1) < at(d - 1, k + 1));
      const pk = down ? k + 1 : k - 1;
      const px = at(d - 1, pk), py = px - pk;
      const sx = down ? px : px + 1;
      for (let i = x - 1; i >= sx; i--) matches.push([i, i - k]);
      x = px; y = py;
    }
    for (let i = x - 1; i >= 0; i--) matches.push([i, i]);
    matches.reverse();

    const hunks = [];
    let ai = 0, bi = 0;
    for (const [mx, my] of matches.concat([[n, m]])) {
      if (mx > ai || my > bi) hunks.push({ a0: pre + ai, a1: pre + mx, b0: pre + bi, b1: pre + my });
      ai = mx + 1; bi = my + 1;
    }
    return hunks;
  }

  // Offsets (in characters) where each line starts, plus the end.
  function starts(lines) {
    const s = [0];
    for (const l of lines) s.push(s[s.length - 1] + l.length);
    return s;
  }

  // The edits that turn `from` into `to`: [{ start, end, text, line, lines }] with start/end
  // offsets in `from` (non-overlapping, in order), and the 0-based first line and line count the
  // new text takes up in `to` (for marking the changed lines).
  function edits(from, to) {
    const a = splitLines(from), b = splitLines(to);
    const sa = starts(a);
    return diff(a, b).map((h) => ({
      start: sa[h.a0], end: sa[h.a1], text: b.slice(h.b0, h.b1).join(''), line: h.b0, lines: h.b1 - h.b0,
    }));
  }

  // Three-way merge: `base` is what the editor last loaded or saved, `mine` the editor's text now
  // (with unsaved edits), `theirs` the file on disk now. Returns { ok: true, edits } to apply to
  // `mine` (offsets in `mine`, `line` in the result), or { ok: false } when both changed the same
  // lines (or lines right next to each other). skipClashes: leave those changes out instead.
  function merge3(base, mine, theirs, skipClashes) {
    const b = splitLines(base), m = splitLines(mine), t = splitLines(theirs);
    const mh = diff(b, m), all = diff(b, t);
    const th = all.filter((h) => !mh.some((k) => h.a0 <= k.a1 && k.a0 <= h.a1));
    if (th.length < all.length && !skipClashes) return { ok: false };
    const sm = starts(m);
    let added = 0; // lines `theirs` hunks before this one added to the result
    const out = [];
    for (const h of th) {
      let shift = 0;
      for (const k of mh) if (k.a1 <= h.a0) shift += (k.b1 - k.b0) - (k.a1 - k.a0);
      const m0 = h.a0 + shift, m1 = h.a1 + shift;
      out.push({ start: sm[m0], end: sm[m1], text: t.slice(h.b0, h.b1).join(''), line: m0 + added, lines: h.b1 - h.b0 });
      added += (h.b1 - h.b0) - (h.a1 - h.a0);
    }
    return { ok: true, edits: out };
  }

  // Applies edits from edits()/merge3() to a string (for tests and checks).
  function apply(text, list) {
    let out = '', pos = 0;
    for (const e of list) { out += text.slice(pos, e.start) + e.text; pos = e.end; }
    return out + text.slice(pos);
  }

  // An edit without the characters it leaves as they are at both ends.
  function trim(text, e) {
    const old = text.slice(e.start, e.end);
    const most = Math.min(old.length, e.text.length);
    let pre = 0, suf = 0;
    while (pre < most && old[pre] === e.text[pre]) pre++;
    while (suf < most - pre && old[old.length - 1 - suf] === e.text[e.text.length - 1 - suf]) suf++;
    if (old[pre - 1] === '\r') pre--; // never cut a line ending in two
    if (suf && old[old.length - suf] === '\n') suf--;
    return { start: e.start + pre, end: e.end - suf, text: e.text.slice(pre, e.text.length - suf) };
  }

  const MAX_STEPS = 100; // undo and redo steps carried over a change on disk, each way

  // Puts a change on disk (base -> theirs) into an open file without it becoming an undo step: undo
  // and redo go on through your own steps, each with the disk's change in it. The editor's steps only
  // fit the text they were made in, so they are walked through, and made again on the new text.
  // model: a Monaco model. put(model, text, edits, asStep) applies edits. Returns { alt }: the
  // version id at which the text is the one on disk, or -1.
  function takeIn(model, base, theirs, put) {
    const states = [model.getValue()];
    let back = 0, on = 0;
    while (on < MAX_STEPS && model.canRedo()) { model.redo(); on++; states.push(model.getValue()); }
    for (let i = 0; i < on; i++) model.undo();
    while (back < MAX_STEPS && model.canUndo()) { model.undo(); back++; states.unshift(model.getValue()); }
    const next = states.map((s) => apply(s, merge3(base, s, theirs, true).edits));

    // With older steps left below, or none to make again, the change has to be a step itself.
    const deeper = model.canUndo();
    const again = next.some((s, i) => i && s !== next[i - 1]);
    put(model, states[0], edits(states[0], next[0]), deeper || (!again && states.length > 1));
    let alt = next[0] === theirs ? model.getAlternativeVersionId() : -1;
    let undo = 0;
    for (let i = 1; i < next.length; i++) {
      if (next[i] === next[i - 1]) continue;
      put(model, next[i - 1], edits(next[i - 1], next[i]).map((e) => trim(next[i - 1], e)), true);
      if (i > back) undo++;
      if (next[i] === theirs) alt = model.getAlternativeVersionId();
    }
    while (undo--) model.undo();
    if (model.getValue() === theirs) alt = model.getAlternativeVersionId();
    return { alt };
  }

  // Where a position (offset) ends up after edits.
  function shift(at, list) {
    let by = 0;
    for (const e of list) {
      if (e.end <= at) by += e.text.length - (e.end - e.start);
      else if (e.start < at) return e.start + by + Math.min(at - e.start, e.text.length);
      else break;
    }
    return at + by;
  }

  return { splitLines, diff, edits, merge3, apply, takeIn, shift };
})();

if (typeof module !== 'undefined') module.exports = LineDiff;
