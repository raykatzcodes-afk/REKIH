// The overseer's project tracker: the projects you work on, kept between runs in projects.json.
// Each has a goal, a status (active, paused, blocked, done), a next step, to-dos and notes. One of them
// can be your focus: the overseer times it, and its alerts and advice lean toward it.
// Facts come from the projects themselves (git: branch, changes, commits, ahead/behind) and from
// REKIH (which agent tabs run in which project), not from the model, so they are always right.
// Pure logic, except the small git and folder helpers at the end.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const STATES = ['active', 'paused', 'blocked', 'done'];
const MAX_SESSIONS = 1000;

function emptyRegistry() {
  return { version: 1, focus: null, projects: [], sessions: [] };
}

function loadRegistry(file) {
  try {
    const r = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (r && Array.isArray(r.projects)) return { ...emptyRegistry(), ...r };
  } catch { /* none yet */ }
  return emptyRegistry();
}

function saveRegistry(file, reg) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(reg, null, 1));
  fs.renameSync(tmp, file);
}

// ---------- paths ----------

function expandHome(p, home = os.homedir()) {
  const s = String(p || '');
  return s === '~' ? home : /^~[\\/]/.test(s) ? path.join(home, s.slice(2)) : s;
}

// A path in one comparable form: absolute, forward slashes, no trailing slash, lower case on Windows.
function normPath(p, platform = process.platform, home = os.homedir()) {
  let s = path.resolve(expandHome(p, home)).replace(/\\/g, '/').replace(/\/+$/, '');
  if (platform === 'win32') s = s.toLowerCase();
  return s;
}

function inside(child, parent) {
  return child === parent || child.startsWith(parent + '/');
}

// The tracked project a folder belongs to (the deepest one that contains it), or null.
function projectForPath(reg, folder, platform, home) {
  if (!folder) return null;
  const f = normPath(folder, platform, home);
  let best = null;
  for (const p of reg.projects) {
    const pp = normPath(p.path, platform, home);
    if (inside(f, pp) && (!best || pp.length > normPath(best.path, platform, home).length)) best = p;
  }
  return best;
}

// ---------- the registry ----------

const slug = (s) => String(s || '').trim().replace(/\s+/g, '-').slice(0, 40);

// Finds a project by its number in the table (1-based), its exact name or the start of its name.
function findProject(reg, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return null;
  if (/^\d+$/.test(q)) return reg.projects[Number(q) - 1] || null;
  return reg.projects.find((p) => p.name.toLowerCase() === q)
    || reg.projects.filter((p) => p.name.toLowerCase().startsWith(q)).sort((a, b) => a.name.length - b.name.length)[0]
    || null;
}

function addProject(reg, { folder, name, now, platform, home }) {
  const existing = reg.projects.find((p) => normPath(p.path, platform, home) === normPath(folder, platform, home));
  if (existing) return { project: existing, added: false };
  let base = slug(name || path.basename(String(folder).replace(/[\\/]+$/, ''))) || 'project';
  let n = base;
  for (let i = 2; reg.projects.some((p) => p.name.toLowerCase() === n.toLowerCase()); i++) n = `${base}-${i}`;
  const project = { name: n, path: folder, goal: '', status: 'active', next: '', todos: [], notes: [], addedAt: now };
  reg.projects.push(project);
  return { project, added: true };
}

function removeProject(reg, project, now) {
  if (reg.focus && reg.focus.name === project.name) setFocus(reg, null, now);
  reg.projects = reg.projects.filter((p) => p !== project);
}

function addTodo(project, text, now) {
  const id = (project.todos.reduce((m, t) => Math.max(m, t.id), 0) || 0) + 1;
  const todo = { id, text: String(text).trim().slice(0, 300), done: false, at: now };
  project.todos.push(todo);
  return todo;
}

// Open to-dos in order; `n` counts among the open ones (as /todo lists them), or an id with '#'.
function openTodos(project) { return project.todos.filter((t) => !t.done); }

function completeTodo(project, ref, now) {
  const r = String(ref || '').trim();
  const open = openTodos(project);
  const todo = /^#\d+$/.test(r) ? project.todos.find((t) => t.id === Number(r.slice(1)))
    : /^\d+$/.test(r) ? open[Number(r) - 1]
      : open.find((t) => t.text.toLowerCase().includes(r.toLowerCase()));
  if (!todo || todo.done) return null;
  todo.done = true;
  todo.doneAt = now;
  return todo;
}

