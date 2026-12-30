// What the editor asks for: rename, definitions, references, errors, symbols, completions, hover,
// parameter hints, formatting. Lines and columns start at 1, as in the editor.
// Positions in a .razor file are looked up in the C# that Razor generates from it (its #line marks
// say which character came from where), and answers in generated C# are turned back the same way.
using System.Collections.Immutable;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.Completion;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.FindSymbols;
using Microsoft.CodeAnalysis.Formatting;
using Microsoft.CodeAnalysis.QuickInfo;
using Microsoft.CodeAnalysis.Rename;
using Microsoft.CodeAnalysis.Text;

record Edit(int Line, int Col, int EndLine, int EndCol, string OldText, string NewText);
record Place(string File, int Line, int Col, int EndLine, int EndCol, string Text = null, string Kind = null);

static class Features
{
    public static async Task<object> Answer(CodeBase code, string method, JsonObject q, CancellationToken stop)
    {
        string file = (string)q["file"];
        int line = (int?)q["line"] ?? 1, col = (int?)q["col"] ?? 1;
        if (method == "state") { await code.Now(); return code.State(); }
        var sol = await code.Now(exact: method is "rename" or "prepareRename");
        stop.ThrowIfCancellationRequested();
        switch (method)
        {
            case "diagnostics": return await Diagnostics(code, sol, stop);
            case "find": return await Find(sol, (string)q["query"], stop);
            case "symbols": return await Outline(code, sol, file, stop);
        }
        var at = await Locate(code, sol, file, line, col, stop);
        if (at.Doc == null)
        {
            if (method is "hover" or "completion" or "signature" or "format") return null;
            throw new UserError(file.EndsWith(".razor", StringComparison.OrdinalIgnoreCase) ? "There is no C# name at the cursor." : "This file is not part of the loaded C# project.");
        }
        async Task<int> End() => q["endLine"] == null ? -1 : Offset(await at.Doc.GetTextAsync(stop), (int)q["endLine"], (int?)q["endCol"] ?? 1);
        return method switch
        {
            "definition" => await Definition(sol, at, stop),
            "implementations" => await Implementations(sol, at, stop),
            "references" => await References(sol, at, stop),
            "prepareRename" => await PrepareRename(sol, at, stop),
            "rename" => await Rename(code, sol, at, (string)q["name"], stop),
            "completion" => await Complete(at, (string)q["trigger"], stop),
            "completionDetail" => await CompletionDetail(at, (int)q["item"], stop),
            "hover" => await Hover(at, stop),
            "signature" => await Signature(at, stop),
            "format" => await Format(at.Doc, stop),
            "usings" => await Usings(at.Doc, stop),
            "actions" => await Actions.List(code, sol, at.Doc, at.Pos, await End(), stop),
            "action" => await Actions.Run(code, sol, at.Doc, at.Pos, await End(), (string)q["title"], stop),
            _ => throw new UserError("Unknown request " + method),
        };
    }

    // ---------- places ----------

    public record struct Spot(Document Doc, int Pos, bool Razor);

    static async Task<Spot> Locate(CodeBase code, Solution sol, string file, int line, int col, CancellationToken stop)
    {
        var ids = code.Ids(file);
        var doc = ids.Select(sol.GetDocument).FirstOrDefault(d => d != null);
        if (doc != null) return new(doc, Offset(await doc.GetTextAsync(stop), line, col), false);
        var extra = ids.Select(sol.GetAdditionalDocument).FirstOrDefault(d => d != null);
        if (extra == null) return default;
        // .razor: the generated C# that has this character in one of its #line spans.
        foreach (var gen in await GeneratedFrom(extra, stop))
        {
            var tree = await gen.GetSyntaxTreeAsync(stop);
            var text = await gen.GetTextAsync(stop);
            var want = new LinePosition(line - 1, col - 1);
            foreach (var m in tree.GetLineMappings(stop))
            {
                if (m.IsHidden || !m.MappedSpan.HasMappedPath || !Same(m.MappedSpan.Path, extra.FilePath)) continue;
                if (want < m.MappedSpan.StartLinePosition || want > m.MappedSpan.EndLinePosition) continue;
                var from = text.Lines.GetPosition(m.Span.Start) + (m.CharacterOffset ?? 0);
                var start = m.MappedSpan.StartLinePosition;
                // Walk the same text: the mapped characters are copied one for one.
                int pos = want.Line == start.Line ? from + (want.Character - start.Character)
                    : text.Lines[Math.Min(text.Lines.Count - 1, text.Lines.GetLineFromPosition(from).LineNumber + want.Line - start.Line)].Start + want.Character;
                if (pos <= text.Length) return new(gen, pos, true);
            }
        }
        return default;
    }

