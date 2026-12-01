using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using TMPro;
using UnityEditor;
using UnityEngine;
using UnityEngine.TextCore.LowLevel;

namespace SaturaSpace
{
    public sealed class SaturaFontException : InvalidOperationException
    {
        public SaturaFontException(string message) : base(message) { }
    }

    public static class Fonts
    {
        public const float SafeOutline = 0.6f;

        public static string EnsureEssentials()
        {
            if (Resources.Load<TMP_Settings>("TMP Settings") != null) return "TMP Essential Resources are already in the project.";
            var ugui = UnityEditor.PackageManager.PackageInfo.FindForPackageName("com.unity.ugui");
            var pkg = ugui == null ? null : Path.Combine(ugui.resolvedPath, "Package Resources", "TMP Essential Resources.unitypackage");
            if (pkg == null || !File.Exists(pkg)) throw new SaturaFontException("TMP Essential Resources.unitypackage isn't in com.unity.ugui. Add the package com.unity.ugui first.");
            AssetDatabase.ImportPackage(pkg, false);
            AssetDatabase.Refresh();
            return "Importing TMP Essential Resources into Assets/TextMesh Pro; it finishes on the next editor update. Run unity.refresh(), then create fonts.";
        }

        public static TMP_FontAsset CreateSdf(string fontPath, string outPath = null, int samplingSize = 90, int padding = 0, int atlasSize = 1024, string characters = null)
        {
            if (samplingSize < 16) throw new SaturaFontException("samplingSize below 16 gives a blurry SDF. Use 60 to 120.");
            if (padding <= 0) padding = Mathf.Max(5, Mathf.RoundToInt(samplingSize * 0.1f));
            return Create(fontPath, outPath, samplingSize, padding, atlasSize, GlyphRenderMode.SDFAA, characters, FilterMode.Bilinear);
        }

        public static TMP_FontAsset CreatePixel(string fontPath, int pixelSize, string outPath = null, int atlasSize = 512, string characters = null)
        {
            if (pixelSize < 4) throw new SaturaFontException("pixelSize is the font's native pixel height, usually 8, 12, 16 or 24.");
            return Create(fontPath, outPath, pixelSize, 1, atlasSize, GlyphRenderMode.RASTER_HINTED, characters, FilterMode.Point);
        }

        static TMP_FontAsset Create(string fontPath, string outPath, int size, int padding, int atlasSize, GlyphRenderMode mode, string characters, FilterMode filter)
        {
            var font = AssetDatabase.LoadAssetAtPath<Font>(fontPath);
            if (font == null) throw new SaturaFontException($"No font at {fontPath}. Put a .ttf or .otf under Assets and pass its path.");
            if (Resources.Load<TMP_Settings>("TMP Settings") == null || TMP_Settings.instance == null)
            {
                EnsureEssentials();
                throw new SaturaFontException("TMP Essential Resources were missing and are importing now. Run unity.refresh(), then call this again.");
            }
            var suffix = mode == GlyphRenderMode.SDFAA ? " SDF" : " Pixel";
            outPath ??= Path.ChangeExtension(fontPath, null) + suffix + ".asset";
            var asset = TMP_FontAsset.CreateFontAsset(font, size, padding, mode, atlasSize, atlasSize, AtlasPopulationMode.Dynamic, true);
            if (asset == null) throw new SaturaFontException($"TextMeshPro could not read {fontPath}.");
            asset.name = Path.GetFileNameWithoutExtension(outPath);
            if (!string.IsNullOrEmpty(characters) && !asset.TryAddCharacters(characters, out var missing))
                Debug.LogWarning($"[fonts] {asset.name} has no glyph for: {missing}");
            if (AssetDatabase.LoadAssetAtPath<TMP_FontAsset>(outPath) != null) AssetDatabase.DeleteAsset(outPath);
            AssetDatabase.CreateAsset(asset, outPath);
            for (var i = 0; i < asset.atlasTextures.Length; i++)
            {
                var tex = asset.atlasTextures[i];
                if (tex == null) continue;
                tex.name = asset.name + " Atlas" + (i == 0 ? "" : " " + i);
                tex.filterMode = filter;
                AssetDatabase.AddObjectToAsset(tex, asset);
            }
            asset.material.name = asset.name + " Material";
            AssetDatabase.AddObjectToAsset(asset.material, asset);
            EditorUtility.SetDirty(asset);
            AssetDatabase.SaveAssets();
            AssetDatabase.ImportAsset(outPath);
            return AssetDatabase.LoadAssetAtPath<TMP_FontAsset>(outPath);
        }

