// `rekih client`: the overseer. Runs in any terminal and keeps a live board of every agent in REKIH,
// and answers questions about them.
// While it runs, REKIH saves a screenshot and the text of each tab once a minute (src/overseer/capture.js).
// This reads them, works out what it can on its own (stopped, asking you something, busy, quiet) and
// asks the local model (Ollama, the one chosen in REKIH) to read the screenshot and the terminals:
// what each agent is doing, which projects are moving, what needs you, and the next move.
// Questions typed at the bottom go to the same model with thinking on; /why shows its reasoning.
// Everything stays on this computer unless REKIH points at another Ollama.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const B = require('./board');
const { safeModel, safeHost } = require('../renderer/layout');
const { modelSettings } = require('../qwen/tools');
const { formatLines } = require('../renderer/termlog');
const P = require('./projects');
const Cmd = require('./commands');
const Claude = require('./claude');

const HELP = `rekih client: the overseer. A live board of every agent running in REKIH and of the projects
you track, and answers about them.

  rekih client [options]     the overseer with the brain you used last (the local model at first)
  rekih claude [options]     the overseer with Claude as its brain, through the Claude Code CLI

  --brain qwen|claude  which brain reads the workspace: the local model (Ollama) or Claude. Remembered.
  --model <name>   the brain's model: an Ollama model (default: the one chosen in REKIH), or for Claude
                   sonnet (default), opus, haiku or a full model name
  --every <sec>    how often REKIH takes a screenshot, 20 to 600 (default 60)
  --no-bell        no bell when an agent starts waiting for you
  --once           take one look, print the board and stop
  --ask "<text>"   ask one question, print the answer (and the reasoning) and stop
  --dir <folder>   REKIH's data folder (default: found by itself)

In the board: type a question and press Enter, or a command (/help lists them all):
  /next   what to do next, in order, with the reasons    /why   the reasoning behind the last answer
  /projects  the table of your projects                  /focus <project>  the one you are on now
  /todo, /done, /goal, /step, /note, /track, /standup     /look  a fresh look now (also Ctrl+R)
  /brain claude|qwen [model]  switch the brain while it runs
  /clear  forget the conversation    /quit  stop (also Ctrl+C)    Esc stops an answer; PgUp/PgDn scroll
REKIH shows "Overseer watching" while this runs.

With Claude, each look and question is a one-off "claude -p" call on your Claude sign-in (it counts
toward your plan's limits; the status line shows how much of your 5-hour limit is used). Those calls
run locked down: no hooks, plugins or CLAUDE.md, no tools but Read for the screenshot, nothing saved.
Looks happen only when something changed.

The project commands also work on their own, without the board: rekih projects, rekih focus <p>,
rekih todo <p> <text>, rekih standup … (rekih help lists them).`;

const HINT = 'Ask anything · /next · /projects · /focus · /todo · /standup · /help all commands · Ctrl+R look · Ctrl+C quit';
const GIT_EVERY_MS = 30 * 1000;
const STRETCH_MS = 90 * 60 * 1000;

// The overseer's journal (journal.md) since a time, for the stand-up: "## <date>" starts a run,
// "- HH:MM text" lines follow.
function journalSince(text, since) {
  const out = [];
  let day = null;
  for (const line of String(text || '').split('\n')) {
    const h = /^## (\d{1,2})\/(\d{1,2})\/(\d{4}), (\d{1,2}):(\d{2})/.exec(line);
    if (h) { day = new Date(Number(h[3]), Number(h[2]) - 1, Number(h[1])); continue; }
    const m = /^- (\d{1,2}):(\d{2}) (.*)$/.exec(line);
    if (!m || !day) continue;
    const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), Number(m[1]), Number(m[2])).getTime();
    if (at >= since && !/^Q: |overseer (started|stopped)/.test(m[3])) out.push(`${m[1]}:${m[2]} ${m[3]}`);
  }
  return out.slice(-80).join('\n');
}

// The focus line under the board's title.
function focusLine(reg, now) {
  if (!reg.focus) return null;
  const p = reg.projects.find((x) => x.name === reg.focus.name);
  const C = P.C;
  const run = now - reg.focus.since;
  const bits = [`${C.magenta}${C.bold}◉ Focus${C.reset} ${C.bold}${reg.focus.name}${C.reset}`,
    `${P.agoShort(run)}${C.dim} (today ${P.agoShort(P.focusTime(reg, reg.focus.name, P.startOfDay(now), now))})${C.reset}`];
  if (p) {
    const open = P.openTodos(p);
    if (p.next) bits.push(`next: ${p.next}`);
    else if (open[0]) bits.push(`next: ☐ ${open[0].text}`);
    if (open.length) bits.push(`${C.dim}${open.length} to-do${open.length > 1 ? 's' : ''}${C.reset}`);
  }
  if (run > STRETCH_MS) bits.push(`${C.dim}${P.agoShort(run)} in: stand up, drink some water${C.reset}`);
  return bits.join(`${C.dim} · ${C.reset}`);
}