    static async Task<IEnumerable<Document>> GeneratedFrom(TextDocument razor, CancellationToken stop)
    {
        var all = await razor.Project.GetSourceGeneratedDocumentsAsync(stop);
        var stem = Path.GetFileName(razor.FilePath).Replace('.', '_');
        return all.Where(d => (d.HintName ?? "").Replace('.', '_').Contains(stem, StringComparison.OrdinalIgnoreCase))
            .OrderBy(d => d.HintName.Length);
    }

    static bool Same(string a, string b) => string.Equals(Path.GetFullPath(a), Path.GetFullPath(b), StringComparison.OrdinalIgnoreCase);

    static int Offset(SourceText text, int line, int col)
    {
        var l = text.Lines[Math.Clamp(line - 1, 0, text.Lines.Count - 1)];
        return Math.Min(l.Start + Math.Max(0, col - 1), l.End);
    }

    static Place At(Solution sol, Location loc, string kind = null)
    {
        if (!loc.IsInSource) return null;
        var span = loc.GetMappedLineSpan();
        var path = span.Path;
        if (string.IsNullOrEmpty(path) || !Path.IsPathRooted(path) || !File.Exists(path)) return null; // generated only
        SourceText text = null;
        if (!span.HasMappedPath) loc.SourceTree.TryGetText(out text);
        else
        {
            var id = sol.GetDocumentIdsWithFilePath(path).FirstOrDefault();
            if (id != null) (sol.GetAdditionalDocument(id) ?? (TextDocument)sol.GetDocument(id))?.TryGetText(out text);
            if (text == null) try { text = SourceText.From(File.ReadAllText(path)); } catch { }
        }
        int n = span.StartLinePosition.Line;
        var shown = text != null && n < text.Lines.Count ? text.Lines[n].ToString() : null;
        return new(Path.GetFullPath(path), n + 1, span.StartLinePosition.Character + 1, span.EndLinePosition.Line + 1, span.EndLinePosition.Character + 1,
            shown is { Length: > 400 } ? shown[..400] : shown, kind);
    }

    // ---------- names ----------

    static async Task<ISymbol> SymbolAt(Solution sol, Spot at, CancellationToken stop)
    {
        var s = await SymbolFinder.FindSymbolAtPositionAsync(at.Doc, at.Pos, stop);
        if (s == null) return null;
        s = s switch { IAliasSymbol => s, IMethodSymbol { ReducedFrom: { } full } => full, _ => s };
        return await SymbolFinder.FindSourceDefinitionAsync(s, sol, stop) ?? s;
    }

    static string Describe(ISymbol s) => s.ToDisplayString(SymbolDisplayFormat.CSharpErrorMessageFormat);

    static async Task<object> Definition(Solution sol, Spot at, CancellationToken stop)
    {
        var s = await SymbolAt(sol, at, stop);
        if (s == null) return new { places = Array.Empty<Place>() };
        var places = s.Locations.Select(l => At(sol, l)).Where(p => p != null).Distinct().ToList();
        if (places.Count == 0 && s.IsImplicitlyDeclared && s.ContainingType != null) places = s.ContainingType.Locations.Select(l => At(sol, l)).Where(p => p != null).ToList();
        // A type written across several files (a form and its designer file): the hand-written part first.
        places = places.OrderBy(p => Regex.IsMatch(p.File, @"\.(Designer|g)\.cs$", RegexOptions.IgnoreCase)).ToList();
        return new { name = Describe(s), places, outside = places.Count == 0 ? s.ContainingAssembly?.Name ?? "another library" : null };
    }

    static async Task<object> Implementations(Solution sol, Spot at, CancellationToken stop)
    {
        var s = await SymbolAt(sol, at, stop);
        if (s == null) return new { places = Array.Empty<Place>() };
        var found = new List<ISymbol>(await SymbolFinder.FindImplementationsAsync(s, sol, cancellationToken: stop));
        if (s is INamedTypeSymbol { TypeKind: TypeKind.Class } type) found.AddRange(await SymbolFinder.FindDerivedClassesAsync(type, sol, cancellationToken: stop));
        else found.AddRange(await SymbolFinder.FindOverridesAsync(s, sol, cancellationToken: stop));
        return new { name = Describe(s), places = found.SelectMany(f => f.Locations).Select(l => At(sol, l)).Where(p => p != null).Distinct().ToList() };
    }

    static async Task<object> References(Solution sol, Spot at, CancellationToken stop)
    {
        var s = await SymbolAt(sol, at, stop) ?? throw new UserError("There is no C# name at the cursor.");
        var places = new List<Place>();
        foreach (var r in await SymbolFinder.FindReferencesAsync(s, sol, stop))
        {
            if (r.Definition is not IMethodSymbol { AssociatedSymbol: not null }) // a property's own get and set
                places.AddRange(r.Definition.Locations.Select(l => At(sol, l, "definition")));
            places.AddRange(r.Locations.Where(l => !l.IsImplicit).Select(l => At(sol, l.Location)));
        }
        return new
        {
            name = Describe(s),
            places = places.Where(p => p != null).GroupBy(p => (p.File, p.Line, p.Col)).Select(g => g.First(p => p.Kind != null || g.All(x => x.Kind == null)))
                .OrderBy(p => p.File, StringComparer.OrdinalIgnoreCase).ThenBy(p => p.Line).ThenBy(p => p.Col).ToList(),
        };
    }

