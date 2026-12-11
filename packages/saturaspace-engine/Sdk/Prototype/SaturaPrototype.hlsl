#ifndef SATURA_PROTOTYPE_INCLUDED
#define SATURA_PROTOTYPE_INCLUDED

static const float SaturaBayer[16] =
{
    0.03125, 0.53125, 0.15625, 0.65625,
    0.78125, 0.28125, 0.90625, 0.40625,
    0.21875, 0.71875, 0.09375, 0.59375,
    0.96875, 0.46875, 0.84375, 0.34375
};

static const float3 SaturaFocusSamples[15] =
{
    float3(0.0, 0.0, 0.0),
    float3(0.7, 0.0, 0.0), float3(-0.7, 0.0, 0.0),
    float3(0.0, 0.7, 0.0), float3(0.0, -0.7, 0.0),
    float3(0.0, 0.0, 0.7), float3(0.0, 0.0, -0.7),
    float3(0.45, 0.45, 0.45), float3(-0.45, 0.45, 0.45), float3(0.45, -0.45, 0.45), float3(-0.45, -0.45, 0.45),
    float3(0.45, 0.45, -0.45), float3(-0.45, 0.45, -0.45), float3(0.45, -0.45, -0.45), float3(-0.45, -0.45, -0.45)
};

float SaturaBlocks(float3 from, float3 to, float3 boxCenter, float3 boxExtent)
{
    float3 d = to - from;
    d = lerp(d, 0.000001, step(abs(d), 0.000001));
    float3 t1 = (boxCenter - boxExtent - from) / d;
    float3 t2 = (boxCenter + boxExtent - from) / d;
    float3 lo = min(t1, t2);
    float3 hi = max(t1, t2);
    float enter = max(max(lo.x, lo.y), lo.z);
    float leave = min(min(hi.x, hi.y), hi.z);
    return leave >= max(enter, 0.0) && leave < 1.0 ? 1.0 : 0.0;
}

float SaturaHidden(float4x4 worldToObject, float3 boxCenter, float3 boxExtent, float3 focusCenter, float4 focusExtent, float3 camera, float3 forward, bool perspective)
{
    if (focusExtent.w < 0.5) return 0.0;
    float3 cameraOS = mul(worldToObject, float4(camera, 1.0)).xyz;
    float blocked = 0.0;
    for (int k = 0; k < 15; k++)
    {
        float3 target = focusCenter + SaturaFocusSamples[k] * focusExtent.xyz;
        float3 from = perspective ? cameraOS : mul(worldToObject, float4(target - forward * 1000.0, 1.0)).xyz;
        blocked += SaturaBlocks(from, mul(worldToObject, float4(target, 1.0)).xyz, boxCenter, boxExtent);
    }
    return smoothstep(0.0, 0.34, blocked / 15.0);
}

void SaturaSeeThrough(float2 pixel, float hidden)
{
    uint2 p = uint2(pixel) % 4;
    clip(1.0 - hidden - SaturaBayer[p.y * 4 + p.x]);
}

float SaturaGridLine(float2 g)
{
    float2 w = max(fwidth(g), 0.00001);
    float2 l = saturate(1.5 - abs(frac(g - 0.5) - 0.5) / w);
    return max(l.x, l.y) * saturate(1.0 - max(w.x, w.y) * 3.0);
}

float3 SaturaGrid(float3 color, float3 position, float3 normal, float cell, float lines)
{
    float3 n = abs(normal);
    float2 uv = n.y >= n.x && n.y >= n.z ? position.xz : (n.x >= n.z ? position.zy : position.xy);
    float2 g = uv / max(cell, 0.0001);
    float mark = max(SaturaGridLine(g), SaturaGridLine(g * 5.0) * 0.35);
    float luma = dot(color, float3(0.299, 0.587, 0.114));
    float3 ink = luma > 0.25 ? color * 0.55 : color + 0.22;
    return lerp(color, ink, mark * lines);
}

#endif
