// Your own `rekih` commands: ~/.rekih/addons/<name>.js adds `rekih <name>`. The file exports
// main(args) and, for the help, a one-line summary. They live outside REKIH, so they stay yours.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const folder = () => process.env.REKIH_ADDONS || path.join(os.homedir(), '.rekih', 'addons');

// The add-on's file, or null. The name becomes part of a path, so only plain names count.
function find(name) {
  if (!/^[a-z][a-z0-9-]*$/.test(name || '')) return null;
  const file = path.join(folder(), name + '.js');
  return fs.existsSync(file) ? file : null;
}

const load = (name) => require(find(name));

function list() {
  let files = [];
  try { files = fs.readdirSync(folder()); } catch { /* no add-ons */ }
  return files.filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3)).filter(find).sort().map((name) => {
    try { return { name, summary: String(load(name).summary || '') }; } catch (err) { return { name, summary: `(does not load: ${err.message.split('\n')[0]})` }; }
  });
}

module.exports = { find, load, list };