    // ---------- rename ----------

    static async Task<ISymbol> Renamable(Solution sol, Spot at, CancellationToken stop)
    {
        var s = await SymbolAt(sol, at, stop) ?? throw new UserError("Put the cursor on a name to rename it.");
        if (s is IMethodSymbol { MethodKind: MethodKind.Constructor or MethodKind.StaticConstructor or MethodKind.Destructor } c) s = c.ContainingType;
        if (s is IMethodSymbol { AssociatedSymbol: { } owner }) s = owner; // a property's get or set
        if (s is INamespaceSymbol { IsGlobalNamespace: true }) throw new UserError("Put the cursor on a name to rename it.");
        if (s is IMethodSymbol { MethodKind: MethodKind.UserDefinedOperator or MethodKind.Conversion }) throw new UserError("An operator has no name to change.");
        if (s is IParameterSymbol { IsThis: true } or IDynamicTypeSymbol or IArrayTypeSymbol) throw new UserError("Put the cursor on a name to rename it.");
        if (!s.Locations.Any(l => l.IsInSource)) throw new UserError($"{s.Name} comes from {s.ContainingAssembly?.Name ?? "a library"}, not from this project, so it cannot be renamed.");
        if (s.IsImplicitlyDeclared && s is not INamespaceSymbol) throw new UserError($"{s.Name} is made by the compiler, so it cannot be renamed.");
        if (s is INamedTypeSymbol && s.Locations.All(l => At(sol, l) == null))
            throw new UserError($"{s.Name} is named after its .razor file. Rename the file instead.");
        // An override or an implementation of something from a library keeps the library's name.
        for (var m = s; m != null; m = m switch { IMethodSymbol x => x.OverriddenMethod, IPropertySymbol x => x.OverriddenProperty, IEventSymbol x => x.OverriddenEvent, _ => null })
            if (!m.Locations.Any(l => l.IsInSource)) throw new UserError($"{s.Name} overrides {Describe(m)} from {m.ContainingAssembly?.Name}, so it has to keep that name.");
        if (s.ContainingType != null && s is IMethodSymbol or IPropertySymbol or IEventSymbol)
            foreach (var i in s.ContainingType.AllInterfaces)
                foreach (var m in i.GetMembers())
                    if (!m.Locations.Any(l => l.IsInSource) && SymbolEqualityComparer.Default.Equals(s.ContainingType.FindImplementationForInterfaceMember(m), s))
                        throw new UserError($"{s.Name} implements {Describe(m)} from {m.ContainingAssembly?.Name}, so it has to keep that name.");
        return s;
    }

    static async Task<object> PrepareRename(Solution sol, Spot at, CancellationToken stop)
    {
        var s = await Renamable(sol, at, stop);
        return new { name = s.Name, what = Describe(s), kind = s.Kind.ToString().ToLowerInvariant() };
    }

