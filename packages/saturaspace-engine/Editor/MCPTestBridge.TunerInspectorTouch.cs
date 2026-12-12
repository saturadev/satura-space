using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Reflection;
using System.Text;
using UnityEditor;
using UnityEditorInternal;
using UnityEngine;
using Debug = UnityEngine.Debug;
using Object = UnityEngine.Object;

public static partial class MCPTestBridge
{
    const int TiTouchRowsMax = 500;
    const int TiTouchArrayMax = 100;
    const int TiTouchTextMax = 4000;

    [Serializable]
    class TiTouchOp
    {
        public string a;
        public string s;
        public string p;
        public string v;
        public int i = -1;
        public int j = -1;
        public string g;
    }

    static MethodInfo s_TiTouchFieldInfo;
    static bool s_TiTouchFieldLooked;

    static string TiTouchCaptureJson(TiSession s, bool force, bool onlyIfChanged, bool asEvent)
    {
        var sw = System.Diagnostics.Stopwatch.StartNew();
        var view = TiViewGuardBegin(s);
        TiEnsureBuilt(s);
        TiViewGuardEnd(s, view);
        bool reset = s.Reset;
        var body = new StringBuilder(8192);
        body.Append(",\"target\":");
        TiTargetJson(body, s);
        TiPopupsJson(body, s);
        body.Append(",\"touch\":");
        TiTouchModel(body, s);
        body.Append(",\"height\":0,\"width\":").Append(s.Width.ToString(TiInv));
        var hash = TiHash(body.ToString());
        s.Dirty = false;
        s.PaintAll = false;
        s.ChangedIds.Clear();
        s.LastDirtyCount = TiDirtyCount(s);
        if (onlyIfChanged && !force && !reset && hash == s.TouchSent) return null;
        s.TouchSent = hash;
        s.Seq++;
        s.LastMs = sw.Elapsed.TotalMilliseconds;
        var sb = new StringBuilder(body.Length + 256);
        if (asEvent)
        {
            sb.Append("{\"type\":\"event\",\"event\":\"tunerInspector/capture\",\"session\":");
            TiStr(sb, s.Id);
            sb.Append(",\"capture\":");
        }
        sb.Append("{\"session\":");
        TiStr(sb, s.Id);
        sb.Append(",\"seq\":").Append(s.Seq.ToString(TiInv));
        if (reset) sb.Append(",\"reset\":true");
        TiNum(sb.Append(",\"ms\":"), (float)s.LastMs);
        sb.Append(",\"sections\":[]");
        sb.Append(body);
        sb.Append('}');
        if (asEvent) sb.Append('}');
        s.Reset = false;
        s.Opens.Clear();
        s.Pings.Clear();
        return sb.ToString();
    }

    static bool TiTouchOpen(TiSession s, string key, bool fallback)
    {
        bool v;
        return s.TouchFold.TryGetValue(key, out v) ? v : fallback;
    }

    static void TiTouchModel(StringBuilder sb, TiSession s)
    {
        sb.Append('{');
        var go = s.Go;
        bool comma = false;
        if (go != null && s.Spec != null && s.Spec.kind != "asset")
        {
            sb.Append("\"go\":{");
            TiStr(sb.Append("\"name\":"), go.name);
            sb.Append(",\"active\":").Append(go.activeSelf ? "true" : "false");
            if (s.Gos.Count > 1) sb.Append(",\"multi\":").Append(s.Gos.Count.ToString(TiInv));
            sb.Append(",\"static\":").Append(GameObjectUtility.GetStaticEditorFlags(go) != 0 ? "true" : "false");
            string tag;
            try { tag = go.tag; }
            catch { tag = "Untagged"; }
            TiStr(sb.Append(",\"tag\":"), tag);
            sb.Append(",\"layer\":").Append(go.layer.ToString(TiInv));
            sb.Append(",\"tags\":[");
            var tags = InternalEditorUtility.tags ?? new string[0];
            for (int i = 0; i < tags.Length; i++)
            {
                if (i > 0) sb.Append(',');
                TiStr(sb, tags[i]);
            }
            sb.Append("],\"layers\":[");
            bool firstLayer = true;
            for (int i = 0; i < 32; i++)
            {
                var name = LayerMask.LayerToName(i);
                if (string.IsNullOrEmpty(name) && i != go.layer) continue;
                if (!firstLayer) sb.Append(',');
                firstLayer = false;
                sb.Append('[').Append(i.ToString(TiInv)).Append(',');
                TiStr(sb, string.IsNullOrEmpty(name) ? "Layer " + i.ToString(TiInv) : name).Append(']');
            }
            sb.Append(']');
            if (TunerReadOnlyObject(go)) sb.Append(",\"ro\":true");
            sb.Append('}');
            comma = true;
        }
        if (comma) sb.Append(',');
        sb.Append("\"secs\":[");
        int budget = TiTouchRowsMax;
        bool any = false;
        foreach (var sec in s.Sections)
        {
            if (sec.Kind != "component" && sec.Kind != "material") continue;
            if (sec.Target != null && (sec.Target.hideFlags & HideFlags.HideInInspector) != 0) continue;
            if (any) sb.Append(',');
            any = true;
            TiTouchSection(sb, s, sec, ref budget);
        }
        sb.Append(']');
        if (go != null && s.Sections.Exists(x => x.Kind == "addComponent")) sb.Append(",\"add\":true");
        sb.Append('}');
    }

