using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Reflection;
using SaturaSpace;
using UnityEditor;
using UnityEngine;
using UnityEngine.Rendering;

public static partial class MCPTestBridge
{
    static bool _poseSceneOn;

    static bool PoseSceneWanted(TunerSession s)
    {
        PoseRestore();
        _poseSceneOn = _poseShown && s != null && StagingOpen().Contains(s.Name) && PoseBoardNow() != null;
        return _poseSceneOn;
    }

    static void PoseSceneGui()
    {
        if (!_poseSceneOn) return;
        ResetTunerGizmoState();
        try { PoseGizmos.Scene(); }
        finally { ResetTunerGizmoState(); }
    }

    static class PoseGizmos
    {
        sealed class Part
        {
            public string name;
            public Vector3 at, from, axis;
            public float r, radius;
            public bool line, ring;
        }

        sealed class Item
        {
            public SaturaPoseHandle h;
            public Color c;
            public SaturaPoseFrame f;
            public object val;
            public bool ok, behind, tagLeft, shown;
            public Vector3 anchor;
            public Vector2 gui;
            public Rect tag;
            public string name, value, say;
            public readonly List<Part> parts = new List<Part>();
            public bool Widget => h.Kind == SaturaPoseKind.Number || h.Kind == SaturaPoseKind.Toggle;
        }

        sealed class Drag
        {
            public string id, part, gesture;
            public Vector3 grab, startWorld, startV, axis;
            public Quaternion startRot;
            public float startF;
            public Vector2 mouse0;
        }

        sealed class Dot
        {
            public string id, title;
            public Vector2 gui;
            public Color c;
        }

        static readonly Color[] Palette = { Hex("#ff8a5c"), Hex("#ffd43b"), Hex("#63e6be"), Hex("#74c0fc"), Hex("#e599f7"), Hex("#a9e34b"), Hex("#ffa8a8"), Hex("#66d9e8"), Hex("#ffc078"), Hex("#b197fc"), Hex("#8ce99a"), Hex("#faa2c1") };
        static readonly Color[] AxisColor = { new Color(1f, 0.42f, 0.42f), new Color(0.41f, 0.86f, 0.49f), new Color(0.36f, 0.62f, 1f) };
        static readonly Color Ink = new Color(0.91f, 0.93f, 0.96f);

        static readonly List<Item> items = new List<Item>();
        static readonly List<Dot> dots = new List<Dot>();
        static readonly List<Rect> placed = new List<Rect>();
        static readonly List<Vector3> arcPoints = new List<Vector3>();
        static readonly Dictionary<string, float> widths = new Dictionary<string, float>();
        static readonly GUIContent content = new GUIContent();
        static string selId, lastHover, hoverPart, lastThrown;
        static Drag drag;
        static Item hover;
        static Dot dotHover;
        static SaturaPoseBoard board;
        static Event ev;
        static Camera cam;
        static float viewW = 400f, viewH = 600f;
        static Vector2 mouse;
        static GUIStyle small, bold;
        static FieldInfo previousNearest;
        static bool previousLooked;
        const int ControlId = 0x5C0051A1;

        public static bool Hovered(out Vector3 at)
        {
            at = hover != null ? hover.anchor : Vector3.zero;
            return hover != null && hover.ok;
        }

        public static void Idle()
        {
            items.Clear();
            dots.Clear();
            drag = null;
            hover = null;
            dotHover = null;
            if (!string.IsNullOrEmpty(_poseHint)) _poseHint = "";
        }

        public static void Scene()
        {
            ev = Event.current;
            if (ev == null) return;
            if (Camera.current) cam = Camera.current;
            if (!cam) return;
            float ppp = Mathf.Max(EditorGUIUtility.pixelsPerPoint, 0.5f);
            viewW = cam.pixelWidth / ppp;
            viewH = cam.pixelHeight / ppp;
            mouse = ev.mousePosition;
            bool gui = false;
            try
            {
                Styles();
                board = PoseBoardNow();
                if (ev.type == EventType.MouseMove && drag != null) Release();
                Collect();
                if (ev.type == EventType.Layout)
                {
                    if (hover != null || dotHover != null || drag != null)
                    {
                        HandleUtility.AddControl(ControlId, 0f);
                        Quiet();
                    }
                    return;
                }
                if (ev.type == EventType.Repaint)
                {
                    WorldDraw();
                    Handles.BeginGUI();
                    gui = true;
                    TagsGui();
                }
                else WorldInput();
            }
            catch (Exception e)
            {
                if (e is ExitGUIException) throw;
                if (e.Message != lastThrown) Debug.LogException(e);
                lastThrown = e.Message;
            }
            finally
            {
                if (gui) Handles.EndGUI();
            }
        }

        static void Quiet()
        {
            if (!previousLooked)
            {
                previousLooked = true;
                previousNearest = typeof(HandleUtility).GetField("s_PreviousNearestControl", BindingFlags.NonPublic | BindingFlags.Static);
            }
            if (previousNearest != null && previousNearest.FieldType == typeof(int)) previousNearest.SetValue(null, ControlId);
        }

        static void Release()
        {
            drag = null;
            GUIUtility.hotControl = 0;
        }

