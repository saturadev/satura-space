using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Text;
using SaturaSpace;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using Object = UnityEngine.Object;

public static partial class MCPTestBridge
{
    const string SS_POSE_NAME = "satura.poses.name";
    const string SS_POSE_KEY = "satura.poses.key";
    const string SS_POSE_GROUP = "satura.poses.group";
    const string SS_POSE_SHOWN = "satura.poses.shown";
    const string SS_POSE_LABELS = "satura.poses.labels";
    const double POSE_EMIT = 0.1;
    const double POSE_REBUILD = 0.4;
    const double POSE_REBUILD_SOON = 0.05;
    const int POSE_UNDO_MAX = 200;

    [Serializable]
    class PoseArgs
    {
        public string session;
        public string op;
        public string name;
        public string key;
        public string group;
        public string id;
        public string gesture;
        public float value;
        public int index;
        public bool flag;
    }

    [Serializable]
    class PoseCommand
    {
        public int id;
        public PoseArgs args;
    }

    sealed class PoseUndoStep
    {
        public readonly List<Object> Owners = new List<Object>();
        public readonly List<string> Jsons = new List<string>();
        public string Store;
        public string StoreJson;
        public bool StoreDirty;
    }

    static SaturaPoseBoard _poseBoard;
    static SaturaStaging _poseStaging;
    static double _poseBuiltAt = -10;
    static string _poseError = "";
    static string _poseName;
    static string _poseKey = "";
    static string _poseGroup = "";
    static string _poseHint = "";
    static string _poseManualHold;
    static string _poseAsked;
    static string _poseLastHolding;
    static string _poseGesture;
    static string _poseAppliedShots;
    static bool _poseShown;
    static bool _poseLabels = true;
    static bool _poseRestored;
    static int _poseGestures;
    static List<SaturaStaging> _poseStagings = new List<SaturaStaging>();
    static double _poseStagingsAt = -10;
    static readonly List<PoseUndoStep> _poseUndo = new List<PoseUndoStep>();
    static readonly List<PoseUndoStep> _poseRedo = new List<PoseUndoStep>();
    static readonly Dictionary<Object, string> _poseClean = new Dictionary<Object, string>();
    static readonly HashSet<Object> _poseTouched = new HashSet<Object>();
    static readonly HashSet<string> _poseStores = new HashSet<string>();
    static readonly Dictionary<Type, bool> _poseTypes = new Dictionary<Type, bool>();
    static readonly Dictionary<string, string> _poseGroups = new Dictionary<string, string>();
    static readonly Dictionary<string, string> _poseSent = new Dictionary<string, string>();
    static readonly Dictionary<string, double> _poseAt = new Dictionary<string, double>();

    [InitializeOnLoadMethod]
    static void InitPoseBoard()
    {
        if (Inert) return;
        EditorApplication.playModeStateChanged += _ =>
        {
            _poseBoard = null;
            _poseStaging = null;
            _poseStagingsAt = -10;
            _poseManualHold = null;
            _poseAppliedShots = null;
            _poseSent.Clear();
        };
    }

    static void PoseRestore()
    {
        if (_poseRestored) return;
        _poseRestored = true;
        _poseName = SessionState.GetString(SS_POSE_NAME, "");
        _poseKey = SessionState.GetString(SS_POSE_KEY, "");
        _poseGroup = SessionState.GetString(SS_POSE_GROUP, "");
        _poseShown = SessionState.GetBool(SS_POSE_SHOWN, false);
        _poseLabels = SessionState.GetBool(SS_POSE_LABELS, true);
    }

    static void PoseRemember()
    {
        SessionState.SetString(SS_POSE_NAME, _poseName ?? "");
        SessionState.SetString(SS_POSE_KEY, _poseKey ?? "");
        SessionState.SetString(SS_POSE_GROUP, _poseGroup ?? "");
        SessionState.SetBool(SS_POSE_SHOWN, _poseShown);
        SessionState.SetBool(SS_POSE_LABELS, _poseLabels);
    }

