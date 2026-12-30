'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { toRun, runs } = require('../src/runproject');

const proj = (body = '', sdk = 'Microsoft.NET.Sdk') => `<Project Sdk="${sdk}"><PropertyGroup>${body}</PropertyGroup></Project>`;

test('which projects make a program', () => {
  assert.ok(runs(proj('<OutputType>Exe</OutputType>')));
  assert.ok(runs(proj('<OutputType>WinExe</OutputType>')));
  assert.ok(runs(proj('', 'Microsoft.NET.Sdk.Web')));
  assert.ok(!runs(proj()));
  assert.ok(!runs(proj('<OutputType>Library</OutputType>', 'Microsoft.NET.Sdk.Web')));
  assert.ok(!runs(proj('<OutputType>Exe</OutputType><IsTestProject>true</IsTestProject>')));
});

test('from a library or a test file, runs the program beside it', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rekih-run-'));
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text); };
  try {
    put('one/All.sln', ''); put('one/src/App/App.csproj', proj('<OutputType>Exe</OutputType>')); put('one/src/Lib/Lib.csproj', proj());
    put('one/src/App/bin/Copy.csproj', proj('<OutputType>Exe</OutputType>'));
    const app = path.join(root, 'one/src/App/App.csproj');
    assert.deepEqual(toRun(path.join(root, 'one/src/App/Program.cs')), { projects: [app] });
    assert.deepEqual(toRun(path.join(root, 'one/src/Lib/Slot.cs')), { projects: [app] });
    put('one/tools/Tool/Tool.csproj', proj('<OutputType>Exe</OutputType>'));
    assert.equal(toRun(path.join(root, 'one/src/Lib/Slot.cs')).projects.length, 2);
    put('two/Lib/Lib.csproj', proj());
    put('two/Other/Other.csproj', proj('<OutputType>Exe</OutputType>')); // nothing to do with it, and no solution
    assert.match(toRun(path.join(root, 'two/Lib/A.cs')).error, /Lib\.csproj is a library/);
    put('two/Use/Use.csproj', proj('<OutputType>Exe</OutputType>').replace('</Project>', '<ItemGroup><ProjectReference Include="..\\Lib\\Lib.csproj" /></ItemGroup></Project>'));
    assert.deepEqual(toRun(path.join(root, 'two/Lib/A.cs')), { projects: [path.join(root, 'two/Use/Use.csproj')] });
  } finally { fs.rmSync(root, { recursive: true }); }
});
