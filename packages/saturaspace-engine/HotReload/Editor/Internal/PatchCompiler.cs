using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using SaturaSpace.Vendor.Microsoft.CodeAnalysis;
using SaturaSpace.Vendor.Microsoft.CodeAnalysis.CSharp;
using SaturaSpace.Vendor.Microsoft.CodeAnalysis.CSharp.Syntax;
using SaturaSpace.Vendor.Microsoft.CodeAnalysis.Emit;
using SaturaSpace.Vendor.Microsoft.CodeAnalysis.Text;
using Debug = UnityEngine.Debug;
using UnityCompilation = UnityEditor.Compilation.CompilationPipeline;
using UnityAssembly = UnityEditor.Compilation.Assembly;
using AssembliesType = UnityEditor.Compilation.AssembliesType;

namespace HotReloadPrototype.Editor {
    internal sealed class PatchCompiler {
        public readonly string targetAssemblyName;
        public bool Ready { get; private set; }
        public Func<string, string, bool> isNewField;
        public string livePath;

        static readonly ConcurrentDictionary<string, MetadataReference> referenceCache =
            new ConcurrentDictionary<string, MetadataReference>(StringComparer.OrdinalIgnoreCase);
        static readonly Regex PartialDeclaration = new Regex(@"\bpartial\s+(?:class|struct|interface|record(?:\s+(?:class|struct))?)\s+@?([A-Za-z_][A-Za-z0-9_]*)", RegexOptions.Compiled);

        CSharpParseOptions parseOptions;
        CSharpCompilationOptions compilationOptions;
        readonly List<MetadataReference> references = new List<MetadataReference>();
        readonly Dictionary<string, SyntaxTree> treesByPath = new Dictionary<string, SyntaxTree>(StringComparer.Ordinal);
        readonly Dictionary<string, SyntaxTree> baselineTrees = new Dictionary<string, SyntaxTree>(StringComparer.Ordinal);
        readonly Dictionary<string, string> fullPaths = new Dictionary<string, string>(StringComparer.Ordinal);
        readonly List<string> orderedKeys = new List<string>();
        readonly List<ISourceGenerator> generators = new List<ISourceGenerator>();
        readonly object sync = new object();
        readonly HashSet<string> dirty = new HashSet<string>(StringComparer.Ordinal);
        readonly Dictionary<string, string> baselineShapes = new Dictionary<string, string>(StringComparer.Ordinal);
        readonly Dictionary<string, HashSet<string>> baselineMembers = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
        readonly Dictionary<string, KeyValuePair<SyntaxTree, SyntaxTree>> stubCache = new Dictionary<string, KeyValuePair<SyntaxTree, SyntaxTree>>(StringComparer.Ordinal);
        readonly ConditionalWeakTable<SyntaxTree, Dictionary<string, string>> bodies = new ConditionalWeakTable<SyntaxTree, Dictionary<string, string>>();
        readonly ConditionalWeakTable<SyntaxTree, string> shapes = new ConditionalWeakTable<SyntaxTree, string>();
        Dictionary<string, List<string>> partialFiles;
        Func<string, string> baselineFor;
        LiveImage image;

        public IEnumerable<string> ReferencePaths =>
            references.OfType<PortableExecutableReference>().Select(r => r.FilePath).Where(p => !string.IsNullOrEmpty(p));

        public PatchCompiler(string targetAssemblyName = "Assembly-CSharp") {
            this.targetAssemblyName = targetAssemblyName;
        }

        public string Initialize(Func<string, string> baselineTextFor = null) {
            UnityAssembly target = UnityCompilation
                .GetAssemblies(AssembliesType.Editor)
                .FirstOrDefault(a => a.name == targetAssemblyName);
            if (target == null) return $"assembly '{targetAssemblyName}' not found in the project";

            parseOptions = new CSharpParseOptions(LanguageVersion.CSharp9, preprocessorSymbols: ResponseFileDefines.With(target.defines));

            treesByPath.Clear();
            baselineTrees.Clear();
            fullPaths.Clear();
            orderedKeys.Clear();
            dirty.Clear();
            baselineShapes.Clear();
            baselineMembers.Clear();
            stubCache.Clear();
            partialFiles = null;
            baselineFor = baselineTextFor;
            foreach (var f in target.sourceFiles.Select(f => new { key = HotReloadPaths.Norm(f), full = ToFullPath(f) }).OrderBy(x => x.full, StringComparer.Ordinal)) {
                if (fullPaths.ContainsKey(f.key) || !File.Exists(f.full)) continue;
                fullPaths[f.key] = f.full;
                orderedKeys.Add(f.key);
            }
            if (!string.IsNullOrEmpty(livePath) && File.Exists(livePath)) image = new LiveImage(livePath, targetAssemblyName + ".patch");

            BuildReferences(target);
            LoadGenerators(target);

            compilationOptions = new CSharpCompilationOptions(
                OutputKind.DynamicallyLinkedLibrary,
                allowUnsafe: true,
                optimizationLevel: OptimizationLevel.Debug,
                platform: Platform.AnyCpu,
                assemblyIdentityComparer: DesktopAssemblyIdentityComparer.Default);

            Ready = true;
            return null;
        }