    static bool PoseDeclares(Type t)
    {
        if (_poseTypes.TryGetValue(t, out var known)) return known;
        var m = t.GetMethod("Poses", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public, null, new[] { typeof(SaturaPoseBoard) }, null);
        known = m != null && m.DeclaringType != typeof(SaturaStaging);
        _poseTypes[t] = known;
        return known;
    }

    static List<SaturaStaging> PoseStagings()
    {
        double now = EditorApplication.timeSinceStartup;
        if (now - _poseStagingsAt < 0.5 && _poseStagings.All(s => s != null)) return _poseStagings;
        _poseStagingsAt = now;
        try { _poseStagings = SaturaHandles.LiveStagings().Where(s => PoseDeclares(s.GetType())).ToList(); }
        catch (Exception e)
        {
            _poseStagings = new List<SaturaStaging>();
            _poseError = e.GetType().Name + ": " + e.Message;
        }
        return _poseStagings;
    }

    static SaturaStaging PoseStagingNow()
    {
        PoseRestore();
        var all = PoseStagings();
        if (all.Count == 0) return null;
        return all.FirstOrDefault(s => s.name == _poseName) ?? all[0];
    }

    static void PoseInvalidate(bool now)
    {
        if (now) _poseBuiltAt = -10;
        else _poseBuiltAt = Math.Min(_poseBuiltAt, EditorApplication.timeSinceStartup - POSE_REBUILD + POSE_REBUILD_SOON);
    }

    static SaturaPoseBoard PoseBoardNow()
    {
        var staging = PoseStagingNow();
        if (staging == null)
        {
            _poseBoard = null;
            _poseStaging = null;
            return null;
        }
        double now = EditorApplication.timeSinceStartup;
        if (_poseBoard != null && _poseStaging == staging && now - _poseBuiltAt < POSE_REBUILD) return _poseBoard;
        _poseBuiltAt = now;
        _poseStaging = staging;
        try
        {
            _poseBoard = staging.PoseBoard();
            _poseError = "";
        }
        catch (Exception e)
        {
            var inner = e is TargetInvocationException && e.InnerException != null ? e.InnerException : e;
            _poseBoard = null;
            _poseError = staging.name + " could not list its poses: " + inner.GetType().Name + ": " + inner.Message;
        }
        if (_poseBoard != null) PoseSync(_poseBoard);
        return _poseBoard;
    }

    static string PoseCall(Func<string> f)
    {
        if (f == null) return null;
        try
        {
            var v = f();
            return string.IsNullOrEmpty(v) ? null : v;
        }
        catch { return null; }
    }

    static string PoseHolding(SaturaPoseBoard b) => b.Hold == null ? _poseManualHold : b.Holding != null ? PoseCall(b.Holding) : _poseAsked;

    static void PoseAskHold(SaturaPoseBoard b, string key)
    {
        _poseAsked = string.IsNullOrEmpty(key) ? null : key;
        if (b != null && b.Hold != null) b.Hold(_poseAsked);
    }

    static string PoseHeldOn(SaturaPoseBoard b) => b.Hold != null ? PoseCall(b.HeldOn) : _poseManualHold;

    static bool PoseEditable(SaturaPoseBoard b)
    {
        if (b == null) return false;
        if (b.Hold == null) return true;
        return !string.IsNullOrEmpty(_poseKey) && PoseHeldOn(b) == _poseKey;
    }

    static string PoseGroupMemo(SaturaPoseBoard b) => (b.Staging != null ? b.Staging.name : "") + "/" + b.Variant + "/" + _poseKey;

    static void PoseSync(SaturaPoseBoard b)
    {
        var holding = PoseHolding(b);
        if (b.Find(_poseKey) == null)
        {
            var first = b.Find(holding ?? "") ?? b.Keys.FirstOrDefault(k => !k.Wrap && string.IsNullOrEmpty(k.Inside) && k.Groups.Count > 0) ?? b.Keys.FirstOrDefault();
            _poseKey = first != null ? first.Id : "";
        }
        if (holding != _poseLastHolding)
        {
            _poseLastHolding = holding;
            if (holding != null && b.Find(holding) != null) _poseKey = holding;
        }
        var key = b.Find(_poseKey);
        if (key == null)
        {
            _poseGroup = "";
            return;
        }
        if (!key.Groups.Any(g => g.Id == _poseGroup))
        {
            _poseGroup = _poseGroups.TryGetValue(PoseGroupMemo(b), out var was) && key.Groups.Any(g => g.Id == was) ? was : key.Groups.Count > 0 ? key.Groups[0].Id : "";
        }
    }