        static void Styles()
        {
            if (small != null) return;
            small = new GUIStyle { fontSize = 10, alignment = TextAnchor.MiddleLeft, clipping = TextClipping.Clip };
            small.normal.textColor = Color.white;
            bold = new GUIStyle(small) { fontSize = 11, fontStyle = FontStyle.Bold };
        }

        static float TW(string text, GUIStyle st)
        {
            if (string.IsNullOrEmpty(text)) return 0f;
            string key = (st == bold ? "b" : "s") + text;
            if (!widths.TryGetValue(key, out float w))
            {
                content.text = text;
                w = Mathf.Ceil(st.CalcSize(content).x);
                if (widths.Count > 3000) widths.Clear();
                widths[key] = w;
            }
            return w;
        }

        static void Text(Rect r, string text, GUIStyle st, Color c)
        {
            if (string.IsNullOrEmpty(text)) return;
            var old = GUI.contentColor;
            GUI.contentColor = c;
            content.text = text;
            st.Draw(r, content, false, false, false, false);
            GUI.contentColor = old;
        }

        static void Fill(Rect r, Color c, float radius = 4f)
        {
            GUI.DrawTexture(r, Texture2D.whiteTexture, ScaleMode.StretchToFill, true, 0, c, 0, radius);
        }

        static void Stroke(Rect r, Color c, float radius, float width)
        {
            GUI.DrawTexture(r, Texture2D.whiteTexture, ScaleMode.StretchToFill, true, 0, c, width, radius);
        }

        static void Line2D(Color c, float width, params Vector3[] points)
        {
            Handles.color = c;
            Handles.DrawAAPolyLine(width, points);
        }

        static Color Hex(string hex) => ColorUtility.TryParseHtmlString(hex, out var c) ? c : Color.white;
        static Color A(Color c, float a) => new Color(c.r, c.g, c.b, a);
        static float Num(object v) => v is float f ? f : v is int i ? i : v is bool b ? (b ? 1f : 0f) : 0f;
        static Vector3 Local(SaturaPoseFrame f, Vector3 v) => f.Origin + f.Rotation * Vector3.Scale(v, f.Scale);
        static float Or1(float v) => Mathf.Abs(v) < 1e-9f ? 1f : v;

        static Vector3 ToLocal(SaturaPoseFrame f, Vector3 world)
        {
            var l = Quaternion.Inverse(f.Rotation) * (world - f.Origin);
            return new Vector3(l.x / Or1(f.Scale.x), l.y / Or1(f.Scale.y), l.z / Or1(f.Scale.z));
        }

        static Vector3 Axis(SaturaPoseFrame f, int i) => f.Rotation * ((i == 0 ? Vector3.right : i == 1 ? Vector3.up : Vector3.forward) * (f.Scale[i] < 0f ? -1f : 1f));

        static float Px(Vector3 p)
        {
            if (cam.orthographic) return cam.orthographicSize * 2f / viewH;
            float d = Vector3.Dot(p - cam.transform.position, cam.transform.forward);
            return Mathf.Max(d, 0.02f) * 2f * Mathf.Tan(cam.fieldOfView * 0.5f * Mathf.Deg2Rad) / viewH;
        }

        static float DirLength(SaturaPoseFrame f) => Mathf.Clamp(Px(f.Origin) * 46f, 0.03f, 0.14f);

        static Vector3 DirTip(SaturaPoseFrame f, Vector3 v, float length)
        {
            var l = new Vector3(v.x * Mathf.Sign(Or1(f.Scale.x)), v.y * Mathf.Sign(Or1(f.Scale.y)), v.z * Mathf.Sign(Or1(f.Scale.z)));
            if (l.sqrMagnitude < 1e-10f) l = Vector3.forward;
            return f.Origin + f.Rotation * (l.normalized * length);
        }

        static Vector3 AngleAt(SaturaPoseFrame f, float deg)
        {
            float r = Mathf.Abs(f.Scale.x) < 1e-6f ? 0.15f : f.Scale.x, a = deg * (f.Scale.y < 0f ? -1f : 1f) * Mathf.Deg2Rad;
            return f.Origin + f.Rotation * new Vector3(Mathf.Sin(a) * r, 0f, Mathf.Cos(a) * r);
        }

        static Vector3 RingAt(Part p, float deg)
        {
            var n = p.axis.normalized;
            var u = Vector3.Cross(n, Mathf.Abs(n.y) < 0.9f ? Vector3.up : Vector3.forward).normalized;
            var w = Vector3.Cross(n, u);
            float a = deg * Mathf.Deg2Rad;
            return p.at + (u * Mathf.Cos(a) + w * Mathf.Sin(a)) * p.radius;
        }

        static float RingDistance(Part p)
        {
            float best = 1e9f;
            Vector2 prev = HandleUtility.WorldToGUIPoint(RingAt(p, 0f));
            for (int i = 1; i <= 36; i++)
            {
                Vector2 next = HandleUtility.WorldToGUIPoint(RingAt(p, i * 10f));
                best = Mathf.Min(best, HandleUtility.DistancePointToLineSegment(mouse, prev, next));
                prev = next;
            }
            return best;
        }

