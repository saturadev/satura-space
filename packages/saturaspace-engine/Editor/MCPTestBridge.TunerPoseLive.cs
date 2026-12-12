using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Reflection;
using System.Text;
using SaturaSpace;
using UnityEditor;
using UnityEngine;
using Object = UnityEngine.Object;

public static partial class MCPTestBridge
{
    const float POSE_SEEN = 0.0005f;
    const double POSE_SETTLE = 0.6;
    const int POSE_LOOK_MOST = 1500;

    sealed class PoseWatchState
    {
        public string Id, Label, Key, Gesture, HeldAtStart;
        public Transform[] Ts;
        public Vector3[] Before;
        public float[] Per;
        public float Noise, Most;
        public double LastSet;
    }

    static string _poseReply;
    static PoseWatchState _poseWatch;
    static Transform[] _poseLook = new Transform[0];
    static SaturaStaging _poseLookOf;
    static double _poseLookAt = -10;
    static Vector3[] _posePrev;
    static float _poseNoise;
    static bool _poseStepWanted;
    static string _poseStillOf = "";
    static readonly List<string> _poseStillIds = new List<string>();
    static readonly Dictionary<string, string> _poseStill = new Dictionary<string, string>();
    static readonly Dictionary<string, string> _poseStillLabel = new Dictionary<string, string>();
    static readonly Dictionary<string, string> _poseStillKey = new Dictionary<string, string>();
    static readonly HashSet<string> _poseStillLogged = new HashSet<string>();
    static readonly Dictionary<string, Transform[]> _poseMoves = new Dictionary<string, Transform[]>();
    static readonly Stack<IEnumerator> _poseCheck = new Stack<IEnumerator>();
    static string _poseCheckText = "";
    static int _poseCheckDone, _poseCheckTotal;
    static readonly List<string> _poseCheckRows = new List<string>();

    [InitializeOnLoadMethod]
    static void InitPoseLive()
    {
        if (Inert) return;
        EditorApplication.update += PoseLiveTick;
    }

    static string PoseKeyOf(SaturaPoseBoard b, SaturaPoseHandle h)
    {
        foreach (var k in b.Keys)
        {
            if (k.Times.Contains(h)) return k.Id;
            foreach (var g in k.Groups)
                if (g.Handles.Contains(h)) return k.Id;
        }
        return null;
    }

    static string PoseMoment(SaturaPoseBoard b, SaturaPoseHandle h)
    {
        if (!string.IsNullOrEmpty(h.MomentKey) && b.Find(h.MomentKey) != null) return h.MomentKey;
        return PoseKeyOf(b, h);
    }

    static bool PoseMotion(SaturaPoseHandle h) => h.InMotion || h.Kind == SaturaPoseKind.Time;

    static void PoseShowMoment(SaturaPoseBoard b, SaturaPoseHandle h, bool final)
    {
        if (b == null || h == null || PoseMotion(h) || _poseCheck.Count > 0) return;
        var m = PoseMoment(b, h);
        var k = m != null ? b.Find(m) : null;
        if (k == null || !k.Holdable || PoseHolding(b) == m) return;
        if (!PoseManual(b) && !PoseRunning(b) && !final) return;
        var err = PoseHoldAt(b, m);
        _poseLastHolding = PoseHolding(b);
        if (err != null) _poseError = err;
        else Debug.Log("[poses] " + b.Staging.name + ": \u201C" + h.Label + "\u201D shows on \u201C" + k.Title + "\u201D, holding there");
    }

