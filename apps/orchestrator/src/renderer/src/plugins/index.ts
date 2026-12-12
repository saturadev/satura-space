import { useEffect, useState } from 'react'
import type { AgentActivity, AgentMedia, SubagentRun } from '@shared/api'
import { mediaUrlForPath } from '@shared/media-url'
import { mediaLoader } from '../lib/media-loader'
import { useAppStore } from '../store'
import { openClaudeSessionTab, pickTargetFor } from '../lib/claude-sessions/launch-restore'
import { agentRunStatusFor } from '../lib/agent-status'
import { handleExternalOpenFile } from '../lib/editor/open-file'
import { resolvePath, revealFolder } from '../lib/editor/open-path'
import { defineHandle, workspaceByPath } from '../handles/registry'
import { debugLog } from '@shared/debug-log'
import { remoteLink } from '../lib/remote-link'
import { deskShownTab, pickInUnit } from '../remote/merged-units'
import { projectPluginKey } from '@shared/project-plugins'
import type { AgentCardRow, PanelDef, PluginManifest, RendererPlugin, RendererPluginSetup } from './api'

export interface PluginPanel extends PanelDef {
  key: string
  plugin: string
}

const manifests = import.meta.glob<PluginManifest>('../../../../../../plugins/*/plugin.json', { eager: true, import: 'default' })
const setups = import.meta.glob<RendererPluginSetup>('../../../../../../plugins/*/renderer.tsx', { eager: true, import: 'default' })

const panels = new Map<string, PluginPanel>()

function folderOf(key: string): string {
  return key.split('/').slice(-2)[0]
}

