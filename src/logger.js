// Session logging, main-process side: one text file per run of the app, in a folder the user picks.
// Settings live in logging.json next to the saved layout (Reset layout does not touch them).
// While a file is open, current-log.json says where it is, so `rekih client` (the overseer, a
// separate process) can add its own lines to the same file.
'use strict';
const fs = require('fs');
const path = require('path');
const { formatLines, logFileName } = require('./renderer/termlog');

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

// dataDir: the app's own folder (settings). defaultDir: where logs go until the user picks a folder.
function createLogger({ dataDir, defaultDir, header = [], now = () => new Date(), onChange = () => {} }) {
  const settingsFile = path.join(dataDir, 'logging.json');
  const currentFile = path.join(dataDir, 'current-log.json');
  const saved = readJson(settingsFile) || {};
  const settings = { enabled: !!saved.enabled, dir: typeof saved.dir === 'string' && saved.dir ? saved.dir : null };
  const startedAt = now();
  let file = null; // this run's log file, once logging has been on
  let fd = null; // the open log file
  let error = null;

  const dir = () => settings.dir || defaultDir;
  const state = () => ({ enabled: settings.enabled, dir: dir(), file, error });

  function saveSettings() {
    try { writeJson(settingsFile, settings); } catch { /* keep going with the settings in memory */ }
  }

  // Plain appends to an open file: small, in order, and on disk at once (nothing lost if the app
  // is killed). `fd` is the file descriptor.
  function write(text) {
    if (fd == null) return;
    try {
      fs.writeSync(fd, text.endsWith('\n') ? text : text + '\n');
    } catch (err) {
      error = err.message;
      try { fs.closeSync(fd); } catch { /* gone */ }
      fd = null;
      onChange(state());
    }
  }

  function open() {
    if (fd != null) return;
    error = null;
    try {
      fs.mkdirSync(dir(), { recursive: true });
      // One file per run: turning logging off and on again carries on in the same file; a new
      // folder starts a new file there.
      if (!file || path.dirname(file) !== path.resolve(dir())) {
        const continued = file;
        file = path.join(path.resolve(dir()), logFileName(startedAt));
        const fresh = !fs.existsSync(file);
        fd = fs.openSync(file, 'a');
        if (fresh) {
          write([
            'REKIH session log',
            `Started   ${startedAt.toString()}`,
            ...header,
            '',
            'Each line: time [source] text. Sources are the tab names, [app] for the app itself and',
            '[overseer] for rekih client. Terminal text is logged as it scrolls up, and the screen is',
            'logged whenever the terminal goes quiet.',
            continued ? `Continued from ${continued}` : '',
            '='.repeat(78),
          ].filter((l, i, a) => l !== '' || a[i - 1] !== '').join('\n'));
        }
      } else {
        fd = fs.openSync(file, 'a');
      }
      writeJson(currentFile, { file, pid: process.pid, at: Date.now() });
    } catch (err) {
      error = err.message;
      if (fd != null) { try { fs.closeSync(fd); } catch { /* gone */ } }
      fd = null;
    }
  }

  function close(note) {
    if (fd == null) return;
    if (note) event(note);
    if (fd != null) { try { fs.closeSync(fd); } catch { /* gone */ } }
    fd = null;
    try { fs.rmSync(currentFile); } catch { /* not there */ }
  }

  function event(text) {
    if (fd != null) write(formatLines(now(), 'app', String(text).split(/\r?\n/)));
  }

  // From the page: [{ source, lines: [..] }]. The page stamps nothing; the time is when it arrives
  // (the page sends every second or two).
  function lines(batch) {
    if (fd == null || !Array.isArray(batch)) return;
    const t = now();
    for (const b of batch) {
      if (!b || !Array.isArray(b.lines) || !b.lines.length) continue;
      const source = String(b.source || 'tab').replace(/[\r\n\]]/g, ' ').slice(0, 40);
      write(formatLines(t, source, b.lines.map((l) => String(l).slice(0, 4000))));
    }
  }

  function setEnabled(on) {
    if (on === settings.enabled && (!on || fd != null)) return state();
    settings.enabled = !!on;
    saveSettings();
    if (on) { open(); event('Logging turned on.'); } else close('Logging turned off.');
    onChange(state());
    return state();
  }

  function setDir(newDir) {
    if (!newDir) return state();
    close(fd != null ? `Log folder changed to ${newDir}; this log continues there.` : null);
    settings.dir = newDir;
    saveSettings();
    if (settings.enabled) open();
    onChange(state());
    return state();
  }

  function start() {
    if (settings.enabled) { open(); event('REKIH started.'); }
    onChange(state());
  }

  function stop() { close('REKIH closed.'); }

  return { start, stop, event, lines, setEnabled, setDir, state, dir, currentFile };
}

module.exports = { createLogger };