    static void PoseShowMotion(SaturaPoseBoard b, SaturaPoseHandle h)
    {
        if (b == null || h == null || !PoseMotion(h) || h.Changed != null || PoseManual(b) || _poseCheck.Count > 0) return;
        var m = PoseMoment(b, h);
        var k = m != null ? b.Find(m) : null;
        if (k == null) return;
        var holding = PoseHolding(b);
        if (holding == m)
        {
            if (PoseHeldOn(b) == m && PoseRunning(b) && b.Replay != null)
            {
                b.Replay();
                Debug.Log("[poses] " + b.Staging.name + ": \u201C" + h.Label + "\u201D changed, the move into \u201C" + k.Title + "\u201D plays again");
            }
            return;
        }
        if (holding == null && PoseRunning(b)) return;
        if (!k.Holdable) return;
        var err = PoseHoldAt(b, m);
        if (err != null) _poseError = err;
    }

    static void PoseReapply(SaturaPoseBoard b)
    {
        if (b == null) return;
        var on = PoseHeldOn(b);
        if (b.Apply != null && on != null)
        {
            try { b.Apply(on); }
            catch (Exception e)
            {
                var inner = e is TargetInvocationException && e.InnerException != null ? e.InnerException : e;
                _poseError = "Apply(\"" + on + "\"): " + inner.Message;
            }
        }
        if (Application.isPlaying && EditorApplication.isPaused) _poseStepWanted = true;
        if (!Application.isPlaying) EditorApplication.QueuePlayerLoopUpdate();
        foreach (var s in _tuners.Values) s.Dirty = true;
    }

    static Transform[] PoseLook(SaturaPoseBoard b)
    {
        double now = EditorApplication.timeSinceStartup;
        if (b == null || b.Staging == null) return new Transform[0];
        if (_poseLookOf == b.Staging && now - _poseLookAt < 1.0 && _poseLook.All(t => t != null)) return _poseLook;
        var set = new HashSet<Transform>();
        var list = new List<Transform>();
        void Add(Transform t)
        {
            if (t != null && list.Count < POSE_LOOK_MOST && set.Add(t)) list.Add(t);
        }
        foreach (var t in b.Staging.GetComponentsInChildren<Transform>()) Add(t);
        foreach (var k in b.Keys)
            foreach (var g in k.Groups)
                foreach (var h in g.Handles)
                {
                    Add(h.Target);
                    foreach (var o in h.Owners)
                    {
                        var c = o as Component;
                        var go = c != null ? c.gameObject : o as GameObject;
                        if (go != null && go.scene.IsValid()) foreach (var t in go.GetComponentsInChildren<Transform>()) Add(t);
                    }
                }
        (_poseLook, _poseLookOf, _poseLookAt) = (list.ToArray(), b.Staging, now);
        return _poseLook;
    }

    static readonly Vector3 PoseArm = new Vector3(0.03f, 0.05f, 0.08f);

    static Vector3[] PoseTake(Transform[] ts)
    {
        var p = new Vector3[ts.Length * 3];
        for (int i = 0; i < ts.Length; i++)
        {
            var t = ts[i];
            if (t == null) continue;
            var at = t.position;
            p[i * 3] = at;
            p[i * 3 + 1] = at + t.rotation * PoseArm;
            p[i * 3 + 2] = t.lossyScale * 0.05f;
        }
        return p;
    }

    static float PoseMoved(Vector3[] a, Vector3[] b, float[] per)
    {
        float most = 0f;
        int n = Mathf.Min(a.Length, b.Length);
        for (int i = 0; i < n; i++)
        {
            float d = (a[i] - b[i]).magnitude;
            if (d > most) most = d;
            if (per != null && i / 3 < per.Length && d > per[i / 3]) per[i / 3] = d;
        }
        return most;
    }

    static Transform[] PoseMovers(Transform[] ts, float[] per, float bar)
    {
        var idx = Enumerable.Range(0, Math.Min(ts.Length, per.Length)).Where(i => per[i] >= bar && ts[i] != null).OrderByDescending(i => per[i]).Take(48);
        return idx.Select(i => ts[i]).ToArray();
    }

