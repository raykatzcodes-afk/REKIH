// The file tools the Qwen agent offers its model. Pure Node, unit tested (test/qwen.test.js).
// Every path is taken relative to the agent's folder and may not leave it.
'use strict';
const fs = require('fs');
const path = require('path');

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'out', '.gradle', '.idea', '.next', 'target', '__pycache__', '.venv']);
const MAX_READ_LINES = 400;

const SCHEMAS = [
  tool('list_dir', 'List the files and folders in a folder (folders end with /).', {
    path: ['string', 'Folder, relative to the working folder. "." for the working folder itself.'],
  }, []),
  tool('read_file', `Read a text file with line numbers, at most ${MAX_READ_LINES} lines per call.`, {
    path: ['string', 'File, relative to the working folder.'],
    start_line: ['integer', 'First line to read (1 = the start). Optional.'],
    end_line: ['integer', 'Last line to read. Optional.'],
  }, ['path']),
  tool('search', 'Find lines matching a text or regular expression in the files under a folder (case-insensitive).', {
    pattern: ['string', 'Text or regular expression to look for.'],
    path: ['string', 'Folder to search, relative to the working folder. Optional, default ".".'],
  }, ['pattern']),
  tool('write_file', 'Create or replace a whole text file. The user is asked first.', {
    path: ['string', 'File, relative to the working folder.'],
    content: ['string', 'The complete new contents of the file.'],
  }, ['path', 'content']),
  tool('run_command', 'Run a shell command in the working folder and get its output. The user is asked first.', {
    command: ['string', 'The command line to run.'],
  }, ['command']),
];

function tool(name, description, props, required) {
  const properties = {};
  for (const [k, [type, desc]] of Object.entries(props)) properties[k] = { type, description: desc };
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } };
}

// A path inside the working folder, or an error.
function inside(cwd, p) {
  const full = path.resolve(cwd, String(p == null || p === '' ? '.' : p));
  const rel = path.relative(cwd, full);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`${p} is outside the working folder ${cwd}`);
  return full;
}

function listDir(cwd, args) {
  const dir = inside(cwd, args.path);
  const entries = fs.readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name));
  if (!entries.length) return '(empty folder)';
  return entries.map((e) => e.name + (e.isDirectory() ? '/' : '')).join('\n');
}

function readFile(cwd, args) {
  const file = inside(cwd, args.path);
  const buf = fs.readFileSync(file);
  if (buf.subarray(0, 8000).includes(0)) return `${args.path} is a binary file.`;
  const all = buf.toString('utf8').split(/\r?\n/);
  const start = Math.max(1, args.start_line | 0 || 1);
  const end = Math.min(all.length, args.end_line | 0 || all.length, start + MAX_READ_LINES - 1);
  const body = all.slice(start - 1, end).map((l, i) => `${String(start + i).padStart(5)}  ${l}`).join('\n');
  const more = end < all.length ? `\n... (${all.length} lines in all; read from line ${end + 1} for more)` : '';
  return body + more;
}

function search(cwd, args) {
  const root = inside(cwd, args.path);
  let re;
  try { re = new RegExp(String(args.pattern), 'i'); } catch { re = new RegExp(String(args.pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (hits.length >= 100) return;
      if (e.name.startsWith('.') && e.name !== '.github') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(full); continue; }
      let text;
      try {
        const st = fs.statSync(full);
        if (st.size > 1024 * 1024) continue;
        const buf = fs.readFileSync(full);
        if (buf.subarray(0, 8000).includes(0)) continue;
        text = buf.toString('utf8');
      } catch { continue; }
      text.split(/\r?\n/).forEach((line, i) => {
        if (hits.length < 100 && re.test(line)) hits.push(`${path.relative(cwd, full)}:${i + 1}: ${line.trim().slice(0, 200)}`);
      });
    }
  };
  fs.statSync(root).isDirectory() ? walk(root) : null;
  if (!hits.length) return 'No matches.';
  return hits.join('\n') + (hits.length >= 100 ? '\n... (stopped at 100 matches; search a narrower folder or pattern)' : '');
}

function describeWrite(cwd, args) {
  const file = inside(cwd, args.path);
  const lines = String(args.content || '').split('\n').length;
  if (!fs.existsSync(file)) return `New file ${args.path} (${lines} lines).`;
  const old = fs.readFileSync(file, 'utf8').split('\n').length;
  return `Replace ${args.path}: ${old} lines now, ${lines} lines after.`;
}

function writeFile(cwd, args) {
  const file = inside(cwd, args.path);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, String(args.content || ''));
  return `Wrote ${args.path}.`;
}

function run(cwd, name, args) {
  if (name === 'list_dir') return listDir(cwd, args);
  if (name === 'read_file') return readFile(cwd, args);
  if (name === 'search') return search(cwd, args);
  throw new Error(`There is no tool called ${name}.`);
}

// How to talk to a model, from Ollama's /api/show answer. Any model can be chosen in the app, so:
// - thinking and tools are sent only if the model has them (Ollama refuses the request otherwise);
// - if the model sets no context size, ask for up to 32k: Ollama's own default can be as small as
//   4096, which a thinking model fills before it answers (it then loses the question and never ends);
// - if it sets no reply cap, cap replies at 16k tokens so a runaway answer stops.
function modelSettings(info) {
  const caps = Array.isArray(info && info.capabilities) ? info.capabilities : null;
  const params = String((info && info.parameters) || '');
  const ctxParam = /(^|\n)\s*num_ctx\s+(\d+)/.exec(params);
  const maxKey = Object.keys((info && info.model_info) || {}).find((k) => k.endsWith('.context_length'));
  const max = maxKey ? Number(info.model_info[maxKey]) : 0;
  const options = {};
  let context;
  if (ctxParam) context = Number(ctxParam[2]);
  else { context = Math.min(32768, max || 32768); options.num_ctx = context; }
  if (!/(^|\n)\s*num_predict\s+/.test(params)) options.num_predict = 16384;
  return {
    context,
    options,
    thinking: caps ? caps.includes('thinking') : false,
    tools: caps ? caps.includes('tools') : true,
  };
}

module.exports = { modelSettings, SCHEMAS, run, inside, listDir, readFile, search, describeWrite, writeFile };
