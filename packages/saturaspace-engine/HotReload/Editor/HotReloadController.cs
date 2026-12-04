using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using UnityEditor;
using UnityEngine;
using Debug = UnityEngine.Debug;
using UnityCompilation = UnityEditor.Compilation.CompilationPipeline;
using AssembliesType = UnityEditor.Compilation.AssembliesType;
using AssemblyFlags = UnityEditor.Compilation.AssemblyFlags;

namespace HotReloadPrototype.Editor {
    [InitializeOnLoad]
    internal static class HotReloadController {
        public const string TargetAssembly = "Assembly-CSharp";
        const string EnabledPref = "HotReloadPrototype.Enabled";
        const string ScriptCompileDuringPlayPref = "ScriptCompilationDuringPlay";
        const string ExcludedAssemblyPrefix = "SaturaSpace";
        static readonly TimeSpan SettleDelay = TimeSpan.FromMilliseconds(50);
        const long SlowPatchMs = 1000;

        static readonly bool IsVirtualProjectClone =
            Array.IndexOf(Environment.GetCommandLineArgs(), "--virtual-project-clone") >= 0;

        sealed class AssemblyTarget {
            public string name;
            public Assembly live;
            public PatchCompiler compiler;
            public volatile bool prewarmed;
            public string initError;
        }

        static readonly List<FileSystemWatcher> watchers = new List<FileSystemWatcher>();
        static readonly Dictionary<string, AssemblyTarget> targets =
            new Dictionary<string, AssemblyTarget>(StringComparer.OrdinalIgnoreCase);
        static Dictionary<string, string> assemblyByScriptKey;
        static Dictionary<string, string> scriptFullPathByKey;
        static HashSet<string> patchableAssemblies;
        static ConcurrentDictionary<string, string> baselineText;
        static Task baselineCapture;
        static volatile bool baselineReady;
        static bool sessionActive;

        static readonly HashSet<string> reportedKept = new HashSet<string>(StringComparer.Ordinal);
        static int patchCount;
        static readonly HashSet<string> compileFailed = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        static readonly HashSet<string> retrying = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        static readonly object gate = new object();
        static readonly Dictionary<string, DateTime> pending = new Dictionary<string, DateTime>(StringComparer.OrdinalIgnoreCase);

        static readonly HashSet<string> RunOnceMessages = new HashSet<string>(StringComparer.Ordinal) {
            "Awake", "OnEnable", "Reset", "Start", "OnValidate",
        };

        static HotReloadController() {
            if (IsImportWorkerProcess() || !SaturaSpace.SaturaLaunch.Managed) return;
            EditorApplication.playModeStateChanged += OnPlayModeChanged;
            EditorApplication.update += Update;
        }

        static bool IsImportWorkerProcess() {
            try { return AssetDatabase.IsAssetImportWorkerProcess(); }
            catch { return false; }
        }

        public static bool Enabled {
            get => EditorPrefs.GetBool(EnabledPref, false);
            set {
                EditorPrefs.SetBool(EnabledPref, value);
                if (EditorApplication.isPlaying) {
                    if (value && !sessionActive) StartSession();
                    else if (!value && sessionActive) StopSession();
                }
            }
        }

        public static void PatchFiles(string[] fullPaths) {
            if (fullPaths == null || fullPaths.Length == 0) return;
            if (!sessionActive && Enabled && EditorApplication.isPlaying) StartSession();
            if (!sessionActive) {
                Debug.LogWarning("[HotReload] live patch requested but no active session — arm hot-reload and enter Play first.");
                return;
            }
            foreach (var path in fullPaths) {
                if (string.IsNullOrEmpty(path)) continue;
                try {
                    if (!TryDispatch(path, deferUntilPrewarmed: true)) Enqueue(path);
                } catch (Exception e) {
                    Debug.LogWarning($"[HotReload] error patching {Path.GetFileName(path)}: {e}");
                }
            }
        }

        static void OnPlayModeChanged(PlayModeStateChange state) {
            if (state == PlayModeStateChange.EnteredPlayMode) {
                if (Enabled) StartSession();
            } else if (state == PlayModeStateChange.ExitingPlayMode) {
                StopSession();
            }
        }