    static SaturaPoseGroup PoseGroupNow(SaturaPoseBoard b)
    {
        var key = b != null ? b.Find(_poseKey) : null;
        return key != null ? key.Groups.FirstOrDefault(g => g.Id == _poseGroup) : null;
    }

    static SaturaPoseHandle PoseHandle(SaturaPoseBoard b, string id)
    {
        if (b == null || string.IsNullOrEmpty(id)) return null;
        foreach (var k in b.Keys)
        {
            foreach (var t in k.Times)
                if (t.Id == id) return t;
            foreach (var g in k.Groups)
                foreach (var h in g.Handles)
                    if (h.Id == id) return h;
        }
        return null;
    }

    static string PoseScenario(SaturaPoseBoard b)
    {
        if (b == null || b.Staging == null) return null;
        if (b.Hold == null && string.IsNullOrEmpty(b.Scenario)) return null;
        try { return SaturaHandles.ScenarioPath(b.Staging, b.Scenario); }
        catch { return null; }
    }

    static bool PoseRunning(SaturaPoseBoard b) => b != null && b.Staging != null && Application.isPlaying && !string.IsNullOrEmpty(b.Staging.RunningScenario);

    static void PoseRedraw()
    {
        foreach (var s in _tuners.Values) s.Dirty = true;
        _poseSent.Clear();
        SignalEditorTick();
    }

    static string PoseNewGesture() => "p" + (++_poseGestures).ToString(Inv);

    static string PoseSnapshot(Object owner)
    {
        var t = owner as Transform;
        if (t == null) return EditorJsonUtility.ToJson(owner);
        var p = t.localPosition;
        var r = t.localRotation;
        var s = t.localScale;
        return string.Join("|", new[] { p.x, p.y, p.z, r.x, r.y, r.z, r.w, s.x, s.y, s.z }.Select(v => v.ToString("R", Inv)));
    }

    static void PoseRestoreSnapshot(Object owner, string json)
    {
        var t = owner as Transform;
        if (t == null)
        {
            EditorJsonUtility.FromJsonOverwrite(json, owner);
            return;
        }
        var v = json.Split('|').Select(x => float.Parse(x, Inv)).ToArray();
        if (v.Length < 10) return;
        t.localPosition = new Vector3(v[0], v[1], v[2]);
        t.localRotation = new Quaternion(v[3], v[4], v[5], v[6]);
        t.localScale = new Vector3(v[7], v[8], v[9]);
    }

    static PoseUndoStep PoseCapture(IEnumerable<Object> owners, string store)
    {
        var step = new PoseUndoStep();
        foreach (var o in owners)
        {
            if (o == null || step.Owners.Contains(o)) continue;
            step.Owners.Add(o);
            step.Jsons.Add(PoseSnapshot(o));
        }
        if (!string.IsNullOrEmpty(store))
        {
            step.Store = store;
            step.StoreJson = SaturaPoseStore.Json(store);
            step.StoreDirty = SaturaPoseStore.IsDirty(store);
        }
        return step;
    }

    static void PoseNoteClean(IEnumerable<Object> owners)
    {
        foreach (var o in owners)
            if (o != null && !_poseClean.ContainsKey(o) && !EditorUtility.IsDirty(o)) _poseClean[o] = PoseSnapshot(o);
    }

    static void PoseBefore(Object[] owners, string store, string gesture)
    {
        PoseNoteClean(owners);
        if (gesture != null && gesture == _poseGesture) return;
        _poseGesture = gesture;
        _poseUndo.Add(PoseCapture(owners, store));
        if (_poseUndo.Count > POSE_UNDO_MAX) _poseUndo.RemoveAt(0);
        _poseRedo.Clear();
    }

