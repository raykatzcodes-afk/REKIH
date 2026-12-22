'use strict';
// Windows taskbar identity when REKIH runs from its source folder. There the program is electron.exe,
// so Windows would pin it as "Electron", with a shortcut that starts Electron without REKIH.
const fs = require('fs');
const path = require('path');

const APP_ID = 'com.rektek.rekih';

// What starts REKIH: electron.exe with the app folder as its argument.
function launch(exe, appDir) {
  return { target: exe, args: `"${appDir}"`, cwd: appDir, icon: path.join(appDir, 'build', 'icon.ico') };
}

// For BrowserWindow.setAppDetails: what Windows uses when an open window is pinned.
function windowDetails(exe, appDir) {
  const l = launch(exe, appDir);
  return { appId: APP_ID, appIconPath: l.icon, appIconIndex: 0, relaunchCommand: `"${l.target}" ${l.args}`, relaunchDisplayName: 'REKIH' };
}

// The change a shortcut needs, or null. Only shortcuts that are ours are touched: they start this
// electron.exe, and either name the app folder or carry our app id (a pin made by Windows).
function repair(link, exe, appDir) {
  const same = (a, b) => path.resolve(a || '.').toLowerCase() === path.resolve(b).toLowerCase();
  if (!link.target || !same(link.target, exe)) return null;
  const args = (link.args || '').trim();
  const namesApp = args !== '' && same(args.replace(/^"|"$/g, ''), appDir);
  if (!namesApp && !(args === '' && link.appUserModelId === APP_ID)) return null;
  if (namesApp && link.appUserModelId === APP_ID && link.icon) return null;
  const l = launch(exe, appDir);
  return { ...l, iconIndex: 0, appUserModelId: APP_ID, description: 'REKIH' };
}

function repairShortcuts(shell, folders, exe, appDir) {
  const fixed = [];
  for (const dir of folders) {
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => /\.lnk$/i.test(n)); } catch { /* no such folder */ }
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        const change = repair(shell.readShortcutLink(file), exe, appDir);
        if (change && shell.writeShortcutLink(file, 'update', change)) fixed.push(file);
      } catch { /* not a normal shortcut, or not ours to change */ }
    }
  }
  return fixed;
}

module.exports = { APP_ID, windowDetails, repair, repairShortcuts };
