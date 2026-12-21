// The overseer's logic, kept free of I/O so it can be tested: where REKIH keeps its snapshots,
// what each tab is (Claude Code, Codex, Qwen, a shell), whether an agent is waiting for you,
// what changed since the last look, the model's prompt and answer, and the board in the terminal.
'use strict';
const path = require('path');
const crypto = require('crypto');

const QUIET_AFTER_MS = 2 * 60 * 1000; // a terminal with no new text for this long counts as idle
const STATUSES = ['working', 'needs_you', 'idle', 'done', 'error', 'stopped'];

// REKIH's data folder (Electron's userData for the product name "REKIH"), per system.
function dataDir(platform, env, home) {
  if (env.REKIH_DATA) return env.REKIH_DATA;
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'REKIH');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'REKIH');
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'REKIH');
}

// What runs in a terminal tab, in words.
function agentKind(command) {
  const c = String(command || '').trim();
  if (!c) return 'Shell';
  if (/^claude\b/.test(c)) return 'Claude Code';
  if (/^codex\b/.test(c)) return 'Codex';
  if (c === 'qwen') return 'Qwen agent';
  if (/^ollama run\b/.test(c)) return 'Qwen chat';
  return c.split(/\s+/)[0];
}

const isAgent = (kind) => kind === 'Claude Code' || kind === 'Codex' || kind === 'Qwen agent' || kind === 'Qwen chat';

// The last lines of a terminal that look like a question to you: a permission prompt, a y/N, a menu.
const WAITING = [
  /\[y\/N\]|\[Y\/n\]|\(y\/n\)/i,
  /Do you want to (proceed|make this edit|create|run|allow)/i,
  /\bAllow\b.*\?/,
  /❯\s*1\.\s*Yes/,
  /Press Enter to (continue|start it again)/i,
  /Esc to cancel/i,
];

function looksWaiting(text) {
  const tail = String(text || '').split('\n').filter((l) => l.trim()).slice(-12).join('\n');
  return WAITING.some((re) => re.test(tail));
}