    static void PoseWatchBegin(SaturaPoseBoard b, SaturaPoseHandle h, string gesture)
    {
        if (b == null || h == null || !PoseCheckable(h) || _poseCheck.Count > 0) return;
        double now = EditorApplication.timeSinceStartup;
        if (_poseWatch != null && _poseWatch.Id == h.Id && _poseWatch.Gesture == gesture)
        {
            _poseWatch.LastSet = now;
            return;
        }
        PoseWatchEnd();
        var ts = PoseLook(b);
        _poseWatch = new PoseWatchState { Id = h.Id, Label = h.Label, Key = PoseMoment(b, h), Gesture = gesture, HeldAtStart = PoseHeldOn(b), Ts = ts, Before = PoseTake(ts), Per = new float[ts.Length], Noise = _poseNoise, LastSet = now };
    }

    static void PoseWatchNext(SaturaPoseHandle h, string gesture)
    {
        if (_poseWatch != null && (h == null || _poseWatch.Id != h.Id || _poseWatch.Gesture != gesture)) PoseWatchEnd();
    }

    static void PoseWatchEnd()
    {
        var w = _poseWatch;
        _poseWatch = null;
        if (w == null) return;
        w.Most = Mathf.Max(w.Most, PoseMoved(w.Before, PoseTake(w.Ts), w.Per));
        var b = _poseBoard;
        if (b == null || b.Staging == null || w.Key == null || w.HeldAtStart != w.Key || PoseHeldOn(b) != w.Key) return;
        float bar = Mathf.Max(POSE_SEEN, w.Noise * 6f);
        PoseVerdict(b, w.Id, w.Label, w.Key, w.Most, bar, PoseMovers(w.Ts, w.Per, bar));
    }

    static void PoseVerdict(SaturaPoseBoard b, string id, string label, string key, float most, float bar, Transform[] movers)
    {
        if (most >= bar)
        {
            if (movers.Length > 0) _poseMoves[id] = movers;
            if (_poseStill.Remove(id))
            {
                _poseStillIds.Remove(id);
                _poseSent.Clear();
            }
            return;
        }
        var k = b.Find(key);
        var text = "\u201C" + label + "\u201D changes nothing you can see" + (k != null ? " on \u201C" + k.Title + "\u201D" : "");
        if (!_poseStill.ContainsKey(id)) _poseStillIds.Add(id);
        _poseStill[id] = text;
        _poseStillLabel[id] = label;
        _poseStillKey[id] = key ?? "";
        _poseSent.Clear();
        if (_poseStillLogged.Add(b.Staging.name + "/" + id)) Debug.LogWarning("[poses] " + b.Staging.name + ": " + text + " (the pose moved " + (most * 1000f).ToString("F2", CultureInfo.InvariantCulture) + " mm at most). Make it move the pose, or give it the moment it shows at: .Moment(\"key\").");
    }

    static void PoseLiveTick()
    {
        if (_poseStepWanted)
        {
            _poseStepWanted = false;
            if (Application.isPlaying && EditorApplication.isPaused) EditorApplication.Step();
        }
        var b = _poseBoard;
        var memo = b != null && b.Staging != null ? b.Staging.name + "/" + b.Variant : "";
        if (memo != _poseStillOf)
        {
            _poseStillOf = memo;
            _poseStill.Clear();
            _poseStillIds.Clear();
            _poseMoves.Clear();
            _posePrev = null;
            _poseNoise = 0f;
        }
        if (_poseCheck.Count > 0)
        {
            PoseCheckStep();
            return;
        }
        var w = _poseWatch;
        if (w != null)
        {
            var now = PoseTake(w.Ts);
            w.Most = Mathf.Max(w.Most, PoseMoved(w.Before, now, w.Per));
            if (EditorApplication.timeSinceStartup - w.LastSet > POSE_SETTLE) PoseWatchEnd();
            return;
        }
        if (b == null || b.Staging == null || !_poseShown)
        {
            _posePrev = null;
            return;
        }
        var ts = PoseLook(b);
        var snap = PoseTake(ts);
        if (_posePrev != null && _posePrev.Length == snap.Length) _poseNoise = Mathf.Max(PoseMoved(_posePrev, snap, null), _poseNoise * 0.95f);
        _posePrev = snap;
    }