function addNote(project, text, now) {
  project.notes.push({ at: now, text: String(text).trim().slice(0, 500) });
  project.notes = project.notes.slice(-50);
}

// Focus: one project at a time. Each stretch of focus is kept as a session, for time totals.
function setFocus(reg, name, now) {
  if (reg.focus) {
    reg.sessions.push({ name: reg.focus.name, from: reg.focus.since, to: now });
    reg.sessions = reg.sessions.slice(-MAX_SESSIONS);
  }
  reg.focus = name ? { name, since: now } : null;
}

// Milliseconds of focus on a project from `since` until now (the open session included).
function focusTime(reg, name, since, now) {
  const spans = reg.sessions.filter((s) => s.name === name).map((s) => [s.from, s.to]);
  if (reg.focus && reg.focus.name === name) spans.push([reg.focus.since, now]);
  return spans.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, now) - Math.max(a, since)), 0);
}

function startOfDay(now) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// ---------- what is going on in each project ----------

// git status --porcelain=v2 --branch, read.
function parseGitStatus(text) {
  const g = { branch: null, upstream: null, ahead: 0, behind: 0, staged: 0, changed: 0, untracked: 0, conflicts: 0 };
  for (const line of String(text || '').split('\n')) {
    if (line.startsWith('# branch.head ')) g.branch = line.slice(14).trim();
    else if (line.startsWith('# branch.upstream ')) g.upstream = line.slice(18).trim();
    else if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(line);
      if (m) { g.ahead = Number(m[1]); g.behind = Number(m[2]); }
    } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      const xy = line.slice(2, 4);
      if (xy[0] !== '.') g.staged++;
      if (xy[1] !== '.') g.changed++;
    } else if (line.startsWith('u ')) g.conflicts++;
    else if (line.startsWith('? ')) g.untracked++;
  }
  if (g.branch === '(detached)') g.branch = 'detached';
  return g;
}

// "1700000000\tsubject" lines, newest first.
function parseLog(text) {
  return String(text || '').split('\n').filter(Boolean).map((l) => {
    const [t, ...rest] = l.split('\t');
    return { at: Number(t) * 1000, subject: rest.join('\t') };
  }).filter((c) => Number.isFinite(c.at));
}

// The agent tabs in each tracked project: { name: [{ title, kind, status }] }. Tabs outside every
// tracked project are listed under null.
function agentsByProject(reg, snapshot, tracked, agentKind, isAgent, platform, home) {
  const out = new Map();
  for (const t of (snapshot && snapshot.tabs) || []) {
    if (t.kind !== 'terminal') continue;
    const kind = agentKind(t.command);
    const p = projectForPath(reg, t.cwd, platform, home);
    const key = p ? p.name : null;
    if (!out.has(key)) out.set(key, []);
    // Any tab running a program counts (your own scripts and tools too); only a plain shell does not.
    out.get(key).push({ title: t.title, kind, agent: isAgent(kind) || kind !== 'Shell', status: (tracked[t.id] || {}).status || 'idle', since: (tracked[t.id] || {}).changedAt || 0 });
  }
  return out;
}

const WAIT_ALERT_MS = 3 * 60 * 1000;
const STALL_ALERT_MS = 20 * 60 * 1000;
const CHECKPOINT_MS = 2 * 60 * 60 * 1000;

