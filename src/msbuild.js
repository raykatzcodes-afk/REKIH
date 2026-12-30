// Reads the errors out of what `dotnet build` prints.
'use strict';
const path = require('path');

// "C:\App\Slot.cs(12,9): error CS1002: ; expected [C:\App\App.csproj]", or without a file or a place.
const LINE = /^\s*(?:(.+?)(?:\((\d+)(?:,(\d+))?(?:,(\d+),(\d+))?\))?\s*:\s+)?(?:[\w ]+ )?(error|warning)\s+([A-Za-z]+\d+)?\s*:\s*(.*?)(?:\s+\[([^\]]+?proj)(?:::[^\]]*)?\])?\s*$/;

// -> [{ severity, id, text, file, line, col, project }], each once (a build repeats them). dir: what paths are relative to.
function parseBuild(output, dir) {
  const seen = new Set(), out = [];
  for (const l of String(output).split(/\r?\n/)) {
    const m = LINE.exec(l);
    if (!m) continue;
    const [, from, line, col, , , severity, id, text, project] = m;
    const file = from && line ? path.resolve(dir || '.', from) : null; // "MSBUILD : error …" names no file
    const key = [file && file.toLowerCase(), line, col, id, text].join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ severity, id: id || '', text, file, line: Number(line) || 1, col: Number(col) || 1, project: project ? path.basename(project, path.extname(project)) : (from && !file ? path.basename(from) : '') });
  }
  return out;
}

module.exports = { parseBuild };
