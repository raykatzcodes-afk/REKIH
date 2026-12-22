// VSMicroRazor <file.razor> <assembly.dll> <out.json> <project folder> <default layout or -> <app|library>
// Renders the Blazor component defined in file.razor, from the project's last build, to HTML and
// writes one JSON object: the HTML, what was rendered, and any warnings or error.
//
// Components usually inject services, so for an app its own Program.cs runs up to builder.Build(),
// which hands over the real services. It is stopped there: the server never starts, no port is
// opened and no hosted service runs. The working folder (and content root) is an empty temporary one
// with a copy of appsettings*.json, so files the app keeps beside itself are created fresh.
using System.Collections;
using System.Data;
using System.Diagnostics;
using System.Globalization;
using System.Reflection;
using System.Runtime.Loader;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Components;
using Microsoft.AspNetCore.Components.HtmlRendering.Infrastructure;
using Microsoft.AspNetCore.Components.RenderTree;
using Microsoft.AspNetCore.Components.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.JSInterop;

static class Program
{
    const string BaseUri = "http://preview.localhost/";
    static readonly List<string> Warnings = new();
    static Assembly app;

    static int Main(string[] args)
    {
        var res = new Dictionary<string, object>();
        try
        {
            Render(args[0], args[1], args[3], args[4], args[5] == "app", res);
            res["ok"] = true;
        }
        catch (Exception e)
        {
            res["ok"] = false;
            res["error"] = Describe(e);
        }
        res["warnings"] = Warnings.Distinct().ToList();
        File.WriteAllText(args[2], JsonSerializer.Serialize(res));
        Environment.Exit(0); // do not wait for the project's threads and timers
        return 0;
    }

    static void Render(string file, string dll, string projectDir, string defaultLayout, bool isApp, Dictionary<string, object> res)
    {
        string dir = Path.GetDirectoryName(dll);
        AppContext.SetData("APP_CONTEXT_BASE_DIRECTORY", dir + Path.DirectorySeparatorChar);
        AssemblyLoadContext.Default.Resolving += (ctx, name) =>
        {
            string p = Path.Combine(dir, name.Name + ".dll");
            return File.Exists(p) ? ctx.LoadFromAssemblyPath(p) : null;
        };
        app = AssemblyLoadContext.Default.LoadFromAssemblyPath(dll);

        var type = FindComponent(file, projectDir);
        res["class"] = type.FullName;

        var services = (isApp ? AppServices() : null) ?? PlainServices();
        using var scope = services.CreateScope();
        var sp = scope.ServiceProvider;

        var route = type.GetCustomAttributes<RouteAttribute>().Select(r => r.Template).OrderBy(t => t.Count(c => c == '{')).FirstOrDefault();
        var routeValues = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        string path = route == null ? "" : Regex.Replace(route, @"\{\*{0,2}(\w+)(?::(\w+)[^}?]*)?\??\}", m =>
            routeValues[m.Groups[1].Value] = SampleSegment(m.Groups[2].Value)).TrimStart('/');
        InitNavigation(sp, path);

        if (type.ContainsGenericParameters) type = Close(type);
        bool isLayout = typeof(LayoutComponentBase).IsAssignableFrom(type);
        res["kind"] = isLayout ? "layout" : route != null ? "page " + route : "component";

        var values = Samples(type, sp, routeValues);
        if (isLayout) values["Body"] = Text("(the page goes here)");

        // A page is drawn inside its layout, as the router does it.
        var root = type;
        var layout = type.GetCustomAttribute<LayoutAttribute>()?.LayoutType;
        if (layout == null && route != null && defaultLayout != "-")
            layout = Types().FirstOrDefault(t => typeof(LayoutComponentBase).IsAssignableFrom(t) && (t.Name == defaultLayout || t.FullName.EndsWith("." + defaultLayout)));
        if (layout != null)
        {
            var inner = values;
            root = typeof(LayoutView);
            values = new()
            {
                ["Layout"] = layout,
                ["ChildContent"] = (RenderFragment)(b =>
                {
                    b.OpenComponent(0, type);
                    foreach (var (k, v) in inner) b.AddComponentParameter(1, k, v);
                    b.CloseComponent();
                }),
            };
            res["layout"] = layout.Name;
        }

        var renderer = new PreviewRenderer(sp, sp.GetRequiredService<ILoggerFactory>());
        res["html"] = renderer.Dispatcher.InvokeAsync(async () =>
        {
            var output = renderer.BeginRenderingComponent(root, ParameterView.FromDictionary(values));
            // Data still loading after 10 s: show the component as it is, as a browser would.
            var done = output.QuiescenceTask;
            if (await Task.WhenAny(done, Task.Delay(10000)) == done) await done;
            else Warnings.Add("It was still loading after 10 seconds, so this is how it looks while loading.");
            return output.ToHtmlString();
        }).GetAwaiter().GetResult();
    }

