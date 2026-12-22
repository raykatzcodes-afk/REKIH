#!/usr/bin/env node
// The `rekih` command. `rekih client` starts the overseer (src/overseer/client.js); the project
// commands (rekih projects, rekih focus …) work on their own (src/overseer/commands.js).
// Anything else may be one of your own add-ons (src/addons.js).
'use strict';
const addons = require('../src/addons');

const [cmd, ...rest] = process.argv.slice(2);
const PROJECT_COMMANDS = ['projects', 'p', 'scan', 'track', 'untrack', 'focus', 'goal', 'step', 'note', 'todo', 'done', 'status', 'standup'];

const fail = (err) => {
  process.stdout.write('\x1b[?25h\x1b[?1049l');
  console.error(err && err.stack || err);
  process.exit(1);
};

if (cmd === 'client' || cmd === 'overseer') {
  require('../src/overseer/client').main(rest).catch(fail);
} else if (cmd === 'claude' || cmd === 'qwen') {
  // The overseer with that brain (and it stays the choice for `rekih client`).
  require('../src/overseer/client').main(['--brain', cmd, ...rest]).catch(fail);
} else if (PROJECT_COMMANDS.includes(cmd)) {
  require('../src/overseer/client').cli(cmd, rest).catch(fail);
} else if (addons.find(cmd)) {
  Promise.resolve().then(() => addons.load(cmd).main(rest)).catch(fail);
} else {
  console.log(`REKIH (REKTEK IDE & Harness)

  rekih client                  the overseer: a live board of your agents and projects
  rekih claude                  the overseer with Claude as its brain (Claude Code CLI)
  rekih qwen                    the overseer with the local model as its brain (Ollama)
  rekih client --help           its options

Projects (the same as /projects, /focus … inside the overseer):
  rekih projects                every tracked project: state, git, agents, to-dos, focus time
  rekih p <project>             one project in full
  rekih track [folder|n|all]    track a folder (none: the folders your REKIH tabs work in)
  rekih scan                    git repositories in ~/Projects you are not tracking yet
  rekih untrack <project>
  rekih focus <project|off>     the project you are on now
  rekih goal [project] <text>   rekih step [project] <text>   rekih note [project] <text>
  rekih todo [project] <text>   rekih done [project] <n|text>
  rekih status <project> active|paused|blocked|done [why]
  rekih standup [hours]         what got done, in progress, blocked, next (asks the local model)`);
  const mine = addons.list();
  if (mine.length) console.log('\nYour add-ons (~/.rekih/addons):\n' + mine.map((a) => `  rekih ${a.name.padEnd(23)} ${a.summary}`).join('\n'));
  if (cmd && cmd !== 'help' && cmd !== '--help' && cmd !== '-h') {
    console.error(`\nUnknown command: ${cmd}`);
    process.exitCode = 2;
  }
}
