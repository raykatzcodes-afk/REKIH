// Changes to many files at once (a rename, replace in files), main process side: files not open in the
// editor. Every file is read and checked before the first one is written, a write that fails puts the
// earlier ones back, and the last batches can be undone while the files are still as they were left.
'use strict';
const fs = require('fs');
const crypto = require('crypto');
const { looksBinary } = require('./core');
const TextEdits = require('./renderer/textedits');

const BOM = '\uFEFF';
const batches = new Map(); // id -> [{ file, before, after }]
const KEEP = 5;

// A text file as { bom, text }. Throws for anything that would not survive being written back as UTF-8.
function readText(file) {
  const buf = fs.readFileSync(file);
  if (looksBinary(buf)) throw new Error('it is not a text file');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf); } catch { throw new Error('it is not saved as UTF-8'); }
  return text.startsWith(BOM) ? { bom: BOM, text: text.slice(1) } : { bom: '', text };
}

function writeAll(list) {
  const done = [];
  try {
    for (const f of list) { fs.writeFileSync(f.file, f.after, 'utf8'); done.push(f); }
  } catch (err) {
    for (const f of done) { try { fs.writeFileSync(f.file, f.before, 'utf8'); } catch { /* reported below */ } }
    throw new Error(`Nothing was changed: ${err.message}`);
  }
}

// files: [{ file, edits }]. -> { ok, id } or { ok: false, error } with no file touched.
function applyToFiles(files) {
  const list = [];
  for (const { file, edits } of files) {
    try {
      const { bom, text } = readText(file);
      list.push({ file, before: bom + text, after: bom + TextEdits.apply(text, edits) });
    } catch (err) {
      return { ok: false, error: `Nothing was changed: ${file}: ${err.message}.` };
    }
  }
  try { writeAll(list); } catch (err) { return { ok: false, error: err.message }; }
  const id = crypto.randomUUID();
  batches.set(id, list);
  while (batches.size > KEEP) batches.delete(batches.keys().next().value);
  return { ok: true, id };
}

// Puts a batch back. Refused as a whole when one of its files was changed since.
function undo(id) {
  const list = batches.get(id);
  if (!list) return { ok: false, error: 'This can no longer be undone.' };
  for (const f of list) {
    let now = null;
    try { now = fs.readFileSync(f.file, 'utf8'); } catch { /* gone */ }
    if (now !== f.after) return { ok: false, error: `Not undone: ${f.file} has changed since.` };
  }
  try { writeAll(list.map((f) => ({ file: f.file, before: f.after, after: f.before }))); } catch (err) { return { ok: false, error: err.message }; }
  batches.delete(id);
  return { ok: true };
}

module.exports = { applyToFiles, undo, readText };
