using System;
using System.Collections.Generic;
using System.Linq;
using UnityEngine;

namespace SaturaSpace
{

[AttributeUsage(AttributeTargets.Method, AllowMultiple = false, Inherited = true)]
public sealed class SaturaScenarioAttribute : Attribute
{
    public string Description { get; }
    public bool Loop { get; set; }

    public SaturaScenarioAttribute(string description = "")
    {
        Description = description ?? "";
    }
}

public sealed class SaturaCheckException : Exception
{
    public SaturaCheckException(string message) : base(message) { }
}

[DefaultExecutionOrder(-32000)]
public abstract class SaturaStaging : MonoBehaviour
{
    static SaturaStaging _spawnTemplate;
    static Transform _templates;

    GameObject _template;
    internal bool Used;
    [SerializeField, HideInInspector] List<SaturaPoseShots> _saturaPoses = new List<SaturaPoseShots>();

    public string RunningScenario => SaturaHandles.RunningOn(this);

    protected virtual void Awake()
    {
        if (!Application.isPlaying) return;
        if (_spawnTemplate != null)
        {
            _template = _spawnTemplate._template;
            return;
        }
        if (_template != null) return;
        if (_templates == null || _templates.gameObject.scene != gameObject.scene)
        {
            var holder = new GameObject("[SaturaStaging templates]") { hideFlags = HideFlags.HideInHierarchy };
            holder.SetActive(false);
            if (gameObject.scene.IsValid()) UnityEngine.SceneManagement.SceneManager.MoveGameObjectToScene(holder, gameObject.scene);
            _templates = holder.transform;
        }
        var t = transform;
        _template = Instantiate(gameObject, _templates);
        _template.name = gameObject.name;
        _template.transform.localPosition = t.localPosition;
        _template.transform.localRotation = t.localRotation;
        _template.transform.localScale = t.localScale;
    }

    public virtual Bounds FocusBounds()
    {
        var all = GetComponentsInChildren<Renderer>();
        return BoundsOf(all, true, out var subject) ? subject : BoundsOf(all, false, out var whole) ? whole : new Bounds(transform.position, Vector3.one);
    }

    static bool BoundsOf(Renderer[] all, bool skipBlocks, out Bounds b)
    {
        bool any = false;
        b = default;
        foreach (var r in all)
        {
            if (r == null || !r.enabled || r is ParticleSystemRenderer) continue;
            if (skipBlocks && SaturaPrototype.Uses(r)) continue;
            if (!any)
            {
                b = r.bounds;
                any = true;
            }
            else b.Encapsulate(r.bounds);
        }
        return any;
    }

    public string PrefabPath()
    {
#if UNITY_EDITOR
        var key = "satura.staging.prefab:" + gameObject.scene.path + ":" + PathOf(transform);
        if (Application.isPlaying) return UnityEditor.SessionState.GetString(key, "");
        var path = UnityEditor.PrefabUtility.GetPrefabAssetPathOfNearestInstanceRoot(gameObject) ?? "";
        UnityEditor.SessionState.SetString(key, path);
        return path;
#else
        return "";
#endif
    }

    protected virtual void Poses(SaturaPoseBoard board)
    {
    }

    public SaturaPoseBoard PoseBoard()
    {
        var board = new SaturaPoseBoard(this);
        Poses(board);
        if (board.Keys.Count == 0 && board.Variants.Count == 0 && board.Hold == null && string.IsNullOrEmpty(board.Scenario)) return null;
        board.Seal();
        return board;
    }

    SaturaPoseShots PoseShots(string key, bool create)
    {
        foreach (var k in _saturaPoses)
            if (k.key == key) return k;
        if (!create) return null;
        var made = new SaturaPoseShots { key = key ?? "" };
        _saturaPoses.Add(made);
        return made;
    }

    string PosePath(Transform t)
    {
        if (t == null || t == transform) return "";
        var parts = new List<string>();
        for (var c = t; c != null && c != transform; c = c.parent) parts.Add(c.name);
        parts.Reverse();
        return string.Join("/", parts);
    }

    Transform PoseTarget(string path) => string.IsNullOrEmpty(path) ? transform : transform.Find(path);

    public bool HasPose(string key) => PoseShots(key, false) != null;

    public void KeepPose(string key, Transform target)
    {
        if (target == null) return;
        var shots = PoseShots(key, true);
        var path = PosePath(target);
        SaturaPoseShot shot = null;
        foreach (var s in shots.shots)
            if (s.path == path) shot = s;
        if (shot == null)
        {
            shot = new SaturaPoseShot { path = path };
            shots.shots.Add(shot);
        }
        shot.position = target.localPosition;
        shot.rotation = target.localRotation;
        shot.scale = target.localScale;
    }

    public bool ApplyPose(string key)
    {
        var shots = PoseShots(key, false);
        if (shots == null) return false;
        bool any = false;
        foreach (var s in shots.shots)
        {
            var t = PoseTarget(s.path);
            if (t == null) continue;
            t.localPosition = s.position;
            t.localRotation = s.rotation;
            t.localScale = s.scale;
            any = true;
        }
        return any;
    }

