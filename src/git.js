// Git for the editor: what changed since the last commit, the committed version of a file, and staging
// and committing. Runs the installed git; every path is passed after `--`, never through a shell.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

// -> { code, out, err }. Reading commands take no lock, so an agent's own git is never in the way.
function git(cwd, args, { input = null, encoding = 'utf8' } = {}) {
  return new Promise((resolve) => {
    const child = execFile('git', ['-C', cwd, ...args], {
      windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 60000, encoding,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    }, (err, out, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out, err: String(stderr || (err && err.code === 'ENOENT' ? 'Git is not installed.' : '')) }));
    if (input != null) child.stdin.end(input);
  });
}

const why = (r) => r.err.trim().split(/\r?\n/).map((l) => l.replace(/^(fatal|error|hint): /, '')).filter(Boolean).slice(0, 4).join(' ') || String(r.out || '').trim().split('\n').pop() || 'Git stopped with an error.';

// The top folder of the repository a file or folder is in, or null.
async function repoOf(p) {
  let dir = p;
  try { if (!fs.statSync(p).isDirectory()) dir = path.dirname(p); } catch { dir = path.dirname(p); }
  if (!fs.existsSync(dir)) return null;
  const r = await git(dir, ['rev-parse', '--show-toplevel']);
  return r.code === 0 && r.out.trim() ? path.normalize(r.out.trim()) : null;
}

const KINDS = { M: 'changed', T: 'changed', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', U: 'conflict', '?': 'new' };

// `git status --porcelain=v2 --branch -z` as { branch, ahead, behind, first, staged: [], changes: [] },
// each item { path, from, kind }. A file can be in both lists: part staged, part not.
function parseStatus(out) {
  const s = { branch: null, ahead: 0, behind: 0, first: false, staged: [], changes: [] };
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const l = parts[i];
    if (l.startsWith('# branch.head ')) s.branch = l.slice(14);
    else if (l === '# branch.oid (initial)') s.first = true;
    else if (l.startsWith('# branch.ab ')) { const m = /\+(\d+) -(\d+)/.exec(l); s.ahead = +m[1]; s.behind = +m[2]; }
    else if (l[0] === '1' || l[0] === '2') {
      const xy = l.slice(2, 4);
      const file = l.split(' ').slice(l[0] === '1' ? 8 : 9).join(' ');
      const from = l[0] === '2' ? parts[++i] : undefined;
      if (xy[0] !== '.') s.staged.push({ path: file, kind: KINDS[xy[0]], ...(from && /[RC]/.test(xy[0]) ? { from } : {}) });
      if (xy[1] !== '.') s.changes.push({ path: file, kind: KINDS[xy[1]], ...(from && /[RC]/.test(xy[1]) ? { from } : {}) });
    } else if (l[0] === 'u') s.changes.push({ path: l.split(' ').slice(10).join(' '), kind: 'conflict' });
    else if (l[0] === '?') s.changes.push({ path: l.slice(2), kind: 'new' });
  }
  return s;
}

async function status(p) {
  const root = await repoOf(p);
  if (!root) return { root: null };
  const r = await git(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']);
  return r.code === 0 ? { root, ...parseStatus(r.out) } : { root, error: why(r) };
}

// A file as it was in the last commit (`at` 'HEAD') or as staged (''). null text: it was not there.
async function show(file, at = 'HEAD', from) {
  const root = await repoOf(file);
  if (!root) return { root: null, text: null };
  const rel = (from || path.relative(root, fs.existsSync(file) ? fs.realpathSync.native(file) : file)).replace(/\\/g, '/');
  const r = await git(root, ['show', '--textconv', `${at}:${rel}`], { encoding: 'buffer' });
  if (r.code !== 0) return { root, text: null };
  if (r.out.subarray(0, 8000).includes(0)) return { root, text: null, binary: true };
  return { root, text: r.out.toString('utf8').replace(/^\uFEFF/, '') };
}

const list = (files) => files.join('\0');
const paths = ['--pathspec-from-file=-', '--pathspec-file-nul'];

async function stage(root, files) {
  const r = await git(root, ['--literal-pathspecs', 'add', '-A', ...paths], { input: list(files) });
  return r.code === 0 ? { ok: true } : { ok: false, error: why(r) };
}

async function unstage(root, files) {
  const first = (await git(root, ['rev-parse', '--verify', '-q', 'HEAD'])).code !== 0;
  const r = first ? await git(root, ['--literal-pathspecs', 'rm', '-r', '-q', '--cached', ...paths], { input: list(files) })
    : await git(root, ['--literal-pathspecs', 'reset', '-q', ...paths], { input: list(files) });
  return r.code === 0 ? { ok: true } : { ok: false, error: why(r) };
}

// Commits what is staged. The repository's own hooks and signing run as they do in a terminal.
async function commit(root, message) {
  if (!String(message || '').trim()) return { ok: false, error: 'Write a message first.' };
  const r = await git(root, ['commit', '-q', '-F', '-'], { input: message });
  if (r.code !== 0) return { ok: false, error: why(r) };
  const id = await git(root, ['rev-parse', '--short', 'HEAD']);
  return { ok: true, id: id.out.trim() };
}

module.exports = { status, show, stage, unstage, commit, parseStatus, repoOf };