    static async Task<object> Rename(CodeBase code, Solution sol, Spot at, string name, CancellationToken stop)
    {
        var s = await Renamable(sol, at, stop);
        var bare = name.StartsWith('@') ? name[1..] : name;
        if (!SyntaxFacts.IsValidIdentifier(bare) && !(s is INamespaceSymbol && name.Split('.').All(SyntaxFacts.IsValidIdentifier)))
            throw new UserError($"\"{name}\" is not a valid C# name.");
        if (name == bare && SyntaxFacts.GetKeywordKind(name) != SyntaxKind.None) throw new UserError($"\"{name}\" is a C# keyword.");
        if (name == s.Name) throw new UserError("That is already its name.");

        var renamed = await Renamer.RenameSymbolAsync(sol, s, new SymbolRenameOptions(), name, stop);
        var edits = new Dictionary<string, List<Edit>>(StringComparer.OrdinalIgnoreCase);
        void Add(string file, Edit e)
        {
            if (!edits.TryGetValue(file, out var list)) edits[file] = list = new();
            if (!list.Contains(e)) list.Add(e);
        }
        foreach (var p in renamed.GetChanges(sol).GetProjectChanges())
            foreach (var id in p.GetChangedDocuments())
            {
                var before = sol.GetDocument(id);
                if (before?.FilePath == null || !File.Exists(before.FilePath)) continue;
                var text = await before.GetTextAsync(stop);
                foreach (var c in await renamed.GetDocument(id).GetTextChangesAsync(before, stop)) Add(before.FilePath, ToEdit(text, c));
            }

        // Uses inside .razor files: the generated C# has them, and its marks say where they came from.
        var missed = 0;
        foreach (var r in await SymbolFinder.FindReferencesAsync(s, sol, stop))
            foreach (var l in r.Locations.Select(l => l.Location).Concat(r.Definition.Locations.Where(l => l.IsInSource)))
            {
                var doc = sol.GetDocument(l.SourceTree);
                if (doc is not SourceGeneratedDocument) continue;
                var place = At(sol, l);
                var old = (await l.SourceTree.GetTextAsync(stop)).ToString(l.SourceSpan);
                if (old.TrimStart('@') != s.Name && old != s.Name) continue; // `var`, `this`...
                if (place == null) { missed++; continue; }
                var extra = code.Ids(place.File).Select(sol.GetAdditionalDocument).FirstOrDefault(d => d != null);
                if (extra == null) { missed++; continue; }
                var text = await extra.GetTextAsync(stop);
                var start = Offset(text, place.Line, place.Col);
                if (start + old.Length > text.Length || text.ToString(new TextSpan(start, old.Length)) != old) { missed++; continue; }
                Add(place.File, new(place.Line, place.Col, place.Line, place.Col + old.Length, old, name));
            }
        if (edits.Count == 0) throw new UserError("Nothing to change.");

        // New compile errors the rename would bring (a clash with another name) are worth knowing first.
        var after = sol;
        foreach (var (file, list) in edits)
            foreach (var id in code.Ids(file))
            {
                var doc = (TextDocument)after.GetDocument(id) ?? after.GetAdditionalDocument(id);
                if (doc == null) continue;
                var text = await doc.GetTextAsync(stop);
                var next = text.WithChanges(list.Select(e => new TextChange(TextSpan.FromBounds(Offset(text, e.Line, e.Col), Offset(text, e.EndLine, e.EndCol)), e.NewText)).OrderBy(c => c.Span.Start));
                after = after.GetDocument(id) != null ? after.WithDocumentText(id, next) : after.WithAdditionalDocumentText(id, next);
            }
        var old_ = await Errors(sol, stop);
        var clashes = (await Errors(after, stop)).Where(e => !old_.Any(o => o.Id == e.Id && o.File == e.File && o.Text.Replace(s.Name, name) == e.Text.Replace(s.Name, name)))
            .Take(20).Select(e => new { file = e.File, line = e.Line, message = $"{e.Id}: {e.Text}" }).ToList();

        // A type in a file of the same name: offer to rename the file too, unless others go with it.
        object fileRename = null;
        if (s is INamedTypeSymbol type && type.DeclaringSyntaxReferences.Length == 1 && type.ContainingType == null)
        {
            var f = type.Locations.FirstOrDefault(l => l.IsInSource)?.SourceTree.FilePath;
            if (f != null && Path.GetFileName(f) == s.Name + ".cs" && !code.Loose && !File.Exists(Path.ChangeExtension(f, ".resx")))
            {
                var to = Path.Combine(Path.GetDirectoryName(f), bare + ".cs");
                if (!File.Exists(to) || Same(f, to)) fileRename = new { from = f, to };
            }
        }
        return new
        {
            from = s.Name, to = name, what = Describe(s), clashes, missed, fileRename,
            files = edits.OrderBy(e => e.Key, StringComparer.OrdinalIgnoreCase).Select(e => new { file = e.Key, edits = e.Value.OrderBy(x => x.Line).ThenBy(x => x.Col).ToList() }).ToList(),
        };
    }

    public static Edit ToEdit(SourceText text, TextChange c)
    {
        var span = text.Lines.GetLinePositionSpan(c.Span);
        return new(span.Start.Line + 1, span.Start.Character + 1, span.End.Line + 1, span.End.Character + 1, text.ToString(c.Span), c.NewText);
    }

    // ---------- errors and warnings ----------

    record Problem(string Severity, string Id, string Text, string File, int Line, int Col, int EndLine, int EndCol, string Project);

    // Answers are kept per compilation: asking again without an edit costs nothing.
    static readonly ConditionalWeakTable<Compilation, List<Problem>> known = new();

    static async Task<List<Problem>> Check(Project p, CancellationToken stop)
    {
        var c = await p.GetCompilationAsync(stop);
        if (c == null) return [];
        if (known.TryGetValue(c, out var had)) return had;
        var list = new List<Problem>();
        foreach (var d in c.GetDiagnostics(stop))
        {
            if (d.Severity < DiagnosticSeverity.Warning || d.IsSuppressed) continue;
            var name = Regex.Replace(p.Name, @"\(.*\)$", "");
            if (!d.Location.IsInSource) { list.Add(new(Level(d), d.Id, d.GetMessage(), null, 1, 1, 1, 1, name)); continue; }
            var at = d.Location.GetMappedLineSpan();
            var shown = !string.IsNullOrEmpty(at.Path) && Path.IsPathRooted(at.Path) && File.Exists(at.Path);
            if (!shown && d.Severity < DiagnosticSeverity.Error) continue; // a warning in generated code
            list.Add(new(Level(d), d.Id, d.GetMessage(), shown ? Path.GetFullPath(at.Path) : null, at.StartLinePosition.Line + 1, at.StartLinePosition.Character + 1,
                at.EndLinePosition.Line + 1, at.EndLinePosition.Character + 1, name));
        }
        known.AddOrUpdate(c, list);
        return list;
    }

