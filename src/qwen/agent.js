// The local agent of the Qwen tabs: chats with a model through Ollama's API (qwen4-workspace unless
// another is chosen in the app: QWEN_MODEL, OLLAMA_HOST) and gives it tools for the folder it runs
// in (list, read, search; write and run only after you say yes).
// No packages: plain Node (core.commandLine says which Node runs it on each system).
'use strict';
const readline = require('readline');
const { spawn } = require('child_process');
const T = require('./tools');

const MODEL = process.env.QWEN_MODEL || 'qwen4-workspace';
const HOST = (process.env.OLLAMA_HOST || 'http://127.0.0.1:11434').replace(/\/$/, '').replace(/^(?!https?:)/, 'http://');
const CWD = process.cwd();
const RESULT_LIMIT = 12000; // characters of one tool result sent back to the model

const c = {
  dim: (s) => `\x1b[90m${s}\x1b[0m`, green: (s) => `\x1b[38;5;79m${s}\x1b[0m`, yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`, bold: (s) => `\x1b[1m${s}\x1b[0m`, cyan: (s) => `\x1b[36m${s}\x1b[0m`,
};

let think = process.env.QWEN_THINK || 'high';
let messages = [];
let contextSize = 32768;
let model = { context: 32768, options: {}, thinking: true, tools: true }; // from /api/show at start
let used = 0;
let busy = null; // AbortController of the running request

function systemPrompt() {
  const now = new Date();
  return [
    `You are a coding assistant (the model ${MODEL}) running locally on the user's own computer through Ollama.`,
    `Today is ${now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}, local time ${now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}.`,
    `Operating system: ${process.platform === 'win32' ? 'Windows (commands run in PowerShell)' : process.platform === 'darwin' ? 'macOS' : 'Linux'}.`,
    `Working folder: ${CWD}. Paths are relative to it.`,
    ...(model.tools ? [
      'You can see the user\'s files with your tools: list_dir, read_file, search. Use them; never ask the',
      'user to paste a file you can read yourself. write_file and run_command ask the user first.',
      'Read before you edit, keep edits small, and say plainly what you changed.',
    ] : ['You cannot see files here; the user pastes what you need.']),
    'Be brief.',
  ].join('\n');
}

async function api(pathname, body, signal) {
  const res = await fetch(HOST + pathname, { method: 'POST', body: JSON.stringify(body), signal, headers: { 'content-type': 'application/json' } });
  if (!res.ok) throw new Error(`Ollama answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res;
}

async function* lines(res) {
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) yield JSON.parse(line);
    }
  }
  if (buf.trim()) yield JSON.parse(buf);
}

// One model turn, streamed: thinking in grey, the answer in normal text. Returns the message.
async function turn() {
  busy = new AbortController();
  const body = { model: MODEL, messages, stream: true, options: model.options };
  if (model.tools) body.tools = T.SCHEMAS;
  if (model.thinking) body.think = think === 'off' ? false : think;
  const res = await api('/api/chat', body, busy.signal);
  const msg = { role: 'assistant', content: '', thinking: '', tool_calls: [] };
  let state = null; // 'think' | 'say'
  for await (const part of lines(res)) {
    if (part.error) throw new Error(part.error);
    const m = part.message || {};
    if (m.thinking) {
      if (state !== 'think') { process.stdout.write(c.dim('\n· thinking\n')); state = 'think'; }
      msg.thinking += m.thinking;
      process.stdout.write(c.dim(m.thinking));
    }
    if (m.content) {
      if (state !== 'say') { process.stdout.write(state ? '\n\n' : '\n'); state = 'say'; }
      msg.content += m.content;
      process.stdout.write(m.content);
    }
    if (m.tool_calls) msg.tool_calls.push(...m.tool_calls);
    if (part.done) used = (part.prompt_eval_count || 0) + (part.eval_count || 0);
  }
  busy = null;
  process.stdout.write('\n');
  if (!msg.tool_calls.length) delete msg.tool_calls;
  if (!msg.thinking) delete msg.thinking;
  return msg;
}

async function runTool(call) {
  const name = call.function && call.function.name;
  const args = (call.function && call.function.arguments) || {};
  const label = `${name}(${Object.entries(args).filter(([k]) => k !== 'content').map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(', ')})`;
  process.stdout.write(c.cyan(`\n→ ${label.length > 160 ? label.slice(0, 157) + '...' : label}\n`));
  try {
    if (name === 'write_file') {
      const plan = T.describeWrite(CWD, args);
      process.stdout.write(c.yellow(plan) + '\n');
      if (!await ask(c.bold('Write this file? [y/N] '))) return 'The user said no; the file was not written.';
      return T.writeFile(CWD, args);
    }
    if (name === 'run_command') {
      if (!await ask(c.bold(`Run \`${args.command}\`? [y/N] `))) return 'The user said no; the command was not run.';
      return await runCommand(String(args.command || ''));
    }
    return T.run(CWD, name, args);
  } catch (err) {
    return 'Error: ' + err.message;
  }
}

function runCommand(command) {
  return new Promise((resolve) => {
    const win = process.platform === 'win32';
    const child = spawn(win ? 'powershell.exe' : (process.env.SHELL || '/bin/sh'),
      win ? ['-NoLogo', '-NoProfile', '-Command', command] : ['-c', command], { cwd: CWD, env: process.env });
    let out = '';
    const take = (d) => { const s = d.toString(); out += s; process.stdout.write(c.dim(s)); };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const timer = setTimeout(() => { child.kill(); out += '\n(stopped after 120 s)'; }, 120000);
    child.on('close', (code) => { clearTimeout(timer); resolve(`exit code ${code}\n${out}`); });
    child.on('error', (err) => { clearTimeout(timer); resolve('Error: ' + err.message); });
  });
}

