using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Reflection;
using UnityEngine;

namespace SaturaSpace
{

public struct SaturaPoseFrame
{
    public Vector3 Origin;
    public Quaternion Rotation;
    public Vector3 Scale;

    public SaturaPoseFrame(Vector3 origin, Quaternion rotation)
    {
        Origin = origin;
        Rotation = rotation;
        Scale = Vector3.one;
    }

    public SaturaPoseFrame(Vector3 origin, Quaternion rotation, Vector3 scale)
    {
        Origin = origin;
        Rotation = rotation;
        Scale = scale;
    }

    public static SaturaPoseFrame World => new SaturaPoseFrame(Vector3.zero, Quaternion.identity);

    public static SaturaPoseFrame At(Vector3 origin) => new SaturaPoseFrame(origin, Quaternion.identity);

    public static SaturaPoseFrame Of(Transform t) => t != null ? new SaturaPoseFrame(t.position, t.rotation, t.lossyScale) : World;

    public static SaturaPoseFrame Ray(Vector3 origin, Vector3 direction, float scale = 1f)
    {
        return new SaturaPoseFrame(origin, Quaternion.LookRotation(direction.sqrMagnitude > 1e-8f ? direction.normalized : Vector3.up), new Vector3(scale, 1f, 1f));
    }

    public static SaturaPoseFrame Arc(Vector3 centre, Vector3 axis, Vector3 zero, float radius, float sign = 1f)
    {
        var n = axis.sqrMagnitude > 1e-8f ? axis.normalized : Vector3.up;
        var z = Vector3.ProjectOnPlane(zero, n);
        if (z.sqrMagnitude < 1e-6f) z = Vector3.ProjectOnPlane(Mathf.Abs(n.y) < 0.9f ? Vector3.up : Vector3.forward, n);
        return new SaturaPoseFrame(centre, Quaternion.LookRotation(z.normalized, n), new Vector3(radius, sign, 1f));
    }
}

public enum SaturaPoseKind
{
    Point,
    Direction,
    Angle,
    Distance,
    Number,
    Toggle,
    Surface,
    Transform,
    Time
}

public struct SaturaPoseAt
{
    Transform _transform;
    Func<SaturaPoseFrame> _live;
    SaturaPoseFrame _fixed;
    bool _set;

    public static implicit operator SaturaPoseAt(Transform t) => new SaturaPoseAt { _transform = t, _set = t != null };
    public static implicit operator SaturaPoseAt(Component c) => c != null ? c.transform : null;
    public static implicit operator SaturaPoseAt(GameObject g) => g != null ? g.transform : null;
    public static implicit operator SaturaPoseAt(Func<SaturaPoseFrame> f) => new SaturaPoseAt { _live = f, _set = f != null };
    public static implicit operator SaturaPoseAt(SaturaPoseFrame f) => new SaturaPoseAt { _fixed = f, _set = true };
    public static implicit operator SaturaPoseAt(Vector3 p) => new SaturaPoseAt { _fixed = SaturaPoseFrame.At(p), _set = true };

    public Func<SaturaPoseFrame> Frame(SaturaPoseKind kind, Transform fallback)
    {
        if (_live != null) return _live;
        var t = _transform != null ? _transform : !_set ? fallback : null;
        if (t == null)
        {
            var f = _set ? _fixed : SaturaPoseFrame.World;
            return () => f;
        }
        if (kind == SaturaPoseKind.Angle) return () => new SaturaPoseFrame(t.position, t.rotation, new Vector3(0.15f, 1f, 1f));
        if (kind == SaturaPoseKind.Distance || kind == SaturaPoseKind.Number || kind == SaturaPoseKind.Toggle) return () => new SaturaPoseFrame(t.position, t.rotation);
        return () => SaturaPoseFrame.Of(t);
    }
}

public sealed class SaturaPoseHandle
{
    public string Id = "";
    public string Label = "";
    public SaturaPoseKind Kind;
    public string HintText = "";
    public string UnitText = "";
    public string AxesText = "xyz";
    public float Min;
    public float Max = 1f;
    public float Scale = 1f;
    public bool Box;
    public bool Extra;
    public bool IsThreshold;
    public Func<SaturaPoseFrame> Frame;
    public Func<object> Get;
    public Action<object> Set;
    public Func<string> Readout;
    public Action<bool> Changed;
    public UnityEngine.Object[] Owners = new UnityEngine.Object[0];
    public Transform Target;
    public string ShotKey;