        string BaselineText(string key) {
            var text = baselineFor?.Invoke(key);
            if (text != null) return text;
            return fullPaths.TryGetValue(key, out var path) ? File.ReadAllText(path) : null;
        }

        SyntaxTree TreeFor(string key) {
            lock (sync) {
                if (treesByPath.TryGetValue(key, out var tree)) return tree;
                if (!fullPaths.TryGetValue(key, out var path)) return null;
                tree = CSharpSyntaxTree.ParseText(SourceText.From(BaselineText(key), Encoding.UTF8), parseOptions, path: path);
                treesByPath[key] = tree;
                baselineTrees[key] = tree;
                return tree;
            }
        }

        SyntaxTree[] AllTrees(Dictionary<string, SyntaxTree> news) {
            lock (sync) {
                var missing = orderedKeys.Where(k => !treesByPath.ContainsKey(k)).ToList();
                var parsed = new SyntaxTree[missing.Count];
                Parallel.For(0, missing.Count, i => parsed[i] = CSharpSyntaxTree.ParseText(SourceText.From(BaselineText(missing[i]), Encoding.UTF8), parseOptions, path: fullPaths[missing[i]]));
                for (int i = 0; i < missing.Count; i++) {
                    treesByPath[missing[i]] = parsed[i];
                    baselineTrees[missing[i]] = parsed[i];
                }
                return orderedKeys.Select(k => news.TryGetValue(k, out var t) ? t : treesByPath[k]).ToArray();
            }
        }

        Dictionary<string, List<string>> PartialFiles() {
            lock (sync) {
                if (partialFiles != null) return partialFiles;
                var index = new Dictionary<string, List<string>>(StringComparer.Ordinal);
                foreach (var key in orderedKeys) {
                    string text;
                    try { text = BaselineText(key); } catch { continue; }
                    if (text == null || text.IndexOf("partial", StringComparison.Ordinal) < 0) continue;
                    foreach (Match m in PartialDeclaration.Matches(text)) {
                        var name = m.Groups[1].Value;
                        if (!index.TryGetValue(name, out var keys)) index[name] = keys = new List<string>();
                        if (!keys.Contains(key)) keys.Add(key);
                    }
                }
                return partialFiles = index;
            }
        }

        public Result Prewarm() {
            if (!Ready || image == null) return null;
            var sw = Stopwatch.StartNew();
            string imageTiming;
            try { imageTiming = image.Build(ReferencePaths.ToList()); }
            catch (Exception e) {
                image = null;
                Debug.LogWarning($"[HotReload] {targetAssemblyName}: saves recompile the whole assembly, because its live copy could not be prepared: {e.Message}");
                return null;
            }
            long imaged = sw.ElapsedMilliseconds;
            try {
                PartialFiles();
                long indexed = sw.ElapsedMilliseconds;
                string sample = orderedKeys
                    .Select(k => new { k, length = new FileInfo(fullPaths[k]).Length })
                    .Where(x => x.length <= 40 * 1024)
                    .OrderByDescending(x => x.length)
                    .Select(x => x.k)
                    .FirstOrDefault();
                if (sample == null) return null;
                var tree = TreeFor(sample);
                var news = new Dictionary<string, SyntaxTree>(StringComparer.Ordinal) { { sample, tree } };
                var files = new Dictionary<string, string>(StringComparer.Ordinal) { { sample, Path.GetFileName(sample) } };
                var warm = Build(FastTrees(news, out var removed), FastReferences(removed), news, news, files, "fast", stub: false);
                if (Debugging || sw.ElapsedMilliseconds >= 5000)
                    Debug.Log($"[HotReload] timing prewarm {targetAssemblyName}: {orderedKeys.Count} files, live image {imaged} ms ({imageTiming}), partial index {indexed - imaged} ms, warmup {sw.ElapsedMilliseconds - indexed} ms on {files[sample]}"
                        + (warm.ok ? "" : $" (failed: {warm.errors.FirstOrDefault() ?? warm.note})"));
                return warm.ok ? warm : null;
            } catch (Exception e) {
                Debug.LogWarning($"[HotReload] warmup failed (non-fatal): {e.Message}");
                return null;
            }
        }