    static void PoseTouch(IEnumerable<Object> owners, string store)
    {
        foreach (var o in owners)
        {
            if (o == null) continue;
            _poseTouched.Add(o);
            if (_poseClean.TryGetValue(o, out var clean) && PoseSnapshot(o) == clean) EditorUtility.ClearDirty(o);
            else
            {
                EditorUtility.SetDirty(o);
                var c = o as Component;
                var go = c != null ? c.gameObject : o as GameObject;
                if (go != null && !Application.isPlaying && go.scene.IsValid()) EditorSceneManager.MarkSceneDirty(go.scene);
            }
        }
        if (!string.IsNullOrEmpty(store)) _poseStores.Add(store);
        PoseInvalidate(false);
        PoseRedraw();
    }

    static string PoseStoreOf(SaturaPoseBoard b, SaturaPoseHandle h) => h != null && !string.IsNullOrEmpty(h.ShotKey) && b != null ? b.StorePath() : null;

    static string PoseSet(SaturaPoseBoard b, SaturaPoseHandle h, object value, string gesture)
    {
        if (h == null || h.Set == null) return "this handle cannot be set";
        PoseBefore(h.Owners, null, gesture);
        try { h.Set(value); }
        catch (Exception e)
        {
            var inner = e is TargetInvocationException && e.InnerException != null ? e.InnerException : e;
            return h.Label + ": " + inner.Message;
        }
        PoseTouch(h.Owners, null);
        return null;
    }

    static void PoseSetTransform(SaturaPoseBoard b, SaturaPoseHandle h, Vector3 localPosition, Quaternion localRotation, string gesture)
    {
        var t = h.Target;
        if (t == null) return;
        var store = PoseStoreOf(b, h);
        PoseBefore(h.Owners, store, gesture);
        t.localPosition = localPosition;
        t.localRotation = localRotation;
        if (store != null) SaturaPoseStore.Put(store, h.ShotKey, b.Staging.transform, t);
        PoseTouch(h.Owners, store);
    }

    static void PoseChanged(SaturaPoseHandle h, bool final)
    {
        if (h == null || h.Changed == null) return;
        try { h.Changed(final); }
        catch (Exception e) { Debug.LogException(e); }
    }

    static void PoseSwap(List<PoseUndoStep> from, List<PoseUndoStep> to)
    {
        if (from.Count == 0) return;
        var step = from[from.Count - 1];
        from.RemoveAt(from.Count - 1);
        var live = step.Owners.Where(o => o != null).ToList();
        PoseNoteClean(live);
        to.Add(PoseCapture(live, step.Store));
        for (int i = 0; i < step.Owners.Count; i++)
            if (step.Owners[i] != null) PoseRestoreSnapshot(step.Owners[i], step.Jsons[i]);
        if (step.Store != null) SaturaPoseStore.Restore(step.Store, step.StoreJson, true);
        _poseGesture = null;
        PoseTouch(live, step.Store);
        PoseInvalidate(true);
    }

    static bool PoseDirty()
    {
        foreach (var o in _poseTouched)
        {
            if (o == null) continue;
            if (EditorUtility.IsPersistent(o))
            {
                if (EditorUtility.IsDirty(o)) return true;
                continue;
            }
            if (Application.isPlaying) continue;
            var c = o as Component;
            var go = c != null ? c.gameObject : o as GameObject;
            if (go != null && go.scene.IsValid() && go.scene.isDirty) return true;
        }
        foreach (var s in _poseStores)
            if (SaturaPoseStore.IsDirty(s)) return true;
        return false;
    }