    public SaturaPoseHandle Named(string id)
    {
        Id = id ?? "";
        return this;
    }

    public SaturaPoseHandle Hint(string text)
    {
        HintText = text ?? "";
        return this;
    }

    public SaturaPoseHandle Unit(string unit, float scale = 1f)
    {
        UnitText = unit ?? "";
        Scale = scale;
        return this;
    }

    public SaturaPoseHandle Axes(string axes)
    {
        AxesText = string.IsNullOrEmpty(axes) ? "xyz" : axes;
        return this;
    }

    public SaturaPoseHandle Range(float min, float max)
    {
        Min = min;
        Max = max;
        return this;
    }

    public SaturaPoseHandle Says(Func<string> readout)
    {
        Readout = readout;
        return this;
    }

    public SaturaPoseHandle OnChange(Action<bool> changed)
    {
        Changed = changed;
        return this;
    }

    public SaturaPoseHandle Threshold()
    {
        IsThreshold = true;
        return this;
    }

    public SaturaPoseHandle Records(params UnityEngine.Object[] owners)
    {
        Owners = owners ?? new UnityEngine.Object[0];
        return this;
    }
}

public abstract class SaturaPoseHandles
{
    public abstract SaturaPoseBoard Board { get; }

    protected abstract SaturaPoseGroup Into { get; }

    public SaturaPoseHandle Add(SaturaPoseHandle handle)
    {
        Into.Handles.Add(handle);
        return handle;
    }

    SaturaPoseHandle Make(SaturaPoseKind kind, string label, SaturaPoseAt at, Func<object> get, Action<object> set)
    {
        var board = Board;
        return Add(new SaturaPoseHandle { Kind = kind, Label = label ?? "", Frame = at.Frame(kind, board != null && board.Staging != null ? board.Staging.transform : null), Get = get, Set = set });
    }

    SaturaPoseHandle Bound(SaturaPoseKind kind, string label, string path, SaturaPoseAt at)
    {
        var owner = Board != null ? Board.Owner : null;
        if (owner == null) throw new InvalidOperationException("Call board.Bind(object) before binding '" + label + "' to the path " + path);
        var h = Make(kind, label, at, () => SaturaPoseField.Get(owner, path), v => SaturaPoseField.Set(owner, path, v));
        var unityOwner = owner as UnityEngine.Object;
        if (unityOwner != null) h.Owners = new[] { unityOwner };
        return h;
    }

    public SaturaPoseHandle Point(string label, string path, SaturaPoseAt at = default(SaturaPoseAt)) => Bound(SaturaPoseKind.Point, label, path, at).Unit("cm", 100f);

    public SaturaPoseHandle Point(string label, Func<Vector3> get, Action<Vector3> set, SaturaPoseAt at = default(SaturaPoseAt)) => Make(SaturaPoseKind.Point, label, at, () => get(), v => set((Vector3)v)).Unit("cm", 100f);

    public SaturaPoseHandle Direction(string label, string path, SaturaPoseAt at = default(SaturaPoseAt)) => Bound(SaturaPoseKind.Direction, label, path, at);

    public SaturaPoseHandle Direction(string label, Func<Vector3> get, Action<Vector3> set, SaturaPoseAt at = default(SaturaPoseAt)) => Make(SaturaPoseKind.Direction, label, at, () => get(), v => set((Vector3)v));

    public SaturaPoseHandle Angle(string label, string path, float min, float max, SaturaPoseAt at = default(SaturaPoseAt)) => Bound(SaturaPoseKind.Angle, label, path, at).Range(min, max).Unit("°");

