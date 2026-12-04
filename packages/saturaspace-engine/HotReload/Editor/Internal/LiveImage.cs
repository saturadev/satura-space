using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using SaturaSpace.Vendor.Microsoft.CodeAnalysis;
using SaturaSpace.Vendor.Mono.Cecil;
using SaturaSpace.Vendor.Mono.Cecil.Cil;
using SaturaSpace.Vendor.Mono.Collections.Generic;

namespace HotReloadPrototype.Editor {
    internal sealed class LiveImage {
        readonly string path;
        readonly string patchName;
        readonly object sync = new object();
        readonly Dictionary<string, MetadataReference> cache = new Dictionary<string, MetadataReference>(StringComparer.Ordinal);
        readonly Dictionary<TypeDefinition, List<Slot>> uses = new Dictionary<TypeDefinition, List<Slot>>();
        ModuleDefinition module;
        AssemblyNameReference scope;
        MetadataReference baseReference;
        volatile bool ready;
        public string lastTiming = "";

        PatchRebinder.PathResolver resolver;

        public LiveImage(string livePath, string patchAssemblyName) {
            path = livePath;
            patchName = patchAssemblyName;
        }

        public bool Ready => ready;

        public string Build(List<string> referencePaths) {
            var sw = Stopwatch.StartNew();
            byte[] bytes;
            resolver = new PatchRebinder.PathResolver(referencePaths);
            resolver.AddSearchDirectory(Path.GetDirectoryName(path));
            using (var live = ModuleDefinition.ReadModule(new MemoryStream(File.ReadAllBytes(path)), new ReaderParameters { InMemory = true, ReadingMode = ReadingMode.Deferred, AssemblyResolver = resolver })) {
                Trim(live);
                var ts = live.TypeSystem;
                var attr = new TypeReference("System.Runtime.CompilerServices", "InternalsVisibleToAttribute", live, ts.CoreLibrary);
                var ctor = new MethodReference(".ctor", ts.Void, attr) { HasThis = true };
                ctor.Parameters.Add(new ParameterDefinition(ts.String));
                var ivt = new CustomAttribute(ctor);
                ivt.ConstructorArguments.Add(new CustomAttributeArgument(ts.String, patchName));
                live.Assembly.CustomAttributes.Add(ivt);
                bytes = Write(live);
            }
            long trimmedAt = sw.ElapsedMilliseconds;
            baseReference = MetadataReference.CreateFromImage(bytes);
            module = ModuleDefinition.ReadModule(new MemoryStream(bytes), new ReaderParameters { InMemory = true, ReadingMode = ReadingMode.Immediate, AssemblyResolver = resolver });
            scope = new AssemblyNameReference(patchName, new Version(0, 0, 0, 0));
            long loadedAt = sw.ElapsedMilliseconds;
            Index();
            long indexedAt = sw.ElapsedMilliseconds;
            Write(module);
            ready = true;
            return $"trim {trimmedAt} ({bytes.Length / 1024} KB), load {loadedAt - trimmedAt}, index {indexedAt - loadedAt}, write {sw.ElapsedMilliseconds - indexedAt}";
        }

        static void Trim(ModuleDefinition module) {
            module.Resources.Clear();
            foreach (var td in module.GetTypes()) {
                bool value = td.IsValueType;
                var drop = new HashSet<MethodDefinition>();
                if (td.HasProperties) {
                    for (int i = td.Properties.Count - 1; i >= 0; i--) {
                        var p = td.Properties[i];
                        if (!Hidden(p.GetMethod) || !Hidden(p.SetMethod)) continue;
                        if (p.GetMethod != null) drop.Add(p.GetMethod);
                        if (p.SetMethod != null) drop.Add(p.SetMethod);
                        td.Properties.RemoveAt(i);
                    }
                }
                if (td.HasEvents) {
                    for (int i = td.Events.Count - 1; i >= 0; i--) {
                        var e = td.Events[i];
                        if (!Hidden(e.AddMethod) || !Hidden(e.RemoveMethod) || !Hidden(e.InvokeMethod)) continue;
                        if (e.AddMethod != null) drop.Add(e.AddMethod);
                        if (e.RemoveMethod != null) drop.Add(e.RemoveMethod);
                        if (e.InvokeMethod != null) drop.Add(e.InvokeMethod);
                        td.Events.RemoveAt(i);
                    }
                }
                if (td.HasMethods) {
                    for (int i = td.Methods.Count - 1; i >= 0; i--) {
                        var md = td.Methods[i];
                        if (drop.Contains(md) || (Hidden(md) && md.SemanticsAttributes == MethodSemanticsAttributes.None)) {
                            td.Methods.RemoveAt(i);
                            continue;
                        }
                        if (md.HasBody) md.Body = new MethodBody(md);
                    }
                }
                if (td.HasFields) {
                    for (int i = td.Fields.Count - 1; i >= 0; i--) {
                        var f = td.Fields[i];
                        if (f.IsPrivate && (f.IsStatic || !value)) td.Fields.RemoveAt(i);
                    }
                }
            }
            var used = new HashSet<TypeDefinition>();
            foreach (var td in module.GetTypes()) {
                Mark(td.BaseType, used);
                if (td.HasInterfaces) foreach (var i in td.Interfaces) Mark(i.InterfaceType, used);
                if (td.HasFields) foreach (var f in td.Fields) Mark(f.FieldType, used);
                if (td.HasMethods) {
                    foreach (var md in td.Methods) {
                        Mark(md.ReturnType, used);
                        if (md.HasParameters) foreach (var p in md.Parameters) Mark(p.ParameterType, used);
                    }
                }
                if (td.HasProperties) foreach (var p in td.Properties) Mark(p.PropertyType, used);
                if (td.HasEvents) foreach (var e in td.Events) Mark(e.EventType, used);
            }
            foreach (var td in module.GetTypes().ToList()) {
                if (!td.HasNestedTypes) continue;
                for (int i = td.NestedTypes.Count - 1; i >= 0; i--) {
                    var n = td.NestedTypes[i];
                    if (n.Name.Length > 0 && n.Name[0] == '<' && !used.Contains(n)) td.NestedTypes.RemoveAt(i);
                }
            }
        }

