Shader "Satura Space/Prototype"
{
    Properties
    {
        _Color ("Color", Color) = (0.62, 0.64, 0.68, 1)
        _Cell ("Grid Cell", Float) = 0.5
        _Lines ("Grid Lines", Range(0, 1)) = 0.3
        _SeeThrough ("See Through", Range(0, 1)) = 1
        [HideInInspector] _BoxCenter ("Box Center", Vector) = (0, 0, 0, 0)
        [HideInInspector] _BoxExtent ("Box Extent", Vector) = (0.5, 0.5, 0.5, 0)
        [HideInInspector] _FocusCenter ("Focus Center", Vector) = (0, 0, 0, 0)
        [HideInInspector] _FocusExtent ("Focus Extent", Vector) = (0, 0, 0, 0)
    }

    SubShader
    {
        PackageRequirements
        {
            "com.unity.render-pipelines.universal"
        }

        Tags { "RenderPipeline" = "UniversalPipeline" "RenderType" = "Opaque" "Queue" = "Geometry" }

        Pass
        {
            Name "Forward"
            Tags { "LightMode" = "UniversalForward" }

            HLSLPROGRAM
            #pragma vertex SaturaVertex
            #pragma fragment Fragment
            #pragma multi_compile _ _MAIN_LIGHT_SHADOWS _MAIN_LIGHT_SHADOWS_CASCADE _MAIN_LIGHT_SHADOWS_SCREEN
            #pragma multi_compile_fragment _ _SHADOWS_SOFT
            #pragma multi_compile_fog
            #pragma multi_compile_instancing
            #include "SaturaPrototypeUrp.hlsl"
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Lighting.hlsl"

            half4 Fragment(SaturaVaryings input) : SV_Target
            {
                UNITY_SETUP_INSTANCE_ID(input);
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(input);
                SaturaSeeThrough(input.positionCS.xy, input.hidden);
                float3 normal = normalize(input.normalWS);
                float3 albedo = SaturaGrid(_Color.rgb, input.positionWS, normal, _Cell, _Lines);
                Light light = GetMainLight(TransformWorldToShadowCoord(input.positionWS));
                float3 direct = light.color * (saturate(dot(normal, light.direction)) * light.shadowAttenuation);
                float3 lit = albedo * (SampleSH(normal) + direct);
                return half4(MixFog(lit, input.fog), 1.0);
            }
            ENDHLSL
        }

        Pass
        {
            Name "ShadowCaster"
            Tags { "LightMode" = "ShadowCaster" }

            ZWrite On
            ZTest LEqual
            ColorMask 0

            HLSLPROGRAM
            #pragma vertex Vertex
            #pragma fragment Fragment
            #pragma multi_compile_vertex _ _CASTING_PUNCTUAL_LIGHT_SHADOW
            #pragma multi_compile_instancing
            #include "SaturaPrototypeUrp.hlsl"
            #include "Packages/com.unity.render-pipelines.universal/ShaderLibrary/Shadows.hlsl"

            float3 _LightDirection;
            float3 _LightPosition;

            SaturaVaryings Vertex(SaturaAttributes input)
            {
                SaturaVaryings output = (SaturaVaryings)0;
                UNITY_SETUP_INSTANCE_ID(input);
                UNITY_TRANSFER_INSTANCE_ID(input, output);
                float3 positionWS = TransformObjectToWorld(input.positionOS.xyz);
                float3 normalWS = TransformObjectToWorldNormal(input.normalOS);
            #if _CASTING_PUNCTUAL_LIGHT_SHADOW
                float3 lightDirection = normalize(_LightPosition - positionWS);
            #else
                float3 lightDirection = _LightDirection;
            #endif
                output.positionCS = ApplyShadowClamping(TransformWorldToHClip(ApplyShadowBias(positionWS, normalWS, lightDirection)));
                return output;
            }

            half4 Fragment(SaturaVaryings input) : SV_Target
            {
                return 0;
            }
            ENDHLSL
        }

        Pass
        {
            Name "DepthOnly"
            Tags { "LightMode" = "DepthOnly" }

            ZWrite On
            ColorMask R

            HLSLPROGRAM
            #pragma vertex SaturaVertex
            #pragma fragment Fragment
            #pragma multi_compile_instancing
            #include "SaturaPrototypeUrp.hlsl"

            half4 Fragment(SaturaVaryings input) : SV_Target
            {
                UNITY_SETUP_INSTANCE_ID(input);
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(input);
                SaturaSeeThrough(input.positionCS.xy, input.hidden);
                return input.positionCS.z;
            }
            ENDHLSL
        }

        Pass
        {
            Name "DepthNormals"
            Tags { "LightMode" = "DepthNormals" }

            ZWrite On

            HLSLPROGRAM
            #pragma vertex SaturaVertex
            #pragma fragment Fragment
            #pragma multi_compile_instancing
            #include "SaturaPrototypeUrp.hlsl"

            half4 Fragment(SaturaVaryings input) : SV_Target
            {
                UNITY_SETUP_INSTANCE_ID(input);
                UNITY_SETUP_STEREO_EYE_INDEX_POST_VERTEX(input);
                SaturaSeeThrough(input.positionCS.xy, input.hidden);
                return half4(NormalizeNormalPerPixel(input.normalWS), 0.0);
            }
            ENDHLSL
        }
    }

    SubShader
    {
        Tags { "RenderType" = "Opaque" "Queue" = "Geometry" }

        Pass
        {
            Tags { "LightMode" = "ForwardBase" }

            CGPROGRAM
            #pragma vertex Vertex
            #pragma fragment Fragment
            #include "UnityCG.cginc"
            #include "UnityLightingCommon.cginc"
            #include "SaturaPrototype.hlsl"

            fixed4 _Color;
            float _Cell;
            fixed _Lines;
            fixed _SeeThrough;
            float4 _BoxCenter;
            float4 _BoxExtent;
            float4 _FocusCenter;
            float4 _FocusExtent;

            struct Varyings
            {
                float4 position : SV_POSITION;
                float3 world : TEXCOORD0;
                float3 normal : TEXCOORD1;
                float hidden : TEXCOORD2;
            };

            Varyings Vertex(appdata_base v)
            {
                Varyings o;
                float4 world = mul(unity_ObjectToWorld, float4(v.vertex.xyz, 1.0));
                o.position = mul(UNITY_MATRIX_VP, world);
                o.world = world.xyz;
                o.normal = UnityObjectToWorldNormal(v.normal);
                o.hidden = _SeeThrough * SaturaHidden(unity_WorldToObject, _BoxCenter.xyz, _BoxExtent.xyz, _FocusCenter.xyz, _FocusExtent, _WorldSpaceCameraPos, -UNITY_MATRIX_V[2].xyz, unity_OrthoParams.w < 0.5);
                return o;
            }

            fixed4 Fragment(Varyings i) : SV_Target
            {
                SaturaSeeThrough(i.position.xy, i.hidden);
                float3 normal = normalize(i.normal);
                float3 albedo = SaturaGrid(_Color.rgb, i.world, normal, _Cell, _Lines);
                float3 light = ShadeSH9(float4(normal, 1.0)) + _LightColor0.rgb * saturate(dot(normal, _WorldSpaceLightPos0.xyz));
                return fixed4(albedo * light, 1.0);
            }
            ENDCG
        }
    }

    Fallback "Diffuse"
}