    public SaturaPoseHandle Angle(string label, Func<float> get, Action<float> set, float min, float max, SaturaPoseAt at = default(SaturaPoseAt)) => Make(SaturaPoseKind.Angle, label, at, () => get(), v => set(Convert.ToSingle(v))).Range(min, max).Unit("°");

    public SaturaPoseHandle Distance(string label, string path, float min, float max, SaturaPoseAt at = default(SaturaPoseAt)) => Bound(SaturaPoseKind.Distance, label, path, at).Range(min, max).Unit("cm", 100f);

    public SaturaPoseHandle Distance(string label, Func<float> get, Action<float> set, float min, float max, SaturaPoseAt at = default(SaturaPoseAt)) => Make(SaturaPoseKind.Distance, label, at, () => get(), v => set(Convert.ToSingle(v))).Range(min, max).Unit("cm", 100f);

    public SaturaPoseHandle Number(string label, string path, float min, float max, SaturaPoseAt at = default(SaturaPoseAt)) => Bound(SaturaPoseKind.Number, label, path, at).Range(min, max);

    public SaturaPoseHandle Number(string label, Func<float> get, Action<float> set, float min, float max, SaturaPoseAt at = default(SaturaPoseAt)) => Make(SaturaPoseKind.Number, label, at, () => get(), v => set(Convert.ToSingle(v))).Range(min, max);

    public SaturaPoseHandle Toggle(string label, string path, SaturaPoseAt at = default(SaturaPoseAt)) => Bound(SaturaPoseKind.Toggle, label, path, at);

    public SaturaPoseHandle Toggle(string label, Func<bool> get, Action<bool> set, SaturaPoseAt at = default(SaturaPoseAt)) => Make(SaturaPoseKind.Toggle, label, at, () => get(), v => set(v is bool b ? b : Convert.ToSingle(v) > 0.5f));

    public SaturaPoseHandle Surface(string label, Func<Vector3> get, Action<Vector3> set)
    {
        return Add(new SaturaPoseHandle { Kind = SaturaPoseKind.Surface, Label = label ?? "", Frame = () => SaturaPoseFrame.At(get()), Get = () => get(), Set = v => set((Vector3)v) });
    }

    public SaturaPoseHandle Surface(Transform marker, string label = null)
    {
        var h = Surface(label ?? (marker != null ? marker.name : ""), () => marker.position, v => marker.position = v);
        if (marker != null) h.Owners = new UnityEngine.Object[] { marker };
        return h;
    }

    public SaturaPoseHandle Move(Transform target, string label = null)
    {
        return Add(new SaturaPoseHandle { Kind = SaturaPoseKind.Transform, Label = label ?? (target != null ? target.name : ""), Target = target, UnitText = "cm", Scale = 100f, Owners = target != null ? new UnityEngine.Object[] { target } : new UnityEngine.Object[0] });
    }
}

public sealed class SaturaPoseGroup : SaturaPoseHandles
{
    public string Id = "";
    public string Title = "";
    public string About = "";
    public string Color = "";
    public string ActionLabel = "";
    public Action Action;
    public UnityEngine.Object[] ActionOwners = new UnityEngine.Object[0];
    public readonly List<SaturaPoseHandle> Handles = new List<SaturaPoseHandle>();
    public SaturaPoseKey Key;

    public override SaturaPoseBoard Board => Key != null ? Key.Board : null;

    protected override SaturaPoseGroup Into => this;

    public SaturaPoseGroup Button(string label, Action action, params UnityEngine.Object[] records)
    {
        ActionLabel = label ?? "";
        Action = action;
        ActionOwners = records ?? new UnityEngine.Object[0];
        return this;
    }
}

public sealed class SaturaPoseKey : SaturaPoseHandles
{
    public string Id = "";
    public string Title = "";
    public string About = "";
    public string Color = "";
    public string Inside = "";
    public bool Holdable = true;
    public bool Wrap;
    public Func<Vector3?> Mark;
    public readonly List<SaturaPoseGroup> Groups = new List<SaturaPoseGroup>();
    public readonly List<SaturaPoseHandle> Times = new List<SaturaPoseHandle>();
    SaturaPoseBoard _board;