        static bool Full(Item it) => items.Count <= 6 || it.h.Id == selId || hover == it;

        static void Collect()
        {
            hover = null;
            hoverPart = null;
            dotHover = null;
            dots.Clear();
            bool editable = PoseEditable(board);
            var group = editable ? PoseGroupNow(board) : null;
            var fresh = new List<Item>();
            if (group != null)
            {
                int n = 0;
                foreach (var h in group.Handles)
                {
                    if (h.Box) continue;
                    var was = items.FirstOrDefault(i => i.h.Id == h.Id);
                    fresh.Add(new Item { h = h, c = Palette[n++ % Palette.Length], tag = was != null ? was.tag : default(Rect), shown = was != null && was.shown, tagLeft = was != null && was.tagLeft });
                }
            }
            items.Clear();
            items.AddRange(fresh);
            if (drag != null && !items.Any(i => i.h.Id == drag.id)) drag = null;
            foreach (var it in items) Place(it);
            LayoutTags();

            if (board != null && !editable && PoseRunning(board))
                foreach (var k in board.Keys)
                {
                    if (!k.Holdable || k.Mark == null || k.Wrap) continue;
                    Vector3? at = null;
                    try { at = k.Mark(); }
                    catch { }
                    if (at == null) continue;
                    var p = HandleUtility.WorldToGUIPointWithDepth(at.Value);
                    if (p.z > 0.01f) dots.Add(new Dot { id = k.Id, title = k.Title, gui = p, c = string.IsNullOrEmpty(k.Color) ? Color.white : Hex(k.Color) });
                }

            if (drag != null)
            {
                hover = items.FirstOrDefault(i => i.h.Id == drag.id);
                hoverPart = drag.part;
            }
            else
            {
                foreach (var it in items)
                    if (it.ok && !it.behind && it.shown && it.tag.Contains(mouse))
                    {
                        hover = it;
                        hoverPart = it.Widget ? "widget" : "tag";
                        break;
                    }
                if (hover == null)
                {
                    float best = 1e9f;
                    foreach (var it in items)
                    {
                        if (!it.ok || it.behind) continue;
                        foreach (var p in it.parts)
                        {
                            Vector2 a = HandleUtility.WorldToGUIPoint(p.at);
                            float d = p.ring ? RingDistance(p) : p.line ? HandleUtility.DistancePointToLineSegment(mouse, HandleUtility.WorldToGUIPoint(p.from), a) : (a - mouse).magnitude;
                            if (d >= p.r) continue;
                            d -= (p.name == "main" ? 4f : 0f) + (it.h.Id == selId ? 100f : 0f);
                            if (d < best)
                            {
                                best = d;
                                hover = it;
                                hoverPart = p.name;
                            }
                        }
                    }
                }
                if (hover == null)
                    foreach (var d in dots)
                        if ((d.gui - mouse).magnitude < 9f) dotHover = d;
            }
            string hint = hover != null ? Describe(hover, hoverPart) : dotHover != null ? "The working point at key pose \u201C" + dotHover.title + "\u201D on the last pass. Click to hold there." : "";
            if (hint != (_poseHint ?? ""))
            {
                _poseHint = hint;
                _poseSent.Clear();
            }
        }

        static void Place(Item it)
        {
            it.parts.Clear();
            it.ok = false;
            var h = it.h;
            try
            {
                if (h.Kind == SaturaPoseKind.Transform)
                {
                    if (h.Target == null) return;
                    var parent = h.Target.parent;
                    it.f = parent != null ? new SaturaPoseFrame(parent.position, parent.rotation, parent.lossyScale) : SaturaPoseFrame.World;
                    it.val = h.Target.localPosition;
                }
                else
                {
                    if (h.Frame == null) return;
                    it.f = h.Frame();
                    it.val = h.Kind == SaturaPoseKind.Surface ? (object)it.f.Origin : h.Get != null ? h.Get() : null;
                }
                it.say = h.Readout != null ? h.Readout() : null;
            }
            catch (Exception) { return; }
            if (it.val == null) return;
            var f = it.f;
            switch (h.Kind)
            {
                case SaturaPoseKind.Point:
                case SaturaPoseKind.Transform:
                {
                    var p = h.Kind == SaturaPoseKind.Transform ? h.Target.position : Local(f, (Vector3)it.val);
                    float u = Px(p);
                    it.anchor = p;
                    it.parts.Add(new Part { name = "main", at = p, r = 13f });
                    if (items.Count <= 6 || h.Id == selId || lastHover == h.Id || h.Kind == SaturaPoseKind.Transform)
                    {
                        foreach (char a in h.Kind == SaturaPoseKind.Transform ? "xyz" : h.AxesText ?? "xyz")
                        {
                            int ai = "xyz".IndexOf(a);
                            if (ai < 0) continue;
                            var dir = Axis(f, ai);
                            it.parts.Add(new Part { name = a.ToString(), at = p + dir * u * 52f, from = p + dir * u * 14f, r = 9f, line = true });
                        }
                    }
                    if (h.Kind == SaturaPoseKind.Transform && (items.Count <= 3 || h.Id == selId || lastHover == h.Id))
                        for (int i = 0; i < 3; i++)
                            it.parts.Add(new Part { name = "r" + "xyz"[i], at = p, axis = h.Target.rotation * (i == 0 ? Vector3.right : i == 1 ? Vector3.up : Vector3.forward), radius = u * 70f, r = 7f, ring = true });
                    break;
                }
                case SaturaPoseKind.Direction:
                    it.anchor = DirTip(f, (Vector3)it.val, DirLength(f));
                    it.parts.Add(new Part { name = "main", at = it.anchor, r = 13f });
                    break;
                case SaturaPoseKind.Angle:
                    it.anchor = AngleAt(f, Num(it.val));
                    it.parts.Add(new Part { name = "main", at = it.anchor, r = 13f });
                    break;
                case SaturaPoseKind.Distance:
                    it.anchor = f.Origin + f.Rotation * Vector3.forward * (Num(it.val) * Or1(f.Scale.x));
                    it.parts.Add(new Part { name = "main", at = it.anchor, r = 13f });
                    break;
                case SaturaPoseKind.Surface:
                    it.anchor = f.Origin;
                    it.parts.Add(new Part { name = "main", at = it.anchor, r = 15f });
                    break;
                default:
                    it.anchor = f.Origin;
                    break;
            }
            var gp = HandleUtility.WorldToGUIPointWithDepth(it.anchor);
            it.gui = gp;
            it.behind = gp.z <= 0.01f;
            it.ok = true;
        }