function parseArgs(argv) {
  const o = { every: 60, bell: true, once: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--model') o.model = argv[++i];
    else if (a === '--brain') {
      o.brain = String(argv[++i] || '').toLowerCase();
      if (o.brain === 'ollama' || o.brain === 'local') o.brain = 'qwen';
      if (!['qwen', 'claude'].includes(o.brain)) o.error = `--brain is qwen or claude, not "${o.brain}"`;
    }
    else if (a === '--every') o.every = Number(argv[++i]);
    else if (a === '--dir') o.dir = argv[++i];
    else if (a === '--ask') o.ask = String(argv[++i] || '').trim() || B.NEXT_QUESTION;
    else if (a === '--no-bell') o.bell = false;
    else if (a === '--once') o.once = true;
    else if (a === '-h' || a === '--help') o.help = true;
    else { o.error = `Unknown option: ${a}`; }
  }
  if (!Number.isFinite(o.every)) o.every = 60;
  o.every = Math.min(600, Math.max(20, Math.round(o.every)));
  return o;
}

// Turns what the keyboard sent into actions: text typed, Enter, Backspace, special keys.
// Escape sequences (arrows, PgUp) arrive whole in one chunk; unknown ones are ignored.
function readKeys(chunk) {
  const out = [];
  const s = String(chunk);
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\x1b') {
      const rest = s.slice(i);
      const m = /^\x1b(\[[0-9;]*[~A-Za-z]|O[A-Za-z])/.exec(rest);
      if (m) {
        if (m[1] === '[5~') out.push({ key: 'pageup' });
        else if (m[1] === '[6~') out.push({ key: 'pagedown' });
        i += m[0].length - 1;
      } else out.push({ key: 'escape' });
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\n' && s[i - 1] === '\r') continue;
      out.push({ key: 'enter' });
    } else if (ch === '\x7f' || ch === '\b') out.push({ key: 'backspace' });
    else if (ch === '\x03') out.push({ key: 'ctrl-c' });
    else if (ch === '\x12') out.push({ key: 'ctrl-r' });
    else if (ch === '\x15') out.push({ key: 'ctrl-u' });
    else if (ch >= ' ') {
      const last = out[out.length - 1];
      if (last && last.text != null) last.text += ch; else out.push({ text: ch });
    }
  }
  return out;
}

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const writeJson = (file, data) => { const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(data, null, 1)); fs.renameSync(tmp, file); };
const clock = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const unreachable = (err) => err.name === 'TimeoutError' || /fetch failed|ECONNREFUSED/.test(String(err && err.message));