    // ---------- finding the component ----------

    static Type[] types;
    static Type[] Types()
    {
        if (types != null) return types;
        try { types = app.GetTypes(); }
        catch (ReflectionTypeLoadException e)
        {
            types = e.Types.Where(t => t != null).ToArray();
            Warnings.Add("Some types could not be loaded: " + e.LoaderExceptions.FirstOrDefault()?.Message);
        }
        return types;
    }

    // The class named after the file; when several folders have one, the one whose namespace ends
    // most like the file's folder.
    static Type FindComponent(string file, string projectDir)
    {
        string name = Regex.Replace(Path.GetFileNameWithoutExtension(file), @"\W", "_");
        var hits = Types().Where(t => typeof(IComponent).IsAssignableFrom(t) && t.Name.Split('`')[0] == name).ToList();
        if (hits.Count == 0) throw new PreviewException($"{name} is not in {app.GetName().Name}.dll. Build the project to add it.");
        string ns = Regex.Match(File.ReadAllText(file), @"^\s*@namespace\s+([\w.]+)", RegexOptions.Multiline).Groups[1].Value;
        if (ns != "") return hits.FirstOrDefault(t => t.Namespace == ns) ?? hits[0];
        var folders = Path.GetRelativePath(projectDir, Path.GetDirectoryName(file)).Split('/', '\\').Where(p => p != ".").Reverse().ToArray();
        int Score(Type t) => (t.Namespace ?? "").Split('.').Reverse().Zip(folders).TakeWhile(p => p.First == p.Second).Count();
        return hits.OrderByDescending(Score).ThenBy(t => (t.Namespace ?? "").Length).First();
    }

    static Type Close(Type open)
    {
        foreach (var arg in new[] { typeof(string), typeof(int), typeof(object) })
        {
            try
            {
                var closed = open.MakeGenericType(open.GetGenericArguments().Select(_ => arg).ToArray());
                Warnings.Add($"{open.Name.Split('`')[0]} is generic: drawn with {arg.Name}.");
                return closed;
            }
            catch (ArgumentException) { /* a constraint: try the next */ }
        }
        throw new PreviewException("This generic component's type constraints rule out every sample type, so it cannot be drawn on its own.");
    }

    // ---------- services ----------

    sealed class StopHere : Exception { }

