// VSMicro's Blazor previews: finding style sheets, the default layout and static files, and (with
// REKIH_TEST_DOTNET=1, needs the .NET SDK) rendering components of a small app and a library for real.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { styleSheets, defaultLayout, assetFinder, wholePage, targetMajor } = require('../src/vsmicro/razor');
const { createVsMicro } = require('../src/vsmicro/host');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vsmrazor-'));
function write(root, files) {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
}

test('finds the style sheets of App.razor, _Host.cshtml and index.html', () => {
  assert.deepStrictEqual(styleSheets(`
    <link rel="stylesheet" href="@Assets["app.css"]" />
    <link href="~/css/site.css" rel="stylesheet" />
    <link rel='stylesheet' href='https://cdn.example/x.css'>
    <link rel="icon" type="image/png" href="favicon.png" />
    <!-- <link rel="stylesheet" href="old.css" /> -->
    @* <link rel="stylesheet" href="older.css" /> *@`), ['app.css', 'css/site.css', 'https://cdn.example/x.css']);
});

test('finds the router\'s default layout', () => {
  assert.strictEqual(defaultLayout(['<p/>', '<RouteView RouteData="r" DefaultLayout="typeof(Layout.MainLayout)" />']), 'Layout.MainLayout');
  assert.strictEqual(defaultLayout(['<RouteView DefaultLayout="@typeof(MainLayout)" />']), 'MainLayout');
  assert.strictEqual(defaultLayout(['<p/>']), null);
});

test('finds static files through the build manifest and wwwroot, and never outside them', () => {
  const root = tmp();
  write(root, { 'wwwroot/app.css': 'a', 'scoped/App.styles.css': 'b', 'lib/deep/x.css': 'c', 'secret.txt': 's', 'bin/App.dll': '' });
  fs.writeFileSync(path.join(root, 'bin', 'App.staticwebassets.runtime.json'), JSON.stringify({
    ContentRoots: [path.join(root, 'scoped') + path.sep, path.join(root, 'lib') + path.sep],
    Root: { Children: {
      'App.styles.css': { Children: null, Asset: { ContentRootIndex: 0, SubPath: 'App.styles.css' }, Patterns: null },
      _content: { Children: { Lib: { Children: null, Asset: null, Patterns: [{ ContentRootIndex: 1, Pattern: '**', Depth: 2 }] } }, Asset: null, Patterns: null },
    }, Asset: null, Patterns: null },
  }));
  const find = assetFinder(path.join(root, 'bin', 'App.dll'), root);
  assert.strictEqual(find('/app.css'), path.join(root, 'wwwroot', 'app.css'));
  assert.strictEqual(find('/App.styles.css'), path.join(root, 'scoped', 'App.styles.css'));
  assert.strictEqual(find('/_content/Lib/deep/x.css'), path.join(root, 'lib', 'deep', 'x.css'));
  for (const p of ['/nope.css', '/', '/%', '/..%2Fsecret.txt', '/_content/Lib/..%2F..%2Fsecret.txt']) assert.strictEqual(find(p), null, p);
});

test('wraps a component in a page, and leaves a whole page alone', () => {
  assert.match(wholePage('<p>x</p>', ['a.css']), /<base href="\/">\s*<link rel="stylesheet" href="a\.css">[\s\S]*<body><p>x<\/p>/);
  assert.strictEqual(wholePage('<!DOCTYPE html><html></html>', ['a.css']), '<!DOCTYPE html><html></html>');
});

test('reads the .NET version from the runtime config, else the output folder', () => {
  assert.strictEqual(targetMajor('x.dll', { runtimeOptions: { tfm: 'net10.0' } }), 10);
  assert.strictEqual(targetMajor('/p/bin/Debug/net9.0/x.dll', null), 9);
  assert.strictEqual(targetMajor('/p/x.dll', null), null);
});

test('says what is wrong with a .razor file that cannot be drawn', async () => {
  const root = tmp();
  write(root, { '_Imports.razor': '@using X', 'Page.razor': '<p/>' });
  const vsm = createVsMicro(tmp());
  assert.match((await vsm.render(path.join(root, '_Imports.razor'))).error, /nothing to draw/);
  assert.match((await vsm.render(path.join(root, 'Page.razor'))).error, /No \.csproj/);
  write(root, { 'App.csproj': '<Project/>' });
  assert.match((await vsm.render(path.join(root, 'Page.razor'))).error, /no build yet/);
});