        public static bool Debugging => Environment.GetEnvironmentVariable("SATURA_DEBUG") == "1";

        public sealed class Result {
            public bool ok;
            public byte[] peBytes;
            public byte[] pdbBytes;
            public readonly List<string> changedTypeMetadataNames = new List<string>();
            public readonly List<string> changedMethodKeys = new List<string>();
            public readonly List<string> changedStateMachineKeys = new List<string>();
            public readonly List<string> errors = new List<string>();
            public readonly HashSet<string> errorIds = new HashSet<string>(StringComparer.Ordinal);
            public readonly Dictionary<string, List<string>> methodKeysByFile = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);
            public string note;
            public string mode = "full";
            public string timing = "";
            public string fastError;
            internal readonly List<KeyValuePair<string, SyntaxTree>> accepted = new List<KeyValuePair<string, SyntaxTree>>();
        }

        public Result CompilePatch(string changedFullPath) => CompilePatch(new[] { changedFullPath });

        public Result CompilePatch(IList<string> changedFullPaths) {
            var r = new Result();
            if (!Ready) { r.note = "compiler not initialized"; return r; }
            var sw = Stopwatch.StartNew();

            var olds = new Dictionary<string, SyntaxTree>(StringComparer.Ordinal);
            var news = new Dictionary<string, SyntaxTree>(StringComparer.Ordinal);
            var files = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (var path in changedFullPaths) {
                string rel = HotReloadPaths.Norm(HotReloadPaths.MakeProjectRelative(path));
                var oldTree = TreeFor(rel);
                if (oldTree == null) {
                    r.note = $"'{rel}' is not part of {targetAssemblyName} (skipped)";
                    return r;
                }
                olds[rel] = oldTree;
                try { news[rel] = Parse(path); } catch (Exception e) { r.errors.Add(e.Message); return r; }
                files[rel] = Path.GetFileName(path);
            }
            long parsed = sw.ElapsedMilliseconds;

            string fastError;
            if (image == null || !image.Ready) fastError = image == null ? "no live image" : "live image not built yet";
            else {
                try {
                    var trees = FastTrees(news, out var removed);
                    long picked = sw.ElapsedMilliseconds;
                    var refs = FastReferences(removed);
                    long imaged = sw.ElapsedMilliseconds;
                    var fast = Build(trees, refs, news, olds, files, "fast");
                    fast.timing = $"parse {parsed} set {picked - parsed} ({trees.Length} files) image {imaged - picked} ({image.lastTiming}) " + fast.timing;
                    if (fast.ok || !Suspicious(fast)) return fast;
                    fastError = fast.errors.FirstOrDefault() ?? fast.note;
                } catch (Exception e) {
                    fastError = e.GetType().Name + ": " + e.Message;
                }
            }
            var full = Build(AllTrees(news), references, news, olds, files, "full");
            full.timing = $"parse {parsed} " + full.timing;
            full.fastError = fastError;
            return full;
        }

        bool Suspicious(Result fast) {
            if (fast.errors.Count == 0) return true;
            if (fast.errorIds.Contains("CS0012") || fast.errorIds.Contains("CS0121") || fast.errorIds.Contains("CS0229") || fast.errorIds.Contains("CS0433")) return true;
            var patchName = targetAssemblyName + ".patch";
            var liveName = targetAssemblyName + ", Version=";
            return fast.errors.Any(e => e.Contains(patchName) || e.Contains(liveName));
        }

        SyntaxTree[] FastTrees(Dictionary<string, SyntaxTree> news, out HashSet<string> removed) {
            var partials = PartialFiles();
            var set = new HashSet<string>(news.Keys, StringComparer.Ordinal);
            lock (sync) set.UnionWith(dirty);
            var queue = new Queue<string>(set);
            while (queue.Count > 0) {
                var key = queue.Dequeue();
                var tree = news.TryGetValue(key, out var n) ? n : TreeFor(key);
                if (tree == null) continue;
                foreach (var name in TopLevelTypes(tree, partialOnly: true)) {
                    if (!partials.TryGetValue(SimpleName(name), out var keys)) continue;
                    foreach (var k in keys) if (set.Add(k)) queue.Enqueue(k);
                }
            }
            var trees = orderedKeys.Where(set.Contains).Select(k => news.TryGetValue(k, out var t) ? t : TreeFor(k)).Where(t => t != null).ToArray();
            removed = new HashSet<string>(StringComparer.Ordinal);
            foreach (var t in trees) removed.UnionWith(TopLevelTypes(t, partialOnly: false));
            return trees;
        }