    // Runs the app's entry point until its host is built and returns the host's services.
    // Microsoft.Extensions.Hosting announces it on a DiagnosticListener; EF Core's tools do the same.
    static IServiceProvider AppServices()
    {
        var entry = app.EntryPoint;
        if (entry == null) return null;
        // .NET 9+: code that asks for the entry assembly gets the app, not this program.
        typeof(Assembly).GetMethod("SetEntryAssembly", new[] { typeof(Assembly) })?.Invoke(null, new object[] { app });

        var built = new TaskCompletionSource<IServiceProvider>(TaskCreationOptions.RunContinuationsAsynchronously);
        using var sub = DiagnosticListener.AllListeners.Subscribe(new Observer<DiagnosticListener>(l =>
        {
            if (l.Name != "Microsoft.Extensions.Hosting") return;
            l.Subscribe(new Observer<KeyValuePair<string, object>>(e =>
            {
                if (e.Key != "HostBuilt" || e.Value is not IHost host) return;
                if (built.TrySetResult(host.Services)) throw new StopHere(); // not for PlainServices' own host
            }));
        }));
        var thread = new Thread(() =>
        {
            try
            {
                var result = entry.Invoke(null, entry.GetParameters().Length == 0 ? null : new object[] { Array.Empty<string>() });
                (result as Task)?.GetAwaiter().GetResult();
                built.TrySetException(new PreviewException("Program.cs ended without building a host."));
            }
            catch (Exception e)
            {
                while (e is TargetInvocationException && e.InnerException != null) e = e.InnerException;
                if (e is not StopHere) built.TrySetException(e);
            }
        }) { IsBackground = true };
        thread.Start();
        try
        {
            if (built.Task.Wait(TimeSpan.FromSeconds(40))) return built.Task.Result;
            Warnings.Add("Program.cs did not reach builder.Build() within 40 seconds, so the app's services are missing.");
        }
        catch (AggregateException e)
        {
            Warnings.Add("Program.cs failed before builder.Build() (" + Describe(e.InnerException) + "), so the app's services are missing.");
        }
        return null;
    }

    // For a component library, or an app whose Program.cs cannot run here.
    static IServiceProvider PlainServices()
    {
        var web = WebApplication.CreateBuilder(); // built for its services, never started
        var s = web.Services;
        s.AddRazorComponents().AddInteractiveServerComponents();
        s.AddScoped<NavigationManager, PlainNavigation>();
        s.AddScoped<IJSRuntime, NoJs>();
        s.AddScoped(_ => new HttpClient { BaseAddress = new Uri(BaseUri) });
        return web.Build().Services;
    }

    static void InitNavigation(IServiceProvider sp, string path)
    {
        try { (sp.GetService<NavigationManager>() as IHostEnvironmentNavigationManager)?.Initialize(BaseUri, BaseUri + path); }
        catch (InvalidOperationException) { /* already initialized by the app */ }
    }

    sealed class PlainNavigation : NavigationManager, IHostEnvironmentNavigationManager
    {
        void IHostEnvironmentNavigationManager.Initialize(string baseUri, string uri) => Initialize(baseUri, uri);
        protected override void NavigateToCore(string uri, NavigationOptions options) => Warnings.Add("It redirects to " + uri + ".");
    }

    sealed class NoJs : IJSRuntime
    {
        public ValueTask<T> InvokeAsync<T>(string id, object[] args) => default;
        public ValueTask<T> InvokeAsync<T>(string id, CancellationToken token, object[] args) => default;
    }

    // ---------- sample parameter values ----------

    // A component drawn on its own has no parent to set its parameters. Route values, [EditorRequired]
    // ones and those left null although their type says they never are get a sample.
    static Dictionary<string, object> Samples(Type type, IServiceProvider sp, Dictionary<string, string> route)
    {
        var values = new Dictionary<string, object>();
        object fresh = null; // never disposed: its services were not injected, and Dispose may use them
        try { fresh = ActivatorUtilities.CreateInstance(sp, type); } catch { /* then only the marked ones */ }
        var nulls = new NullabilityInfoContext();
        var made = new List<string>();
        foreach (var p in type.GetProperties(BindingFlags.Public | BindingFlags.Instance))
        {
            if (p.GetCustomAttribute<ParameterAttribute>() is not { CaptureUnmatchedValues: false } || !p.CanWrite) continue;
            if (route.TryGetValue(p.Name, out var text))
            {
                try { values[p.Name] = Parse(text, Nullable.GetUnderlyingType(p.PropertyType) ?? p.PropertyType); made.Add($"{p.Name} = {text}"); } catch { /* leave its default */ }
                continue;
            }
            bool required = p.IsDefined(typeof(EditorRequiredAttribute));
            if (!required)
            {
                if (fresh == null || p.PropertyType.IsValueType) continue;
                object now = null;
                try { now = p.GetValue(fresh); } catch { /* treat as unset */ }
                if (now != null || nulls.Create(p).WriteState != NullabilityState.NotNull) continue;
            }
            string from = null;
            var v = Sample(p.PropertyType, p.Name, sp, 0, ref from);
            if (v == null) { if (required) Warnings.Add($"No sample value could be made for the parameter {p.Name} ({Nice(p.PropertyType)})."); continue; }
            values[p.Name] = v;
            made.Add(from == null ? p.Name : $"{p.Name} (from {from})");
        }
        if (made.Count > 0) Warnings.Add("Sample values stand in for its parameters: " + string.Join(", ", made) + ".");
        return values;
    }

