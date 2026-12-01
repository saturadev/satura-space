# Fonts and text

All game text is `TMP_Text`: `TextMeshProUGUI` on a Canvas, `TextMeshPro` in the world. Don't add legacy `UI.Text` or `TextMesh`. The one exception is a rare case like custom player nicknames, where any glyph a player types must show and a fixed TMP atlas can't hold them: legacy `Text` with an OS font is fine there.

`SaturaSpace.Fonts` in `unity.exec` builds font assets that look right and checks the text in the open scenes. In a project without TMP Essential Resources, call `Fonts.EnsureEssentials()` in one exec and `unity.refresh()` before the rest.

```js
return await unity.exec(`
  var title = Fonts.CreateSdf("Assets/Fonts/Bungee-Regular.ttf");
  var outlined = Fonts.Outline(title, Color.black, 0.25f);
  var pixel = Fonts.CreatePixel("Assets/Fonts/PressStart2P.ttf", 8);
  Print(AssetDatabase.GetAssetPath(title) + " " + AssetDatabase.GetAssetPath(outlined) + " " + AssetDatabase.GetAssetPath(pixel));
`, { usings: 'TMPro' })
```

| Call | What it does |
|---|---|
| `Fonts.EnsureEssentials()` | imports TMP Essential Resources (shaders, default settings) when the project lacks them; the import finishes after the call, so run `unity.refresh()` before creating fonts |
| `Fonts.CreateSdf(ttf, outPath?, samplingSize = 90, padding = 10% of it, atlasSize = 1024, characters?)` | an SDF font asset for regular fonts, next to the TTF as `<name> SDF.asset` |
| `Fonts.CreatePixel(ttf, pixelSize, outPath?, atlasSize = 512, characters?)` | a bitmap font asset for pixel fonts: hinted raster glyphs, point filtering, `<name> Pixel.asset` |
| `Fonts.Outline(font, color, width, name?, dilate = 0)` | an outline material preset next to the font; refuses widths the font's padding can't hold |
| `Fonts.Check()` | every TMP text in the open scenes with what's wrong: clipped outlines, thin padding, pixel fonts at sizes off their grid or filtered, missing glyphs, overflow, legacy text |

## Regular fonts

- Use a real TTF or OTF under `Assets/Fonts/`, with its licence next to it. Fonts from Google Fonts (OFL) are safe; no font copied from a game or a logo.
- Sampling size 60 to 120 and padding about 10% of it. Thick outlines, glows and soft shadows need more padding: 15 to 20%.
- Outline and dilate together stay at or under 0.6; past that the outline eats into neighbouring glyphs and shows hard edges and boxes. `Fonts.Outline` says when to rebuild with a bigger padding.
- Give each look its own material preset (`Fonts.Outline`), assign it with `text.fontSharedMaterial = mat`, and don't change shared materials at runtime.

## Pixel fonts

- Use a pixel TTF made for a pixel grid and pass its native pixel size, usually 8, 12, 16 or 24.
- Set `fontSize` to that size or a whole multiple of it, and keep the text and its Canvas at whole-pixel positions and scale 1. Pixel Perfect Camera helps in 2D.
- No SDF outline or underlay on a bitmap font. Outline pixel text with a copy offset by one pixel behind it, or use a pixel font that has an outline style.

## Check it

Run `Fonts.Check()` after you add or restyle text, then look at a close screenshot of the game view at the size the video uses (see [video](video.md)): edges are clean, outlines are even all round, nothing is cut off or blurred. Check again in the frames of any video you render.