        public static Material Outline(TMP_FontAsset font, Color color, float width, string name = null, float dilate = 0f)
        {
            if (font == null) throw new SaturaFontException("Pass a TMP_FontAsset.");
            if (font.atlasRenderMode != GlyphRenderMode.SDFAA && font.atlasRenderMode != GlyphRenderMode.SDF)
                throw new SaturaFontException($"{font.name} is a bitmap font: outline it with a second text behind it or draw the outline into the pixel font, not with the SDF outline.");
            if (width + Mathf.Max(0f, dilate) > SafeOutline)
                throw new SaturaFontException($"Outline {width} plus dilate {dilate} is more than {SafeOutline} of {font.name}'s padding, so it clips into neighbouring glyphs. Rebuild the font with a larger padding (CreateSdf(path, padding: {Mathf.CeilToInt(font.atlasPadding * (width + dilate) / SafeOutline) + 1})) or use a thinner outline.");
            var mat = new Material(font.material) { name = name ?? $"{font.name} Outline" };
            mat.EnableKeyword(ShaderUtilities.Keyword_Outline);
            mat.SetColor(ShaderUtilities.ID_OutlineColor, color);
            mat.SetFloat(ShaderUtilities.ID_OutlineWidth, width);
            mat.SetFloat(ShaderUtilities.ID_FaceDilate, dilate);
            var dir = Path.GetDirectoryName(AssetDatabase.GetAssetPath(font)) ?? "Assets";
            var path = Path.Combine(dir, mat.name + ".mat").Replace('\\', '/');
            if (AssetDatabase.LoadAssetAtPath<Material>(path) != null) AssetDatabase.DeleteAsset(path);
            AssetDatabase.CreateAsset(mat, path);
            AssetDatabase.SaveAssets();
            return AssetDatabase.LoadAssetAtPath<Material>(path);
        }

        public static string Check()
        {
            var lines = new List<string>();
            var tmps = UnityEngine.Object.FindObjectsByType<TMP_Text>(FindObjectsInactive.Include, FindObjectsSortMode.None);
            foreach (var t in tmps) lines.AddRange(Problems(t).Select(p => $"{PathOf(t.gameObject)}: {p}"));
            foreach (var t in UnityEngine.Object.FindObjectsByType<UnityEngine.UI.Text>(FindObjectsInactive.Include, FindObjectsSortMode.None))
                lines.Add($"{PathOf(t.gameObject)}: legacy UI Text, use TextMeshProUGUI");
            foreach (var t in UnityEngine.Object.FindObjectsByType<TextMesh>(FindObjectsInactive.Include, FindObjectsSortMode.None))
                lines.Add($"{PathOf(t.gameObject)}: legacy TextMesh, use TextMeshPro");
            var head = $"{tmps.Length} TMP text(s), {lines.Count} problem(s)";
            return lines.Count == 0 ? head : head + "\n" + string.Join("\n", lines);
        }

