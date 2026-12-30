// Small .NET helpers REKIH builds on first use with the installed .NET SDK (VSMicro's
// renderers). Built from a copy in REKIH's data folder, never inside the app's own
// folder, and again only when their sources change.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const DOTNET = process.env.REKIH_DOTNET || 'dotnet';

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: opts.timeout || 120000, ...opts },
      (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr), err }));
  });
}

// The newest .NET SDK's major version, e.g. 11. null when none is installed.
async function sdkMajor() {
  const r = await run(DOTNET, ['--list-sdks'], { timeout: 20000 });
  if (r.err && r.err.code === 'ENOENT') return null;
  const majors = [...r.stdout.matchAll(/^(\d+)\.\d+\.\d+/gm)].map((m) => Number(m[1]));
  return majors.length ? Math.max(...majors) : null;
}

// The newest SDK as { version, major, dir }, e.g. dir C:\\Program Files\\dotnet\\sdk\\11.0.101. null when none.
async function newestSdk() {
  const r = await run(DOTNET, ['--list-sdks'], { timeout: 20000 });
  return parseSdks(r.stdout);
}

function parseSdks(text) {
  const all = [...String(text).matchAll(/^((\d+)\.(\d+)\.(\d+)\S*) \[(.+)\]\s*$/gm)]
    .map((m) => ({ version: m[1], major: +m[2], key: [+m[2], +m[3], +m[4], m[1].includes('-') ? 0 : 1], dir: path.join(m[5], m[1]) }));
  all.sort((a, b) => a.key.reduce((d, v, i) => d || b.key[i] - v, 0));
  return all.length ? { version: all[0].version, major: all[0].major, dir: all[0].dir } : null;
}

function tail(text, lines = 25) {
  return String(text).trim().split(/\r?\n/).slice(-lines).join('\n');
}

const building = new Map(); // outDir -> Promise<exe>

// Builds a helper if needed; resolves to its exe.
//   src: folder with the sources; files: their names (the .csproj among them)
//   outDir: where the exe goes; exe: its file name; arch: 'x64' | 'x86'
//   tfm(major): the TargetFramework to build for, e.g. m => `net${m}.0-windows`
//   rid: the runtime to build for; null = a plain .dll for `dotnet exec`, any system
//   what: words for errors ("the VSMicro renderer")
//   props: extra build properties { Name: value }; a change to one builds again
//   versioned: build into <outDir>-<hash of the sources>, so a copy still running keeps its files
function buildHelper({ src, files, outDir: baseDir, exe, arch = 'x64', rid = `win-${arch}`, tfm, what, props = {}, versioned = false }) {
  const hash = crypto.createHash('sha1');
  for (const f of files) hash.update(fs.readFileSync(path.join(src, f)));
  if (Object.keys(props).length) hash.update(JSON.stringify(props));
  const stamp = hash.digest('hex').slice(0, 12);
  const outDir = versioned ? `${baseDir}-${stamp}` : baseDir;
  if (!building.has(outDir)) {
    const p = (async () => {
      const exePath = path.join(outDir, exe);
      const stampFile = path.join(outDir, 'stamp.txt');
      if (fs.existsSync(exePath) && fs.existsSync(stampFile) && fs.readFileSync(stampFile, 'utf8') === stamp) return exePath;
      const major = await sdkMajor();
      if (!major) throw new Error(`${what} needs the .NET SDK (dotnet). Install it from https://dotnet.microsoft.com/download and try again.`);
      const work = outDir + '-src';
      fs.rmSync(work, { recursive: true, force: true });
      fs.mkdirSync(work, { recursive: true });
      let proj = null;
      for (const f of files) {
        let text = fs.readFileSync(path.join(src, f), 'utf8');
        if (/\.csproj$/i.test(f)) {
          proj = path.join(work, f);
          text = text.replace(/<TargetFramework[^>]*>[^<]*<\/TargetFramework>/, `<TargetFramework>${tfm(major)}</TargetFramework>`);
        }
        fs.writeFileSync(path.join(work, f), text);
      }
      const r = await run(DOTNET, ['build', proj, '-c', 'Release', ...(rid ? ['-r', rid, '--self-contained', 'false'] : []),
        ...Object.entries(props).map(([k, v]) => `-p:${k}=${v}`), '-o', outDir, '--nologo', '-v', 'q'], { timeout: 600000 });
      if (r.code !== 0 || !fs.existsSync(exePath)) throw new Error(`Could not build ${what}:\n` + tail(r.stdout + r.stderr));
      fs.writeFileSync(stampFile, stamp);
      if (versioned) cleanOld(baseDir, outDir);
      return exePath;
    })();
    building.set(outDir, p);
    p.catch(() => building.delete(outDir)); // try again next time
  }
  return building.get(outDir);
}

// Removes earlier versioned builds; one still in use stays (Windows will not delete it).
function cleanOld(baseDir, keep) {
  const parent = path.dirname(baseDir), name = path.basename(baseDir);
  let items = [];
  try { items = fs.readdirSync(parent); } catch { return; }
  for (const n of items) {
    const p = path.join(parent, n);
    if (p !== keep && n.startsWith(name + '-') && /^[0-9a-f]{12}(-src)?$/.test(n.slice(name.length + 1))) {
      try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* in use */ }
    }
  }
}

module.exports = { DOTNET, run, sdkMajor, newestSdk, parseSdks, buildHelper, tail };