    static void PoseCheckStep()
    {
        try
        {
            while (_poseCheck.Count > 0)
            {
                var top = _poseCheck.Peek();
                if (!top.MoveNext())
                {
                    _poseCheck.Pop();
                    continue;
                }
                if (top.Current is IEnumerator inner)
                {
                    _poseCheck.Push(inner);
                    continue;
                }
                return;
            }
        }
        catch (Exception e)
        {
            _poseCheck.Clear();
            _poseCheckText = "The check stopped: " + e.Message;
            Debug.LogException(e);
        }
        _poseSent.Clear();
    }

    static IEnumerator PoseFrames(int n)
    {
        int start = Time.frameCount, ticks = 0;
        double until = EditorApplication.timeSinceStartup + 3;
        while (EditorApplication.timeSinceStartup < until)
        {
            if (!Application.isPlaying) EditorApplication.QueuePlayerLoopUpdate();
            else if (EditorApplication.isPaused) _poseStepWanted = true;
            yield return null;
            ticks++;
            bool flowing = Application.isPlaying && !EditorApplication.isPaused;
            if (flowing ? Time.frameCount - start >= n : ticks >= n + 1) yield break;
        }
    }

    static bool PoseCheckable(SaturaPoseHandle h) => h != null && h.Kind != SaturaPoseKind.Transform && h.Get != null && h.Set != null && !PoseMotion(h) && !h.IsThreshold;

    static object[] PoseTries(SaturaPoseHandle h, object old)
    {
        switch (h.Kind)
        {
            case SaturaPoseKind.Point:
            {
                var v = old is Vector3 p ? p : Vector3.zero;
                string axes = string.IsNullOrEmpty(h.AxesText) ? "xyz" : h.AxesText;
                var step = new Vector3(axes.Contains("x") ? 0.04f : 0f, axes.Contains("y") ? 0.04f : 0f, axes.Contains("z") ? 0.04f : 0f);
                return new object[] { v + step, v - step };
            }
            case SaturaPoseKind.Surface:
            {
                var v = old is Vector3 p ? p : Vector3.zero;
                return new object[] { v + Vector3.right * 0.1f, v - Vector3.right * 0.1f };
            }
            case SaturaPoseKind.Direction:
            {
                var v = old is Vector3 d && d.sqrMagnitude > 1e-8f ? d : Vector3.forward;
                var axis = Vector3.Cross(v, Mathf.Abs(v.normalized.y) < 0.9f ? Vector3.up : Vector3.right).normalized;
                return new object[] { Quaternion.AngleAxis(35f, axis) * v, Quaternion.AngleAxis(-35f, Vector3.Cross(axis, v).normalized) * v };
            }
            case SaturaPoseKind.Toggle:
                return new object[] { !(old is bool on ? on : Convert.ToSingle(old, CultureInfo.InvariantCulture) > 0.5f) };
            default:
            {
                float f = old is bool bo ? (bo ? 1f : 0f) : Convert.ToSingle(old, CultureInfo.InvariantCulture);
                float far = Mathf.Abs(h.Max - f) > Mathf.Abs(f - h.Min) ? h.Max : h.Min, near = far == h.Max ? h.Min : h.Max;
                return Mathf.Abs(near - f) > 1e-5f ? new object[] { far, near } : new object[] { far };
            }
        }
    }

    static string PoseCheckStart(SaturaPoseBoard b, string onlyKey)
    {
        if (_poseCheck.Count > 0) return "a check is already running";
        if (!PoseManual(b) && !Application.isPlaying) return "Press Play first: this staging has its poses only while it plays";
        if (!string.IsNullOrEmpty(onlyKey) && b.Find(onlyKey) == null) return "no key pose '" + onlyKey + "'";
        _poseWatch = null;
        _poseCheckRows.Clear();
        _poseCheckDone = 0;
        _poseCheckTotal = b.Keys.Where(k => string.IsNullOrEmpty(onlyKey) || k.Id == onlyKey).Sum(k => k.Groups.Sum(g => g.Handles.Count(PoseCheckable)));
        _poseCheckText = "Checking " + _poseCheckTotal + " values\u2026";
        _poseCheck.Push(PoseCheckRun(b.Staging, onlyKey));
        return null;
    }

