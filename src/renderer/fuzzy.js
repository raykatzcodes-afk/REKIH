// Matching typed letters against file names and commands, best first, as Ctrl+P does.
// Pure functions: loaded by the page as a script, and by the tests with require().
'use strict';

const Fuzzy = (() => {
  const isStart = (s, i) => i === 0 || /[\\/._\-\s]/.test(s[i - 1]) || (/[A-Z]/.test(s[i]) && /[a-z0-9]/.test(s[i - 1]));

  // How well `query` matches `text` from `from` on: { score, hits: [positions] } or null.
  function one(query, text, from) {
    const q = query.toLowerCase(), t = text.toLowerCase();
    // All of it in one piece beats scattered letters.
    let whole = t.indexOf(q, from);
    if (whole >= 0) {
      for (let i = whole; i >= 0; i = t.indexOf(q, i + 1)) if (isStart(text, i)) { whole = i; break; }
      return { score: 100 + q.length * 10 + (isStart(text, whole) ? 40 : 0) + (whole === from ? 30 : 0) - (t.length - from - q.length) * 0.5, hits: Array.from(q, (_, i) => whole + i) };
    }
    const hits = [];
    let score = 0, at = from;
    for (let i = 0; i < q.length; i++) {
      let p = t.indexOf(q[i], at);
      if (p < 0) return null;
      // Prefer the start of a word (msf -> MainStationForm), unless this continues a run.
      if (!(hits.length && p === hits[hits.length - 1] + 1)) {
        for (let k = p; k >= 0; k = t.indexOf(q[i], k + 1)) if (isStart(text, k) && one2(q, i + 1, t, k + 1)) { p = k; break; }
      }
      score += isStart(text, p) ? 12 : hits.length && p === hits[hits.length - 1] + 1 ? 8 : 1;
      hits.push(p);
      at = p + 1;
    }
    return { score: score - (t.length - from) * 0.1, hits };
  }

  // Whether the letters from q[i] on still fit in t after `at`.
  function one2(q, i, t, at) {
    for (; i < q.length; i++) { at = t.indexOf(q[i], at) + 1; if (!at) return false; }
    return true;
  }

  // A path: a match in the file's name counts more than one spread over its folders. Words apart by
  // spaces may match in any order.
  function match(query, text, { path = false } = {}) {
    const words = query.trim().split(/\s+/).filter(Boolean);
    const base = path ? Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\')) + 1 : 0;
    const out = { score: 0, hits: [] };
    for (const w of words) {
      const word = path ? w.replace(/[\\/]/g, text.includes('\\') ? '\\' : '/') : w;
      let m = one(word, text, base);
      if (m) m.score += path ? 60 : 0;
      else if (base) m = one(word, text, 0);
      if (!m) return null;
      out.score += m.score;
      out.hits.push(...m.hits);
    }
    return out;
  }

  // items sorted best first: [{ item, hits }]. text(item): what to match; opts.bonus(item): extra points.
  function filter(query, items, text, opts = {}) {
    const max = opts.max || 100;
    const found = [];
    for (const item of items) {
      const m = match(query, text(item), opts);
      if (m) found.push({ item, hits: m.hits, score: m.score + (opts.bonus ? opts.bonus(item) : 0) });
    }
    return found.sort((a, b) => b.score - a.score || text(a.item).length - text(b.item).length || text(a.item).localeCompare(text(b.item))).slice(0, max);
  }

  // "Main.cs:12:5" -> { query: "Main.cs", line: 12, col: 5 }.
  function place(text) {
    const m = /^(.*?)(?::(\d+))?(?::(\d+))?:?$/.exec(text.trim());
    return { query: m[1], line: m[2] ? Number(m[2]) : null, col: m[3] ? Number(m[3]) : 1 };
  }

  return { match, filter, place };
})();

if (typeof module !== 'undefined') module.exports = Fuzzy;
