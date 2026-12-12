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
    const string SS_POSE_EYE = "satura.poses.eye";
    const string SS_POSE_CLEAR = "satura.poses.clear:";
    const string SS_POSE_UNDO = "satura.poses.undo";
    const string SS_POSE_REDO = "satura.poses.redo";
    const double POSE_EMIT = 0.1;
    const double POSE_REBUILD = 0.4;
    const double POSE_REBUILD_SOON = 0.05;
    const string POSE_UNDO = "Pose: ";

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
    static bool _poseEye;
    static readonly Dictionary<string, PoseFreeCamera> _poseFree = new Dictionary<string, PoseFreeCamera>();

    sealed class PoseFreeCamera
    {
        public Vector3 Pos;
        public Quaternion Rot;
        public float Fov, Ortho, Near, Far;
        public bool OrthoClip;

        public void Take(TunerSession s)
        {
            (Pos, Rot, Fov, Ortho, Near, Far, OrthoClip) = (s.CamPos, s.CamRot, s.Fov, s.Ortho, s.Near, s.Far, s.OrthoClip);
        }

        public void Give(TunerSession s)
        {
            (s.CamPos, s.CamRot, s.Fov, s.Ortho, s.Near, s.Far, s.OrthoClip) = (Pos, Rot, Fov, Ortho, Near, Far, OrthoClip);
            s.Shift = Vector2.zero;
        }
    }

    static bool PoseEyeHeld(TunerSession s) => s != null && _poseFree.ContainsKey(s.Name);

    static bool _poseEyeFramed;
    static Rect _poseEyeFrame;

    static float PoseClear(TunerSession s) => Mathf.Clamp(SessionState.GetFloat(SS_POSE_CLEAR + s.Name, 1f), 0.15f, 1f);

    static Camera PoseEyeCamera(TunerSession s)
    {
        if (!_poseEye || !_poseShown || !StagingOpen().Contains(s.Name)) return null;
        var b = PoseBoardNow();
        if (b == null || b.Eye == null) return null;
        try
        {
            var cam = b.Eye();
            return cam != null && cam.isActiveAndEnabled ? cam : null;
        }
        catch (Exception)
        {
            return null;
        }
    }

    static bool PoseEyeLift(TunerSession s)
    {
        if (!_poseFree.TryGetValue(s.Name, out var free)) return false;
        free.Give(s);
        return true;
    }

    static void PoseEyeDrop(TunerSession s)
    {
        if (_poseFree.TryGetValue(s.Name, out var free)) free.Take(s);
        _poseFree.Remove(s.Name);
        PoseEyeTick(s);
    }

    static void PoseEyeTick(TunerSession s)
    {
        var cam = PoseEyeCamera(s);
        bool held = _poseFree.TryGetValue(s.Name, out var free);
        if (cam == null)
        {
            if (!held) return;
            _poseEyeFramed = false;
            free.Give(s);
            _poseFree.Remove(s.Name);
            NoteTunerProjection(s);
            s.Dirty = true;
            return;
        }
        if (!held)
        {
            free = new PoseFreeCamera();
            free.Take(s);
            _poseFree[s.Name] = free;
        }
        var t = cam.transform;
        float near = Mathf.Max(0.001f, cam.nearClipPlane), far = Mathf.Max(near + 1f, cam.farClipPlane);
        float clear = PoseClear(s);
        float viewAspect = s.Height > 0 ? (float)s.Width / s.Height : 1f;
        float camAspect = cam.aspect > 0.01f ? cam.aspect : viewAspect;
        float tall = Mathf.Min(viewAspect / camAspect, clear);
        float wide = tall * camAspect / viewAspect;
        float fov = Mathf.Min(170f, 2f * Mathf.Atan(Mathf.Tan(cam.fieldOfView * 0.5f * Mathf.Deg2Rad) / tall) * Mathf.Rad2Deg);
        var shift = new Vector2(0f, 1f - clear);
        _poseEyeFrame = new Rect((1f - wide) * 0.5f, (clear - tall) * 0.5f, wide, tall);
        _poseEyeFramed = true;
        if (s.CamPos == t.position && s.CamRot == t.rotation && Mathf.Approximately(s.Fov, fov) && s.Shift == shift && s.Ortho == 0f && Mathf.Approximately(s.Near, near) && Mathf.Approximately(s.Far, far)) return;
        (s.CamPos, s.CamRot, s.Fov, s.Ortho, s.Near, s.Far, s.OrthoClip) = (t.position, t.rotation, fov, 0f, near, far, false);
        s.Shift = shift;
        s.CamMovedAt = EditorApplication.timeSinceStartup;
        NoteTunerProjection(s);
        s.Dirty = true;
    }
    static bool _poseRestored;
    static int _poseGestures;
    static int _poseUndoGroup = -1;
    static int _poseUndoSteps;
    static int _poseRedoSteps;
    static MethodInfo _poseRecords;
    static bool _poseRecordsLooked;
    static List<SaturaStaging> _poseStagings = new List<SaturaStaging>();
    static double _poseStagingsAt = -10;
    static readonly List<string> _poseUndoNames = new List<string>();
    static readonly List<string> _poseRedoNames = new List<string>();
    static readonly Dictionary<Object, string> _poseClean = new Dictionary<Object, string>();
    static readonly HashSet<Object> _poseTouched = new HashSet<Object>();
    static readonly Dictionary<Type, bool> _poseTypes = new Dictionary<Type, bool>();
    static readonly Dictionary<string, string> _poseGroups = new Dictionary<string, string>();
    static readonly Dictionary<string, string> _poseSent = new Dictionary<string, string>();
    static readonly Dictionary<string, double> _poseAt = new Dictionary<string, double>();
    static readonly List<string> _poseCrowd = new List<string>();
    static readonly HashSet<string> _poseCrowdLogged = new HashSet<string>();
    static readonly string[] PoseGroupPalette = { "#74C0FC", "#FFD43B", "#E599F7", "#63E6BE", "#FF8A5C", "#A9E34B", "#FFA8A8", "#66D9E8" };

    static string PoseGroupColor(SaturaPoseKey k, SaturaPoseGroup g)
    {
        var used = new List<string>();
        string mine = null;
        foreach (var x in k != null ? k.Groups : new List<SaturaPoseGroup> { g })
        {
            string want = !string.IsNullOrEmpty(x.Color) && ColorUtility.TryParseHtmlString(x.Color, out var c) ? "#" + ColorUtility.ToHtmlStringRGB(c) : null;
            if (want == null || used.Contains(want)) want = PoseGroupPalette.FirstOrDefault(p => !used.Contains(p)) ?? PoseGroupPalette[used.Count % PoseGroupPalette.Length];
            used.Add(want);
            if (x == g) mine = want;
        }
        return mine ?? PoseGroupPalette[0];
    }

    static bool PoseSpatial(SaturaPoseGroup g) => g.Handles.Any(h => !h.Box && !h.Slider);

    [InitializeOnLoadMethod]
    static void InitPoseBoard()
    {
        if (Inert) return;
        Undo.undoRedoEvent += PoseUndone;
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
        _poseEye = SessionState.GetBool(SS_POSE_EYE, false);
        _poseUndoSteps = SessionState.GetInt(SS_POSE_UNDO, 0);
        _poseRedoSteps = SessionState.GetInt(SS_POSE_REDO, 0);
    }

    static void PoseRemember()
    {
        SessionState.SetString(SS_POSE_NAME, _poseName ?? "");
        SessionState.SetString(SS_POSE_KEY, _poseKey ?? "");
        SessionState.SetString(SS_POSE_GROUP, _poseGroup ?? "");
        SessionState.SetBool(SS_POSE_SHOWN, _poseShown);
        SessionState.SetBool(SS_POSE_LABELS, _poseLabels);
        SessionState.SetBool(SS_POSE_EYE, _poseEye);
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

    static bool PoseManual(SaturaPoseBoard b) => b.Hold == null || (!Application.isPlaying && b.Apply != null);

    static string PoseHolding(SaturaPoseBoard b) => PoseManual(b) ? _poseManualHold : b.Holding != null ? PoseCall(b.Holding) : _poseAsked;

    static void PoseAskHold(SaturaPoseBoard b, string key)
    {
        _poseAsked = string.IsNullOrEmpty(key) ? null : key;
        if (b != null && PoseManual(b) && _poseAsked == null) _poseManualHold = null;
        if (b != null && b.Hold != null) b.Hold(_poseAsked);
    }

    static string PoseHeldOn(SaturaPoseBoard b) => PoseManual(b) ? _poseManualHold : PoseCall(b.HeldOn);

    static bool PoseEditable(SaturaPoseBoard b)
    {
        if (b == null) return false;
        if (PoseManual(b)) return true;
        var on = PoseHeldOn(b);
        if (string.IsNullOrEmpty(_poseKey) || on == null) return false;
        if (on == _poseKey) return true;
        var g = PoseGroupNow(b);
        return g != null && g.Handles.Any(h => PoseMoment(b, h) == on);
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
            _poseGroup = _poseGroups.TryGetValue(PoseGroupMemo(b), out var was) && key.Groups.Any(g => g.Id == was) ? was : (key.Groups.FirstOrDefault(g => PoseSpatial(g) || g.Action != null) ?? key.Groups.FirstOrDefault())?.Id ?? "";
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

    static void PoseNoteClean(IEnumerable<Object> owners)
    {
        foreach (var o in owners)
            if (o != null && !_poseClean.ContainsKey(o) && !EditorUtility.IsDirty(o)) _poseClean[o] = PoseSnapshot(o);
    }

    static Object[] PoseLive(IEnumerable<Object> owners) => owners == null ? new Object[0] : owners.Where(o => o != null).Distinct().ToArray();

    static void PoseBefore(Object[] owners, string gesture, string label)
    {
        PoseNoteClean(owners);
        bool fresh = gesture == null || gesture != _poseGesture;
        if (fresh)
        {
            Undo.IncrementCurrentGroup();
            _poseGesture = gesture;
            _poseUndoGroup = Undo.GetCurrentGroup();
        }
        if (owners.Length == 0) return;
        foreach (var o in owners) _poseTouched.Add(o);
        if (fresh) PoseKeepSteps(_poseUndoSteps + 1, 0);
        Undo.RecordObjects(owners, POSE_UNDO + label);
        Undo.SetCurrentGroupName(POSE_UNDO + label);
    }

    static void PoseSettle(IEnumerable<Object> owners)
    {
        foreach (var o in owners)
            if (o != null && EditorUtility.IsPersistent(o) && _poseClean.TryGetValue(o, out var clean) && PoseSnapshot(o) == clean) EditorUtility.ClearDirty(o);
    }

    static void PoseTouch(Object[] owners)
    {
        Undo.FlushUndoRecordObjects();
        if (_poseGesture != null && _poseUndoGroup >= 0) Undo.CollapseUndoOperations(_poseUndoGroup);
        PoseSettle(owners);
        PoseInvalidate(false);
        PoseRedraw();
    }

    static void PoseKeepSteps(int undo, int redo)
    {
        PoseRestore();
        undo = Math.Max(0, undo);
        redo = Math.Max(0, redo);
        if (undo == _poseUndoSteps && redo == _poseRedoSteps) return;
        _poseUndoSteps = undo;
        _poseRedoSteps = redo;
        SessionState.SetInt(SS_POSE_UNDO, undo);
        SessionState.SetInt(SS_POSE_REDO, redo);
    }

    static void PoseUndone(in UndoRedoInfo info)
    {
        _poseGesture = null;
        if (info.undoName != null && info.undoName.StartsWith(POSE_UNDO, StringComparison.Ordinal))
            PoseKeepSteps(_poseUndoSteps + (info.isRedo ? 1 : -1), _poseRedoSteps + (info.isRedo ? -1 : 1));
        if (_poseTouched.Count == 0 && _poseBoard == null) return;
        PoseSettle(_poseTouched.ToArray());
        PoseInvalidate(true);
        PoseReapply(PoseBoardNow());
        PoseRedraw();
    }

    static bool PoseHoldsAsset(string path)
    {
        foreach (var o in _poseTouched)
            if (o != null && EditorUtility.IsPersistent(o) && AssetDatabase.GetAssetPath(o) == path) return true;
        return false;
    }

    static void PoseSteps(out int undo, out int redo)
    {
        PoseRestore();
        if (!_poseRecordsLooked)
        {
            _poseRecordsLooked = true;
            _poseRecords = typeof(Undo).GetMethods(BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public).FirstOrDefault(m => m.Name == "GetRecords" && m.GetParameters().Length == 2 && m.GetParameters()[1].ParameterType == typeof(List<string>));
        }
        if (_poseRecords != null)
        {
            _poseUndoNames.Clear();
            _poseRedoNames.Clear();
            try
            {
                _poseRecords.Invoke(null, new object[] { _poseUndoNames, _poseRedoNames });
                PoseKeepSteps(Math.Min(_poseUndoSteps, _poseUndoNames.Count(n => n != null && n.StartsWith(POSE_UNDO, StringComparison.Ordinal))), Math.Min(_poseRedoSteps, _poseRedoNames.Count(n => n != null && n.StartsWith(POSE_UNDO, StringComparison.Ordinal))));
            }
            catch { _poseRecords = null; }
        }
        undo = _poseUndoSteps;
        redo = _poseRedoSteps;
    }

    static string PoseSet(SaturaPoseBoard b, SaturaPoseHandle h, object value, string gesture)
    {
        if (h == null || h.Set == null) return "this handle cannot be set";
        var owners = PoseLive(h.Owners);
        PoseBefore(owners, gesture, h.Label);
        PoseWatchBegin(b, h, gesture);
        string error = null;
        try { h.Set(value); }
        catch (Exception e)
        {
            var inner = e is TargetInvocationException && e.InnerException != null ? e.InnerException : e;
            error = h.Label + ": " + inner.Message;
        }
        PoseTouch(owners);
        PoseReapply(b);
        return error;
    }

    static void PoseSetTransform(SaturaPoseBoard b, SaturaPoseHandle h, Vector3 localPosition, Quaternion localRotation, string gesture)
    {
        var t = h.Target;
        if (t == null) return;
        bool keep = !string.IsNullOrEmpty(h.ShotKey) && b != null && b.Staging != null;
        var owners = PoseLive(keep ? h.Owners.Concat(new Object[] { b.Staging }) : h.Owners);
        PoseBefore(owners, gesture, h.Label);
        t.localPosition = localPosition;
        t.localRotation = localRotation;
        if (keep) b.Staging.KeepPose(h.ShotKey, t);
        PoseTouch(owners);
    }

    static void PoseChanged(SaturaPoseHandle h, bool final)
    {
        if (h == null || h.Changed == null) return;
        try { h.Changed(final); }
        catch (Exception e) { Debug.LogException(e); }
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
                AssetDatabase.SaveAssetIfDirty(o);
                _poseClean[o] = PoseSnapshot(o);
                _poseTouched.Remove(o);
                continue;
            }
            var c = o as Component;
            var go = c != null ? c.gameObject : o as GameObject;
            if (go == null || !go.scene.IsValid()) continue;
            if (Application.isPlaying)
            {
                lost++;
                continue;
            }
            if (!scenes.Contains(go.scene)) scenes.Add(go.scene);
        }
        foreach (var scene in scenes)
            if (scene.isDirty && !string.IsNullOrEmpty(scene.path)) EditorSceneManager.SaveScene(scene);
        PoseRedraw();
        return lost > 0 ? lost + " scene object(s) changed in Play Mode were not saved: Play Mode changes to the scene are not kept. Bind those handles to an asset, or pose them in Edit Mode." : null;
    }

    static void PoseApplyShots(SaturaPoseBoard b, string key)
    {
        if (b == null || b.Staging == null || string.IsNullOrEmpty(key)) return;
        var k = b.Find(key);
        if (k == null || !k.Groups.Any(g => g.Handles.Any(h => h.ShotKey == key))) return;
        try { b.Staging.ApplyPose(key); }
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
        if (PoseManual(b))
        {
            _poseManualHold = key;
            PoseApplyShots(b, key);
            PoseReapply(b);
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
        _poseReply = null;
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
        TunerResult(from, id, err, err == null && _poseReply != null ? "\"data\":" + _poseReply : null);
        _poseReply = null;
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
        if (a.op == "clear")
        {
            SessionState.SetFloat(SS_POSE_CLEAR + a.session, a.value);
            return null;
        }
        if (a.op == "eye")
        {
            _poseEye = a.flag;
            SessionState.SetBool(SS_POSE_EYE, _poseEye);
            return null;
        }
        if (a.op == "undo")
        {
            Undo.PerformUndo();
            return null;
        }
        if (a.op == "redo")
        {
            Undo.PerformRedo();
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
                PoseGizmos.Deselect();
                PoseAskHold(b, null);
                _poseManualHold = null;
                if (b.OnVariant != null) b.OnVariant(Mathf.Clamp(a.index, 0, Math.Max(0, b.Variants.Count - 1)));
                PoseInvalidate(true);
                var next = PoseBoardNow();
                return next != null && Application.isPlaying && PoseScenario(next) != null ? PoseRun(next) : null;
            }
            case "select":
            {
                if (string.IsNullOrEmpty(a.id))
                {
                    PoseGizmos.Deselect();
                    return null;
                }
                var sh = PoseHandle(b, a.id);
                if (sh == null) return "no handle '" + a.id + "'";
                PoseGizmos.Select(sh.Id, sh.Slider || sh.Box);
                return null;
            }
            case "key":
            {
                PoseGizmos.Deselect();
                var err = PoseSelectKey(b, a.key ?? "", true);
                var opened = b.Find(a.key ?? "");
                if (err == null && opened != null && (!opened.Holdable || PoseHolding(b) == opened.Id)) _poseReply = PoseFocusJson(b, a.session);
                return err;
            }
            case "group":
                PoseGizmos.Deselect();
                if (PoseGroupNow(b) == null || _poseGroup != a.group)
                {
                    var key = b.Find(_poseKey);
                    if (key == null || !key.Groups.Any(g => g.Id == a.group)) return "no group '" + a.group + "' on this key pose";
                    _poseGroup = a.group;
                    _poseGroups[PoseGroupMemo(b)] = a.group;
                }
                _poseReply = PoseFocusJson(b, a.session);
                return null;
            case "check":
                return PoseCheckStart(b, a.key);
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
                var gesture = string.IsNullOrEmpty(a.gesture) ? PoseNewGesture() : a.gesture;
                PoseWatchNext(h, gesture);
                PoseShowMoment(b, h, a.flag);
                var err = PoseSet(b, h, h.Kind == SaturaPoseKind.Toggle ? (object)(v > 0.5f) : v, gesture);
                if (err == null && (a.flag || !h.Box)) PoseChanged(h, a.flag);
                if (err == null && a.flag) PoseShowMotion(b, h);
                return err;
            }
            case "act":
            {
                var key = b.Find(_poseKey);
                var g = key != null ? key.Groups.FirstOrDefault(x => x.Id == (string.IsNullOrEmpty(a.group) ? _poseGroup : a.group)) : null;
                if (g == null || g.Action == null) return "nothing to do here";
                var owners = PoseLive(g.ActionOwners);
                PoseBefore(owners, PoseNewGesture(), string.IsNullOrEmpty(g.ActionLabel) ? g.Title : g.ActionLabel);
                try { g.Action(); }
                finally { PoseTouch(owners); }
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
        sb.Append(",\"eye\":").Append(_poseEye ? "true" : "false");
        sb.Append(",\"eyeCan\":").Append(PoseBoardNow()?.Eye != null ? "true" : "false");
        PoseSteps(out int undoSteps, out int redoSteps);
        sb.Append(",\"undo\":").Append(undoSteps.ToString(Inv)).Append(",\"redo\":").Append(redoSteps.ToString(Inv));
        sb.Append(",\"dirty\":").Append(PoseDirty() ? "true" : "false");
        var idle = PoseBoardNow();
        bool waits = idle != null && idle.Keys.Count > 0 && !PoseEditable(idle);
        sb.Append(",\"hint\":").Append(JStr(!string.IsNullOrEmpty(_poseHint) ? _poseHint : waits ? "Handles show while the subject holds on a key pose: click a key pose or press Hold." : ""));
        sb.Append(",\"error\":").Append(JStr(_poseError ?? ""));
        sb.Append(",\"speed\":").Append(PoseNum(playing ? Time.timeScale : 1f));
        PoseLiveJson(sb);
        sb.Append(",\"crowd\":[");
        for (int i = 0; i < _poseCrowd.Count; i++)
        {
            if (i > 0) sb.Append(',');
            sb.Append(JStr(_poseCrowd[i]));
        }
        sb.Append(']');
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
                sb.Append(",\"color\":").Append(JStr(PoseGroupColor(k, g))).Append(",\"action\":").Append(JStr(g.Action != null ? g.ActionLabel : ""));
                sb.Append(",\"count\":").Append(g.Handles.Count.ToString(Inv));
                sb.Append(",\"spatial\":").Append(g.Handles.Count(h => !h.Box && !h.Slider).ToString(Inv)).Append(",\"sliders\":[");
                bool firstSlider = true;
                foreach (var h in g.Handles)
                {
                    if (!h.Slider) continue;
                    if (!firstSlider) sb.Append(',');
                    firstSlider = false;
                    PoseHandleJson(sb, h);
                }
                sb.Append("]}");
            }
            sb.Append("]}");
        }
        sb.Append("]}");
        return sb.ToString();
    }
}