    static void TiTouchSection(StringBuilder sb, TiSession s, TiSection sec, ref int budget)
    {
        var target = sec.Target;
        TiStr(sb.Append("{\"key\":"), sec.Key);
        TiStr(sb.Append(",\"kind\":"), sec.Kind);
        TiStr(sb.Append(",\"title\":"), sec.Title ?? (target != null ? ObjectNames.GetInspectorTitle(target) : sec.Key));
        if (target != null) TiStr(sb.Append(",\"type\":"), target.GetType().Name);
        if (target is Material mat)
        {
            if (mat.shader != null) TiStr(sb.Append(",\"shader\":"), mat.shader.name);
            if (TiTouchMaterialReadOnly(mat)) sb.Append(",\"ro\":true");
            bool mopen = TiTouchOpen(s, sec.Key, TiExpanded(sec));
            sb.Append(",\"open\":").Append(mopen ? "true" : "false");
            if (mopen && mat.shader != null)
            {
                sb.Append(",\"rows\":[");
                bool mfull = true;
                try { mfull = TiTouchMaterialRows(sb, mat, ref budget); }
                catch (Exception e)
                {
                    if (s.LoggedErrors.Add("touch:" + sec.Key + ":" + e.Message)) Debug.LogWarning("[tunerInspector] touch rows of " + sec.Key + " failed: " + e);
                }
                sb.Append(']');
                if (!mfull) sb.Append(",\"more\":true");
            }
            sb.Append('}');
            return;
        }
        if (sec.Kind != "component" || target == null)
        {
            sb.Append('}');
            return;
        }
        int enabled = EditorUtility.GetObjectEnabled(target);
        if (enabled >= 0) sb.Append(",\"enabled\":").Append(enabled == 1 ? "true" : "false");
        if (TunerReadOnlyObject(target)) sb.Append(",\"ro\":true");
        if (sec.FieldsTotal >= 0) sb.Append(",\"filter\":{\"shown\":").Append(sec.FieldsShown.ToString(TiInv)).Append(",\"total\":").Append(sec.FieldsTotal.ToString(TiInv)).Append('}');
        if (sec.Editor != null && sec.Editor.GetType().FullName != "UnityEditor.GenericInspector") TiStr(sb.Append(",\"editor\":"), sec.Editor.GetType().Name);
        bool open = TiTouchOpen(s, sec.Key, TiExpanded(sec));
        sb.Append(",\"open\":").Append(open ? "true" : "false");
        if (!open)
        {
            sb.Append('}');
            return;
        }
        sb.Append(",\"rows\":[");
        bool full = true;
        using (var so = new SerializedObject(target))
        {
            try { full = TiTouchRows(sb, s, sec, so, ref budget); }
            catch (Exception e)
            {
                if (s.LoggedErrors.Add("touch:" + sec.Key + ":" + e.Message)) Debug.LogWarning("[tunerInspector] touch rows of " + sec.Key + " failed: " + e);
            }
        }
        sb.Append(']');
        if (!full) sb.Append(",\"more\":true");
        sb.Append('}');
    }

    static bool TiTouchRows(StringBuilder sb, TiSession s, TiSection sec, SerializedObject so, ref int budget)
    {
        so.UpdateIfRequiredOrScript();
        var only = TiValsOnly(so, sec);
        string[] skip = null;
        foreach (var r in s_TfRules)
            if (r.Section == sec) skip = r.Paths;
        bool first = true;
        if (sec.Target is Transform && !(sec.Target is RectTransform))
        {
            foreach (var pair in new[] { new[] { "m_LocalPosition", "Position" }, new[] { "m_LocalRotation", "Rotation" }, new[] { "m_LocalScale", "Scale" } })
            {
                var tp = so.FindProperty(pair[0]);
                if (tp == null || (only != null && !TiValsKeeps(only, pair[0])) || (skip != null && TunerFilterMatches(skip, pair[0]))) continue;
                if (!TiTouchRow(sb, s, sec, tp, 0, -1, ref first, ref budget, pair[1])) return false;
            }
            return true;
        }
        var it = so.GetIterator();
        if (!it.NextVisible(true)) return true;
        do
        {
            var path = it.propertyPath;
            if (path == "m_Script" || path == "m_Enabled" || path == "m_ObjectHideFlags") continue;
            if (only != null && !TiValsKeeps(only, path)) continue;
            if (skip != null && TunerFilterMatches(skip, path)) continue;
            if (!TiTouchRow(sb, s, sec, it.Copy(), 0, -1, ref first, ref budget)) return false;
        }
        while (it.NextVisible(false));
        return true;
    }

    static FieldInfo TiTouchFieldOf(SerializedProperty p)
    {
        if (!s_TiTouchFieldLooked)
        {
            s_TiTouchFieldLooked = true;
            var sau = typeof(Editor).Assembly.GetType("UnityEditor.ScriptAttributeUtility");
            s_TiTouchFieldInfo = sau?.GetMethod("GetFieldInfoFromProperty", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic, null, new[] { typeof(SerializedProperty), typeof(Type).MakeByRefType() }, null);
        }
        if (s_TiTouchFieldInfo == null) return null;
        try { return s_TiTouchFieldInfo.Invoke(null, new object[] { p, null }) as FieldInfo; }
        catch { return null; }
    }

    static string TiTouchNum(double v)
    {
        if (double.IsNaN(v)) return "\"NaN\"";
        if (double.IsInfinity(v)) return v > 0 ? "\"Infinity\"" : "\"-Infinity\"";
        return ((float)v).ToString("R", TiInv);
    }

    static StringBuilder TiTouchVec(StringBuilder sb, params double[] v)
    {
        sb.Append('[');
        for (int i = 0; i < v.Length; i++)
        {
            if (i > 0) sb.Append(',');
            sb.Append(TiTouchNum(v[i]));
        }
        return sb.Append(']');
    }

    static bool TiTouchRow(StringBuilder sb, TiSession s, TiSection sec, SerializedProperty p, int depth, int element, ref bool first, ref int budget, string label = null)
    {
        if (budget-- <= 0) return false;
        if (!first) sb.Append(',');
        first = false;
        var type = p.propertyType;
        bool isArray = p.isArray && type != SerializedPropertyType.String;
        bool kids = (type == SerializedPropertyType.Generic || isArray) && p.hasVisibleChildren;
        TiStr(sb.Append("{\"p\":"), p.propertyPath);
        TiStr(sb.Append(",\"l\":"), label ?? p.displayName);
        TiStr(sb.Append(",\"k\":"), isArray ? "Array" : type.ToString());
        if (depth > 0) sb.Append(",\"d\":").Append(depth.ToString(TiInv));
        if (element >= 0) sb.Append(",\"ei\":").Append(element.ToString(TiInv));
        if (!p.editable) sb.Append(",\"ro\":true");
        if (p.prefabOverride) sb.Append(",\"po\":true");
        var field = element >= 0 ? null : TiTouchFieldOf(p);
        if (field != null)
        {
            var tip = field.GetCustomAttribute<TooltipAttribute>();
            if (tip != null && !string.IsNullOrEmpty(tip.tooltip)) TiStr(sb.Append(",\"t\":"), tip.tooltip);
            var head = field.GetCustomAttribute<HeaderAttribute>();
            if (head != null && !string.IsNullOrEmpty(head.header)) TiStr(sb.Append(",\"h\":"), head.header);
        }
        var attrField = field ?? (element >= 0 ? TiTouchFieldOf(p) : null);
        TiTouchValue(sb, sec.Target, p, attrField);
        bool open = kids && TiTouchOpen(s, sec.Key + "/" + p.propertyPath, p.isExpanded);
        if (kids) sb.Append(",\"x\":true,\"o\":").Append(open ? "true" : "false");
        if (isArray) sb.Append(",\"n\":").Append(p.arraySize.ToString(TiInv));
        sb.Append('}');
        if (!open) return true;
        if (isArray)
        {
            int n = Math.Min(p.arraySize, TiTouchArrayMax);
            for (int i = 0; i < n; i++)
                if (!TiTouchRow(sb, s, sec, p.GetArrayElementAtIndex(i), depth + 1, i, ref first, ref budget)) return false;
            return p.arraySize <= n;
        }
        var end = p.GetEndProperty();
        var c = p.Copy();
        bool enter = true;
        while (c.NextVisible(enter) && !SerializedProperty.EqualContents(c, end))
        {
            enter = false;
            if (!TiTouchRow(sb, s, sec, c.Copy(), depth + 1, -1, ref first, ref budget)) return false;
        }
        return true;
    }

