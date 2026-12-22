// VSMicro for Blazor: renders a .razor component from the project's last build. A small .NET program
// (razor-helper) turns the component into HTML with the app's own services; here that HTML gets the
// app's style sheets, and `snapshot` (snapshot.js, in Electron) takes the picture. The result has the
// same shape as a WinForms render, so the VSMicro tab shows both the same way.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DOTNET, run, buildHelper, sdkMajor, tail } = require('../dotnet');

const SRC = path.join(__dirname, 'razor-helper').replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked');
const SOURCES = ['Program.cs', 'Names.cs', 'VSMicroRazor.csproj'];
const SKIP = new Set(['bin', 'obj', 'node_modules', '.git', '.vs']);

const readText = (f) => { try { return fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''); } catch { return null; } };
const readJson = (f) => { try { return JSON.parse(readText(f)); } catch { return null; } };

// The project's page files (.razor, .cshtml, .html), for its style sheets and default layout.
function pageFiles(dir, depth = 0, out = []) {
  let items = [];
  try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const d of items) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) { if (depth < 6 && !SKIP.has(d.name.toLowerCase())) pageFiles(p, depth + 1, out); }
    else if (/\.(razor|cshtml|html)$/i.test(d.name)) out.push(p);
  }
  return out;
}

// From the page that holds <html> (App.razor, _Host.cshtml, wwwroot/index.html): its style sheets.
// Understands href="app.css", "~/app.css" and "@Assets["app.css"]".
function styleSheets(text) {
  const out = [];
  for (const m of text.replace(/@\*[\s\S]*?\*@|<!--[\s\S]*?-->/g, '').matchAll(/<link\b(?:@?[\w-]+\s*=\s*(?:"@Assets\["[^"]*"\]"|"[^"]*"|'[^']*')|[^>])*>/gi)) {
    if (!/\brel\s*=\s*["']?stylesheet/i.test(m[0])) continue;
    const h = /\bhref\s*=\s*(?:"@\(?Assets\["([^"]+)"\]\)?"|"([^"]+)"|'([^']+)')/i.exec(m[0]);
    const href = h && (h[1] || h[2] || h[3]);
    if (href && !href.includes('@(')) out.push(href.replace(/^~\//, ''));
  }
  return out;
}

function defaultLayout(texts) {
  for (const t of texts) {
    const m = /\bDefaultLayout\s*=\s*"@?\(?\s*typeof\(\s*([\w.]+)\s*\)/.exec(t);
    if (m) return m[1];
  }
  return null;
}

// Finds the file behind a URL path the way the app's static files do in development: through the
// build's static web assets manifest (scoped CSS, _content/<library>/...), else in wwwroot.
function assetFinder(dll, projectDir) {
  const base = dll.replace(/\.dll$/i, '');
  const manifest = readJson(base + '.staticwebassets.runtime.json');
  const roots = [path.join(projectDir, 'wwwroot'), path.join(path.dirname(dll), 'wwwroot')];
  const inside = (root, rel) => {
    const p = path.resolve(root, rel);
    return p.startsWith(path.resolve(root) + path.sep) && fs.existsSync(p) && fs.statSync(p).isFile() ? p : null;
  };
  return (urlPath) => {
    let parts;
    try { parts = decodeURIComponent(urlPath).split('/').filter(Boolean); } catch { return null; }
    if (!parts.length) return null;
    if (manifest && manifest.Root) {
      let node = manifest.Root;
      const patterns = [];
      for (let i = 0; node; i++) {
        for (const p of node.Patterns || []) patterns.push([p, parts.slice(i)]);
        if (i === parts.length) break;
        const kids = node.Children || {};
        const key = Object.keys(kids).find((k) => k.toLowerCase() === parts[i].toLowerCase());
        node = key ? kids[key] : null;
      }
      if (node && node.Asset) {
        const hit = inside(manifest.ContentRoots[node.Asset.ContentRootIndex], node.Asset.SubPath);
        if (hit) return hit;
      }
      for (const [p, rest] of patterns.reverse()) {
        const hit = rest.length && inside(manifest.ContentRoots[p.ContentRootIndex], rest.join('/'));
        if (hit) return hit;
      }
    }
    for (const r of roots) { const hit = inside(r, parts.join('/')); if (hit) return hit; }
    return null;
  };
}

const escapeAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

// A component's HTML as a whole page. App.razor already is one.
function wholePage(html, sheets) {
  if (/^\s*(<!doctype|<html)/i.test(html)) return html;
  const links = sheets.map((h) => `<link rel="stylesheet" href="${escapeAttr(h)}">`).join('\n');
  return `<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"><base href="/">\n${links}\n</head><body>${html}</body></html>`;
}

// The project's .NET version, e.g. 10, from its runtime config or its output folder's name.
function targetMajor(dll, config) {
  const m = /^net(\d+)\./.exec((config && config.runtimeOptions && config.runtimeOptions.tfm) || '') || /[\\/]net(\d+)\.\d+/.exec(dll);
  return m ? Number(m[1]) : null;
}

function staleSources(file, dll) {
  const built = fs.statSync(dll).mtimeMs;
  return [file, file + '.cs', file + '.css'].filter((f) => { try { return fs.statSync(f).mtimeMs > built; } catch { return false; } });
}

const pad = (n) => String(n).padStart(2, '0');
const stampOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

// file: the .razor; dll: its project's newest build; proj: its .csproj; root: REKIH's vsmicro folder.
async function renderHtml({ file, dll, proj, root }) {
  if (/^_imports\.razor$/i.test(path.basename(file))) return { ok: false, error: '_Imports.razor only holds @using lines for the other components: there is nothing to draw.' };
  if (!proj) return { ok: false, error: 'No .csproj found above this file.' };
  if (!dll) return { ok: false, error: `${path.basename(proj)} has no build yet. Press Build to build it.` };
  const projectDir = path.dirname(proj);
  const base = dll.replace(/\.dll$/i, '');
  const config = readJson(base + '.runtimeconfig.json');
  const major = targetMajor(dll, config) || await sdkMajor();
  if (major && major < 8) return { ok: false, error: `This project is built for .NET ${major}. Blazor previews need .NET 8 or newer.` };

  const frameworks = config ? [].concat(config.runtimeOptions.frameworks || [], config.runtimeOptions.framework || []) : [];
  const isApp = frameworks.some((f) => f.name === 'Microsoft.AspNetCore.App') && fs.existsSync(base + '.deps.json');
  const helper = await buildHelper({
    src: SRC, files: SOURCES, outDir: path.join(root, `razor-net${major}`), exe: 'VSMicroRazor.dll', rid: null,
    tfm: () => `net${major}.0`, what: 'the VSMicro Blazor renderer',
  });

  const texts = pageFiles(projectDir).map(readText).filter(Boolean);
  const shell = texts.find((t) => /<html\b/i.test(t) && styleSheets(t).length) || '';
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vsmicro-razor-'));
  try {
    for (const dir of [path.dirname(dll), projectDir]) {
      for (const n of fs.readdirSync(dir)) if (/^appsettings.*\.json$/i.test(n)) fs.copyFileSync(path.join(dir, n), path.join(work, n));
    }
    const out = path.join(work, 'vsmicro-result.json');
    const host = isApp ? ['exec', '--depsfile', base + '.deps.json', '--runtimeconfig', base + '.runtimeconfig.json'] : ['exec'];
    const env = {
      ...process.env, ASPNETCORE_ENVIRONMENT: 'VSMicro', DOTNET_ENVIRONMENT: 'VSMicro', ASPNETCORE_CONTENTROOT: work, DOTNET_CONTENTROOT: work,
      ASPNETCORE_APPLICATIONNAME: path.basename(base), DOTNET_NOLOGO: '1',
    };
    const r = await run(DOTNET, [...host, helper, file, dll, out, projectDir, defaultLayout(texts) || '-', isApp ? 'app' : 'library'], { timeout: 90000, cwd: work, env });
    const res = readJson(out) || {
      ok: false, warnings: [],
      error: r.err && r.err.killed ? 'The component took over 90 seconds to render, so it was stopped.' : 'The renderer gave no answer.\n' + tail(r.stdout + r.stderr),
    };
    const stale = staleSources(file, dll).map((f) => `${path.basename(f)} changed after the last build: the preview shows the build, not your edits. Build the project to update it.`);
    res.warnings = [...stale, ...(res.warnings || [])];
    res.assembly = dll;
    res.builtAt = stampOf(fs.statSync(dll).mtime);
    res.razor = true;
    if (res.ok) res.page = wholePage(res.html, styleSheets(shell));
    delete res.html;
    return res;
  } finally {
    try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 }); } catch { /* still in use: the system clears it */ }
  }
}

module.exports = { renderHtml, styleSheets, defaultLayout, assetFinder, wholePage, targetMajor };