// Where a project stands, worked out from the facts: a word for the table and the signals behind it.
function health(project, git, agents, now) {
  const signals = [];
  const list = agents || [];
  const waiting = list.filter((a) => a.status === 'needs_you');
  const working = list.filter((a) => a.status === 'working');
  if (git && git.repo) {
    if (git.conflicts) signals.push({ level: 'bad', text: `${git.conflicts} merge conflict${git.conflicts > 1 ? 's' : ''}` });
    const dirty = git.staged + git.changed + git.untracked;
    const lastAt = git.last ? git.last.at : 0;
    if (dirty && lastAt && now - lastAt > CHECKPOINT_MS) {
      signals.push({ level: 'warn', text: `${dirty} uncommitted change${dirty > 1 ? 's' : ''}, last commit ${agoShort(now - lastAt)} ago: commit a checkpoint?` });
    }
    if (git.behind) signals.push({ level: 'warn', text: `${git.behind} commit${git.behind > 1 ? 's' : ''} behind ${git.upstream || 'upstream'}` });
  }
  for (const a of waiting) {
    const waited = a.since ? now - a.since : 0;
    signals.push({ level: waited > WAIT_ALERT_MS ? 'bad' : 'warn', text: `${a.title} is waiting for you${waited > 60000 ? ` (${agoShort(waited)})` : ''}` });
  }
  let state;
  if (project.status !== 'active') state = project.status;
  else if (git && git.conflicts) state = 'conflict';
  else if (waiting.length) state = 'needs you';
  else if (working.length) state = 'moving';
  else if (list.some((a) => a.agent)) state = 'idle';
  else state = 'no agents';
  return { state, signals, waiting: waiting.length, working: working.length };
}

// Alerts the overseer raises on its own (no model): the focus project stalling, agents waiting too
// long anywhere, conflicts, a checkpoint due on the focus project.
function flowAlerts(reg, gits, byProject, now) {
  const out = [];
  for (const p of reg.projects) {
    if (p.status === 'done' || p.status === 'paused') continue;
    const h = health(p, gits[p.name], byProject.get(p.name), now);
    const focus = reg.focus && reg.focus.name === p.name;
    for (const s of h.signals) {
      if (s.level === 'bad' || (focus && s.level === 'warn')) out.push(`${p.name}: ${s.text}`);
    }
    if (focus) {
      const agents = byProject.get(p.name) || [];
      const quietSince = Math.max(0, ...agents.map((a) => a.since || 0));
      if (agents.some((a) => a.agent) && !h.working && !h.waiting && quietSince && now - quietSince > STALL_ALERT_MS) {
        out.push(`${p.name} (your focus): nothing has moved for ${agoShort(now - quietSince)}. Give an agent its next task?`);
      }
    }
  }
  return out;
}

// ---------- tables ----------

const visible = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');
const C = {
  dim: '\x1b[90m', bold: '\x1b[1m', green: '\x1b[38;5;79m', yellow: '\x1b[33m', red: '\x1b[31m', cyan: '\x1b[36m',
  blue: '\x1b[38;5;111m', magenta: '\x1b[38;5;177m', reset: '\x1b[0m',
};

