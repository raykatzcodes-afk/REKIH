// VSMicro, main process side: renders a WinForms form or user control from a .cs file to a PNG.
// The work is done by a small .NET program (src/vsmicro/helper) that REKIH builds on first use with
// the installed .NET SDK, once for 64-bit and, if a project needs it, once for 32-bit (a 32-bit
// project's build only loads into a 32-bit process). Nothing here writes into the user's project
// except `build`, which runs `dotnet build` on it when asked.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const SRC = path.join(__dirname, 'helper').replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked');
const SOURCES = ['Program.cs', 'VSMicroRender.csproj'];
const DOTNET = process.env.REKIH_DOTNET || 'dotnet';
const ARCH_ERROR = /architecture is not compatible|BadImageFormat/i;

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: opts.timeout || 120000, ...opts },
      (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr), err }));
  });
}

// The newest .NET SDK's major version, e.g. 11, to target net11.0-windows. null when none is installed.
async function sdkMajor() {
  const r = await run(DOTNET, ['--list-sdks'], { timeout: 20000 });
  if (r.err && r.err.code === 'ENOENT') return null;
  const majors = [...r.stdout.matchAll(/^(\d+)\.\d+\.\d+/gm)].map((m) => Number(m[1]));
  return majors.length ? Math.max(...majors) : null;
}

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

function createVsMicro(dataDir) {
  const root = path.join(dataDir, 'vsmicro');
  const building = new Map(); // arch -> Promise<exe>

  // Builds the helper for one arch if its sources changed since the last build. Returns the exe path.
  function helper(arch) {
    if (!building.has(arch)) {
      const p = (async () => {
        const hash = crypto.createHash('sha1');
        for (const f of SOURCES) hash.update(fs.readFileSync(path.join(SRC, f)));
        const stamp = hash.digest('hex').slice(0, 12);
        const out = path.join(root, `helper-${arch}`);
        const exe = path.join(out, 'VSMicroRender.exe');
        const stampFile = path.join(out, 'stamp.txt');
        if (fs.existsSync(exe) && fs.existsSync(stampFile) && fs.readFileSync(stampFile, 'utf8') === stamp) return exe;
        const major = await sdkMajor();
        if (!major) throw new Error('VSMicro needs the .NET SDK (dotnet) to render forms. Install it from https://dotnet.microsoft.com/download and restart REKIH.');
        // Build from a copy in the data folder: never writes obj/bin into REKIH's own folder.
        const src = path.join(root, `src-${arch}`);
        fs.rmSync(src, { recursive: true, force: true });
        fs.mkdirSync(src, { recursive: true });
        fs.copyFileSync(path.join(SRC, 'Program.cs'), path.join(src, 'Program.cs'));
        const proj = fs.readFileSync(path.join(SRC, 'VSMicroRender.csproj'), 'utf8')
          .replace(/<TargetFramework[^>]*>[^<]*<\/TargetFramework>/, `<TargetFramework>net${major}.0-windows</TargetFramework>`);
        fs.writeFileSync(path.join(src, 'VSMicroRender.csproj'), proj);
        const r = await run(DOTNET, ['build', path.join(src, 'VSMicroRender.csproj'), '-c', 'Release', '-r', `win-${arch}`,
          '--self-contained', 'false', '-o', out, '--nologo', '-v', 'q'], { timeout: 300000 });
        if (r.code !== 0 || !fs.existsSync(exe)) throw new Error('Could not build the VSMicro renderer:\n' + tail(r.stdout + r.stderr));
        fs.writeFileSync(stampFile, stamp);
        return exe;
      })();
      building.set(arch, p);
      p.catch(() => building.delete(arch)); // try again next time
    }
    return building.get(arch);
  }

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

  // file: a .cs (or .Designer.cs) defining a Form or UserControl. Renders it from the newest build.
  async function render(file) {
    try {
      if (!/\.cs$/i.test(file)) return { ok: false, error: 'VSMicro previews C# files (.cs) that define a form or user control.' };
      if (!fs.existsSync(file)) return { ok: false, error: 'File not found: ' + file };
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
    return { ok: r.code === 0, project: proj, output: tail(r.stdout + r.stderr, 40) };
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

function tail(text, lines = 25) {
  return String(text).trim().split(/\r?\n/).slice(-lines).join('\n');
}

module.exports = { createVsMicro, assemblyArch, newestBuild, projectOf };