    static object Sample(Type t, string name, IServiceProvider sp, int depth, ref string from)
    {
        t = Nullable.GetUnderlyingType(t) ?? t;
        if (t == typeof(string)) return name;
        if (t == typeof(bool)) return false;
        if (t == typeof(DateTime)) return DateTime.Today;
        if (t == typeof(DateTimeOffset)) return new DateTimeOffset(DateTime.Today);
        if (t == typeof(Guid)) return Guid.Empty;
        if (t.IsEnum) return Enum.GetValues(t) is { Length: > 0 } all ? all.GetValue(0) : Activator.CreateInstance(t);
        if (t.IsPrimitive || t == typeof(decimal)) return Convert.ChangeType(1, t, CultureInfo.InvariantCulture);
        if (t == typeof(RenderFragment)) return Text($"({name})");
        if (t.IsGenericType && t.GetGenericTypeDefinition() == typeof(RenderFragment<>))
            return typeof(Program).GetMethod(nameof(TextOf), BindingFlags.NonPublic | BindingFlags.Static).MakeGenericMethod(t.GetGenericArguments()).Invoke(null, new object[] { $"({name})" });
        if (typeof(Delegate).IsAssignableFrom(t) || t == typeof(EventCallback)) return null;
        if (t == typeof(DataTable))
        {
            var table = new DataTable(name);
            foreach (var c in new[] { "Column A", "Column B", "Column C" }) table.Columns.Add(c);
            for (int i = 1; i <= 3; i++) table.Rows.Add("A" + i, "B" + i, "C" + i);
            return table;
        }

        // The app's own data first: the service itself, or one a service holds (Station.Slots[0]).
        if (Mine(t))
        {
            try { if (sp.GetService(t) is { } service) { from = "the app's services"; return service; } } catch { /* cannot be built here */ }
            if (FromServices(t, sp, ref from) is { } found) return found;
        }
        var item = ItemType(t);
        if (item != null)
        {
            var list = (IList)Activator.CreateInstance(typeof(List<>).MakeGenericType(item));
            if (depth < 3 && Sample(item, name, sp, depth + 1, ref from) is { } one) list.Add(one);
            if (t.IsArray) { var a = Array.CreateInstance(item, list.Count); list.CopyTo(a, 0); return a; }
            if (t.IsInstanceOfType(list)) return list;
        }
        if (t.IsAbstract || depth >= 3) return null;
        foreach (var ctor in t.GetConstructors().OrderBy(c => c.GetParameters().Length))
        {
            try
            {
                string ignored = null;
                var args = ctor.GetParameters().Select(a => Sample(a.ParameterType, a.Name, sp, depth + 1, ref ignored)).ToArray();
                return ctor.Invoke(args);
            }
            catch { /* try the next constructor */ }
        }
        return null;
    }

    static object FromServices(Type t, IServiceProvider sp, ref string from)
    {
        foreach (var holder in Types().Where(h => h.IsClass && !h.ContainsGenericParameters && !typeof(IComponent).IsAssignableFrom(h)))
        {
            foreach (var p in holder.GetProperties(BindingFlags.Public | BindingFlags.Instance))
            {
                if (p.GetIndexParameters().Length > 0 || !(p.PropertyType == t || ItemType(p.PropertyType) == t)) continue;
                try
                {
                    if (sp.GetService(holder) is not { } service) break;
                    var v = p.GetValue(service);
                    if (v != null && !t.IsInstanceOfType(v)) v = ((IEnumerable)v).Cast<object>().FirstOrDefault();
                    if (v != null) { from = holder.Name + "." + p.Name; return v; }
                }
                catch { /* that service cannot be built here */ }
            }
        }
        return null;
    }

