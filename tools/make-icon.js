// Renders build/icon.svg into build/icon.png (512) and build/icon.ico (16-256, PNG-in-ICO).
// Run with Electron so Chromium does the drawing: `npx electron tools/make-icon.js`
'use strict';
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const buildDir = path.join(__dirname, '..', 'build');
const svg = fs.readFileSync(path.join(buildDir, 'icon.svg'), 'utf8');

// The page draws the SVG on a canvas and returns PNG bytes (capturePage fails on hidden windows).
async function render(win, size) {
  const src = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
  const dataUrl = await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = ${size};
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, ${size}, ${size});
      resolve(c.toDataURL('image/png'));
    };
    img.onerror = () => reject(new Error('svg did not load'));
    img.src = ${JSON.stringify(src)};
  })`);
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

// ICO: 6-byte header, 16 bytes per image, then the PNGs (Windows Vista+ reads PNG entries).
function ico(pngs) {
  const header = Buffer.alloc(6 + 16 * pngs.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  let offset = header.length;
  pngs.forEach(({ size, data }, i) => {
    const at = 6 + 16 * i;
    header.writeUInt8(size >= 256 ? 0 : size, at);
    header.writeUInt8(size >= 256 ? 0 : size, at + 1);
    header.writeUInt16LE(1, at + 4);   // colour planes
    header.writeUInt16LE(32, at + 6);  // bits per pixel
    header.writeUInt32LE(data.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...pngs.map((p) => p.data)]);
}

app.whenReady().then(async () => {
  // Not offscreen: capturing an offscreen window waited forever. A hidden window still paints.
  const win = new BrowserWindow({
    show: false, width: 600, height: 600, transparent: true, frame: false, paintWhenInitiallyHidden: true,
  });
  setTimeout(() => { console.error('icon render timed out'); app.exit(1); }, 30000);
  await win.loadURL('data:text/html,<html><body></body></html>');
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const pngs = [];
  for (const size of sizes) pngs.push({ size, data: await render(win, size) });
  fs.writeFileSync(path.join(buildDir, 'icon.png'), await render(win, 512));
  fs.writeFileSync(path.join(buildDir, 'icon.ico'), ico(pngs));
  console.log('icon.png and icon.ico written');
  app.quit();
});
