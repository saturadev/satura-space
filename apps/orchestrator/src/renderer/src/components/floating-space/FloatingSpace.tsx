import { memo, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { House, Maximize2, Minimize2, X } from 'lucide-react'
import { FLOATING_WORKSPACE_ID } from '@shared/floating'
import type { FloatingPanel } from '@shared/floating'
import { useAppStore } from '../../store'
import { TabGroupSplitLayout } from '../workbench/TabGroupSplitLayout'
import { TerminalSessionLayer } from '../workbench/TerminalSessionLayer'
import { iconButtonClass } from '../workspace/WorkspaceList'
import { getTerminalInstance } from '../../lib/terminal/terminal-registry'
import { focusedPanePtyId } from '../../lib/shortcuts/shortcuts'
import { FLOATING_MIN_HEIGHT, FLOATING_MIN_WIDTH, closeFloating, installFloatingData, setFloatingPanel, useFloatingSpace } from '../../lib/floating-space/store'
import { activeProject, ensureFloatingWorktree } from '../../lib/floating-space/launch'
import { useFloatingKeys } from '../../lib/floating-space/use-floating-keys'
import { FloatingHome } from './FloatingHome'

const EDGE = 8
const TOP = 44
const BOTTOM = 36
const NO_EDGES = { top: false, left: false, right: false }

type Bounds = Pick<FloatingPanel, 'x' | 'y' | 'width' | 'height'>
type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

const HANDLES: [Edge, string][] = [
  ['n', 'left-3 right-3 top-0 h-1.5 cursor-ns-resize'],
  ['s', 'left-3 right-3 bottom-0 h-1.5 cursor-ns-resize'],
  ['w', 'bottom-3 left-0 top-3 w-1.5 cursor-ew-resize'],
  ['e', 'bottom-3 right-0 top-3 w-1.5 cursor-ew-resize'],
  ['nw', 'left-0 top-0 h-3 w-3 cursor-nwse-resize'],
  ['ne', 'right-0 top-0 h-3 w-3 cursor-nesw-resize'],
  ['sw', 'bottom-0 left-0 h-3 w-3 cursor-nesw-resize'],
  ['se', 'bottom-0 right-0 h-3 w-3 cursor-nwse-resize']
]

function clampBounds(b: Bounds, vw: number, vh: number): Bounds {
  const width = Math.max(FLOATING_MIN_WIDTH, Math.min(b.width, vw - 2 * EDGE))
  const height = Math.max(FLOATING_MIN_HEIGHT, Math.min(b.height, vh - TOP - BOTTOM))
  const x = Math.max(EDGE, Math.min(b.x, vw - width - EDGE))
  const y = Math.max(TOP, Math.min(b.y, vh - BOTTOM - height))
  return { x, y, width, height }
}

function useViewport(): { vw: number; vh: number } {
  const [size, setSize] = useState({ vw: window.innerWidth, vh: window.innerHeight })
  useEffect(() => {
    const onResize = (): void => setSize({ vw: window.innerWidth, vh: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return size
}

export function FloatingSpace({ hidden }: { hidden: boolean }) {
  const open = useFloatingSpace((s) => s.panel.open)
  const home = useFloatingSpace((s) => s.home)
  const alert = useAppStore((s) => s.workspaceAlertByWorkspace[FLOATING_WORKSPACE_ID])
  const project = useAppStore(activeProject)
  const shown = open && !hidden
  useFloatingKeys()
  useEffect(() => installFloatingData(), [])
  useEffect(() => {
    useAppStore.getState().ensureWorkbench(FLOATING_WORKSPACE_ID)
  }, [])
  useEffect(() => {
    if (open && project) ensureFloatingWorktree(project)
  }, [open, project])
  useEffect(() => {
    if (open && alert) useAppStore.getState().clearWorkspaceAlert(FLOATING_WORKSPACE_ID)
  }, [open, alert])
  return (
    <>
      <TerminalSessionLayer workspaceIds={[FLOATING_WORKSPACE_ID]} activeWorkspaceId={shown && !home ? FLOATING_WORKSPACE_ID : null} />
      {shown && <FloatingPanelView />}
    </>
  )
}

function FloatingPanelView() {
  const panel = useFloatingSpace((s) => s.panel)
  const home = useFloatingSpace((s) => s.home)
  const { vw, vh } = useViewport()
  const [preview, setPreview] = useState<Bounds | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const bounds = clampBounds(preview ?? panel, vw, vh)

  useEffect(() => {
    const root = rootRef.current
    return () => {
      if (!root?.contains(document.activeElement)) return
      const ptyId = focusedPanePtyId(useAppStore.getState())
      if (ptyId) requestAnimationFrame(() => getTerminalInstance(ptyId)?.focus())
    }
  }, [])

  const track = (e: ReactPointerEvent<HTMLElement>, next: (dx: number, dy: number) => Bounds): void => {
    if (e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget
    const id = e.pointerId
    const sx = e.clientX
    const sy = e.clientY
    let last: Bounds | null = null
    el.setPointerCapture(id)
    const move = (m: PointerEvent): void => {
      last = clampBounds(next(m.clientX - sx, m.clientY - sy), window.innerWidth, window.innerHeight)
      setPreview(last)
    }
    const end = (): void => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', end)
      el.removeEventListener('pointercancel', end)
      if (last) setFloatingPanel(last)
      setPreview(null)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', end)
    el.addEventListener('pointercancel', end)
  }

  const onTitleDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (panel.maximized || (e.target as Element).closest('button')) return
    const start = bounds
    track(e, (dx, dy) => ({ ...start, x: start.x + dx, y: start.y + dy }))
  }

  const onEdgeDown = (edge: Edge) => (e: ReactPointerEvent<HTMLDivElement>): void => {
    e.stopPropagation()
    const s = bounds
    track(e, (dx, dy) => {
      let { x, y, width, height } = s
      if (edge.includes('e')) width = s.width + dx
      if (edge.includes('s')) height = s.height + dy
      if (edge.includes('w')) {
        width = Math.max(FLOATING_MIN_WIDTH, s.width - dx)
        x = s.x + s.width - width
      }
      if (edge.includes('n')) {
        height = Math.max(FLOATING_MIN_HEIGHT, s.height - dy)
        y = s.y + s.height - height
      }
      return { x, y, width, height }
    })
  }

  const toggleMax = (): void => setFloatingPanel({ maximized: !panel.maximized })
  const style = panel.maximized
    ? { left: EDGE, top: TOP, right: EDGE, bottom: BOTTOM }
    : { left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height }

  return (
    <div
      ref={rootRef}
      className="surface-overlay fixed z-[45] flex flex-col overflow-hidden rounded-lg bg-canvas [-webkit-app-region:no-drag]"
      style={style}
      role="region"
      aria-label="Floating Space"
      data-floating-space
      data-floating-maximized={panel.maximized ? '' : undefined}
    >
      <div
        className={`flex h-8 shrink-0 select-none items-center gap-1 px-1.5 shadow-[inset_0_-1px_0_rgb(255_255_255/0.06)] ${preview ? 'cursor-grabbing' : panel.maximized ? '' : 'cursor-grab'}`}
        onPointerDown={onTitleDown}
        onDoubleClick={(e) => {
          if (!(e.target as Element).closest('button')) toggleMax()
        }}
        data-floating-titlebar
      >
        <button
          onClick={() => useFloatingSpace.setState({ home: !home || !hasFloatingTabs(), view: { kind: 'home' } })}
          title="Shortcuts and schedules"
          aria-label="Floating Space home"
          aria-pressed={home}
          className={`${iconButtonClass} ${home ? 'bg-white/[0.07] text-ink' : ''}`}
          data-floating-home-button
        >
          <House size={14} strokeWidth={1.5} />
        </button>
        <span className="min-w-0 flex-1 truncate px-1 text-xs font-medium text-ink-2">Floating Space</span>
        <button onClick={toggleMax} title={panel.maximized ? 'Restore size' : 'Maximize'} aria-label={panel.maximized ? 'Restore size' : 'Maximize'} className={iconButtonClass}>
          {panel.maximized ? <Minimize2 size={13} strokeWidth={1.5} /> : <Maximize2 size={13} strokeWidth={1.5} />}
        </button>
        <button onClick={closeFloating} title="Hide the Floating Space" aria-label="Hide the Floating Space" className={iconButtonClass}>
          <X size={14} strokeWidth={1.5} />
        </button>
      </div>
      <FloatingBody />
      {!panel.maximized &&
        HANDLES.map(([edge, cls]) => <div key={edge} aria-hidden className={`absolute z-40 ${cls}`} onPointerDown={onEdgeDown(edge)} />)}
    </div>
  )
}

function hasFloatingTabs(): boolean {
  return (useAppStore.getState().tabsByWorkspace[FLOATING_WORKSPACE_ID]?.length ?? 0) > 0
}

const FloatingBody = memo(function FloatingBody() {
  const home = useFloatingSpace((s) => s.home)
  const hasTabs = useAppStore((s) => (s.tabsByWorkspace[FLOATING_WORKSPACE_ID]?.length ?? 0) > 0)
  const activeTabId = useAppStore((s) => s.groupsByWorkspace[FLOATING_WORKSPACE_ID]?.find((g) => g.id === s.activeGroupIdByWorkspace[FLOATING_WORKSPACE_ID])?.activeTabId ?? null)
  const seen = useRef(activeTabId)
  useEffect(() => {
    if (activeTabId && activeTabId !== seen.current) useFloatingSpace.setState({ home: false, view: { kind: 'home' } })
    seen.current = activeTabId
  }, [activeTabId])
  return (
    <div
      className="relative min-h-0 flex-1"
      onPointerDownCapture={(e) => {
        if (home && (e.target as Element).closest('[data-tabbar-tab]')) useFloatingSpace.setState({ home: false })
      }}
    >
      <TabGroupSplitLayout workspaceId={FLOATING_WORKSPACE_ID} edges={NO_EDGES} />
      {(home || !hasTabs) && (
        <div className={`absolute inset-x-0 bottom-0 z-30 bg-canvas ${hasTabs ? 'top-[38px]' : 'top-0'}`}>
          <FloatingHome />
        </div>
      )}
    </div>
  )
})