        static void LayoutTags()
        {
            placed.Clear();
            float middle = viewW / 2f;
            if (board != null && board.Focus != null)
            {
                try { middle = HandleUtility.WorldToGUIPoint(board.Focus()).x; }
                catch { }
            }
            foreach (var it in items.Where(i => i.ok && !i.behind).OrderBy(i => i.gui.y))
            {
                var h = it.h;
                it.shown = _poseLabels || it.Widget || h.Id == selId || h.Id == lastHover;
                if (!it.shown)
                {
                    it.tag = default(Rect);
                    continue;
                }
                it.name = h.Label != null && h.Label.Length > 36 ? h.Label.Substring(0, 35) + "\u2026" : h.Label ?? "";
                it.value = Format(h, it.val);
                float lead = h.Kind == SaturaPoseKind.Number ? 24f : h.Kind == SaturaPoseKind.Toggle ? 30f : 14f;
                float w = lead + TW(it.name, small) + (it.value.Length > 0 ? 6f + TW(it.value, bold) : 0f) + 8f, hgt = it.Widget ? 22f : 18f;
                float x = it.gui.x + 16f, y = it.gui.y - hgt / 2f;
                it.tagLeft = it.gui.x < middle ? it.gui.x - 16f - w > 4f : x + w > viewW - 4f;
                if (it.tagLeft) x = it.gui.x - 16f - w;
                x = Mathf.Max(4f, x);
                y = Mathf.Clamp(y, 4f, viewH - hgt - 4f);
                for (int guard = 0; guard < 40; guard++)
                {
                    bool hit = false;
                    foreach (var p in placed)
                        if (x < p.xMax + 2f && x + w + 2f > p.x && y < p.yMax + 2f && y + hgt + 2f > p.y)
                        {
                            y = p.yMax + 3f;
                            hit = true;
                            break;
                        }
                    if (!hit) break;
                }
                it.tag = new Rect(x, y, w, hgt);
                placed.Add(it.tag);
            }
        }

        static string N(float v, int digits) => v.ToString("F" + digits, CultureInfo.InvariantCulture).Replace("-", "\u2212");

        static int Digits(SaturaPoseHandle h)
        {
            float span = Mathf.Abs(h.Max - h.Min) * Mathf.Abs(Or1(h.Scale));
            return span >= 50f ? 0 : span >= 5f ? 1 : 2;
        }

        static string Unit(SaturaPoseHandle h) => string.IsNullOrEmpty(h.UnitText) ? "" : " " + h.UnitText;

        static string Format(SaturaPoseHandle h, object val)
        {
            switch (h.Kind)
            {
                case SaturaPoseKind.Point:
                case SaturaPoseKind.Transform:
                {
                    var v = (Vector3)val;
                    string axes = h.Kind == SaturaPoseKind.Transform ? "xyz" : h.AxesText ?? "xyz";
                    return string.Join(" \u00B7 ", axes.Select(a => N(v["xyz".IndexOf(a)] * h.Scale, 1))) + Unit(h);
                }
                case SaturaPoseKind.Direction:
                {
                    var v = (Vector3)val;
                    float len = v.magnitude;
                    if (len < 1e-6f) return "\u2194 0\u00B0  \u2195 0\u00B0";
                    return "\u2194 " + N(Mathf.Atan2(v.x, v.z) * Mathf.Rad2Deg, 0) + "\u00B0  \u2195 " + N(Mathf.Asin(Mathf.Clamp(v.y / len, -1f, 1f)) * Mathf.Rad2Deg, 0) + "\u00B0";
                }
                case SaturaPoseKind.Angle: return N(Num(val), 1) + "\u00B0";
                case SaturaPoseKind.Distance: return N(Num(val) * h.Scale, Mathf.Abs(h.Max * h.Scale) <= 6f ? 2 : 1) + Unit(h);
                case SaturaPoseKind.Number: return N(Num(val) * h.Scale, Digits(h)) + Unit(h);
                case SaturaPoseKind.Toggle: return Num(val) > 0.5f ? "on" : "off";
            }
            return "";
        }