    static void TiTouchValue(StringBuilder sb, Object target, SerializedProperty p, FieldInfo field)
    {
        switch (p.propertyType)
        {
            case SerializedPropertyType.Integer:
                sb.Append(",\"v\":").Append(p.longValue.ToString(TiInv));
                TiTouchRange(sb, field);
                break;
            case SerializedPropertyType.Float:
                sb.Append(",\"v\":").Append(TiTouchNum(p.doubleValue));
                TiTouchRange(sb, field);
                break;
            case SerializedPropertyType.Boolean:
                sb.Append(",\"v\":").Append(p.boolValue ? "true" : "false");
                break;
            case SerializedPropertyType.String:
            {
                var v = p.stringValue ?? "";
                TiStr(sb.Append(",\"v\":"), v.Length > TiTouchTextMax ? v.Substring(0, TiTouchTextMax) : v);
                if (field != null && (field.GetCustomAttribute<MultilineAttribute>() != null || field.GetCustomAttribute<TextAreaAttribute>() != null)) sb.Append(",\"ml\":true");
                break;
            }
            case SerializedPropertyType.Enum:
            {
                var ftype = field != null ? field.FieldType : null;
                if (ftype != null && ftype.IsArray) ftype = ftype.GetElementType();
                if (ftype != null && ftype.IsGenericType && ftype.GetGenericArguments().Length == 1) ftype = ftype.GetGenericArguments()[0];
                bool flags = ftype != null && ftype.IsEnum && ftype.IsDefined(typeof(FlagsAttribute), false);
                var names = p.enumDisplayNames ?? new string[0];
                sb.Append(",\"e\":[");
                for (int i = 0; i < names.Length; i++)
                {
                    if (i > 0) sb.Append(',');
                    TiStr(sb, names[i]);
                }
                sb.Append(']');
                if (flags)
                {
                    sb.Append(",\"f\":true,\"fv\":[");
                    var values = Enum.GetValues(ftype);
                    for (int i = 0; i < values.Length; i++)
                    {
                        if (i > 0) sb.Append(',');
                        sb.Append(Convert.ToInt64(values.GetValue(i), TiInv).ToString(TiInv));
                    }
                    sb.Append(']');
                    sb.Append(",\"v\":").Append(p.enumValueFlag.ToString(TiInv));
                }
                else sb.Append(",\"v\":").Append(p.enumValueIndex.ToString(TiInv));
                break;
            }
            case SerializedPropertyType.LayerMask:
            {
                sb.Append(",\"f\":true,\"e\":[");
                var vals = new List<long>();
                bool firstName = true;
                for (int i = 0; i < 32; i++)
                {
                    var name = LayerMask.LayerToName(i);
                    if (string.IsNullOrEmpty(name)) continue;
                    if (!firstName) sb.Append(',');
                    firstName = false;
                    TiStr(sb, name);
                    vals.Add(1L << i);
                }
                sb.Append("],\"fv\":[").Append(string.Join(",", vals.Select(x => x.ToString(TiInv)))).Append(']');
                sb.Append(",\"v\":").Append(((long)(uint)p.intValue).ToString(TiInv));
                break;
            }
            case SerializedPropertyType.Color:
            {
                var c = p.colorValue;
                sb.Append(",\"v\":{\"r\":").Append(TiTouchNum(c.r)).Append(",\"g\":").Append(TiTouchNum(c.g)).Append(",\"b\":").Append(TiTouchNum(c.b)).Append(",\"a\":").Append(TiTouchNum(c.a)).Append('}');
                var usage = field != null ? field.GetCustomAttribute<ColorUsageAttribute>() : null;
                if (usage != null && usage.hdr) sb.Append(",\"hdr\":true");
                if (usage != null && !usage.showAlpha) sb.Append(",\"na\":true");
                break;
            }
            case SerializedPropertyType.Vector2:
                TiTouchVec(sb.Append(",\"v\":"), p.vector2Value.x, p.vector2Value.y);
                break;
            case SerializedPropertyType.Vector3:
                TiTouchVec(sb.Append(",\"v\":"), p.vector3Value.x, p.vector3Value.y, p.vector3Value.z);
                break;
            case SerializedPropertyType.Vector4:
                TiTouchVec(sb.Append(",\"v\":"), p.vector4Value.x, p.vector4Value.y, p.vector4Value.z, p.vector4Value.w);
                break;
            case SerializedPropertyType.Vector2Int:
                TiTouchVec(sb.Append(",\"v\":"), p.vector2IntValue.x, p.vector2IntValue.y);
                break;
            case SerializedPropertyType.Vector3Int:
                TiTouchVec(sb.Append(",\"v\":"), p.vector3IntValue.x, p.vector3IntValue.y, p.vector3IntValue.z);
                break;
            case SerializedPropertyType.Quaternion:
            {
                Vector3 e;
                var t = target as Transform;
                if (t != null && p.propertyPath == "m_LocalRotation") e = TransformUtils.GetInspectorRotation(t);
                else
                {
                    e = p.quaternionValue.eulerAngles;
                    e = new Vector3((float)Wrap180(e.x), (float)Wrap180(e.y), (float)Wrap180(e.z));
                }
                TiTouchVec(sb.Append(",\"v\":"), e.x, e.y, e.z);
                break;
            }
            case SerializedPropertyType.Rect:
                TiTouchVec(sb.Append(",\"v\":"), p.rectValue.x, p.rectValue.y, p.rectValue.width, p.rectValue.height);
                break;
            case SerializedPropertyType.RectInt:
                TiTouchVec(sb.Append(",\"v\":"), p.rectIntValue.x, p.rectIntValue.y, p.rectIntValue.width, p.rectIntValue.height);
                break;
            case SerializedPropertyType.Bounds:
                TiTouchVec(sb.Append(",\"v\":"), p.boundsValue.center.x, p.boundsValue.center.y, p.boundsValue.center.z, p.boundsValue.extents.x, p.boundsValue.extents.y, p.boundsValue.extents.z);
                break;
            case SerializedPropertyType.BoundsInt:
                TiTouchVec(sb.Append(",\"v\":"), p.boundsIntValue.position.x, p.boundsIntValue.position.y, p.boundsIntValue.position.z, p.boundsIntValue.size.x, p.boundsIntValue.size.y, p.boundsIntValue.size.z);
                break;
            case SerializedPropertyType.ObjectReference:
            {
                var o = p.objectReferenceValue;
                var type = TunerPopupFieldType(p) ?? typeof(Object);
                bool scene = !EditorUtility.IsPersistent(p.serializedObject.targetObject);
                sb.Append(",\"v\":").Append(TunerPopupObjectRefJson(o));
                if (o != null) TiStr(sb.Append(",\"on\":"), string.IsNullOrEmpty(o.name) ? ObjectNames.NicifyVariableName(o.GetType().Name) : o.name);
                if (o != null) TiStr(sb.Append(",\"oc\":"), o.GetType().Name);
                TiStr(sb.Append(",\"ot\":"), type.FullName);
                TiStr(sb.Append(",\"otn\":"), type.Name);
                if (scene) sb.Append(",\"sc\":true");
                break;
            }
            case SerializedPropertyType.AnimationCurve:
                sb.Append(",\"v\":").Append(TunerPopupCurveJson(p.animationCurveValue));
                break;
            case SerializedPropertyType.Gradient:
            {
                var g = p.gradientValue;
                if (g != null) sb.Append(",\"v\":").Append(JsonUtility.ToJson(TunerUitkGradientOut(g)));
                var usage = field != null ? field.GetCustomAttribute<GradientUsageAttribute>() : null;
                if (usage != null && usage.hdr) sb.Append(",\"hdr\":true");
                break;
            }
            case SerializedPropertyType.Character:
                TiStr(sb.Append(",\"v\":"), ((char)p.intValue).ToString());
                break;
            case SerializedPropertyType.Hash128:
                TiStr(sb.Append(",\"v\":"), p.hash128Value.ToString());
                break;
            case SerializedPropertyType.ArraySize:
            case SerializedPropertyType.FixedBufferSize:
                sb.Append(",\"v\":").Append(p.intValue.ToString(TiInv));
                break;
        }
    }

