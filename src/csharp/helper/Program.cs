// REKIH's C# helper. Runs as long as an editor needs it:
//   dotnet RekihCSharp.dll <roslyn dir> <solution, project or single .cs file>
// and talks JSON, one message per line: { id, method, ... } in, { id, result } or { id, error } out.
// { method: "text", file, text } sets what the editor holds for a file (null: use the disk again),
// { method: "cancel", target } drops a request. It never writes a file: a rename or a format comes
// back as edits, and REKIH shows and applies them.
using System.Collections.Concurrent;
using System.Runtime.CompilerServices;
using System.Runtime.Loader;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

static class Program
{
    static async Task<int> Main(string[] args)
    {
        if (args.Length < 2) { Console.Error.WriteLine("usage: RekihCSharp <roslyn dir> <target>"); return 2; }
        var dir = args[0];
        // Roslyn stays in the SDK's folder; find its assemblies there.
        AssemblyLoadContext.Default.Resolving += (ctx, name) =>
        {
            var path = Path.Combine(dir, name.Name + ".dll");
            return File.Exists(path) ? ctx.LoadFromAssemblyPath(path) : null;
        };
        return await Run(args[1]);
    }

    [MethodImpl(MethodImplOptions.NoInlining)] // so Roslyn's types load after the hook above
    static async Task<int> Run(string target)
    {
        var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
        Console.SetOut(Console.Error); // stdout is only for answers
        var gate = new object();
        void Send(object o) { var s = JsonSerializer.Serialize(o, Json); lock (gate) output.WriteLine(s); }

        var code = new CodeBase(target, state => Send(new { @event = "state", state }));
        code.Load();
        var running = new ConcurrentDictionary<int, CancellationTokenSource>();

        string line;
        while ((line = await input.ReadLineAsync()) != null)
        {
            JsonObject msg;
            try { msg = JsonNode.Parse(line)!.AsObject(); } catch { continue; }
            var method = (string)msg["method"];
            if (method == "text") { code.SetText((string)msg["file"], (string)msg["text"]); continue; }
            if (method == "cancel") { if (running.TryGetValue((int)msg["target"], out var c)) c.Cancel(); continue; }
            var id = (int)msg["id"];
            var cts = running[id] = new CancellationTokenSource();
            _ = Task.Run(async () =>
            {
                try { Send(new { id, result = await Features.Answer(code, method, msg, cts.Token) }); }
                catch (OperationCanceledException) { Send(new { id, cancelled = true }); }
                catch (UserError e) { Send(new { id, error = e.Message }); }
                catch (Exception e) { Send(new { id, error = e.Message, detail = e.ToString() }); }
                finally { running.TryRemove(id, out _); }
            });
        }
        return 0; // REKIH closed
    }

    static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
        Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };
}

// Something to tell the person, not a fault.
class UserError(string message) : Exception(message);