    public SaturaPoseKey(SaturaPoseBoard board)
    {
        _board = board;
    }

    public override SaturaPoseBoard Board => _board;

    protected override SaturaPoseGroup Into
    {
        get
        {
            foreach (var x in Groups)
                if (x.Id == "pose") return x;
            return Group("pose", "Pose");
        }
    }

    public SaturaPoseGroup Group(string id, string title = null, string color = "", string about = "")
    {
        var g = new SaturaPoseGroup { Id = id ?? "", Title = title ?? id ?? "", Color = color ?? "", About = about ?? "", Key = this };
        Groups.Add(g);
        return g;
    }

    public SaturaPoseHandle Time(string label, Func<float> get, Action<float> set, float max = 2f)
    {
        var h = new SaturaPoseHandle { Kind = SaturaPoseKind.Time, Label = label ?? "", Min = 0.02f, Max = max, Box = true, Get = () => get(), Set = v => set(Convert.ToSingle(v)), UnitText = "s" };
        Times.Add(h);
        return h;
    }

    public SaturaPoseHandle Time(string label, string path, float max = 2f)
    {
        var owner = _board != null ? _board.Owner : null;
        if (owner == null) throw new InvalidOperationException("Call board.Bind(object) before binding '" + label + "' to the path " + path);
        var h = Time(label, () => SaturaPoseField.Number(owner, path), v => SaturaPoseField.Set(owner, path, v), max);
        var unityOwner = owner as UnityEngine.Object;
        if (unityOwner != null) h.Owners = new[] { unityOwner };
        return h;
    }

    public SaturaPoseHandle Pace(string label, Func<float> get, Action<float> set, float min, float max)
    {
        var h = new SaturaPoseHandle { Kind = SaturaPoseKind.Number, Label = label ?? "", Min = min, Max = max, Box = true, Extra = true, Get = () => get(), Set = v => set(Convert.ToSingle(v)) };
        Times.Add(h);
        return h;
    }

    public SaturaPoseHandle Pace(string label, string path, float min, float max)
    {
        var owner = _board != null ? _board.Owner : null;
        if (owner == null) throw new InvalidOperationException("Call board.Bind(object) before binding '" + label + "' to the path " + path);
        var h = Pace(label, () => SaturaPoseField.Number(owner, path), v => SaturaPoseField.Set(owner, path, v), min, max);
        var unityOwner = owner as UnityEngine.Object;
        if (unityOwner != null) h.Owners = new[] { unityOwner };
        return h;
    }

    public SaturaPoseKey Poses(params Transform[] targets)
    {
        foreach (var t in targets)
        {
            if (t == null) continue;
            Move(t).ShotKey = Id;
        }
        return this;
    }

    public SaturaPoseKey After(string parent)
    {
        Inside = parent ?? "";
        return this;
    }
}

public sealed class SaturaPoseVariant
{
    public string Name = "";
    public string About = "";
}

public sealed class SaturaPoseBoard
{
    public readonly SaturaStaging Staging;
    public string Title = "";
    public string Scenario = "";
    public string Store = "";
    public int Variant;
    public object Owner;
    public Action<int> OnVariant;
    public Action<string> Hold;
    public Func<string> Holding;
    public Func<string> HeldOn;
    public Func<string> Reached;
    public Func<string> Status;
    public Func<Vector3> Focus;
    public Action Replay;
    public Action Draw;
    public readonly List<SaturaPoseVariant> Variants = new List<SaturaPoseVariant>();
    public readonly List<SaturaPoseKey> Keys = new List<SaturaPoseKey>();

    public SaturaPoseBoard(SaturaStaging staging)
    {
        Staging = staging;
    }

    public SaturaPoseBoard Bind(object owner)
    {
        Owner = owner;
        return this;
    }