    static void TiTouchRange(StringBuilder sb, FieldInfo field)
    {
        if (field == null) return;
        var range = field.GetCustomAttribute<RangeAttribute>();
        if (range != null)
        {
            sb.Append(",\"r\":[").Append(TiTouchNum(range.min)).Append(',').Append(TiTouchNum(range.max)).Append(']');
            return;
        }
        var min = field.GetCustomAttribute<MinAttribute>();
        if (min != null) sb.Append(",\"mn\":").Append(TiTouchNum(min.min));
    }

    static string TiTouchApply(TiSession s, string raw)
    {
        TiTouchOp op;
        try { op = JsonUtility.FromJson<TiTouchOp>(raw ?? ""); }
        catch (Exception e) { return "bad touch input: " + e.Message; }
        if (op == null || string.IsNullOrEmpty(op.a)) return "a touch action is required";
        switch (op.a)
        {
            case "fold":
                s.TouchFold.Clear();
                foreach (var line in (op.v ?? "").Split('\n'))
                {
                    var cut = line.LastIndexOf('=');
                    if (cut > 0) s.TouchFold[line.Substring(0, cut)] = line.Substring(cut + 1) == "1";
                }
                return null;
            case "set":
                return TiTouchSet(s, op);
            case "array":
                return TiTouchArray(s, op);
            case "go":
                return TiTouchGo(s, op);
            case "menu":
                return TiTouchMenu(s, op);
            case "add":
                return TiTouchAdd(s);
            default:
                return "unknown touch action '" + op.a + "'";
        }
    }

    static TiSection TiTouchSectionOf(TiSession s, string key)
    {
        foreach (var x in s.Sections)
            if ((x.Kind == "component" || x.Kind == "material") && x.Key == key && x.Target != null) return x;
        return null;
    }

    static bool TiTouchMaterialReadOnly(Material mat)
    {
        if ((mat.hideFlags & HideFlags.NotEditable) != 0) return true;
        var path = AssetDatabase.GetAssetPath(mat);
        if (string.IsNullOrEmpty(path)) return false;
        if (!path.EndsWith(".mat", StringComparison.OrdinalIgnoreCase)) return true;
        return !AssetDatabase.IsOpenForEdit(mat);
    }

    static string TiTouchAttrName(string attr, out string args)
    {
        args = null;
        var a = (attr ?? "").Trim();
        int open = a.IndexOf('(');
        if (open < 0) return a;
        int close = a.LastIndexOf(')');
        args = close > open ? a.Substring(open + 1, close - open - 1) : a.Substring(open + 1);
        return a.Substring(0, open).Trim();
    }

