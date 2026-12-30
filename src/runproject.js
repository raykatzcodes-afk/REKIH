// Which project Ctrl+F5 runs: the open file's own when it makes a program, else the ones near it that do.
'use strict';
const fs = require('fs');
const path = require('path');
const { projectOf } = require('./vsmicro/host');

const SKIP = /^(bin|obj|node_modules|packages|\..*)$/i;

// Does this .csproj make something that runs? Test projects do too, but are not what is meant.
function runs(text) {
  if (/<IsTestProject>\s*true|Microsoft\.NET\.Test\.Sdk/i.test(text)) return false;
  const type = /<OutputType>\s*(\w+)\s*<\/OutputType>/i.exec(text);
  return type ? /exe$/i.test(type[1]) : /Sdk="Microsoft\.NET\.Sdk\.(Web|Worker|BlazorWebAssembly)\b/i.test(text);
}

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const list = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; } };

function projectsUnder(dir, depth) {
  const out = [];
  for (const e of list(dir)) {
    if (e.isFile() && /\.csproj$/i.test(e.name)) out.push(path.join(dir, e.name));
    else if (e.isDirectory() && depth && !SKIP.test(e.name)) out.push(...projectsUnder(path.join(dir, e.name), depth - 1));
  }
  return out;
}

// The folder of the solution a project is in, or null.
function solutionDir(project) {
  for (let dir = path.dirname(project), i = 0; i < 5; i++) {
    if (list(dir).some((e) => e.isFile() && /\.slnx?$/i.test(e.name))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

// -> { projects: [paths] } (more than one: ask which), or { error }
function toRun(file) {
  const own = projectOf(file);
  if (!own) return { error: 'No .csproj found above this file.' };
  if (runs(read(own))) return { projects: [own] };
  const root = solutionDir(own);
  let near = projectsUnder(root || path.dirname(path.dirname(own)), 3).filter((p) => runs(read(p)));
  // Without a solution the folder above may hold anything: only projects tied to this one count.
  const names = (p) => [...read(p).matchAll(/<ProjectReference\s+Include="([^"]+)"/gi)].map((m) => m[1].split(/[\\/]/).pop().toLowerCase());
  const tied = near.filter((p) => names(p).includes(path.basename(own).toLowerCase()) || names(own).includes(path.basename(p).toLowerCase()));
  if (tied.length || !root) near = tied;
  return near.length ? { projects: near.sort().slice(0, 30) } : { error: `${path.basename(own)} is a library, and no project beside it makes a program.` };
}

module.exports = { toRun, runs };
