// What a file is called on its tab: its name, with the folder that tells it apart when another open
// file has the same name ("SlotState.cs  SecsGem").
// Pure: loaded by the page as a script, and by the tests with require().
'use strict';

const TabNames = {
  // files: every open path. -> Map path -> { name, folder: '' or what tells it apart }.
  of(files) {
    const same = new Map();
    const parts = new Map(files.map((f) => [f, f.split(/[\\/]/)]));
    for (const f of parts.keys()) { const k = parts.get(f).at(-1).toLowerCase(); same.set(k, (same.get(k) || []).concat(f)); }
    const out = new Map();
    for (const [f, p] of parts) {
      const others = same.get(p.at(-1).toLowerCase()).filter((o) => o !== f).map((o) => parts.get(o));
      let folder = '';
      if (others.length) {
        // The nearest folder no other one has in that place, else as much of the path as it takes.
        const lower = (a, i) => (a.at(-i) || '').toLowerCase();
        let up = 2;
        while (up <= p.length && others.some((o) => lower(o, up) === lower(p, up))) up++;
        if (up <= p.length) folder = up === 2 ? p.at(-2) : `${p.at(-up)}/${up > 3 ? '…/' : ''}${p.at(-2)}`;
        else for (let n = 2; n <= p.length; n++) { folder = p.slice(-n, -1).join('/'); if (!others.some((o) => o.slice(-n, -1).join('/').toLowerCase() === folder.toLowerCase())) break; }
      }
      out.set(f, { name: p.at(-1), folder });
    }
    return out;
  },
};

if (typeof module !== 'undefined') module.exports = TabNames;