    static string Level(Diagnostic d) => d.Severity == DiagnosticSeverity.Error ? "error" : "warning";

    static async Task<List<Problem>> Errors(Solution sol, CancellationToken stop)
    {
        var all = new List<Problem>();
        foreach (var p in sol.Projects) all.AddRange((await Check(p, stop)).Where(x => x.Severity == "error"));
        return all;
    }

    static async Task<object> Diagnostics(CodeBase code, Solution sol, CancellationToken stop)
    {
        // Without its packages restored every type is unknown: say that instead of thousands of errors.
        if (code.NeedsRestore) return new { needsRestore = true, items = Array.Empty<Problem>() };
        var all = new List<Problem>();
        foreach (var p in sol.Projects) { stop.ThrowIfCancellationRequested(); all.AddRange(await Check(p, stop)); }
        var items = all.Distinct().OrderBy(x => x.Severity).ThenBy(x => x.File, StringComparer.OrdinalIgnoreCase).ThenBy(x => x.Line).ThenBy(x => x.Col).ToList();
        return new { items = items.Take(1000), more = Math.Max(0, items.Count - 1000), errors = items.Count(x => x.Severity == "error"), warnings = items.Count(x => x.Severity == "warning") };
    }

    // ---------- symbols ----------

    static async Task<object> Outline(CodeBase code, Solution sol, string file, CancellationToken stop)
    {
        var doc = code.Ids(file).Select(sol.GetDocument).FirstOrDefault(d => d != null);
        if (doc == null) return Array.Empty<object>();
        var root = await doc.GetSyntaxRootAsync(stop);
        var text = await doc.GetTextAsync(stop);
        object Item(SyntaxNode n, string name, string kind, TextSpan id, IEnumerable<object> kids = null)
        {
            var a = text.Lines.GetLinePositionSpan(n.Span); var b = text.Lines.GetLinePositionSpan(id);
            return new
            {
                name, kind, line = a.Start.Line + 1, col = a.Start.Character + 1, endLine = a.End.Line + 1, endCol = a.End.Character + 1,
                at = new { line = b.Start.Line + 1, col = b.Start.Character + 1, endLine = b.End.Line + 1, endCol = b.End.Character + 1 }, kids = kids?.ToList(),
            };
        }
        string Params(ParameterListSyntax p) => "(" + string.Join(", ", p?.Parameters.Select(x => x.Type?.ToString() ?? x.Identifier.Text) ?? []) + ")";
        IEnumerable<object> Members(IEnumerable<SyntaxNode> nodes)
        {
            foreach (var n in nodes)
                switch (n)
                {
                    case BaseNamespaceDeclarationSyntax x: yield return Item(x, x.Name.ToString(), "namespace", x.Name.Span, Members(x.Members)); break;
                    case EnumDeclarationSyntax x: yield return Item(x, x.Identifier.Text, "enum", x.Identifier.Span, x.Members.Select(m => Item(m, m.Identifier.Text, "enummember", m.Identifier.Span))); break;
                    case TypeDeclarationSyntax x: yield return Item(x, x.Identifier.Text + x.TypeParameterList, x is InterfaceDeclarationSyntax ? "interface" : x is StructDeclarationSyntax ? "struct" : "class", x.Identifier.Span, Members(x.Members)); break;
                    case DelegateDeclarationSyntax x: yield return Item(x, x.Identifier.Text, "class", x.Identifier.Span); break;
                    case MethodDeclarationSyntax x: yield return Item(x, x.Identifier.Text + x.TypeParameterList + Params(x.ParameterList), "method", x.Identifier.Span); break;
                    case ConstructorDeclarationSyntax x: yield return Item(x, x.Identifier.Text + Params(x.ParameterList), "constructor", x.Identifier.Span); break;
                    case PropertyDeclarationSyntax x: yield return Item(x, x.Identifier.Text, "property", x.Identifier.Span); break;
                    case IndexerDeclarationSyntax x: yield return Item(x, "this[]", "property", x.ThisKeyword.Span); break;
                    case EventDeclarationSyntax x: yield return Item(x, x.Identifier.Text, "event", x.Identifier.Span); break;
                    case OperatorDeclarationSyntax x: yield return Item(x, "operator " + x.OperatorToken.Text, "method", x.OperatorToken.Span); break;
                    case BaseFieldDeclarationSyntax x:
                        foreach (var v in x.Declaration.Variables) yield return Item(x.Declaration.Variables.Count == 1 ? x : v, v.Identifier.Text, x is EventFieldDeclarationSyntax ? "event" : x.Modifiers.Any(SyntaxKind.ConstKeyword) ? "constant" : "field", v.Identifier.Span);
                        break;
                    case GlobalStatementSyntax { Statement: LocalFunctionStatementSyntax x }: yield return Item(x, x.Identifier.Text + Params(x.ParameterList), "method", x.Identifier.Span); break;
                }
        }
        return Members(((CompilationUnitSyntax)root).Members).ToList();
    }

