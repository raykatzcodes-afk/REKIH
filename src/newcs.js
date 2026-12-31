// New C# files (right-click > New, or the command palette): the namespace, the type and where the cursor goes.
'use strict';
const fs = require('fs');
const path = require('path');
const { projectOf } = require('./vsmicro/host');

const KINDS = ['class', 'interface', 'record', 'enum', 'test'];
const WORDS = new Set(('abstract as base bool break byte case catch char checked class const continue decimal default delegate do double else enum event ' +
  'explicit extern false finally fixed float for foreach goto if implicit in int interface internal is lock long namespace new null object operator out ' +
  'override params private protected public readonly ref return sbyte sealed short sizeof stackalloc static string struct switch this throw true try ' +
  'typeof uint ulong unchecked unsafe ushort using virtual void volatile while').split(' '));
const NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;
const isName = (s) => NAME.test(s) && !WORDS.has(s);
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

// "CircularBuffer<T>" -> { name: 'CircularBuffer', args: '<T>' }, or { error }.
function parseName(text, kind) {
  const typed = String(text).trim().replace(/\.cs$/i, '');
  const m = /^([^<>]*)(?:<([^<>]*)>)?$/.exec(typed);
  const name = m ? m[1].trim() : '';
  const args = m && m[2] !== undefined ? m[2].split(',').map((a) => a.trim()) : [];
  if (!typed) return { error: 'Type a name.' };
  if (WORDS.has(name)) return { error: `"${name}" is a word of C# itself, so nothing can be named that.` };
  if (!isName(name)) return { error: `"${typed}" cannot be the name of a C# type. Use letters, digits and _, and do not start with a digit.` };
  if (args.some((a) => !isName(a)) || new Set(args).size < args.length) return { error: `"<${m[2]}>" is not a list of type parameters, such as <T> or <TKey, TValue>.` };
  if (args.length && (kind === 'enum' || kind === 'test')) return { error: `${kind === 'enum' ? 'An enum' : 'A test class'} cannot have type parameters.` };
  return { name, args: args.length ? `<${args.join(', ')}>` : '' };
}

// The project's own .cs files, a few hundred at most: they show how it writes things.
function sources(project) {
  const out = [], todo = [path.dirname(project)];
  while (todo.length && out.length < 200) {
    const dir = todo.shift();
    let items = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    if (dir !== path.dirname(project) && items.some((d) => /\.csproj$/i.test(d.name))) continue; // another project
    for (const d of items) {
      if (d.isDirectory()) { if (!/^(bin|obj|node_modules|\..*)$/i.test(d.name)) todo.push(path.join(dir, d.name)); }
      else if (/\.cs$/i.test(d.name) && !/\.(designer|g|g\.i)\.cs$/i.test(d.name)) out.push(path.join(dir, d.name));
    }
  }
  return out.slice(0, 200);
}

// How the project writes namespaces ("namespace X;" or with braces) and line endings.
function styleOf(project) {
  let scoped = 0, braces = 0, crlf = 0, lf = 0;
  for (const f of sources(project)) {
    const t = read(f);
    if (/^\s*namespace\s+[\w.@]+\s*;/m.test(t)) scoped++;
    else if (/^\s*namespace\s+[\w.@]+\s*\{/m.test(t)) braces++;
    if (t.includes('\r\n')) crlf++; else if (t.includes('\n')) lf++;
  }
  // Nothing to go by: file-scoped, unless the project is for a .NET whose C# does not have it.
  const xml = read(project), lang = /<LangVersion>\s*([^<]+?)\s*</.exec(xml);
  const old = lang ? parseFloat(lang[1]) < 10 : /<TargetFrameworks?>\s*(net[1-4]\d{1,2}(?![\d.])|net5|netstandard|netcoreapp|v4)/i.test(xml) || /<TargetFrameworkVersion>/.test(xml);
  return { scoped: scoped || braces ? scoped >= braces : !old, eol: crlf > lf ? '\r\n' : '\n' };
}

// The namespace of a folder: the project's root namespace, then the folders below the project.
function namespaceOf(project, dir) {
  const own = path.basename(project, path.extname(project));
  const m = /<RootNamespace>\s*([^<]+?)\s*<\/RootNamespace>/.exec(read(project));
  const root = m ? m[1].replace(/\$\((MSBuildProjectName|AssemblyName)[^)]*\)*/g, own) : own;
  return [root.includes('$(') ? own : root, ...path.relative(path.dirname(project), dir).split(path.sep).filter(Boolean)]
    .flatMap((p) => p.split('.')).filter(Boolean).map((p) => p.replace(/[^\p{L}\p{N}_]/gu, '_').replace(/^(?=\p{N})/u, '_'))
    .map((p) => (WORDS.has(p) ? '@' + p : p)).join('.');
}

// The text of a new file, with | where the cursor goes.
function template(kind, name, args, xunitUsing) {
  if (kind === 'test') {
    return `${xunitUsing ? 'using Xunit;\n\n' : ''}@@public class ${name}\n{\n    [Fact]\n    public void Test1()\n    {\n        |\n    }\n}\n`;
  }
  return `@@public ${kind} ${name}${args}\n{\n    |\n}\n`;
}

function wrap(text, space, style) {
  const [head, body] = text.split('@@');
  if (!space) return head + body;
  if (style.scoped) return `${head}namespace ${space};\n\n${body}`;
  return `${head}namespace ${space}\n{\n${body.trimEnd().split('\n').map((l) => (l ? '    ' + l : l)).join('\n')}\n}\n`;
}

const refersTo = (project, what) => {
  for (let dir = path.dirname(project), last = null; dir !== last; last = dir, dir = path.dirname(dir)) {
    for (const f of [dir === path.dirname(project) ? project : null, path.join(dir, 'Directory.Build.props'), path.join(dir, 'Directory.Packages.props')]) if (f && what.test(read(f))) return true;
    if (fs.existsSync(path.join(dir, '.git'))) break;
  }
  return false;
};

// -> { ok, path, line, col, note? } or { ok: false, error }. Never writes over a file.
function createCs(dir, kind, typed) {
  if (!KINDS.includes(kind)) return { ok: false, error: 'Unknown kind of file.' };
  const parts = String(typed).trim().split(/[\\/]/); // folders on the way: "Models/Station"
  const p = parseName(parts.pop(), kind);
  if (p.error) return { ok: false, error: p.error };
  const { badName } = require('./fileops');
  const bad = parts.map((x) => badName(x)).find(Boolean) || badName(p.name + '.cs');
  if (bad) return { ok: false, error: bad };
  const file = path.join(dir, ...parts, p.name + '.cs');
  const project = projectOf(file);
  const style = project ? styleOf(project) : { scoped: true, eol: '\n' };
  const text = wrap(template(kind, p.name, p.args, kind === 'test' && !(project && refersTo(project, /<Using\s+Include="Xunit"/i))), project && namespaceOf(project, path.dirname(file)), style);
  const before = text.slice(0, text.indexOf('|')).split('\n');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text.replace('|', '').replace(/\n/g, style.eol), { flag: 'wx' });
  } catch (err) { return { ok: false, error: err.code === 'EEXIST' ? `${p.name}.cs already exists here, so nothing was made.` : err.message }; }
  const note = kind === 'test' && !(project && refersTo(project, /Include="xunit/i)) ? 'This project does not use xUnit yet, so the tests cannot run until its packages are added.' : undefined;
  return { ok: true, path: file, line: before.length, col: before[before.length - 1].length + 1, note };
}

module.exports = { createCs, parseName, namespaceOf, styleOf, isName };