        static string SimpleName(string fullName) {
            int dot = fullName.LastIndexOf('.');
            var name = dot < 0 ? fullName : fullName.Substring(dot + 1);
            int tick = name.IndexOf('\u0060');
            return tick < 0 ? name : name.Substring(0, tick);
        }

        List<MetadataReference> FastReferences(HashSet<string> removed) {
            var refs = new List<MetadataReference>(references.Count + 1);
            refs.AddRange(references);
            refs.Add(image.For(removed));
            return refs;
        }

        string ShapeOf(SyntaxTree tree) => shapes.GetValue(tree, Shape);

        string BaselineShape(string key) {
            lock (sync) {
                if (baselineShapes.TryGetValue(key, out var shape)) return shape;
                return baselineTrees.TryGetValue(key, out var baseline) ? baselineShapes[key] = ShapeOf(baseline) : null;
            }
        }

        Result Build(SyntaxTree[] trees, List<MetadataReference> refs, Dictionary<string, SyntaxTree> changed,
                     Dictionary<string, SyntaxTree> olds, Dictionary<string, string> files, string mode, bool stub = true) {
            var r = new Result { mode = mode };
            var sw = Stopwatch.StartNew();
            var news = new Dictionary<string, SyntaxTree>(changed, StringComparer.Ordinal);
            var patch = CSharpCompilation.Create(targetAssemblyName + ".patch", trees, refs, compilationOptions);

            foreach (var rel in news.Keys.ToList()) {
                if (ShapeOf(news[rel]) == BaselineShape(rel)) continue;
                try {
                    var withInits = WithFieldInits(patch, news[rel]);
                    if (withInits != news[rel]) {
                        patch = patch.ReplaceSyntaxTree(news[rel], withInits);
                        news[rel] = withInits;
                    }
                } catch (Exception e) {
                    Debug.LogWarning($"[HotReload] field initializers for {files[rel]} skipped (non-fatal): {e.Message}");
                }
            }
            long bound = sw.ElapsedMilliseconds;

            foreach (var kv in news) {
                CollectDeclaredTypeNames(patch, kv.Value, r.changedTypeMetadataNames);
                var keys = new List<string>();
                try {
                    CollectChangedMethodKeys(olds[kv.Key], kv.Value, patch, keys, r.changedStateMachineKeys);
                } catch (Exception e) {
                    Debug.LogWarning($"[HotReload] changed-method diff failed (non-fatal): {e.Message}");
                }
                r.methodKeysByFile[files[kv.Key]] = keys;
                foreach (var k in keys) if (!r.changedMethodKeys.Contains(k)) r.changedMethodKeys.Add(k);
            }
            long diffed = sw.ElapsedMilliseconds;

            int stubbed = 0;
            if (stub) {
                foreach (var tree in patch.SyntaxTrees.ToList()) {
                    if (string.IsNullOrEmpty(tree.FilePath)) continue;
                    var key = HotReloadPaths.Norm(HotReloadPaths.MakeProjectRelative(tree.FilePath));
                    var stubTree = Stub(key, tree, olds.TryGetValue(key, out var o) ? o : tree, !news.ContainsKey(key));
                    if (stubTree == tree) continue;
                    patch = patch.ReplaceSyntaxTree(tree, stubTree);
                    stubbed++;
                }
            }
            long stubbedAt = sw.ElapsedMilliseconds;

            patch = RunGenerators(patch);
            long generated = sw.ElapsedMilliseconds;

            using (var pe = new MemoryStream())
            using (var pdb = new MemoryStream()) {
                EmitResult emit = patch.Emit(pe, pdb,
                    options: new EmitOptions(debugInformationFormat: DebugInformationFormat.PortablePdb));
                r.timing = $"bind {bound} diff {diffed - bound} stub {stubbedAt - diffed} ({stubbed} files) gen {generated - stubbedAt} emit {sw.ElapsedMilliseconds - generated}";
                if (!emit.Success && stubbed > 0) {
                    var plain = Build(trees, refs, changed, olds, files, mode, stub: false);
                    plain.timing = r.timing + "; again without stubs: " + plain.timing;
                    return plain;
                }
                if (!emit.Success) {
                    foreach (var d in emit.Diagnostics.Where(d => d.Severity == DiagnosticSeverity.Error).Take(20)) {
                        r.errors.Add(d.ToString());
                        r.errorIds.Add(d.Id);
                    }
                    return r;
                }
                r.peBytes = pe.ToArray();
                r.pdbBytes = pdb.ToArray();
                r.ok = true;
                r.accepted.AddRange(news);
                return r;
            }
        }