    static async Task<object> Find(Solution sol, string query, CancellationToken stop)
    {
        if (string.IsNullOrWhiteSpace(query)) return Array.Empty<object>();
        var found = new List<ISymbol>();
        foreach (var p in sol.Projects) found.AddRange(await SymbolFinder.FindSourceDeclarationsWithPatternAsync(p, query, SymbolFilter.TypeAndMember, stop));
        return found.SelectMany(s => s.Locations.Take(2).Select(l => (s, at: At(sol, l)))).Where(x => x.at != null)
            .DistinctBy(x => (x.at.File, x.at.Line, x.at.Col)).OrderBy(x => !x.s.Name.StartsWith(query, StringComparison.OrdinalIgnoreCase)).ThenBy(x => x.s.Name.Length).Take(100)
            .Select(x => new { name = x.s.Name, kind = Kind(x.s), inside = x.s.ContainingType?.Name ?? x.s.ContainingNamespace?.ToString(), place = x.at }).ToList();
    }

    static string Kind(ISymbol s) => s switch
    {
        INamedTypeSymbol t => t.TypeKind.ToString().ToLowerInvariant(),
        IMethodSymbol { MethodKind: MethodKind.Constructor } => "constructor",
        _ => s.Kind.ToString().ToLowerInvariant(),
    };

    // ---------- completions ----------

    static (Document Doc, CompletionList List) last; // for the details of the item in view

    static async Task<object> Complete(Spot at, string trigger, CancellationToken stop)
    {
        var svc = CompletionService.GetService(at.Doc);
        var text = await at.Doc.GetTextAsync(stop);
        var how = trigger is { Length: 1 } ? CompletionTrigger.CreateInsertionTrigger(trigger[0]) : CompletionTrigger.Invoke;
        if (trigger is { Length: 1 } && !svc.ShouldTriggerCompletion(text, at.Pos, how)) return null;
        var list = await svc.GetCompletionsAsync(at.Doc, at.Pos, how, cancellationToken: stop);
        if (list == null || list.ItemsList.Count == 0) return null;
        last = (at.Doc, list);
        var typed = text.ToString(TextSpan.FromBounds(list.Span.Start, Math.Max(list.Span.Start, at.Pos)));
        var items = new List<object>();
        int complex = 0;
        bool more = false, member = list.Span.Start > 0 && text[list.Span.Start - 1] == '.';
        for (int i = 0; i < list.ItemsList.Count; i++)
        {
            var it = list.ItemsList[i];
            if (typed.Length > 0 && !Loosely(typed, it.FilterText)) continue;
            if (member && it.Tags.Contains("Snippet")) continue; // `x.for`: in the way of the members
            if (items.Count >= 1500) { more = true; break; }
            string insert = it.Properties.TryGetValue("InsertionText", out var t) ? t : it.DisplayText;
            Edit edit = null; int? caret = null;
            if (it.IsComplexTextEdit && complex++ < 60)
            {
                var change = await svc.GetChangeAsync(at.Doc, it, cancellationToken: stop);
                insert = change.TextChange.NewText;
                if (!at.Razor && change.TextChange.Span != list.Span) edit = ToEdit(text, change.TextChange);
                if (change.NewPosition is { } np && np >= change.TextChange.Span.Start && np <= change.TextChange.Span.Start + insert.Length) caret = np - change.TextChange.Span.Start;
            }
            items.Add(new
            {
                i, label = it.DisplayTextPrefix + it.DisplayText + it.DisplayTextSuffix, detail = Empty(it.InlineDescription), kind = it.Tags.FirstOrDefault()?.ToLowerInvariant(),
                insert = insert == it.DisplayText ? null : insert, sort = it.SortText, filter = it.FilterText == it.DisplayText ? null : it.FilterText, edit, caret,
                preselect = it.Rules.MatchPriority > 0 ? true : (bool?)null,
            });
        }
        return new { items, more, back = at.Pos - list.Span.Start, ahead = list.Span.End - at.Pos };
    }

    static string Empty(string s) => string.IsNullOrEmpty(s) ? null : s;

    // The typed letters appear in the name in that order (the editor ranks them).
    static bool Loosely(string typed, string name)
    {
        int i = 0;
        foreach (var c in name) if (i < typed.Length && char.ToUpperInvariant(c) == char.ToUpperInvariant(typed[i])) i++;
        return i == typed.Length;
    }

