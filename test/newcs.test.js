// New C# files: names, namespaces and what they start with.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createCs, parseName } = require('../src/newcs');
const { create } = require('../src/fileops');

function project(files) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rekih-new-')));
  for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t); }
  return root;
}
const text = (r) => { assert.ok(r.ok, r.error); return fs.readFileSync(r.path, 'utf8'); };
const at = (r) => { const l = text(r).split(/\r?\n/)[r.line - 1]; return [l, r.col]; };

test('takes generic names, refuses what C# cannot name', () => {
  assert.deepStrictEqual(parseName('CircularBuffer<T>', 'class'), { name: 'CircularBuffer', args: '<T>' });
  assert.deepStrictEqual(parseName(' Map< TKey,TValue >.cs ', 'interface'), { name: 'Map', args: '<TKey, TValue>' });
  for (const n of ['', ' ', '9Lives', 'a b', 'a-b', 'class', 'A<', 'A<>', 'A<T', 'A<1>', 'A<T,T>', 'A<List<T>>', 'A.B', 'x?', '..']) assert.ok(parseName(n, 'class').error, n);
  assert.ok(parseName('State<T>', 'enum').error);
});

test('each kind gets its namespace from the folder, and the cursor in its body', () => {
  const root = project({ 'App/My-App.csproj': '<Project/>' });
  const dir = path.join(root, 'App', 'Models');
  const c = createCs(dir, 'class', 'CircularBuffer<T>');
  assert.strictEqual(c.path, path.join(dir, 'CircularBuffer.cs'));
  assert.strictEqual(text(c), 'namespace My_App.Models;\n\npublic class CircularBuffer<T>\n{\n    \n}\n');
  assert.deepStrictEqual(at(c), ['    ', 5]);
  assert.match(text(createCs(dir, 'interface', 'IStore')), /public interface IStore\n\{/);
  assert.match(text(createCs(dir, 'record', 'Reading')), /public record Reading\n\{/);
  assert.match(text(createCs(dir, 'enum', 'SlotState')), /public enum SlotState\n\{/);
  assert.match(text(createCs(path.join(root, 'App'), 'class', 'Wafers/Slot')), /^namespace My_App\.Wafers;/);
});

test('uses RootNamespace, braces and line endings as the project does', () => {
  const root = project({ 'P/P.csproj': '<Project><PropertyGroup><RootNamespace>Rektek.Fab</RootNamespace></PropertyGroup></Project>',
    'P/A.cs': 'namespace Rektek.Fab\r\n{\r\n}\r\n', 'P/B.cs': 'namespace Rektek.Fab\r\n{\r\n}\r\n', 'P/C.cs': 'namespace Rektek.Fab;\r\n', 'P/obj/D.cs': 'namespace X;\n' });
  const r = createCs(path.join(root, 'P', 'event'), 'class', 'Slot');
  assert.strictEqual(text(r), 'namespace Rektek.Fab.@event\r\n{\r\n    public class Slot\r\n    {\r\n        \r\n    }\r\n}\r\n');
  assert.deepStrictEqual(at(r), ['        ', 9]);
  assert.match(text(create(path.join(root, 'P'), 'New.cs')), /^namespace Rektek\.Fab\r\n\{\r\n {4}public class New\r\n/);
});

test('an old .NET without other files gets braces; no project, no namespace', () => {
  const root = project({ 'Old/Old.csproj': '<Project><TargetFramework>net48</TargetFramework></Project>', 'loose/x.txt': '' });
  assert.match(text(createCs(path.join(root, 'Old'), 'class', 'A')), /^namespace Old\n\{/);
  assert.match(text(createCs(path.join(root, 'loose'), 'class', 'A')), /^public class A\n/);
});

test('the .NET version decides only for the really old ones', () => {
  for (const [tfm, old] of [['net11.0', false], ['net10.0', false], ['net8.0-windows', false], ['net472', true], ['net48', true], ['netstandard2.0', true], ['net5.0', true]]) {
    const root = project({ 'P/P.csproj': `<Project><TargetFramework>${tfm}</TargetFramework></Project>` });
    assert.strictEqual(/\{\n {4}public/.test(text(createCs(path.join(root, 'P'), 'class', 'A'))), old, tfm);
  }
});

test('a test class brings its using only when needed, and says when xUnit is missing', () => {
  const root = project({ 'T/T.csproj': '<Project><PackageReference Include="xunit" Version="2.9.3" /><Using Include="Xunit" /></Project>', 'U/U.csproj': '<Project><PackageReference Include="xunit" /></Project>', 'V/V.csproj': '<Project/>' });
  const t = createCs(path.join(root, 'T'), 'test', 'SlotTests');
  assert.strictEqual(text(t), 'namespace T;\n\npublic class SlotTests\n{\n    [Fact]\n    public void Test1()\n    {\n        \n    }\n}\n');
  assert.deepStrictEqual([at(t), t.note], [['        ', 9], undefined]);
  assert.match(text(createCs(path.join(root, 'U'), 'test', 'SlotTests')), /^using Xunit;\n\nnamespace U;/);
  assert.match(createCs(path.join(root, 'V'), 'test', 'SlotTests').note, /does not use xUnit/);
});

test('never writes over a file, and an empty file is empty', () => {
  const root = project({ 'P.csproj': '<Project/>', 'Slot.cs': 'mine' });
  assert.match(createCs(root, 'class', 'Slot<T>').error, /already exists/);
  assert.strictEqual(fs.readFileSync(path.join(root, 'Slot.cs'), 'utf8'), 'mine');
  assert.strictEqual(text(create(root, 'Empty.cs', false, true)), '');
});