    static bool Mine(Type t) => t.Assembly == app || app.GetReferencedAssemblies().Any(a => a.Name == t.Assembly.GetName().Name && !a.Name.StartsWith("System") && !a.Name.StartsWith("Microsoft"));

    static Type ItemType(Type t) => t == typeof(string) ? null : t.IsArray ? t.GetElementType()
        : t.GetInterfaces().Append(t).FirstOrDefault(i => i.IsGenericType && i.GetGenericTypeDefinition() == typeof(IEnumerable<>))?.GetGenericArguments()[0];

    static RenderFragment Text(string text) => b => b.AddContent(0, text);
    static RenderFragment<T> TextOf<T>(string text) => _ => Text(text);

    static string SampleSegment(string constraint) => constraint switch
    {
        "guid" => Guid.Empty.ToString(),
        "bool" => "true",
        "datetime" => "2026-01-01",
        "" => "sample",
        _ => "1",
    };

    static object Parse(string text, Type t) => t == typeof(Guid) ? Guid.Parse(text)
        : t.IsEnum ? Enum.Parse(t, text) : Convert.ChangeType(text, t, CultureInfo.InvariantCulture);

    static string Nice(Type t) => t.IsGenericType ? t.Name.Split('`')[0] + "<" + string.Join(", ", t.GetGenericArguments().Select(Nice)) + ">" : t.Name;

    // ---------- errors ----------

    sealed class PreviewException : Exception { public PreviewException(string m) : base(m) { } }

    static string Describe(Exception e)
    {
        while (e is TargetInvocationException or AggregateException && e.InnerException != null) e = e.InnerException;
        if (e is PreviewException) return e.Message;
        var at = (e.StackTrace ?? "").Split('\n').Select(l => l.Trim()).FirstOrDefault(l => l.StartsWith("at ") && !l.StartsWith("at System.") && !l.StartsWith("at Microsoft."));
        return e.GetType().Name + ": " + e.Message + (at != null ? " (" + at + ")" : "");
    }

    sealed class Observer<T> : IObserver<T>
    {
        readonly Action<T> next;
        public Observer(Action<T> next) => this.next = next;
        public void OnNext(T value) => next(value);
        public void OnCompleted() { }
        public void OnError(Exception e) { }
    }
}

// Writes the component as HTML. Unlike the framework's own HTML renderer it draws components marked
// InteractiveServer, WebAssembly or Auto in place, and marks elements with the variables behind them
// (data-vsm, read back by snapshot.js).
sealed class PreviewRenderer : StaticHtmlRenderer
{
    static readonly HashSet<string> Void = new(StringComparer.OrdinalIgnoreCase)
        { "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr" };
    static readonly HtmlEncoder Html = HtmlEncoder.Create(System.Text.Unicode.UnicodeRanges.All);

    public PreviewRenderer(IServiceProvider services, ILoggerFactory log) : base(services, log) { }

    protected override IComponent ResolveComponentForRenderMode(Type componentType, int? parentComponentId,
        IComponentActivator componentActivator, IComponentRenderMode renderMode) => componentActivator.CreateInstance(componentType);

    protected override void WriteComponentHtml(int componentId, TextWriter output)
    {
        var frames = GetCurrentRenderTreeFrames(componentId);
        var component = GetComponentState(componentId).Component;
        Write(output, frames.Array, 0, frames.Count, component, component.GetType(), null);
    }