    static IEnumerator PoseCheckRun(SaturaStaging staging, string onlyKey)
    {
        var b = PoseBoardNow();
        var wasHold = PoseHolding(b);
        var keys = b.Ordered().Select(k => k.Id).ToList();
        int still = 0;
        foreach (var kid in keys)
        {
            b = PoseBoardNow();
            if (b == null || b.Staging != staging)
            {
                _poseCheckText = "The check stopped: the staging changed";
                yield break;
            }
            var key = b.Find(kid);
            var handles = b.Keys.Where(k => string.IsNullOrEmpty(onlyKey) || k.Id == onlyKey).SelectMany(k => k.Groups).SelectMany(g => g.Handles).Where(h => PoseCheckable(h) && PoseMoment(b, h) == kid).ToList();
            if (handles.Count == 0) continue;
            if (!key.Holdable)
            {
                _poseCheckRows.Add(key.Title + ": cannot be held, " + handles.Count + " values not checked");
                continue;
            }
            var err = PoseHolding(b) == kid && PoseHeldOn(b) == kid ? null : PoseHoldAt(b, kid);
            double until = EditorApplication.timeSinceStartup + 15;
            while (err == null && EditorApplication.timeSinceStartup < until)
            {
                b = PoseBoardNow();
                if (b != null && PoseHeldOn(b) == kid) break;
                yield return null;
            }
            if (err != null || b == null || PoseHeldOn(b) != kid)
            {
                _poseCheckRows.Add(key.Title + ": did not get there" + (err != null ? " (" + err + ")" : "") + ", " + handles.Count + " values not checked");
                _poseCheckDone += handles.Count;
                continue;
            }
            yield return PoseFrames(4);
            var ts = PoseLook(b);
            foreach (var h in handles)
            {
                _poseCheckText = "Checking " + key.Title + " \u00B7 " + h.Label + " (" + (_poseCheckDone + 1) + " of " + _poseCheckTotal + ")";
                _poseSent.Clear();
                object old;
                try { old = h.Get(); }
                catch (Exception e)
                {
                    _poseCheckRows.Add(key.Title + " \u00B7 " + h.Label + ": cannot read it (" + e.Message + ")");
                    _poseCheckDone++;
                    continue;
                }
                var a = PoseTake(ts);
                yield return PoseFrames(1);
                var before = PoseTake(ts);
                float noise = PoseMoved(a, before, null);
                float bar = Mathf.Max(POSE_SEEN, noise * 4f);
                var per = new float[ts.Length];
                float most = 0f;
                string failed = null;
                foreach (var v in PoseTries(h, old))
                {
                    try { h.Set(v); }
                    catch (Exception e)
                    {
                        failed = e.InnerException != null ? e.InnerException.Message : e.Message;
                        break;
                    }
                    PoseReapply(b);
                    PoseChanged(h, true);
                    yield return PoseFrames(2);
                    most = Mathf.Max(most, PoseMoved(before, PoseTake(ts), per));
                    if (most >= bar) break;
                }
                try { h.Set(old); }
                catch (Exception e) { failed = failed ?? e.Message; }
                PoseReapply(b);
                for (int i = 0; i < 12; i++)
                {
                    var was = PoseTake(ts);
                    yield return PoseFrames(1);
                    if (i > 0 && PoseMoved(was, PoseTake(ts), null) < 0.0002f) break;
                }
                _poseCheckDone++;
                if (failed != null)
                {
                    _poseCheckRows.Add(key.Title + " \u00B7 " + h.Label + ": cannot set it (" + failed + ")");
                    continue;
                }
                bool shows = most >= bar;
                if (!shows) still++;
                _poseCheckRows.Add(key.Title + " \u00B7 " + h.Label + ": " + (most * 1000f).ToString("F1", CultureInfo.InvariantCulture) + " mm" + (shows ? "" : " \u2014 changes nothing you can see"));
                var nb = PoseBoardNow();
                if (nb != null) PoseVerdict(nb, h.Id, h.Label, kid, most, bar, PoseMovers(ts, per, bar));
            }
        }
        b = PoseBoardNow();
        if (b != null && b.Staging == staging)
        {
            if (wasHold != null) PoseHoldAt(b, wasHold);
            else PoseAskHold(b, null);
        }
        _poseCheckText = "Checked " + _poseCheckDone + " values: " + (still == 0 ? "every one changes the pose you see." : still + " change nothing you can see.");
        Debug.Log("[poses] " + staging.name + " check: " + _poseCheckText + "\n" + string.Join("\n", _poseCheckRows));
    }