    public SaturaPoseKey Key(string id, string title = null, string color = "", string about = "")
    {
        var k = new SaturaPoseKey(this) { Id = id ?? "", Title = title ?? id ?? "", Color = color ?? "", About = about ?? "" };
        Keys.Add(k);
        return k;
    }

    public SaturaPoseBoard Loop(string scenario, Action<string> hold, Func<string> heldOn)
    {
        Scenario = scenario ?? "";
        Hold = hold;
        HeldOn = heldOn;
        return this;
    }

    public SaturaPoseVariant AddVariant(string name, string about = "")
    {
        var v = new SaturaPoseVariant { Name = name ?? "", About = about ?? "" };
        Variants.Add(v);
        return v;
    }

    public SaturaPoseKey Find(string id)
    {
        foreach (var k in Keys)
            if (k.Id == id) return k;
        return null;
    }

    public List<SaturaPoseKey> Ordered()
    {
        var list = new List<SaturaPoseKey>();
        foreach (var k in Keys)
        {
            if (!string.IsNullOrEmpty(k.Inside) && Find(k.Inside) != null) continue;
            foreach (var x in Keys)
                if (x.Inside == k.Id && !string.IsNullOrEmpty(k.Id)) list.Add(x);
            list.Add(k);
        }
        return list;
    }

    public string StorePath()
    {
        if (!string.IsNullOrEmpty(Store)) return Store;
        var scene = Staging != null ? Staging.gameObject.scene.name : "";
        var name = Staging != null ? Staging.GetType().Name : "Poses";
        return "Assets/SaturaPoses/" + (string.IsNullOrEmpty(scene) ? "" : scene + "-") + name + ".json";
    }

    public void Seal()
    {
        var seen = new HashSet<string>();
        foreach (var k in Keys)
        {
            foreach (var t in k.Times)
            {
                if (string.IsNullOrEmpty(t.Id)) t.Id = k.Id + "~" + t.Label;
                t.Id = Unique(seen, t.Id);
            }
            foreach (var g in k.Groups)
                foreach (var h in g.Handles)
                {
                    if (string.IsNullOrEmpty(h.Id)) h.Id = k.Id + "." + g.Id + ":" + h.Label;
                    h.Id = Unique(seen, h.Id);
                }
        }
    }

    static string Unique(HashSet<string> seen, string id)
    {
        if (seen.Add(id)) return id;
        for (int i = 2; ; i++)
            if (seen.Add(id + "#" + i)) return id + "#" + i;
    }
}

public static class SaturaPoseField
{
    const BindingFlags Flags = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;

    public static object Get(object root, string path)
    {
        if (string.IsNullOrEmpty(path)) return root;
        foreach (var seg in path.Split('.'))
        {
            if (root == null) return null;
            root = Member(root, seg);
        }
        return root;
    }

    public static Vector3 Vector(object root, string path) => Get(root, path) is Vector3 v ? v : Vector3.zero;

    public static float Number(object root, string path)
    {
        var v = Get(root, path);
        if (v is bool b) return b ? 1f : 0f;
        if (v == null) return 0f;
        try { return Convert.ToSingle(v, CultureInfo.InvariantCulture); }
        catch { return 0f; }
    }

    public static void Set(object root, string path, object value)
    {
        if (root == null) throw new ArgumentNullException(nameof(root));
        SetAt(root, path.Split('.'), 0, value);
    }

    static object Member(object o, string seg)
    {
        if (o is Vector3 v3) return seg == "x" ? v3.x : seg == "y" ? v3.y : v3.z;
        if (o is Vector2 v2) return seg == "x" ? v2.x : v2.y;
        string name = seg;
        int index = -1;
        int b = seg.IndexOf('[');
        if (b > 0 && seg.EndsWith("]"))
        {
            name = seg.Substring(0, b);
            int.TryParse(seg.Substring(b + 1, seg.Length - b - 2), out index);
        }
        object cur = Read(o, name);
        if (index < 0) return cur;
        var list = cur as IList;
        return list != null && index < list.Count ? list[index] : null;
    }