        static string Describe(Item it, string part)
        {
            var h = it.h;
            string how;
            switch (h.Kind)
            {
                case SaturaPoseKind.Point:
                case SaturaPoseKind.Transform:
                    how = part == "main" || part == "tag" ? "Drag the ball to move it in the screen plane; the arrows move it along one axis" + (h.Kind == SaturaPoseKind.Transform ? ", the rings rotate it" : "")
                        : part != null && part.Length == 2 ? "Drag the ring to rotate around " + char.ToUpperInvariant(part[1])
                        : "Drag along " + (part ?? "").ToUpperInvariant();
                    break;
                case SaturaPoseKind.Direction: how = "Drag the arrow tip to turn it"; break;
                case SaturaPoseKind.Angle: how = "Drag the ball along the arc"; break;
                case SaturaPoseKind.Distance: how = "Drag the ball along the line"; break;
                case SaturaPoseKind.Number: how = "Drag right or up for more, left or down for less; Shift for finer steps"; break;
                case SaturaPoseKind.Surface: how = "Drag it over the surfaces of the scene"; break;
                default: how = "Click to switch"; break;
            }
            string value = Format(h, it.val);
            string shows = h.IsThreshold ? " A threshold: the pose stays, the verdict changes" + (string.IsNullOrEmpty(it.say) ? "." : " (" + it.say + ").") : string.IsNullOrEmpty(it.say) ? "" : " " + it.say + ".";
            return h.Label + (value.Length > 0 ? ": " + value : "") + (string.IsNullOrEmpty(h.HintText) ? "" : " \u2014 " + h.HintText) + ". " + how + "." + shows;
        }

        static void Ball(Vector3 p, float points, Color c)
        {
            Handles.color = c;
            Handles.SphereHandleCap(0, p, Quaternion.identity, Px(p) * points, EventType.Repaint);
        }

        static void Cone(Vector3 p, Vector3 dir, float points, Color c)
        {
            if (dir.sqrMagnitude < 1e-10f) return;
            Handles.color = c;
            Handles.ConeHandleCap(0, p, Quaternion.LookRotation(dir), Px(p) * points, EventType.Repaint);
        }

        static void Line(Vector3 a, Vector3 b, Color c, float width)
        {
            Handles.color = c;
            Handles.DrawAAPolyLine(width, a, b);
        }

        static void Arc(SaturaPoseFrame f, float from, float to, Color c, float width)
        {
            int n = Mathf.Max(2, Mathf.CeilToInt(Mathf.Abs(to - from) / 6f) + 1);
            arcPoints.Clear();
            for (int i = 0; i < n; i++) arcPoints.Add(AngleAt(f, from + (to - from) * i / (n - 1)));
            Handles.color = c;
            Handles.DrawAAPolyLine(width, arcPoints.ToArray());
        }