        SyntaxTree Stub(string key, SyntaxTree tree, SyntaxTree old, bool cacheable) {
            SyntaxTree baseline;
            HashSet<string> live;
            lock (sync) {
                if (cacheable && stubCache.TryGetValue(key, out var hit) && ReferenceEquals(hit.Key, tree)) return hit.Value;
                if (!baselineTrees.TryGetValue(key, out baseline)) return tree;
                if (!baselineMembers.TryGetValue(key, out live)) baselineMembers[key] = live = MemberIds(baseline);
            }
            var result = tree;
            if (ReferenceEquals(tree, baseline) || ShapeOf(tree) == BaselineShape(key)) {
                var since = ReferenceEquals(old, tree) || ReferenceEquals(old, baseline) ? null : MemberIds(old);
                var text = tree.GetText();
                var changes = new List<TextChange>();
                foreach (var member in tree.GetRoot().DescendantNodes().OfType<MemberDeclarationSyntax>()) {
                    var spans = BodySpans(member);
                    if (spans.Count == 0) continue;
                    var id = MemberId(member);
                    if (!live.Contains(id) || (since != null && !since.Contains(id))) continue;
                    foreach (var s in spans) changes.Add(new TextChange(s.Key, StubText(text, s.Key, s.Value, IsStaticConstructor(member))));
                }
                if (changes.Count > 0) result = CSharpSyntaxTree.ParseText(text.WithChanges(changes), parseOptions, path: tree.FilePath);
            }
            if (cacheable) lock (sync) stubCache[key] = new KeyValuePair<SyntaxTree, SyntaxTree>(tree, result);
            return result;
        }

        static HashSet<string> MemberIds(SyntaxTree tree) {
            var ids = new HashSet<string>(StringComparer.Ordinal);
            foreach (var member in tree.GetRoot().DescendantNodes().OfType<MemberDeclarationSyntax>())
                if (BodySpans(member).Count > 0) ids.Add(MemberId(member));
            return ids;
        }

        static string MemberId(MemberDeclarationSyntax member) {
            var parts = new List<string>();
            for (var p = member.Parent; p != null; p = p.Parent) {
                if (p is BaseTypeDeclarationSyntax t) parts.Add(t.Identifier.ValueText + (t is TypeDeclarationSyntax td && td.TypeParameterList != null ? "`" + td.TypeParameterList.Parameters.Count : ""));
                else if (p is BaseNamespaceDeclarationSyntax n) parts.Add(n.Name.ToString());
            }
            parts.Reverse();
            return string.Join(".", parts) + "|" + Normalize(member.ToString());
        }

        static List<KeyValuePair<TextSpan, bool>> BodySpans(MemberDeclarationSyntax member) {
            var spans = new List<KeyValuePair<TextSpan, bool>>();
            bool directives = false;
            void Add(SyntaxNode body, bool block) {
                if (body == null) return;
                if (body.ContainsDirectives) directives = true;
                else spans.Add(new KeyValuePair<TextSpan, bool>(body.Span, block));
            }
            if (member is BaseMethodDeclarationSyntax m) {
                if (m.Body != null) Add(m.Body, true);
                else if (!IsStaticConstructor(member)) Add(m.ExpressionBody?.Expression, false);
            } else if (member is BasePropertyDeclarationSyntax p) {
                var arrow = (p as PropertyDeclarationSyntax)?.ExpressionBody ?? (p as IndexerDeclarationSyntax)?.ExpressionBody;
                if (arrow != null) Add(arrow.Expression, false);
                else if (p.AccessorList != null) {
                    foreach (var a in p.AccessorList.Accessors) {
                        if (a.Body != null) Add(a.Body, true);
                        else Add(a.ExpressionBody?.Expression, false);
                    }
                }
            }
            if (directives) spans.Clear();
            return spans;
        }

        static bool IsStaticConstructor(MemberDeclarationSyntax member) =>
            member is ConstructorDeclarationSyntax c && c.Modifiers.Any(SyntaxKind.StaticKeyword);

        static string StubText(SourceText text, TextSpan span, bool block, bool empty = false) {
            int lines = 0;
            foreach (var c in text.ToString(span)) if (c == '\n') lines++;
            var pad = new string('\n', lines);
            return block ? (empty ? "{" : "{throw null;") + pad + "}" : "throw null" + pad;
        }

        static string Shape(SyntaxTree tree) {
            var sb = new StringBuilder();
            AppendShape(tree.GetRoot(), sb);
            return sb.ToString();
        }