function cut(s, n) {
  // Cuts to n visible characters, keeping colour codes, with … when cut.
  if (visible(s).length <= n) return s;
  let out = '';
  let k = 0;
  for (const part of String(s).split(/(\x1b\[[0-9;]*m)/)) {
    if (/^\x1b\[/.test(part)) { out += part; continue; }
    for (const ch of part) {
      if (k >= n - 1) return out + '…' + C.reset;
      out += ch;
      k++;
    }
  }
  return out;
}
const padTo = (s, n, right) => {
  const gap = ' '.repeat(Math.max(0, n - visible(s).length));
  return right ? gap + s : s + gap;
};

// A table with box lines that fits `width`. columns: [{ label, min, max, right, shrink }]; rows: arrays
// of strings (colours allowed). Columns start at their content width (within min/max); if too wide,
// they give up room in `shrink` order (1 first, down to their min), then the widest of the rest.
function table(columns, rows, width = 100) {
  const w = columns.map((c, i) => Math.min(c.max || 60, Math.max(c.min || 1, visible(c.label).length, ...rows.map((r) => visible(r[i] == null ? '' : r[i]).length))));
  const total = () => w.reduce((a, b) => a + b, 0) + 3 * columns.length + 1;
  const room = Math.max(20, width - 1);
  const order = columns.map((c, i) => [c.shrink || 0, i]).filter(([s]) => s).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
  for (const i of order) {
    while (total() > room && w[i] > (columns[i].min || 3)) w[i]--;
  }
  while (total() > room) {
    let best = -1;
    w.forEach((x, i) => { if (x > 3 && (best < 0 || x > w[best])) best = i; });
    if (best < 0) break;
    w[best]--;
  }
  const line = (l, m, r) => C.dim + l + w.map((x) => '─'.repeat(x + 2)).join(m) + r + C.reset;
  const row = (cells, head) => C.dim + '│' + C.reset + cells.map((cell, i) => {
    const s = cut(cell == null ? '' : String(cell), w[i]);
    return ' ' + (head ? C.bold : '') + padTo(s, w[i], columns[i].right) + (head ? C.reset : '') + ' ';
  }).join(C.dim + '│' + C.reset) + C.dim + '│' + C.reset;
  return [line('┌', '┬', '┐'), row(columns.map((c) => c.label), true), line('├', '┼', '┤'), ...rows.map((r) => row(r)), line('└', '┴', '┘')];
}

function agoShort(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 10) return `${h}h${m % 60 ? ` ${m % 60}m` : ''}`;
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

const STATE_LOOK = {
  moving: C.green + '● moving', 'needs you': C.yellow + C.bold + '◆ needs you', idle: C.dim + '○ idle', 'no agents': C.dim + '· no agents',
  conflict: C.red + '✖ conflict', active: C.green + '● active', paused: C.dim + '‖ paused', blocked: C.red + '■ blocked', done: C.blue + '✔ done',
};

function changesCell(git) {
  if (!git) return C.dim + '…' + C.reset;
  if (!git.repo) return C.dim + 'not git' + C.reset;
  const bits = [];
  if (git.staged) bits.push(C.green + '+' + git.staged + C.reset);
  if (git.changed) bits.push(C.yellow + '~' + git.changed + C.reset);
  if (git.untracked) bits.push(C.dim + '?' + git.untracked + C.reset);
  if (git.conflicts) bits.push(C.red + '!' + git.conflicts + C.reset);
  return bits.length ? bits.join(' ') : C.dim + 'clean' + C.reset;
}

function syncCell(git) {
  if (!git || !git.repo) return '';
  if (!git.upstream) return C.dim + 'local' + C.reset;
  const bits = [];
  if (git.ahead) bits.push(`↑${git.ahead}`);
  if (git.behind) bits.push(C.yellow + `↓${git.behind}` + C.reset);
  return bits.length ? bits.join(' ') : C.dim + '=' + C.reset;
}

function agentsCell(list) {
  const a = (list || []).filter((x) => x.agent);
  if (!a.length) return C.dim + '-' + C.reset;
  const n = (s) => a.filter((x) => x.status === s).length;
  const bits = [];
  if (n('working')) bits.push(C.green + '●' + n('working') + C.reset);
  if (n('needs_you')) bits.push(C.yellow + '◆' + n('needs_you') + C.reset);
  const rest = a.length - n('working') - n('needs_you');
  if (rest) bits.push(C.dim + '○' + rest + C.reset);
  return bits.join(' ');
}

const nextOf = (p) => p.next || (openTodos(p)[0] ? '☐ ' + openTodos(p)[0].text : '');

// The full projects table. gits: { name: git info }, byProject: Map from agentsByProject.
function projectsTable(reg, gits, byProject, now, width) {
  const today = startOfDay(now);
  const rows = reg.projects.map((p, i) => {
    const g = gits[p.name];
    const h = health(p, g, byProject.get(p.name), now);
    const focus = reg.focus && reg.focus.name === p.name;
    const ft = focusTime(reg, p.name, today, now);
    const open = openTodos(p).length;
    const done = p.todos.length - open;
    return [
      String(i + 1),
      (focus ? C.magenta + '◉ ' : '') + C.bold + p.name + C.reset,
      STATE_LOOK[h.state] + C.reset,
      g && g.repo ? (g.branch || '?') : '',
      changesCell(g),
      syncCell(g),
      g && g.last ? agoShort(now - g.last.at) : '',
      agentsCell(byProject.get(p.name)),
      p.todos.length ? `${done}/${p.todos.length}` : '',
      ft >= 60e3 ? agoShort(ft) : ft ? '<1m' : '',
      nextOf(p) || (p.goal ? C.dim + p.goal + C.reset : ''),
    ];
  });
  return table([
    { label: '#', right: true }, { label: 'Project', min: 10, max: 24, shrink: 3 }, { label: 'State', min: 8 }, { label: 'Branch', min: 8, max: 22, shrink: 1 },
    { label: 'Changes' }, { label: 'Sync' }, { label: 'Commit', right: true }, { label: 'Agents' }, { label: 'Todo', right: true },
    { label: 'Focus', right: true }, { label: 'Next / goal', min: 16, max: 60, shrink: 2 },
  ], rows, width);
}

// The compact table for the board: the projects that are not done, fewer columns.
function boardTable(reg, gits, byProject, now, width) {
  const live = reg.projects.filter((p) => p.status !== 'done');
  const rows = live.map((p) => {
    const g = gits[p.name];
    const h = health(p, g, byProject.get(p.name), now);
    const focus = reg.focus && reg.focus.name === p.name;
    return [
      (focus ? C.magenta + '◉ ' : '  ') + C.bold + p.name + C.reset,
      STATE_LOOK[h.state] + C.reset,
      g && g.repo ? `${g.branch || '?'} ${changesCell(g)}` : C.dim + 'not git' + C.reset,
      agentsCell(byProject.get(p.name)),
      nextOf(p) || (p.goal ? C.dim + p.goal + C.reset : C.dim + 'no next step: /step' + C.reset),
    ];
  });
  return table([
    { label: 'Project', min: 10, max: 22, shrink: 3 }, { label: 'State', min: 8 }, { label: 'Git', min: 10, max: 30, shrink: 1 }, { label: 'Agents' },
    { label: 'Next', min: 16, max: 70, shrink: 2 },
  ], rows, width);
}

// Everything about one project, for /p <name>.
function projectCard(reg, p, git, agents, now, width, overseerSays) {
  const L = [];
  const h = health(p, git, agents, now);
  const focus = reg.focus && reg.focus.name === p.name;
  L.push(`${focus ? C.magenta + '◉ ' : ''}${C.bold}${p.name}${C.reset}  ${STATE_LOOK[h.state]}${C.reset}  ${C.dim}${p.path}${C.reset}`);
  L.push(`  ${C.bold}Goal${C.reset}   ${p.goal || C.dim + 'none yet: /goal ' + p.name + ' <what done looks like>' + C.reset}`);
  L.push(`  ${C.bold}Next${C.reset}   ${p.next || C.dim + 'none: /step ' + p.name + ' <the next concrete step>' + C.reset}`);
  if (overseerSays) L.push(`  ${C.bold}Seen${C.reset}   ${overseerSays}`);
  if (git && git.repo) {
    L.push(`  ${C.bold}Git${C.reset}    ${git.branch || '?'}  ${changesCell(git)}  ${syncCell(git)}`);
    for (const c of (git.recent || []).slice(0, 5)) L.push(`         ${C.dim}${agoShort(now - c.at).padStart(7)}${C.reset}  ${c.subject}`);
  } else if (git) L.push(`  ${C.bold}Git${C.reset}    ${C.dim}not a git repository${C.reset}`);
  const today = focusTime(reg, p.name, startOfDay(now), now);
  const week = focusTime(reg, p.name, now - 7 * 864e5, now);
  L.push(`  ${C.bold}Focus${C.reset}  ${agoShort(today)} today, ${agoShort(week)} this week${focus ? ` ${C.magenta}(focused now, ${agoShort(now - reg.focus.since)})${C.reset}` : ''}`);
  const agentList = (agents || []);
  if (agentList.length) {
    L.push(`  ${C.bold}Tabs${C.reset}   ${agentList.map((a) => `${a.title} ${C.dim}(${a.status.replace('_', ' ')})${C.reset}`).join(', ')}`);
  }
  for (const s of h.signals) L.push(`  ${s.level === 'bad' ? C.red : C.yellow}! ${s.text}${C.reset}`);
  const open = openTodos(p);
  L.push(`  ${C.bold}To-do${C.reset}  ${open.length ? '' : C.dim + 'nothing open: /todo ' + p.name + ' <task>' + C.reset}`);
  open.forEach((t, i) => L.push(`   ${C.dim}${String(i + 1).padStart(2)}.${C.reset} ☐ ${t.text}`));
  const doneRecent = p.todos.filter((t) => t.done).sort((a, b) => b.doneAt - a.doneAt).slice(0, 3);
  for (const t of doneRecent) L.push(`       ${C.green}☑${C.reset} ${C.dim}${t.text} (${agoShort(now - t.doneAt)} ago)${C.reset}`);
  if (p.notes.length) {
    L.push(`  ${C.bold}Notes${C.reset}`);
    for (const n of p.notes.slice(-4)) L.push(`   ${C.dim}${agoShort(now - n.at).padStart(6)}${C.reset}  ${n.text}`);
  }
  return L.map((l) => cut(l, width - 1));
}

// The tracked projects in words, for the model: so its advice serves your goals and focus.
function describeProjects(reg, gits, byProject, now) {
  if (!reg.projects.length) return null;
  const out = ['The developer\'s tracked projects (facts from git and from which tabs run where):'];
  if (reg.focus) out.push(`FOCUS: ${reg.focus.name}, for ${agoShort(now - reg.focus.since)}. Advice should keep this project moving first.`);
  for (const p of reg.projects) {
    const g = gits[p.name];
    const agents = byProject.get(p.name) || [];
    const h = health(p, g, agents, now);
    const bits = [`- ${p.name} (${p.path}): status ${p.status}, now ${h.state}`];
    if (p.goal) bits.push(`goal: ${p.goal}`);
    if (p.next) bits.push(`next step: ${p.next}`);
    const open = openTodos(p).slice(0, 6).map((t) => t.text);
    if (open.length) bits.push(`open to-dos: ${open.join('; ')}`);
    if (g && g.repo) {
      bits.push(`git: branch ${g.branch}, ${g.staged + g.changed + g.untracked} uncommitted, ${g.last ? `last commit ${agoShort(now - g.last.at)} ago "${g.last.subject}"` : 'no commits'}${g.behind ? `, ${g.behind} behind` : ''}${g.conflicts ? `, ${g.conflicts} CONFLICTS` : ''}`);
    }
    if (agents.length) bits.push(`tabs: ${agents.map((a) => `${a.title} (${a.status})`).join(', ')}`);
    for (const s of h.signals) bits.push(`signal: ${s.text}`);
    out.push(bits.join('; '));
  }
  return out.join('\n');
}

// ---------- git and folders (I/O) ----------

function run(cmd, args, cwd, timeout = 5000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => resolve(err ? null : String(stdout)));
  });
}