    static string PoseSave()
    {
        int lost = 0;
        var scenes = new List<UnityEngine.SceneManagement.Scene>();
        foreach (var o in _poseTouched.ToArray())
        {
            if (o == null) continue;
            if (EditorUtility.IsPersistent(o))
            {
                EditorUtility.SetDirty(o);
                AssetDatabase.SaveAssetIfDirty(o);
                _poseClean[o] = PoseSnapshot(o);
                continue;
            }
            var c = o as Component;
            var go = c != null ? c.gameObject : o as GameObject;
            if (go == null || !go.scene.IsValid()) continue;
            if (Application.isPlaying)
            {
                if (!(o is Transform) || !_poseStores.Any(SaturaPoseStore.IsDirty)) lost++;
                continue;
            }
            if (!scenes.Contains(go.scene)) scenes.Add(go.scene);
        }
        foreach (var scene in scenes)
            if (scene.isDirty && !string.IsNullOrEmpty(scene.path)) EditorSceneManager.SaveScene(scene);
        foreach (var store in _poseStores.ToArray())
        {
            if (!SaturaPoseStore.IsDirty(store)) continue;
            SaturaPoseStore.Save(store);
            if (store.StartsWith("Assets/", StringComparison.Ordinal)) AssetDatabase.ImportAsset(store);
        }
        PoseRedraw();
        return lost > 0 ? lost + " scene object(s) changed in Play Mode were not saved: Play Mode changes to the scene are not kept. Bind those handles to an asset, or pose them in Edit Mode." : null;
    }

    static void PoseApplyShots(SaturaPoseBoard b, string key)
    {
        if (b == null || b.Staging == null || string.IsNullOrEmpty(key)) return;
        var k = b.Find(key);
        if (k == null || !k.Groups.Any(g => g.Handles.Any(h => h.ShotKey == key))) return;
        try
        {
            SaturaPoseStore.Apply(b.StorePath(), key, b.Staging.transform);
            _poseStores.Add(b.StorePath());
        }
        catch (Exception e) { _poseError = e.Message; }
    }

    static string PoseRun(SaturaPoseBoard b)
    {
        var path = PoseScenario(b);
        if (path == null) return null;
        foreach (var other in PoseStagings())
        {
            if (other == null || other == b.Staging || string.IsNullOrEmpty(other.RunningScenario)) continue;
            try { SaturaHandles.StopScenario(SaturaHandles.ScenarioPath(other, other.RunningScenario)); }
            catch (Exception e) { Debug.LogException(e); }
        }
        if (PoseRunning(b)) SaturaHandles.StopScenario(path);
        var err = RunStagingScenario(path, out _);
        _poseStagingsAt = -10;
        PoseInvalidate(true);
        return err;
    }

    static string PoseHoldAt(SaturaPoseBoard b, string key)
    {
        if (b.Hold == null)
        {
            _poseManualHold = key;
            PoseApplyShots(b, key);
            return null;
        }
        try { PoseAskHold(b, key); }
        catch (Exception e) { return e.Message; }
        PoseApplyShots(b, key);
        if (key == null || PoseRunning(b) || PoseScenario(b) == null) return null;
        return PoseRun(b);
    }

    static string PoseSelectKey(SaturaPoseBoard b, string id, bool toggle)
    {
        var k = b.Find(id);
        if (k == null) return "no key pose '" + id + "'";
        if (toggle && b.Hold != null && _poseKey == id && PoseHolding(b) == id && PoseHeldOn(b) == id) return PoseHoldAt(b, null);
        _poseKey = id;
        _poseGroup = "";
        PoseSync(b);
        return k.Holdable ? PoseHoldAt(b, id) : null;
    }

    static bool HandleTunerPoseBoard(int id, string cmd, string line, ControlClient from)
    {
        if (cmd != "tuner/poseboard") return false;
        PoseCommand parsed;
        try { parsed = JsonUtility.FromJson<PoseCommand>(line); }
        catch (Exception e)
        {
            TunerResult(from, id, "bad arguments: " + e.Message, null);
            return true;
        }
        var a = parsed != null ? parsed.args : null;
        var s = a != null ? FindTuner(a.session) : null;
        if (s == null)
        {
            TunerResult(from, id, "no tuner session '" + (a != null ? a.session : "") + "'", null);
            return true;
        }
        string err;
        try { err = PoseOp(a); }
        catch (Exception e)
        {
            var inner = e is TargetInvocationException && e.InnerException != null ? e.InnerException : e;
            err = inner.GetType().Name + ": " + inner.Message;
            Debug.LogException(inner);
        }
        PoseRemember();
        _poseAt[s.Name] = 0;
        PoseRedraw();
        TunerResult(from, id, err, null);
        return true;
    }