        static void AppendShape(SyntaxNode node, StringBuilder sb) {
            foreach (var child in node.ChildNodesAndTokens()) {
                if (child.IsToken) {
                    sb.Append(child.AsToken().Text).Append(' ');
                    continue;
                }
                var n = child.AsNode();
                if (!IsBody(n)) AppendShape(n, sb);
            }
        }

        static bool IsBody(SyntaxNode n) {
            var p = n.Parent;
            if (n is BlockSyntax || n is ArrowExpressionClauseSyntax)
                return p is BaseMethodDeclarationSyntax || p is AccessorDeclarationSyntax || p is PropertyDeclarationSyntax || p is IndexerDeclarationSyntax;
            if (n is ConstructorInitializerSyntax) return true;
            if (n is EqualsValueClauseSyntax) {
                if (p is PropertyDeclarationSyntax) return true;
                return p is VariableDeclaratorSyntax && p.Parent?.Parent is FieldDeclarationSyntax f && !f.Modifiers.Any(SyntaxKind.ConstKeyword);
            }
            return false;
        }

        static List<string> TopLevelTypes(SyntaxTree tree, bool partialOnly) {
            var into = new List<string>();
            CollectTopLevel(tree.GetRoot(), "", partialOnly, into);
            return into;
        }

        static void CollectTopLevel(SyntaxNode node, string ns, bool partialOnly, List<string> into) {
            foreach (var child in node.ChildNodes()) {
                if (child is BaseNamespaceDeclarationSyntax n) {
                    var name = Regex.Replace(n.Name.ToString(), "\\s+", "");
                    CollectTopLevel(n, ns.Length == 0 ? name : ns + "." + name, partialOnly, into);
                } else if (child is BaseTypeDeclarationSyntax t) {
                    if (partialOnly && !t.Modifiers.Any(SyntaxKind.PartialKeyword)) continue;
                    var arity = t is TypeDeclarationSyntax td && td.TypeParameterList != null ? "`" + td.TypeParameterList.Parameters.Count : "";
                    var name = t.Identifier.ValueText + arity;
                    into.Add(ns.Length == 0 ? name : ns + "." + name);
                } else if (!partialOnly && child is DelegateDeclarationSyntax d) {
                    var arity = d.TypeParameterList != null ? "`" + d.TypeParameterList.Parameters.Count : "";
                    var name = d.Identifier.ValueText + arity;
                    into.Add(ns.Length == 0 ? name : ns + "." + name);
                }
            }
        }

        public void Accept(Result r) {
            if (r == null) return;
            foreach (var kv in r.accepted) {
                bool structural = ShapeOf(kv.Value) != BaselineShape(kv.Key);
                lock (sync) {
                    treesByPath[kv.Key] = kv.Value;
                    if (structural) dirty.Add(kv.Key);
                    else dirty.Remove(kv.Key);
                }
            }
        }

        SyntaxTree WithFieldInits(Compilation comp, SyntaxTree tree) {
            if (isNewField == null) return tree;
            var model = comp.GetSemanticModel(tree);
            var root = tree.GetRoot();
            var adds = new Dictionary<TypeDeclarationSyntax, List<MemberDeclarationSyntax>>();
            foreach (var type in root.DescendantNodes().OfType<TypeDeclarationSyntax>()) {
                if (!(type is ClassDeclarationSyntax) && !(type is StructDeclarationSyntax)) continue;
                if (!(model.GetDeclaredSymbol(type) is INamedTypeSymbol sym)) continue;
                bool generic = false;
                for (var c = sym; c != null; c = c.ContainingType) generic |= c.IsGenericType;
                if (generic) continue;
                var typeName = MetadataName(sym);
                foreach (var field in type.Members.OfType<FieldDeclarationSyntax>()) {
                    if (field.Modifiers.Any(SyntaxKind.ConstKeyword) || field.Modifiers.Any(SyntaxKind.FixedKeyword)) continue;
                    var fieldType = field.Declaration.Type.ToString();
                    foreach (var v in field.Declaration.Variables) {
                        if (v.Initializer == null || !isNewField(typeName, v.Identifier.ValueText)) continue;
                        var value = v.Initializer.Value is InitializerExpressionSyntax init ? $"new {fieldType} {init}" : v.Initializer.Value.ToString();
                        var member = SyntaxFactory.ParseMemberDeclaration($"static {fieldType} {PatchRebinder.InitPrefix}{v.Identifier.ValueText}() => {value};", options: parseOptions);
                        if (member == null || member.ContainsDiagnostics) continue;
                        if (!adds.TryGetValue(type, out var list)) adds[type] = list = new List<MemberDeclarationSyntax>();
                        list.Add(member);
                    }
                }
            }
            if (adds.Count == 0) return tree;
            var newRoot = root.ReplaceNodes(adds.Keys, (orig, rewritten) => rewritten.AddMembers(adds[orig].ToArray()));
            return tree.WithRootAndOptions(newRoot, tree.Options);
        }

