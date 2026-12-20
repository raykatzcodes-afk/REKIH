// REKIH's side of the overseer (main process). While `rekih client` runs (it writes a heartbeat
// file every few seconds), REKIH saves what the window shows once a minute into <userData>/overseer:
//   shots/shot-YYYYMMDD-HHMMSS.jpg   a screenshot of the whole window (the newest 60 are kept)
//   snapshot.json                    every tab: its name, what runs in it, folder, the end of its text
// Nothing is captured while no client runs, and nothing leaves this computer from here.
'use strict';
const fs = require('fs');
const path = require('path');
const { oldShots, shotName } = require('./board');

const CHECK_MS = 5000;
const ALIVE_MS = 45000; // a heartbeat older than this means the client is gone
const KEEP_SHOTS = 60;
const SHOT_WIDTH = 1600;

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

// True if the process still runs (a closed terminal window ends the client without a goodbye).
function running(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true; // no pid: go by the heartbeat alone
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

function writeJson(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

// getWin: () => BrowserWindow | null. onWatching(bool): tells the page to show or hide its badge.
function startOverseer(dir, getWin, onWatching) {
  const shots = path.join(dir, 'shots');
  let last = 0;
  let busy = false;
  let watching = false;

  const tick = async () => {
    const hb = readJson(path.join(dir, 'client.json'));
    const alive = !!hb && Date.now() - hb.at < ALIVE_MS && running(hb.pid);
    if (alive !== watching) { watching = alive; onWatching(alive); }
    if (!alive || busy) return;
    const every = Math.min(600, Math.max(20, Number(hb.every) || 60)) * 1000;
    if (Date.now() - last < every && !(hb.wantAt > last)) return;
    const win = getWin();
    if (!win || win.isDestroyed()) return;

    busy = true;
    last = Date.now();
    try {
      const page = await win.webContents.executeJavaScript('window.__overseerSnapshot ? window.__overseerSnapshot() : null', true);
      let shot = null;
      // A minimized window draws nothing, so there is no picture then (the text still comes).
      if (!win.isMinimized()) {
        let img = await win.webContents.capturePage();
        if (!img.isEmpty()) {
          if (img.getSize().width > SHOT_WIDTH) img = img.resize({ width: SHOT_WIDTH, quality: 'good' });
          fs.mkdirSync(shots, { recursive: true });
          shot = shotName(last);
          fs.writeFileSync(path.join(shots, shot), img.toJPEG(75));
        }
      }
      writeJson(path.join(dir, 'snapshot.json'), { at: last, shot, minimized: win.isMinimized(), ...(page || { tabs: [] }) });
      for (const old of oldShots(fs.readdirSync(shots).filter((n) => n.endsWith('.jpg')), KEEP_SHOTS)) {
        try { fs.rmSync(path.join(shots, old)); } catch { /* in use: next time */ }
      }
    } catch (err) {
      try { writeJson(path.join(dir, 'snapshot-error.json'), { at: Date.now(), error: String(err && err.message) }); } catch { /* ignore */ }
    } finally {
      busy = false;
    }
  };

  fs.mkdirSync(dir, { recursive: true });
  const timer = setInterval(tick, CHECK_MS);
  return {
    stop: () => clearInterval(timer),
    isWatching: () => watching,
  };
}

module.exports = { startOverseer };
