// VSMicro: finding a form's project and build, and (with REKIH_TEST_DOTNET=1, needs the .NET SDK on
// Windows) building a small WinForms project and rendering its form for real.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { createVsMicro, projectOf, newestBuild, assemblyArch } = require('../src/vsmicro/host');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'vsmicro-')); }

test('finds the project above a form and its newest build, skipping ref assemblies', () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, 'Station.csproj'), '<Project><PropertyGroup><AssemblyName>StationApp</AssemblyName></PropertyGroup></Project>');
  fs.mkdirSync(path.join(root, 'Forms'));
  const form = path.join(root, 'Forms', 'MainForm.cs');
  fs.writeFileSync(form, 'class MainForm {}');
  assert.strictEqual(projectOf(form), path.join(root, 'Station.csproj'));
  assert.strictEqual(newestBuild(form), null, 'never built');

  const dbg = path.join(root, 'bin', 'Debug', 'net8.0-windows');
  const rel = path.join(root, 'bin', 'Release', 'net8.0-windows');
  for (const d of [dbg, rel, path.join(rel, 'ref')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(dbg, 'StationApp.dll'), 'x');
  fs.writeFileSync(path.join(rel, 'StationApp.dll'), 'x');
  fs.writeFileSync(path.join(rel, 'ref', 'StationApp.dll'), 'x');
  const old = new Date(Date.now() - 60000);
  fs.utimesSync(path.join(dbg, 'StationApp.dll'), old, old);
  fs.utimesSync(path.join(rel, 'ref', 'StationApp.dll'), new Date(), new Date(Date.now() + 60000));
  assert.strictEqual(newestBuild(form), path.join(rel, 'StationApp.dll'));
  assert.strictEqual(assemblyArch(path.join(rel, 'StationApp.dll')), 'x64', 'not a PE file: try 64-bit');
});

test('refuses a file that is not C#', async () => {
  const vsm = createVsMicro(tmp());
  const r = await vsm.render(path.join(tmp(), 'notes.txt'));
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /\.cs/);
});

const live = process.platform === 'win32' && process.env.REKIH_TEST_DOTNET === '1';

test('builds a WinForms project, renders its form from the build, and warns about later edits', { skip: !live && 'set REKIH_TEST_DOTNET=1 (Windows + .NET SDK)', timeout: 600000 }, async () => {
  const root = tmp();
  const major = Math.max(...[...execFileSync('dotnet', ['--list-sdks'], { encoding: 'utf8' }).matchAll(/^(\d+)\./gm)].map((m) => +m[1]));
  fs.writeFileSync(path.join(root, 'Sample.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><OutputType>WinExe</OutputType><TargetFramework>net${major}.0-windows</TargetFramework>
  <UseWindowsForms>true</UseWindowsForms><ImplicitUsings>enable</ImplicitUsings><PlatformTarget>x86</PlatformTarget></PropertyGroup>
</Project>`);
  fs.writeFileSync(path.join(root, 'Program.cs'), 'static class P { [STAThread] static void Main() { } }');
  // A form whose constructor wants a service, like one built by a DI container.
  fs.writeFileSync(path.join(root, 'StationForm.cs'), `namespace Sample;
public interface IStore { }
public partial class StationForm : Form {
  public StationForm(IStore store) { InitializeComponent(); }
}`);
  fs.writeFileSync(path.join(root, 'StationForm.Designer.cs'), `namespace Sample;
partial class StationForm {
  private Button start; private Label title;
  private void InitializeComponent() {
    start = new Button { Name = "start", Text = "Start", Location = new Point(20, 60), Size = new Size(100, 30) };
    title = new Label { Name = "title", Text = "Slot 1", Location = new Point(20, 20) };
    ClientSize = new Size(320, 120);
    Controls.Add(start); Controls.Add(title);
    Text = "Station";
  }
}`);
  const vsm = createVsMicro(tmp());
  const built = await vsm.build(path.join(root, 'StationForm.cs'));
  assert.ok(built.ok, built.output || built.error);

  const r = await vsm.render(path.join(root, 'StationForm.cs'));
  assert.ok(r.ok, r.error);
  assert.strictEqual(r.class, 'Sample.StationForm');
  assert.strictEqual(r.kind, 'Form');
  assert.strictEqual(r.arch, 'x86', 'a 32-bit build renders in the 32-bit helper');
  assert.strictEqual(r.mode, 'InitializeComponent only');
  assert.strictEqual(r.controls, 3);
  assert.deepStrictEqual(r.tree.children.map((c) => c.name).sort(), ['start', 'title']);
  assert.match(r.image, /^data:image\/png;base64,iVBOR/);

  const later = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(root, 'StationForm.Designer.cs'), later, later);
  const again = await vsm.render(path.join(root, 'StationForm.Designer.cs'));
  assert.ok(again.ok, again.error);
  assert.ok(again.warnings.some((w) => /changed after the last build/.test(w)), JSON.stringify(again.warnings));
});
