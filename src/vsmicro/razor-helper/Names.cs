// Which variable is behind an element: for each builder call in a component's compiled code
// (AddContent(12, State.SerialNumber)) the members it reads, by sequence number. The rendered frames
// carry the same numbers, so nothing is guessed from the markup.
using System.Reflection;
using System.Reflection.Emit;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Components;
using Microsoft.AspNetCore.Components.Rendering;

static class Names
{
    const BindingFlags Declared = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.Static | BindingFlags.DeclaredOnly;
    static readonly Dictionary<Type, Dictionary<int, string[]>> maps = new();
    static readonly Dictionary<Assembly, MetadataReader> symbols = new();
    static readonly Dictionary<short, OpCode> ops = typeof(OpCodes).GetFields(BindingFlags.Public | BindingFlags.Static)
        .Select(f => (OpCode)f.GetValue(null)).ToDictionary(o => o.Value);
    static readonly Dictionary<int, string[]> none = new();

    // Sequence number -> names, for a component written in the project. Empty for framework ones.
    public static Dictionary<int, string[]> Of(Type component)
    {
        if (component == null || IsFramework(component)) return none;
        if (maps.TryGetValue(component, out var map)) return map;
        maps[component] = map = new();
        try
        {
            for (var t = component; t != null && !IsFramework(t); t = t.BaseType)
                foreach (var m in Methods(t)) Scan(m, map);
        }
        catch { /* unusual code: show what was found */ }
        return map;
    }

    // The component whose .razor file a piece of child content was written in.
    public static Type OwnerOf(object component, string member)
    {
        if (component == null || member == null) return null;
        const BindingFlags any = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.Static;
        object value = null;
        try { value = component.GetType().GetProperty(member, any)?.GetValue(component) ?? component.GetType().GetField(member, any)?.GetValue(component); } catch { }
        var t = (value as Delegate)?.Method.DeclaringType;
        while (t != null && !typeof(IComponent).IsAssignableFrom(t)) t = t.DeclaringType;
        return t is { ContainsGenericParameters: true } ? null : t;
    }

    static bool IsFramework(Type t) => Regex.IsMatch(t.Assembly.GetName().Name, @"^(System|Microsoft|mscorlib|netstandard|VSMicroRazor)\b");

    static IEnumerable<MethodInfo> Methods(Type t)
    {
        foreach (var m in t.GetMethods(Declared)) if (BuilderArg(m) >= 0) yield return m;
        foreach (var n in t.GetNestedTypes(BindingFlags.Public | BindingFlags.NonPublic))
        {
            var closed = n;
            if (n.ContainsGenericParameters)
            {
                if (t.GetGenericArguments().Length != n.GetGenericArguments().Length) continue;
                closed = n.MakeGenericType(t.GetGenericArguments());
            }
            foreach (var m in Methods(closed)) yield return m;
        }
    }

    static int BuilderArg(MethodInfo m)
    {
        int i = Array.FindIndex(m.GetParameters(), p => p.ParameterType == typeof(RenderTreeBuilder));
        return i < 0 ? -1 : i + (m.IsStatic ? 0 : 1);
    }

    static void Scan(MethodInfo m, Dictionary<int, string[]> map)
    {
        int builder = BuilderArg(m);
        int? seq = null;
        bool loaded = false;
        var found = new Reader(m);
        foreach (var (op, arg) in Decode(m))
        {
            // "load the builder, load a number" starts a call; the builder's own method ends it.
            if (loaded && Number(op, arg) is { } n) { seq = n; found.Clear(); loaded = false; continue; }
            loaded = ArgIndex(op, arg) == builder;
            if (loaded) continue;
            if (seq != null && arg is MethodBase call && call.DeclaringType == typeof(RenderTreeBuilder))
            {
                var names = found.Take();
                if (names.Length > 0) map.TryAdd(seq.Value, names);
                seq = null;
                continue;
            }
            if (seq != null) found.Step(op, arg);
        }
    }