    static bool TiTouchMaterialEnum(Material mat, Shader shader, int i, out string[] names, out float[] vals)
    {
        names = null;
        vals = null;
        foreach (var attr in shader.GetPropertyAttributes(i))
        {
            string args;
            var n = TiTouchAttrName(attr, out args);
            if (n == "KeywordEnum" && args != null)
            {
                names = args.Split(',').Select(x => x.Trim()).Where(x => x.Length > 0).ToArray();
                vals = Enumerable.Range(0, names.Length).Select(x => (float)x).ToArray();
                return names.Length > 0;
            }
            if (n != "Enum" || args == null) continue;
            var parts = args.Split(',').Select(x => x.Trim()).ToArray();
            if (parts.Length == 1)
            {
                Type et = null;
                foreach (var asm in AppDomain.CurrentDomain.GetAssemblies())
                {
                    try { et = asm.GetTypes().FirstOrDefault(t => t.IsEnum && (t.FullName == parts[0] || t.Name == parts[0])); }
                    catch { }
                    if (et != null) break;
                }
                if (et == null) continue;
                names = Enum.GetNames(et).Select(ObjectNames.NicifyVariableName).ToArray();
                vals = Enum.GetValues(et).Cast<object>().Select(x => (float)Convert.ToDouble(x, TiInv)).ToArray();
                return names.Length > 0;
            }
            var ns = new List<string>();
            var vs = new List<float>();
            for (int k = 0; k + 1 < parts.Length; k += 2)
            {
                float f;
                if (!float.TryParse(parts[k + 1], NumberStyles.Float, TiInv, out f)) continue;
                ns.Add(parts[k]);
                vs.Add(f);
            }
            names = ns.ToArray();
            vals = vs.ToArray();
            return names.Length > 0;
        }
        var shaderName = shader.name ?? "";
        if (!shaderName.StartsWith("Universal Render Pipeline/", StringComparison.Ordinal)) return false;
        switch (shader.GetPropertyName(i))
        {
            case "_Surface":
                names = new[] { "Opaque", "Transparent" };
                break;
            case "_Blend":
                names = new[] { "Alpha", "Premultiply", "Additive", "Multiply" };
                break;
            case "_WorkflowMode":
                names = new[] { "Specular", "Metallic" };
                break;
            case "_Cull":
                names = new[] { "Both", "Back", "Front" };
                break;
            case "_SmoothnessTextureChannel":
                names = new[] { mat.HasProperty("_WorkflowMode") && mat.GetFloat("_WorkflowMode") == 0f ? "Specular Alpha" : "Metallic Alpha", "Albedo Alpha" };
                break;
            default:
                return false;
        }
        vals = Enumerable.Range(0, names.Length).Select(x => (float)x).ToArray();
        return true;
    }

    static string TiTouchMaterialLabel(Shader shader, int i)
    {
        var name = shader.GetPropertyName(i);
        if ((shader.name ?? "").StartsWith("Universal Render Pipeline/", StringComparison.Ordinal))
        {
            switch (name)
            {
                case "_Surface": return "Surface Type";
                case "_Blend": return "Blending Mode";
                case "_WorkflowMode": return "Workflow Mode";
                case "_Cull": return "Render Face";
                case "_AlphaClip": return "Alpha Clipping";
                case "_QueueOffset": return "Sorting Priority";
                case "_SmoothnessTextureChannel": return "Smoothness Source";
            }
        }
        var d = shader.GetPropertyDescription(i);
        if (string.IsNullOrEmpty(d) || d.StartsWith("_", StringComparison.Ordinal)) d = ObjectNames.NicifyVariableName(name.TrimStart('_'));
        return d;
    }

    static readonly string[] TiTouchUrpSurface = { "_WorkflowMode", "_Surface", "_Blend", "_Cull", "_AlphaClip", "_Cutoff", "_ReceiveShadows" };

    static int TiTouchUrpGroup(string name)
    {
        switch (name)
        {
            case "_WorkflowMode":
            case "_Surface":
            case "_Blend":
            case "_Cull":
            case "_AlphaClip":
            case "_Cutoff":
            case "_ReceiveShadows":
                return 0;
            case "_DetailMask":
            case "_DetailAlbedoMapScale":
            case "_DetailAlbedoMap":
            case "_DetailNormalMapScale":
            case "_DetailNormalMap":
                return 2;
            case "_SpecularHighlights":
            case "_EnvironmentReflections":
            case "_ScreenSpaceReflections":
            case "_ScreenSpaceReflectionsContributeTransparent":
            case "_QueueOffset":
                return 3;
            default:
                return 1;
        }
    }

    static bool TiTouchMaterialToggle(Shader shader, int i)
    {
        foreach (var attr in shader.GetPropertyAttributes(i))
        {
            string args;
            var n = TiTouchAttrName(attr, out args);
            if (n == "Toggle" || n == "ToggleOff" || n == "ToggleUI" || n == "MaterialToggle") return true;
        }
        return false;
    }

    static Type TiTouchTextureType(UnityEngine.Rendering.TextureDimension d)
    {
        switch (d)
        {
            case UnityEngine.Rendering.TextureDimension.Tex2D: return typeof(Texture2D);
            case UnityEngine.Rendering.TextureDimension.Cube: return typeof(Cubemap);
            case UnityEngine.Rendering.TextureDimension.Tex3D: return typeof(Texture3D);
            case UnityEngine.Rendering.TextureDimension.Tex2DArray: return typeof(Texture2DArray);
            default: return typeof(Texture);
        }
    }

