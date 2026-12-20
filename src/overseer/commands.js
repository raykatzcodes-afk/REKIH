// The project commands, shared by the overseer's board (/projects, /track, /todo …) and the plain
// command line (rekih projects, rekih track …). Each returns lines to print; the caller saves the
// registry when `changed` is set, and sends `ask` (a question with facts) to the model if there is one.
'use strict';
const fs = require('fs');
const path = require('path');
const P = require('./projects');

const C = P.C;

const PROJECT_HELP = [
  `${C.bold}Projects${C.reset}  (a project can be named by its number, its name, or the start of it)`,
  '  /projects, /p          the table of every tracked project: state, git, agents, to-dos, focus time',
  '  /p <project>           everything about one project: goal, next step, commits, to-dos, notes',
  '  /track                 track the folders your REKIH tabs work in',
  '  /track <folder|n|all>  track a folder, or what /scan found ("as <name>" names it)',
  '  /scan                  git repositories in ~/Projects you are not tracking yet',
  '  /untrack <project>     stop tracking (nothing on disk is touched)',
  '  /focus <project>       the project you are on now: timed, and advice leans to it   /focus off',
  '  /goal [project] <text>   what done looks like       /step [project] <text>   the next concrete step',
  '  /todo [project] <text>   add a to-do (no text: list them)   /done [project] <n|text>   tick one off',
  '  /status <project> active|paused|blocked|done [why]   /note [project] <text>   a note with the time',
  '  /standup [hours]       what got done, what is in progress, what is blocked (from git, to-dos and the agents)',
  `  ${C.dim}[project] can be left out: it then means your focus project. Or start with @name to be sure.${C.reset}`,
];

// Which project a command means: "@name" or an exact name as the first word, else the focus project
// (else the only one). Returns { project, rest } or { error }.
function pickProject(reg, words, { exactOnly = true } = {}) {
  const [first, ...rest] = words;
  if (first && first.startsWith('@')) {
    const p = P.findProject(reg, first.slice(1));
    return p ? { project: p, rest } : { error: `No tracked project "${first.slice(1)}". /projects lists them.` };
  }
  if (first) {
    const exact = reg.projects.find((p) => p.name.toLowerCase() === first.toLowerCase());
    const loose = !exactOnly && P.findProject(reg, first);
    if (exact || loose) return { project: exact || loose, rest };
  }
  if (reg.focus) {
    const f = reg.projects.find((p) => p.name === reg.focus.name);
    if (f) return { project: f, rest: words };
  }
  if (reg.projects.length === 1) return { project: reg.projects[0], rest: words };
  return { error: reg.projects.length ? 'Which project? Start with its name (or @name), or set a focus with /focus <project>.'
    : 'No projects tracked yet. /track starts with the folders your tabs work in; /scan finds the rest.' };
}

const ok = (lines, extra) => ({ lines: [].concat(lines), changed: true, ...extra });
const say = (lines, extra) => ({ lines: [].concat(lines), changed: false, ...extra });
const tick = `${C.green}✔${C.reset}`;

// The folders worth tracking among the tabs' folders: not your home, not the Projects folder itself.
function tabFolders(snapshot, home) {
  const skip = new Set([P.normPath(home), P.normPath(path.join(home, 'Projects'))]);
  const seen = new Map();
  for (const t of (snapshot && snapshot.tabs) || []) {
    if (t.kind !== 'terminal' || !t.cwd) continue;
    const n = P.normPath(t.cwd, process.platform, home);
    if (!skip.has(n) && !seen.has(n)) seen.set(n, P.expandHome(t.cwd, home));
  }
  if (snapshot && snapshot.project) {
    const n = P.normPath(snapshot.project, process.platform, home);
    if (!skip.has(n) && !seen.has(n)) seen.set(n, P.expandHome(snapshot.project, home));
  }
  return [...seen.values()];
}