        SyntaxTree Parse(string fullPath) {
            var text = SourceText.From(File.ReadAllText(fullPath), Encoding.UTF8);
            return CSharpSyntaxTree.ParseText(text, parseOptions, path: fullPath);
        }


        void CollectDeclaredTypeNames(Compilation comp, SyntaxTree tree, List<string> into) {
            var model = comp.GetSemanticModel(tree);
            foreach (var node in tree.GetRoot().DescendantNodes().OfType<BaseTypeDeclarationSyntax>()) {
                var sym = model.GetDeclaredSymbol(node) as INamedTypeSymbol;
                if (sym == null) continue;
                var name = MetadataName(sym);
                if (!into.Contains(name)) into.Add(name);
            }
        }

        static string MetadataName(INamedTypeSymbol sym) {
            var name = sym.MetadataName;
            var outer = sym.ContainingType;
            while (outer != null) { name = outer.MetadataName + "+" + name; outer = outer.ContainingType; }
            var ns = sym.ContainingNamespace;
            return (ns == null || ns.IsGlobalNamespace) ? name : ns.ToDisplayString() + "." + name;
        }

        void CollectChangedMethodKeys(SyntaxTree oldTree, SyntaxTree newTree, Compilation newComp, List<string> into, List<string> stateMachines) {
            var oldBodies = bodies.GetValue(oldTree, t => CollectMethodBodies(CSharpCompilation.Create("old.diff", new[] { t }, references, compilationOptions), t, null));
            var smKeys = new HashSet<string>();
            var newBodies = CollectMethodBodies(newComp, newTree, smKeys);
            bodies.Remove(newTree);
            bodies.Add(newTree, newBodies);
            foreach (var kv in newBodies) {
                if (!oldBodies.TryGetValue(kv.Key, out var oldBody) || oldBody != kv.Value) {
                    if (!into.Contains(kv.Key)) into.Add(kv.Key);
                    if (smKeys.Contains(kv.Key) && !stateMachines.Contains(kv.Key)) stateMachines.Add(kv.Key);
                }
            }
        }

        static Dictionary<string, string> CollectMethodBodies(Compilation comp, SyntaxTree tree, HashSet<string> stateMachineKeys) {
            var map = new Dictionary<string, string>();
            var model = comp.GetSemanticModel(tree);
            foreach (var node in tree.GetRoot().DescendantNodes()) {
                ISymbol sym = null;
                string body = null;
                bool stateMachine = false;
                if (node is BaseMethodDeclarationSyntax m) {
                    sym = model.GetDeclaredSymbol(m);
                    body = m.Body?.ToString() ?? m.ExpressionBody?.ToString();
                    stateMachine = m.Modifiers.Any(SyntaxKind.AsyncKeyword) || HasYield(m);
                } else if (node is AccessorDeclarationSyntax a) {
                    sym = model.GetDeclaredSymbol(a);
                    body = a.Body?.ToString() ?? a.ExpressionBody?.ToString();
                    stateMachine = HasYield(a);
                } else if (node is PropertyDeclarationSyntax p && p.ExpressionBody != null) {
                    sym = model.GetDeclaredSymbol(p)?.GetMethod;
                    body = p.ExpressionBody.ToString();
                } else if (node is IndexerDeclarationSyntax ix && ix.ExpressionBody != null) {
                    sym = model.GetDeclaredSymbol(ix)?.GetMethod;
                    body = ix.ExpressionBody.ToString();
                } else {
                    continue;
                }
                if (sym is IMethodSymbol ms && body != null) {
                    var key = MethodKey(ms);
                    map[key] = Normalize(body);
                    if (stateMachine) stateMachineKeys?.Add(key);
                }
            }
            return map;
        }

        static bool HasYield(SyntaxNode node) =>
            node.DescendantNodes().OfType<YieldStatementSyntax>().Any();

        static string MethodKey(IMethodSymbol ms) =>
            MetadataName(ms.ContainingType) + "|" + ms.MetadataName + "|" + ms.Parameters.Length;

        static string Normalize(string body) => Regex.Replace(body, "\\s+", " ").Trim();

