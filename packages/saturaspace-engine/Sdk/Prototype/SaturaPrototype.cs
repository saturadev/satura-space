using System.Collections.Generic;
using UnityEngine;
using UnityEngine.Rendering;

namespace SaturaSpace
{
    [ExecuteAlways]
    [DisallowMultipleComponent]
    [RequireComponent(typeof(Renderer))]
    [AddComponentMenu("Satura Space/Prototype Block")]
    public sealed class SaturaPrototype : MonoBehaviour
    {
        public const string ShaderName = "Satura Space/Prototype";
        public const string MaterialPath = "Packages/com.saturaspace.engine/Sdk/Prototype/SaturaPrototype.mat";

        public static readonly Color Grey = new Color(0.62f, 0.64f, 0.68f);
        public static readonly Color Light = new Color(0.86f, 0.87f, 0.89f);
        public static readonly Color Dark = new Color(0.27f, 0.29f, 0.33f);
        public static readonly Color Red = new Color(0.86f, 0.36f, 0.34f);
        public static readonly Color Orange = new Color(0.93f, 0.6f, 0.3f);
        public static readonly Color Yellow = new Color(0.93f, 0.8f, 0.36f);
        public static readonly Color Green = new Color(0.44f, 0.74f, 0.47f);
        public static readonly Color Blue = new Color(0.38f, 0.6f, 0.9f);
        public static readonly Color Purple = new Color(0.64f, 0.5f, 0.86f);

        [Tooltip("Colour of this block")]
        public Color color = new Color(0.62f, 0.64f, 0.68f);
        [Tooltip("Size of one grid cell, meters")]
        public float cell = 0.5f;
        [Tooltip("The whole block fades away while it stands between the camera and the subject of a staging")]
        public bool seeThrough = true;

        static readonly int ColorId = Shader.PropertyToID("_Color");
        static readonly int CellId = Shader.PropertyToID("_Cell");
        static readonly int SeeThroughId = Shader.PropertyToID("_SeeThrough");
        static readonly int BoxCenterId = Shader.PropertyToID("_BoxCenter");
        static readonly int BoxExtentId = Shader.PropertyToID("_BoxExtent");
        static readonly int FocusCenterId = Shader.PropertyToID("_FocusCenter");
        static readonly int FocusExtentId = Shader.PropertyToID("_FocusExtent");
        Vector3 _focusCenter;
        Vector4 _focusExtent;
        static Material _material;
        static MaterialPropertyBlock _block;

        public static Material Material
        {
            get
            {
                if (_material != null) return _material;
#if UNITY_EDITOR
                _material = UnityEditor.AssetDatabase.LoadAssetAtPath<Material>(MaterialPath);
                if (_material != null) return _material;
#endif
                var shader = Shader.Find(ShaderName);
                if (shader != null) _material = new Material(shader) { name = "SaturaPrototype", hideFlags = HideFlags.DontSave };
                return _material;
            }
        }

        public static bool Uses(Renderer r)
        {
            if (r == null) return false;
            var m = r.sharedMaterial;
            return m != null && m.shader != null && m.shader.name == ShaderName;
        }

        public static SaturaPrototype Block(string name, Transform parent, Vector3 at, Vector3 size, Color color, PrimitiveType shape = PrimitiveType.Cube)
        {
            var g = GameObject.CreatePrimitive(shape);
            g.name = name;
            g.transform.SetParent(parent, false);
            g.transform.localPosition = at;
            g.transform.localScale = size;
            return Paint(g, color);
        }

        public static SaturaPrototype Paint(GameObject g, Color color)
        {
            if (g == null || g.GetComponent<Renderer>() == null) return null;
            var p = g.GetComponent<SaturaPrototype>();
            if (p == null) p = g.AddComponent<SaturaPrototype>();
            p.color = color;
            p.Apply();
            return p;
        }

