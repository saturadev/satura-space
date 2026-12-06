import { buildAgentLaunchCommand, getAgentEntry } from '@shared/agent-catalog'
import { FLOATING_WORKSPACE_ID, type FloatingLaunch, type FloatingLaunchResult, type FloatingPreset } from '@shared/floating'
import type { AgentId } from '@shared/types'
import { useAppStore, type AppState } from '../../store'
import { setPendingCommand } from '../terminal/pending-commands'
import { openFloating, useFloatingSpace } from './store'

export function activeProject(s: AppState): string {
  const ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId)
  return ws?.worktreePath || ws?.folderPath || ''
}

export function floatingWorktreeOf(s: AppState, path: string): string | undefined {
  return path ? (s.worktreesByWorkspace[FLOATING_WORKSPACE_ID] ?? []).find((w) => w.path === path)?.id : undefined
}

export function ensureFloatingWorktree(path: string): string {
  const s = useAppStore.getState()
  return floatingWorktreeOf(s, path) ?? s.createWorktree(FLOATING_WORKSPACE_ID, path).id
}

export function launchableAgent(s: AppState, id: AgentId): boolean {
  return (s.detectedAgents ?? []).includes(id) && s.settings?.agents[id]?.enabled !== false
}

export async function launchFloating(req: FloatingLaunch): Promise<FloatingLaunchResult> {
  const s = useAppStore.getState()
  const entry = getAgentEntry(req.agentId)
  if (!entry?.promptArg) return { error: `${entry?.label ?? req.agentId} can't take a prompt. Pick Claude Code, Codex or Cursor.` }
  if (!launchableAgent(s, req.agentId)) return { error: `${entry.label} is not installed or is turned off. Turn it on in Settings.` }
  const folder = req.folder || activeProject(s)
  if (!folder) return { error: 'Open a project first, or pick a folder for this shortcut.' }
  const groupId = s.ensureWorkbench(FLOATING_WORKSPACE_ID)
  const worktreeId = ensureFloatingWorktree(folder)
  const before = useAppStore.getState().groupsByWorkspace[FLOATING_WORKSPACE_ID]?.find((g) => g.id === groupId)?.activeTabId ?? null
  const tab = useAppStore.getState().createTab(FLOATING_WORKSPACE_ID, worktreeId, { groupId, label: req.label, agentId: req.agentId })
  useAppStore.getState().setTabLabel(tab.id, req.label)
  if (req.background) {
    useAppStore.setState((st) => ({
      groupsByWorkspace: {
        ...st.groupsByWorkspace,
        [FLOATING_WORKSPACE_ID]: (st.groupsByWorkspace[FLOATING_WORKSPACE_ID] ?? []).map((g) => (g.id === groupId ? { ...g, activeTabId: before } : g))
      }
    }))
    if (!before) useFloatingSpace.setState({ home: true })
  } else openFloating(false)
  const config = { enabled: true, ...s.settings?.agents[req.agentId], ...(req.model ? { model: req.model } : {}), ...(req.effort ? { effort: req.effort } : {}) }
  setPendingCommand(tab.ptyId, buildAgentLaunchCommand(entry, config))
  console.info(`[floating] ${req.background ? 'schedule' : 'shortcut'} "${req.label}": ${entry.label} in ${folder}, pty=${tab.ptyId.slice(0, 8)}`)
  const r = await window.api.agentExec.tell(tab.ptyId, req.prompt, true).catch(() => 'gone' as const)
  if (r !== 'sent') return { error: `${entry.label} did not start in time, so it has no prompt yet. Its tab stays open: type the prompt there.` }
  console.info(`[floating] "${req.label}": prompt given, pty=${tab.ptyId.slice(0, 8)}`)
  return { ptyId: tab.ptyId, tabId: tab.id }
}

export async function startPreset(p: FloatingPreset): Promise<FloatingLaunchResult> {
  useFloatingSpace.setState({ pending: p.id, notice: null })
  const r = await launchFloating({ ...p, background: false })
  useFloatingSpace.setState({ pending: null, notice: 'error' in r ? `${p.label}: ${r.error}` : null })
  if ('error' in r) openFloating(true)
  return r
}

export function showFloatingTab(ptyId: string): boolean {
  const tab = (useAppStore.getState().tabsByWorkspace[FLOATING_WORKSPACE_ID] ?? []).find((t) => t.ptyId === ptyId)
  if (!tab) return false
  openFloating(false)
  useAppStore.getState().activateTab(tab.id)
  return true
}