// Branch, changes, ahead/behind and the latest commits of a folder. { repo: false } when it is no repo.
async function gitInfo(folder, home) {
  const cwd = expandHome(folder, home);
  if (!fs.existsSync(cwd)) return { repo: false, missing: true };
  const status = await run('git', ['status', '--porcelain=v2', '--branch'], cwd);
  if (status == null) return { repo: false };
  const log = await run('git', ['log', '-8', '--format=%ct%x09%s'], cwd);
  const g = { repo: true, ...parseGitStatus(status), recent: parseLog(log) };
  g.last = g.recent[0] || null;
  return g;
}

// Commits since a time, for the stand-up.
async function commitsSince(folder, since, home) {
  const out = await run('git', ['log', `--since=${Math.floor(since / 1000)}`, '--format=%ct%x09%s', '-50'], expandHome(folder, home));
  return parseLog(out);
}

// The top folder of the git repository a folder is in (or the folder itself if it is in none).
async function repoRoot(folder, home) {
  const out = await run('git', ['rev-parse', '--show-toplevel'], expandHome(folder, home));
  return out ? path.normalize(out.trim()) : path.resolve(expandHome(folder, home));
}

// Git repositories one level inside a folder (your Projects folder): candidates to track.
function discover(root, home) {
  const dir = expandHome(root, home);
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && fs.existsSync(path.join(dir, d.name, '.git')))
      .map((d) => path.join(dir, d.name));
  } catch { return []; }
}

module.exports = {
  STATES, emptyRegistry, loadRegistry, saveRegistry, expandHome, normPath, projectForPath, findProject, addProject, removeProject,
  addTodo, openTodos, completeTodo, addNote, setFocus, focusTime, startOfDay, parseGitStatus, parseLog, agentsByProject, health,
  flowAlerts, table, agoShort, projectsTable, boardTable, projectCard, describeProjects, gitInfo, commitsSince, repoRoot, discover, C,
};
