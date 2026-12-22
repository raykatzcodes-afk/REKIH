'use strict';
// Which windows REKIH opens next time: the ones that were open when it closed, the last used on top.
// '' is the main window; 'p-<hash>' is a project window.

// Closing every window one after another is how people close the app, so windows closed within this
// long of the last one count as open. One closed earlier was closed on purpose.
const TOGETHER_MS = 30000;

const isKey = (k) => k === '' || (typeof k === 'string' && /^p-[0-9a-f]{10}$/.test(k));

// closed: [{ key, at, used }] in closing order; `used` = when the window last had the focus.
function openAtClose(closed) {
  if (!closed.length) return [];
  const end = closed[closed.length - 1].at;
  return order(closed.filter((c) => end - c.at <= TOGETHER_MS));
}

function order(list) {
  return [...list].sort((a, b) => (a.used || 0) - (b.used || 0)).map((c) => c.key);
}

// The saved list, checked. Nothing usable saved: the main window.
function toOpen(saved, exists) {
  const keys = Array.isArray(saved) ? [...new Set(saved)].filter((k) => isKey(k) && (k === '' || exists(k))) : [];
  return keys.length ? keys : [''];
}

module.exports = { openAtClose, order, toOpen, TOGETHER_MS };
