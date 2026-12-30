// The loaded solution, kept in step with the disk and with the editor's unsaved text.
using System.Collections.Immutable;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Host.Mef;
using Microsoft.CodeAnalysis.MSBuild;
using Microsoft.CodeAnalysis.Text;

class CodeBase(string target, Action<object> report)
{
    static readonly StringComparer Names = OperatingSystem.IsLinux() ? StringComparer.Ordinal : StringComparer.OrdinalIgnoreCase;
    static readonly HashSet<string> Skip = new(StringComparer.OrdinalIgnoreCase) { "bin", "obj", ".git", ".vs", ".idea", "node_modules" };

    readonly object gate = new();
    readonly Dictionary<string, string> open = new(Names);              // what the editor holds
    readonly Dictionary<string, DateTime> seen = new(Names);            // file -> its time when last read
    readonly Dictionary<string, DateTime> projectFiles = new(Names);    // .csproj, props, restore output
    readonly HashSet<string> left = new(Names);                         // on disk but not in any project
    Dictionary<string, List<DocumentId>> byPath = new(Names);
    Solution solution;
    Task loading;
    DateTime lastScan;
    readonly List<string> problems = new();
    bool needsRestore;

    public bool Loose => target.EndsWith(".cs", StringComparison.OrdinalIgnoreCase);

    // ---------- loading ----------

    public void Load() { lock (gate) loading = Task.Run(LoadNow); }

    async Task LoadNow()
    {
        report(new { loading = true });
        var started = DateTime.UtcNow;
        var bad = new List<string>();
        Solution loaded;
        try
        {
            if (Loose) loaded = LooseFile();
            else
            {
                var ws = MSBuildWorkspace.Create();
                ws.LoadMetadataForReferencedProjects = false;
                ws.WorkspaceFailed += (_, e) => { if (e.Diagnostic.Kind == WorkspaceDiagnosticKind.Failure) lock (bad) bad.Add(e.Diagnostic.Message); };
                if (target.EndsWith(".csproj", StringComparison.OrdinalIgnoreCase)) await ws.OpenProjectAsync(target);
                else await ws.OpenSolutionAsync(target);
                loaded = ws.CurrentSolution;
            }
        }
        catch (Exception e)
        {
            lock (gate) { problems.Clear(); problems.Add(e.Message); }
            report(new { loading = false, ok = false, error = e.Message });
            throw new UserError("The C# project did not load: " + e.Message);
        }
        lock (gate)
        {
            solution = loaded;
            problems.Clear(); problems.AddRange(bad.Distinct().Take(20));
            seen.Clear(); projectFiles.Clear(); left.Clear();
            Index();
            foreach (var path in byPath.Keys) seen[path] = Min(Stamp(path), started);
            foreach (var p in ProjectFiles()) projectFiles[p] = Min(Stamp(p), started);
            foreach (var p in SourceFiles()) if (!byPath.ContainsKey(p)) left.Add(p);
            needsRestore = !Loose && solution.Projects.Any(p => p.FilePath != null && IsSdkProject(p.FilePath) && !File.Exists(Assets(p.FilePath)));
            foreach (var (file, text) in open) Apply(file, SourceText.From(text));
            lastScan = DateTime.MinValue;
        }
        report(State());
    }

    public object State()
    {
        lock (gate)
            return new
            {
                loading = false, ok = true, target, needsRestore,
                projects = solution?.Projects.Select(p => p.Name).ToArray(),
                files = byPath.Count, problems = problems.ToArray(),
            };
    }

    // A .cs file outside any project: checked on its own, as `dotnet run file.cs` would run it.
    Solution LooseFile()
    {
        var ws = new AdhocWorkspace(MefHostServices.DefaultHost);
        var parse = CSharpParseOptions.Default.WithLanguageVersion(LanguageVersion.Preview)
            .WithDocumentationMode(DocumentationMode.Parse).WithFeatures([new("FileBasedProgram", "true")]);
        var id = ProjectId.CreateNewId();
        var usings = string.Join('\n', new[] { "System", "System.Collections.Generic", "System.IO", "System.Linq", "System.Net.Http", "System.Threading", "System.Threading.Tasks" }.Select(n => $"global using global::{n};"));
        var info = ProjectInfo.Create(id, VersionStamp.Default, Path.GetFileNameWithoutExtension(target), "loose", LanguageNames.CSharp,
            compilationOptions: new CSharpCompilationOptions(OutputKind.ConsoleApplication, allowUnsafe: true, nullableContextOptions: NullableContextOptions.Enable),
            parseOptions: parse, metadataReferences: FrameworkReferences());
        return ws.CurrentSolution.AddProject(info)
            .AddDocument(DocumentId.CreateNewId(id), "GlobalUsings.g.cs", usings)
            .AddDocument(DocumentId.CreateNewId(id), Path.GetFileName(target), SourceText.From(File.ReadAllText(target)), filePath: target);
    }

