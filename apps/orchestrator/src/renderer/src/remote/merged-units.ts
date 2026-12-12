import { useEffect, useState } from 'react'
import type { Tab } from '@shared/types'
import type { AppState } from '../store'
import { shownTab } from '../lib/tab-tree'
import { currentPlan, flattenSegments, layoutSegments, terminalRoot, workspaceTerminals } from '../lib/terminal/report-groups'
import { useReportsByRoot, useWatchReportRoots } from '../lib/terminal/terminal-reports'

export interface TabUnit {
  head: Tab
  members: Tab[]
}

const picks = new Map<string, { desk: string; pick: string }>()
const listeners = new Set<() => void>()

function changed(): void {
  for (const l of listeners) l()
}

export function groupUnits(s: AppState, workspaceId: string, tabs: Tab[]): TabUnit[] {
  const ids = new Set(tabs.map((t) => t.id))
  const isHead = (id: string | null | undefined): boolean => !!id && ids.has(id) && tabs.some((o) => o.id === id && o.contentType === 'terminal')
  const plan = tabs.some((t) => isHead(t.attachedTo)) ? currentPlan(workspaceId) : null
  return tabs
    .filter((t) => !isHead(t.attachedTo))
    .map((head) => {
      const attached = plan && head.contentType === 'terminal' ? tabs.filter((t) => t.attachedTo === head.id) : []
      const segs = plan && attached.length ? flattenSegments(layoutSegments(head, attached, plan, s.viewerFileByTab)).map((v) => v.tab) : []
      return { head, members: [head, ...segs, ...attached.filter((t) => !segs.includes(t))] }
    })
}

export function unitOf(s: AppState, workspaceId: string, tab: Tab | undefined): TabUnit | null {
  if (!tab) return null
  const group = (s.groupsByWorkspace[workspaceId] ?? []).find((g) => g.id === tab.groupId)
  const all = s.tabsByWorkspace[workspaceId] ?? []
  const tabs = group ? group.tabOrder.map((id) => all.find((t) => t.id === id)).filter((t): t is Tab => !!t) : []
  const unit = groupUnits(s, workspaceId, tabs).find((u) => u.members.some((m) => m.id === tab.id))
  return unit && unit.members.length > 1 ? unit : null
}

export function phoneShownTab(s: AppState, workspaceId: string, desk: Tab | undefined): Tab | undefined {
  const unit = unitOf(s, workspaceId, desk)
  if (!unit || !desk) return desk
  const p = picks.get(unit.head.id)
  if (!p || p.desk !== desk.id) return desk
  return unit.members.find((m) => m.id === p.pick) ?? desk
}

export function pickInUnit(s: AppState, workspaceId: string, desk: Tab | undefined, tabId: string): boolean {
  const unit = unitOf(s, workspaceId, desk)
  if (!unit || !desk || !unit.members.some((m) => m.id === tabId)) return false
  if (tabId === desk.id) picks.delete(unit.head.id)
  else picks.set(unit.head.id, { desk: desk.id, pick: tabId })
  console.info(`[units] the phone shows ${tabId.slice(0, 8)} of the merged tab ${unit.head.id.slice(0, 8)}; the desktop keeps ${desk.id.slice(0, 8)}`)
  changed()
  return true
}

export function deskShownTab(s: AppState, workspaceId: string): Tab | undefined {
  const tabs = s.tabsByWorkspace[workspaceId] ?? []
  const groups = s.groupsByWorkspace[workspaceId] ?? []
  const group = groups.find((g) => g.id === s.activeGroupIdByWorkspace[workspaceId]) ?? groups[0]
  return group ? shownTab(group, tabs) : tabs[0]
}

export function clearPicks(): void {
  if (!picks.size) return
  picks.clear()
  changed()
}

export function usePickVersion(): number {
  const [v, setV] = useState(0)
  useEffect(() => {
    const l = (): void => setV((n) => n + 1)
    listeners.add(l)
    return () => {
      listeners.delete(l)
    }
  }, [])
  return v
}

export function agentRoots(s: AppState, workspaceId: string): string[] {
  return [...new Set(workspaceTerminals(s, workspaceId).filter((t) => t.claudeSessionId).map((t) => terminalRoot(s, workspaceId, t)).filter(Boolean))].sort()
}

export function useAgentReports(roots: string[]): unknown {
  useWatchReportRoots(roots)
  return useReportsByRoot((s) => s.byRoot)
}