const live = process.env.REKIH_TEST_DOTNET === '1';
test('renders pages, layouts and components from a Blazor app and a library', { skip: !live && 'set REKIH_TEST_DOTNET=1 (.NET SDK)', timeout: 600000 }, async () => {
  const major = Math.max(...[...execFileSync('dotnet', ['--list-sdks'], { encoding: 'utf8' }).matchAll(/^(\d+)\./gm)].map((m) => +m[1]));
  const root = tmp(), app = path.join(root, 'app'), lib = path.join(root, 'lib');
  const imports = '@using Microsoft.AspNetCore.Components.Web\n@using Microsoft.AspNetCore.Components.Routing\n@using static Microsoft.AspNetCore.Components.Web.RenderMode\n';
  write(app, {
    'Demo.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net${major}.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup></Project>`,
    'Program.cs': `var b = WebApplication.CreateBuilder(args);
b.Services.AddRazorComponents().AddInteractiveServerComponents();
b.Services.AddSingleton<Demo.Shop>();
File.WriteAllText("made-by-program.txt", "x");
var app = b.Build();
File.WriteAllText(Path.Combine(AppContext.BaseDirectory, "after-build.txt"), "x");
app.Run();`,
    'Shop.cs': 'namespace Demo; public record Item(string Name); public class Shop { public List<Item> Items { get; } = new() { new("Filter A") }; }',
    '_Imports.razor': imports + '@using Demo\n',
    'App.razor': '<!DOCTYPE html><html><head><link rel="stylesheet" href="@Assets["app.css"]" /></head><body><Routes @rendermode="InteractiveServer" /></body></html>',
    'Routes.razor': '<Router AppAssembly="typeof(Program).Assembly"><Found Context="r"><RouteView RouteData="r" DefaultLayout="typeof(MainLayout)" /></Found></Router>',
    'MainLayout.razor': '@inherits LayoutComponentBase\n<nav>menu</nav><main>@Body</main>',
    'Home.razor': '@page "/"\n@page "/order/{Id:int}"\n@rendermode InteractiveServer\n@inject Shop Shop\n<h1>Order @Id</h1><Card Item="Shop.Items[0]" />\n@code { [Parameter] public int Id { get; set; } = 7; }',
    'Card.razor': '@implements IDisposable\n@inject Shop Shop\n<b>@Item.Name</b><button @onclick="Press">go</button>\n@code { void Press() { } [Parameter, EditorRequired] public Item Item { get; set; } = default!; public void Dispose() => Shop.Items.ToString(); }',
    'Broken.razor': '@code { protected override void OnInitialized() => throw new InvalidOperationException("no luck"); }',
  });
  write(lib, {
    'Lib.csproj': `<Project Sdk="Microsoft.NET.Sdk.Razor"><PropertyGroup><TargetFramework>net${major}.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><FrameworkReference Include="Microsoft.AspNetCore.App" /></ItemGroup></Project>`,
    '_Imports.razor': imports,
    'Badge.razor': '@inject NavigationManager Nav\n<i>@Text</i><NavLink href="x">go</NavLink>\n@code { [Parameter, EditorRequired] public string Text { get; set; } }',
  });
  const bad = path.join(root, 'bad');
  write(bad, {
    'Bad.csproj': fs.readFileSync(path.join(app, 'Demo.csproj'), 'utf8'),
    'Program.cs': 'var b = WebApplication.CreateBuilder(args); throw new InvalidOperationException("no database");',
    'Plain.razor': '<p>hello</p>',
  });
  const vsm = createVsMicro(tmp(), { snapshot: async (html) => ({ image: html, width: 1, height: 1, controls: 1, tree: {} }) });
  const built = await Promise.all([vsm.build(path.join(app, 'Home.razor')), vsm.build(path.join(lib, 'Badge.razor')), vsm.build(path.join(bad, 'Plain.razor'))]);
  for (const b of built) assert.ok(b.ok, b.output || b.error);

  const names = ['app/Home', 'app/Card', 'app/App', 'app/MainLayout', 'app/Broken', 'lib/Badge', 'bad/Plain'];
  const [home, card, whole, layout, broken, badge, plain] = await Promise.all(names.map((n) => vsm.render(path.join(root, n + '.razor'))));
  assert.ok(home.ok, home.error);
  assert.strictEqual(home.kind, 'page /');
  assert.match(home.image, /href="app\.css"[\s\S]*<nav>menu<\/nav><main><h1[^>]*>Order 7<\/h1><b[^>]*>Filter A<\/b>/);
  assert.match(home.image, /<h1 data-vsm="[^"]*Id[^"]*Home\.razor/); // the variable behind the heading
  assert.match(card.image, /Item\.Name[^>]*Card\.razor/);
  assert.match(card.image, /onclick: Press\(\)/);
  assert.ok(card.ok, card.error);
  assert.match(card.image, /<b[^>]*>Filter A<\/b>/);
  assert.ok(card.warnings.some((w) => /Item \(from Shop\.Items\)/.test(w)), JSON.stringify(card.warnings));
  assert.ok(whole.ok, whole.error);
  assert.match(whole.image, /^\s*<!DOCTYPE html><html>[\s\S]*<nav>menu<\/nav><main><h1[^>]*>Order 0/); // the router clears a parameter its route lacks
  assert.ok(layout.ok, layout.error);
  assert.match(layout.image, /the page goes here/);
  assert.strictEqual(broken.ok, false);
  assert.match(broken.error, /InvalidOperationException: no luck/);
  assert.ok(badge.ok, badge.error);
  assert.match(badge.image, /<i[^>]*>Text<\/i>/);

  // Program.cs stopped at Build(), and what it wrote before that went to the throwaway folder.
  assert.ok(!fs.existsSync(path.join(path.dirname(home.assembly), 'after-build.txt')));
  assert.ok(!fs.existsSync(path.join(app, 'made-by-program.txt')));

  // An app whose Program.cs cannot run here still shows components that need none of its services.
  assert.ok(plain.ok, plain.error);
  assert.match(plain.image, /<p>hello<\/p>/);
  assert.ok(plain.warnings.some((w) => /no database/.test(w)), JSON.stringify(plain.warnings));

  const later = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(app, 'Card.razor'), later, later);
  const again = await vsm.render(path.join(app, 'Card.razor'));
  assert.ok(again.warnings.some((w) => /changed after the last build/.test(w)), JSON.stringify(again.warnings));
});