        static void StartSession() {
            if (sessionActive) return;

            if (EditorPrefs.GetInt(ScriptCompileDuringPlayPref, 0) != 1) {
                Debug.LogWarning("[HotReload] 'Script Changes While Playing' is not 'Recompile After Finished Playing', so Unity may recompile and drop patches mid-play. Set it in Preferences > General.");
            }

            if (UnityCompilation.codeOptimization == UnityEditor.Compilation.CodeOptimization.Release
                && Environment.GetEnvironmentVariable("MONO_INLINELIMIT") != "0") {
                Debug.LogWarning("[HotReload] editor code optimization is Release — Mono inlines small methods and patched helpers may not reach existing callers. "
                    + "Switch to Debug (Edit > Preferences or the bottom-right debug icon), or launch the editor with MONO_INLINELIMIT=0.");
            }

            BuildScriptIndex();
            if (assemblyByScriptKey.Count == 0) {
                Debug.LogWarning("[HotReload] no user script assemblies found — nothing to patch. (Add a script under Assets/ first.)");
                assemblyByScriptKey = null;
                patchableAssemblies = null;
                return;
            }

            targets.Clear();
            CaptureBaseline();
            if (patchableAssemblies.Contains(TargetAssembly)) GetOrCreateTarget(TargetAssembly);

            lock (gate) pending.Clear();
            if (!IsVirtualProjectClone) StartWatchers();
            sessionActive = true;
            Debug.Log("[HotReload] session started — edit a method body and save while playing."
                + (IsVirtualProjectClone ? " (clone: patched on demand by the orchestrator)" : ""));
        }

        static void StopSession() {
            if (!sessionActive && watchers.Count == 0) return;
            StopWatchers();
            Detourer.UndoAll();
            targets.Clear();
            assemblyByScriptKey = null;
            scriptFullPathByKey = null;
            patchableAssemblies = null;
            baselineText = null;
            baselineCapture = null;
            baselineReady = false;
            sessionActive = false;
            reportedKept.Clear();
            compileFailed.Clear();
            retrying.Clear();
            HotReloadPrototype.HotReloadFields.Clear();
            lock (gate) pending.Clear();
        }

        static void BuildScriptIndex() {
            assemblyByScriptKey = new Dictionary<string, string>(StringComparer.Ordinal);
            scriptFullPathByKey = new Dictionary<string, string>(StringComparer.Ordinal);
            patchableAssemblies = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var a in UnityCompilation.GetAssemblies(AssembliesType.Editor)) {
                if ((a.flags & AssemblyFlags.EditorAssembly) != 0) continue;
                if (a.name.StartsWith(ExcludedAssemblyPrefix, StringComparison.OrdinalIgnoreCase)) continue;
                patchableAssemblies.Add(a.name);
                foreach (var f in a.sourceFiles) {
                    var key = HotReloadPaths.Norm(f);
                    assemblyByScriptKey[key] = a.name;
                    scriptFullPathByKey[key] = HotReloadPaths.ToFull(f);
                }
            }
        }

        static void CaptureBaseline() {
            baselineText = new ConcurrentDictionary<string, string>(StringComparer.Ordinal);
            baselineReady = false;
            var files = scriptFullPathByKey.ToArray();
            var snap = baselineText;
            baselineCapture = Task.Run(() => {
                foreach (var kv in files) {
                    try { snap[kv.Key] = File.ReadAllText(kv.Value); } catch { }
                }
                baselineReady = true;
            });
        }

        static string RouteToAssembly(string fullPath) {
            var rel = HotReloadPaths.MakeProjectRelative(fullPath);
            if (assemblyByScriptKey.TryGetValue(HotReloadPaths.Norm(rel), out var name)) return name;
            try {
                var fromPipeline = UnityCompilation.GetAssemblyNameFromScriptPath(rel.Replace('\\', '/'));
                if (string.IsNullOrEmpty(fromPipeline)) return null;
                if (fromPipeline.EndsWith(".dll", StringComparison.OrdinalIgnoreCase))
                    fromPipeline = fromPipeline.Substring(0, fromPipeline.Length - 4);
                return patchableAssemblies.Contains(fromPipeline) ? fromPipeline : null;
            } catch {
                return null;
            }
        }

