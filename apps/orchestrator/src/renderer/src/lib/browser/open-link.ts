import { useSyncExternalStore } from 'react'
import type { TerminalLinkTarget } from '@shared/types'
import { debugLog } from '@shared/debug-log'
import { useAppStore } from '../../store'

export const BROWSER_TAB_LABEL = 'Browser'

export interface LinkChoice {
  url: string
  ptyId?: string
  x: number
  y: number
}

let choice: LinkChoice | null = null
const subs = new Set<() => void>()

function setChoice(next: LinkChoice | null): void {
  choice = next
  for (const s of [...subs]) s()
}

export function useLinkChoice(): LinkChoice | null {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb)
      return () => subs.delete(cb)
    },
    () => choice
  )
}

export function dismissLinkChoice(): void {
  setChoice(null)
}

export function isWebUrl(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

export function terminalLinkTarget(): TerminalLinkTarget {
  return useAppStore.getState().settings?.terminalLinks ?? 'ask'
}

export function openInSystemBrowser(url: string): void {
  debugLog(`[browser] ${url.slice(0, 200)} opens in the system browser`)
  void window.api.shell.openExternal(url).catch(() => {})
}

export function openInBrowserTab(url: string, ptyId?: string): boolean {
  const s = useAppStore.getState()
  let workspaceId: string | null = null
  let worktreeId = ''
  let groupId: string | null = null
  if (ptyId) {
    for (const [ws, tabs] of Object.entries(s.tabsByWorkspace)) {
      const t = tabs.find((x) => x.ptyId === ptyId)
      if (!t) continue
      workspaceId = ws
      worktreeId = t.worktreeId
      groupId = t.groupId
      break
    }
  }
  workspaceId ??= s.activeWorkspaceId
  if (!workspaceId) return false
  if (!worktreeId) worktreeId = s.worktreesByWorkspace[workspaceId]?.[0]?.id ?? ''
  if (s.activeWorkspaceId !== workspaceId) s.setActiveWorkspace(workspaceId)
  const st = useAppStore.getState()
  const full = st.fullscreenGroupIdByWorkspace[workspaceId]
  if (full) st.exitFullscreen(workspaceId)
  const groups = st.groupsByWorkspace[workspaceId] ?? []
  const browserGroup = (st.tabsByWorkspace[workspaceId] ?? []).find((t) => t.contentType === 'browser' && groups.some((g) => g.id === t.groupId))?.groupId
  const opts = { label: BROWSER_TAB_LABEL, contentType: 'browser' as const, url }
  const tab = browserGroup
    ? st.createTab(workspaceId, worktreeId, { ...opts, groupId: browserGroup })
    : st.openTabBeside(workspaceId, groupId ?? st.activeGroupIdByWorkspace[workspaceId] ?? st.ensureWorkbench(workspaceId), worktreeId, opts)
  useAppStore.getState().activateTab(tab.id)
  debugLog(`[browser] ${url.slice(0, 200)} opens in a Satura Space tab ${tab.id}`)
  return true
}

export function openTerminalWebLink(url: string, event: MouseEvent, ptyId?: string): void {
  const target = terminalLinkTarget()
  if (target === 'browser') return openInSystemBrowser(url)
  if (target === 'app') {
    if (!openInBrowserTab(url, ptyId)) openInSystemBrowser(url)
    return
  }
  debugLog(`[browser] asking where to open ${url.slice(0, 200)}`)
  setChoice({ url, ptyId, x: event.clientX, y: event.clientY })
}