// A shell sitting at its prompt (PS C:\x>, user@host:~$, %, #) is idle, not working.
function atPrompt(text) {
  const last = String(text || '').split('\n').filter((l) => l.trim()).pop() || '';
  return last.length < 200 && (/^PS .*>\s*$/.test(last) || /[$#%>]\s*$/.test(last));
}

const hash = (s) => crypto.createHash('sha1').update(String(s || '')).digest('hex');

// Compares a new snapshot with what was known: when each tab's text last changed, a status that
// needs no model (stopped, waiting for you, working, idle) and the changes worth telling.
// prev: { [tabId]: { hash, changedAt, status, title } }. Returns { tracked, events }.
function track(prev, snapshot, now) {
  const tracked = {};
  const events = [];
  for (const t of snapshot.tabs || []) {
    if (t.kind !== 'terminal') continue;
    const before = prev[t.id];
    const h = hash(t.text);
    const changedAt = !before ? (t.lastOutputAt || now) : before.hash !== h ? now : before.changedAt;
    let status;
    if (t.exited) status = 'stopped';
    else if (t.pending) status = 'idle';
    else if (looksWaiting(t.text)) status = 'needs_you';
    else if (agentKind(t.command) === 'Shell' && atPrompt(t.text)) status = 'idle';
    else if (now - changedAt < QUIET_AFTER_MS) status = 'working';
    else status = 'idle';
    tracked[t.id] = { hash: h, changedAt, status, title: t.title };
    if (before && before.status !== status) events.push({ at: now, tab: t.title, from: before.status, to: status });
    if (!before && prev.__seen) events.push({ at: now, tab: t.title, from: null, to: status });
  }
  for (const [id, b] of Object.entries(prev)) {
    if (id !== '__seen' && !tracked[id]) events.push({ at: now, tab: b.title, from: b.status, to: 'closed' });
  }
  tracked.__seen = true;
  return { tracked, events };
}

// True if anything an agent shows changed, so a new look by the model is worth it.
function worthALook(prev, tracked) {
  return Object.keys(tracked).some((id) => id !== '__seen' && (!prev[id] || prev[id].hash !== tracked[id].hash || prev[id].status !== tracked[id].status));
}

const TEXT_LIMIT = 3500; // characters of each terminal sent to the model

function ago(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s} s`;
  const m = Math.round(s / 60);
  return m < 90 ? `${m} min` : `${Math.round(m / 60)} h`;
}

const SYSTEM = [
  'You oversee a developer\'s AI workspace, a desktop app called REKIH. Several AI coding agents (Claude Code,',
  'Codex, a local Qwen agent) and plain shells run side by side in its tabs. Every minute or so you get each tab\'s',
  'latest terminal text, how long ago it last changed, your own board from last time, and often a screenshot of the',
  'whole window.',
  'Keep the board up to date:',
  '- agents: one entry per terminal tab that runs an agent (use the tab title exactly). status is one of',
  '  working, needs_you (waiting for approval, an answer or input), idle, done (finished its task), error, stopped.',
  '  doing: what it is working on right now, or what it finished, in under 90 characters.',
  '- projects: the projects or bigger pieces of work going on (from folders, branches, file names and what the',
  '  agents say), each with where it stands in under 90 characters.',
  '- alerts: only things the developer should act on now (an agent waiting for them, an error, a stuck agent,',
  '  a finished task to review). Empty when there is nothing.',
  '- headline: one sentence on how the whole workspace is going.',
  '- next_move: the one thing the developer should do next to keep the most work moving (action, under 120',
  '  characters), and why (under 200 characters), pointing at what you saw: which tab, which line.',
  'Go only by what you see. Never invent progress. If a tab shows nothing useful, say so briefly.',
  'If the developer\'s tracked projects are listed (with goals, focus, to-dos and git facts), use their names in',
  'projects, and let next_move serve the FOCUS project first: unblock its agents, move it toward its goal and next',
  'step. Point out drift: agents busy on work that serves no tracked goal while the focus project stalls.',
].join('\n');

const SCHEMA = {
  type: 'object',
  properties: {
    headline: { type: 'string' },
    agents: {
      type: 'array',
      items: {
        type: 'object',
        properties: { tab: { type: 'string' }, status: { type: 'string', enum: STATUSES }, doing: { type: 'string' } },
        required: ['tab', 'status', 'doing'],
      },
    },
    projects: {
      type: 'array',
      items: { type: 'object', properties: { name: { type: 'string' }, state: { type: 'string' } }, required: ['name', 'state'] },
    },
    alerts: { type: 'array', items: { type: 'string' } },
    next_move: {
      type: 'object',
      properties: { action: { type: 'string' }, why: { type: 'string' } },
      required: ['action', 'why'],
    },
  },
  required: ['headline', 'agents', 'projects', 'alerts', 'next_move'],
};

// What the workspace shows now, in words: each tab with the end of its terminal text.
function describeTabs(snapshot, tracked, now) {
  const parts = [`Time: ${new Date(now).toLocaleString('en-GB')}.`];
  if (snapshot.project) parts.push(`Workspace folder: ${snapshot.project}.`);
  for (const t of snapshot.tabs || []) {
    if (t.kind === 'terminal') {
      const k = tracked[t.id] || {};
      const head = `### Tab "${t.title}" (${agentKind(t.command)}, folder ${t.cwd || '?'}; ` +
        `${t.exited ? 'program exited' : t.pending ? 'not started yet' : `text last changed ${ago(now - (k.changedAt || now))} ago`}` +
        `${k.status === 'needs_you' ? '; looks like it is asking the user something' : ''})`;
      const text = String(t.text || '').slice(-TEXT_LIMIT);
      parts.push(`${head}\n\`\`\`\n${text || '(empty)'}\n\`\`\``);
    } else if (t.kind === 'browser') {
      parts.push(`### Tab "${t.title}" (browser) at ${t.url || '?'}`);
    } else if (t.kind === 'editor') {
      parts.push(`### Tab "${t.title}" (code editor) with ${(t.files || []).length ? (t.files || []).join(', ') : 'no files'} open${t.unsaved ? ', unsaved changes' : ''}`);
    } else if (t.kind === 'vsmicro') {
      parts.push(`### Tab "${t.title}" (VSMicro, a WinForms form preview) of ${t.file || 'no file'}: ${t.preview || '?'}`);
    }
  }
  return parts;
}