        static AssemblyTarget GetOrCreateTarget(string assemblyName) {
            if (targets.TryGetValue(assemblyName, out var existing)) return existing;
            var t = new AssemblyTarget { name = assemblyName };
            targets[assemblyName] = t;
            t.live = AppDomain.CurrentDomain.GetAssemblies().FirstOrDefault(a =>
                !a.IsDynamic && SafeName(a) == assemblyName && !string.IsNullOrEmpty(SafeLocation(a)));
            if (t.live == null) {
                t.initError = $"assembly '{assemblyName}' is not loaded";
                return t;
            }
            var c = new PatchCompiler(assemblyName) { livePath = SafeLocation(t.live) };
            var live = t.live;
            c.isNewField = (typeName, field) => {
                try {
                    var lt = live.GetType(typeName, false);
                    return lt != null && lt.GetField(field, BindingFlags.Instance | BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly) == null;
                } catch {
                    return false;
                }
            };
            var snap = baselineText;
            var capture = baselineCapture;
            var err = c.Initialize(snap == null ? (Func<string, string>)null : k => {
                if (!snap.TryGetValue(k, out var text) && capture != null && !capture.IsCompleted) {
                    capture.Wait();
                    snap.TryGetValue(k, out text);
                }
                return text;
            });
            if (err != null) {
                t.initError = err;
                return t;
            }
            t.compiler = c;
            Task.Run(() => {
                try {
                    var warm = c.Prewarm();
                    if (warm != null) PatchRebinder.Run(warm.peBytes, warm.pdbBytes, live, c.ReferencePaths, warm.changedTypeMetadataNames);
                } catch (Exception e) {
                    Debug.LogWarning($"[HotReload] prewarm failed (non-fatal): {e.Message}");
                } finally {
                    t.prewarmed = true;
                }
            });
            return t;
        }

        static bool TryDispatch(string fullPath, bool deferUntilPrewarmed) {
            var assemblyName = RouteToAssembly(fullPath);
            if (assemblyName == null) {
                LogSkipped(fullPath);
                return true;
            }
            if (!targets.ContainsKey(assemblyName) && !baselineReady) return false;
            var t = GetOrCreateTarget(assemblyName);
            if (t.initError != null) {
                Debug.LogWarning($"[HotReload] error patching {Path.GetFileName(fullPath)}: {t.initError}");
                return true;
            }
            if (deferUntilPrewarmed && !t.prewarmed) return false;
            ProcessSaves(new List<string> { fullPath }, t);
            return true;
        }

        static void LogSkipped(string fullPath) =>
            Debug.Log($"[HotReload] {Path.GetFileName(fullPath)} skipped — not part of any patchable assembly.");

        static void StartWatchers() {
            StopWatchers();
            AddWatcher(Application.dataPath);
            var packages = Path.Combine(HotReloadPaths.ProjectRoot, "Packages");
            if (Directory.Exists(packages)) AddWatcher(packages);
        }

        static void AddWatcher(string root) {
            var w = new FileSystemWatcher(root, "*.cs") {
                IncludeSubdirectories = true,
                NotifyFilter = NotifyFilters.LastWrite | NotifyFilters.Size | NotifyFilters.FileName,
            };
            FileSystemEventHandler onChange = (s, e) => Enqueue(e.FullPath);
            w.Changed += onChange;
            w.Created += onChange;
            w.Renamed += (s, e) => Enqueue(e.FullPath);
            w.EnableRaisingEvents = true;
            watchers.Add(w);
        }

        static void StopWatchers() {
            foreach (var w in watchers) {
                try { w.EnableRaisingEvents = false; w.Dispose(); } catch { }
            }
            watchers.Clear();
        }

        static void Enqueue(string fullPath) {
            if (string.IsNullOrEmpty(fullPath) || !fullPath.EndsWith(".cs", StringComparison.OrdinalIgnoreCase)) return;
            var rel = HotReloadPaths.Norm(HotReloadPaths.MakeProjectRelative(fullPath));
            foreach (var seg in rel.Split('/')) {
                if (seg.Length == 0) continue;
                if (seg[0] == '.' || seg[seg.Length - 1] == '~') return;
            }
            lock (gate) pending[fullPath] = DateTime.UtcNow;
        }