// ctx: { reg, gits, byProject, snapshot, now, width, home, scan (last /scan result), boardProjects }
async function run(ctx, cmd, args) {
  const { reg, now, width, home } = ctx;
  const words = args.trim() ? args.trim().split(/\s+/) : [];
  const text = (ws) => ws.join(' ').trim();

  switch (cmd) {
    case 'projects': case 'p': {
      if (words.length) {
        const p = P.findProject(reg, text(words));
        if (!p) return say(`${C.red}No tracked project "${text(words)}".${C.reset} /projects lists them.`);
        const says = (ctx.boardProjects || []).find((b) => b.name.toLowerCase() === p.name.toLowerCase());
        return say(P.projectCard(reg, p, ctx.gits[p.name], ctx.byProject.get(p.name), now, width, says && says.state));
      }
      if (!reg.projects.length) return say(['No projects tracked yet.', '  /track    track the folders your REKIH tabs work in', '  /scan     list the git repositories in ~/Projects']);
      const lines = P.projectsTable(reg, ctx.gits, ctx.byProject, now, width);
      const untracked = ctx.byProject.get(null);
      if (untracked && untracked.some((a) => a.agent)) {
        lines.push(`${C.dim}Agent tabs outside every tracked project: ${untracked.filter((a) => a.agent).map((a) => a.title).join(', ')}. /track adds their folders.${C.reset}`);
      }
      lines.push(`${C.dim}Changes: +staged ~changed ?new · Sync: ↑ahead ↓behind · Agents: ●working ◆waiting ○idle · Focus: time today${C.reset}`);
      return say(lines);
    }

    case 'scan': {
      const found = P.discover(path.join(home, 'Projects'), home);
      ctx.scan = found;
      if (!found.length) return say('No git repositories in ~/Projects.');
      const lines = [`${C.bold}Git repositories in ~/Projects${C.reset}  ${C.dim}(/track <n> or /track all)${C.reset}`];
      found.forEach((f, i) => {
        const t = P.projectForPath(reg, f, process.platform, home);
        lines.push(`  ${String(i + 1).padStart(2)}. ${t ? C.dim + path.basename(f) + ` (tracked as ${t.name})` + C.reset : path.basename(f)}`);
      });
      return say(lines, { scan: found });
    }

    case 'track': {
      let name = null;
      const asAt = words.findIndex((w) => w.toLowerCase() === 'as');
      let targetWords = words;
      if (asAt >= 0) { name = text(words.slice(asAt + 1)); targetWords = words.slice(0, asAt); }
      const target = text(targetWords);
      let folders;
      if (!target) folders = tabFolders(ctx.snapshot, home);
      else if (target === 'all' && ctx.scan) folders = ctx.scan;
      else if (/^\d+$/.test(target) && ctx.scan && ctx.scan[Number(target) - 1]) folders = [ctx.scan[Number(target) - 1]];
      else if (target === '.') folders = [ctx.cwd || process.cwd()];
      else {
        const full = path.resolve(P.expandHome(target, home));
        const alt = path.join(home, 'Projects', target);
        if (fs.existsSync(full) && fs.statSync(full).isDirectory()) folders = [full];
        else if (fs.existsSync(alt)) folders = [alt];
        else return say(`${C.red}No folder "${target}".${C.reset} Give a path, a folder in ~/Projects, or a number from /scan.`);
      }
      if (!folders.length) return say('Your tabs all work in ~/Projects itself, so there is no one project to track. /scan lists the repositories in it.');
      const lines = [];
      let changed = false;
      for (const f of folders) {
        const root = await P.repoRoot(f, home);
        const { project, added } = P.addProject(reg, { folder: root, name: folders.length === 1 ? name : null, now, home });
        if (added) { changed = true; lines.push(`${tick} Tracking ${C.bold}${project.name}${C.reset} ${C.dim}${root}${C.reset}`); }
        else lines.push(`${C.dim}Already tracked: ${project.name}${C.reset}`);
      }
      if (changed && reg.projects.length && !reg.focus) lines.push(`${C.dim}Next: /focus <project> for the one you are on, /goal and /todo to give it direction.${C.reset}`);
      return { lines, changed, refresh: true };
    }

    case 'untrack': {
      const p = P.findProject(reg, text(words));
      if (!p) return say(`${C.red}Which project?${C.reset} /untrack <name or number>`);
      P.removeProject(reg, p, now);
      return ok(`${tick} Stopped tracking ${p.name}. ${C.dim}(Its folder is untouched.)${C.reset}`);
    }

    case 'focus': {
      const q = text(words);
      if (!q) {
        if (!reg.focus) return say('No focus set. /focus <project> starts one.');
        return say(`Focus: ${C.magenta}${reg.focus.name}${C.reset} for ${P.agoShort(now - reg.focus.since)} (today ${P.agoShort(P.focusTime(reg, reg.focus.name, P.startOfDay(now), now))}).`);
      }
      if (/^(off|none|stop)$/i.test(q)) {
        if (!reg.focus) return say('No focus was set.');
        const was = reg.focus;
        P.setFocus(reg, null, now);
        return ok(`${tick} Focus on ${was.name} ended after ${P.agoShort(now - was.since)}.`, { journal: `focus off: ${was.name} (${P.agoShort(now - was.since)})` });
      }
      const p = P.findProject(reg, q);
      if (!p) return say(`${C.red}No tracked project "${q}".${C.reset} /projects lists them, /track adds one.`);
      if (reg.focus && reg.focus.name === p.name) return say(`Already focused on ${p.name} (${P.agoShort(now - reg.focus.since)}).`);
      const was = reg.focus;
      P.setFocus(reg, p.name, now);
      const lines = [`${tick} Focus: ${C.magenta}${C.bold}${p.name}${C.reset}${was ? ` ${C.dim}(was ${was.name} for ${P.agoShort(now - was.since)})${C.reset}` : ''}`];
      if (!p.goal) lines.push(`${C.dim}It has no goal yet: /goal <what done looks like>${C.reset}`);
      if (p.next) lines.push(`Next step: ${p.next}`);
      else if (P.openTodos(p)[0]) lines.push(`First to-do: ${P.openTodos(p)[0].text}`);
      else lines.push(`${C.dim}No next step yet: /step <the next concrete step>${C.reset}`);
      return ok(lines, { journal: `focus: ${p.name}` });
    }

    case 'goal': case 'step': case 'note': {
      const pick = pickProject(reg, words);
      if (pick.error) return say(`${C.red}${pick.error}${C.reset}`);
      const { project: p, rest } = pick;
      const t = text(rest);
      const field = cmd === 'step' ? 'next' : cmd;
      if (!t) {
        if (cmd === 'note') return say(p.notes.length ? p.notes.slice(-8).map((n) => `  ${C.dim}${P.agoShort(now - n.at).padStart(6)}${C.reset}  ${n.text}`) : `No notes on ${p.name}.`);
        return say(`${p.name} ${cmd === 'step' ? 'next step' : 'goal'}: ${p[field] || C.dim + 'none' + C.reset}`);
      }
      if (cmd === 'note') { P.addNote(p, t, now); return ok(`${tick} Noted on ${p.name}.`, { journal: `note on ${p.name}: ${t}` }); }
      p[field] = t.slice(0, 300);
      return ok(`${tick} ${p.name} ${cmd === 'step' ? 'next step' : 'goal'}: ${p[field]}`, { journal: `${cmd === 'step' ? 'next step' : 'goal'} for ${p.name}: ${t}` });
    }

    case 'todo': {
      const pick = pickProject(reg, words);
      if (pick.error) return say(`${C.red}${pick.error}${C.reset}`);
      const { project: p, rest } = pick;
      const t = text(rest);
      if (!t) {
        const open = P.openTodos(p);
        if (!open.length) return say(`Nothing open on ${p.name}. /todo ${p.name} <task> adds one.`);
        return say([`${C.bold}${p.name}${C.reset} to-do`, ...open.map((x, i) => `  ${String(i + 1).padStart(2)}. ☐ ${x.text} ${C.dim}(${P.agoShort(now - x.at)})${C.reset}`)]);
      }
      const todo = P.addTodo(p, t, now);
      return ok(`${tick} Added to ${p.name} (${P.openTodos(p).length} open): ${todo.text}`, { journal: `todo on ${p.name}: ${todo.text}` });
    }

    case 'done': {
      const pick = pickProject(reg, words);
      if (pick.error) return say(`${C.red}${pick.error}${C.reset}`);
      const { project: p, rest } = pick;
      const todo = P.completeTodo(p, text(rest) || '1', now);
      if (!todo) return say(`${C.red}No open to-do "${text(rest)}" on ${p.name}.${C.reset} /todo ${p.name} lists them.`);
      const left = P.openTodos(p);
      return ok([`${tick} Done on ${p.name}: ${C.dim}${todo.text}${C.reset}`, left.length ? `Next up: ${left[0].text}` : `${C.green}No to-dos left on ${p.name}.${C.reset}`],
        { journal: `done on ${p.name}: ${todo.text}` });
    }

    case 'status': {
      const p = words.length ? P.findProject(reg, words[0]) : null;
      const st = (words[1] || '').toLowerCase();
      if (!p || !P.STATES.includes(st)) return say(`${C.red}Use: /status <project> ${P.STATES.join('|')} [why]${C.reset}`);
      p.status = st;
      const why = text(words.slice(2));
      if (why) P.addNote(p, `${st}: ${why}`, now);
      if (st === 'done' && reg.focus && reg.focus.name === p.name) P.setFocus(reg, null, now);
      return ok(`${tick} ${p.name} is ${st}${why ? `: ${why}` : ''}.`, { journal: `${p.name} ${st}${why ? `: ${why}` : ''}` });
    }

    case 'standup': {
      const hours = Number(words[0]) > 0 ? Math.min(24 * 14, Number(words[0])) : null;
      const since = hours ? now - hours * 3600e3 : Math.min(P.startOfDay(now), now - 12 * 3600e3);
      const facts = [];
      for (const p of reg.projects) {
        if (p.status === 'done' && !(p.todos.some((t) => t.doneAt > since))) continue;
        const commits = await P.commitsSince(p.path, since, home);
        const done = p.todos.filter((t) => t.done && t.doneAt > since).map((t) => t.text);
        const open = P.openTodos(p).map((t) => t.text);
        const notes = p.notes.filter((n) => n.at > since).map((n) => n.text);
        const ft = P.focusTime(reg, p.name, since, now);
        facts.push([
          `## ${p.name} (status ${p.status}${p.goal ? `; goal: ${p.goal}` : ''}${p.next ? `; next step: ${p.next}` : ''})`,
          `Focus time: ${P.agoShort(ft)}`,
          commits.length ? 'Commits:\n' + commits.map((c) => `- ${c.subject}`).join('\n') : 'No commits.',
          done.length ? 'To-dos done:\n' + done.map((t) => `- ${t}`).join('\n') : '',
          open.length ? 'Open to-dos:\n' + open.slice(0, 8).map((t) => `- ${t}`).join('\n') : '',
          notes.length ? 'Notes:\n' + notes.map((t) => `- ${t}`).join('\n') : '',
        ].filter(Boolean).join('\n'));
      }
      if (ctx.journalSince) {
        const j = ctx.journalSince(since);
        if (j) facts.push('## What the overseer saw (its journal)\n' + j);
      }
      if (!facts.length) return say('Nothing to report: track projects first (/track).');
      const label = `/standup (since ${new Date(since).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' })})`;
      const question = 'Write my stand-up from these facts, since ' + new Date(since).toLocaleString('en-GB') + '. Sections: ' +
        'Done (what actually got finished, from commits and ticked to-dos), In progress (what agents and I are on now), ' +
        'Blocked or at risk (anything waiting, failing, stalled, uncommitted for long), Next (the next 3 moves, focus project first). ' +
        'Short bullets, one line each, name the project in each. Do not invent work that is not in the facts.\n\n' + facts.join('\n\n');
      return say([], { ask: question, label });
    }

    default:
      return null; // not a project command
  }
}

const COMMANDS = ['projects', 'p', 'scan', 'track', 'untrack', 'focus', 'goal', 'step', 'note', 'todo', 'done', 'status', 'standup'];

module.exports = { run, pickProject, tabFolders, PROJECT_HELP, COMMANDS };
