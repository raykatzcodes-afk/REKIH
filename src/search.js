// Find in files (Ctrl+Shift+F), main process side. In a git repository git says which files belong to
// the project (so .gitignore counts); elsewhere the folder is walked, skipping build output.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { looksBinary } = require('./core');

const SKIP = new Set(['.git', 'node_modules', 'bin', 'obj', '.vs', '.idea', '.gradle', '__pycache__', '.venv', 'dist', 'target']);
const MAX_BYTES = 2 * 1024 * 1024, MAX_FILES = 50000, MAX_HITS = 2000, MAX_LINE = 300;

const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };

// The folder to search for a file: its repository or solution, else its project, else `fallback`.
function rootFor(file, fallback) {
  let project = null;
  for (let dir = file && path.dirname(file); dir; dir = path.dirname(dir)) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { /* unreadable */ }
    if (names.includes('.git') || names.some((n) => /\.slnx?$/i.test(n))) return dir;
    if (!project && names.some((n) => /\.csproj$/i.test(n) || n === 'package.json' || n === 'build.gradle')) project = dir;
    if (path.dirname(dir) === dir) break;
  }
  return project || fallback;
}

function gitFiles(root) {
  return new Promise((resolve) => {
    execFile('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      { windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 15000 },
      (err, out) => resolve(err ? null : [...new Set(out.split('\0').filter(Boolean))].map((f) => path.join(root, f))));
  });
}

async function walk(root) {
  const out = [], todo = [root];
  while (todo.length && out.length < MAX_FILES) {
    const dir = todo.pop();
    let items = [];
    try { items = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const d of items) {
      if (d.isDirectory()) { if (!SKIP.has(d.name.toLowerCase())) todo.push(path.join(dir, d.name)); }
      else if (d.isFile()) out.push(path.join(dir, d.name));
    }
  }
  return out;
}

// The project's files, as paths from `root` (what .gitignore leaves out is not there).
async function listFiles(root) {
  if (!exists(root)) return { root, files: [] };
  const list = (exists(path.join(root, '.git')) && await gitFiles(root)) || await walk(root);
  return { root, files: list.slice(0, MAX_FILES).map((f) => path.relative(root, f)) };
}

function matcher(query, { word = false, matchCase = false } = {}) {
  let src = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (word) src = `(?<![\\p{L}\\p{N}_])${src}(?![\\p{L}\\p{N}_])`;
  return new RegExp(src, matchCase ? 'gu' : 'giu');
}

// { root, files: [{ path, rel, hits: [{ line, col, len, text, at }] }], count, more }. `at` is where the
// match starts in `text`, which is cut short on very long lines. cancelled(): a newer search began.
async function searchFiles(root, query, opts = {}, cancelled = () => false) {
  if (!query || !exists(root)) return { root, files: [], count: 0, more: false };
  const re = matcher(query, opts);
  const list = ((exists(path.join(root, '.git')) && await gitFiles(root)) || await walk(root)).sort((a, b) => a.localeCompare(b));
  const found = new Array(list.length);
  let count = 0, next = 0;
  const work = async () => {
    while (next < list.length && count < MAX_HITS && !cancelled()) {
      const i = next++, file = list[i];
      let buf;
      try {
        if ((await fs.promises.stat(file)).size > MAX_BYTES) continue;
        buf = await fs.promises.readFile(file);
      } catch { continue; }
      if (looksBinary(buf)) continue;
      const hits = [];
      const lines = buf.toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
      for (let n = 0; n < lines.length && count < MAX_HITS; n++) {
        for (const m of lines[n].matchAll(re)) {
          // Without its indent; a match further along starts the row shortly before it, to be in view.
          const indent = Math.min(m.index, lines[n].length - lines[n].trimStart().length);
          const cut = m.index - indent > 24;
          const start = cut ? m.index - 14 : indent;
          hits.push({ line: n + 1, col: m.index + 1, len: m[0].length, text: (cut ? '…' : '') + lines[n].slice(start, start + MAX_LINE), at: m.index - start + (cut ? 1 : 0) });
          if (++count >= MAX_HITS) break;
        }
      }
      if (hits.length) found[i] = { path: file, rel: path.relative(root, file), hits };
    }
  };
  await Promise.all(Array.from({ length: 16 }, work));
  return { root, files: found.filter(Boolean), count, more: count >= MAX_HITS };
}

module.exports = { listFiles, searchFiles, rootFor, matcher };