const boardJson = (board) => JSON.stringify({
  headline: board.headline, agents: board.agents, projects: board.projects, alerts: board.alerts, next_move: board.next,
});

// The chat messages for one look. image: base64 JPEG or null. projectsText: the tracked projects in
// words (projects.describeProjects) or null.
function buildMessages(snapshot, tracked, board, now, image, projectsText) {
  const parts = describeTabs(snapshot, tracked, now);
  if (projectsText) parts.push(projectsText);
  if (board) parts.push(`Your board from last time:\n${boardJson(board)}`);
  parts.push(image ? 'The screenshot of the whole window is attached.' : 'No screenshot this time.');
  parts.push('Answer with the updated board as JSON.');
  const user = { role: 'user', content: parts.join('\n\n') };
  if (image) user.images = [image];
  return [{ role: 'system', content: SYSTEM }, user];
}

// ---------- questions from the developer ----------

const ASK_SYSTEM = [
  'You are the overseer of REKIH, a desktop app where a developer runs several AI coding agents (Claude Code,',
  'Codex, a local Qwen agent) and shells side by side. You watch all of them. The developer asks you questions',
  'in your terminal. Below is what the workspace shows right now: every tab\'s latest terminal text, your board,',
  'recent status changes, and often a screenshot.',
  'Answer from that evidence. Name the tab and quote the line you mean. Think it through: which agents are',
  'blocked, which are making progress, what depends on what, what would waste the developer\'s time.',
  'When asked what to do next, give the moves in order (first, second, third), each with its reason.',
  'If the developer\'s tracked projects are listed, weigh their goals, next steps and to-dos, and put the FOCUS',
  'project first. If the evidence does not tell, say so and say what would. Plain text, no tables, under 180 words',
  'unless asked.',
].join('\n');

const NEXT_QUESTION = 'What should my next move be? Go through each agent: is it blocked, progressing, finished or ' +
  'stuck? Then tell me what to do first, second and third to keep the most work moving (my focus project first, ' +
  'toward its goal and next step), with your reasoning for each.';

// The chat for one question. history: earlier [{ q, a }], oldest first. image: base64 JPEG or null.
function buildQuestion(snapshot, tracked, board, events, history, question, now, image, projectsText) {
  const parts = snapshot ? describeTabs(snapshot, tracked, now) : ['REKIH has sent no snapshot yet, so nothing can be seen.'];
  if (projectsText) parts.push(projectsText);
  if (board) parts.push(`Your board:\n${boardJson(board)}`);
  if (events && events.length) {
    parts.push('Recent status changes:\n' + events.slice(-15).map((e) =>
      `${new Date(e.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })} ${e.tab}: ${e.from || 'opened'} -> ${e.to}`).join('\n'));
  }
  parts.push(image ? 'The screenshot of the whole window is attached to the question.' : 'No screenshot.');
  const msgs = [{ role: 'system', content: ASK_SYSTEM + '\n\n' + parts.join('\n\n') }];
  for (const h of (history || []).slice(-4)) {
    if (h.q && h.a) msgs.push({ role: 'user', content: h.q }, { role: 'assistant', content: h.a });
  }
  const user = { role: 'user', content: question };
  if (image) user.images = [image];
  msgs.push(user);
  return msgs;
}

// Wraps text to a width, keeping its line breaks; very long words are cut.
function wrap(text, width) {
  const w = Math.max(10, width);
  const out = [];
  for (const para of String(text || '').split('\n')) {
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      if (!word) continue;
      if ((line + word).length <= w) { line += word; continue; }
      if (line.trim()) out.push(line.replace(/\s+$/, ''));
      line = /^\s+$/.test(word) ? '' : word;
      while (line.length > w) { out.push(line.slice(0, w)); line = line.slice(w); }
    }
    out.push(line.replace(/\s+$/, ''));
  }
  return out;
}

