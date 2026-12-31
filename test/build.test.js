// The errors in a build's output, and telling apart open files of the same name.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { parseBuild } = require('../src/msbuild');
const TabNames = require('../src/renderer/tabnames');

test('reads errors with their file, line and column, each once', () => {
  const file = path.resolve('/w/App (1)/Slot.cs'), proj = path.resolve('/w/App (1)/App.csproj');
  const e = parseBuild(`\r\n${file}(12,9): error CS1002: ; expected [${proj}]\r\n${file}(12,9): error CS1002: ; expected [${proj}::TargetFramework=net10.0]\r\n` +
    `${file}(3,1): warning CS0168: The variable 'x: y' is declared but never used [${proj}]\r\nBuild FAILED.\r\n    1 Error(s)\r\n`);
  assert.deepStrictEqual(e, [
    { severity: 'error', id: 'CS1002', text: '; expected', file, line: 12, col: 9, project: 'App' },
    { severity: 'warning', id: 'CS0168', text: "The variable 'x: y' is declared but never used", file, line: 3, col: 1, project: 'App' },
  ]);
});

test('reads errors that have no file, or a file named from the project folder', () => {
  const e = parseBuild('MSBUILD : error MSB1009: Project file does not exist.\nCSC : error CS5001: Program does not contain a static Main [/w/A.csproj]\nSub/B.cs(4,2): error CS0103: no x [/w/A.csproj]', path.resolve('/w'));
  assert.deepStrictEqual(e.map((x) => [x.file, x.id, x.project]), [[null, 'MSB1009', 'MSBUILD'], [null, 'CS5001', 'A'], [path.resolve('/w/Sub/B.cs'), 'CS0103', 'A']]);
  assert.deepStrictEqual(parseBuild('Build succeeded.\n    0 Error(s)\nTime Elapsed 00:00:01'), []);
});

test('open files of the same name show the folder that tells them apart', () => {
  const name = (files) => files.map((f) => { const n = TabNames.of(files).get(f); return n.folder ? `${n.name} ${n.folder}` : n.name; });
  assert.deepStrictEqual(name(['C:\\p\\SecsGem\\SlotState.cs', 'C:\\p\\Contracts\\SlotState.cs', 'C:\\p\\A.cs']), ['SlotState.cs SecsGem', 'SlotState.cs Contracts', 'A.cs']);
  assert.deepStrictEqual(name(['/p/One/Models/Slot.cs', '/p/Two/Models/slot.cs']), ['Slot.cs One/Models', 'slot.cs Two/Models']);
  assert.deepStrictEqual(name(['/p/One/a/Models/S.cs', '/p/Two/a/Models/S.cs']), ['S.cs One/…/Models', 'S.cs Two/…/Models']);
  const three = name(['/p/One/Models/S.cs', '/p/Two/Models/S.cs', '/p/One/Views/S.cs']);
  assert.strictEqual(new Set(three).size, 3, three.join());
  assert.deepStrictEqual(name(['/S.cs', '/p/S.cs']).length, 2);
});
