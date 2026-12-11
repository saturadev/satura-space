#ifndef SATURA_PROTOTYPE_URP_INCLUDED
#define SATURA_PROTOTYPE_URP_INCLUDED

#include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Core.hlsl"
#include "SaturaPrototype.hlsl"

CBUFFER_START(UnityPerMaterial)
half4 _Color;
float _Cell;
half _Lines;
half _SeeThrough;
float4 _BoxCenter;
float4 _BoxExtent;
float4 _FocusCenter;
float4 _FocusExtent;
CBUFFER_END

struct SaturaAttributes
{
    float4 positionOS : POSITION;
    float3 normalOS : NORMAL;
    UNITY_VERTEX_INPUT_INSTANCE_ID
};

struct SaturaVaryings
{
    float4 positionCS : SV_POSITION;
    float3 positionWS : TEXCOORD0;
    float3 normalWS : TEXCOORD1;
    float fog : TEXCOORD2;
    float hidden : TEXCOORD3;
    UNITY_VERTEX_INPUT_INSTANCE_ID
    UNITY_VERTEX_OUTPUT_STEREO
};

SaturaVaryings SaturaVertex(SaturaAttributes input)
{
    SaturaVaryings output = (SaturaVaryings)0;
    UNITY_SETUP_INSTANCE_ID(input);
    UNITY_TRANSFER_INSTANCE_ID(input, output);
    UNITY_INITIALIZE_VERTEX_OUTPUT_STEREO(output);
    output.positionWS = TransformObjectToWorld(input.positionOS.xyz);
    output.positionCS = TransformWorldToHClip(output.positionWS);
    output.normalWS = TransformObjectToWorldNormal(input.normalOS);
    output.fog = ComputeFogFactor(output.positionCS.z);
    output.hidden = _SeeThrough * SaturaHidden(GetWorldToObjectMatrix(), _BoxCenter.xyz, _BoxExtent.xyz, _FocusCenter.xyz, _FocusExtent, GetCameraPositionWS(), GetViewForwardDir(), IsPerspectiveProjection());
    return output;
}

#endif