    static bool TiTouchMaterialRows(StringBuilder sb, Material mat, ref int budget)
    {
        var shader = mat.shader;
        bool urp = (shader.name ?? "").StartsWith("Universal Render Pipeline/", StringComparison.Ordinal);
        bool first = true;
        int count = shader.GetPropertyCount();
        var order = Enumerable.Range(0, count).ToList();
        if (urp) order = order.OrderBy(x => TiTouchUrpGroup(shader.GetPropertyName(x)) * 100 + Math.Max(0, Array.IndexOf(TiTouchUrpSurface, shader.GetPropertyName(x)))).ToList();
        int lastGroup = -1;
        bool metallic = !mat.HasProperty("_WorkflowMode") || mat.GetFloat("_WorkflowMode") != 0f;
        foreach (var i in order)
        {
            var flags = shader.GetPropertyFlags(i);
            if ((flags & (UnityEngine.Rendering.ShaderPropertyFlags.HideInInspector | UnityEngine.Rendering.ShaderPropertyFlags.PerRendererData)) != 0) continue;
            var name = shader.GetPropertyName(i);
            if (urp && name == "_Blend" && mat.HasProperty("_Surface") && mat.GetFloat("_Surface") == 0f) continue;
            if (urp && name == "_Cutoff" && mat.HasProperty("_AlphaClip") && mat.GetFloat("_AlphaClip") == 0f) continue;
            if (urp && metallic && (name == "_SpecColor" || name == "_SpecGlossMap")) continue;
            if (urp && !metallic && (name == "_Metallic" || name == "_MetallicGlossMap")) continue;
            if (budget-- <= 0) return false;
            int group = urp ? TiTouchUrpGroup(name) : -1;
            string groupHead = null;
            if (urp && group != lastGroup)
            {
                lastGroup = group;
                groupHead = group == 0 ? "Surface Options" : group == 1 ? "Surface Inputs" : group == 2 ? "Detail Inputs" : "Advanced Options";
            }
            var row = new StringBuilder(160);
            TiStr(row.Append("{\"p\":"), name);
            TiStr(row.Append(",\"l\":"), TiTouchMaterialLabel(shader, i));
            if (groupHead != null) TiStr(row.Append(",\"h\":"), groupHead);
            else
                foreach (var attr in shader.GetPropertyAttributes(i))
                {
                    string args;
                    if (TiTouchAttrName(attr, out args) == "Header" && !string.IsNullOrEmpty(args)) TiStr(row.Append(",\"h\":"), args.Trim());
                }
            var type = shader.GetPropertyType(i);
            bool texture = false;
            switch (type)
            {
                case UnityEngine.Rendering.ShaderPropertyType.Color:
                {
                    var c = mat.GetColor(name);
                    row.Append(",\"k\":\"Color\",\"v\":{\"r\":").Append(TiTouchNum(c.r)).Append(",\"g\":").Append(TiTouchNum(c.g)).Append(",\"b\":").Append(TiTouchNum(c.b)).Append(",\"a\":").Append(TiTouchNum(c.a)).Append('}');
                    if ((flags & UnityEngine.Rendering.ShaderPropertyFlags.HDR) != 0) row.Append(",\"hdr\":true");
                    break;
                }
                case UnityEngine.Rendering.ShaderPropertyType.Vector:
                {
                    var v = mat.GetVector(name);
                    TiTouchVec(row.Append(",\"k\":\"Vector4\",\"v\":"), v.x, v.y, v.z, v.w);
                    break;
                }
                case UnityEngine.Rendering.ShaderPropertyType.Float:
                case UnityEngine.Rendering.ShaderPropertyType.Range:
                {
                    float f = mat.GetFloat(name);
                    string[] names;
                    float[] vals;
                    if (TiTouchMaterialToggle(shader, i) || (name == "_AlphaClip" && (shader.name ?? "").StartsWith("Universal Render Pipeline/", StringComparison.Ordinal)))
                        row.Append(",\"k\":\"Boolean\",\"v\":").Append(f != 0f ? "true" : "false");
                    else if (TiTouchMaterialEnum(mat, shader, i, out names, out vals))
                    {
                        int at = 0;
                        for (int k = 1; k < vals.Length; k++)
                            if (Math.Abs(vals[k] - f) < Math.Abs(vals[at] - f)) at = k;
                        row.Append(",\"k\":\"Enum\",\"e\":[");
                        for (int k = 0; k < names.Length; k++)
                        {
                            if (k > 0) row.Append(',');
                            TiStr(row, names[k]);
                        }
                        row.Append("],\"v\":").Append(at.ToString(TiInv));
                    }
                    else
                    {
                        bool intRange = shader.GetPropertyAttributes(i).Any(a => TiTouchAttrName(a, out _) == "IntRange");
                        row.Append(",\"k\":\"").Append(intRange ? "Integer" : "Float").Append("\",\"v\":").Append(TiTouchNum(intRange ? Math.Round(f) : f));
                        if (type == UnityEngine.Rendering.ShaderPropertyType.Range)
                        {
                            var lim = shader.GetPropertyRangeLimits(i);
                            row.Append(",\"r\":[").Append(TiTouchNum(lim.x)).Append(',').Append(TiTouchNum(lim.y)).Append(']');
                        }
                    }
                    break;
                }
                case UnityEngine.Rendering.ShaderPropertyType.Int:
                    row.Append(",\"k\":\"Integer\",\"v\":").Append(mat.GetInteger(name).ToString(TiInv));
                    break;
                case UnityEngine.Rendering.ShaderPropertyType.Texture:
                {
                    texture = true;
                    var tex = mat.GetTexture(name);
                    var tt = TiTouchTextureType(shader.GetPropertyTextureDimension(i));
                    row.Append(",\"k\":\"ObjectReference\",\"v\":").Append(TunerPopupObjectRefJson(tex));
                    if (tex != null) TiStr(row.Append(",\"on\":"), string.IsNullOrEmpty(tex.name) ? tex.GetType().Name : tex.name);
                    if (tex != null) TiStr(row.Append(",\"oc\":"), tex.GetType().Name);
                    TiStr(row.Append(",\"ot\":"), tt.FullName);
                    TiStr(row.Append(",\"otn\":"), tt.Name);
                    break;
                }
                default:
                    continue;
            }
            row.Append('}');
            if (!first) sb.Append(',');
            first = false;
            sb.Append(row);
            if (texture && (flags & UnityEngine.Rendering.ShaderPropertyFlags.NoScaleOffset) == 0 && (urp ? name == "_BaseMap" || name == "_DetailAlbedoMap" : mat.GetTexture(name) != null))
            {
                var sc = mat.GetTextureScale(name);
                var of = mat.GetTextureOffset(name);
                TiStr(sb.Append(",{\"p\":"), name + "#tiling");
                TiTouchVec(sb.Append(",\"l\":\"Tiling\",\"k\":\"Vector2\",\"d\":1,\"v\":"), sc.x, sc.y).Append('}');
                TiStr(sb.Append(",{\"p\":"), name + "#offset");
                TiTouchVec(sb.Append(",\"l\":\"Offset\",\"k\":\"Vector2\",\"d\":1,\"v\":"), of.x, of.y).Append('}');
            }
        }
        return true;
    }

    static float[] TiTouchFloats(string v)
    {
        var parts = (v ?? "").Split(',');
        var o = new float[parts.Length];
        for (int i = 0; i < parts.Length; i++)
            if (!float.TryParse(parts[i].Trim(), NumberStyles.Float, TiInv, out o[i])) return null;
        return o;
    }

