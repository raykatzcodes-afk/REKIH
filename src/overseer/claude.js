// The overseer's Claude brain: the same looks and questions as the local model, through the Claude
// Code CLI (`claude -p`), on your own Claude sign-in. Each call is a fresh, locked-down session:
//  - --safe-mode: none of your hooks, plugins, CLAUDE.md or MCP servers;
//  - --tools Read (only to open the screenshot), everything else denied, run from the screenshots folder;
//  - --no-session-persistence: the calls do not clutter `claude --resume`.
// The prompt goes in on stdin (Windows caps a command line at 32k characters).
'use strict';
const { spawn } = require('child_process');

const BIN = process.env.REKIH_CLAUDE || 'claude';
const DEFAULT_MODEL = 'sonnet';
const SYSTEM = 'You are the overseer in REKIH, a developer\'s AI workspace. Follow the instructions at the top of the message.';

// The chat messages the overseer builds (system, earlier questions and answers, the new one) as one
// prompt. `shot`: the screenshot's file path, or null.
function flatten(messages, shot) {
  const out = [];
  const sys = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  if (sys) out.push('# Instructions and what the workspace shows\n\n' + sys);
  const rest = messages.filter((m) => m.role !== 'system');
  const last = rest.pop();
  if (rest.length) {
    out.push('# Earlier in this conversation\n\n' + rest.map((m) => `${m.role === 'user' ? 'Developer' : 'You'}: ${m.content}`).join('\n\n'));
  }
  if (last) out.push('# Now\n\n' + last.content);
  if (shot) out.push(`The screenshot of the whole REKIH window is the file ${shot}. Open it with the Read tool first.`);
  return out.join('\n\n');
}

function args({ model, shot, json, schema, effort }) {
  const a = ['-p', '--safe-mode', '--no-session-persistence', '--system-prompt', SYSTEM, '--model', model || DEFAULT_MODEL];
  if (shot) a.push('--tools', 'Read', '--allowedTools', 'Read', '--permission-mode', 'dontAsk');
  else a.push('--tools', '');
  if (json) a.push('--output-format', 'json', '--json-schema', JSON.stringify(schema));
  else a.push('--output-format', 'stream-json', '--verbose', '--include-partial-messages');
  if (effort) a.push('--effort', effort);
  return a;
}

// Runs claude with the prompt on stdin. onLine gets each stdout line (stream-json). Rejects on a
// failed start, a non-zero exit with no output, or the signal.
function run(argv, input, { cwd, signal, onLine, timeoutMs = 5 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    let p;
    try { p = spawn(BIN, argv, { cwd, windowsHide: true }); } catch (err) { reject(err); return; }
    let out = '';
    let err = '';
    let buf = '';
    const kill = () => { try { p.kill(); } catch { /* gone */ } };
    const timer = setTimeout(() => { kill(); const e = new Error('No answer within 5 minutes.'); e.name = 'TimeoutError'; reject(e); }, timeoutMs);
    if (signal) signal.addEventListener('abort', () => { kill(); const e = new Error('Stopped.'); e.name = 'AbortError'; reject(e); }, { once: true });
    p.on('error', (e) => { clearTimeout(timer); reject(e.code === 'ENOENT' ? new Error('The claude command was not found. Install Claude Code (https://claude.com/claude-code) and sign in.') : e); });
    p.stdout.on('data', (d) => {
      out += d;
      if (!onLine) return;
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) onLine(line); }
    });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (onLine && buf.trim()) onLine(buf.trim());
      if (code !== 0 && !out.trim()) reject(new Error((err.trim() || `claude exited with code ${code}`).split('\n')[0].slice(0, 300)));
      else resolve({ code, out, err });
    });
    p.stdin.on('error', () => { /* it exited early: close reports why */ });
    p.stdin.end(input);
  });
}

// "26% of your 5-hour limit used", from the rate-limit event.
function usageText(info) {
  if (!info) return null;
  const windows = info.unifiedWindows || {};
  const five = windows.five_hour || (info.rateLimitType === 'five_hour' ? info : null);
  const u = five && typeof five.utilization === 'number' ? five.utilization : null;
  if (u == null) return info.status && info.status !== 'allowed' ? `Claude limit: ${info.status}` : null;
  return `${Math.round(u * 100)}% of your 5-hour Claude limit used`;
}

function readResult(line, into) {
  let e;
  try { e = JSON.parse(line); } catch { return null; }
  if (e.type === 'rate_limit_event') into.usage = usageText(e.rate_limit_info) || into.usage;
  if (e.type === 'result') {
    into.cost = (into.cost || 0) + (e.total_cost_usd || 0);
    if (e.is_error) into.error = String(e.result || e.subtype || 'Claude reported an error').slice(0, 300);
  }
  return e;
}

// Is claude there? Returns its version, or throws with what to do.
async function check() {
  const r = await run(['--version'], '', { timeoutMs: 20000 });
  return r.out.trim().split('\n')[0];
}

// One look: the board as JSON (the schema is enforced by claude). Returns { text, usage, cost }.
async function look({ messages, schema, model, shot, cwd, signal }) {
  const into = {};
  const r = await run(args({ model, shot, json: true, schema, effort: 'low' }), flatten(messages, shot), { cwd, signal });
  let j;
  try { j = JSON.parse(r.out); } catch { throw new Error(`claude answered something that is not JSON: ${r.out.slice(0, 160)}`); }
  readResult(JSON.stringify(j), into);
  if (j.is_error) throw new Error(String(j.result || 'Claude reported an error').slice(0, 300));
  const text = j.structured_output ? JSON.stringify(j.structured_output) : String(j.result || '');
  return { text, cost: into.cost };
}

// One question, streamed: onText(delta), onThinking(delta). Returns { usage, cost, error }.
async function ask({ messages, model, shot, cwd, signal, onText, onThinking }) {
  const into = {};
  await run(args({ model, shot }), flatten(messages, shot), {
    cwd, signal,
    onLine: (line) => {
      const e = readResult(line, into);
      if (!e || e.type !== 'stream_event' || !e.event || !e.event.delta) return;
      const d = e.event.delta;
      if (d.type === 'text_delta' && d.text) onText(d.text);
      if (d.type === 'thinking_delta' && d.thinking) onThinking(d.thinking);
    },
  });
  return into;
}

module.exports = { flatten, args, run, check, look, ask, usageText, DEFAULT_MODEL, BIN };