    static string PoseOp(PoseArgs a)
    {
        PoseRestore();
        if (a.op == "show")
        {
            _poseShown = a.flag;
            if (!a.flag) PoseGizmos.Idle();
            if (!string.IsNullOrEmpty(a.name) && a.name != _poseName)
            {
                _poseName = a.name;
                PoseInvalidate(true);
            }
            return null;
        }
        if (a.op == "labels")
        {
            _poseLabels = a.flag;
            return null;
        }
        if (a.op == "undo")
        {
            PoseSwap(_poseUndo, _poseRedo);
            return null;
        }
        if (a.op == "redo")
        {
            PoseSwap(_poseRedo, _poseUndo);
            return null;
        }
        if (a.op == "save") return PoseSave();
        if (a.op == "speed")
        {
            if (Application.isPlaying) Time.timeScale = Mathf.Clamp(a.value, 0f, 2f);
            return null;
        }
        if (a.op == "board")
        {
            var old = PoseBoardNow();
            if (old != null && old.Staging != null && old.Staging.name != a.name) PoseAskHold(old, null);
            _poseName = a.name ?? "";
            _poseManualHold = null;
            PoseInvalidate(true);
            var next = PoseBoardNow();
            if (next == null) return string.IsNullOrEmpty(_poseError) ? "no staging '" + a.name + "' with poses in the open scene" : _poseError;
            PoseAskHold(next, null);
            return Application.isPlaying && PoseScenario(next) != null ? PoseRun(next) : null;
        }
        var b = PoseBoardNow();
        if (b == null) return string.IsNullOrEmpty(_poseError) ? "no staging with poses in the open scene" : _poseError;
        switch (a.op)
        {
            case "variant":
            {
                PoseAskHold(b, null);
                _poseManualHold = null;
                if (b.OnVariant != null) b.OnVariant(Mathf.Clamp(a.index, 0, Math.Max(0, b.Variants.Count - 1)));
                PoseInvalidate(true);
                var next = PoseBoardNow();
                return next != null && Application.isPlaying && PoseScenario(next) != null ? PoseRun(next) : null;
            }
            case "key":
                return PoseSelectKey(b, a.key ?? "", true);
            case "group":
                if (PoseGroupNow(b) == null || _poseGroup != a.group)
                {
                    var key = b.Find(_poseKey);
                    if (key == null || !key.Groups.Any(g => g.Id == a.group)) return "no group '" + a.group + "' on this key pose";
                    _poseGroup = a.group;
                    _poseGroups[PoseGroupMemo(b)] = a.group;
                }
                return null;
            case "play":
            {
                PoseAskHold(b, null);
                _poseManualHold = null;
                return PoseRunning(b) ? null : PoseRun(b);
            }
            case "stop":
            {
                PoseAskHold(b, null);
                var path = PoseScenario(b);
                if (path != null && PoseRunning(b)) SaturaHandles.StopScenario(path);
                PoseInvalidate(true);
                return null;
            }
            case "hold":
                return string.IsNullOrEmpty(a.key) ? PoseHoldAt(b, null) : PoseSelectKey(b, a.key, false);
            case "next":
            {
                var keys = b.Ordered().Where(k => k.Holdable).Select(k => k.Id).ToList();
                if (keys.Count == 0) return null;
                var reached = PoseCall(b.Reached);
                var at = PoseHolding(b) ?? (reached != null && keys.Contains(reached) ? reached : _poseKey);
                int i = keys.IndexOf(at);
                return PoseSelectKey(b, keys[(i + 1 + keys.Count) % keys.Count], false);
            }
            case "replay":
                if (b.Replay != null) b.Replay();
                return null;
            case "set":
            {
                var h = PoseHandle(b, a.id);
                if (h == null) return "no handle '" + a.id + "'";
                float v = h.Kind == SaturaPoseKind.Toggle ? a.value : Mathf.Clamp(a.value, h.Min, h.Max);
                var err = PoseSet(b, h, h.Kind == SaturaPoseKind.Toggle ? (object)(v > 0.5f) : v, string.IsNullOrEmpty(a.gesture) ? PoseNewGesture() : a.gesture);
                if (err == null && (a.flag || !h.Box))
                {
                    PoseChanged(h, a.flag);
                    if (a.flag && h.Box && h.Changed == null && b.Replay != null && PoseHolding(b) != null && PoseRunning(b)) b.Replay();
                }
                return err;
            }
            case "act":
            {
                var key = b.Find(_poseKey);
                var g = key != null ? key.Groups.FirstOrDefault(x => x.Id == (string.IsNullOrEmpty(a.group) ? _poseGroup : a.group)) : null;
                if (g == null || g.Action == null) return "nothing to do here";
                PoseBefore(g.ActionOwners, null, PoseNewGesture());
                g.Action();
                PoseTouch(g.ActionOwners, null);
                PoseInvalidate(true);
                return null;
            }
        }
        return "unknown pose board op '" + a.op + "'";
    }

