// What the installer must carry for the .NET helpers. electron-builder leaves every .csproj out of the app's
// own files, whatever build.files says, so they are copied beside it as extra resources.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const { build } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

test('the .NET helpers are unpacked, project files included', () => {
  const extra = build.extraResources.find((r) => r.to === 'app.asar.unpacked/src');
  assert.ok(extra && extra.from === 'src' && extra.filter.includes('**/*.csproj'));
  const projects = fs.readdirSync(path.join(root, 'src'), { recursive: true }).map(String).filter((f) => f.endsWith('.csproj'));
  assert.ok(projects.length >= 3);
  for (const p of projects) assert.ok(build.asarUnpack.includes(`src/${path.dirname(p).replace(/\\/g, '/')}/**/*`), p);
});