        static void WorldDraw()
        {
            Handles.zTest = CompareFunction.Always;
            if (board != null && board.Draw != null)
            {
                try { board.Draw(); }
                catch (Exception e)
                {
                    if (e.Message != lastThrown) Debug.LogException(e);
                    lastThrown = e.Message;
                }
                Handles.matrix = Matrix4x4.identity;
                Handles.zTest = CompareFunction.Always;
            }
            lastHover = hover != null ? hover.h.Id : null;
            foreach (var it in items)
            {
                if (!it.ok || it.behind || it.Widget) continue;
                var h = it.h;
                var f = it.f;
                var c = it.c;
                bool sel = hover == it || h.Id == selId, full = Full(it), hot = hover == it;
                string part = hot ? hoverPart : null;
                switch (h.Kind)
                {
                    case SaturaPoseKind.Point:
                    case SaturaPoseKind.Transform:
                    {
                        var p = it.anchor;
                        if (h.Kind == SaturaPoseKind.Point)
                        {
                            Handles.color = A(c, 0.6f);
                            Handles.DrawDottedLine(f.Origin, p, 3f);
                        }
                        foreach (var a in it.parts)
                        {
                            if (a.ring)
                            {
                                int ri = "xyz".IndexOf(a.name[1]);
                                arcPoints.Clear();
                                for (int i = 0; i <= 48; i++) arcPoints.Add(RingAt(a, i * 7.5f));
                                Handles.color = part == a.name ? Color.white : A(AxisColor[ri], 0.85f);
                                Handles.DrawAAPolyLine(part == a.name ? 4f : 2.5f, arcPoints.ToArray());
                                continue;
                            }
                            if (!a.line) continue;
                            int ai = "xyz".IndexOf(a.name);
                            var col = part == a.name ? Color.white : AxisColor[ai];
                            Line(p, a.at, col, part == a.name ? 4f : 3f);
                            Cone(a.at, a.at - p, 11f, col);
                        }
                        Ball(p, part == "main" ? 17f : sel ? 15f : 12f, part == "main" ? Color.Lerp(c, Color.white, 0.45f) : c);
                        break;
                    }
                    case SaturaPoseKind.Direction:
                    {
                        var tip = it.anchor;
                        var dir = (tip - f.Origin).normalized;
                        float u = Px(tip);
                        Line(f.Origin, tip - dir * u * 6f, c, 3.5f);
                        Cone(tip - dir * u * 5f, dir, 13f, hot ? Color.Lerp(c, Color.white, 0.45f) : c);
                        Ball(f.Origin, 5f, A(c, 0.9f));
                        if (hot) Ball(tip, 8f, Color.white);
                        break;
                    }
                    case SaturaPoseKind.Angle:
                    {
                        float val = Num(it.val);
                        if (full) Arc(f, h.Min, h.Max, A(c, 0.4f), 1.5f);
                        Arc(f, 0f, val, c, 4f);
                        if (full)
                        {
                            Handles.color = A(c, 0.6f);
                            Handles.DrawDottedLine(f.Origin, AngleAt(f, 0f), 3f);
                        }
                        Line(f.Origin, it.anchor, A(c, 0.9f), 2f);
                        Ball(it.anchor, hot ? 17f : sel ? 15f : 12f, hot ? Color.Lerp(c, Color.white, 0.45f) : c);
                        break;
                    }
                    case SaturaPoseKind.Distance:
                    {
                        var dir = f.Rotation * Vector3.forward;
                        float sc = Or1(f.Scale.x);
                        if (full) Line(f.Origin + dir * (h.Min * sc), f.Origin + dir * (h.Max * sc), A(c, 0.4f), 1.5f);
                        Line(f.Origin, it.anchor, c, 4f);
                        Ball(f.Origin, 6f, A(c, 0.9f));
                        if (h.IsThreshold)
                        {
                            Handles.color = A(c, 0.9f);
                            Handles.DrawWireDisc(f.Origin, cam.transform.forward, Num(it.val), 2f);
                        }
                        Ball(it.anchor, hot ? 17f : sel ? 15f : 12f, hot ? Color.Lerp(c, Color.white, 0.45f) : c);
                        break;
                    }
                    case SaturaPoseKind.Surface:
                    {
                        Handles.color = A(c, 0.9f);
                        Handles.DrawWireDisc(it.anchor, cam.transform.forward, Px(it.anchor) * 16f, 2f);
                        Ball(it.anchor, hot ? 15f : 11f, hot ? Color.white : c);
                        break;
                    }
                }
            }
        }

        static void Ring(Vector2 m, float radius, float from, float to, Color c, float width)
        {
            int n = Mathf.Max(2, Mathf.CeilToInt(Mathf.Abs(to - from) / 15f) + 1);
            var pts = new Vector3[n];
            for (int i = 0; i < n; i++)
            {
                float a = (from + (to - from) * i / (n - 1)) * Mathf.Deg2Rad;
                pts[i] = new Vector3(m.x + Mathf.Sin(a) * radius, m.y - Mathf.Cos(a) * radius);
            }
            Line2D(c, width, pts);
        }

        static void TagsGui()
        {
            foreach (var d in dots)
            {
                bool on = dotHover == d;
                Fill(new Rect(d.gui.x - 5f, d.gui.y - 5f, 10f, 10f), A(Color.black, 0.55f), 5f);
                Fill(new Rect(d.gui.x - 3.5f, d.gui.y - 3.5f, 7f, 7f), on ? Color.white : d.c, 3.5f);
                if (on)
                {
                    float w = TW(d.title, small) + 12f;
                    var r = new Rect(d.gui.x - w / 2f, d.gui.y - 24f, w, 16f);
                    Fill(r, A(Color.black, 0.8f), 8f);
                    Text(new Rect(r.x + 6f, r.y, w, 16f), d.title, small, d.c);
                }
            }
            foreach (var it in items)
            {
                if (!it.ok || it.behind || !it.shown) continue;
                var r = it.tag;
                var h = it.h;
                bool hot = hover == it, sel = hot || h.Id == selId;
                Vector2 near = new Vector2(it.tagLeft ? r.xMax : r.x, r.center.y);
                if ((near - it.gui).magnitude > 20f || it.Widget) Line2D(A(it.c, 0.55f), 1.5f, it.gui, near);
                if (it.Widget) Fill(new Rect(it.gui.x - 3f, it.gui.y - 3f, 6f, 6f), it.c, 3f);
                Fill(r, A(new Color(0.06f, 0.07f, 0.09f), hot ? 0.95f : 0.78f), r.height / 2f);
                if (sel) Stroke(r, A(it.c, hot ? 1f : 0.7f), r.height / 2f, 1.2f);
                float x;
                if (h.Kind == SaturaPoseKind.Number)
                {
                    float share = Mathf.InverseLerp(h.Min, h.Max, Num(it.val));
                    var m = new Vector2(r.x + 12f, r.center.y);
                    Ring(m, 7.5f, -135f, 135f, A(Color.white, 0.25f), 2.5f);
                    Ring(m, 7.5f, -135f, -135f + 270f * share, it.c, 2.5f);
                    float a = (-135f + 270f * share) * Mathf.Deg2Rad;
                    Line2D(Color.white, 2f, m, new Vector3(m.x + Mathf.Sin(a) * 6.5f, m.y - Mathf.Cos(a) * 6.5f));
                    x = r.x + 24f;
                }
                else if (h.Kind == SaturaPoseKind.Toggle)
                {
                    bool on = Num(it.val) > 0.5f;
                    var sw = new Rect(r.x + 5f, r.center.y - 6f, 22f, 12f);
                    Fill(sw, on ? it.c : A(Color.white, 0.22f), 6f);
                    Fill(new Rect(on ? sw.xMax - 11f : sw.x + 1f, sw.y + 1f, 10f, 10f), Color.white, 5f);
                    x = r.x + 31f;
                }
                else
                {
                    Fill(new Rect(r.x + 5f, r.center.y - 3f, 6f, 6f), it.c, 3f);
                    x = r.x + 14f;
                }
                float wn = TW(it.name, small);
                Text(new Rect(x, r.y, wn + 2f, r.height), it.name, small, hot ? Color.white : A(Ink, 0.92f));
                if (it.value.Length > 0) Text(new Rect(x + wn + 6f, r.y, TW(it.value, bold) + 2f, r.height), it.value, bold, it.c);
            }
        }