    static object Read(object o, string name)
    {
        var type = o.GetType();
        var field = FindField(type, name);
        if (field != null) return field.GetValue(o);
        var prop = type.GetProperty(name, Flags);
        if (prop != null && prop.CanRead) return prop.GetValue(o, null);
        throw new MissingFieldException(type.Name, name);
    }

    static FieldInfo FindField(Type type, string name)
    {
        for (var t = type; t != null; t = t.BaseType)
        {
            var f = t.GetField(name, Flags | BindingFlags.DeclaredOnly);
            if (f != null) return f;
        }
        return null;
    }

    static object SetAt(object o, string[] segs, int i, object value)
    {
        string seg = segs[i];
        bool last = i == segs.Length - 1;
        if (o is Vector3 v3)
        {
            float f = Convert.ToSingle(value, CultureInfo.InvariantCulture);
            if (seg == "x") v3.x = f;
            else if (seg == "y") v3.y = f;
            else v3.z = f;
            return v3;
        }
        if (o is Vector2 v2)
        {
            float f = Convert.ToSingle(value, CultureInfo.InvariantCulture);
            if (seg == "x") v2.x = f;
            else v2.y = f;
            return v2;
        }
        string name = seg;
        int index = -1;
        int b = seg.IndexOf('[');
        if (b > 0 && seg.EndsWith("]"))
        {
            name = seg.Substring(0, b);
            int.TryParse(seg.Substring(b + 1, seg.Length - b - 2), out index);
        }
        var type = o.GetType();
        var field = FindField(type, name);
        var prop = field == null ? type.GetProperty(name, Flags) : null;
        if (field == null && prop == null) throw new MissingFieldException(type.Name, name);
        var memberType = field != null ? field.FieldType : prop.PropertyType;
        object cur = field != null ? field.GetValue(o) : prop.GetValue(o, null);
        if (index >= 0)
        {
            var list = cur as IList;
            if (list == null || index >= list.Count) throw new IndexOutOfRangeException(seg);
            var elem = list[index];
            if (last) list[index] = Cast(value, elem != null ? elem.GetType() : typeof(object));
            else
            {
                var changed = SetAt(elem, segs, i + 1, value);
                if (elem != null && elem.GetType().IsValueType) list[index] = changed;
            }
            return o;
        }
        object next = last ? Cast(value, memberType) : SetAt(cur, segs, i + 1, value);
        if (last || memberType.IsValueType)
        {
            if (field != null) field.SetValue(o, next);
            else prop.SetValue(o, next, null);
        }
        return o;
    }

    static object Cast(object value, Type type)
    {
        if (type == typeof(float)) return value is bool fb ? (fb ? 1f : 0f) : Convert.ToSingle(value, CultureInfo.InvariantCulture);
        if (type == typeof(double)) return Convert.ToDouble(value, CultureInfo.InvariantCulture);
        if (type == typeof(int)) return Mathf.RoundToInt(Convert.ToSingle(value, CultureInfo.InvariantCulture));
        if (type == typeof(bool)) return value is bool b ? b : Convert.ToSingle(value, CultureInfo.InvariantCulture) > 0.5f;
        return value;
    }
}

[Serializable]
public sealed class SaturaPoseShot
{
    public string path = "";
    public Vector3 position;
    public Quaternion rotation = Quaternion.identity;
    public Vector3 scale = Vector3.one;
}

[Serializable]
public sealed class SaturaPoseShots
{
    public string key = "";
    public List<SaturaPoseShot> shots = new List<SaturaPoseShot>();
}

[Serializable]
public sealed class SaturaPoseFile
{
    public List<SaturaPoseShots> keys = new List<SaturaPoseShots>();
}

public static class SaturaPoseStore
{
    static readonly Dictionary<string, SaturaPoseFile> Files = new Dictionary<string, SaturaPoseFile>();
    static readonly HashSet<string> Unsaved = new HashSet<string>();

    static string Full(string path)
    {
        return Path.IsPathRooted(path) ? path : Path.Combine(Path.GetDirectoryName(Application.dataPath), path);
    }

