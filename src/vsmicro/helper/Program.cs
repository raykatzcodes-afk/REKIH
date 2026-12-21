// VSMicroRender <file.cs> <out.png> [assembly.dll]
// Renders the WinForms form or user control defined in file.cs from the project's last build, and
// prints one line of JSON: what was rendered, its size, its controls, and any warnings or error.
// Nothing is changed in the project. It runs the project's own code (InitializeComponent and, where
// the class has one, its parameterless constructor), as the Visual Studio designer does.
using System.ComponentModel;
using System.Drawing.Imaging;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.Loader;
using System.Text.Json;
using System.Text.RegularExpressions;

static class Program
{
    static readonly List<string> Warnings = new();

    [STAThread]
    static int Main(string[] args)
    {
        var res = new Dictionary<string, object>();
        try
        {
            if (args.Length < 2) throw new ArgumentException("usage: VSMicroRender <file.cs> <out.png> [assembly.dll]");
            Render(Path.GetFullPath(args[0]), Path.GetFullPath(args[1]), args.Length > 2 ? args[2] : null, res);
            res["ok"] = true;
        }
        catch (Exception e)
        {
            res["ok"] = false;
            res["error"] = Describe(e);
        }
        res["warnings"] = Warnings;
        Console.Out.WriteLine(JsonSerializer.Serialize(res));
        Console.Out.Flush();
        Environment.Exit(0); // skip the project's FormClosing handlers, timers and threads
        return 0;
    }

    static void Render(string file, string outPng, string dllArg, Dictionary<string, object> res)
    {
        string text = File.ReadAllText(file);
        string ns = Regex.Match(text, @"\bnamespace\s+([\w.]+)").Groups[1].Value;
        string cls = Regex.Match(text, @"\b(?:partial\s+)?class\s+(\w+)").Groups[1].Value;
        if (cls == "") throw new InvalidOperationException("No class found in " + Path.GetFileName(file) + ".");
        res["class"] = ns == "" ? cls : ns + "." + cls;

        string dll = dllArg ?? FindAssembly(file, res);
        res["assembly"] = dll;
        var built = File.GetLastWriteTime(dll);
        res["builtAt"] = built.ToString("yyyy-MM-dd HH:mm:ss");
        foreach (var src in SourcesOf(file))
            if (File.GetLastWriteTime(src) > built)
                Warnings.Add($"{Path.GetFileName(src)} changed after the last build: the preview shows the build, not your edits. Build the project to update it.");

        // Load the project's own dependencies from its output folder.
        string dir = Path.GetDirectoryName(dll);
        AssemblyLoadContext.Default.Resolving += (ctx, name) =>
        {
            string p = Path.Combine(dir, name.Name + ".dll");
            return File.Exists(p) ? ctx.LoadFromAssemblyPath(p) : null;
        };
        var asm = AssemblyLoadContext.Default.LoadFromAssemblyPath(dll);
        Type[] types;
        try { types = asm.GetTypes(); }
        catch (ReflectionTypeLoadException e) { types = e.Types.Where(t => t != null).ToArray(); Warnings.Add("Some types could not be loaded: " + e.LoaderExceptions.FirstOrDefault()?.Message); }
        var type = types.FirstOrDefault(t => t.FullName == (string)res["class"]) ?? types.FirstOrDefault(t => t.Name == cls)
            ?? throw new InvalidOperationException($"{res["class"]} is not in {Path.GetFileName(dll)}. Build the project, or check the file belongs to it.");
        if (!typeof(Control).IsAssignableFrom(type)) throw new InvalidOperationException($"{type.Name} is not a form or control, so there is nothing to draw.");
        res["kind"] = typeof(Form).IsAssignableFrom(type) ? "Form" : "UserControl";

        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var ctl = Create(type, res);

        Form host;
        if (ctl is Form f)
        {
            ClearEvents(f); // no Load, Shown, Activated or Closing handlers: they reach for databases and devices
            host = f;
        }
        else
        {
            host = new Form { FormBorderStyle = FormBorderStyle.None, ClientSize = ctl.Size };
            ctl.Location = Point.Empty;
            host.Controls.Add(ctl);
        }
        host.ShowInTaskbar = false;
        host.StartPosition = FormStartPosition.Manual;
        host.Location = new Point(-32000, -32000);
        host.Show();
        for (int i = 0; i < 5; i++) { Application.DoEvents(); Thread.Sleep(20); }

        var size = ctl.Size;
        if (size.Width <= 0 || size.Height <= 0) throw new InvalidOperationException("The control has no size.");
        using var bmp = new Bitmap(size.Width, size.Height);
        ctl.DrawToBitmap(bmp, new Rectangle(Point.Empty, size));
        bmp.Save(outPng, ImageFormat.Png);
        res["width"] = size.Width;
        res["height"] = size.Height;
        int count = 0;
        res["tree"] = Tree(ctl, ref count);
        res["controls"] = count;
    }