        static IEnumerable<string> Problems(TMP_Text t)
        {
            var font = t.font;
            if (font == null) { yield return "no font asset"; yield break; }
            var mat = t.fontSharedMaterial;
            var sdf = font.atlasRenderMode == GlyphRenderMode.SDFAA || font.atlasRenderMode == GlyphRenderMode.SDF || font.atlasRenderMode == GlyphRenderMode.SDF8 || font.atlasRenderMode == GlyphRenderMode.SDF16 || font.atlasRenderMode == GlyphRenderMode.SDF32;
            var sampling = font.faceInfo.pointSize;
            if (sdf)
            {
                if (font.atlasPadding < sampling * 0.08f) yield return $"{font.name}: padding {font.atlasPadding} is under 8% of sampling size {sampling}; outlines and shadows clip. Rebuild with Fonts.CreateSdf.";
                if (mat != null)
                {
                    var outline = mat.HasProperty(ShaderUtilities.ID_OutlineWidth) && mat.IsKeywordEnabled(ShaderUtilities.Keyword_Outline) ? mat.GetFloat(ShaderUtilities.ID_OutlineWidth) : 0f;
                    var dilate = mat.HasProperty(ShaderUtilities.ID_FaceDilate) ? Mathf.Max(0f, mat.GetFloat(ShaderUtilities.ID_FaceDilate)) : 0f;
                    if (t.outlineWidth > outline) outline = t.outlineWidth;
                    if (outline + dilate > SafeOutline) yield return $"outline {outline:0.##} + dilate {dilate:0.##} is over {SafeOutline}: the outline clips. Use Fonts.Outline or a font with more padding.";
                    if (mat.HasProperty(ShaderUtilities.ID_OutlineSoftness) && mat.GetFloat(ShaderUtilities.ID_OutlineSoftness) > 0.3f) yield return "outline softness over 0.3 looks smeared";
                    if (mat.IsKeywordEnabled(ShaderUtilities.Keyword_Underlay) && mat.HasProperty(ShaderUtilities.ID_UnderlayOffsetX))
                    {
                        var off = Mathf.Max(Mathf.Abs(mat.GetFloat(ShaderUtilities.ID_UnderlayOffsetX)), Mathf.Abs(mat.GetFloat(ShaderUtilities.ID_UnderlayOffsetY)));
                        if (off > 0.8f) yield return $"underlay offset {off:0.##} runs past the padding and cuts off";
                    }
                }
            }
            else
            {
                var tex = font.atlasTexture;
                if (tex != null && tex.filterMode != FilterMode.Point) yield return $"{font.name} is a pixel font but its atlas filters {tex.filterMode}; set Point (Fonts.CreatePixel does).";
                if (sampling > 0 && Math.Abs(t.fontSize / sampling - Mathf.Round(t.fontSize / sampling)) > 0.01f) yield return $"pixel font at size {t.fontSize}, not a multiple of its pixel size {sampling}: glyphs blur and wobble";
                if (t.outlineWidth > 0f || (mat != null && mat.IsKeywordEnabled(ShaderUtilities.Keyword_Outline))) yield return "SDF outline on a bitmap font does nothing or breaks; outline pixel text with a copy behind it";
            }
            if (!string.IsNullOrEmpty(t.text) && font.atlasPopulationMode == AtlasPopulationMode.Static && !font.HasCharacters(t.text, out uint[] missing, true))
                yield return $"{font.name} has no glyph for: {string.Concat(missing.Distinct().Select(u => char.ConvertFromUtf32((int)u)))}";
            if (t.isActiveAndEnabled && t.textInfo != null && t.isTextOverflowing) yield return "text overflows its rect";
            if (t.enableAutoSizing && t.fontSizeMax - t.fontSizeMin > 0 && t.fontSize <= t.fontSizeMin + 0.01f) yield return "auto size hit its minimum; the text doesn't fit";
        }

        static string PathOf(GameObject go)
        {
            var sb = new StringBuilder(go.name);
            for (var p = go.transform.parent; p != null; p = p.parent) sb.Insert(0, p.name + "/");
            return sb.ToString();
        }
    }
}