    static async Task<object> CompletionDetail(Spot at, int item, CancellationToken stop)
    {
        var (doc, list) = last;
        if (list == null || item < 0 || item >= list.ItemsList.Count) return null;
        var d = await CompletionService.GetService(doc).GetDescriptionAsync(doc, list.ItemsList[item], stop);
        var lines = (d?.Text ?? "").Split('\n', 2);
        return new { detail = lines[0].Trim(), doc = lines.Length > 1 ? lines[1].Trim() : null };
    }

    // ---------- hover, parameter hints, formatting ----------

    static async Task<object> Hover(Spot at, CancellationToken stop)
    {
        var info = await QuickInfoService.GetService(at.Doc).GetQuickInfoAsync(at.Doc, at.Pos, stop);
        if (info == null) return null;
        var text = await at.Doc.GetTextAsync(stop);
        var span = text.Lines.GetLinePositionSpan(info.Span);
        return new
        {
            parts = info.Sections.Where(s => s.Text.Trim().Length > 0).Select(s => new { code = s.Kind is "Description" or "AnonymousTypes", text = s.Text.Trim() }).ToList(),
            range = at.Razor ? null : new { line = span.Start.Line + 1, col = span.Start.Character + 1, endLine = span.End.Line + 1, endCol = span.End.Character + 1 },
        };
    }

    static async Task<object> Signature(Spot at, CancellationToken stop)
    {
        var root = await at.Doc.GetSyntaxRootAsync(stop);
        var model = await at.Doc.GetSemanticModelAsync(stop);
        SyntaxNode list = null;
        for (var n = root.FindToken(Math.Max(0, at.Pos - 1)).Parent; n != null; n = n.Parent)
        {
            if (n is BaseArgumentListSyntax or AttributeArgumentListSyntax && at.Pos > n.SpanStart && (at.Pos < n.Span.End || n.GetLastToken().IsMissing)) { list = n; break; }
            if (n is StatementSyntax or MemberDeclarationSyntax) break;
        }
        if (list?.Parent == null) return null;
        var call = list.Parent;
        IEnumerable<ISymbol> options = call switch
        {
            InvocationExpressionSyntax x => model.GetMemberGroup(x.Expression, stop) is { Length: > 0 } g ? g
                : model.GetTypeInfo(x.Expression, stop).Type is INamedTypeSymbol { DelegateInvokeMethod: { } d } ? [d] : model.GetSymbolInfo(x, stop).CandidateSymbols,
            BaseObjectCreationExpressionSyntax x => (model.GetTypeInfo(x, stop).Type as INamedTypeSymbol)?.InstanceConstructors,
            ConstructorInitializerSyntax x => (model.GetSymbolInfo(x, stop).Symbol?.ContainingType ?? model.GetSymbolInfo(x, stop).CandidateSymbols.FirstOrDefault()?.ContainingType)?.InstanceConstructors,
            PrimaryConstructorBaseTypeSyntax x => (model.GetTypeInfo(x.Type, stop).Type as INamedTypeSymbol)?.InstanceConstructors,
            AttributeSyntax x => (model.GetTypeInfo(x, stop).Type as INamedTypeSymbol)?.InstanceConstructors,
            ElementAccessExpressionSyntax x => model.GetTypeInfo(x.Expression, stop).Type?.GetMembers().OfType<IPropertySymbol>().Where(p => p.IsIndexer),
            _ => null,
        };
        var found = (options ?? []).Where(o => o != null && model.IsAccessible(at.Pos, o)).ToList();
        if (found.Count == 0) return null;
        var separators = list is AttributeArgumentListSyntax aa ? aa.Arguments.GetSeparators() : ((BaseArgumentListSyntax)list).Arguments.GetSeparators();
        int arg = separators.Count(s => s.SpanStart < at.Pos);
        int given = list is AttributeArgumentListSyntax ab ? ab.Arguments.Count : ((BaseArgumentListSyntax)list).Arguments.Count;
        var picked = model.GetSymbolInfo(call, stop).Symbol;
        ImmutableArray<IParameterSymbol> Ps(ISymbol o) => o is IMethodSymbol m ? m.Parameters : ((IPropertySymbol)o).Parameters;
        bool Fits(ISymbol o) => Ps(o).Length >= Math.Max(given, arg + 1) || Ps(o).LastOrDefault()?.IsParams == true || (given == 0 && Ps(o).Length == 0);
        found = found.OrderBy(o => Ps(o).Length).ToList();
        int active = found.FindIndex(o => SymbolEqualityComparer.Default.Equals(o.OriginalDefinition, picked?.OriginalDefinition) && Fits(o));
        if (active < 0) active = Math.Max(0, found.FindIndex(Fits));
        var short_ = SymbolDisplayFormat.MinimallyQualifiedFormat;
        return new
        {
            active, arg,
            signatures = found.Select(o =>
            {
                var xml = Docs(o);
                var head = o switch
                {
                    IMethodSymbol { MethodKind: MethodKind.Constructor } c => c.ContainingType.ToDisplayString(short_),
                    IMethodSymbol m => m.ReturnType.ToDisplayString(short_) + " " + (m.MethodKind == MethodKind.DelegateInvoke ? "" : m.Name) + (m.TypeArguments.Length > 0 ? "<" + string.Join(", ", m.TypeArguments.Select(t => t.ToDisplayString(short_))) + ">" : ""),
                    _ => ((IPropertySymbol)o).Type.ToDisplayString(short_) + " this",
                };
                return new
                {
                    head, open = o is IPropertySymbol ? "[" : "(", close = o is IPropertySymbol ? "]" : ")", doc = Plain(xml?.Element("summary")),
                    args = Ps(o).Select(p => new { text = p.ToDisplayString(short_), doc = Plain(xml?.Elements("param").FirstOrDefault(e => (string)e.Attribute("name") == p.Name)) }).ToList(),
                    isParams = Ps(o).LastOrDefault()?.IsParams == true,
                };
            }).ToList(),
        };
    }

