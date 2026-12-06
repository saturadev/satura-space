import { create } from 'zustand'
import type { FloatingData, FloatingPanel } from '@shared/floating'

export type FloatingView =
  | { kind: 'home' }
  | { kind: 'preset'; id: string | null; copy?: string }
  | { kind: 'job'; id: string | null }
  | { kind: 'history'; id: string }

interface FloatingSpaceState {
  data: FloatingData
  panel: FloatingPanel
  home: boolean
  view: FloatingView
  recording: boolean
  notice: string | null
  pending: string | null
}

export const FLOATING_MIN_WIDTH = 420
export const FLOATING_MIN_HEIGHT = 280

function defaultPanel(): FloatingPanel {
  const width = Math.min(720, Math.max(FLOATING_MIN_WIDTH, window.innerWidth - 48))
  const height = Math.min(480, Math.max(FLOATING_MIN_HEIGHT, window.innerHeight - 120))
  return { open: false, x: window.innerWidth - width - 24, y: window.innerHeight - height - 44, width, height, maximized: false }
}

export const useFloatingSpace = create<FloatingSpaceState>()(() => ({
  data: { presets: [], jobs: [], runs: [], panel: null, scratchpad: '' },
  panel: defaultPanel(),
  home: true,
  view: { kind: 'home' },
  recording: false,
  notice: null,
  pending: null
}))

export function setFloatingPanel(patch: Partial<FloatingPanel>): void {
  const panel = { ...useFloatingSpace.getState().panel, ...patch }
  useFloatingSpace.setState({ panel })
  window.api.floating.setPanel(panel)
}

export function openFloating(home?: boolean): void {
  if (home !== undefined) useFloatingSpace.setState({ home, ...(home ? {} : { view: { kind: 'home' } }) })
  if (useFloatingSpace.getState().panel.open) return
  setFloatingPanel({ open: true })
  console.info('[floating] panel opened')
}

export function closeFloating(): void {
  if (!useFloatingSpace.getState().panel.open) return
  setFloatingPanel({ open: false })
  console.info('[floating] panel closed')
}

export function toggleFloating(): void {
  if (useFloatingSpace.getState().panel.open) closeFloating()
  else openFloating()
}

export function setFloatingView(view: FloatingView): void {
  useFloatingSpace.setState({ view, home: true })
}

export function installFloatingData(): () => void {
  void window.api.floating.get().then((data) => {
    useFloatingSpace.setState((s) => ({ data, panel: data.panel ? { ...s.panel, ...data.panel } : s.panel }))
  })
  return window.api.floating.onChanged((data) => useFloatingSpace.setState({ data }))
}
