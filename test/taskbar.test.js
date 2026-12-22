const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { APP_ID, windowDetails, repair } = require('../src/taskbar');

const app = path.resolve('some', 'rekih');
const exe = path.join(app, 'electron.exe');

test('a pinned window starts REKIH, not bare Electron', () => {
  const d = windowDetails(exe, app);
  assert.strictEqual(d.relaunchCommand, `"${exe}" "${app}"`);
  assert.strictEqual(d.relaunchDisplayName, 'REKIH');
});

test('a bare Electron pin with our app id, and a REKIH shortcut without it, are repaired', () => {
  for (const link of [{ target: exe, args: '', appUserModelId: APP_ID }, { target: exe, args: `"${app}"`, icon: 'x.ico' }]) {
    const fix = repair(link, exe, app);
    assert.strictEqual(fix.args, `"${app}"`);
    assert.strictEqual(fix.appUserModelId, APP_ID);
    assert.strictEqual(repair({ ...link, ...fix }, exe, app), null); // and only once
  }
});

test('other shortcuts are left alone', () => {
  assert.strictEqual(repair({ target: path.resolve('other.exe'), args: '' }, exe, app), null);
  assert.strictEqual(repair({ target: exe, args: '' }, exe, app), null); // plain Electron, not ours
  assert.strictEqual(repair({ target: exe, args: '"C:\\another app"' }, exe, app), null);
});
