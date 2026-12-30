// Quick fixes (Ctrl+.): the fixes Roslyn itself has for the compiler errors at the cursor, such as
// adding a missing using, implementing an interface or generating a method.
using System.Collections.Immutable;
using System.Reflection;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CodeActions;
using Microsoft.CodeAnalysis.CodeFixes;
using Microsoft.CodeAnalysis.Text;

static class Actions
{
    static readonly Lazy<List<CodeFixProvider>> providers = new(() =>
    {
        var list = new List<CodeFixProvider>();
        foreach (var name in new[] { "Microsoft.CodeAnalysis.CSharp.Features", "Microsoft.CodeAnalysis.Features" })
        {
            Type[] types;
            try { types = Assembly.Load(name).GetTypes(); } catch (ReflectionTypeLoadException e) { types = e.Types; } catch { continue; }
            foreach (var t in types)
            {
                if (t == null || t.IsAbstract || !typeof(CodeFixProvider).IsAssignableFrom(t)) continue;
                var a = t.GetCustomAttribute<ExportCodeFixProviderAttribute>();
                if (a == null || !a.Languages.Contains(LanguageNames.CSharp)) continue;
                try { list.Add((CodeFixProvider)Activator.CreateInstance(t, nonPublic: true)); } catch { /* needs services we do not have */ }
            }
        }
        return list;
    });

    static async Task<List<CodeAction>> All(Document doc, int pos, CancellationToken stop)
    {
        var text = await doc.GetTextAsync(stop);
        var line = text.Lines.GetLineFromPosition(pos).Span;
        var model = await doc.GetSemanticModelAsync(stop);
        var here = model.GetDiagnostics(cancellationToken: stop).Where(d => d.Location.SourceSpan.IntersectsWith(line))
            .OrderBy(d => !d.Location.SourceSpan.IntersectsWith(new TextSpan(pos, 0))).ThenBy(d => d.Severity == DiagnosticSeverity.Error ? 0 : 1).ToList();
        var found = new List<CodeAction>();
        void Add(CodeAction a)
        {
            if (!a.NestedActions.IsDefaultOrEmpty) { foreach (var n in a.NestedActions) Add(n); return; }
            if (!found.Any(f => f.Title == a.Title)) found.Add(a);
        }
        foreach (var same in here.GroupBy(d => (d.Id, d.Location.SourceSpan)))
            foreach (var p in providers.Value)
            {
                stop.ThrowIfCancellationRequested();
                try
                {
                    if (!p.FixableDiagnosticIds.Contains(same.Key.Id)) continue;
                    await p.RegisterCodeFixesAsync(new CodeFixContext(doc, same.First(), (a, _) => Add(a), stop));
                }
                catch (OperationCanceledException) { throw; }
                catch { /* this fix does not work here */ }
            }
        return found.OrderBy(a => a.Title.StartsWith("using ") ? 0 : 1).ToList(); // the usual one first
    }

    public static async Task<object> List(CodeBase code, Solution sol, Document doc, int pos, CancellationToken stop)
    {
        if (doc is SourceGeneratedDocument) return Array.Empty<string>();
        return (await All(doc, pos, stop)).Select(a => a.Title).Take(30).ToList();
    }

    // The edits one fix makes, in the same form as a rename's.
    public static async Task<object> Run(CodeBase code, Solution sol, Document doc, int pos, string title, CancellationToken stop)
    {
        var action = (await All(doc, pos, stop)).FirstOrDefault(a => a.Title == title) ?? throw new UserError("That fix no longer applies.");
        var ops = await action.GetOperationsAsync(stop);
        var next = ops.OfType<ApplyChangesOperation>().FirstOrDefault()?.ChangedSolution ?? throw new UserError("That fix needs more than a change of text.");
        var files = new List<object>();
        foreach (var p in next.GetChanges(sol).GetProjectChanges())
        {
            if (p.GetAddedDocuments().Any() || p.GetRemovedDocuments().Any()) throw new UserError("That fix adds or removes files, which REKIH does not do yet.");
            foreach (var id in p.GetChangedDocuments())
            {
                var before = sol.GetDocument(id);
                if (before?.FilePath == null) continue;
                var text = await before.GetTextAsync(stop);
                files.Add(new { file = before.FilePath, edits = (await next.GetDocument(id).GetTextChangesAsync(before, stop)).Select(c => Features.ToEdit(text, c)).ToList() });
            }
        }
        return new { files };
    }
}