        void BuildReferences(UnityAssembly target) {
            references.Clear();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            void Add(string path) {
                if (string.IsNullOrEmpty(path) || !File.Exists(path)) return;
                var key = Path.GetFileNameWithoutExtension(path);
                if (!seen.Add(key)) return;
                try {
                    references.Add(referenceCache.GetOrAdd(path, p => MetadataReference.CreateFromFile(p)));
                } catch { }
            }

            foreach (var dep in target.assemblyReferences) {
                if (dep.name == targetAssemblyName) continue;
                Add(ToFullPath(dep.outputPath));
            }
            foreach (var p in target.compiledAssemblyReferences) Add(p);

            foreach (var dir in SystemAssemblyDirectories()) {
                if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir)) continue;
                foreach (var dll in Directory.GetFiles(dir, "*.dll")) Add(dll);
            }
        }

        static IEnumerable<string> SystemAssemblyDirectories() {
            try {
#pragma warning disable CS0618
                var level = UnityEditor.PlayerSettings.GetApiCompatibilityLevel(
                    UnityEditor.EditorUserBuildSettings.selectedBuildTargetGroup);
#pragma warning restore CS0618
                return UnityCompilation.GetSystemAssemblyDirectories(level);
            } catch (Exception e) {
                Debug.LogWarning($"[HotReload] system assembly directories unavailable (non-fatal): {e.Message}");
                return Array.Empty<string>();
            }
        }

        void LoadGenerators(UnityAssembly target) {
            generators.Clear();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            void AddFrom(string dllPath) {
                if (string.IsNullOrEmpty(dllPath) || !File.Exists(dllPath)) return;
                if (!seen.Add(Path.GetFileNameWithoutExtension(dllPath))) return;
                try {
                    var asm = GeneratorRebind.Load(dllPath);
                    Type[] types;
                    try { types = asm.GetTypes(); }
                    catch (ReflectionTypeLoadException e) { types = e.Types.Where(t => t != null).ToArray(); }
                    foreach (var t in types) {
                        if (t == null || t.IsAbstract || !t.IsClass) continue;
                        try {
                            if (typeof(ISourceGenerator).IsAssignableFrom(t)) {
                                generators.Add((ISourceGenerator)Activator.CreateInstance(t));
                            } else if (typeof(IIncrementalGenerator).IsAssignableFrom(t)) {
                                var inst = Activator.CreateInstance(t);
                                var wrap = typeof(GeneratorExtensions).GetMethod("AsSourceGenerator");
                                if (wrap != null) generators.Add((ISourceGenerator)wrap.Invoke(null, new[] { inst }));
                            }
                        } catch { }
                    }
                } catch (Exception e) {
                    Debug.LogWarning($"[HotReload] generator {Path.GetFileName(dllPath)} unavailable (non-fatal): {e.Message}");
                }
            }

            try {
                var analyzerPaths = target.compilerOptions?.RoslynAnalyzerDllPaths;
                if (analyzerPaths != null) foreach (var p in analyzerPaths) AddFrom(p);
            } catch (Exception e) {
                Debug.LogWarning($"[HotReload] analyzer paths unavailable (non-fatal): {e.Message}");
            }

            foreach (var dir in BuiltinGeneratorDirectories()) {
                if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir)) continue;
                foreach (var dll in Directory.GetFiles(dir, "*.dll")) AddFrom(dll);
            }
            if (Environment.GetEnvironmentVariable("SATURA_DEBUG") == "1") Debug.Log($"[HotReload] {targetAssemblyName}: {generators.Count} source generators");
        }

        static IEnumerable<string> BuiltinGeneratorDirectories() {
            string contents;
            try { contents = UnityEditor.EditorApplication.applicationContentsPath; }
            catch { return Array.Empty<string>(); }
            if (string.IsNullOrEmpty(contents)) return Array.Empty<string>();
            return new[] {
                Path.Combine(contents, "Tools", "Unity.SourceGenerators"),
                Path.Combine(contents, "Tools", "Compilation", "Unity.SourceGenerators"),
            };
        }

        CSharpCompilation RunGenerators(CSharpCompilation comp) {
            if (generators.Count == 0) return comp;
            try {
                var driver = CSharpGeneratorDriver.Create(generators, parseOptions: parseOptions);
                driver.RunGeneratorsAndUpdateCompilation(comp, out var updated, out _);
                return (CSharpCompilation)updated;
            } catch (Exception e) {
                Debug.LogWarning($"[HotReload] source generators failed (non-fatal): {e.Message}");
                return comp;
            }
        }

        static string ToFullPath(string projectRelative) => HotReloadPaths.ToFull(projectRelative);
    }
}