function comparable(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export function panelKey(plugin: string, id: string): string {
  return id === plugin ? plugin : `${plugin}.${id}`
}

export function pluginPanels(): PluginPanel[] {
  return [...panels.values()].filter((p) => !p.hidden)
}

export function pluginPanel(key: string | null | undefined): PluginPanel | null {
  return (key && panels.get(key)) || null
}

const mediaBySession = new Map<string, AgentMedia[]>()

type CardRows = (agent: { ptyId: string | null; session: string | null }, projectRoot: string) => Promise<AgentCardRow[]>
const cardRows: CardRows[] = []

export async function agentCardRows(agent: { ptyId: string | null; session: string | null }, roots: string[]): Promise<AgentCardRow[]> {
  const asks = [...new Set(roots.filter(Boolean))].flatMap((root) => cardRows.map((fn) => fn(agent, root).catch(() => [] as AgentCardRow[])))
  const seen = new Set<string>()
  return (await Promise.all(asks)).flat().filter((r) => !seen.has(r.path) && !!seen.add(r.path))
}

function agentTab(s: ReturnType<typeof useAppStore.getState>, ptyId?: string | null, session?: string | null) {
  const terms = Object.values(s.tabsByWorkspace).flat().filter((t) => t.contentType === 'terminal')
  return (ptyId ? terms.find((t) => t.ptyId === ptyId) : undefined) ?? (session ? terms.find((t) => t.claudeSessionId === session) : undefined) ?? null
}

function projectOf(s: ReturnType<typeof useAppStore.getState>, worktreeId: string): string | null {
  for (const list of Object.values(s.worktreesByWorkspace)) {
    const w = list.find((x) => x.id === worktreeId)
    if (w?.path) return w.path
  }
  return null
}

const remembered = new Set<string>()

function settleLoosePanels(): void {
  const run = (): void => {
    const s = useAppStore.getState()
    for (const t of Object.values(s.tabsByWorkspace).flat()) {
      if (t.contentType !== 'plugin' || !t.plugin || t.attachedTo) continue
      const panel = panels.get(t.plugin)
      if (!panel?.looseAs) continue
      const key = panelKey(panel.plugin, panel.looseAs)
      const target = panels.get(key)
      if (!target || key === t.plugin) continue
      queueMicrotask(() => useAppStore.getState().setTabPlugin(t.id, key, target.title))
      debugLog(`[plugin] loose ${t.plugin} tab ${t.id} shown as ${key}`)
    }
  }
  useAppStore.subscribe((state, prev) => {
    if (state.tabsByWorkspace !== prev.tabsByWorkspace) run()
  })
  run()
}

function restorePluginSegments(): void {
  settleLoosePanels()
  window.api.pty.onPluginAttach(({ ptyId, plugin }) => {
    const key = panelKey(plugin, plugin)
    if (!panels.has(key)) return
    const s = useAppStore.getState()
    const tab = Object.values(s.tabsByWorkspace).flat().find((t) => t.contentType === 'terminal' && t.ptyId === ptyId)
    if (!tab) return
    s.attachPluginSegment(tab.id, key, panels.get(key)?.title ?? plugin, { activate: false })
    debugLog(`[plugin] ${key} attached to agent tab ${tab.id} as its skill started`)
  })
  useAppStore.subscribe((state, prev) => {
    if (state.tabsByWorkspace === prev.tabsByWorkspace || remoteLink()) return
    const now = Object.values(state.tabsByWorkspace).flat()
    const before = Object.values(prev.tabsByWorkspace).flat()
    const nowIds = new Set(now.map((t) => t.id))
    const beforeById = new Map(before.map((t) => [t.id, t] as const))
    for (const t of now) {
      if (t.contentType !== 'terminal' || !t.claudeSessionId) continue
      const project = projectOf(state, t.worktreeId)
      if (!project) continue
      for (const x of now) {
        if (x.attachedTo !== t.id || x.contentType !== 'plugin' || !x.plugin) continue
        const id = `${t.claudeSessionId}\n${x.plugin}`
        if (remembered.has(id)) continue
        remembered.add(id)
        window.api.plugins.setAgentPanel(project, t.claudeSessionId, x.plugin, true)
      }
    }
    for (const t of before) {
      if (t.contentType !== 'plugin' || !t.plugin || !t.attachedTo || nowIds.has(t.id) || !nowIds.has(t.attachedTo)) continue
      const owner = beforeById.get(t.attachedTo)
      const session = owner?.claudeSessionId
      const project = owner ? projectOf(prev, owner.worktreeId) : null
      if (!owner || !session || !project) continue
      const key = t.plugin
      setTimeout(() => {
        if (!Object.values(useAppStore.getState().tabsByWorkspace).some((list) => list.some((x) => x.id === owner.id))) return
        remembered.delete(`${session}\n${key}`)
        window.api.plugins.setAgentPanel(project, session, key, false)
        debugLog(`[plugin] ${key} closed on agent tab ${owner.id}, it stays closed for session ${session}`)
      }, 0)
    }
    for (const t of now) {
      if (t.contentType !== 'terminal' || !t.claudeSessionId) continue
      const old = beforeById.get(t.id)
      if (old && old.claudeSessionId === t.claudeSessionId) continue
      const project = projectOf(state, t.worktreeId)
      if (!project) continue
      const session = t.claudeSessionId
      void window.api.plugins.agentPanels(project, session).then((keys) => {
        for (const key of keys) {
          remembered.add(`${session}\n${key}`)
          if (!panels.has(key)) continue
          const s = useAppStore.getState()
          const tabs = Object.values(s.tabsByWorkspace).flat()
          if (tabs.find((x) => x.id === t.id)?.claudeSessionId !== session) return
          if (tabs.some((x) => x.attachedTo === t.id && x.contentType === 'plugin' && x.plugin === key)) continue
          s.attachPluginSegment(t.id, key, panels.get(key)?.title ?? key, { activate: false })
          debugLog(`[plugin] ${key} reopened with agent tab ${t.id} (session ${session})`)
        }
      })
    }
  })
}

export function openPluginPanel(key: string, projectRoot: string, title?: string): { tabId: string; reused: boolean } | null {
  const label = panels.get(key)?.title ?? title
  if (!label) return null
  const s = useAppStore.getState()
  const ws = workspaceByPath(s, projectRoot) ?? s.activeWorkspaceId
  if (!ws) return null
  const worktrees = s.worktreesByWorkspace[ws] ?? []
  const wt = worktrees.find((w) => comparable(w.path) === comparable(projectRoot)) ?? worktrees[0]
  if (!wt) return null
  if (s.activeWorkspaceId !== ws) s.setActiveWorkspace(ws)
  const existing = (s.tabsByWorkspace[ws] ?? []).find((t) => t.contentType === 'plugin' && t.plugin === key && t.worktreeId === wt.id)
  if (existing) {
    s.activateTab(existing.id)
    return { tabId: existing.id, reused: true }
  }
  const group = s.activeGroupIdByWorkspace[ws] ?? s.ensureWorkbench(ws)
  const full = s.fullscreenGroupIdByWorkspace[ws]
  if (full && full !== group) s.exitFullscreen(ws)
  const tab = useAppStore.getState().openTabBeside(ws, group, wt.id, { label, contentType: 'plugin', plugin: key })
  debugLog(`[plugin] opened ${key} for ${wt.path}`)
  return { tabId: tab.id, reused: false }
}

function pluginFor(name: string, manifest: PluginManifest): RendererPlugin {
  return {
    name,
    manifest,
    panel(def) {
      const key = panelKey(name, def.id)
      panels.set(key, { ...def, key, plugin: name })
    },
    handle(def) {
      defineHandle({ ...def, name: `${name}.${def.name}`, side: 'renderer', released: true })
    },
    async call<T>(handle: string, projectRoot: string, params: Record<string, unknown> = {}): Promise<T> {
      const r = await window.api.plugins.call(name, handle, projectRoot, params)
      if (!r.ok) throw new Error(r.error)
      return r.value as T
    },
    on<T>(event: string, cb: (data: T) => void) {
      return window.api.plugins.onEvent((plugin, ev, data) => {
        if (plugin === name && ev === event) cb(data as T)
      })
    },
    openPanel: (id, projectRoot) => openPluginPanel(panelKey(name, id), projectRoot),
    agentCardRows(rows) {
      cardRows.push(rows)
    },
    ownerOf: (tabId) => {
      const tabs = Object.values(useAppStore.getState().tabsByWorkspace).flat()
      const owner = tabs.find((t) => t.id === tabs.find((x) => x.id === tabId)?.attachedTo)
      return owner?.contentType === 'terminal' ? owner.ptyId : null
    },
    sessionOf: (tabId) => {
      const tabs = Object.values(useAppStore.getState().tabsByWorkspace).flat()
      const owner = tabs.find((t) => t.id === tabs.find((x) => x.id === tabId)?.attachedTo)
      return owner?.contentType === 'terminal' ? owner.claudeSessionId ?? null : null
    },
    agentAlive: (ptyId) => {
      if (!ptyId) return false
      const s = useAppStore.getState()
      return !!agentTab(s, ptyId, null) && !s.exitedPtyIds.includes(ptyId)
    },
    useAgentStatus: (ptyId, session) =>
      useAppStore((s) => {
        if (!ptyId && !session) return null
        const tab = agentTab(s, ptyId, session)
        if (!tab || s.exitedPtyIds.includes(tab.ptyId)) return 'gone'
        return agentRunStatusFor(tab, false, s.agentHookStatusByPty[tab.ptyId])
      }),
    useAgentActivity: (ptyId, session) => {
      const live = useAppStore((s) => {
        if (!ptyId && !session) return null
        const tab = agentTab(s, ptyId, session)
        return tab && !s.exitedPtyIds.includes(tab.ptyId) ? tab.ptyId : null
      })
      const [activity, setActivity] = useState<AgentActivity | null>(null)
      useEffect(() => {
        if (!live) {
          setActivity(null)
          return
        }
        let alive = true
        const tick = (): void => {
          void window.api.pty.agentActivity(live).then((a) => {
            if (alive) setActivity(a)
          })
        }
        tick()
        const t = setInterval(tick, 1000)
        return () => {
          alive = false
          clearInterval(t)
        }
      }, [live])
      return activity
    },
    useAgentLaunch: (agent, projectRoot) => {
      const tab = useAppStore((s) => agentTab(s, agent.ptyId, agent.session))
      const config = useAppStore((s) => (tab?.agentId ? s.settings?.agents[tab.agentId] : undefined))
      const session = tab?.claudeSessionId ?? agent.session ?? null
      const [seen, setSeen] = useState<{ model: string | null; effort: string | null }>({ model: null, effort: null })
      useEffect(() => {
        if (!session) return
        let alive = true
        const tick = (): void => {
          void window.api.pty.sessionLaunch(session, projectRoot).then((v) => {
            if (alive && v) setSeen((p) => (p.model === v.model && p.effort === v.effort ? p : v))
          })
        }
        tick()
        const t = setInterval(tick, 5000)
        return () => {
          alive = false
          clearInterval(t)
        }
      }, [session, projectRoot])
      return { model: seen.model ?? tab?.agentModel ?? config?.model ?? null, effort: seen.effort ?? tab?.agentEffort ?? config?.effort ?? null }
    },
    useAgentSubagents: (agent, projectRoot) => {
      const session = useAppStore((s) => agentTab(s, agent.ptyId, agent.session)?.claudeSessionId ?? agent.session ?? null)
      const [runs, setRuns] = useState<SubagentRun[]>([])
      useEffect(() => {
        if (!session) return
        let alive = true
        const tick = (): void => {
          void window.api.pty.sessionSubagents(session, projectRoot).then((r) => {
            if (alive) setRuns((p) => (JSON.stringify(p) === JSON.stringify(r) ? p : r))
          })
        }
        tick()
        const t = setInterval(tick, 5000)
        return () => {
          alive = false
          clearInterval(t)
        }
      }, [session, projectRoot])
      return session ? runs : []
    },
    useAgentMedia: (agent, projectRoot, active) => {
      const session = useAppStore((s) => agentTab(s, agent.ptyId, agent.session)?.claudeSessionId ?? agent.session ?? null)
      const [items, setItems] = useState<AgentMedia[] | null>(() => (session ? mediaBySession.get(session) ?? null : null))
      useEffect(() => {
        if (!session || !active) return
        let alive = true
        const known = mediaBySession.get(session)
        if (known) setItems(known)
        const tick = (): void => {
          void window.api.pty.sessionMedia(session, projectRoot).then((m) => {
            mediaBySession.set(session, m)
            if (alive) setItems(m)
          })
        }
        tick()
        const t = setInterval(tick, 3000)
        return () => {
          alive = false
          clearInterval(t)
        }
      }, [session, projectRoot, active])
      return session ? items : null
    },
    agentMediaSrc: async (agent, projectRoot, item) => {
      const phone = mediaLoader()
      if (item.path && phone) return phone.cached(item.path) ?? (item.kind === 'video' ? phone.stream?.(item.path) : null) ?? (await phone.load(item.path).catch(() => null))
      if (item.path) return mediaUrlForPath(item.path)
      const s = useAppStore.getState()
      const session = agentTab(s, agent.ptyId, agent.session)?.claudeSessionId ?? agent.session
      if (!session) return null
      await window.api.pty.sessionMedia(session, projectRoot)
      return window.api.pty.sessionMediaData(session, projectRoot, item.id)
    },
    openWithAgent: (file, projectRoot, agent) => {
      const s = useAppStore.getState()
      const tab = agentTab(s, agent.ptyId, agent.session)
      if (!tab || s.exitedPtyIds.includes(tab.ptyId)) return false
      const abs = /^(\/|[A-Za-z]:[\\/])/.test(file) ? file : `${projectRoot.replace(/[\\/]+$/, '')}/${file.replace(/^\.\//, '')}`
      const closed = tab.reportGroup?.closed ?? []
      const rest = closed.filter((f) => f.replace(/\\/g, '/') !== abs.replace(/\\/g, '/') && f.replace(/\\/g, '/') !== file.replace(/\\/g, '/'))
      if (rest.length !== closed.length) s.setReportGroup(tab.id, { closed: rest })
      const ws = Object.entries(s.tabsByWorkspace).find(([, list]) => list.some((t) => t.id === tab.id))?.[0]
      if (ws && s.activeWorkspaceId !== ws) s.setActiveWorkspace(ws)
      return !!useAppStore.getState().attachReportSegment(tab.id, abs, { activate: true })
    },
    useSessionExists: (session, projectRoot) => {
      const [exists, setExists] = useState<boolean | null>(null)
      useEffect(() => {
        if (!session) {
          setExists(false)
          return
        }
        let alive = true
        void window.api.pty.sessionExists(session, projectRoot).then((v) => {
          if (alive) setExists(v)
        })
        return () => {
          alive = false
        }
      }, [session, projectRoot])
      return exists
    },
    openDetached: (id, projectRoot, label) => {
      const key = panelKey(name, id)
      if (!panels.has(key)) return null
      const s = useAppStore.getState()
      const ws = workspaceByPath(s, projectRoot) ?? s.activeWorkspaceId
      if (!ws) return null
      const worktrees = s.worktreesByWorkspace[ws] ?? []
      const wt = worktrees.find((w) => comparable(w.path) === comparable(projectRoot)) ?? worktrees[0]
      if (!wt) return null
      if (s.activeWorkspaceId !== ws) s.setActiveWorkspace(ws)
      const group = s.activeGroupIdByWorkspace[ws] ?? s.ensureWorkbench(ws)
      return useAppStore.getState().openTabBeside(ws, group, wt.id, { label, contentType: 'plugin', plugin: key })?.id ?? null
    },
    hasProject: (projectRoot) => !!workspaceByPath(useAppStore.getState(), projectRoot),
    resumeAgent: (session, projectRoot) => {
      const s = useAppStore.getState()
      const ws = workspaceByPath(s, projectRoot) ?? s.activeWorkspaceId
      if (!ws || !session) return false
      const target = pickTargetFor(ws, projectRoot)
      return !!(target && openClaudeSessionTab(target, session))
    },
    focusAgent: (agent) => {
      const s = useAppStore.getState()
      const tab = agentTab(s, agent.ptyId, agent.session)
      if (!tab) return false
      const ws = Object.entries(s.tabsByWorkspace).find(([, list]) => list.some((t) => t.id === tab.id))?.[0]
      if (ws && remoteLink() && pickInUnit(s, ws, deskShownTab(s, ws), tab.id)) return true
      if (ws && s.activeWorkspaceId !== ws) s.setActiveWorkspace(ws)
      useAppStore.getState().activateTab(tab.id)
      return true
    },
    attachToAgent: (id, agent) => {
      const s = useAppStore.getState()
      const tab = agentTab(s, agent.ptyId, agent.session)
      if (!tab) return null
      const key = panelKey(name, id)
      return s.attachPluginSegment(tab.id, key, panels.get(key)?.title ?? id, { activate: true })
    },
    openFile: (file, projectRoot, owner) => {
      void resolvePath(file, [projectRoot]).then((hit) => {
        if (!hit) return
        if (hit.isDirectory) revealFolder(hit.path, projectRoot)
        else void handleExternalOpenFile({ file: hit.path, ptyId: owner || undefined, projectPath: projectRoot, source: 'link' })
      })
    },
    mediaUrl: (path) => mediaLoader()?.stream?.(path) ?? mediaUrlForPath(path),
    openExternal: (url) => {
      if (!/^https:\/\//.test(url)) return
      if (!remoteLink()) return void window.api.shell.openExternal(url)
      const win = window.open(url, '_blank')
      if (win) win.opener = null
      else console.warn(`[plugin] ${name}: the browser didn't open ${url}`)
    }
  }
}

defineHandle({
  name: 'plugins.open',
  side: 'renderer',
  released: true,
  description:
    "Opens a plugin's panel the way Plugins in the New session menu does: a built-in plugin (name: assets) or a project plugin from .sspace/plugins/<name>/ (title is its tab label). project is the folder, default the call's project. Reuses an open tab of that panel. Returns the panel key, the tab id and whether it was reused. satura_exec plugins.open() calls this after compiling the panel.",
  params: { name: '', project: '', title: '', owner: '' },
  run(p, ctx) {
    const name = String(p.name ?? '').trim()
    const project = String(p.project ?? '').trim() || ctx.projectRoot
    if (!name) throw new Error('Pass the plugin name.')
    const owner = String(p.owner ?? '').trim()
    const builtIn = (owner ? panels.get(panelKey(name, name)) : undefined) ?? [...panels.values()].find((x) => x.plugin === name)
    const key = builtIn && !p.title ? builtIn.key : projectPluginKey(name)
    if (owner && builtIn) {
      const s = useAppStore.getState()
      const ownerTab = Object.values(s.tabsByWorkspace).flat().find((t) => t.ptyId === owner && t.contentType === 'terminal')
      const had = ownerTab ? Object.values(s.tabsByWorkspace).flat().some((t) => t.attachedTo === ownerTab.id && t.contentType === 'plugin' && t.plugin === key) : false
      const tabId = ownerTab ? s.attachPluginSegment(ownerTab.id, key, builtIn.title, { activate: true }) : null
      if (tabId) {
        debugLog(`[plugin] ${key} attached to agent tab ${ownerTab!.id}`)
        return { key, tabId, reused: had, attachedTo: ownerTab!.id }
      }
    }
    if (!owner && builtIn) {
      const s = useAppStore.getState()
      const bound = Object.values(s.tabsByWorkspace).flat().filter((t) => t.contentType === 'plugin' && t.plugin === key && t.attachedTo).sort((a, b) => b.createdAt - a.createdAt)[0]
      if (bound) {
        s.activateTab(bound.id)
        return { key, tabId: bound.id, reused: true, attachedTo: bound.attachedTo }
      }
    }
    const opened = openPluginPanel(key, project, String(p.title ?? '').trim() || name)
    if (!opened) throw new Error(`No workspace has ${project || 'this project'} open, so there is nowhere to show the panel.`)
    return { key, ...opened }
  }
})

defineHandle({
  name: 'plugins.agents',
  side: 'renderer',
  description:
    "Lists the agent tabs of this window that have a Claude session: tab id, ptyId, session, project folder, workspace and whether it is the active one, the plugin tabs attached to it, and remembered, the plugin panels the project keeps for that session in .sspace/agent-panels.json, which reopen with the session when it is resumed in any window or app.",
  params: {},
  async run() {
    const s = useAppStore.getState()
    const agents = Object.entries(s.tabsByWorkspace).flatMap(([workspace, list]) =>
      list.flatMap((t) => (t.contentType === 'terminal' && t.claudeSessionId ? [{ workspace, list, t, session: t.claudeSessionId, project: projectOf(s, t.worktreeId) }] : []))
    )
    return Promise.all(
      agents.map(async ({ workspace, list, t, session, project }) => ({
        tab: t.id,
        ptyId: t.ptyId,
        session,
        project,
        workspace,
        activeWorkspace: workspace === s.activeWorkspaceId,
        attached: list.filter((x) => x.attachedTo === t.id && x.contentType === 'plugin').map((x) => ({ tab: x.id, plugin: x.plugin })),
        remembered: project ? await window.api.plugins.agentPanels(project, session) : []
      }))
    )
  }
})

restorePluginSegments()

for (const [key, setup] of Object.entries(setups)) {
  const name = folderOf(key)
  const manifest = Object.entries(manifests).find(([k]) => folderOf(k) === name)?.[1] ?? { name, title: name, description: '' }
  try {
    setup(pluginFor(name, manifest))
  } catch (e) {
    console.error(`[plugin] ${name} renderer setup failed: ${(e as Error)?.message ?? e}`)
  }
}