        static bool Hidden(MethodDefinition md) => md == null || (md.IsPrivate && !md.IsVirtual);

        static void Mark(TypeReference t, HashSet<TypeDefinition> into) {
            switch (t) {
                case null:
                case GenericParameter _:
                    return;
                case TypeDefinition td:
                    into.Add(td);
                    return;
                case GenericInstanceType g:
                    Mark(g.ElementType, into);
                    foreach (var a in g.GenericArguments) Mark(a, into);
                    return;
                case RequiredModifierType m:
                    Mark(m.ElementType, into);
                    Mark(m.ModifierType, into);
                    return;
                case OptionalModifierType m:
                    Mark(m.ElementType, into);
                    Mark(m.ModifierType, into);
                    return;
                case TypeSpecification s:
                    Mark(s.ElementType, into);
                    return;
            }
        }

        public MetadataReference For(ICollection<string> removedTypes) {
            if (removedTypes.Count == 0) {
                lastTiming = "base";
                return baseReference;
            }
            var key = string.Join("\n", removedTypes.OrderBy(n => n, StringComparer.Ordinal));
            lock (sync) {
                if (cache.TryGetValue(key, out var hit)) {
                    lastTiming = "cached";
                    return hit;
                }
                var sw = Stopwatch.StartNew();
                var bytes = Without(removedTypes, out var touched);
                long written = sw.ElapsedMilliseconds;
                var reference = bytes == null ? baseReference : MetadataReference.CreateFromImage(bytes);
                if (cache.Count >= 8) cache.Clear();
                cache[key] = reference;
                lastTiming = $"built {written} ms, {touched} signatures";
                return reference;
            }
        }

        byte[] Without(ICollection<string> names, out int touched) {
            touched = 0;
            var removed = new List<KeyValuePair<int, TypeDefinition>>();
            foreach (var name in names) {
                var td = module.GetType(name);
                if (td == null || td.DeclaringType != null) continue;
                removed.Add(new KeyValuePair<int, TypeDefinition>(module.Types.IndexOf(td), td));
            }
            if (removed.Count == 0) return null;
            removed.Sort((a, b) => b.Key.CompareTo(a.Key));
            var gone = new HashSet<TypeDefinition>(removed.Select(r => r.Value));
            var rt = new Retarget(module, gone, scope);
            var undo = new List<Action>();
            try {
                var done = new HashSet<Slot>();
                foreach (var r in removed) {
                    if (!uses.TryGetValue(r.Value, out var slots)) continue;
                    foreach (var s in slots) {
                        if (done.Add(s) && s.Apply(rt, undo)) touched++;
                    }
                }
                foreach (var r in removed) module.Types.RemoveAt(r.Key);
                undo.Add(() => { for (int i = removed.Count - 1; i >= 0; i--) module.Types.Insert(removed[i].Key, removed[i].Value); });
                module.AssemblyReferences.Add(scope);
                undo.Add(() => module.AssemblyReferences.Remove(scope));
                return Write(module);
            } finally {
                for (int i = undo.Count - 1; i >= 0; i--) undo[i]();
            }
        }

