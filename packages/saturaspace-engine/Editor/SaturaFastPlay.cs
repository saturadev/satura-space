using UnityEditor;
using UnityEngine;

[InitializeOnLoad]
internal static class SaturaFastPlay
{
    static bool _fresh;
    static bool _restore;
    static bool _wasEnabled;
    static EnterPlayModeOptions _wasOptions;

    static SaturaFastPlay()
    {
        if (!MCPTestBridge.IsOrchestratorManaged) return;
        _fresh = !EditorApplication.isPlayingOrWillChangePlaymode;
        EditorApplication.playModeStateChanged += OnPlayModeChanged;
    }

    static void OnPlayModeChanged(PlayModeStateChange state)
    {
        switch (state)
        {
            case PlayModeStateChange.ExitingEditMode:
                if (!_fresh || EditorSettings.enterPlayModeOptionsEnabled) return;
                _wasEnabled = EditorSettings.enterPlayModeOptionsEnabled;
                _wasOptions = EditorSettings.enterPlayModeOptions;
                EditorSettings.enterPlayModeOptionsEnabled = true;
                EditorSettings.enterPlayModeOptions = EnterPlayModeOptions.DisableDomainReload;
                _restore = true;
                Debug.Log("[Satura] Play without a domain reload: the scripts were just reloaded and nothing has played since");
                break;
            case PlayModeStateChange.EnteredPlayMode:
                _fresh = false;
                Restore();
                break;
            case PlayModeStateChange.EnteredEditMode:
                Restore();
                break;
        }
    }

    static void Restore()
    {
        if (!_restore) return;
        _restore = false;
        EditorSettings.enterPlayModeOptions = _wasOptions;
        EditorSettings.enterPlayModeOptionsEnabled = _wasEnabled;
    }
}