    static void PoseLiveJson(StringBuilder sb)
    {
        sb.Append(",\"selected\":").Append(JStr(PoseSelectedId() ?? "")).Append(",\"drawn\":[");
        for (int i = 0; i < _poseDrawn.Count; i++)
        {
            if (i > 0) sb.Append(',');
            sb.Append(JStr(_poseDrawn[i]));
        }
        sb.Append("],\"dots\":").Append(_poseDrawnDots.ToString(Inv));
        sb.Append(",\"still\":[");
        for (int i = 0; i < _poseStillIds.Count; i++)
        {
            var id = _poseStillIds[i];
            if (i > 0) sb.Append(',');
            sb.Append("{\"id\":").Append(JStr(id)).Append(",\"label\":").Append(JStr(_poseStillLabel.TryGetValue(id, out var l) ? l : "")).Append(",\"key\":").Append(JStr(_poseStillKey.TryGetValue(id, out var k) ? k : "")).Append(",\"text\":").Append(JStr(_poseStill[id])).Append('}');
        }
        sb.Append("],\"check\":{\"running\":").Append(_poseCheck.Count > 0 ? "true" : "false");
        sb.Append(",\"done\":").Append(_poseCheckDone.ToString(Inv)).Append(",\"total\":").Append(_poseCheckTotal.ToString(Inv));
        sb.Append(",\"text\":").Append(JStr(_poseCheckText)).Append(",\"rows\":[");
        for (int i = 0; i < _poseCheckRows.Count; i++)
        {
            if (i > 0) sb.Append(',');
            sb.Append(JStr(_poseCheckRows[i]));
        }
        sb.Append("]}");
    }

    static void PoseHandlePoints(SaturaPoseHandle h, List<Vector3> pts)
    {
        if (h.Kind == SaturaPoseKind.Transform)
        {
            if (h.Target != null) pts.Add(h.Target.position);
            return;
        }
        if (h.Frame == null) return;
        SaturaPoseFrame f;
        try { f = h.Frame(); }
        catch { return; }
        pts.Add(f.Origin);
        object v = null;
        try { v = h.Get != null ? h.Get() : null; }
        catch { }
        float scale = Mathf.Abs(f.Scale.x) < 1e-6f ? 1f : f.Scale.x;
        switch (h.Kind)
        {
            case SaturaPoseKind.Point:
                if (v is Vector3 p) pts.Add(f.Origin + f.Rotation * Vector3.Scale(p, f.Scale));
                break;
            case SaturaPoseKind.Surface:
                if (v is Vector3 sp) pts.Add(sp);
                break;
            case SaturaPoseKind.Angle:
            {
                float r = Mathf.Abs(f.Scale.x) < 1e-4f ? 0.15f : Mathf.Abs(f.Scale.x);
                pts.Add(f.Origin + f.Rotation * Vector3.forward * r);
                pts.Add(f.Origin + f.Rotation * Vector3.right * r);
                pts.Add(f.Origin - f.Rotation * Vector3.right * r);
                break;
            }
            case SaturaPoseKind.Distance:
                if (v is float d) pts.Add(f.Origin + f.Rotation * Vector3.forward * (d * scale));
                break;
            case SaturaPoseKind.Direction:
                if (v is Vector3 dir && dir.sqrMagnitude > 1e-8f) pts.Add(f.Origin + f.Rotation * Vector3.Scale(dir.normalized, new Vector3(Mathf.Sign(f.Scale.x), Mathf.Sign(f.Scale.y), Mathf.Sign(f.Scale.z))) * 0.12f);
                break;
        }
    }