    // owner: the component whose .razor file these frames come from; null = unknown, so unnamed.
    void Write(TextWriter o, RenderTreeFrame[] f, int i, int end, IComponent component, Type owner, string selected)
    {
        while (i < end)
        {
            switch (f[i].FrameType)
            {
                case RenderTreeFrameType.Element:
                    Element(o, f, i, component, owner, selected);
                    i += f[i].ElementSubtreeLength;
                    break;
                case RenderTreeFrameType.Component:
                    RenderChildComponent(o, ref f[i]);
                    i += f[i].ComponentSubtreeLength;
                    break;
                case RenderTreeFrameType.Region:
                    // Child content: written in the file of whoever passed it in.
                    var from = Names.Of(owner).GetValueOrDefault(f[i].Sequence)?.FirstOrDefault()?.TrimEnd('(', ')');
                    var inner = owner == null || !owner.IsInstanceOfType(component) ? null : Names.OwnerOf(component, from);
                    Write(o, f, i + 1, i + f[i].RegionSubtreeLength, component, inner, selected);
                    i += f[i].RegionSubtreeLength;
                    break;
                case RenderTreeFrameType.Text:
                    Html.Encode(o, f[i++].TextContent ?? "");
                    break;
                case RenderTreeFrameType.Markup:
                    o.Write(f[i++].MarkupContent);
                    break;
                default:
                    i++;
                    break;
            }
        }
    }

    void Element(TextWriter o, RenderTreeFrame[] f, int at, IComponent component, Type owner, string selected)
    {
        string tag = f[at].ElementName;
        int end = at + f[at].ElementSubtreeLength, i = at + 1;
        bool textarea = tag.Equals("textarea", StringComparison.OrdinalIgnoreCase), select = tag.Equals("select", StringComparison.OrdinalIgnoreCase);
        string value = null;
        o.Write('<');
        o.Write(tag);
        for (; i < end && f[i].FrameType == RenderTreeFrameType.Attribute; i++)
        {
            string name = f[i].AttributeName;
            object v = f[i].AttributeValue;
            if (f[i].AttributeEventHandlerId > 0 || v is null or false or Delegate or EventCallback) continue;
            if (name.Equals("value", StringComparison.OrdinalIgnoreCase)) { value = v as string; if (textarea || select) continue; }
            o.Write(' ');
            o.Write(name);
            if (v is true) continue;
            o.Write("=\"");
            Html.Encode(o, v.ToString());
            o.Write('"');
        }
        if (selected != null && value == selected && tag.Equals("option", StringComparison.OrdinalIgnoreCase)) o.Write(" selected");
        Mark(o, f, at, i, end, owner);
        o.Write('>');
        if (Void.Contains(tag)) return;
        if (textarea && value != null) Html.Encode(o, "\n" + value);
        else Write(o, f, i, end, component, owner, select ? value : selected);
        o.Write("</");
        o.Write(tag);
        o.Write('>');
    }

    // The element's own text or value first, then what a click does, then its other attributes.
    static void Mark(TextWriter o, RenderTreeFrame[] f, int at, int children, int end, Type owner)
    {
        var names = Names.Of(owner);
        if (names.Count == 0) return;
        List<string> shows = new(), does = new(), other = new();
        for (int i = at + 1; i < children; i++)
        {
            if (!names.TryGetValue(f[i].Sequence, out var n)) continue;
            string a = f[i].AttributeName;
            if (a is "value" or "checked") shows.AddRange(n);
            else if (a.StartsWith("on")) does.AddRange(n.Select(x => a + ": " + x));
            else other.AddRange(n.Select(x => a + ": " + x));
        }
        for (int i = children; i < end;)
        {
            if (f[i].FrameType is RenderTreeFrameType.Text or RenderTreeFrameType.Markup && names.TryGetValue(f[i].Sequence, out var n)) shows.AddRange(n);
            i += f[i].FrameType switch
            {
                RenderTreeFrameType.Element => f[i].ElementSubtreeLength,
                RenderTreeFrameType.Component => f[i].ComponentSubtreeLength,
                RenderTreeFrameType.Region => f[i].RegionSubtreeLength,
                _ => 1,
            };
        }
        // A bound input's onchange only sets the variable it shows.
        if (shows.Count > 0) does.RemoveAll(d => d.StartsWith("onchange: ") || d.StartsWith("oninput: "));
        var first = shows.Count > 0 ? shows : does.Count > 0 ? does : other;
        if (first.Count == 0) return;
        o.Write(" data-vsm=\"");
        Html.Encode(o, JsonSerializer.Serialize(new { v = first.Distinct(), all = shows.Concat(does).Concat(other).Distinct(), file = owner.Name.Split('`')[0] + ".razor" }));
        o.Write('"');
    }
}