    // Follows chains of member reads: this -> State -> SerialNumber gives "State.SerialNumber".
    sealed class Reader
    {
        readonly MethodBase method;
        readonly bool handler; // the body of an event lambda: what it sets and calls counts too
        readonly Dictionary<int, string> locals;
        readonly List<string> names = new(), calls = new();
        string chain; // null = no chain running
        int temp = -1;

        public Reader(MethodBase m, bool handler = false) { method = m; this.handler = handler; locals = LocalNames(m); }

        public void Clear() { names.Clear(); calls.Clear(); chain = null; temp = -1; }

        public string[] Take()
        {
            End();
            return (names.Count > 0 && !handler ? names : names.Concat(calls)).Distinct().ToArray();
        }

        void End() { if (!string.IsNullOrEmpty(chain)) names.Add(chain); chain = null; }

        void Start(string name) { End(); chain = name ?? ""; }

        void Add(string name)
        {
            name = Clean(name);
            if (name != "") chain = string.IsNullOrEmpty(chain) ? name : chain + "." + name;
        }

        public void Step(OpCode op, object arg)
        {
            string o = op.Name;
            if (ArgIndex(op, arg) is int a)
            {
                int p = a - (method.IsStatic ? 0 : 1);
                Start(p < 0 ? "" : Clean(method.GetParameters()[p].Name));
            }
            else if (o.StartsWith("ldloc"))
            {
                int i = LocalIndex(op, arg);
                if (i == temp && chain != null) { temp = -1; return; } // a struct parked for a call on it
                Start(Clean(locals.GetValueOrDefault(i, "")));
            }
            else if (o.StartsWith("stloc")) temp = LocalIndex(op, arg);
            else if (o is "ldfld" or "ldflda" && arg is FieldInfo f) Add(f.Name);
            else if (o is "ldsfld" && arg is FieldInfo s) { End(); if (!IsFramework(s.DeclaringType) && !s.Name.StartsWith("<")) Start(s.Name); }
            else if (o is "stfld" && arg is FieldInfo set) { End(); if (handler && Clean(set.Name) is { Length: > 0 } n) names.Add(n); }
            else if (o is "ldftn" or "ldvirtftn" && arg is MethodInfo target) Handler(target);
            else if (arg is MethodBase call)
            {
                if (call.Name.StartsWith("get_") && call.GetParameters().Length == 0)
                {
                    if (!call.IsStatic) { chain ??= ""; Add(call.Name[4..]); }
                    else { End(); if (!IsFramework(call.DeclaringType)) Start(call.DeclaringType.Name + "." + call.Name[4..]); }
                    return;
                }
                End();
                if (handler && call.Name.StartsWith("set_")) names.Add(call.Name[4..]);
                else if (call is MethodInfo && !IsFramework(call.DeclaringType) && !call.IsSpecialName && !call.Name.StartsWith("<")) calls.Add(call.Name + "()");
            }
            else if (!(o is "nop" or "box" or "castclass" or "dup" or "constrained." or "readonly." || o.StartsWith("unbox") || o.StartsWith("conv"))) End();
        }

        void Handler(MethodInfo target)
        {
            if (!target.Name.StartsWith("<"))
            {
                calls.Add((string.IsNullOrEmpty(chain) ? "" : chain + ".") + target.Name + "()"); // State.CancelTest
                chain = null;
                return;
            }
            End();
            if (handler || BuilderArg(target) >= 0) return;
            var inner = new Reader(target, true);
            foreach (var (op, arg) in Decode(target)) inner.Step(op, arg);
            // "SetSlot()" says more about a click than the values it passes.
            inner.End();
            foreach (var n in inner.calls.Count > 0 ? inner.calls : inner.names) calls.Add(n);
        }
    }