        static bool OnPlane(Ray ray, Vector3 normal, Vector3 through, out Vector3 at)
        {
            at = default(Vector3);
            float den = Vector3.Dot(ray.direction, normal);
            if (Mathf.Abs(den) < 1e-5f) return false;
            float t = Vector3.Dot(through - ray.origin, normal) / den;
            at = ray.origin + ray.direction * t;
            return t > 0f;
        }

        static bool Along(Ray ray, Vector3 origin, Vector3 dir, out Vector3 at)
        {
            at = default(Vector3);
            var w = origin - ray.origin;
            float b = Vector3.Dot(dir, ray.direction), den = 1f - b * b;
            if (den < 1e-5f) return false;
            at = origin + dir * ((b * Vector3.Dot(w, ray.direction) - Vector3.Dot(w, dir)) / den);
            return true;
        }

        static float Round(float v, float span)
        {
            float step = Mathf.Pow(10f, Mathf.Floor(Mathf.Log10(Mathf.Max(Mathf.Abs(span), 1e-6f))) - 3f);
            return Mathf.Round(v / step) * step;
        }

        static void Put(Item it, object value, string gesture)
        {
            var err = PoseSet(board, it.h, value, gesture);
            if (err != null) _poseError = err;
            it.val = value;
            PoseChanged(it.h, false);
        }

