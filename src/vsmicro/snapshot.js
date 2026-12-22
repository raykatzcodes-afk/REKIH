// Takes a picture of an HTML page in a hidden window, with the box of every element, for VSMicro's
// Blazor previews. The page's own scripts do not run, and it has no access to REKIH.
'use strict';
const fs = require('fs');
const path = require('path');
const { BrowserWindow, session } = require('electron');

const ORIGIN = 'http://preview.localhost';
const WIDTH = 1280, MIN_HEIGHT = 200, MAX_HEIGHT = 8000;
const TYPES = {
  '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};
// Styles, fonts and pictures from a CDN may load; scripts and frames may not.
const CSP = "default-src 'none'; style-src 'self' https: 'unsafe-inline'; font-src 'self' https: data:; img-src 'self' https: data:; base-uri 'self'";

// Runs in the page: its height, then its elements in the shape of VSMicro's control tree (positions
// relative to the parent).
const MEASURE = `(() => {
  const kids = [...document.body.children].map((e) => e.getBoundingClientRect().bottom);
  return Math.ceil(Math.max(document.body.getBoundingClientRect().bottom, document.documentElement.getBoundingClientRect().height, ...kids));
})()`;
const TREE = `(() => {
  let count = 0;
  const walk = (el, ox, oy) => {
    count++;
    const r = el.getBoundingClientRect();
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join(' ').trim().replace(/\\s+/g, ' ');
    const text = own || el.getAttribute('placeholder') || (el.tagName === 'INPUT' && el.value) || '';
    const cls = (el.getAttribute('class') || '').trim().split(/\\s+/).filter(Boolean);
    const node = {
      type: el.tagName.toLowerCase(), name: el.id ? '#' + el.id : cls.length ? '.' + cls.join('.') : '',
      x: Math.round(r.left - ox), y: Math.round(r.top - oy), w: Math.round(r.width), h: Math.round(r.height),
      text: text.length > 40 ? text.slice(0, 40) + '…' : text, visible: r.width > 0 && r.height > 0, children: [],
    };
    // The variables behind it, from the renderer (razor-helper).
    try { const m = JSON.parse(el.dataset.vsm || 'null'); if (m) { node.vars = m.v; node.uses = m.all; node.file = m.file; } } catch { /* the project's own attribute */ }
    for (const c of el.children) {
      if (count >= 3000 || /^(script|style|link|template)$/i.test(c.tagName)) continue;
      node.children.push(walk(c, ox + node.x, oy + node.y));
    }
    return node;
  };
  const tree = walk(document.body, 0, 0);
  return { tree, count };
})()`;

let ses = null;
const pages = new Map(); // id -> { html, find }
let nextId = 1;

function previewSession() {
  if (ses) return ses;
  ses = session.fromPartition('vsmicro-preview'); // in memory
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.on('will-download', (ev) => ev.preventDefault());
  // Plain http never reaches the network: it is answered here from the project's files.
  ses.protocol.handle('http', (req) => {
    const url = new URL(req.url);
    const id = (/^p(\d+)\.preview\.localhost$/.exec(url.hostname) || [])[1];
    const page = pages.get(Number(id));
    if (!page) return new Response('', { status: 404 });
    if (url.pathname === '/') return new Response(page.html, { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP } });
    const file = page.find(url.pathname);
    if (!file) return new Response('', { status: 404 });
    return new Response(fs.readFileSync(file), { headers: { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' } });
  });
  return ses;
}

// html: a whole page; find(urlPath): the file behind a URL, or null.
async function snapshot(html, find) {
  const id = nextId++;
  pages.set(id, { html, find });
  const win = new BrowserWindow({
    show: false, width: WIDTH, height: 800, frame: false, skipTaskbar: true,
    webPreferences: { session: previewSession(), sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: true },
  });
  const wc = win.webContents;
  try {
    let timer;
    // A style sheet that never answers must not hold the picture back.
    await Promise.race([wc.loadURL(ORIGIN.replace('//', `//p${id}.`) + '/'), new Promise((r) => { timer = setTimeout(r, 15000); })]).finally(() => clearTimeout(timer));
    wc.debugger.attach('1.3');
    const size = (height) => wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: WIDTH, height, deviceScaleFactor: 1, mobile: false });
    await size(800);
    await wc.executeJavaScript('Promise.race([document.fonts.ready.then(() => 1), new Promise((r) => setTimeout(r, 3000))])');
    const full = await wc.executeJavaScript(MEASURE);
    const height = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, full));
    await size(height);
    const { tree, count } = await wc.executeJavaScript(TREE);
    const shot = await wc.debugger.sendCommand('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: WIDTH, height, scale: 1 } });
    return { image: 'data:image/png;base64,' + shot.data, width: WIDTH, height, tree, controls: count, cut: full > MAX_HEIGHT };
  } finally {
    pages.delete(id);
    if (!win.isDestroyed()) win.destroy();
  }
}

module.exports = { snapshot };
