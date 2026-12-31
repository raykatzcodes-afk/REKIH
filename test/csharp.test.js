// C# in the editor: which project a file belongs to, talking to the helper (a stand-in here), and
// (with REKIH_TEST_DOTNET=1, needs the .NET SDK) real renames, references and errors with Roslyn.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { createCsharp, targetFor } = require('../src/csharp/host');
const { parseSdks } = require('../src/dotnet');

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'rekih-cs-')));
const put = (root, files) => {
  for (const [f, t] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), t);
  }
};

test('loads the solution that lists the project, else the project, else the file alone', () => {
  const root = tmp();
  put(root, { 'All.slnx': '<Solution><Project Path="App/App.csproj" /></Solution>', '.git/HEAD': '',
    'App/App.csproj': '<Project/>', 'App/Pages/A.cs': '', 'Other/Other.csproj': '<Project/>', 'Other/B.cs': '', 'notes/c.cs': '', 'notes/d.razor': '' });
  assert.strictEqual(targetFor(path.join(root, 'App/Pages/A.cs')), path.join(root, 'All.slnx'));
  assert.strictEqual(targetFor(path.join(root, 'Other/B.cs')), path.join(root, 'Other', 'Other.csproj'), 'the solution does not list it');
  assert.strictEqual(targetFor(path.join(root, 'notes', 'c.cs')), path.join(root, 'notes', 'c.cs'));
  assert.strictEqual(targetFor(path.join(root, 'notes', 'd.razor')), null);
});

test('picks the newest SDK, a release over its previews', () => {
  const r = parseSdks('8.0.404 [C:\\dotnet\\sdk]\n10.0.100-rc.1.2 [C:\\dotnet\\sdk]\n10.0.100 [C:\\dotnet\\sdk]\n9.0.300 [C:\\dotnet\\sdk]\n');
  assert.strictEqual(r.version, '10.0.100');
  assert.strictEqual(r.dir, path.join('C:\\dotnet\\sdk', '10.0.100'));
  assert.strictEqual(parseSdks(''), null);
});

// A stand-in helper: answers with the method, and with the text it was given for the file.
const FAKE = `
const texts = {};
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  if (m.method === 'text') { texts[m.file] = m.text; return; }
  if (m.method === 'cancel') { console.log(JSON.stringify({ id: m.target, cancelled: true })); return; }
  if (m.method === 'die') process.exit(3);
  if (m.method === 'wait') return;
  if (m.method === 'bad') { console.log(JSON.stringify({ id: m.id, error: 'no' })); return; }
  console.log(JSON.stringify({ id: m.id, result: { method: m.method, text: texts[m.file] === undefined ? 'disk' : texts[m.file], pid: process.pid } }));
});`;

test('asks one helper per project, gives it unsaved text, and starts a new one after a crash', async () => {
  const root = tmp();
  put(root, { 'fake.js': FAKE, 'A/A.csproj': '<Project/>', 'A/a.cs': '', 'B/B.csproj': '<Project/>', 'B/b.cs': '' });
  const cs = createCsharp(root, { build: () => ({ command: process.execPath, args: [path.join(root, 'fake.js')] }) });
  const a = path.join(root, 'A', 'a.cs'), b = path.join(root, 'B', 'b.cs');
  try {
    cs.setText(a, 'unsaved');
    const r = await cs.ask('hover', { file: a });
    assert.strictEqual(r.result.text, 'unsaved', 'text set before the helper started reaches it');
    assert.notStrictEqual((await cs.ask('hover', { file: b })).result.pid, r.result.pid);
    assert.deepStrictEqual((await cs.ask('bad', { file: a })).error, 'no');

    const slow = cs.ask('wait', { file: a }, 'k');
    const fast = cs.ask('hover', { file: a }, 'k');
    assert.deepStrictEqual(await slow, { cancelled: true }, 'a newer question drops the older one');
    assert.ok((await fast).result);

    assert.match((await cs.ask('die', { file: a })).error, /stopped/);
    const again = await cs.ask('hover', { file: a });
    assert.strictEqual(again.result.text, 'unsaved', 'the new helper gets the unsaved text too');
    cs.setText(a, null);
    assert.strictEqual((await cs.ask('hover', { file: a })).result.text, null);
  } finally { cs.stop(); }
  assert.strictEqual(cs.running.size, 0);
});

test('a helper that cannot be built says why once, without trying again on every question', async () => {
  const root = tmp();
  put(root, { 'a.cs': '' });
  let tries = 0;
  const cs = createCsharp(root, { build: () => { tries++; throw new Error('no SDK'); } });
  const a = path.join(root, 'a.cs');
  assert.strictEqual((await cs.ask('hover', { file: a })).error, 'no SDK');
  assert.strictEqual((await cs.ask('hover', { file: a })).error, 'no SDK');
  assert.strictEqual(tries, 1);
});