// Ollama streams one JSON object per line.
async function* ndjson(res) {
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

// extra (from `rekih standup`): { ask, label, noWait } asks one question without waiting for REKIH.
async function main(argv, extra = {}) {
  const args = { ...parseArgs(argv), ...(extra.ask ? { ask: extra.ask } : {}) };
  if (args.help) { console.log(HELP); return; }
  if (args.error) { console.error(args.error + '\n\n' + HELP); process.exitCode = 2; return; }

  const data = args.dir || B.dataDir(process.platform, process.env, os.homedir());
  const dir = path.join(data, 'overseer');
  fs.mkdirSync(dir, { recursive: true });
  const ws = readJson(path.join(data, 'workspace.json')) || {};
  // The brain: the local model through Ollama ("qwen", the default) or Claude through the Claude Code
  // CLI ("claude", `rekih claude`). The choice is remembered in overseer/settings.json; --model sets
  // the model of the brain in use.
  const settingsFile = path.join(dir, 'settings.json');
  const saved = readJson(settingsFile) || {};
  const brain = { name: args.brain || saved.brain || 'qwen', claudeModel: saved.claudeModel || Claude.DEFAULT_MODEL };
  if (brain.name === 'claude' && args.model) brain.claudeModel = String(args.model).replace(/[^\w.\-:[\]]/g, '').slice(0, 60) || Claude.DEFAULT_MODEL;
  const saveBrain = () => { try { writeJson(settingsFile, { ...readJson(settingsFile), brain: brain.name, claudeModel: brain.claudeModel }); } catch { /* next time */ } };
  if (args.brain || (brain.name === 'claude' && args.model)) saveBrain();
  const model = safeModel((brain.name === 'qwen' && args.model) || ws.localModel);
  const host = safeHost(process.env.OLLAMA_HOST && !ws.ollamaHost ? process.env.OLLAMA_HOST : ws.ollamaHost);
  const started = Date.now();
  const batch = args.once || !!args.ask; // one job, plain output, then stop
  const isClaude = () => brain.name === 'claude';
  const brainLabel = () => (isClaude() ? `Claude (${brain.claudeModel}) via the claude CLI` : model);

  const state = {
    snapshot: null, tracked: {}, board: readJson(path.join(dir, 'board.json')), events: [],
    info: { model: brainLabel(), status: 'Starting…' }, lastLook: 0, looking: false, lookWanted: true, settings: null,
  };
  const chat = { history: [], busy: null, input: '', scroll: 0, note: '' };
  let wantAt = started; // asks REKIH for a screenshot straight away

  // ---- the project tracker (projects.json): facts from git and from which tabs run where ----
  const home = os.homedir();
  const regFile = path.join(dir, 'projects.json');
  const proj = { reg: P.loadRegistry(regFile), gits: {}, scan: null, gitAt: 0 };
  const saveReg = () => { try { P.saveRegistry(regFile, proj.reg); } catch (err) { chat.note = `Could not save projects: ${err.message}`; } };
  const byProject = () => P.agentsByProject(proj.reg, state.snapshot, state.tracked, B.agentKind, B.isAgent, process.platform, home);
  async function refreshGits() {
    const pairs = await Promise.all(proj.reg.projects.map(async (p) => [p.name, await P.gitInfo(p.path, home)]));
    proj.gits = Object.fromEntries(pairs);
    proj.gitAt = Date.now();
    draw();
  }
  const projectsText = () => P.describeProjects(proj.reg, proj.gits, byProject(), Date.now());
  function projectView(width) {
    const now = Date.now();
    // Another `rekih` (todo, focus …) may have changed the file: read it again when it did.
    try {
      const m = fs.statSync(regFile).mtimeMs;
      if (m !== proj.mtime) { if (proj.mtime) proj.reg = P.loadRegistry(regFile); proj.mtime = m; }
    } catch { /* not saved yet */ }
    if (!proj.reg.projects.length) return null;
    const groups = byProject();
    return {
      focus: focusLine(proj.reg, now),
      table: P.boardTable(proj.reg, proj.gits, groups, now, width),
      alerts: P.flowAlerts(proj.reg, proj.gits, groups, now),
    };
  }

  // ---- heartbeat: REKIH captures only while this file is fresh ----
  const beat = () => {
    if (extra.noWait) return; // `rekih standup` needs no screenshots
    try { writeJson(path.join(dir, 'client.json'), { at: Date.now(), pid: process.pid, every: args.every, wantAt }); } catch { /* next time */ }
  };
  beat();
  const beatTimer = setInterval(beat, 10000);

  // The journal also goes into REKIH's session log while logging is on there (bird menu > Logging):
  // REKIH says in current-log.json which file it is writing.
  const sessionLog = () => {
    const cur = readJson(path.join(data, 'current-log.json'));
    if (!cur || typeof cur.file !== 'string') return null;
    try { process.kill(cur.pid, 0); } catch (err) { if (err.code === 'ESRCH') return null; }
    return cur.file;
  };
  const journal = (line) => {
    try { fs.appendFileSync(path.join(dir, 'journal.md'), line + '\n'); } catch { /* ignore */ }
    const file = sessionLog();
    if (!file) return;
    // The log line has its own time: the journal's Markdown marks and dates are dropped.
    const lines = line.split('\n')
      .map((l) => l.replace(/^\s*(##\s*|-\s*)/, '').replace(/^\d{1,2}\/\d{1,2}\/\d{4}, \d{1,2}:\d{2}(:\d{2})?:?\s*|^\d{1,2}:\d{2}(:\d{2})?\s+/, '').trimEnd())
      .filter(Boolean);
    try { fs.appendFileSync(file, formatLines(new Date(), 'overseer', lines) + '\n'); } catch { /* ignore */ }
  };
  journal(`\n## ${new Date().toLocaleString('en-GB')}: overseer started (${brainLabel()})`);

  // ---- the model ----
  async function checkModel() {
    if (isClaude()) {
      try {
        await Claude.check();
        state.settings = { claude: true, vision: true, thinking: true };
        state.info.vision = true;
        return true;
      } catch (err) {
        state.settings = null;
        state.info.problem = err.message;
        return false;
      }
    }
    try {
      const res = await fetch(host + '/api/show', { method: 'POST', body: JSON.stringify({ model }), signal: AbortSignal.timeout(8000) });
      if (res.status === 404) throw new Error(`Ollama has no model "${model}". Pick one in REKIH (bird menu, Local AI model) or pass --model.`);
      if (!res.ok) throw new Error(`Ollama answered ${res.status}`);
      const info = await res.json();
      const caps = Array.isArray(info.capabilities) ? info.capabilities : [];
      state.settings = { ...modelSettings(info), vision: caps.includes('vision') };
      state.info.vision = state.settings.vision;
      return true;
    } catch (err) {
      state.settings = null;
      state.info.problem = unreachable(err) ? `Ollama is not answering at ${host}. Showing what the terminals say on their own.` : err.message;
      return false;
    }
  }

  const shotPath = () => {
    const shot = state.snapshot && state.snapshot.shot && path.join(dir, 'shots', state.snapshot.shot);
    return state.settings && state.settings.vision && shot && fs.existsSync(shot) ? shot : null;
  };
  // Ollama takes the picture itself (base64); Claude opens the file (its path).
  const latestImage = () => {
    const shot = shotPath();
    if (!shot) return null;
    return isClaude() ? shot : fs.readFileSync(shot).toString('base64');
  };
  const claudeCwd = () => (fs.existsSync(path.join(dir, 'shots')) ? path.join(dir, 'shots') : dir);
  const noteUsage = (r) => {
    if (r && r.usage) state.info.usage = r.usage;
    if (r && r.cost) state.info.cost = (state.info.cost || 0) + r.cost;
  };

  async function look() {
    if (state.looking || !state.snapshot) return;
    if (!state.settings && !(await checkModel())) { draw(); return; }
    state.looking = true;
    state.lookWanted = false;
    delete state.info.problem;
    draw();
    const t0 = Date.now();
    try {
      const messages = B.buildMessages(state.snapshot, state.tracked, state.board, Date.now(), latestImage(), projectsText());
      let content;
      if (isClaude()) {
        const r = await Claude.look({ messages, schema: B.SCHEMA, model: brain.claudeModel, shot: shotPath(), cwd: claudeCwd() });
        noteUsage(r);
        content = r.text;
      } else {
        const body = {
          model, messages, stream: false, format: B.SCHEMA, keep_alive: '15m',
          options: { ...state.settings.options, num_predict: 2000, temperature: 0.2 },
        };
        if (state.settings.thinking) body.think = false;
        const res = await fetch(host + '/api/chat', {
          method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(5 * 60 * 1000),
        });
        if (!res.ok) throw new Error(`Ollama answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
        const out = await res.json();
        content = out.message && out.message.content;
      }
      const board = B.parseBoard(content);
      if (!board) throw new Error('the model\'s answer was not a board; trying again next time');
      const oldAlerts = new Set(((state.board && state.board.alerts) || []));
      state.board = { ...board, at: Date.now() };
      writeJson(path.join(dir, 'board.json'), state.board);
      journal(`- ${clock(Date.now())} ${board.headline}`);
      for (const a of board.alerts) if (!oldAlerts.has(a)) journal(`  - ! ${a}`);
      if (board.next) journal(`  - next: ${board.next.action} (${board.next.why})`);
      state.lastLook = Date.now();
      state.info.took = Math.round((Date.now() - t0) / 1000);
    } catch (err) {
      state.info.problem = err.name === 'TimeoutError' ? 'The model took over 5 minutes; trying again next time.'
        : unreachable(err) ? `Ollama is not answering at ${host}.` : err.message;
      if (unreachable(err) || /no model/.test(String(err.message))) state.settings = null;
    } finally {
      state.looking = false;
      draw();
      // Ctrl+R during a look: the fresh screenshot came in meanwhile, so look again now.
      if (state.lookWanted && state.snapshot && state.snapshot.at > t0 - 1000) look();
    }
  }

  function lookNow() {
    wantAt = Date.now();
    state.lookWanted = true;
    beat();
    chat.note = state.looking ? 'Taking a fresh screenshot; the look starts as soon as the current one ends.' : 'Taking a fresh screenshot…';
    draw();
  }

  // ---- questions ----
  // label: what to show for the question (a command such as /standup sends a long question with facts).
  async function ask(question, label) {
    if (chat.busy) { chat.note = 'Still answering. Esc stops it.'; draw(); return null; }
    const ex = { q: question, label, a: '', thinking: '', at: Date.now(), done: false, error: null, why: false };
    chat.history.push(ex);
    chat.scroll = 0;
    chat.note = '';
    if (!state.settings && !(await checkModel())) {
      ex.error = state.info.problem;
      ex.done = true;
      draw();
      return ex;
    }
    const ctl = new AbortController();
    chat.busy = ctl;
    draw();
    const timer = setInterval(draw, 1000); // the "thinking for N s" counter
    try {
      const messages = B.buildQuestion(state.snapshot, state.tracked, state.board, state.events, chat.history.slice(0, -1), question, Date.now(), latestImage(), projectsText());
      let last = 0;
      // Each piece of the answer as it arrives, from either brain.
      const part = (thinking, content) => {
        if (thinking) { if (!ex.thoughtFrom) ex.thoughtFrom = Date.now(); ex.thinking += thinking; }
        if (content) { if (!ex.firstText) ex.firstText = Date.now(); if (ex.thoughtFrom && !ex.thoughtTo) ex.thoughtTo = Date.now(); ex.a += content; }
        if (batch) {
          if (thinking) process.stdout.write(`\x1b[90m${thinking}\x1b[0m`);
          if (content) { if (!last) process.stdout.write('\n\n'); last = 1; process.stdout.write(content); }
        } else if (Date.now() - last > 120) { last = Date.now(); draw(); }
      };
      if (isClaude()) {
        const r = await Claude.ask({
          messages, model: brain.claudeModel, shot: shotPath(), cwd: claudeCwd(), signal: ctl.signal,
          onText: (t) => part(null, t), onThinking: (t) => part(t, null),
        });
        noteUsage(r);
        if (r.error && !ex.a.trim()) throw new Error(r.error);
      } else {
        const body = {
          model, messages, stream: true, keep_alive: '15m',
          options: { ...state.settings.options, num_predict: 8000, temperature: 0.4 },
        };
        if (state.settings.thinking) body.think = true;
        const res = await fetch(host + '/api/chat', {
          method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
          signal: AbortSignal.any([ctl.signal, AbortSignal.timeout(5 * 60 * 1000)]),
        });
        if (!res.ok) throw new Error(`Ollama answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
        for await (const p of ndjson(res)) {
          if (p.error) throw new Error(p.error);
          const m = p.message || {};
          part(m.thinking, m.content);
        }
      }
      if (ex.thoughtFrom && !ex.thoughtTo) ex.thoughtTo = Date.now();
      if (!ex.a.trim()) ex.error = ex.thinking ? 'The model only thought and gave no answer. /why shows its thinking.' : 'The model gave no answer.';
    } catch (err) {
      ex.error = ctl.signal.aborted ? 'Stopped.' : err.name === 'TimeoutError' ? 'No answer within 5 minutes.'
        : unreachable(err) ? `Ollama is not answering at ${host}.` : err.message;
      if (unreachable(err)) state.settings = null;
    } finally {
      clearInterval(timer);
      chat.busy = null;
      ex.done = true;
      journal(`- ${clock(ex.at)} Q: ${ex.label || ex.q}\n  A: ${(ex.a || ex.error || '').replace(/\s+/g, ' ').slice(0, 600)}`);
      draw();
    }
    return ex;
  }

  // A command's printed result goes into the conversation, under what was typed.
  const show = (typed, lines) => { chat.history.push({ q: typed, out: lines, at: Date.now(), done: true }); chat.scroll = 0; };

  async function projectCommand(text, name, args) {
    const ctx = {
      reg: proj.reg, gits: proj.gits, byProject: byProject(), snapshot: state.snapshot, now: Date.now(),
      width: Math.max(60, (process.stdout.columns || 100) - 2), home, scan: proj.scan, cwd: process.cwd(),
      boardProjects: state.board && state.board.projects,
      journalSince: (since) => { try { return journalSince(fs.readFileSync(path.join(dir, 'journal.md'), 'utf8'), since); } catch { return ''; } },
    };
    // Fresh git facts for the tables (they are at most 30 s old otherwise).
    if (['projects', 'p'].includes(name) && Date.now() - proj.gitAt > 5000) { await refreshGits(); ctx.gits = proj.gits; }
    const r = await Cmd.run(ctx, name, args);
    if (r.scan) proj.scan = r.scan;
    if (r.changed) { saveReg(); try { proj.mtime = fs.statSync(regFile).mtimeMs; } catch { /* */ } }
    if (r.journal) journal(`- ${clock(Date.now())} ${r.journal}`);
    if (r.lines.length) show(text, r.lines);
    if (r.refresh) refreshGits();
    if (r.ask) ask(r.ask, r.label);
    draw();
  }

  function command(line) {
    const text = line.trim();
    if (!text) return;
    const [cmd] = text.split(/\s+/);
    if (!text.startsWith('/')) { ask(text); return; }
    const name = cmd.slice(1).toLowerCase();
    if (Cmd.COMMANDS.includes(name)) {
      projectCommand(text, name, text.slice(cmd.length)).catch((err) => { chat.note = `${cmd} failed: ${err.message}`; draw(); });
      return;
    }
    if (cmd === '/next') ask(B.NEXT_QUESTION, '/next');
    else if (cmd === '/why') {
      const ex = [...chat.history].reverse().find((h) => h.done);
      if (!ex) chat.note = 'Ask something first; /why then shows how the model reasoned.';
      else if (!ex.thinking) {
        chat.note = isClaude() ? 'Claude keeps its reasoning private when run this way; ask it "why?" and it explains.'
          : 'That answer came without visible reasoning (the model does not think out loud).';
      }
      else { ex.why = !ex.why; chat.scroll = 0; chat.jumpToWhy = ex.why; }
    } else if (cmd === '/look') lookNow();
    else if (cmd === '/brain') {
      const [, which, m] = text.split(/\s+/);
      const name = String(which || '').toLowerCase().replace(/^(ollama|local)$/, 'qwen');
      if (!['qwen', 'claude'].includes(name)) chat.note = `The brain is ${isClaude() ? 'Claude' : 'the local model'} (${brainLabel()}). /brain claude [sonnet|opus|haiku] or /brain qwen switches it.`;
      else {
        brain.name = name;
        if (name === 'claude' && m) brain.claudeModel = m.replace(/[^\w.\-:[\]]/g, '').slice(0, 60) || Claude.DEFAULT_MODEL;
        saveBrain();
        state.settings = null; // checked again before the next look
        delete state.info.problem;
        delete state.info.usage;
        state.info.model = brainLabel();
        journal(`- ${clock(Date.now())} brain: ${brainLabel()}`);
        lookNow();
        chat.note = `The brain is now ${brainLabel()}. Taking a fresh look with it…`;
      }
    } else if (cmd === '/clear') { chat.history = []; chat.scroll = 0; chat.note = 'Conversation cleared.'; }
    else if (cmd === '/quit' || cmd === '/exit') quit();
    else if (cmd === '/help') {
      show(text, [
        `${B.C.bold}Ask${B.C.reset}  type any question and press Enter`,
        '  /next   what to do next, in order, with reasons     /why    the reasoning behind the last answer',
        '  /look   a fresh look now (Ctrl+R)                   /clear  forget the conversation    /quit  stop (Ctrl+C)',
        `  /brain claude [sonnet|opus|haiku] or /brain qwen    switch the brain (now: ${brainLabel()})`,
        '  Esc stops an answer · PgUp/PgDn scroll this area',
        '',
        ...Cmd.PROJECT_HELP,
      ]);
    }
    else chat.note = `Unknown command ${cmd}. ${HINT}`;
    draw();
  }

  // ---- new snapshots from REKIH ----
  let lastAt = 0;
  function poll() {
    const snap = readJson(path.join(dir, 'snapshot.json'));
    if (!snap || snap.at <= lastAt || snap.at < started - 5000) {
      if (!state.snapshot) state.info.waiting = 'Waiting for REKIH… Open it (or bring it back from the taskbar) and the first look comes within a minute.';
      return false;
    }
    lastAt = snap.at;
    const now = Date.now();
    const { tracked, events } = B.track(state.tracked, snap, now);
    const changed = B.worthALook(state.tracked, tracked);
    state.snapshot = snap;
    state.tracked = tracked;
    if (chat.note.startsWith('Taking a fresh')) chat.note = '';
    for (const e of events) {
      state.events.push(e);
      journal(`- ${clock(e.at)} ${e.tab}: ${e.from || 'opened'} → ${e.to}`);
      if (args.bell && e.to === 'needs_you' && !batch) process.stdout.write('\x07');
    }
    state.events = state.events.slice(-50);
    // A look when something moved, when asked for one, or every 10 minutes anyway.
    if (changed || state.lookWanted || now - state.lastLook > 10 * 60 * 1000) look();
    draw();
    return true;
  }

  // ---- the screen: board on top, conversation below, the question line at the bottom ----
  const tty = process.stdout.isTTY && !batch;
  function statusLine() {
    const i = state.info;
    const bits = [];
    if (state.looking) bits.push('Looking at the workspace now…');
    else if (state.lastLook) bits.push(`Last look ${clock(state.lastLook)}${i.took != null ? ` (took ${i.took} s)` : ''}`);
    if (state.snapshot) {
      bits.push(`screenshot ${clock(state.snapshot.at)}${state.snapshot.shot ? '' : state.snapshot.minimized ? ' (REKIH is minimized: text only)' : ' (no picture)'}`);
      bits.push(`every ${args.every} s`);
    }
    if (isClaude() && i.usage) bits.push(i.usage);
    return bits.join(' · ') + (i.problem ? `\n\x1b[33m${i.problem}\x1b[0m` : '');
  }

  function conversationLines(width) {
    const { dim, bold, cyan, red, reset } = B.C;
    const L = [];
    for (const ex of chat.history.slice(-6)) {
      if (L.length) L.push('');
      for (const [i, line] of B.wrap(ex.label || ex.q, width - 5).entries()) L.push(i ? `     ${bold}${line}${reset}` : `${cyan}You${reset}  ${bold}${line}${reset}`);
      if (ex.out) { L.push(...ex.out); continue; } // a command's table or list, drawn as it is
      const thinkingSecs = ex.thoughtFrom ? Math.round(((ex.thoughtTo || Date.now()) - ex.thoughtFrom) / 1000) : 0;
      if (ex.why && ex.thinking) {
        L.push(`${dim}── how it reasoned (${thinkingSecs} s) ──${reset}`);
        for (const line of B.wrap(ex.thinking.trim(), width - 2)) L.push(`${dim}${line}${reset}`);
        L.push(`${dim}── answer ──${reset}`);
      }
      if (!ex.done && !ex.a) {
        const secs = Math.round((Date.now() - ex.at) / 1000);
        L.push(`${dim}${ex.thinking ? `thinking… ${secs} s` : `reading the workspace… ${secs} s`}${reset}`);
        // The last few lines of its thinking, as it goes: proof that it is reasoning, not guessing.
        for (const line of B.wrap(ex.thinking.trim(), width - 4).slice(-4)) L.push(`  ${dim}${line}${reset}`);
      }
      for (const line of B.wrap(ex.a.trim(), width - 2)) L.push(B.markdownLine(line));
      if (ex.error) L.push(`${red}${ex.error}${reset}`);
      if (ex.done && ex.thinking && !ex.why) L.push(`${dim}(reasoned for ${thinkingSecs} s · /why shows how)${reset}`);
    }
    return L;
  }

  function draw() {
    if (batch) return;
    state.info.status = statusLine();
    const width = process.stdout.columns || 100;
    if (!tty) { process.stdout.write(B.render({ ...state, now: Date.now(), projects: projectView(width) }, width) + '\n\n'); return; }
    const height = Math.max(12, process.stdout.rows || 40);
    const board = B.render({ ...state, now: Date.now(), projects: projectView(width) }, width).split('\n');
    const convo = conversationLines(width);
    const footer = 3; // hint, note, input line
    // The conversation gets up to half the screen once there is one (a command's table, up to all but
    // the top of the board); the board the rest.
    const last = chat.history[chat.history.length - 1];
    const fresh = last && last.out && Date.now() - last.at < 60 * 1000; // for a minute, then the board gets its room back
    const share = fresh ? Math.max(6, height - footer - 8) : Math.max(6, Math.floor((height - footer) / 2));
    const convoRows = convo.length ? Math.min(convo.length + 1, share) : 0;
    const boardRows = height - footer - convoRows;
    const screen = board.length > boardRows ? [...board.slice(0, boardRows - 1), `${B.C.dim}… (make the window taller to see the rest)${B.C.reset}`] : board;
    while (screen.length < boardRows) screen.push('');
    if (convoRows) {
      const view = convoRows - 1;
      // /why: show the reasoning from its start (it sits above the answer, out of view).
      if (chat.jumpToWhy) {
        const at = convo.map((l) => l.includes('── how it reasoned')).lastIndexOf(true);
        if (at >= 0) chat.scroll = convo.length - at - view;
        chat.jumpToWhy = false;
      }
      chat.scroll = Math.max(0, Math.min(chat.scroll, convo.length - view));
      const end = convo.length - chat.scroll;
      const label = `── ask the overseer ${chat.scroll ? '(scrolled up: PgDn for newer) ' : ''}`;
      screen.push(`${B.C.dim}${label}${'─'.repeat(Math.max(0, width - 1 - label.length))}${B.C.reset}`);
      screen.push(...convo.slice(Math.max(0, end - view), end));
    }
    screen.push(`${B.C.dim}${chat.busy ? 'Answering… Esc stops it' : HINT}${B.C.reset}`);
    screen.push(chat.note ? `${B.C.yellow}${chat.note}${B.C.reset}` : '');
    const room = width - 3;
    const shown = chat.input.length > room ? chat.input.slice(-room) : chat.input;
    screen.push(`${B.C.green}›${B.C.reset} ${shown}`);
    const out = screen.slice(0, height).map((l, i) => `\x1b[${i + 1};1H${B.fit(l, width)}\x1b[K`).join('');
    process.stdout.write('\x1b[?25l' + out + `\x1b[${height};${3 + shown.length}H\x1b[?25h`);
  }

  if (tty) process.stdout.write('\x1b[?1049h\x1b[2J');
  function quit() {
    clearInterval(beatTimer);
    try { fs.rmSync(path.join(dir, 'client.json')); } catch { /* gone */ }
    journal(`- ${clock(Date.now())} overseer stopped`);
    if (tty) process.stdout.write('\x1b[?25h\x1b[?1049l');
    process.exit(0);
  }
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);
  if (process.stdin.isTTY && !batch) {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on('data', (buf) => {
      for (const k of readKeys(buf)) {
        if (k.text != null) { chat.input += k.text; chat.note = ''; }
        else if (k.key === 'enter') { const line = chat.input; chat.input = ''; command(line); }
        else if (k.key === 'backspace') chat.input = chat.input.slice(0, -1);
        else if (k.key === 'ctrl-u') chat.input = '';
        else if (k.key === 'ctrl-c') quit();
        else if (k.key === 'ctrl-r') lookNow();
        else if (k.key === 'escape') { if (chat.busy) chat.busy.abort(); else chat.input = ''; }
        else if (k.key === 'pageup') chat.scroll += Math.max(3, Math.floor((process.stdout.rows || 40) / 4));
        else if (k.key === 'pagedown') chat.scroll = Math.max(0, chat.scroll - Math.max(3, Math.floor((process.stdout.rows || 40) / 4)));
      }
      draw();
    });
  }
  process.stdout.on('resize', () => { if (tty) process.stdout.write('\x1b[2J'); draw(); });

  await checkModel();
  draw();

  if (batch) {
    // One job: wait for a fresh snapshot, then take one look (--once) or answer one question (--ask).
    const deadline = Date.now() + 90 * 1000;
    while (!extra.noWait && !poll()) {
      if (Date.now() > deadline) { console.log('REKIH sent no snapshot within 90 s. Is it open?'); return quit(); }
      await sleep(1000);
    }
    if (args.ask) {
      while (state.looking) await sleep(300); // the board first, so the answer can use it
      if (extra.noWait) await refreshGits();
      process.stdout.write(`\x1b[36mYou\x1b[0m  ${extra.label || args.ask}\n\n\x1b[90m`);
      const ex = await ask(args.ask, extra.label);
      if (ex && ex.error) process.stdout.write(`\n\x1b[31m${ex.error}\x1b[0m`);
      process.stdout.write(`\x1b[0m\n\n\x1b[90m(${ex && ex.thinking ? `reasoned for ${Math.round((ex.thoughtTo - ex.thoughtFrom) / 1000)} s, ` : ''}answered in ${Math.round((Date.now() - ex.at) / 1000)} s)\x1b[0m\n`);
      return quit();
    }
    while (state.looking) await sleep(500);
    state.info.status = statusLine();
    await refreshGits();
    const w = process.stdout.columns || 120;
    process.stdout.write(B.render({ ...state, now: Date.now(), projects: projectView(w) }, w) + '\n');
    return quit();
  }

  refreshGits();
  setInterval(refreshGits, GIT_EVERY_MS);
  setInterval(poll, 3000);
  setInterval(draw, 15000); // keeps "quiet for" times current
  poll();
}

// `rekih projects`, `rekih focus web`, `rekih todo web fix login` …: one project command, printed,
// without the board. Agents per project come from REKIH's latest snapshot if it is recent.
async function cli(name, argv) {
  const words = [];
  let dataOpt = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dir') dataOpt = argv[++i];
    else words.push(argv[i]);
  }
  const home = os.homedir();
  const data = dataOpt || B.dataDir(process.platform, process.env, home);
  const dir = path.join(data, 'overseer');
  const regFile = path.join(dir, 'projects.json');
  const reg = P.loadRegistry(regFile);
  const now = Date.now();
  const snap = readJson(path.join(dir, 'snapshot.json'));
  const snapshot = snap && now - snap.at < 10 * 60 * 1000 ? snap : null;
  const tracked = snapshot ? B.track({}, snapshot, now).tracked : {};
  const width = process.stdout.columns || 120;
  const needGit = ['projects', 'p'].includes(name);
  const gits = needGit ? Object.fromEntries(await Promise.all(reg.projects.map(async (p) => [p.name, await P.gitInfo(p.path, home)]))) : {};
  const scanFile = path.join(dir, 'last-scan.json');
  const ctx = {
    reg, gits, byProject: P.agentsByProject(reg, snapshot, tracked, B.agentKind, B.isAgent, process.platform, home),
    snapshot, now, width, home, cwd: process.cwd(), scan: readJson(scanFile),
    boardProjects: (readJson(path.join(dir, 'board.json')) || {}).projects,
    journalSince: (since) => { try { return journalSince(fs.readFileSync(path.join(dir, 'journal.md'), 'utf8'), since); } catch { return ''; } },
  };
  const r = await Cmd.run(ctx, name, words.join(' '));
  if (r.scan) { fs.mkdirSync(dir, { recursive: true }); writeJson(scanFile, r.scan); }
  if (r.changed) P.saveRegistry(regFile, reg);
  if (r.journal) { try { fs.appendFileSync(path.join(dir, 'journal.md'), `- ${clock(now)} ${r.journal}\n`); } catch { /* */ } }
  const out = r.lines.join('\n');
  if (out) console.log(process.stdout.isTTY ? out : out.replace(/\x1b\[[0-9;]*m/g, ''));
  if (r.ask) return main(dataOpt ? ['--dir', dataOpt] : [], { ask: r.ask, label: r.label, noWait: true });
}

module.exports = { main, cli, parseArgs, readKeys, journalSince, focusLine, HELP };
