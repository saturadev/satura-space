using System;
using System.Collections.Generic;
using System.Runtime.CompilerServices;
using UnityEngine;

namespace HotReloadPrototype {
    public static class HotReloadFields {
        sealed class Box<T> { public T value; }

        static readonly ConditionalWeakTable<object, Dictionary<string, object>> instances = new ConditionalWeakTable<object, Dictionary<string, object>>();
        static readonly Dictionary<string, object> statics = new Dictionary<string, object>(StringComparer.Ordinal);
        static readonly Dictionary<string, Func<object>> inits = new Dictionary<string, Func<object>>(StringComparer.Ordinal);

        public static void SetInit(string key, Func<object> init) {
            if (init == null) inits.Remove(key);
            else inits[key] = init;
        }

        public static void Clear() {
            statics.Clear();
            inits.Clear();
        }

        public static T Get<T>(object owner, string key) => Slot<T>(owner, key).value;
        public static void Set<T>(object owner, T value, string key) => Slot<T>(owner, key).value = value;
        public static ref T Ref<T>(object owner, string key) => ref Slot<T>(owner, key).value;
        public static T GetStatic<T>(string key) => Slot<T>(null, key).value;
        public static void SetStatic<T>(T value, string key) => Slot<T>(null, key).value = value;
        public static ref T RefStatic<T>(string key) => ref Slot<T>(null, key).value;

        static Box<T> Slot<T>(object owner, string key) {
            var map = owner == null ? statics : instances.GetValue(owner, _ => new Dictionary<string, object>(StringComparer.Ordinal));
            if (map.TryGetValue(key, out var found) && found is Box<T> box) return box;
            box = new Box<T>();
            if (inits.TryGetValue(key, out var init)) {
                try { box.value = (T)init(); }
                catch (Exception e) { Debug.LogWarning($"[HotReload] the initializer of {key} threw, so it starts at its default value: {e.InnerException ?? e}"); }
            }
            map[key] = box;
            return box;
        }
    }
}
