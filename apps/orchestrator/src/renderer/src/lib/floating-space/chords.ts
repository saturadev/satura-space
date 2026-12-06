import { FLOATING_TOGGLE_CHORD, type FloatingPreset } from '@shared/floating'
import { IS_MAC, SHORTCUT_SECTIONS } from '../shortcuts/shortcuts'
import { chordKey } from '../shortcuts/chord-key'

const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Alt', 'Shift', 'CapsLock', 'Fn', 'Hyper', 'Super', 'OS', 'AltGraph'])
const ORDER = ['mod', 'ctrl', 'alt', 'shift']
const TOKEN_ALIAS: Record<string, string> = { '⌃': 'ctrl', '−': '-' }
const RESERVED: Record<string, string> = IS_MAC
  ? { 'mod+q': 'Quit the app', 'mod+w': 'Close the window', 'mod+h': 'Hide the app', 'mod+m': 'Minimize the window' }
  : { 'alt+f4': 'Close the window' }

export function chordOf(e: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null
  const mod = IS_MAC ? e.metaKey : e.ctrlKey
  const ctrl = IS_MAC && e.ctrlKey
  if (!mod && !ctrl && !e.altKey) return null
  const key = chordKey(e)
  if (!key) return null
  return [mod && 'mod', ctrl && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', key].filter(Boolean).join('+')
}

export function chordParts(chord: string): string[] {
  return chord.split('+').map((t) => {
    if (t === 'mod') return IS_MAC ? '⌘' : 'Ctrl'
    if (t === 'ctrl') return '⌃'
    if (t === 'alt') return IS_MAC ? '⌥' : 'Alt'
    if (t === 'shift') return IS_MAC ? '⇧' : 'Shift'
    return t.length === 1 ? t.toUpperCase() : t.charAt(0).toUpperCase() + t.slice(1)
  })
}

export function chordLabel(chord: string): string {
  return chordParts(chord).join(IS_MAC ? '' : '+')
}

function canonical(tokens: string[]): string | null {
  const norm = tokens.map((t) => (TOKEN_ALIAS[t] ?? t).toLowerCase())
  const mods = ORDER.filter((m) => norm.includes(m))
  const keys = norm.filter((t) => !ORDER.includes(t))
  if (keys.length !== 1 || !mods.some((m) => m !== 'shift')) return null
  return [...mods, keys[0]].join('+')
}

let taken: Map<string, string> | null = null

function appChords(): Map<string, string> {
  if (taken) return taken
  taken = new Map(Object.entries(RESERVED))
  for (const section of SHORTCUT_SECTIONS)
    for (const row of section.rows)
      for (const combo of row.combos) {
        const c = canonical(combo)
        if (c && !taken.has(c)) taken.set(c, `${section.title}: ${row.action}`)
      }
  return taken
}

export function chordConflict(chord: string, presets: FloatingPreset[], selfId: string | null): string | null {
  if (chord === FLOATING_TOGGLE_CHORD) return 'Opens and closes the Floating Space'
  const app = appChords().get(chord)
  if (app) return app
  const other = presets.find((p) => p.chord === chord && p.id !== selfId)
  return other ? `Shortcut “${other.label}”` : null
}
