// Runs the tests of a file, or one test, with `dotnet test`, and reads what came of them.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { DOTNET, tail } = require('./dotnet');
const { projectOf } = require('./vsmicro/host');
const { parseBuild } = require('./msbuild');

const unxml = (s) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|quot|apos|amp));/gi, (_, h, d, n) => (h ? String.fromCodePoint(parseInt(h, 16)) : d ? String.fromCodePoint(+d) : { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[n.toLowerCase()]));
const attr = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? unxml(m[1]) : ''; };
const inner = (xml, tag) => { const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml); return m ? unxml(m[1]).trim() : ''; };

// A .trx results file -> [{ name, method, outcome: 'passed' | 'failed' | 'skipped', ms, message, stack, output, file, line }].
function parseTrx(xml) {
  const methods = new Map(); // test id -> Class.Method
  for (const m of xml.matchAll(/<UnitTest\b([^>]*)>([\s\S]*?)<\/UnitTest>/g)) {
    const t = /<TestMethod\b[^>]*>/.exec(m[2]);
    if (t) methods.set(attr(m[1], 'id'), `${attr(t[0], 'className').split(',')[0]}.${attr(t[0], 'name').replace(/\(.*/s, '')}`);
  }
  const out = [];
  for (const m of xml.matchAll(/<UnitTestResult\b([^>]*?)(?:\/>|>([\s\S]*?)<\/UnitTestResult>)/g)) {
    const body = m[2] || '', stack = inner(body, 'StackTrace');
    const o = attr(m[1], 'outcome');
    // The first place in the stack that is in a file of the project: where the check failed.
    const at = /\bin (.+?):line (\d+)/.exec(stack);
    const time = /^(\d+):(\d+):([\d.]+)/.exec(attr(m[1], 'duration'));
    out.push({
      name: attr(m[1], 'testName'), method: methods.get(attr(m[1], 'testId')) || '',
      outcome: o === 'Passed' ? 'passed' : o === 'NotExecuted' ? 'skipped' : 'failed',
      ms: time ? Math.round((+time[1] * 3600 + +time[2] * 60 + +time[3]) * 1000) : 0,
      message: inner(body, 'Message'), stack, output: inner(body, 'StdOut'), file: at ? at[1] : null, line: at ? +at[2] : 0,
    });
  }
  return out;
}

// what: { classes: ['Ns.SlotTests'] } or { method: 'Ns.SlotTests.Adds' } -> dotnet test's --filter.
function filterFor(what) {
  const esc = (s) => s.replace(/[\\()&|=!~]/g, '\\$&');
  return what.method ? `FullyQualifiedName=${esc(what.method)}` : what.classes.map((c) => `FullyQualifiedName~${esc(c)}.`).join('|');
}

function createTests({ command = DOTNET, timeout = 600000 } = {}) {
  let now = null; // the run going on: { child, stopped }

  // -> { ok: true, project, tests } (some may have failed), or { ok: false, error?, problems?, output?, stopped? }.
  async function run(file, what) {
    if (now) return { ok: false, error: 'Tests are already running.' };
    const project = projectOf(file);
    if (!project) return { ok: false, error: 'No .csproj found above this file.' };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rekih-tests-'));
    const me = now = { child: null, stopped: false };
    try {
      const args = ['test', project, '--nologo', '-v', 'q', '--filter', filterFor(what), '--logger', 'trx', '--results-directory', dir];
      const r = await new Promise((resolve) => {
        me.child = execFile(command, args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024, cwd: path.dirname(project) }, (err, stdout, stderr) => resolve({ err, text: String(stdout) + String(stderr) }));
        me.timer = setTimeout(() => { me.late = true; kill(me); }, timeout);
      });
      clearTimeout(me.timer);
      if (me.late) return { ok: false, project, error: `The tests were stopped after ${Math.round(timeout / 60000)} minutes.` };
      if (me.stopped) return { ok: false, project, stopped: true };
      if (r.err && r.err.code === 'ENOENT') return { ok: false, project, error: 'The .NET SDK (dotnet) is not installed.' };
      const tests = fs.readdirSync(dir).filter((n) => /\.trx$/i.test(n)).flatMap((n) => parseTrx(fs.readFileSync(path.join(dir, n), 'utf8')));
      if (tests.length) return { ok: true, project, tests };
      const problems = parseBuild(r.text, path.dirname(project)).filter((p) => p.severity === 'error');
      if (r.err) return { ok: false, project, problems, output: tail(r.text, 40) };
      return { ok: true, project, tests: [], output: tail(r.text, 10) };
    } catch (err) {
      return { ok: false, project, error: err.message };
    } finally {
      now = null;
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* still in use */ }
    }
  }

  // The tests run in a program that dotnet starts, so the whole family has to go.
  function kill(me) {
    if (!me.child || !me.child.pid) return;
    if (process.platform === 'win32') execFile('taskkill', ['/PID', String(me.child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    else me.child.kill();
  }

  function stop() { if (now) { now.stopped = true; kill(now); } }

  return { run, stop, running: () => !!now };
}

module.exports = { createTests, parseTrx, filterFor };
