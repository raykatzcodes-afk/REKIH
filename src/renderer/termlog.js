// Session logging, terminal side: turns what a terminal shows into plain text lines for the log.
// Raw terminal output is full of cursor moves and redraws (spinners, Claude Code's live area), so
// the log reads xterm's own screen instead:
//  - lines that have scrolled up into the scrollback are settled: each one is logged once;
//  - the visible screen is logged once the terminal has been quiet for a moment (QUIET_MS), only the
//    lines that changed since the last time, so a waiting prompt or a full-screen app shows up too.
// A line logged from the screen is not logged again when it later scrolls up.
// Pure logic (a buffer is { type, baseY, length, row(i) -> { text, wrapped } }), so it can be tested.
(function (root) {
  'use strict';

  const QUIET_MS = 1500;
  const BUSY_SCREEN_MS = 10000;
  const ANCHOR = 6; // rows remembered to find our place once the scrollback is full and trimmed

  function newState() {
    // screenAt starts at 0, so a busy terminal's screen is logged on the first look.
    return { base: null, anchor: [], screen: [], screenAt: 0, fromScreen: new Map(), lastBlank: true };
  }

  // Rows [from, to) as logical lines: a row xterm wrapped onto the next one is joined back. Rows are
  // joined as they are and trimmed only after, or a space at the wrap point would be lost.
  function joinRows(buf, from, to) {
    const out = [];
    for (let i = from; i < to; i++) {
      const r = buf.row(i);
      const text = r ? r.text : '';
      if (r && r.wrapped && out.length && i > from) out[out.length - 1] += text;
      else out.push(text);
    }
    return out.map((l) => l.replace(/\s+$/, ''));
  }

  // Where the settled part ends: the first screen row may still be the tail of a wrapped line.
  function settledEnd(buf) {
    let end = buf.baseY;
    while (end > 0 && buf.row(end) && buf.row(end).wrapped) end--;
    return end;
  }

  function rowsText(buf, from, to) {
    const out = [];
    for (let i = from; i < to; i++) { const r = buf.row(i); out.push(r ? r.text.replace(/\s+$/, '') : ''); }
    return out;
  }

  // Finds where the remembered anchor rows now end (the scrollback was trimmed at the top).
  function findAnchor(buf, end, anchor) {
    if (!anchor.length) return -1;
    const k = anchor.length;
    for (let j = end; j >= k; j--) {
      let ok = true;
      for (let a = 0; a < k && ok; a++) {
        const r = buf.row(j - k + a);
        ok = !!r && r.text.replace(/\s+$/, '') === anchor[a];
      }
      if (ok) return j;
    }
    return -1;
  }

  // Blank lines: at most one in a row, and none at the start.
  function tidy(state, lines) {
    const out = [];
    for (const l of lines) {
      const blank = !l.trim();
      if (blank && state.lastBlank) continue;
      state.lastBlank = blank;
      out.push(l);
    }
    return out;
  }

  // New lines for the log since the last call. `limit` is the terminal's scrollback size: once the
  // scrollback is that full, xterm drops rows at the top and the row numbers no longer move.
  function collect(state, buf, { now, lastOutputAt, limit }) {
    let lines = [];
    if (buf.type !== 'alternate') {
      const end = settledEnd(buf);
      let start;
      if (state.base == null || end < state.base) start = 0; // first look, or the screen was cleared
      else if (end > state.base || buf.baseY < limit) start = state.base;
      else {
        // Full scrollback: the rows we had seen have moved up. Find the last ones again.
        const at = findAnchor(buf, end, state.anchor);
        start = at < 0 ? Math.max(0, end - 200) : at;
      }
      if (end > start) {
        for (const l of joinRows(buf, start, end)) {
          const n = state.fromScreen.get(l) || 0;
          if (n > 0) { state.fromScreen.set(l, n - 1); continue; } // already logged from the screen
          lines.push(l);
        }
      }
      state.base = end;
      state.anchor = rowsText(buf, Math.max(0, end - ANCHOR), end);
    }
    lines = tidy(state, lines);

    // The screen, once quiet (or every BUSY_SCREEN_MS for a tab that never stops printing, such as
    // an agent's ticking status): the lines that were not on it last time.
    if (now - (lastOutputAt || 0) >= QUIET_MS || now - state.screenAt >= BUSY_SCREEN_MS) {
      if (Number.isFinite(now)) state.screenAt = now; // now = Infinity: a last look before closing
      // From where the settled part ends, so a line wrapped across the screen's top edge stays whole.
      const top = buf.type === 'alternate' ? 0 : settledEnd(buf);
      const screen = joinRows(buf, top, buf.length).filter((l) => l.trim());
      if (screen.join('\n') !== state.screen.join('\n')) {
        const before = new Map();
        for (const l of state.screen) before.set(l, (before.get(l) || 0) + 1);
        const fresh = [];
        for (const l of screen) {
          const n = before.get(l) || 0;
          if (n > 0) { before.set(l, n - 1); continue; }
          fresh.push(l);
          if (buf.type !== 'alternate') state.fromScreen.set(l, (state.fromScreen.get(l) || 0) + 1);
        }
        state.screen = screen;
        if (fresh.length) { lines = lines.concat(fresh); state.lastBlank = false; }
      }
      // Lines remembered from the screen that never scrolled up (redrawn away) are let go.
      if (state.fromScreen.size > 2000) state.fromScreen.clear();
    }
    return lines;
  }

  // A state that skips what the scrollback already holds: logging turned on mid-run starts now.
  // (The screen is still logged once, the first time the terminal is quiet.)
  // A full-screen app (alternate screen) is showing: `buf.normal` is the scrollback behind it.
  function stateFromNow(buf) {
    const state = newState();
    const n = buf.type === 'alternate' ? buf.normal : buf;
    if (n && n.type !== 'alternate') {
      state.base = settledEnd(n);
      state.anchor = rowsText(n, Math.max(0, state.base - ANCHOR), state.base);
    }
    return state;
  }

  // One log line: "14:03:22 [Claude_Main1] text". Time is local, as the user reads it.
  function stamp(date) {
    const p = (n) => String(n).padStart(2, '0');
    return `${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
  }
  function formatLines(date, source, lines) {
    const head = `${stamp(date)} [${source}] `;
    return lines.map((l) => head + l.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')).join('\n');
  }

  // "REKIH_2026-12-20_14-03-22.txt": sorts by time, safe on every system.
  function logFileName(date) {
    const p = (n) => String(n).padStart(2, '0');
    return `REKIH_${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}_` +
      `${p(date.getHours())}-${p(date.getMinutes())}-${p(date.getSeconds())}.txt`;
  }

  const api = { newState, stateFromNow, collect, formatLines, logFileName, stamp, QUIET_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TermLog = api;
})(this);