        void Index() {
            void Add(TypeReference t, Slot s) {
                foreach (var td in Owners(t)) {
                    if (!uses.TryGetValue(td, out var list)) uses[td] = list = new List<Slot>();
                    if (list.Count == 0 || list[list.Count - 1] != s) list.Add(s);
                }
            }
            void Attrs(ICustomAttributeProvider p) {
                if (!p.HasCustomAttributes) return;
                var list = p.CustomAttributes;
                foreach (var ca in list) {
                    var s = new Slot(list, ca);
                    Add(ca.AttributeType, s);
                }
            }
            Attrs(module.Assembly);
            Attrs(module);
            foreach (var td in module.GetTypes()) {
                var type = td;
                if (type.BaseType != null) Add(type.BaseType, new Slot(() => type.BaseType, v => type.BaseType = v));
                if (type.HasInterfaces) foreach (var i in type.Interfaces) { var ii = i; Add(ii.InterfaceType, new Slot(() => ii.InterfaceType, v => ii.InterfaceType = v)); }
                Constraints(type, Add, Attrs);
                Attrs(type);
                if (type.HasFields) foreach (var f in type.Fields) { var ff = f; Add(ff.FieldType, new Slot(() => ff.FieldType, v => ff.FieldType = v)); Attrs(ff); }
                if (type.HasMethods) {
                    foreach (var m in type.Methods) {
                        var md = m;
                        Add(md.ReturnType, new Slot(() => md.ReturnType, v => md.ReturnType = v));
                        Attrs(md);
                        Attrs(md.MethodReturnType);
                        if (md.HasParameters) foreach (var p in md.Parameters) { var pp = p; Add(pp.ParameterType, new Slot(() => pp.ParameterType, v => pp.ParameterType = v)); Attrs(pp); }
                        Constraints(md, Add, Attrs);
                        if (md.HasOverrides) {
                            for (int i = 0; i < md.Overrides.Count; i++) {
                                var o = md.Overrides[i];
                                var s = new Slot(md.Overrides, i);
                                Add(o.DeclaringType, s);
                                Add(o.ReturnType, s);
                                foreach (var p in o.Parameters) Add(p.ParameterType, s);
                            }
                        }
                    }
                }
                if (type.HasProperties) foreach (var p in type.Properties) { var pp = p; Add(pp.PropertyType, new Slot(() => pp.PropertyType, v => pp.PropertyType = v)); Attrs(pp); }
                if (type.HasEvents) foreach (var e in type.Events) { var ee = e; Add(ee.EventType, new Slot(() => ee.EventType, v => ee.EventType = v)); Attrs(ee); }
            }
        }

        static void Constraints(IGenericParameterProvider owner, Action<TypeReference, Slot> add, Action<ICustomAttributeProvider> attrs) {
            if (!owner.HasGenericParameters) return;
            foreach (var gp in owner.GenericParameters) {
                if (gp.HasConstraints) foreach (var c in gp.Constraints) { var cc = c; add(cc.ConstraintType, new Slot(() => cc.ConstraintType, v => cc.ConstraintType = v)); }
                attrs(gp);
            }
        }

        IEnumerable<TypeDefinition> Owners(TypeReference t) {
            var into = new HashSet<TypeDefinition>();
            Collect(t, into);
            return into;
        }

        void Collect(TypeReference t, HashSet<TypeDefinition> into) {
            switch (t) {
                case null:
                case GenericParameter _:
                    return;
                case TypeDefinition td: {
                    var top = td;
                    while (top.DeclaringType != null) top = top.DeclaringType;
                    if (top.Module == module) into.Add(top);
                    return;
                }
                case GenericInstanceType g:
                    Collect(g.ElementType, into);
                    foreach (var a in g.GenericArguments) Collect(a, into);
                    return;
                case RequiredModifierType m:
                    Collect(m.ElementType, into);
                    Collect(m.ModifierType, into);
                    return;
                case OptionalModifierType m:
                    Collect(m.ElementType, into);
                    Collect(m.ModifierType, into);
                    return;
                case TypeSpecification s:
                    Collect(s.ElementType, into);
                    return;
            }
        }

        static byte[] Write(ModuleDefinition m) {
            using (var ms = new MemoryStream()) {
                m.Write(ms);
                return ms.ToArray();
            }
        }

        sealed class Slot {
            readonly Func<TypeReference> get;
            readonly Action<TypeReference> set;
            readonly Collection<CustomAttribute> attrs;
            readonly CustomAttribute attr;
            readonly Collection<MethodReference> overrides;
            readonly int index;

            public Slot(Func<TypeReference> get, Action<TypeReference> set) { this.get = get; this.set = set; }
            public Slot(Collection<CustomAttribute> attrs, CustomAttribute attr) { this.attrs = attrs; this.attr = attr; }
            public Slot(Collection<MethodReference> overrides, int index) { this.overrides = overrides; this.index = index; }