    public static SaturaPoseFile Load(string path)
    {
        if (Files.TryGetValue(path, out var file)) return file;
        file = null;
        try
        {
            var full = Full(path);
            if (File.Exists(full)) file = JsonUtility.FromJson<SaturaPoseFile>(File.ReadAllText(full));
        }
        catch (Exception e) { Debug.LogWarning("[Poses] could not read " + path + ": " + e.Message); }
        if (file == null) file = new SaturaPoseFile();
        Files[path] = file;
        return file;
    }

    public static bool IsDirty(string path) => Unsaved.Contains(path);

    public static string Json(string path) => JsonUtility.ToJson(Load(path), true);

    public static void Restore(string path, string json, bool dirty)
    {
        SaturaPoseFile file = null;
        try { file = JsonUtility.FromJson<SaturaPoseFile>(json); }
        catch { }
        Files[path] = file ?? new SaturaPoseFile();
        if (dirty) Unsaved.Add(path);
        else Unsaved.Remove(path);
    }

    public static void Forget(string path)
    {
        Files.Remove(path);
        Unsaved.Remove(path);
    }

    public static void Save(string path)
    {
        var full = Full(path);
        Directory.CreateDirectory(Path.GetDirectoryName(full));
        File.WriteAllText(full, Json(path) + "\n");
        Unsaved.Remove(path);
    }

    public static string PathOf(Transform root, Transform t)
    {
        if (t == null || t == root) return "";
        var parts = new List<string>();
        for (var c = t; c != null && c != root; c = c.parent) parts.Add(c.name);
        parts.Reverse();
        return string.Join("/", parts);
    }

    static SaturaPoseShots Shots(string path, string key, bool create)
    {
        var file = Load(path);
        foreach (var k in file.keys)
            if (k.key == key) return k;
        if (!create) return null;
        var made = new SaturaPoseShots { key = key };
        file.keys.Add(made);
        return made;
    }

    public static SaturaPoseShot Find(string path, string key, string target)
    {
        var shots = Shots(path, key, false);
        if (shots == null) return null;
        foreach (var s in shots.shots)
            if (s.path == target) return s;
        return null;
    }

    public static void Put(string path, string key, Transform root, Transform t)
    {
        if (t == null) return;
        var shots = Shots(path, key, true);
        var target = PathOf(root, t);
        SaturaPoseShot shot = null;
        foreach (var s in shots.shots)
            if (s.path == target) shot = s;
        if (shot == null)
        {
            shot = new SaturaPoseShot { path = target };
            shots.shots.Add(shot);
        }
        shot.position = t.localPosition;
        shot.rotation = t.localRotation;
        shot.scale = t.localScale;
        Unsaved.Add(path);
    }

    static Transform Resolve(Transform root, string target)
    {
        if (root == null) return null;
        return string.IsNullOrEmpty(target) ? root : root.Find(target);
    }

    public static bool Apply(string path, string key, Transform root)
    {
        var shots = Shots(path, key, false);
        if (shots == null) return false;
        bool any = false;
        foreach (var s in shots.shots)
        {
            var t = Resolve(root, s.path);
            if (t == null) continue;
            t.localPosition = s.position;
            t.localRotation = s.rotation;
            t.localScale = s.scale;
            any = true;
        }
        return any;
    }

    public static bool Blend(string path, string from, string to, float amount, Transform root)
    {
        var a = Shots(path, from, false);
        var b = Shots(path, to, false);
        if (a == null || b == null) return false;
        bool any = false;
        foreach (var s in a.shots)
        {
            SaturaPoseShot e = null;
            foreach (var x in b.shots)
                if (x.path == s.path) e = x;
            var t = Resolve(root, s.path);
            if (e == null || t == null) continue;
            t.localPosition = Vector3.LerpUnclamped(s.position, e.position, amount);
            t.localRotation = Quaternion.SlerpUnclamped(s.rotation, e.rotation, amount);
            t.localScale = Vector3.LerpUnclamped(s.scale, e.scale, amount);
            any = true;
        }
        return any;
    }
}
}