        public static List<Renderer> Unpainted(GameObject root)
        {
            var found = new List<Renderer>();
            if (root == null) return found;
            foreach (var f in root.GetComponentsInChildren<MeshFilter>(true))
            {
                var r = f.GetComponent<Renderer>();
                if (r == null || f.sharedMesh == null || Uses(r)) continue;
#if UNITY_EDITOR
                if (UnityEditor.AssetDatabase.GetAssetPath(f.sharedMesh) != "Library/unity default resources") continue;
#endif
                found.Add(r);
            }
            return found;
        }

        public void Focus(Bounds? subject)
        {
            Vector3 center = subject.HasValue ? subject.Value.center : Vector3.zero;
            Vector4 extent = Vector4.zero;
            if (subject.HasValue)
            {
                extent = Vector3.Max(subject.Value.extents, Vector3.one * 0.05f);
                extent.w = 1f;
            }
            if (center == _focusCenter && extent == _focusExtent) return;
            _focusCenter = center;
            _focusExtent = extent;
            Apply();
        }

        void OnEnable() => Apply();
        void OnValidate() => Apply();
        void Reset() => Apply();

        public void Apply()
        {
            var r = GetComponent<Renderer>();
            if (r == null) return;
            if (!Uses(r))
            {
                var m = Material;
                if (m != null) r.sharedMaterial = m;
            }
            _block ??= new MaterialPropertyBlock();
            r.GetPropertyBlock(_block);
            _block.SetColor(ColorId, color);
            _block.SetFloat(CellId, Mathf.Max(cell, 0.001f));
            _block.SetFloat(SeeThroughId, seeThrough ? 1f : 0f);
            var box = r.localBounds;
            _block.SetVector(BoxCenterId, box.center);
            _block.SetVector(BoxExtentId, Vector3.Max(box.extents, Vector3.one * 0.0001f));
            _block.SetVector(FocusCenterId, _focusCenter);
            _block.SetVector(FocusExtentId, _focusExtent);
            r.SetPropertyBlock(_block);
        }
    }

    public static class SaturaPrototypeFocus
    {
        static readonly List<SaturaStaging> _stagings = new List<SaturaStaging>();
        static readonly List<SaturaPrototype[]> _blocks = new List<SaturaPrototype[]>();
        static double _fedAt = -1, _foundAt = -1;

#if UNITY_EDITOR
        [UnityEditor.InitializeOnLoadMethod]
#endif
        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        static void Hook()
        {
            RenderPipelineManager.beginContextRendering -= OnContext;
            RenderPipelineManager.beginContextRendering += OnContext;
            Camera.onPreCull -= OnCamera;
            Camera.onPreCull += OnCamera;
            _fedAt = _foundAt = -1;
        }

        static void OnContext(ScriptableRenderContext context, List<Camera> cameras) => Feed();
        static void OnCamera(Camera camera) => Feed();

        public static void Feed(bool now = false)
        {
            double t = Time.realtimeSinceStartupAsDouble;
            if (!now && _fedAt >= 0 && t - _fedAt < 0.015) return;
            _fedAt = t;
            if (now || _foundAt < 0 || t - _foundAt > 0.5)
            {
                _foundAt = t;
                _stagings.Clear();
                _blocks.Clear();
                foreach (var s in SaturaStaging.LiveAll())
                {
                    var own = new List<SaturaPrototype>();
                    foreach (var p in s.GetComponentsInChildren<SaturaPrototype>())
                        if (p.GetComponentInParent<SaturaStaging>() == s) own.Add(p);
                    if (own.Count == 0) continue;
                    _stagings.Add(s);
                    _blocks.Add(own.ToArray());
                }
            }
            for (int i = 0; i < _stagings.Count; i++)
            {
                var s = _stagings[i];
                Bounds? subject = null;
                if (s != null && s.isActiveAndEnabled)
                {
                    try
                    {
                        subject = s.FocusBounds();
                    }
                    catch (System.Exception)
                    {
                    }
                }
                foreach (var p in _blocks[i])
                    if (p != null) p.Focus(subject);
            }
        }
    }
}