    // "<slot>5__1" -> slot; compiler-made holders ("<>4__this", "CS$<>8__locals1") -> nothing.
    static string Clean(string name)
    {
        if (name == null || name.Contains("$<>") || name.StartsWith("<>")) return "";
        var m = Regex.Match(name, @"^<(\w+)>");
        return m.Success ? m.Groups[1].Value : name;
    }

    static int? ArgIndex(OpCode op, object arg) => op.Name switch
    {
        "ldarg.0" => 0, "ldarg.1" => 1, "ldarg.2" => 2, "ldarg.3" => 3,
        "ldarg.s" or "ldarg" or "ldarga.s" or "ldarga" => Convert.ToInt32(arg),
        _ => null,
    };

    static int LocalIndex(OpCode op, object arg) => arg != null ? Convert.ToInt32(arg) : op.Name[^1] - '0';

    static int? Number(OpCode op, object arg) => op.Name switch
    {
        "ldc.i4" or "ldc.i4.s" => Convert.ToInt32(arg),
        "ldc.i4.m1" => -1,
        { Length: 8 } n when n.StartsWith("ldc.i4.") && char.IsDigit(n[7]) => n[7] - '0',
        _ => null,
    };

    static IEnumerable<(OpCode, object)> Decode(MethodBase m)
    {
        var il = m.GetMethodBody()?.GetILAsByteArray() ?? Array.Empty<byte>();
        var typeArgs = m.DeclaringType.IsGenericType ? m.DeclaringType.GetGenericArguments() : null;
        var methodArgs = m.IsGenericMethod ? m.GetGenericArguments() : null;
        for (int i = 0; i < il.Length;)
        {
            short code = il[i++];
            if (code == 0xFE) code = unchecked((short)(0xFE00 | il[i++]));
            var op = ops[code];
            object arg = null;
            switch (op.OperandType)
            {
                case OperandType.InlineNone: break;
                case OperandType.ShortInlineI: arg = (int)(sbyte)il[i]; i += 1; break;
                case OperandType.ShortInlineVar: arg = (int)il[i]; i += 1; break;
                case OperandType.ShortInlineBrTarget: i += 1; break;
                case OperandType.InlineVar: arg = (int)BitConverter.ToUInt16(il, i); i += 2; break;
                case OperandType.InlineI: arg = BitConverter.ToInt32(il, i); i += 4; break;
                case OperandType.InlineI8: case OperandType.InlineR: i += 8; break;
                case OperandType.InlineSwitch: i += 4 + 4 * BitConverter.ToInt32(il, i); break;
                case OperandType.InlineMethod: case OperandType.InlineField:
                    try { arg = m.Module.ResolveMember(BitConverter.ToInt32(il, i), typeArgs, methodArgs); } catch { /* a missing dependency */ }
                    i += 4;
                    break;
                default: i += 4; break;
            }
            yield return (op, arg);
        }
    }

    static Dictionary<int, string> LocalNames(MethodBase m)
    {
        var names = new Dictionary<int, string>();
        try
        {
            var asm = m.Module.Assembly;
            if (!symbols.TryGetValue(asm, out var pdb))
            {
                string file = Path.ChangeExtension(asm.Location, ".pdb");
                symbols[asm] = pdb = File.Exists(file) ? MetadataReaderProvider.FromPortablePdbStream(new MemoryStream(File.ReadAllBytes(file))).GetMetadataReader() : null;
            }
            if (pdb == null) return names;
            var handle = (MethodDefinitionHandle)MetadataTokens.EntityHandle(m.MetadataToken);
            foreach (var scope in pdb.GetLocalScopes(handle))
                foreach (var v in pdb.GetLocalScope(scope).GetLocalVariables())
                {
                    var local = pdb.GetLocalVariable(v);
                    names.TryAdd(local.Index, pdb.GetString(local.Name));
                }
        }
        catch { /* no symbols: locals stay unnamed */ }
        return names;
    }
}