    static string TiTouchMaterialSet(TiSession s, TiSection sec, TiTouchOp op)
    {
        var mat = (Material)sec.Target;
        if (TiTouchMaterialReadOnly(mat)) return mat.name + " is read-only. Unity can't change a built-in or imported material.";
        var shader = mat.shader;
        if (shader == null) return mat.name + " has no shader";
        var name = op.p ?? "";
        string part = null;
        int hash = name.IndexOf('#');
        if (hash > 0)
        {
            part = name.Substring(hash + 1);
            name = name.Substring(0, hash);
        }
        int i = shader.FindPropertyIndex(name);
        if (i < 0) return shader.name + " has no property " + name;
        var v = op.v ?? "";
        Undo.IncrementCurrentGroup();
        int start = Undo.GetCurrentGroup();
        Undo.RecordObject(mat, "Tuner set " + TiTouchMaterialLabel(shader, i));
        switch (shader.GetPropertyType(i))
        {
            case UnityEngine.Rendering.ShaderPropertyType.Color:
            {
                var f = TiTouchFloats(v);
                if (f == null || f.Length < 3) return "a colour is r,g,b,a";
                mat.SetColor(name, new Color(f[0], f[1], f[2], f.Length > 3 ? f[3] : 1f));
                break;
            }
            case UnityEngine.Rendering.ShaderPropertyType.Vector:
            {
                var f = TiTouchFloats(v);
                if (f == null || f.Length == 0) return "a vector is x,y,z,w";
                mat.SetVector(name, new Vector4(f[0], f.Length > 1 ? f[1] : 0f, f.Length > 2 ? f[2] : 0f, f.Length > 3 ? f[3] : 0f));
                break;
            }
            case UnityEngine.Rendering.ShaderPropertyType.Float:
            case UnityEngine.Rendering.ShaderPropertyType.Range:
            {
                string[] names;
                float[] vals;
                float x;
                if (v == "true" || v == "false") x = v == "true" ? 1f : 0f;
                else if (!float.TryParse(v, NumberStyles.Float, TiInv, out x)) return "not a number: " + v;
                else if (TiTouchMaterialEnum(mat, shader, i, out names, out vals))
                {
                    int at = (int)Math.Round(x);
                    if (at < 0 || at >= vals.Length) return "no option " + v;
                    x = vals[at];
                }
                if (shader.GetPropertyType(i) == UnityEngine.Rendering.ShaderPropertyType.Range)
                {
                    var lim = shader.GetPropertyRangeLimits(i);
                    x = Mathf.Clamp(x, lim.x, lim.y);
                }
                mat.SetFloat(name, x);
                break;
            }
            case UnityEngine.Rendering.ShaderPropertyType.Int:
            {
                int n;
                if (!int.TryParse(v, NumberStyles.Integer, TiInv, out n))
                {
                    float f;
                    if (!float.TryParse(v, NumberStyles.Float, TiInv, out f)) return "not a number: " + v;
                    n = (int)Math.Round(f);
                }
                mat.SetInteger(name, n);
                break;
            }
            case UnityEngine.Rendering.ShaderPropertyType.Texture:
            {
                if (part == "tiling" || part == "offset")
                {
                    var f = TiTouchFloats(v);
                    if (f == null || f.Length < 2) return "a vector is x,y";
                    if (part == "tiling") mat.SetTextureScale(name, new Vector2(f[0], f[1]));
                    else mat.SetTextureOffset(name, new Vector2(f[0], f[1]));
                    break;
                }
                var r = TunerPopupParseObjectRef(v);
                var tex = r == null ? null : TunerUitkResolveObject(r, TiTouchTextureType(shader.GetPropertyTextureDimension(i))) as Texture;
                if (r != null && tex == null) return "That texture isn't there anymore";
                mat.SetTexture(name, tex);
                break;
            }
        }
        try
        {
            MaterialEditor.ApplyMaterialPropertyDrawers(mat);
            var gui = (sec.Editor as MaterialEditor)?.customShaderGUI;
            if (gui != null) gui.ValidateMaterial(mat);
        }
        catch (Exception e)
        {
            if (s.LoggedErrors.Add("touch-validate:" + sec.Key + ":" + e.Message)) Debug.LogWarning("[tunerInspector] touch could not validate " + mat.name + ": " + e.Message);
        }
        EditorUtility.SetDirty(mat);
        TiTouchGesture(s, op.g, start);
        Debug.Log("[tunerInspector] touch material " + mat.name + "." + op.p + " = " + (v.Length > 120 ? v.Substring(0, 120) : v));
        s.Dirty = true;
        return null;
    }

    static void TiTouchGesture(TiSession s, string gesture, int startGroup)
    {
        if (string.IsNullOrEmpty(gesture)) return;
        if (gesture == s.TouchGesture)
        {
            Undo.CollapseUndoOperations(s.TouchGroup);
            Undo.IncrementCurrentGroup();
            return;
        }
        s.TouchGesture = gesture;
        s.TouchGroup = startGroup;
    }

    static string TiTouchSet(TiSession s, TiTouchOp op)
    {
        var sec = TiTouchSectionOf(s, op.s);
        if (sec == null) return "the inspector has no " + op.s + " section";
        if (sec.Target is Material) return TiTouchMaterialSet(s, sec, op);
        if (TunerReadOnlyObject(sec.Target)) return sec.Title + " is read-only";
        Undo.IncrementCurrentGroup();
        int start = Undo.GetCurrentGroup();
        string err = null;
        bool handled = true;
        using (var so = new SerializedObject(sec.Target))
        {
            so.UpdateIfRequiredOrScript();
            var p = so.FindProperty(op.p ?? "");
            if (p == null) return "no field " + op.p;
            if (!p.editable) return p.displayName + " is read-only";
            Undo.SetCurrentGroupName("Tuner set " + p.displayName);
            switch (p.propertyType)
            {
                case SerializedPropertyType.ObjectReference:
                {
                    var r = TunerPopupParseObjectRef(op.v);
                    var o = r == null ? null : TunerUitkResolveObject(r, TunerPopupFieldType(p) ?? typeof(Object));
                    if (r != null && o == null) return "That object isn't there anymore";
                    p.objectReferenceValue = o;
                    if (p.objectReferenceValue != o) err = "Unity didn't accept " + (o != null ? o.name : "None") + " for " + p.displayName;
                    break;
                }
                case SerializedPropertyType.Gradient:
                    try { p.gradientValue = TunerPopupParseGradient(op.v); }
                    catch (Exception e) { err = "cannot read that gradient: " + e.Message; }
                    break;
                case SerializedPropertyType.AnimationCurve:
                    try { p.animationCurveValue = TunerPopupParseCurve(op.v); }
                    catch (Exception e) { err = "cannot read that curve: " + e.Message; }
                    break;
                case SerializedPropertyType.String:
                    p.stringValue = op.v ?? "";
                    break;
                case SerializedPropertyType.Character:
                    p.intValue = string.IsNullOrEmpty(op.v) ? 0 : op.v[0];
                    break;
                default:
                    handled = false;
                    break;
            }
            if (err != null) return err;
            if (handled) so.ApplyModifiedProperties();
        }
        if (handled)
        {
            EditorUtility.SetDirty(sec.Target);
            Undo.IncrementCurrentGroup();
        }
        else
        {
            err = TiSetFieldValue(s, sec.Key, op.p, op.v ?? "");
            if (err != null) return err;
        }
        MarkTunerSceneDirty(sec.Target);
        TiTouchGesture(s, op.g, start);
        Debug.Log("[tunerInspector] touch set " + sec.Key + "." + op.p + (handled ? "" : " = " + op.v));
        s.Dirty = true;
        return null;
    }

