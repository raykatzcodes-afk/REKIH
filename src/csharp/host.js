// C# in the editor, main process side: starts the C# helper (src/csharp/helper) for the solution or
// project a file belongs to and passes questions to it. One helper runs per solution, stops after a
// while without questions, and is given the editor's unsaved text so answers match the screen.
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { DOTNET, buildHelper, newestSdk, run, tail } = require('../dotnet');

const SRC = path.join(__dirname, 'helper').replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked');
const SOURCES = ['Program.cs', 'CodeBase.cs', 'Features.cs', 'Actions.cs', 'RekihCSharp.csproj'];
const IDLE_MS = 20 * 60 * 1000, MAX_RUNNING = 3, ANSWER_MS = 180000, RETRY_MS = 60000;

const names = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
const text = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };

// What to load for a file: the solution above it that lists its project, else its project, else
// (a .cs file on its own) the file itself. null for a .razor outside any project.
function targetFor(file) {
  let project = null;
  for (let dir = path.dirname(file), last = null; dir !== last; last = dir, dir = path.dirname(dir)) {
    const here = names(dir);
    if (!project) {
      const p = here.find((n) => /\.csproj$/i.test(n));
      if (p) project = path.join(dir, p);
    }
    if (project) {
      const name = path.basename(project).toLowerCase();
      const sln = here.filter((n) => /\.slnx?$/i.test(n)).sort((a, b) => a.length - b.length)
        .find((n) => text(path.join(dir, n)).toLowerCase().includes(name));
      if (sln) return path.join(dir, sln);
    }
    if (here.includes('.git')) break; // the repository's top folder
  }
  return project || (/\.cs$/i.test(file) ? file : null);
}