const live = process.env.REKIH_TEST_DOTNET === '1';

test('renames, finds and checks C# across projects and .razor files', { skip: !live && 'set REKIH_TEST_DOTNET=1 (.NET SDK)', timeout: 120000 }, async (t) => {
  const root = tmp();
  const sdk = parseSdks(execFileSync('dotnet', ['--list-sdks'], { encoding: 'utf8' }));
  const tfm = `net${sdk.major}.0`;
  put(root, {
    'All.slnx': '<Solution><Project Path="Core/Core.csproj" /><Project Path="App/App.csproj" /></Solution>',
    'Core/Core.csproj': `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>${tfm}</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>`,
    'Core/Station.cs': `namespace Core;
public interface IRun { void Start(); }
/// <summary>A test bench.</summary>
public class Station : IRun
{
    public int Count { get; set; }
    public int Total;
    /// <summary>Runs it.</summary>
    public void Start() { Count++; }
    public override string ToString() => "Count " + Count;
}
`,
    'App/App.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>${tfm}</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><ProjectReference Include="../Core/Core.csproj" /></ItemGroup></Project>`,
    'App/Program.cs': 'var s = new Core.Station();\ns.Start();\nConsole.WriteLine(s.Count);\n',
    'App/_Imports.razor': '@using Microsoft.AspNetCore.Components\n@using Microsoft.AspNetCore.Components.Web\n@using Core\n',
    'App/Panel.razor': '<p>é @station.Count of @station.Total</p>\n<button @onclick="Go">Go</button>\n@code {\n    Station station = new();\n    void Go() { station.Count = 2; station.Start(); }\n}\n',
  });
  execFileSync('dotnet', ['restore', path.join(root, 'All.slnx'), '-v', 'q'], { windowsHide: true });
  const cs = createCsharp(process.env.REKIH_TEST_DATA || tmp());
  t.after(() => cs.stop());
  const station = path.join(root, 'Core', 'Station.cs'), program = path.join(root, 'App', 'Program.cs'), panel = path.join(root, 'App', 'Panel.razor');
  const ask = async (method, file, line, col, more) => {
    const r = await cs.ask(method, { file, line, col, ...more });
    if (r.error) throw new Error(r.error + '\n' + (r.detail || ''));
    return r.result;
  };
  const rel = (f) => path.relative(root, f).replace(/\\/g, '/');
  const places = (r) => r.places.map((p) => `${rel(p.file)}:${p.line}`);

  let d = await ask('diagnostics', station);
  assert.deepStrictEqual(d.items.filter((i) => i.severity === 'error'), []);

  await t.test('rename covers other projects and .razor, not strings', async () => {
    const r = await ask('rename', station, 6, 17, { name: 'Runs' });
    const n = Object.fromEntries(r.files.map((f) => [rel(f.file), f.edits.length]));
    assert.deepStrictEqual(n, { 'App/Panel.razor': 2, 'App/Program.cs': 1, 'Core/Station.cs': 3 });
    assert.strictEqual(r.missed, 0);
    assert.deepStrictEqual(r.clashes, []);
    for (const f of r.files) for (const e of f.edits) assert.deepStrictEqual([e.oldText, e.newText], ['Count', 'Runs']);
    assert.deepStrictEqual([r.files[0].edits[0].line, r.files[0].edits[0].col], [1, 15]);
  });
  await t.test('rename from inside a .razor file', async () => {
    assert.strictEqual((await ask('prepareRename', panel, 1, 16)).name, 'Count');
    const r = await ask('rename', panel, 5, 10, { name: 'Launch' });
    assert.deepStrictEqual(r.files.map((f) => [rel(f.file), f.edits.map((e) => e.line)]), [['App/Panel.razor', [2, 5]]]);
  });
  await t.test('rename warns about clashes and refuses what it cannot do', async () => {
    const r = await ask('rename', station, 6, 17, { name: 'Total' });
    assert.ok(r.clashes.length, 'two members with one name');
    await assert.rejects(ask('rename', station, 6, 17, { name: '2x' }), /not a valid/);
    await assert.rejects(ask('rename', station, 6, 17, { name: 'class' }), /keyword/);
    await assert.rejects(ask('prepareRename', station, 10, 30), /ToString.*keep that name/s);
    await assert.rejects(ask('prepareRename', program, 3, 12), /WriteLine.*not from this project|Console/s);
    const type = await ask('rename', program, 1, 20, { name: 'Bench' });
    assert.strictEqual(rel(type.fileRename.to), 'Core/Bench.cs');
  });
  await t.test('definition, implementations, references, hover', async () => {
    assert.deepStrictEqual(places(await ask('definition', program, 2, 4)), ['Core/Station.cs:9']);
    assert.deepStrictEqual(places(await ask('definition', panel, 1, 16)), ['Core/Station.cs:6']);
    assert.deepStrictEqual(places(await ask('implementations', station, 2, 30)), ['Core/Station.cs:9']);
    assert.deepStrictEqual(places(await ask('references', station, 6, 17)),
      ['App/Panel.razor:1', 'App/Panel.razor:5', 'App/Program.cs:3', 'Core/Station.cs:6', 'Core/Station.cs:9', 'Core/Station.cs:10']);
    assert.match(JSON.stringify(await ask('hover', program, 2, 4)), /Runs it/);
    assert.match((await ask('definition', program, 3, 12)).outside, /Console/);
  });
  await t.test('unsaved text, errors, completions, quick fixes, formatting', async () => {
    cs.setText(program, 'var s = new Core.Station();\ns.\nint x = "a";\nvar b = new StringBuilder();\nif(x>1){x=2;}\n');
    d = await ask('diagnostics', program);
    assert.ok(d.items.some((i) => i.id === 'CS0029' && rel(i.file) === 'App/Program.cs' && i.line === 3), JSON.stringify(d.items));
    const c = await ask('completion', program, 2, 3, { trigger: '.' });
    assert.ok(c.items.some((i) => i.label === 'Start') && c.items.some((i) => i.label === 'Count'));
    const fixes = await ask('actions', program, 4, 16);
    assert.ok(fixes.includes('using System.Text;'), fixes.join());
    const fix = await ask('action', program, 4, 16, { title: 'using System.Text;' });
    assert.match(fix.files[0].edits[0].newText, /using System\.Text;/);
    cs.setText(program, 'if(true){Console.WriteLine();}\n');
    assert.ok((await ask('format', program, 1, 1)).edits.length);
    cs.setText(panel, '<p>@missing</p>\n');
    d = await ask('diagnostics', program);
    assert.ok(d.items.some((i) => i.id === 'CS0103' && rel(i.file) === 'App/Panel.razor' && i.line === 1), JSON.stringify(d.items));
    cs.setText(program, null); cs.setText(panel, null);
  });
  await t.test('refactorings for a selection, and tidying the usings', async () => {
    const text = 'using System.Xml;\nusing Core;\nusing System.Text;\n\nvar b = new StringBuilder();\nvar s = new Station();\ns.Start();\n';
    cs.setText(program, text);
    assert.ok(!(await ask('actions', program, 6, 1)).some((x) => /Extract/.test(x)), 'fixes alone without a selection');
    const all = await ask('actions', program, 5, 9, { endLine: 5, endCol: 28 });
    const title = all.find((x) => /^Introduce|^Extract/.test(x));
    assert.ok(title, all.join());
    const done = await ask('action', program, 5, 9, { endLine: 5, endCol: 28, title });
    assert.ok(done.files[0].edits.length && done.files[0].edits.every((e) => !e.newText.includes('\r')), 'keeps the line endings of the file');
    const u = await ask('usings', program, 1, 1);
    assert.strictEqual(u.removed, 1);
    const TextEdits = require('../src/renderer/textedits');
    if (TextEdits.apply) assert.ok(TextEdits.apply(text, u.edits).startsWith('using System.Text;\nusing Core;\n\nvar b'));
    cs.setText(program, 'using System.Xml;\nNope x;\n');
    await assert.rejects(ask('usings', program, 1, 1), /has errors/);
    cs.setText(program, null);
  });
  await t.test('sees files added, changed and removed on disk', async () => {
    const extra = path.join(root, 'Core', 'Extra.cs');
    fs.writeFileSync(extra, 'namespace Core;\npublic class Extra { public int A => new Station().Count; }\n');
    await new Promise((r) => setTimeout(r, 1100));
    assert.ok(places(await ask('references', station, 6, 17)).includes('Core/Extra.cs:2'));
    fs.rmSync(extra);
    const r = await ask('rename', station, 6, 17, { name: 'Runs' });
    assert.ok(!r.files.some((f) => f.file === extra));
    assert.strictEqual(r.files.length, 3, 'back to the disk text of the files the editor closed');
  });
  await t.test('outline and project-wide symbols', async () => {
    const o = await ask('symbols', station);
    assert.deepStrictEqual(o[0].kids.map((k) => k.name), ['IRun', 'Station']);
    assert.ok((await ask('find', station, 1, 1, { query: 'stat' })).some((s) => s.name === 'Station'));
  });
});