    static string TiTouchArray(TiSession s, TiTouchOp op)
    {
        var sec = TiTouchSectionOf(s, op.s);
        if (sec == null) return "the inspector has no " + op.s + " section";
        if (TunerReadOnlyObject(sec.Target)) return sec.Title + " is read-only";
        using (var so = new SerializedObject(sec.Target))
        {
            so.UpdateIfRequiredOrScript();
            var p = so.FindProperty(op.p ?? "");
            if (p == null || !p.isArray || p.propertyType == SerializedPropertyType.String) return op.p + " is not a list";
            if (!p.editable) return p.displayName + " is read-only";
            int n = p.arraySize;
            Undo.IncrementCurrentGroup();
            switch (op.v)
            {
                case "insert":
                    Undo.SetCurrentGroupName("Tuner add to " + p.displayName);
                    p.InsertArrayElementAtIndex(op.i < 0 || op.i > n ? n : op.i);
                    break;
                case "delete":
                    if (op.i < 0 || op.i >= n) return "there is no element " + op.i;
                    Undo.SetCurrentGroupName("Tuner remove from " + p.displayName);
                    p.DeleteArrayElementAtIndex(op.i);
                    break;
                case "move":
                    if (op.i < 0 || op.i >= n || op.j < 0 || op.j >= n) return "there is no element " + op.i;
                    Undo.SetCurrentGroupName("Tuner reorder " + p.displayName);
                    p.MoveArrayElement(op.i, op.j);
                    break;
                case "size":
                    if (op.i < 0 || op.i > 100000) return "a list size from 0 to 100000";
                    Undo.SetCurrentGroupName("Tuner resize " + p.displayName);
                    p.arraySize = op.i;
                    break;
                default:
                    return "unknown list action '" + op.v + "'";
            }
            so.ApplyModifiedProperties();
        }
        EditorUtility.SetDirty(sec.Target);
        MarkTunerSceneDirty(sec.Target);
        Undo.IncrementCurrentGroup();
        Debug.Log("[tunerInspector] touch list " + op.v + " " + sec.Key + "." + op.p + " at " + op.i);
        s.Dirty = true;
        return null;
    }

    static string TiTouchGo(TiSession s, TiTouchOp op)
    {
        var gos = s.Gos.Count > 0 ? s.Gos.Where(g => g != null).ToList() : new List<GameObject>();
        if (gos.Count == 0 && s.Go != null) gos.Add(s.Go);
        if (gos.Count == 0) return "no GameObject to edit";
        foreach (var g in gos)
            if (TunerReadOnlyObject(g)) return g.name + " is read-only";
        Undo.IncrementCurrentGroup();
        Undo.SetCurrentGroupName("Tuner " + op.p);
        try
        {
            foreach (var g in gos)
            {
                switch (op.p)
                {
                    case "name":
                        if (string.IsNullOrWhiteSpace(op.v)) return "a name can't be empty";
                        Undo.RecordObject(g, "Rename");
                        g.name = op.v.Trim();
                        break;
                    case "active":
                        Undo.RecordObject(g, "Activate");
                        g.SetActive(op.v == "true" || op.v == "1");
                        break;
                    case "static":
                    {
                        Undo.RecordObject(g, "Static");
                        StaticEditorFlags all = 0;
                        foreach (StaticEditorFlags f in Enum.GetValues(typeof(StaticEditorFlags))) all |= f;
                        GameObjectUtility.SetStaticEditorFlags(g, op.v == "true" || op.v == "1" ? all : (StaticEditorFlags)0);
                        break;
                    }
                    case "tag":
                        if (Array.IndexOf(InternalEditorUtility.tags, op.v) < 0) return "there is no tag '" + op.v + "'";
                        Undo.RecordObject(g, "Tag");
                        g.tag = op.v;
                        break;
                    case "layer":
                    {
                        int layer;
                        if (!int.TryParse(op.v, NumberStyles.Integer, TiInv, out layer) || layer < 0 || layer > 31) return "a layer from 0 to 31";
                        Undo.RecordObject(g, "Layer");
                        g.layer = layer;
                        break;
                    }
                    default:
                        return "unknown GameObject field '" + op.p + "'";
                }
                EditorUtility.SetDirty(g);
                MarkTunerSceneDirty(g);
            }
        }
        finally
        {
            Undo.IncrementCurrentGroup();
        }
        Debug.Log("[tunerInspector] touch GameObject " + op.p + " = " + op.v + " on " + gos.Count + " object(s)");
        s.NeedsRebuild = s.NeedsRebuild || op.p == "active";
        s.Dirty = true;
        return null;
    }

    static string TiTouchMenu(TiSession s, TiTouchOp op)
    {
        var sec = TiTouchSectionOf(s, op.s);
        if (sec == null) return "the inspector has no " + op.s + " section";
        var prevSession = s_TiDispatch;
        var prevSection = s_TiDispatchSection;
        var prevContainer = s_TiDispatchContainer;
        s_TiDispatch = s;
        s_TiDispatchSection = sec;
        s_TiDispatchContainer = null;
        try { TiCatchObjectMenu(new Rect(0f, 0f, 1f, 1f), new[] { sec.Target }, null, null, null, null, null, null); }
        finally
        {
            s_TiDispatch = prevSession;
            s_TiDispatchSection = prevSection;
            s_TiDispatchContainer = prevContainer;
        }
        Debug.Log("[tunerInspector] touch menu of " + sec.Key);
        return null;
    }

    static string TiTouchAdd(TiSession s)
    {
        var go = s.Go;
        if (go == null) return "no GameObject to add a component to";
        if (TunerReadOnlyObject(go)) return go.name + " is read-only";
        var prevSession = s_TiDispatch;
        var prevSection = s_TiDispatchSection;
        var prevContainer = s_TiDispatchContainer;
        s_TiDispatch = s;
        s_TiDispatchSection = s.Sections.FirstOrDefault(x => x.Kind == "addComponent");
        s_TiDispatchContainer = null;
        bool ok;
        try { ok = TunerPopupAddComponent(new Rect(0f, 0f, 1f, 1f), go); }
        finally
        {
            s_TiDispatch = prevSession;
            s_TiDispatchSection = prevSection;
            s_TiDispatchContainer = prevContainer;
        }
        Debug.Log("[tunerInspector] touch add component on " + go.name + (ok ? "" : " failed"));
        return ok ? null : "Unity's component list isn't available";
    }
}