    public bool BlendPose(string from, string to, float amount)
    {
        var a = PoseShots(from, false);
        var b = PoseShots(to, false);
        if (a == null || b == null) return false;
        bool any = false;
        foreach (var s in a.shots)
        {
            SaturaPoseShot e = null;
            foreach (var x in b.shots)
                if (x.path == s.path) e = x;
            var t = PoseTarget(s.path);
            if (e == null || t == null) continue;
            t.localPosition = Vector3.LerpUnclamped(s.position, e.position, amount);
            t.localRotation = Quaternion.SlerpUnclamped(s.rotation, e.rotation, amount);
            t.localScale = Vector3.LerpUnclamped(s.scale, e.scale, amount);
            any = true;
        }
        return any;
    }

    protected void Check(bool condition, string what)
    {
        var label = string.IsNullOrWhiteSpace(what) ? "check" : what.Trim();
        SaturaHandles.RecordCheck(this, label, condition);
        if (!condition) throw new SaturaCheckException(label);
        Debug.Log("check passed: " + label);
    }

    protected void Plot(string name, float value) => SaturaHandles.RecordPlot(this, name, value, float.NaN, float.NaN, false);

    protected void Plot(string name, float value, float min, float max) => SaturaHandles.RecordPlot(this, name, value, min, max, true);

    protected void Metric(string name, float value, string unit = "", float min = float.NegativeInfinity, float max = float.PositiveInfinity)
    {
        var label = string.IsNullOrWhiteSpace(name) ? "metric" : name.Trim();
        SaturaHandles.RecordMetric(this, label, value, unit, min, max);
        bool low = !float.IsNaN(min) && !float.IsNegativeInfinity(min);
        bool high = !float.IsNaN(max) && !float.IsPositiveInfinity(max);
        if (!low && !high) return;
        var u = string.IsNullOrWhiteSpace(unit) ? "" : " " + unit.Trim();
        var range = low && high ? Num(min) + "–" + Num(max) : low ? "at least " + Num(min) : "at most " + Num(max);
        Check((!low || value >= min) && (!high || value <= max), label + " " + Num(value) + u + ", allowed " + range + u);
    }

    protected void Track(Component target)
    {
        if (target != null) SaturaHandles.RecordTrack(this, target.transform);
    }

    protected void Track(GameObject target)
    {
        if (target != null) SaturaHandles.RecordTrack(this, target.transform);
    }

    protected void Step(string name) => SaturaHandles.RecordStep(this, name);

    protected void Snapshot(string name = "") => SaturaHandles.RecordSnapshot(this, name);

    static string Num(float v) => v.ToString("0.###", System.Globalization.CultureInfo.InvariantCulture);

    internal SaturaStaging Fresh(out string note)
    {
        note = null;
        GameObject made = null;
        if (_template != null)
        {
            _spawnTemplate = this;
            try { made = Instantiate(_template, transform.parent); }
            finally { _spawnTemplate = null; }
            var src = _template.transform;
            made.transform.localPosition = src.localPosition;
            made.transform.localRotation = src.localRotation;
            made.transform.localScale = src.localScale;
        }
        else
        {
            var asset = SourcePrefab();
            if (asset == null) return null;
            made = Instantiate(asset, transform.parent);
            made.transform.localPosition = transform.localPosition;
            made.transform.localRotation = transform.localRotation;
            made.transform.localScale = transform.localScale;
            note = name + " was reset from its prefab asset, without the scene's overrides: its staging script has its own Awake that doesn't call base.Awake()";
        }
        made.name = gameObject.name;
        made.transform.SetSiblingIndex(transform.GetSiblingIndex());
        var fresh = made.GetComponent(GetType()) as SaturaStaging;
        if (fresh != null) fresh._saturaPoses = _saturaPoses;
        gameObject.SetActive(false);
        Destroy(gameObject);
        return fresh;
    }

    GameObject SourcePrefab()
    {
#if UNITY_EDITOR
        return UnityEditor.PrefabUtility.GetCorrespondingObjectFromOriginalSource(gameObject);
#else
        return null;
#endif
    }

    internal static List<SaturaStaging> LiveAll()
    {
#if UNITY_6000_6_OR_NEWER
        var all = UnityEngine.Object.FindObjectsByType<SaturaStaging>(FindObjectsInactive.Exclude);
#else
        var all = UnityEngine.Object.FindObjectsByType<SaturaStaging>(FindObjectsInactive.Exclude, FindObjectsSortMode.None);
#endif
        return all
            .Where(s => s != null && s.gameObject.scene.IsValid() && s.gameObject.scene.isLoaded && (s.gameObject.hideFlags & HideFlags.HideInHierarchy) == 0)
            .OrderBy(s => s.gameObject.scene.path, StringComparer.Ordinal)
            .ThenBy(s => s.transform.GetSiblingIndex())
            .ToList();
    }

    public static string PathOf(Transform t)
    {
        var parts = new List<string>();
        for (; t != null; t = t.parent) parts.Add(t.name);
        parts.Reverse();
        return string.Join("/", parts);
    }
}
}