    static void TickTunerPoseBoard(TunerSession s, double now, bool playing)
    {
        if (!StagingOpen().Contains(s.Name)) return;
        if (_poseAt.TryGetValue(s.Name, out var at) && now - at < POSE_EMIT) return;
        _poseAt[s.Name] = now;
        string json;
        try { json = PoseStateJson(playing); }
        catch (Exception e)
        {
            json = "{\"boards\":[],\"error\":" + JStr(e.GetType().Name + ": " + e.Message) + "}";
        }
        if (_poseSent.TryGetValue(s.Name, out var sent) && sent == json) return;
        _poseSent[s.Name] = json;
        TunerEmit(s.Client, "{\"type\":\"event\",\"event\":\"tuner/live\",\"session\":" + s.NameJson + ",\"board\":" + json + "}");
    }

    static string PoseNum(float v) => float.IsNaN(v) || float.IsInfinity(v) ? "0" : v.ToString("0.######", Inv);

    static void PoseHandleJson(StringBuilder sb, SaturaPoseHandle h)
    {
        float value = 0f;
        try
        {
            var v = h.Get != null ? h.Get() : null;
            value = v is bool b ? (b ? 1f : 0f) : v is float f ? f : v is int i ? i : 0f;
        }
        catch { }
        sb.Append("{\"id\":").Append(JStr(h.Id)).Append(",\"label\":").Append(JStr(h.Label)).Append(",\"hint\":").Append(JStr(h.HintText));
        sb.Append(",\"unit\":").Append(JStr(h.UnitText)).Append(",\"kind\":").Append(JStr(h.Kind == SaturaPoseKind.Time ? "time" : h.Kind == SaturaPoseKind.Toggle ? "toggle" : "number"));
        sb.Append(",\"min\":").Append(PoseNum(h.Min)).Append(",\"max\":").Append(PoseNum(h.Max)).Append(",\"scale\":").Append(PoseNum(h.Scale));
        sb.Append(",\"value\":").Append(PoseNum(value)).Append(",\"extra\":").Append(h.Extra ? "true" : "false").Append('}');
    }