async function chat(text) {
  messages.push({ role: 'user', content: text });
  for (let step = 0; step < 25; step++) {
    const msg = await turn();
    messages.push(msg);
    if (!msg.tool_calls) break;
    for (const call of msg.tool_calls) {
      let result = await runTool(call);
      if (result.length > RESULT_LIMIT) result = result.slice(0, RESULT_LIMIT) + `\n... (cut: ${result.length} characters in all; read a smaller part)`;
      messages.push({ role: 'tool', tool_name: call.function.name, content: result });
    }
  }
  const share = used / contextSize;
  const meter = `context ${Math.max(1, Math.round(used / 1024))}k of ${Math.round(contextSize / 1024)}k used`;
  process.stdout.write((share > 0.8 ? c.yellow(`${meter}: nearly full, type /new for a fresh start`) : c.dim(meter)) + '\n');
}

function newSession() {
  messages = [{ role: 'system', content: systemPrompt() }];
  used = 0;
}

const HELP = `${c.bold('Commands')}
  /new            start a fresh conversation (frees the context)
  /think <level>  how hard it thinks: off, low, high (default), xhigh
  /help           this list
  /exit           quit (Ctrl+C stops a running answer; twice at the prompt quits)`;

async function main() {
  let ready = false;
  try {
    const res = await api('/api/show', { model: MODEL });
    model = T.modelSettings(await res.json());
    contextSize = model.context;
    ready = true;
  } catch (err) {
    console.log(c.red(`The model "${MODEL}" is not available at ${HOST}.`));
    if (/ 404/.test(err.message)) {
      try {
        const tags = await (await fetch(HOST + '/api/tags')).json();
        const names = (tags.models || []).map((m) => m.name);
        console.log(names.length ? c.dim(`Models Ollama has: ${names.join(', ')}`) : c.dim('Ollama has no models yet: ollama pull <name>'));
      } catch { /* listed nothing */ }
    } else {
      console.log(c.dim(`(${err.message}) Is Ollama running? Get it from https://ollama.com`));
    }
    console.log(c.dim('Choose the model in REKIH: the bird menu (top left) → Local AI model…'));
  }
  const where = /127\.0\.0\.1|localhost/.test(HOST) ? 'on this PC' : `at ${HOST}`;
  const extras = [`${Math.round(contextSize / 1024)}k context`];
  if (model.thinking) extras.push(`thinking ${think}`);
  console.log(`${c.green(c.bold('Qwen'))} ${c.dim(`· ${MODEL} ${where} · ${extras.join(' · ')}`)}`);
  console.log(c.dim(`Folder: ${CWD}`));
  if (!ready) { /* the messages above say what to do */ }
  else if (model.tools) console.log(c.dim('It can read, list and search files here; it asks before writing a file or running a command. /help for commands.'));
  else console.log(c.yellow('This model cannot use tools, so it can only chat: it cannot see your files. /help for commands.'));
  newSession();
  await loop();
}

// Input: lines wait in a queue until asked for, so typing ahead (or a pipe) loses nothing.
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const queue = [];
let waiting = null;
let ended = false;
rl.on('line', (l) => { if (waiting) { const w = waiting; waiting = null; w(l); } else queue.push(l); });
rl.on('close', () => { ended = true; if (waiting) { const w = waiting; waiting = null; w(null); } });
function nextLine(question) {
  process.stdout.write(question);
  if (queue.length) { const l = queue.shift(); process.stdout.write(l + '\n'); return Promise.resolve(l); }
  if (ended) return Promise.resolve(null);
  return new Promise((r) => { waiting = r; });
}
// ask() in runTool uses the queue too.
async function ask(question) {
  const a = await nextLine(question);
  return a != null && /^y(es)?$/i.test(a.trim());
}

let lastInterrupt = 0;
rl.on('SIGINT', () => {
  if (busy) { busy.abort(); return; }
  if (Date.now() - lastInterrupt < 1500) process.exit(0);
  lastInterrupt = Date.now();
  process.stdout.write(c.dim('\n(Ctrl+C again to quit)') + c.green('\n› '));
});

async function loop() {
  for (;;) {
    const line = await nextLine(c.green('\n› '));
    if (line == null) process.exit(0); // input closed
    const text = line.trim();
    if (!text) continue;
    if (text === '/exit' || text === '/quit') process.exit(0);
    if (text === '/help') { console.log(HELP); continue; }
    if (text === '/new') { newSession(); console.log(c.dim('Fresh conversation.')); continue; }
    if (text.startsWith('/think')) {
      const level = text.split(/\s+/)[1];
      if (!model.thinking) { console.log(c.dim(`${MODEL} has no thinking setting.`)); continue; }
      if (['off', 'low', 'high', 'xhigh'].includes(level)) think = level;
      console.log(c.dim(`Thinking: ${think}`));
      continue;
    }
    try {
      await chat(text);
    } catch (err) {
      busy = null;
      if (err.name === 'AbortError') console.log(c.yellow('\n(stopped)'));
      else console.log(c.red('\n' + err.message));
      // A stopped or failed turn leaves the history as it was before the question.
      while (messages.length > 1 && messages[messages.length - 1].role !== 'user') messages.pop();
      if (messages.length > 1) messages.pop();
    }
  }
}

main();
