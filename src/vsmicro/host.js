// VSMicro, main process side: renders a WinForms form or user control from a .cs file to a PNG.
// Blazor components (.razor) go to razor.js.
// The work is done by a small .NET program (src/vsmicro/helper) that REKIH builds on first use with
// the installed .NET SDK, once for 64-bit and, if a project needs it, once for 32-bit (a 32-bit
// project's build only loads into a 32-bit process). Nothing here writes into the user's project
// except `build`, which runs `dotnet build` on it when asked.
'use strict';
const fs = require('fs');
const path = require('path');
const { DOTNET, run, buildHelper, tail } = require('../dotnet');
const { renderHtml, assetFinder } = require('./razor');
const { parseBuild } = require('../msbuild');

const SRC = path.join(__dirname, 'helper').replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked');
const SOURCES = ['Program.cs', 'VSMicroRender.csproj'];
const ARCH_ERROR = /architecture is not compatible|BadImageFormat/i;

// The arch a .NET assembly needs: 'x86' for one built for 32-bit only, else 'x64'.
// Reads the PE header: machine i386 + CLR flags 32BITREQUIRED without ILONLY-anycpu-preferred.
function assemblyArch(dll) {
  try {
    const b = fs.readFileSync(dll);
    const pe = b.readUInt32LE(0x3c);
    const machine = b.readUInt16LE(pe + 4);
    if (machine === 0x8664) return 'x64';
    const magic = b.readUInt16LE(pe + 24);
    const dirs = pe + 24 + (magic === 0x20b ? 112 : 96);
    const clrRva = b.readUInt32LE(dirs + 14 * 8);
    if (!clrRva) return 'x64';
    // find the section holding the CLR header
    const nSec = b.readUInt16LE(pe + 6);
    const secs = pe + 24 + b.readUInt16LE(pe + 20);
    for (let i = 0; i < nSec; i++) {
      const s = secs + i * 40;
      const va = b.readUInt32LE(s + 12), size = b.readUInt32LE(s + 8), raw = b.readUInt32LE(s + 20);
      if (clrRva >= va && clrRva < va + size) {
        const flags = b.readUInt32LE(clrRva - va + raw + 16);
        return (flags & 0x2) && !(flags & 0x20000) ? 'x86' : 'x64';
      }
    }
  } catch { /* unreadable: try 64-bit */ }
  return 'x64';
}

// snapshot(html, find): takes the picture of a Blazor component's page (snapshot.js, needs Electron).
function createVsMicro(dataDir, { snapshot } = {}) {
  const root = path.join(dataDir, 'vsmicro');
  const helper = (arch) => buildHelper({
    src: SRC, files: SOURCES, outDir: path.join(root, `helper-${arch}`), exe: 'VSMicroRender.exe', arch,
    tfm: (major) => `net${major}.0-windows`, what: 'the VSMicro renderer',
  });

  async function renderWith(arch, file, dll) {
    const exe = await helper(arch);
    fs.mkdirSync(root, { recursive: true });
    const png = path.join(root, `render-${process.pid}-${Date.now()}.png`);
    const args = [file, png];
    if (dll) args.push(dll);
    const r = await run(exe, args, { timeout: 60000, cwd: dll ? path.dirname(dll) : path.dirname(file) });
    const line = r.stdout.trim().split(/\r?\n/).pop() || '';
    let res;
    try { res = JSON.parse(line); } catch {
      res = { ok: false, error: r.err && r.err.killed ? 'The form took over a minute to build, so it was stopped.' : 'The renderer gave no answer.\n' + tail(r.stdout + r.stderr) };
    }
    res.arch = arch;
    if (res.ok && fs.existsSync(png)) res.image = 'data:image/png;base64,' + fs.readFileSync(png).toString('base64');
    fs.rmSync(png, { force: true });
    return res;
  }

  async function renderRazor(file) {
    const proj = projectOf(file), dll = newestBuild(file);
    const { page, ...res } = await renderHtml({ file, dll, proj, root });
    if (!res.ok) return res;
    const { cut, ...shot } = await snapshot(page, assetFinder(dll, path.dirname(proj)));
    if (cut) res.warnings.push('The page is very tall: only its top is shown.');
    return { ...res, ...shot };
  }

  // file: a .razor component, or a .cs (or .Designer.cs) defining a Form or UserControl. Renders it from the newest build.
  async function render(file) {
    try {
      if (!/\.(cs|razor)$/i.test(file)) return { ok: false, error: 'VSMicro previews C# files (.cs) that define a form or user control, and Blazor components (.razor).' };
      if (!fs.existsSync(file)) return { ok: false, error: 'File not found: ' + file };
      if (/\.razor$/i.test(file)) return await renderRazor(file);
      const dll = newestBuild(file);
      const arch = dll ? assemblyArch(dll) : 'x64';
      let res = await renderWith(arch, file, dll);
      if (!res.ok && ARCH_ERROR.test(res.error || '')) res = await renderWith(arch === 'x86' ? 'x64' : 'x86', file, dll);
      return res;
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  // Runs `dotnet build` on the project the file belongs to. { ok, project, output }.
  async function build(file) {
    const proj = projectOf(file);
    if (!proj) return { ok: false, error: 'No .csproj found above this file.' };
    const r = await run(DOTNET, ['build', proj, '--nologo', '-v', 'q', '-clp:NoSummary;ErrorsOnly'], { timeout: 600000, cwd: path.dirname(proj) });
    if (r.err && r.err.code === 'ENOENT') return { ok: false, project: proj, error: 'The .NET SDK (dotnet) is not installed.' };
    return { ok: r.code === 0, project: proj, output: tail(r.stdout + r.stderr, 40), problems: parseBuild(r.stdout + r.stderr, path.dirname(proj)) };
  }

  return { render, build, newestBuild, projectOf };
}

function projectOf(file) {
  let dir = path.dirname(file);
  for (;;) {
    let hit = null;
    try { hit = fs.readdirSync(dir).find((n) => /\.csproj$/i.test(n)); } catch { /* unreadable */ }
    if (hit) return path.join(dir, hit);
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

// <project>/bin/**/<AssemblyName>.dll, newest first. null when the project was never built.
function newestBuild(file) {
  const proj = projectOf(file);
  if (!proj) return null;
  const m = /<AssemblyName>\s*([^<]+?)\s*<\/AssemblyName>/.exec(fs.readFileSync(proj, 'utf8'));
  const name = (m ? m[1] : path.basename(proj, '.csproj')) + '.dll';
  let best = null;
  const walk = (dir, depth) => {
    let items = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const d of items) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) { if (depth < 5 && d.name.toLowerCase() !== 'ref') walk(p, depth + 1); }
      else if (d.name.toLowerCase() === name.toLowerCase()) {
        const t = fs.statSync(p).mtimeMs;
        if (!best || t > best.t) best = { p, t };
      }
    }
  };
  walk(path.join(path.dirname(proj), 'bin'), 0);
  return best && best.p;
}

module.exports = { createVsMicro, assemblyArch, newestBuild, projectOf };