    static IEnumerable<MetadataReference> FrameworkReferences()
    {
        // The reference pack next to the runtime has the documentation too; else the runtime's own files.
        var runtime = Path.GetDirectoryName(typeof(object).Assembly.Location);
        var packs = Path.GetFullPath(Path.Combine(runtime, "..", "..", "..", "packs", "Microsoft.NETCore.App.Ref"));
        var dir = Directory.Exists(packs)
            ? Directory.GetDirectories(packs).OrderByDescending(d => Version.TryParse(Path.GetFileName(d).Split('-')[0], out var v) ? v : new Version())
                .SelectMany(d => Directory.Exists(Path.Combine(d, "ref")) ? Directory.GetDirectories(Path.Combine(d, "ref")) : []).FirstOrDefault()
            : null;
        var files = dir != null ? Directory.GetFiles(dir, "*.dll")
            : ((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES") ?? "").Split(Path.PathSeparator).Where(p => p.StartsWith(runtime));
        return files.Select(f => MetadataReference.CreateFromFile(f, documentation: XmlDocumentationProvider.CreateFromFile(Path.ChangeExtension(f, ".xml"))));
    }

    // ---------- the editor's text ----------

    public void SetText(string file, string text)
    {
        file = Path.GetFullPath(file);
        lock (gate)
        {
            if (text == null) { open.Remove(file); seen[file] = DateTime.MinValue; lastScan = DateTime.MinValue; }
            else { open[file] = text; if (solution != null) Apply(file, SourceText.From(text)); }
        }
    }

    void Apply(string file, SourceText text)
    {
        if (!byPath.TryGetValue(file, out var ids)) return;
        foreach (var id in ids)
        {
            if (solution.GetDocument(id) != null) solution = solution.WithDocumentText(id, text, PreservationMode.PreserveIdentity);
            else if (solution.GetAdditionalDocument(id) != null) solution = solution.WithAdditionalDocumentText(id, text, PreservationMode.PreserveIdentity);
        }
    }

    void Index()
    {
        byPath = new(Names);
        foreach (var p in solution.Projects)
            foreach (var d in p.Documents.Cast<TextDocument>().Concat(p.AdditionalDocuments))
                if (d.FilePath != null)
                {
                    if (!byPath.TryGetValue(d.FilePath, out var ids)) byPath[d.FilePath] = ids = new();
                    ids.Add(d.Id);
                }
    }

    // ---------- the disk ----------

    // The solution as it is now: the disk's changes since last time taken in (at most every second,
    // or always when `exact`, which a rename needs), with the editor's text on top.
    public async Task<Solution> Now(bool exact = false)
    {
        Task wait;
        lock (gate) wait = solution == null || exact ? loading : null;
        if (wait != null) await wait;
        bool reload = false;
        lock (gate)
        {
            if (exact || DateTime.UtcNow - lastScan > TimeSpan.FromSeconds(1)) { reload = Scan(); lastScan = DateTime.UtcNow; }
            if (reload && loading.IsCompleted) loading = Task.Run(LoadNow);
            if (!reload || !exact) return solution;
            wait = loading;
        }
        await wait;
        lock (gate) return solution;
    }

    // Returns true when the project itself changed (a .csproj, a restore) and must be loaded again.
    bool Scan()
    {
        if (Loose)
        {
            if (!open.ContainsKey(target) && Stamp(target) != seen.GetValueOrDefault(target)) Reread(target);
            return false;
        }
        foreach (var (p, t) in projectFiles) if (Stamp(p) != t && Stamp(p) > t) return true;

        var onDisk = SourceFiles().ToHashSet(Names);
        bool index = false;
        foreach (var path in onDisk)
        {
            if (byPath.ContainsKey(path) || left.Contains(path)) continue;
            // A new file. C# joins the project it is under; a .razor needs settings only a load gives.
            if (!path.EndsWith(".cs", StringComparison.OrdinalIgnoreCase)) return true;
            var owners = Owners(path).ToList();
            if (owners.Count == 0) { left.Add(path); continue; }
            foreach (var project in owners)
            {
                var folders = Path.GetRelativePath(Path.GetDirectoryName(project.FilePath), Path.GetDirectoryName(path)).Split(Path.DirectorySeparatorChar).Where(f => f != ".");
                solution = solution.AddDocument(DocumentId.CreateNewId(project.Id), Path.GetFileName(path), SourceText.From(open.GetValueOrDefault(path) ?? Read(path) ?? ""), folders, path);
            }
            seen[path] = Stamp(path);
            index = true;
        }
        if (index) Index();
        foreach (var (path, ids) in byPath.ToArray())
        {
            if (open.ContainsKey(path)) continue;
            var t = Stamp(path);
            if (t == DateTime.MinValue)
            {
                if (path.Contains(Path.DirectorySeparatorChar + "obj" + Path.DirectorySeparatorChar)) continue; // mid-build
                foreach (var id in ids)
                {
                    if (solution.GetDocument(id) != null) solution = solution.RemoveDocument(id);
                    else if (solution.GetAdditionalDocument(id) != null) solution = solution.RemoveAdditionalDocument(id);
                }
                index = true;
            }
            else if (t != seen.GetValueOrDefault(path)) Reread(path);
        }
        if (index) Index();
        return false;
    }

    void Reread(string path)
    {
        var t = Stamp(path);
        var text = Read(path);
        if (text == null) return; // being written; next time
        Apply(path, SourceText.From(text));
        seen[path] = t;
    }

    IEnumerable<Project> Owners(string path)
    {
        var inside = solution.Projects.Where(p => p.FilePath != null && path.StartsWith(Path.GetDirectoryName(p.FilePath) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)).ToList();
        if (inside.Count == 0) yield break;
        var deepest = inside.Max(p => Path.GetDirectoryName(p.FilePath).Length);
        foreach (var p in inside) if (Path.GetDirectoryName(p.FilePath).Length == deepest && IsSdkProject(p.FilePath)) yield return p;
    }

    IEnumerable<string> SourceFiles()
    {
        if (Loose) return [];
        var dirs = solution.Projects.Where(p => p.FilePath != null).Select(p => Path.GetDirectoryName(p.FilePath)).Distinct(Names).ToList();
        dirs.RemoveAll(d => dirs.Any(o => o != d && d.StartsWith(o + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)));
        return dirs.SelectMany(Walk);
    }

    static IEnumerable<string> Walk(string dir)
    {
        var todo = new Stack<string>([dir]);
        while (todo.Count > 0)
        {
            var d = todo.Pop();
            string[] files, subs;
            try { files = Directory.GetFiles(d); subs = Directory.GetDirectories(d); } catch { continue; }
            foreach (var f in files) if (f.EndsWith(".cs", StringComparison.OrdinalIgnoreCase) || f.EndsWith(".razor", StringComparison.OrdinalIgnoreCase)) yield return f;
            foreach (var s in subs) if (!Skip.Contains(Path.GetFileName(s))) todo.Push(s);
        }
    }

    IEnumerable<string> ProjectFiles()
    {
        if (Loose) yield break;
        yield return target;
        var up = new HashSet<string>(Names);
        foreach (var p in solution.Projects.Where(p => p.FilePath != null))
        {
            yield return p.FilePath;
            yield return Assets(p.FilePath);
            for (var d = Path.GetDirectoryName(p.FilePath); d != null && up.Add(d); d = Path.GetDirectoryName(d))
                foreach (var n in new[] { "Directory.Build.props", "Directory.Build.targets", "Directory.Packages.props", "global.json", ".editorconfig" })
                    yield return Path.Combine(d, n);
        }
    }

    static string Assets(string project) => Path.Combine(Path.GetDirectoryName(project), "obj", "project.assets.json");
    static bool IsSdkProject(string project) => (Read(project) ?? "").Contains("Sdk", StringComparison.Ordinal);
    static string Read(string path) { try { return File.ReadAllText(path); } catch { return null; } }
    static DateTime Stamp(string path) { try { return File.Exists(path) ? File.GetLastWriteTimeUtc(path) : DateTime.MinValue; } catch { return DateTime.MinValue; } }
    static DateTime Min(DateTime a, DateTime b) => a < b ? a : b;

    // The ids of a file's documents: more than one when several projects (or frameworks) share it.
    public List<DocumentId> Ids(string file) { lock (gate) return byPath.GetValueOrDefault(Path.GetFullPath(file))?.ToList() ?? []; }
    public bool NeedsRestore { get { lock (gate) return needsRestore; } }
}