    static string PoseStateJson(bool playing)
    {
        PoseRestore();
        var all = PoseStagings();
        var b = PoseBoardNow();
        var sb = new StringBuilder(2048);
        sb.Append("{\"boards\":[");
        for (int i = 0; i < all.Count; i++)
        {
            if (i > 0) sb.Append(',');
            sb.Append("{\"name\":").Append(JStr(all[i].name)).Append(",\"path\":").Append(JStr(SaturaStaging.PathOf(all[i].transform))).Append('}');
        }
        sb.Append("],\"playMode\":").Append(playing ? "true" : "false");
        sb.Append(",\"shown\":").Append(_poseShown ? "true" : "false");
        sb.Append(",\"labels\":").Append(_poseLabels ? "true" : "false");
        sb.Append(",\"undo\":").Append(_poseUndo.Count.ToString(Inv)).Append(",\"redo\":").Append(_poseRedo.Count.ToString(Inv));
        sb.Append(",\"dirty\":").Append(PoseDirty() ? "true" : "false");
        var idle = PoseBoardNow();
        bool waits = idle != null && idle.Keys.Count > 0 && !PoseEditable(idle);
        sb.Append(",\"hint\":").Append(JStr(!string.IsNullOrEmpty(_poseHint) ? _poseHint : waits ? "Handles show while the subject holds on a key pose: click a key pose or press Hold." : ""));
        sb.Append(",\"error\":").Append(JStr(_poseError ?? ""));
        sb.Append(",\"speed\":").Append(PoseNum(playing ? Time.timeScale : 1f));
        if (b == null)
        {
            sb.Append(",\"name\":").Append(JStr(_poseStaging != null ? _poseStaging.name : "")).Append(",\"keys\":[]}");
            return sb.ToString();
        }
        var scenario = PoseScenario(b);
        sb.Append(",\"name\":").Append(JStr(b.Staging.name));
        sb.Append(",\"title\":").Append(JStr(string.IsNullOrEmpty(b.Title) ? b.Staging.name : b.Title));
        sb.Append(",\"scenario\":").Append(JStr(scenario ?? ""));
        sb.Append(",\"running\":").Append(PoseRunning(b) ? "true" : "false");
        sb.Append(",\"canReplay\":").Append(b.Replay != null ? "true" : "false");
        sb.Append(",\"variant\":").Append(b.Variant.ToString(Inv)).Append(",\"variants\":[");
        for (int i = 0; i < b.Variants.Count; i++)
        {
            if (i > 0) sb.Append(',');
            sb.Append("{\"name\":").Append(JStr(b.Variants[i].Name)).Append(",\"about\":").Append(JStr(b.Variants[i].About)).Append('}');
        }
        sb.Append("],\"key\":").Append(JStr(_poseKey)).Append(",\"group\":").Append(JStr(_poseGroup));
        sb.Append(",\"hold\":").Append(JStr(PoseHolding(b) ?? "")).Append(",\"heldOn\":").Append(JStr(PoseHeldOn(b) ?? ""));
        sb.Append(",\"reached\":").Append(JStr(PoseCall(b.Reached) ?? "")).Append(",\"status\":").Append(JStr(PoseCall(b.Status) ?? ""));
        sb.Append(",\"keys\":[");
        bool firstKey = true;
        foreach (var k in b.Ordered())
        {
            if (!firstKey) sb.Append(',');
            firstKey = false;
            sb.Append("{\"id\":").Append(JStr(k.Id)).Append(",\"title\":").Append(JStr(k.Title)).Append(",\"about\":").Append(JStr(k.About));
            sb.Append(",\"color\":").Append(JStr(k.Color)).Append(",\"inside\":").Append(JStr(k.Inside));
            sb.Append(",\"wrap\":").Append(k.Wrap ? "true" : "false").Append(",\"holdable\":").Append(k.Holdable ? "true" : "false");
            sb.Append(",\"times\":[");
            for (int i = 0; i < k.Times.Count; i++)
            {
                if (i > 0) sb.Append(',');
                PoseHandleJson(sb, k.Times[i]);
            }
            sb.Append("],\"groups\":[");
            for (int i = 0; i < k.Groups.Count; i++)
            {
                var g = k.Groups[i];
                if (i > 0) sb.Append(',');
                sb.Append("{\"id\":").Append(JStr(g.Id)).Append(",\"title\":").Append(JStr(g.Title)).Append(",\"about\":").Append(JStr(g.About));
                sb.Append(",\"color\":").Append(JStr(g.Color)).Append(",\"action\":").Append(JStr(g.Action != null ? g.ActionLabel : ""));
                sb.Append(",\"count\":").Append(g.Handles.Count.ToString(Inv)).Append('}');
            }
            sb.Append("]}");
        }
        sb.Append("]}");
        return sb.ToString();
    }
}
