import { FLOATING_WORKSPACE_ID } from '@shared/floating'
import { useAppStore } from '../store'
import { defineHandle } from './registry'
import { closeFloating, openFloating, setFloatingPanel, toggleFloating, useFloatingSpace } from '../lib/floating-space/store'
import { startPreset } from '../lib/floating-space/launch'
import { focusedPanePtyId, IS_MAC } from '../lib/shortcuts/shortcuts'
import { getTerminalInstance } from '../lib/terminal/terminal-registry'

function floatingState(): Record<string, unknown> {
  const s = useAppStore.getState()
  const f = useFloatingSpace.getState()
  const tabs = s.tabsByWorkspace[FLOATING_WORKSPACE_ID] ?? []
  const group = s.groupsByWorkspace[FLOATING_WORKSPACE_ID]?.find((g) => g.id === s.activeGroupIdByWorkspace[FLOATING_WORKSPACE_ID])
  const worktrees = s.worktreesByWorkspace[FLOATING_WORKSPACE_ID] ?? []
  const rect = document.querySelector('[data-floating-space]')?.getBoundingClientRect()
  const session = s.buildWindowSession({ terminalSnapshots: false })
  const sessionWorkspaces = session.workspace.workspaces.map((w) => w.id)
  return {
    open: f.panel.open,
    home: f.home || tabs.length === 0,
    view: f.view.kind,
    maximized: f.panel.maximized,
    saved: { x: f.panel.x, y: f.panel.y, width: f.panel.width, height: f.panel.height },
    shown: rect ? { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) } : null,
    tabs: tabs.map((t) => ({
      label: t.customLabel ?? t.label,
      agentId: t.agentId ?? null,
      ptyId: t.ptyId,
      active: group?.activeTabId === t.id,
      folder: worktrees.find((w) => w.id === t.worktreeId)?.path ?? '',
      exited: s.exitedPtyIds.includes(t.ptyId)
    })),
    unread: s.workspaceAlertByWorkspace[FLOATING_WORKSPACE_ID] ?? null,
    toggleMarker: document.querySelector('[data-floating-toggle]')?.getAttribute('data-floating-unread') ?? null,
    notice: f.notice,
    workspaces: s.workspaces.map((w) => ({ id: w.id, name: w.name })),
    inWorkspaceList: s.workspaces.some((w) => w.id === FLOATING_WORKSPACE_ID) || !!document.querySelector(`[data-workspace-id="${FLOATING_WORKSPACE_ID}"]`),
    sessionWorkspaces,
    inSessionWorkspaces: sessionWorkspaces.includes(FLOATING_WORKSPACE_ID),
    sessionFloatingTabs: (session.workspace.tabsByWorkspace[FLOATING_WORKSPACE_ID] ?? []).length
  }
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 120))

defineHandle({
  name: 'floating.panel',
  side: 'renderer',
  description:
    "Drives the Floating Space panel of this window and reads it back. op: state (read only), open, close, toggle, home (open on the shortcuts and schedules page), maximize, restore, bounds (moves and sizes it to x, y, width, height, kept like a drag). Returns open, home, view, maximized, the saved and shown bounds, its tabs (label, agent, pty, active, folder, exited), the unread marker, the window's workspaces, whether the floating workspace shows in the workspace list or in the window session's workspaces, and how many floating tabs the session keeps.",
  params: { op: 'state', x: 0, y: 0, width: 0, height: 0 },
  async run(p) {
    const op = String(p.op || 'state')
    if (op === 'open') openFloating()
    else if (op === 'close') closeFloating()
    else if (op === 'toggle') toggleFloating()
    else if (op === 'home') openFloating(true)
    else if (op === 'maximize' || op === 'restore') setFloatingPanel({ maximized: op === 'maximize' })
    else if (op === 'bounds') setFloatingPanel({ x: Number(p.x), y: Number(p.y), width: Number(p.width), height: Number(p.height), maximized: false })
    else if (op !== 'state') throw new Error(`Unknown op ${op}. Use state, open, close, toggle, home, maximize, restore or bounds.`)
    await tick()
    return floatingState()
  }
})

defineHandle({
  name: 'floating.run',
  side: 'renderer',
  description:
    'Starts a Floating Space shortcut in this window the way clicking it does: a new agent tab in the panel, in its folder, with its prompt given. id or label picks the shortcut (floating.shortcuts lists them). Waits until the prompt is given or the start fails. Returns the result (ptyId and tabId, or error) and the panel state.',
  params: { id: '', label: '' },
  async run(p) {
    const presets = useFloatingSpace.getState().data.presets
    const preset = presets.find((x) => x.id === String(p.id) || (!!p.label && x.label === String(p.label)))
    if (!preset) throw new Error(`No shortcut ${String(p.id || p.label)}. There are: ${presets.map((x) => x.label).join(', ') || 'none'}.`)
    const result = await startPreset(preset)
    return { result, state: floatingState() }
  }
})

defineHandle({
  name: 'floating.press',
  side: 'renderer',
  description:
    "Presses a key chord in this window the way the keyboard does, to check app shortcuts. focus: terminal first focuses the window's focused terminal tab (so the keys start in the terminal), '' leaves focus where it is. chord is like mod+shift+e (mod is Cmd on macOS, Ctrl elsewhere; ctrl, alt, shift). Returns which element got the keydown, whether an app shortcut took it (prevented) and the panel state.",
  params: { chord: 'mod+shift+e', focus: 'terminal' },
  async run(p) {
    if (String(p.focus) === 'terminal') {
      const ptyId = focusedPanePtyId(useAppStore.getState())
      const term = ptyId ? getTerminalInstance(ptyId) : undefined
      if (!term) throw new Error('This window has no focused terminal tab. Open one first, for example with layout.open kind terminal.')
      term.focus()
    }
    const parts = String(p.chord || '').toLowerCase().split('+').filter(Boolean)
    const key = parts[parts.length - 1] ?? ''
    if (!key) throw new Error('Pass chord, like mod+shift+e.')
    const has = (t: string): boolean => parts.slice(0, -1).includes(t)
    const target = document.activeElement ?? document.body
    const ev = new KeyboardEvent('keydown', {
      key: has('shift') && key.length === 1 ? key.toUpperCase() : key,
      code: /^[a-z]$/.test(key) ? `Key${key.toUpperCase()}` : /^[0-9]$/.test(key) ? `Digit${key}` : '',
      metaKey: IS_MAC && has('mod'),
      ctrlKey: (!IS_MAC && has('mod')) || has('ctrl'),
      altKey: has('alt'),
      shiftKey: has('shift'),
      bubbles: true,
      cancelable: true
    })
    const delivered = target.dispatchEvent(ev)
    await tick()
    const el = target as HTMLElement
    return {
      target: `${el.tagName.toLowerCase()}${el.className ? `.${String(el.className).split(/\s+/).slice(0, 2).join('.')}` : ''}`,
      inTerminal: !!el.closest?.('.xterm'),
      prevented: !delivered,
      state: floatingState()
    }
  }
})
