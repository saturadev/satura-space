import { useEffect } from 'react'
import { FLOATING_TOGGLE_CHORD } from '@shared/floating'
import { useAppStore } from '../../store'
import { useFilePickerStore } from '../file-picker/file-picker-store'
import { focusedPaneKind, focusedPanePtyId } from '../shortcuts/shortcuts'
import { isUnityPlaying } from '../shortcuts/pane-actions'
import { chordOf } from './chords'
import { startPreset } from './launch'
import { toggleFloating, useFloatingSpace } from './store'

function gameOwnsKeys(): boolean {
  const s = useAppStore.getState()
  const pane = focusedPaneKind(s)
  if (pane !== 'unity-instance-player' && pane !== 'unity-scratchpad') return false
  const ptyId = focusedPanePtyId(s)
  return !!ptyId && isUnityPlaying(ptyId)
}

export function useFloatingKeys(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.repeat || useFloatingSpace.getState().recording || useFilePickerStore.getState().request) return
      const chord = chordOf(e)
      if (!chord) return
      const inPanel = e.target instanceof Element && !!e.target.closest('[data-floating-space]')
      if (!inPanel && gameOwnsKeys()) return
      const preset = chord === FLOATING_TOGGLE_CHORD ? null : useFloatingSpace.getState().data.presets.find((p) => p.chord === chord)
      if (chord !== FLOATING_TOGGLE_CHORD && !preset) return
      e.preventDefault()
      e.stopImmediatePropagation()
      console.info(`[floating] keys ${chord}: ${preset ? `shortcut "${preset.label}"` : 'toggle'}`)
      if (preset) void startPreset(preset)
      else toggleFloating()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
}