// opts: onEvent(target, state) for loading progress; build() -> { command, args } for tests.
function createCsharp(dataDir, { onEvent = () => {}, build = null, idleMs = IDLE_MS } = {}) {
  const running = new Map(); // target -> helper
  const open = new Map(); // file -> the editor's text
  const targets = new Map(); // file -> { target, at }
  const failed = new Map(); // target -> { error, at }: not started again on every key press

  function targetOf(file) {
    const t = targets.get(file);
    if (t && Date.now() - t.at < 10000) return t.target;
    const target = targetFor(file);
    targets.set(file, { target, at: Date.now() });
    return target;
  }

  async function command(target) {
    if (build) return build(target);
    const sdk = await newestSdk();
    if (!sdk) throw new Error('C# features need the .NET SDK (dotnet). Install it from https://dotnet.microsoft.com/download and try again.');
    const roslyn = path.join(sdk.dir, 'DotnetTools', 'dotnet-format');
    if (!fs.existsSync(path.join(roslyn, 'Microsoft.CodeAnalysis.Features.dll'))) throw new Error(`C# features need a newer .NET SDK than ${sdk.version}.`);
    const dll = await buildHelper({
      src: SRC, files: SOURCES, outDir: path.join(dataDir, 'csharp', 'helper'), exe: 'RekihCSharp.dll', rid: null,
      tfm: () => `net${sdk.major}.0`, what: 'the C# helper', props: { RoslynDir: roslyn }, versioned: true,
    });
    return { command: DOTNET, args: ['exec', dll, roslyn, target] };
  }

  function start(target) {
    const h = { target, waiting: new Map(), next: 1, child: null, queue: [], used: Date.now(), dead: false, errors: '' };
    running.set(target, h);
    const send = (o) => { if (h.child) h.child.stdin.write(JSON.stringify(o) + '\n'); else h.queue.push(o); };
    h.send = send;
    h.end = (why) => {
      if (h.dead) return;
      h.dead = true;
      clearInterval(h.timer);
      if (running.get(target) === h) running.delete(target);
      for (const w of h.waiting.values()) w({ error: why });
      h.waiting.clear();
      if (h.child) { try { h.child.kill(); } catch { /* gone */ } }
    };
    for (const [file, t] of open) if (targetOf(file) === target) send({ method: 'text', file, text: t });
    h.timer = setInterval(() => { if (!h.waiting.size && Date.now() - h.used > idleMs) h.end('The C# helper was idle.'); }, Math.min(idleMs, 30000));
    if (h.timer.unref) h.timer.unref();
    onEvent(target, { loading: true });

    command(target).then(({ command: cmd, args }) => {
      if (h.dead) return;
      // Its working folder is REKIH's: a program running in a project's folder would lock it.
      const child = spawn(cmd, args, { windowsHide: true, cwd: fs.existsSync(dataDir) ? dataDir : undefined, stdio: ['pipe', 'pipe', 'pipe'] });
      h.child = child;
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdin.on('error', () => { /* it stopped; 'exit' says so */ });
      child.stderr.on('data', (d) => { h.errors = (h.errors + d).slice(-4000); });
      let rest = '';
      child.stdout.on('data', (d) => {
        const lines = (rest + d).split('\n');
        rest = lines.pop();
        for (const l of lines) {
          let m;
          try { m = JSON.parse(l); } catch { continue; }
          if (m.event === 'state') onEvent(target, m.state);
          else if (h.waiting.has(m.id)) { const done = h.waiting.get(m.id); h.waiting.delete(m.id); done(m); }
        }
      });
      child.on('error', (err) => h.end(`The C# helper did not start: ${err.message}`));
      child.on('exit', () => h.end(('The C# helper stopped. ' + (h.errors.trim().split('\n').pop() || '')).trim()));
      for (const o of h.queue.splice(0)) send(o);
    }).catch((err) => { failed.set(target, { error: err.message, at: Date.now() }); onEvent(target, { loading: false, ok: false, error: err.message }); h.end(err.message); });

    // Keep only a few solutions in memory: the one unused longest goes.
    if (running.size > MAX_RUNNING) {
      const oldest = [...running.values()].filter((x) => x !== h && !x.waiting.size).sort((a, b) => a.used - b.used)[0];
      if (oldest) oldest.end('Another solution took its place.');
    }
    return h;
  }

  // What the editor holds for a file; null once it is closed.
  function setText(file, t) {
    if (t == null) open.delete(file); else open.set(file, t);
    const target = targetOf(file);
    const h = target && running.get(target);
    if (h && !h.dead) h.send({ method: 'text', file, text: t ?? null });
  }

  // -> { result } or { error }. `key`: a newer question with the same key drops the older one.
  const latest = new Map();
  function ask(method, params, key) {
    const target = targetOf(params.file);
    if (!target) return Promise.resolve({ error: 'This file is not part of a C# project.' });
    const bad = failed.get(target);
    if (bad && Date.now() - bad.at < RETRY_MS) return Promise.resolve({ error: bad.error });
    const h = running.get(target) || start(target);
    h.used = Date.now();
    const id = h.next++;
    if (key) {
      const old = latest.get(key);
      if (old && old.h.waiting.has(old.id)) old.h.send({ method: 'cancel', target: old.id });
      latest.set(key, { h, id });
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => { h.waiting.delete(id); h.send({ method: 'cancel', target: id }); resolve({ error: 'The C# helper took too long to answer.' }); }, ANSWER_MS);
      h.waiting.set(id, (m) => {
        clearTimeout(timer);
        h.used = Date.now();
        resolve(m.error ? { error: m.error, detail: m.detail } : m.cancelled ? { cancelled: true } : { result: m.result ?? null, target });
      });
      h.send({ id, method, ...params });
    });
  }

  // `dotnet restore` for the file's solution or project; the helper notices and loads it again.
  async function restore(file) {
    const target = targetOf(file);
    if (!target || /\.cs$/i.test(target)) return { ok: false, error: 'No project found above this file.' };
    const r = await run(DOTNET, ['restore', target, '--nologo', '-v', 'q'], { timeout: 600000, cwd: path.dirname(target) });
    return r.code === 0 ? { ok: true } : { ok: false, error: tail(r.stdout + r.stderr, 3) };
  }

  function stop() { for (const h of [...running.values()]) h.end('REKIH is closing.'); }

  return { ask, setText, restore, targetOf, stop, running };
}

module.exports = { createCsharp, targetFor };