// Light Markdown for the terminal: **bold** and `code` become colours, # headings bold, stray marks go.
function markdownLine(line) {
  return String(line)
    .replace(/^(\s*)#{1,6}\s+(.*)$/, `$1${C.bold}$2${C.reset}`)
    .replace(/\*\*([^*]+)\*\*/g, `${C.bold}$1${C.reset}`)
    .replace(/`([^`]+)`/g, `${C.cyan}$1${C.reset}`)
    .replace(/\*\*/g, '');
}

const clip = (s, n) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// The model's answer, checked: anything malformed is dropped rather than shown.
function parseBoard(text) {
  let o;
  try { o = JSON.parse(String(text || '').replace(/^```(json)?\s*|\s*```$/g, '')); } catch { return null; }
  if (!o || typeof o !== 'object') return null;
  const list = (a) => (Array.isArray(a) ? a : []);
  return {
    headline: clip(o.headline, 200),
    agents: list(o.agents).filter((a) => a && a.tab).slice(0, 30).map((a) => ({
      tab: clip(a.tab, 40), status: STATUSES.includes(a.status) ? a.status : 'idle', doing: clip(a.doing, 140),
    })),
    projects: list(o.projects).filter((p) => p && p.name).slice(0, 12).map((p) => ({ name: clip(p.name, 40), state: clip(p.state, 140) })),
    alerts: list(o.alerts).filter((a) => typeof a === 'string' && a.trim()).slice(0, 8).map((a) => clip(a, 160)),
    next: o.next_move && o.next_move.action ? { action: clip(o.next_move.action, 160), why: clip(o.next_move.why, 260) } : null,
  };
}

// One row per terminal tab: agents first, then shells. The status a terminal shows for certain
// (stopped, asking you something) wins over the model's; otherwise the model's word is used.
function rows(snapshot, tracked, board, now) {
  const byTitle = new Map(((board && board.agents) || []).map((a) => [a.tab.toLowerCase(), a]));
  const out = [];
  for (const t of (snapshot && snapshot.tabs) || []) {
    if (t.kind !== 'terminal') continue;
    const k = tracked[t.id] || {};
    const kind = agentKind(t.command);
    const m = byTitle.get(String(t.title).toLowerCase());
    let status = k.status || 'idle';
    if (m && status !== 'stopped' && status !== 'needs_you') {
      // The model may know "done" or "error"; it may not call a tab working that has been quiet.
      if (m.status !== 'working' || status === 'working') status = m.status;
    }
    out.push({ title: t.title, kind, agent: isAgent(kind), status, quiet: k.changedAt ? now - k.changedAt : 0, doing: m ? m.doing : '' });
  }
  return out.sort((a, b) => (b.agent - a.agent));
}

// ---------- drawing ----------

const C = {
  dim: '\x1b[90m', bold: '\x1b[1m', green: '\x1b[38;5;79m', yellow: '\x1b[33m', red: '\x1b[31m', cyan: '\x1b[36m',
  blue: '\x1b[38;5;111m', reset: '\x1b[0m',
};
const LOOK = {
  working: [C.green, '● working'], needs_you: [C.yellow + C.bold, '◆ needs you'], idle: [C.dim, '○ idle'],
  done: [C.blue, '✔ done'], error: [C.red, '✖ error'], stopped: [C.red, '■ stopped'], closed: [C.dim, '× closed'],
};

const visible = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
function fit(s, width) {
  // Cuts a line with colours to the terminal's width.
  let out = '';
  let n = 0;
  for (const part of s.split(/(\x1b\[[0-9;]*m)/)) {
    if (/^\x1b\[/.test(part)) { out += part; continue; }
    for (const ch of part) {
      if (n >= width - 1) return out + '…' + C.reset;
      out += ch;
      n += 1;
    }
  }
  return out;
}
const pad = (s, n) => s + ' '.repeat(Math.max(0, n - visible(s).length));
const clock = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

// The whole screen, as text. view: { snapshot, tracked, board, events, info, now, projects }.
// projects (from the project tracker, optional): { focus: line or null, table: lines or null, alerts: [] }.
function render(view, width = 100) {
  const { snapshot, tracked = {}, board, events = [], info = {}, now = Date.now(), projects = null } = view;
  const L = [];
  L.push(`${C.bold}${C.green}REKIH overseer${C.reset}  ${C.dim}${info.model || ''}${info.vision === false ? ' (text only: no vision)' : ''}${C.reset}`);
  L.push(C.dim + (info.status || '') + C.reset);
  if (projects && projects.focus) L.push(projects.focus);
  L.push('');
  if (!snapshot) {
    L.push(info.waiting || 'Waiting for REKIH… Open it and the first look comes within a minute.');
    if (projects && projects.table) { L.push(''); L.push(`${C.bold}Projects${C.reset}`); L.push(...projects.table); }
  } else {
    // Most important first, so a short window still shows what needs you and the next move.
    if (board && board.headline) { L.push(`${C.bold}${board.headline}${C.reset}`); L.push(''); }
    const own = (projects && projects.alerts) || [];
    // The model often says the same as the overseer's own alert ("X is waiting for you"): once is enough.
    const waitingTabs = own.map((a) => (/(?:^|: )(\S+) is waiting for you/.exec(a) || [])[1]).filter(Boolean);
    const modelAlerts = ((board && board.alerts) || []).filter((a) =>
      !waitingTabs.some((t) => a.includes(t) && /wait|approv|input|answer|permission/i.test(a)));
    const alerts = [...own, ...modelAlerts];
    if (alerts.length) {
      L.push(`${C.bold}${C.yellow}Needs you${C.reset}`);
      for (const a of alerts.slice(0, 8)) L.push(`  ${C.yellow}!${C.reset} ${a}`);
      L.push('');
    }
    if (board && board.next) {
      L.push(`${C.bold}${C.green}Next move${C.reset}  ${C.bold}${board.next.action}${C.reset}`);
      for (const line of wrap(`because ${board.next.why}`, width - 4)) L.push(`  ${C.dim}${line}${C.reset}`);
      L.push('');
    }
    const list = rows(snapshot, tracked, board, now);
    const w = Math.min(22, Math.max(8, ...list.map((r) => r.title.length + 1)));
    L.push(`${C.bold}Agents${C.reset}`);
    if (!list.length) L.push(C.dim + '  No terminals open.' + C.reset);
    for (const r of list) {
      const [col, word] = LOOK[r.status] || LOOK.idle;
      const quiet = r.status === 'idle' || r.status === 'needs_you' ? ` ${C.dim}${ago(r.quiet)}${C.reset}` : '';
      L.push(`  ${pad(r.title, w)}${C.dim}${pad(r.kind, 12)}${C.reset}${col}${pad(word, 12)}${C.reset}${r.doing}${quiet}`);
    }
    if (projects && projects.table) {
      // Tracked projects: facts from git and the tabs, as a table.
      L.push('');
      L.push(`${C.bold}Projects${C.reset}  ${C.dim}/p <name> for one · /projects for all columns${C.reset}`);
      L.push(...projects.table);
    } else if (board && board.projects.length) {
      L.push('');
      L.push(`${C.bold}Projects${C.reset}  ${C.dim}(as the model sees them; /track to follow them for real)${C.reset}`);
      for (const p of board.projects) L.push(`  ${C.cyan}${p.name}${C.reset}  ${p.state}`);
    }
  }
  if (events.length) {
    L.push('');
    L.push(`${C.bold}Recent changes${C.reset}`);
    for (const e of events.slice(-8)) {
      const [col, word] = LOOK[e.to] || LOOK.idle;
      L.push(`  ${C.dim}${clock(e.at)}${C.reset}  ${e.tab}: ${col}${word.replace(/^\S+ /, '')}${C.reset}`);
    }
  }
  return L.map((l) => fit(l, width)).join('\n');
}

// Screenshot files to delete so only the newest `keep` remain (names sort by time).
function oldShots(names, keep) {
  const shots = names.filter((n) => /^shot-\d{8}-\d{6}\.jpg$/.test(n)).sort();
  return shots.slice(0, Math.max(0, shots.length - keep));
}

function shotName(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `shot-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.jpg`;
}

module.exports = {
  dataDir, agentKind, isAgent, looksWaiting, atPrompt, track, worthALook, buildMessages, buildQuestion, parseBoard, rows, render,
  wrap, fit, markdownLine, oldShots, shotName, ago, SCHEMA, STATUSES, QUIET_AFTER_MS, NEXT_QUESTION, C,
};
