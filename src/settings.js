// The editor settings (bird menu > Settings, Ctrl+,): one file in REKIH's data folder, shared by its windows.
'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULTS = { fontSize: 13, tabSize: 'auto', wordWrap: false, minimap: true, formatOnSave: false, autoSave: 'off', csharp: true };

const CHECK = {
  fontSize: (v) => Number.isInteger(v) && v >= 8 && v <= 32,
  tabSize: (v) => v === 'auto' || [2, 3, 4, 8].includes(v),
  autoSave: (v) => ['off', 'delay', 'focus'].includes(v),
};

// Known settings with sensible values; anything else falls back to the default.
function clean(o) {
  const out = {};
  for (const [k, d] of Object.entries(DEFAULTS)) {
    const v = o && o[k];
    out[k] = v !== undefined && (CHECK[k] ? CHECK[k](v) : typeof v === typeof d) ? v : d;
  }
  return out;
}

function createSettings(dir) {
  const file = path.join(dir, 'settings.json');
  let now = null;
  const get = () => {
    if (!now) { try { now = clean(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { now = clean(null); } }
    return now;
  };
  const set = (patch) => {
    now = clean({ ...get(), ...patch });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(now, null, 2));
    fs.renameSync(file + '.tmp', file);
    return now;
  };
  return { get, set };
}

module.exports = { createSettings, clean, DEFAULTS };