            public bool Apply(Retarget rt, List<Action> undo) {
                if (attrs != null) {
                    if (!rt.Gone(attr.AttributeType)) return false;
                    int at = attrs.IndexOf(attr);
                    if (at < 0) return false;
                    attrs.RemoveAt(at);
                    undo.Add(() => attrs.Insert(at, attr));
                    return true;
                }
                if (overrides != null) {
                    var old = overrides[index];
                    var now = rt.RM(old);
                    if (now == old) return false;
                    overrides[index] = now;
                    undo.Add(() => overrides[index] = old);
                    return true;
                }
                var before = get();
                var after = rt.RT(before);
                if (after == before) return false;
                set(after);
                undo.Add(() => set(before));
                return true;
            }
        }

        sealed class Retarget {
            readonly ModuleDefinition module;
            readonly HashSet<TypeDefinition> removed;
            readonly AssemblyNameReference scope;
            readonly Dictionary<TypeDefinition, TypeReference> refs = new Dictionary<TypeDefinition, TypeReference>();

            public Retarget(ModuleDefinition module, HashSet<TypeDefinition> removed, AssemblyNameReference scope) {
                this.module = module;
                this.removed = removed;
                this.scope = scope;
            }

            public bool Gone(TypeReference t) {
                if (t is GenericInstanceType g) return Gone(g.ElementType);
                return t is TypeDefinition td && IsRemoved(td);
            }

            bool IsRemoved(TypeDefinition td) {
                for (var x = td; x != null; x = x.DeclaringType)
                    if (removed.Contains(x)) return true;
                return false;
            }

            TypeReference RefFor(TypeDefinition td) {
                if (refs.TryGetValue(td, out var r)) return r;
                var tr = new TypeReference(td.DeclaringType == null ? td.Namespace : "", td.Name, module, scope, td.IsValueType);
                if (td.DeclaringType != null) tr.DeclaringType = RefFor(td.DeclaringType);
                foreach (var gp in td.GenericParameters) tr.GenericParameters.Add(new GenericParameter(gp.Name, tr));
                refs[td] = tr;
                return tr;
            }

            public TypeReference RT(TypeReference t) {
                switch (t) {
                    case null:
                        return null;
                    case GenericParameter _:
                        return t;
                    case TypeDefinition td:
                        return IsRemoved(td) ? RefFor(td) : t;
                    case GenericInstanceType g: {
                        var e = RT(g.ElementType);
                        var args = g.GenericArguments.Select(RT).ToList();
                        bool same = e == g.ElementType;
                        for (int i = 0; same && i < args.Count; i++) same = args[i] == g.GenericArguments[i];
                        if (same) return t;
                        var n = new GenericInstanceType(e);
                        foreach (var a in args) n.GenericArguments.Add(a);
                        return n;
                    }
                    case ArrayType a: {
                        var e = RT(a.ElementType);
                        if (e == a.ElementType) return t;
                        if (a.IsVector) return new ArrayType(e);
                        var n = new ArrayType(e);
                        n.Dimensions.Clear();
                        foreach (var d in a.Dimensions) n.Dimensions.Add(new ArrayDimension(d.LowerBound, d.UpperBound));
                        return n;
                    }
                    case ByReferenceType b: { var e = RT(b.ElementType); return e == b.ElementType ? t : new ByReferenceType(e); }
                    case PointerType p: { var e = RT(p.ElementType); return e == p.ElementType ? t : new PointerType(e); }
                    case PinnedType p: { var e = RT(p.ElementType); return e == p.ElementType ? t : new PinnedType(e); }
                    case SentinelType s: { var e = RT(s.ElementType); return e == s.ElementType ? t : new SentinelType(e); }
                    case RequiredModifierType m: {
                        var e = RT(m.ElementType); var mod = RT(m.ModifierType);
                        return e == m.ElementType && mod == m.ModifierType ? t : new RequiredModifierType(mod, e);
                    }
                    case OptionalModifierType m: {
                        var e = RT(m.ElementType); var mod = RT(m.ModifierType);
                        return e == m.ElementType && mod == m.ModifierType ? t : new OptionalModifierType(mod, e);
                    }
                    default:
                        return t;
                }
            }

            public MethodReference RM(MethodReference m) {
                var decl = RT(m.DeclaringType);
                var ret = RT(m.ReturnType);
                var ps = m.Parameters.Select(p => RT(p.ParameterType)).ToList();
                bool same = decl == m.DeclaringType && ret == m.ReturnType;
                for (int i = 0; same && i < ps.Count; i++) same = ps[i] == m.Parameters[i].ParameterType;
                if (same) return m;
                var n = new MethodReference(m.Name, ret, decl) {
                    HasThis = m.HasThis,
                    ExplicitThis = m.ExplicitThis,
                    CallingConvention = m.CallingConvention,
                };
                foreach (var gp in m.GenericParameters) n.GenericParameters.Add(new GenericParameter(gp.Name, n));
                foreach (var p in ps) n.Parameters.Add(new ParameterDefinition(p));
                return n;
            }
        }
    }
}