    static int PoseBlocked(List<Vector3> pts, Vector3 forward, float distance)
    {
        int n = 0;
        foreach (var p in pts)
            if (Physics.Raycast(p, -forward, distance, ~(1 << 2), QueryTriggerInteraction.Ignore)) n++;
        return n;
    }

    static string PoseFocusJson(SaturaPoseBoard b, string session)
    {
        var g = PoseGroupNow(b);
        if (g == null) return null;
        var anchors = new List<Vector3>();
        foreach (var h in g.Handles) PoseHandlePoints(h, anchors);
        var pts = new List<Vector3>(anchors);
        foreach (var h in g.Handles)
            if (_poseMoves.TryGetValue(h.Id, out var movers))
                foreach (var t in movers)
                    if (t != null) pts.Add(t.position);
        if (pts.Count == 0) return null;
        var bounds = new Bounds(pts[0], Vector3.zero);
        foreach (var p in pts) bounds.Encapsulate(p);
        bounds.size = Vector3.Max(bounds.size, Vector3.one * 0.2f);
        var sb = new StringBuilder(160);
        sb.Append("{\"center\":[").Append(PoseNum(bounds.center.x)).Append(',').Append(PoseNum(bounds.center.y)).Append(',').Append(PoseNum(bounds.center.z));
        sb.Append("],\"size\":[").Append(PoseNum(bounds.size.x)).Append(',').Append(PoseNum(bounds.size.y)).Append(',').Append(PoseNum(bounds.size.z)).Append(']');
        var s = FindTuner(session);
        if (s != null && s.Ortho <= 0f && !PoseEyeHeld(s))
        {
            var look = new List<Vector3> { bounds.center };
            look.AddRange(anchors.Take(7));
            float distance = bounds.extents.magnitude * 3f + 0.4f;
            var fwd = s.CamRot * Vector3.forward;
            float yaw = Mathf.Atan2(fwd.x, fwd.z) * Mathf.Rad2Deg, pitch = Mathf.Asin(Mathf.Clamp(-fwd.y, -1f, 1f)) * Mathf.Rad2Deg;
            int blocked = PoseBlocked(look, fwd, distance);
            if (blocked * 2 > look.Count)
            {
                float bestYaw = yaw, bestPitch = pitch;
                int best = blocked;
                foreach (var dp in new[] { 0f, 30f })
                    foreach (var dy in new[] { 45f, -45f, 90f, -90f, 135f, -135f, 180f })
                    {
                        float py = Mathf.Clamp(pitch + dp, -80f, 80f), yy = yaw + dy;
                        int n = PoseBlocked(look, Quaternion.Euler(py, yy, 0f) * Vector3.forward, distance);
                        if (n < best)
                        {
                            (best, bestYaw, bestPitch) = (n, yy, py);
                            if (n == 0) break;
                        }
                    }
                if (best < blocked)
                {
                    bestYaw = Mathf.Repeat(bestYaw + 180f, 360f) - 180f;
                    sb.Append(",\"yaw\":").Append(PoseNum(bestYaw)).Append(",\"pitch\":").Append(PoseNum(bestPitch));
                }
            }
        }
        sb.Append(",\"group\":").Append(JStr(g.Id)).Append('}');
        return sb.ToString();
    }
}
