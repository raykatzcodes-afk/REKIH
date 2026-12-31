// Layout maths shared by the page and the unit tests (plain script in the page, module in Node).
'use strict';
(function (root) {
  const MIN_SHARE = 0.05; // a pane never shrinks below 5% of its split

  // The width of an editor's file list, for a wanted width in a tab this wide: the names stay readable
  // and the code keeps some room. Anything that is not a number gives the usual width.
  const SIDE_WIDTH = 240;
  function sideWidth(want, tabWidth) {
    const w = Number.isFinite(want) ? Math.round(want) : SIDE_WIDTH;
    return Math.max(120, Math.min(w, Math.max(120, tabWidth - 240)));
  }

  // Dragging the gutter between children i and i+1 by `delta` (in size units) moves size from
  // one to the other; their sum never changes and neither drops below the minimum.
  function resizePair(sizes, i, delta) {
    const out = sizes.slice();
    const sum = sizes.reduce((a, b) => a + b, 0);
    const min = sum * MIN_SHARE;
    const pairSum = sizes[i] + sizes[i + 1];
    let a = sizes[i] + delta;
    a = Math.max(min, Math.min(pairSum - min, a));
    out[i] = a;
    out[i + 1] = pairSum - a;
    return out;
  }

  // What the address bar turns into a URL: a bare host gets http:// (local servers are the usual case).
  function normaliseUrl(text) {
    const t = String(text || '').trim();
    if (!t) return HOME_URL;
    // "localhost:5173" looks like a scheme, so only scheme:// or the few schemes without // count.
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t) || /^(about|data|mailto):/i.test(t)) return t;
    // Words, not an address (a space, or no dot and not localhost): search for them.
    if (/\s/.test(t) || !/^(localhost|[^/]+\.[^/]+)(:\d+)?(\/|$)/i.test(t)) {
      return 'https://www.google.com/search?q=' + encodeURIComponent(t);
    }
    // A local address gets http://, anything else https://.
    return (/^(localhost|127\.|\[?::1)/i.test(t) ? 'http://' : 'https://') + t;
  }

  function findParent(root, node) {
    if (root.type !== 'split') return null;
    if (root.children.includes(node)) return root;
    for (const c of root.children) {
      const p = findParent(c, node);
      if (p) return p;
    }
    return null;
  }

  // Puts `added` next to `node` (right of it for 'row', below it for 'col'; left or above with
  // `before`) by halving node's space. Returns the new root (it changes only when node was the root).
  function splitPane(root, node, dir, added, before = false) {
    const parent = findParent(root, node);
    if (parent && parent.dir === dir) {
      const i = parent.children.indexOf(node);
      const half = parent.sizes[i] / 2;
      parent.children.splice(before ? i : i + 1, 0, added);
      parent.sizes.splice(i, 1, half, half);
      return root;
    }
    const box = { type: 'split', dir, sizes: [50, 50], children: before ? [added, node] : [node, added] };
    if (!parent) return box;
    parent.children[parent.children.indexOf(node)] = box;
    return root;
  }

  // Where a tab dragged over a pane lands. `pane` and `tabbar` are the boxes (left, top, right,
  // bottom) of the pane and its tab bar. Over the tab bar: 'tabs' (join, at the spot). In the
  // pane: an outer quarter makes a new pane on that side ('left', 'right', 'top', 'bottom'),
  // the middle joins it ('center').
  function dropZone(pane, tabbar, x, y) {
    if (x < pane.left || x > pane.right || y < pane.top || y > pane.bottom) return null;
    if (y <= tabbar.bottom) return 'tabs';
    const w = pane.right - pane.left, h = pane.bottom - tabbar.bottom;
    const fx = (x - pane.left) / w, fy = (y - tabbar.bottom) / h;
    // The nearest edge wins when it is in its outer quarter.
    const edges = [['left', fx], ['right', 1 - fx], ['top', fy], ['bottom', 1 - fy]].sort((a, b) => a[1] - b[1]);
    return edges[0][1] < 0.25 ? edges[0][0] : 'center';
  }

  // Moves tab `tab` from pane node `from` to pane node `to`. zone 'tabs' or 'center' joins `to`
  // (at `index`, default the end); an edge zone makes a new pane beside `to` holding just the tab.
  // A pane left with no tabs goes away. Returns { root, pane } (pane: the node that has the tab
  // now), or null when the move would change nothing (a pane's only tab onto its own edge).
  function moveTab(root, from, tab, to, zone, index) {
    const at = from.tabs.indexOf(tab);
    if (at < 0) return null;
    const edge = { left: ['row', true], right: ['row', false], top: ['col', true], bottom: ['col', false] }[zone];
    if (edge && from === to && from.tabs.length === 1) return null;
    from.tabs.splice(at, 1);
    let target = to;
    if (edge) {
      target = { type: 'pane', active: 0, tabs: [] };
      root = splitPane(root, to, edge[0], target, edge[1]);
    }
    let i = index == null ? target.tabs.length : index;
    // Within one pane, the index was counted with the tab still in place.
    if (target === from && index != null && index > at) i -= 1;
    i = Math.max(0, Math.min(i, target.tabs.length));
    target.tabs.splice(i, 0, tab);
    target.active = i;
    if (from !== target) {
      from.active = Math.min(from.active, Math.max(0, from.tabs.length - 1));
      if (!from.tabs.length) root = removePane(root, from);
    }
    return { root, pane: target };
  }

  // Picture-in-picture, after a restart: the window shown last time. Its id holds while that window
  // stays open (on Windows it is the window handle); a window opened again gets a new id, so then
  // the same title is accepted. Titles can change (Spotify shows the song), hence the id first.
  function findSource(sources, saved) {
    if (!saved) return null;
    return sources.find((s) => s.id === saved.id) || sources.find((s) => s.name === saved.name) || null;
  }

  // Keeps the picture-in-picture box on screen and at least min size: { w, h, right, bottom }.
  function clampPip(s, view, minW, minH) {
    const w = Math.round(Math.max(minW, Math.min(s.w, view.width - 16)));
    const h = Math.round(Math.max(minH, Math.min(s.h, view.height - 16)));
    const right = Math.round(Math.max(0, Math.min(s.right, view.width - w)));
    const bottom = Math.round(Math.max(0, Math.min(s.bottom, view.height - h)));
    return { w, h, right, bottom };
  }

  // Takes a pane out; its space goes to the neighbour before it (or after, if it was first).
  // A split left with one child is replaced by that child. The last pane is never removed.
  function removePane(root, node) {
    const parent = findParent(root, node);
    if (!parent) return root;
    const i = parent.children.indexOf(node);
    const freed = parent.sizes[i];
    parent.children.splice(i, 1);
    parent.sizes.splice(i, 1);
    parent.sizes[Math.max(0, i - 1)] += freed;
    if (parent.children.length > 1) return root;
    const only = parent.children[0];
    const grand = findParent(root, parent);
    if (!grand) return only;
    grand.children[grand.children.indexOf(parent)] = only;
    return root;
  }

  // Shared settings for the page and the main process.
  const HOME_URL = 'https://www.google.com'; // where browser tabs start
  // The local Qwen model through Ollama: qwen4:35b-a3b with a 32k context and a reply cap
  // (tools/qwen.Modelfile; `ollama create qwen4-workspace -f tools/qwen.Modelfile` makes it).
  // QWEN_COMMAND `qwen` runs the app's own Qwen agent (src/qwen/agent.js; core.commandLine turns
  // it into the real command line): it can list, read and search files in the tab's folder and
  // asks before writing or running anything. Plain `ollama run` is only a chat and cannot see the
  // disk; Codex with --oss worked but looked like Codex and spent ~18k of the 32k tokens on itself.
  const QWEN_COMMAND = 'qwen';
  const QWEN_CHAT_COMMAND = 'ollama run qwen4-workspace';
  const OLD_QWEN_COMMANDS = ['ollama run qwen4', QWEN_CHAT_COMMAND, 'codex --oss --local-provider ollama -m qwen4-workspace:latest'];
  // The local model the Qwen tabs use: any Ollama model, set from the bird menu (Local AI model…).
  const DEFAULT_LOCAL_MODEL = 'qwen4-workspace';
  const DEFAULT_OLLAMA_HOST = 'http://127.0.0.1:11434';
  // Model names go into a command line, so only the characters Ollama names use are allowed
  // ("llama3.2", "qwen4:35b-a3b", "hf.co/user/model:Q4_K_M"). Anything else gives the default.
  function safeModel(name) {
    const n = String(name || '').trim();
    return /^[A-Za-z0-9][\w.\-:/]{0,127}$/.test(n) ? n : DEFAULT_LOCAL_MODEL;
  }
  function safeHost(url) {
    const u = String(url || '').trim().replace(/\/+$/, '');
    return /^https?:\/\/[\w.\-]+(:\d{1,5})?$/.test(u) ? u : DEFAULT_OLLAMA_HOST;
  }
  const ALL_PROJECTS = '~/Projects';
  const MAX_RECENT = 8;

  function eachPane(node, fn) {
    if (node.type === 'pane') fn(node);
    else node.children.forEach((c) => eachPane(c, fn));
  }

  // Points the whole workspace at one project folder: every terminal starts there, editor tabs and
  // the Files drawer show it, open files elsewhere are closed. Layout, names and sizes stay.
  // `folder` = ALL_PROJECTS goes back to the overview of every project (no project set).
  function openProject(ws, folder) {
    eachPane(ws.root, (p) => {
      for (const t of p.tabs) {
        if (t.kind === 'terminal') t.cwd = folder;
        if (t.kind === 'editor') { t.root = folder; t.files = []; t.file = null; }
      }
    });
    ws.explorer = Object.assign({}, ws.explorer, { root: folder });
    if (folder === ALL_PROJECTS) {
      ws.project = null;
    } else {
      ws.project = folder;
      ws.recentProjects = [folder].concat((ws.recentProjects || []).filter((p) => p !== folder)).slice(0, MAX_RECENT);
    }
    return ws;
  }

  // The folder new terminals start in.
  function workFolder(ws) {
    return ws.project || ALL_PROJECTS;
  }

  const api = {
    sideWidth, SIDE_WIDTH, resizePair, normaliseUrl, findParent, splitPane, removePane, openProject, workFolder, dropZone, moveTab, findSource, clampPip,
    safeModel, safeHost, DEFAULT_LOCAL_MODEL, DEFAULT_OLLAMA_HOST,
    MIN_SHARE, HOME_URL, QWEN_COMMAND, QWEN_CHAT_COMMAND, OLD_QWEN_COMMANDS, ALL_PROJECTS,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Layout = api;
})(this);
