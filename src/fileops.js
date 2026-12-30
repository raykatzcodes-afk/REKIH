// New files and folders, and renaming, for the file trees. Nothing here overwrites a file; deleting
// goes to the recycle bin and is done in main.js (it needs Electron).
'use strict';
const fs = require('fs');
const path = require('path');
const { projectOf } = require('./vsmicro/host');

// Why a name can't be used, or null. New files may name folders on the way: "Models/Station.cs".
function badName(name, { slashes = false, platform = process.platform } = {}) {
  if (!name || !name.trim()) return 'Type a name.';
  const parts = slashes ? name.split(/[\\/]/) : [name];
  for (const p of parts) {
    if (!p || p === '.' || p === '..') return 'That is not a name.';
    if (/[\\/\0]/.test(p)) return 'A name cannot have a slash in it.';
    if (platform !== 'win32') continue;
    if (/[<>:"|?*\x00-\x1f]/.test(p)) return 'A name cannot have any of < > : " | ? * in it.';
    if (/[. ]$/.test(p)) return 'A name cannot end in a dot or a space.';
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p)) return `Windows keeps the name ${p} for itself.`;
  }
  return null;
}

// What a new file starts with: a C# file in a project gets its namespace and a type of its name.
function starter(file) {
  if (!/\.cs$/i.test(file)) return '';
  const project = projectOf(file);
  const name = path.basename(file, path.extname(file));
  if (!project || !/^[\p{L}_][\p{L}\p{N}_]*$/u.test(name)) return '';
  const m = /<RootNamespace>\s*([^<]+?)\s*<\/RootNamespace>/.exec(fs.readFileSync(project, 'utf8'));
  const folders = path.relative(path.dirname(project), path.dirname(file)).split(path.sep).filter(Boolean);
  const space = [m ? m[1] : path.basename(project, path.extname(project)), ...folders]
    .flatMap((p) => p.split('.')).map((p) => p.replace(/[^\p{L}\p{N}_]/gu, '_').replace(/^(?=\p{N})/u, '_')).join('.');
  return `namespace ${space};\n\npublic ${/^I\p{Lu}/u.test(name) ? 'interface' : 'class'} ${name}\n{\n}\n`;
}

const said = (err, what) => ({ ok: false, error: err.code === 'EEXIST' ? `${what} already exists.` : err.code === 'EPERM' || err.code === 'EACCES' || err.code === 'EBUSY' ? `${what} is in use or protected.` : err.message });

function create(dir, name, folder) {
  const bad = badName(name, { slashes: true });
  if (bad) return { ok: false, error: bad };
  const file = path.join(dir, ...name.split(/[\\/]/));
  try {
    if (folder) {
      if (fs.existsSync(file)) return { ok: false, error: `${name} already exists.` };
      fs.mkdirSync(file, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, starter(file), { flag: 'wx' });
    }
    return { ok: true, path: file };
  } catch (err) { return said(err, name); }
}

function rename(from, to) {
  const bad = badName(path.basename(to));
  if (bad) return { ok: false, error: bad };
  try {
    // Only the capitals differ: the "existing" file is this one.
    const same = from.toLowerCase() === to.toLowerCase();
    if (!same && fs.existsSync(to)) return { ok: false, error: `${path.basename(to)} already exists.` };
    fs.renameSync(from, to);
    return { ok: true, path: to };
  } catch (err) { return said(err, path.basename(from)); }
}

module.exports = { create, rename, badName, starter };