    // A parameterless constructor runs as written. Otherwise (a form that takes its services through
    // its constructor) the object is created without it, the WinForms base is set up, and only
    // InitializeComponent runs: exactly what the designer draws.
    static Control Create(Type type, Dictionary<string, object> res)
    {
        var plain = type.GetConstructor(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance, Type.EmptyTypes);
        if (plain != null)
        {
            try
            {
                res["mode"] = "constructor";
                return (Control)plain.Invoke(null);
            }
            catch (Exception e)
            {
                Warnings.Add("Its constructor failed (" + Describe(e) + "), so only InitializeComponent was run.");
            }
        }
        var init = type.GetMethod("InitializeComponent", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)
            ?? throw new InvalidOperationException($"{type.Name} needs constructor arguments and has no InitializeComponent to run instead.");
        var obj = (Control)RuntimeHelpers.GetUninitializedObject(type);
        var baseType = type;
        while (baseType.Assembly != typeof(Control).Assembly) baseType = baseType.BaseType;
        baseType.GetConstructor(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance, Type.EmptyTypes).Invoke(obj, null);
        init.Invoke(obj, null);
        res["mode"] = "InitializeComponent only";
        if (plain == null) Warnings.Add($"{type.Name}'s constructor takes services, so it was skipped: anything it sets up after InitializeComponent is not shown.");
        return obj;
    }

    static void ClearEvents(Component c)
    {
        var prop = typeof(Component).GetProperty("Events", BindingFlags.Instance | BindingFlags.NonPublic);
        (prop?.GetValue(c) as EventHandlerList)?.Dispose();
    }

    static Dictionary<string, object> Tree(Control c, ref int count)
    {
        count++;
        var kids = new List<object>();
        foreach (Control k in c.Controls) kids.Add(Tree(k, ref count));
        string text = c.Text ?? "";
        return new Dictionary<string, object>
        {
            ["name"] = c.Name, ["type"] = c.GetType().Name, ["x"] = c.Left, ["y"] = c.Top, ["w"] = c.Width, ["h"] = c.Height,
            ["text"] = text.Length > 40 ? text[..40] + "…" : text, ["visible"] = c.Visible, ["children"] = kids,
        };
    }

    // The newest build of the project the file belongs to: <project>/bin/**/<AssemblyName>.dll
    static string FindAssembly(string file, Dictionary<string, object> res)
    {
        var dir = new DirectoryInfo(Path.GetDirectoryName(file));
        while (dir != null && dir.GetFiles("*.csproj").Length == 0) dir = dir.Parent;
        if (dir == null) throw new InvalidOperationException("No .csproj found above this file.");
        var proj = dir.GetFiles("*.csproj")[0];
        res["project"] = proj.FullName;
        string name = Regex.Match(File.ReadAllText(proj.FullName), @"<AssemblyName>\s*([^<]+?)\s*</AssemblyName>").Groups[1].Value;
        if (name == "") name = Path.GetFileNameWithoutExtension(proj.Name);
        var bin = Path.Combine(dir.FullName, "bin");
        var hit = Directory.Exists(bin)
            ? Directory.GetFiles(bin, name + ".dll", SearchOption.AllDirectories).Select(p => new FileInfo(p))
                .Where(f => !f.DirectoryName.Contains($"{Path.DirectorySeparatorChar}ref"))
                .OrderByDescending(f => f.LastWriteTimeUtc).FirstOrDefault()
            : null;
        return hit?.FullName ?? throw new InvalidOperationException($"No build of {name} found under {bin}. Build the project first (Build in VSMicro, or Visual Studio).");
    }

    // The form's .cs plus its .Designer.cs, whichever was given.
    static IEnumerable<string> SourcesOf(string file)
    {
        yield return file;
        string other = file.EndsWith(".Designer.cs", StringComparison.OrdinalIgnoreCase)
            ? file[..^".Designer.cs".Length] + ".cs"
            : Path.ChangeExtension(file, null) + ".Designer.cs";
        if (File.Exists(other)) yield return other;
    }

    static string Describe(Exception e)
    {
        while (e is TargetInvocationException && e.InnerException != null) e = e.InnerException;
        var at = (e.StackTrace ?? "").Split('\n').Select(l => l.Trim()).FirstOrDefault(l => l.StartsWith("at ") && !l.Contains("System."));
        return e.GetType().Name + ": " + e.Message + (at != null ? " (" + at + ")" : "");
    }
}