        static void Update() {
            if (!sessionActive) return;

            List<string> ready = null;
            lock (gate) {
                if (pending.Count == 0) return;
                var now = DateTime.UtcNow;
                foreach (var kv in pending) {
                    if (now - kv.Value >= SettleDelay) (ready ??= new List<string>()).Add(kv.Key);
                }
                if (ready != null) foreach (var p in ready) pending.Remove(p);
            }
            if (ready == null) return;

            var groups = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);
            foreach (var path in ready) {
                var assemblyName = RouteToAssembly(path);
                if (assemblyName == null) {
                    LogSkipped(path);
                    continue;
                }
                if (!groups.TryGetValue(assemblyName, out var group)) groups[assemblyName] = group = new List<string>();
                group.Add(path);
            }
            foreach (var kv in groups) {
                try {
                    if (!targets.ContainsKey(kv.Key) && !baselineReady) {
                        Requeue(kv.Value);
                        continue;
                    }
                    var t = GetOrCreateTarget(kv.Key);
                    if (t.initError != null) {
                        foreach (var p in kv.Value) Debug.LogWarning($"[HotReload] error patching {Path.GetFileName(p)}: {t.initError}");
                        continue;
                    }
                    if (!t.prewarmed) {
                        Requeue(kv.Value);
                        continue;
                    }
                    ProcessSaves(kv.Value, t);
                } catch (Exception e) {
                    Debug.LogWarning($"[HotReload] error patching {string.Join(", ", kv.Value.Select(Path.GetFileName))}: {e}");
                }
            }
        }

        static void Requeue(List<string> paths) {
            lock (gate) foreach (var p in paths) pending[p] = DateTime.UtcNow;
        }

        static void ProcessSaves(List<string> paths, AssemblyTarget t) {
            if (paths.Count > 1 && TryPatch(paths, t, batch: true)) return;
            foreach (var p in paths) TryPatch(new List<string> { p }, t, batch: false);
        }

        static bool TryPatch(List<string> paths, AssemblyTarget t, bool batch) {
            string file = string.Join(", ", paths.Select(Path.GetFileName));
            bool retry = !batch && retrying.Remove(paths[0]);
            var sw = Stopwatch.StartNew();
            long waited = 0;
            try { waited = Math.Max(0, (long)(DateTime.UtcNow - File.GetLastWriteTimeUtc(paths[0])).TotalMilliseconds); } catch { }
            var res = t.compiler.CompilePatch(paths);
            long compiled = sw.ElapsedMilliseconds;
            long rebound = compiled, loaded = compiled, prepared = compiled;
            void Timing(string outcome) {
                if (!PatchCompiler.Debugging && waited + sw.ElapsedMilliseconds < SlowPatchMs) return;
                Debug.Log($"[HotReload] timing {file}: {outcome} {res.mode} in {sw.ElapsedMilliseconds} ms, {waited} ms after the save; compile {compiled} ({res.timing})"
                    + $", rebind {rebound - compiled}, load {loaded - rebound}, prepare {prepared - loaded}, apply {sw.ElapsedMilliseconds - prepared}"
                    + (res.fastError != null && res.mode != "fast" ? $"; fast path not used: {res.fastError}" : ""));
            }
            if (!res.ok) {
                Timing("failed");
                if (batch) return false;
                if (res.errors.Count > 0) {
                    if (!retry) {
                        var group = compileFailed.Where(f => !string.Equals(f, paths[0], StringComparison.OrdinalIgnoreCase) && File.Exists(f) && RouteToAssembly(f) == t.name).ToList();
                        if (group.Count > 0) {
                            group.Insert(0, paths[0]);
                            if (TryPatch(group, t, batch: true)) return true;
                        }
                    }
                    Debug.LogError($"[HotReload] compile errors in {file}: {res.errors[0]}"
                        + (res.errors.Count > 1 ? $" (+{res.errors.Count - 1} more)\n  " + string.Join("\n  ", res.errors.Skip(1)) : ""));
                    if (!retry) compileFailed.Add(paths[0]);
                } else if (res.note != null) {
                    LogSkipped(paths[0]);
                }
                return true;
            }

            byte[] pe = res.peBytes, pdb = res.pdbBytes;
            PatchRebinder.Output rebind = null;
            try {
                rebind = PatchRebinder.Run(pe, pdb, t.live, t.compiler.ReferencePaths, res.changedTypeMetadataNames);
                pe = rebind.pe;
                pdb = rebind.pdb;
            } catch (Exception e) {
                Debug.LogWarning($"[HotReload] {file}: could not bind the patch to the running {t.name} — "
                    + $"patched code will see its own copies of statics and types: {e}");
            }

            rebound = sw.ElapsedMilliseconds;
            if (rebind != null && rebind.blocked.Count > 0) {
                if (batch) return false;
                Refuse(file, "It changes members in a way the running game can't take", rebind.blocked);
                return true;
            }

            Assembly patchAsm = Assembly.Load(pe, pdb);
            if (rebind != null) PatchRebinder.AfterLoad(patchAsm, rebind);
            loaded = sw.ElapsedMilliseconds;

            var skipped = new List<string>();
            var pairs = MethodMatcher.Match(patchAsm, t.live, res.changedTypeMetadataNames, skipped);

            var changed = new HashSet<string>(res.changedMethodKeys);
            pairs.RemoveAll(p => !changed.Contains(MethodKey(p.live)));
            var stuck = Unpatchable(t.live, res.changedMethodKeys, pairs);
            if (stuck.Count > 0)
                Debug.LogWarning($"[HotReload] {file}: these changes can't patch into the running game and wait for unity.restart(): " + string.Join(", ", stuck));

            var broken = new List<string>();
            foreach (var p in pairs) {
                if (!Detourer.Prepare(p.patch, out var err)) broken.Add($"{p.patch.DeclaringType?.Name}.{p.patch.Name}: {err}");
            }
            prepared = sw.ElapsedMilliseconds;
            if (broken.Count > 0) {
                if (batch) return false;
                Refuse(file, "These methods do not compile against the running game", broken);
                return true;
            }

            if (rebind != null) {
                RegisterSideFields(patchAsm, rebind);
                var fields = rebind.sideFields.Select(f => f.typeName + "." + f.field).Where(k => reportedKept.Add(k)).ToList();
                if (fields.Count > 0)
                    Debug.Log($"[HotReload] {file}: new field(s) kept beside each object until the next restart, starting at their initializer (the inspector doesn't show them): " + string.Join(", ", fields));
                var fresh = rebind.keptInPatch.Where(k => reportedKept.Add(k)).ToList();
                if (fresh.Count > 0)
                    Debug.Log($"[HotReload] {file}: added " + string.Join(", ", fresh)
                        + ". Patched code calls them; reflection, SendMessage and Invoke by name see them only after a restart.");
                foreach (var n in rebind.notes)
                    if (reportedKept.Add(n)) Debug.LogWarning($"[HotReload] {file}: {n}.");
            }

            int applied = 0;
            int runOnce = 0;
            var failures = new List<string>();
            var appliedKeys = new HashSet<string>();
            foreach (var p in pairs) {
                if (Detourer.Apply(p.live, p.patch, out var err)) {
                    applied++;
                    appliedKeys.Add(MethodKey(p.live));
                    if (RunOnceMessages.Contains(p.live.Name)) runOnce++;
                } else {
                    failures.Add($"{p.patch.DeclaringType?.Name}.{p.patch.Name}: {err}");
                }
            }
            if (failures.Count == 0) t.compiler.Accept(res);
            Timing(failures.Count == 0 ? "applied" : "partial");

            string note = runOnce > 0
                ? $" ({runOnce} run-once lifecycle method(s) patched — affects objects spawned after this patch.)"
                : "";
            if (applied > 0) HotReloadDispatcher.Dispatch();
            if (failures.Count > 0) {
                Debug.LogError($"[HotReload] {file} NOT applied in full — {applied} method(s) patched, {failures.Count} still run the old code: "
                    + string.Join("; ", failures) + "\nStop Play and refresh to load this change.");
            } else {
                foreach (var path in paths) {
                    var name = Path.GetFileName(path);
                    compileFailed.Remove(path);
                    var keys = res.methodKeysByFile.TryGetValue(name, out var k) ? k : new List<string>();
                    var mine = pairs.Where(p => keys.Contains(MethodKey(p.live)) && appliedKeys.Contains(MethodKey(p.live)))
                        .Select(p => $"{p.live.DeclaringType?.Name}.{p.live.Name}").Distinct().ToList();
                    if (mine.Count > 0) {
                        patchCount++;
                        Debug.Log($"[HotReload] {name} → patched {mine.Count} changed method(s): {string.Join(", ", mine.Take(8))}{(mine.Count > 8 ? ", …" : "")} (patch {patchCount}, {waited + sw.ElapsedMilliseconds} ms after the save).{note}");
                    } else {
                        Debug.Log($"[HotReload] {name} compiled — no method-body changes to patch.");
                    }
                }
            }
            if (res.changedStateMachineKeys.Count > 0) {
                Debug.LogWarning($"[HotReload] {file}: {res.changedStateMachineKeys.Count} coroutine/async body change(s) — a RUNNING coroutine keeps its old state machine and will NOT pick this up; only coroutines started after the patch use the new body.");
            }
            if (applied > 0 && failures.Count == 0 && compileFailed.Count > 0) {
                foreach (var f in compileFailed) {
                    retrying.Add(f);
                    Enqueue(f);
                }
                compileFailed.Clear();
            }
            return true;
        }

        static List<string> Unpatchable(Assembly live, List<string> changedKeys, List<MethodMatcher.Pair> pairs) {
            var applied = new HashSet<string>(pairs.Select(p => MethodKey(p.live)));
            var stuck = new List<string>();
            const BindingFlags flags = BindingFlags.Instance | BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;
            foreach (var key in changedKeys) {
                if (applied.Contains(key)) continue;
                var parts = key.Split('|');
                if (parts.Length != 3 || !int.TryParse(parts[2], out var arity)) continue;
                Type type;
                try { type = live.GetType(parts[0], false); } catch { type = null; }
                if (type == null) continue;
                var name = parts[1];
                string kind = null;
                if (name == ".ctor" || name == ".cctor") kind = "constructor or field initializer";
                else if (type.ContainsGenericParameters) kind = "method of a generic type";
                else {
                    MethodInfo[] methods;
                    try { methods = type.GetMethods(flags).Where(m => m.Name == name && m.GetParameters().Length == arity).ToArray(); } catch { methods = Array.Empty<MethodInfo>(); }
                    if (methods.Length > 0 && methods.All(m => m.IsGenericMethodDefinition)) kind = "generic method";
                }
                if (kind != null) stuck.Add($"{type.Name}.{name} ({kind})");
            }
            return stuck;
        }

        static void RegisterSideFields(Assembly patchAsm, PatchRebinder.Output rebind) {
            const BindingFlags flags = BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.DeclaredOnly;
            foreach (var f in rebind.sideFields) {
                MethodInfo init = null;
                try { init = patchAsm.GetType(f.typeName, false)?.GetMethod(PatchRebinder.InitPrefix + f.field, flags, null, Type.EmptyTypes, null); }
                catch { }
                HotReloadPrototype.HotReloadFields.SetInit(f.key, init == null ? (Func<object>)null : () => init.Invoke(null, null));
            }
        }

        static void Refuse(string file, string why, IEnumerable<string> items) =>
            Debug.LogError($"[HotReload] {file} NOT applied — the game still runs the old code. {why}: "
                + string.Join("; ", items) + "\nStop Play and refresh to load this change.");

        static string SafeName(Assembly a) { try { return a.GetName().Name; } catch { return null; } }
        static string SafeLocation(Assembly a) { try { return a.Location; } catch { return null; } }

        static string MethodKey(MethodBase m) =>
            (m.DeclaringType?.FullName ?? "?") + "|" + m.Name + "|" + m.GetParameters().Length;
    }
}