    static XElement Docs(ISymbol s)
    {
        var xml = s.OriginalDefinition.GetDocumentationCommentXml();
        if (string.IsNullOrWhiteSpace(xml)) return null;
        try { var e = XElement.Parse("<x>" + xml + "</x>"); return e.Element("member") ?? e.Element("doc") ?? e; } catch { return null; }
    }

    static string Plain(XElement e)
    {
        if (e == null) return null;
        var sb = new StringBuilder();
        foreach (var n in e.DescendantNodes())
        {
            if (n is XText t) sb.Append(t.Value);
            else if (n is XElement { IsEmpty: true } x) sb.Append(((string)x.Attribute("cref") ?? (string)x.Attribute("langword") ?? (string)x.Attribute("name") ?? "").Split(':').Last().Split('.').Last());
        }
        return Empty(Regex.Replace(sb.ToString(), @"\s+", " ").Trim());
    }

    // Takes out the using lines nothing needs and sorts the rest, System first.
    static async Task<object> Usings(Document doc, CancellationToken stop)
    {
        if (doc is SourceGeneratedDocument) return null;
        var text = await doc.GetTextAsync(stop);
        var model = await doc.GetSemanticModelAsync(stop);
        // With a name that is unknown or means something else there is no telling which using it needs.
        if (model.GetDiagnostics(cancellationToken: stop).Any(d => d.Severity == DiagnosticSeverity.Error))
            throw new UserError("This file has errors. Fix those first: a using may still be needed for them.");
        var root = await doc.GetSyntaxRootAsync(stop);
        var spans = model.GetDiagnostics(cancellationToken: stop).Where(d => d.Id == "CS8019").Select(d => d.Location.SourceSpan).ToList();
        var unused = root.DescendantNodes(n => n is CompilationUnitSyntax or BaseNamespaceDeclarationSyntax).OfType<UsingDirectiveSyntax>().Where(u => spans.Any(s => s.Contains(u.Span))).ToList();
        var cuts = unused.Select(u =>
        {
            var line = text.Lines.GetLineFromPosition(u.SpanStart);
            var last = text.Lines.GetLineFromPosition(u.Span.End);
            bool alone = text.ToString(TextSpan.FromBounds(line.Start, u.SpanStart)).Trim() == "" && text.ToString(TextSpan.FromBounds(u.Span.End, last.End)).Trim() == "";
            return new TextChange(alone ? TextSpan.FromBounds(line.Start, last.EndIncludingLineBreak) : u.Span, "");
        }).ToList();
        var after = text.WithChanges(cuts);
        // All of them gone from the top: the empty lines below them go too.
        if (cuts.Count > 0 && cuts[0].Span.Start == 0) { int n = 0; while (n < after.Length && after[n] is '\r' or '\n') n++; after = after.WithChanges(new TextChange(new TextSpan(0, n), "")); }
        var next = await Formatter.OrganizeImportsAsync(doc.WithText(after), stop);
        return new { removed = unused.Count, edits = await Changes(doc, next, stop) };
    }

    static async Task<object> Format(Document doc, CancellationToken stop)
    {
        if (doc is SourceGeneratedDocument) return null;
        var next = await Formatter.FormatAsync(doc, cancellationToken: stop);
        return new { edits = await Changes(doc, next, stop) };
    }

    // Roslyn ends the lines it writes with \r\n; in a file that does not, half of one would become an empty line.
    public static async Task<List<Edit>> Changes(Document before, Document after, CancellationToken stop)
    {
        var text = await before.GetTextAsync(stop);
        var now = (await after.GetTextAsync(stop)).ToString();
        if (now.Contains('\r') && !text.ToString().Contains('\r')) after = before.WithText(SourceText.From(now.Replace("\r\n", "\n"), text.Encoding));
        return (await after.GetTextChangesAsync(before, stop)).Select(c => ToEdit(text, c)).ToList();
    }
}