        static bool Solve(bool probe, out Vector3 at)
        {
            at = default(Vector3);
            var d = drag;
            var it = items.FirstOrDefault(i => i.h.Id == d.id);
            if (it == null) return false;
            var h = it.h;
            var f = it.f;
            var ray = HandleUtility.GUIPointToWorldRay(mouse);
            switch (h.Kind)
            {
                case SaturaPoseKind.Point:
                case SaturaPoseKind.Transform:
                {
                    bool tr = h.Kind == SaturaPoseKind.Transform;
                    if (tr && d.part.Length == 2)
                    {
                        if (!OnPlane(ray, d.axis, d.startWorld, out at)) return false;
                        if (probe) return true;
                        float turn = Vector3.SignedAngle(d.grab - d.startWorld, at - d.startWorld, d.axis);
                        var world = Quaternion.AngleAxis(turn, d.axis) * d.startRot;
                        var parent = h.Target.parent;
                        PoseSetTransform(board, h, h.Target.localPosition, parent != null ? Quaternion.Inverse(parent.rotation) * world : world, d.gesture);
                        return true;
                    }
                    string axes = tr ? "xyz" : h.AxesText ?? "xyz";
                    if (d.part == "main")
                    {
                        var n = axes.Length == 2 ? Axis(f, "xyz".IndexOf("xyz".Replace(axes[0].ToString(), "").Replace(axes[1].ToString(), ""))) : cam.transform.forward;
                        if (!OnPlane(ray, n, d.startWorld, out at)) return false;
                    }
                    else if (!Along(ray, d.startWorld, Axis(f, "xyz".IndexOf(d.part)), out at)) return false;
                    if (probe) return true;
                    var l = ToLocal(f, Local(f, d.startV) + at - d.grab);
                    var v = new Vector3(Round(l.x, 0.5f), Round(l.y, 0.5f), Round(l.z, 0.5f));
                    for (int i = 0; i < 3; i++)
                        if (axes.IndexOf("xyz"[i]) < 0) v[i] = d.startV[i];
                    if (tr) PoseSetTransform(board, h, v, h.Target.localRotation, d.gesture);
                    else Put(it, v, d.gesture);
                    return true;
                }
                case SaturaPoseKind.Direction:
                {
                    float L = DirLength(f);
                    var oc = ray.origin - f.Origin;
                    float b = Vector3.Dot(oc, ray.direction), c = Vector3.Dot(oc, oc) - L * L, disc = b * b - c;
                    if (disc >= 0f)
                    {
                        float root = Mathf.Sqrt(disc);
                        Vector3 p1 = ray.origin + ray.direction * (-b - root), p2 = ray.origin + ray.direction * (-b + root), now = DirTip(f, (Vector3)it.val, L);
                        at = (p1 - now).magnitude <= (p2 - now).magnitude + L * 0.35f ? p1 : p2;
                    }
                    else at = f.Origin + (ray.origin + ray.direction * -b - f.Origin).normalized * L;
                    if (probe) return true;
                    var l = Quaternion.Inverse(f.Rotation) * (at - f.Origin);
                    l = new Vector3(l.x * Mathf.Sign(Or1(f.Scale.x)), l.y * Mathf.Sign(Or1(f.Scale.y)), l.z * Mathf.Sign(Or1(f.Scale.z))).normalized;
                    float len = d.startV.magnitude > 1e-6f ? d.startV.magnitude : 1f;
                    Put(it, new Vector3(Round(l.x * len, 0.5f), Round(l.y * len, 0.5f), Round(l.z * len, 0.5f)), d.gesture);
                    return true;
                }
                case SaturaPoseKind.Angle:
                {
                    if (!OnPlane(ray, f.Rotation * Vector3.up, f.Origin, out at)) return false;
                    if (probe) return true;
                    var v = at - f.Origin;
                    float a = Mathf.Atan2(Vector3.Dot(v, f.Rotation * Vector3.right), Vector3.Dot(v, f.Rotation * Vector3.forward)) * Mathf.Rad2Deg * (f.Scale.y < 0f ? -1f : 1f), was = Num(it.val);
                    while (a - was > 180f) a -= 360f;
                    while (a - was < -180f) a += 360f;
                    Put(it, Mathf.Round(Mathf.Clamp(a, h.Min, h.Max) * 10f) / 10f, d.gesture);
                    return true;
                }
                case SaturaPoseKind.Distance:
                {
                    var dir = f.Rotation * Vector3.forward;
                    if (!Along(ray, f.Origin, dir, out at)) return false;
                    if (probe) return true;
                    float t = Vector3.Dot(at - f.Origin, dir) - Vector3.Dot(d.grab - f.Origin, dir);
                    Put(it, Round(Mathf.Clamp(d.startF + t / Or1(f.Scale.x), h.Min, h.Max), 0.05f), d.gesture);
                    return true;
                }
                case SaturaPoseKind.Number:
                {
                    if (probe) return true;
                    float span = h.Max - h.Min, move = (mouse.x - d.mouse0.x) - (mouse.y - d.mouse0.y);
                    Put(it, Round(Mathf.Clamp(d.startF + move / 180f * span * (ev.shift ? 0.2f : 1f), h.Min, h.Max), span), d.gesture);
                    return true;
                }
                case SaturaPoseKind.Surface:
                {
                    if (!Physics.Raycast(ray, out var hit, 50f, ~(1 << 2), QueryTriggerInteraction.Ignore)) return false;
                    at = hit.point;
                    if (probe) return true;
                    Put(it, hit.point, d.gesture);
                    return true;
                }
            }
            return false;
        }

        static void WorldInput()
        {
            switch (ev.type)
            {
                case EventType.MouseDown:
                    if (ev.button != 0) break;
                    if (dotHover != null)
                    {
                        var err = PoseSelectKey(board, dotHover.id, false);
                        if (err != null) _poseError = err;
                        PoseRemember();
                        PoseRedraw();
                        ev.Use();
                        break;
                    }
                    selId = hover != null ? hover.h.Id : null;
                    if (hover == null) break;
                    if (hover.h.Kind == SaturaPoseKind.Toggle)
                    {
                        Put(hover, !(Num(hover.val) > 0.5f), PoseNewGesture());
                        PoseChanged(hover.h, true);
                    }
                    else if (hoverPart != "tag")
                    {
                        var part = hover.parts.FirstOrDefault(p => p.name == hoverPart);
                        drag = new Drag
                        {
                            id = hover.h.Id,
                            part = hoverPart,
                            gesture = PoseNewGesture(),
                            mouse0 = mouse,
                            startV = hover.val is Vector3 v ? v : Vector3.zero,
                            startF = Num(hover.val),
                            startWorld = part != null ? part.at : hover.anchor,
                            axis = part != null && part.ring ? part.axis.normalized : Vector3.up,
                            startRot = hover.h.Target != null ? hover.h.Target.rotation : Quaternion.identity
                        };
                        drag.grab = Solve(true, out var first) ? first : drag.startWorld;
                        GUIUtility.hotControl = ControlId;
                    }
                    ev.Use();
                    break;
                case EventType.MouseDrag:
                    if (drag == null) break;
                    Solve(false, out _);
                    ev.Use();
                    break;
                case EventType.MouseUp:
                    if (drag == null) break;
                    var done = items.FirstOrDefault(i => i.h.Id == drag.id);
                    Release();
                    if (done != null) PoseChanged(done.h, true);
                    ev.Use();
                    break;
            }
        }
    }
}
