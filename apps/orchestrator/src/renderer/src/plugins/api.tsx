import type { ComponentType } from 'react'
import type { HandleParams } from '@shared/app-handles'
import type { AgentActivity, AgentMedia, SubagentRun } from '@shared/api'

export type { AgentActivity, AgentActivityItem, AgentMedia, AgentTodo, SubagentRun } from '@shared/api'

export { Select, type SelectOption } from '../components/ui/Select'
export { Tooltip } from '../components/ui/Tooltip'
export { debugLog } from '@shared/debug-log'
export { createPortal } from 'react-dom'
export { isMobileLayout, useMobileBack } from '../lib/mobile/mobile-back'
export { MediaViewer, type MediaKind } from '../components/report/MediaViewer'

export interface AgentCardRow {
  label: string
  path: string
}

export interface PanelProps {
  projectPath: string
  tabId: string
  focused: boolean
}

export type PanelIcon = ComponentType<{ size?: number; strokeWidth?: number; absoluteStrokeWidth?: boolean; className?: string; 'aria-hidden'?: boolean }>

export interface PanelDef {
  id: string
  title: string
  icon: PanelIcon
  component: ComponentType<PanelProps>
  hint?: string
  symbol?: string
  unityOnly?: boolean
  hidden?: boolean
  looseAs?: string
}

export interface RendererHandleCtx {
  workspaceId: string
  projectRoot: string
}

export interface RendererHandleDef {
  name: string
  description: string
  params: HandleParams
  agentOnly?: boolean
  run(params: HandleParams, ctx: RendererHandleCtx): unknown
}

export interface PluginManifest {
  name: string
  title: string
  description: string
  attachOnSkill?: string[]
}

export interface RendererPlugin {
  readonly name: string
  readonly manifest: PluginManifest
  panel(def: PanelDef): void
  handle(def: RendererHandleDef): void
  call<T = unknown>(handle: string, projectRoot: string, params?: HandleParams): Promise<T>
  on<T = unknown>(event: string, cb: (data: T) => void): () => void
  openPanel(id: string, projectRoot: string): { tabId: string; reused: boolean } | null
  ownerOf(tabId: string): string | null
  sessionOf(tabId: string): string | null
  agentAlive(ptyId: string | null | undefined): boolean
  useAgentStatus(ptyId: string | null, session?: string | null): 'working' | 'idle' | 'needs-input' | 'gone' | null
  useAgentActivity(ptyId: string | null, session?: string | null): AgentActivity | null
  useAgentLaunch(agent: { ptyId?: string | null; session?: string | null }, projectRoot: string): { model: string | null; effort: string | null }
  useAgentSubagents(agent: { ptyId?: string | null; session?: string | null }, projectRoot: string): SubagentRun[]
  focusAgent(agent: { ptyId?: string | null; session?: string | null }): boolean
  openWithAgent(file: string, projectRoot: string, agent: { ptyId?: string | null; session?: string | null }): boolean
  resumeAgent(session: string, projectRoot: string): boolean
  hasProject(projectRoot: string): boolean
  useSessionExists(session: string | null, projectRoot: string): boolean | null
  openDetached(panelId: string, projectRoot: string, label: string): string | null
  useAgentMedia(agent: { ptyId?: string | null; session?: string | null }, projectRoot: string, active: boolean): AgentMedia[] | null
  agentMediaSrc(agent: { ptyId?: string | null; session?: string | null }, projectRoot: string, item: AgentMedia): Promise<string | null>
  attachToAgent(panelId: string, agent: { ptyId?: string | null; session?: string | null }): string | null
  openFile(file: string, projectRoot: string, owner?: string | null): void
  openExternal(url: string): void
  mediaUrl(path: string): string
  agentCardRows(rows: (agent: { ptyId: string | null; session: string | null }, projectRoot: string) => Promise<AgentCardRow[]>): void
}

export type RendererPluginSetup = (p: RendererPlugin) => void
