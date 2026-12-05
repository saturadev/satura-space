import type { AgentConfig, AgentId, Tab } from '@shared/types'
import { buildAgentLaunchCommand, buildAgentLaunchEnv, getAgentEntry } from '@shared/agent-catalog'
import { useAppStore } from '../../store'
import { takePendingEnv } from './pending-commands'

function tabForPty(ptyId: string): Tab | null {
  return Object.values(useAppStore.getState().tabsByWorkspace)
    .flat()
    .find((t) => t.ptyId === ptyId) ?? null
}

function agentIdForPty(ptyId: string): AgentId | null {
  return tabForPty(ptyId)?.agentId ?? null
}

export function agentConfigFor(ptyId: string, agentId: AgentId): AgentConfig | undefined {
  const base = useAppStore.getState().settings?.agents[agentId]
  const tab = tabForPty(ptyId)
  if (!tab?.agentModel && !tab?.agentEffort) return base
  return {
    enabled: true,
    ...base,
    ...(tab.agentModel ? { model: tab.agentModel } : {}),
    ...(tab.agentEffort ? { effort: tab.agentEffort } : {})
  }
}

export function noteAgentLaunch(ptyId: string, command: string): void {
  if (!agentIdForPty(ptyId)) return
  const head = command.split(/["']/)[0]
  const model = /(?:^|\s)--model[ =](\S+)/.exec(head)?.[1] ?? null
  const effort = /(?:^|\s)--effort[ =](\S+)/.exec(head)?.[1] ?? null
  if (model || effort) useAppStore.getState().setTabAgentLaunch(ptyId, model, effort)
}

export function agentLaunchEnvFor(ptyId: string): Record<string, string> | undefined {
  const pendingEnv = takePendingEnv(ptyId)
  const agentId = agentIdForPty(ptyId)
  if (!agentId) return pendingEnv ?? undefined
  const settings = useAppStore.getState().settings
  const extraEnv =
    agentId === 'claude' && settings?.claudeVirtualizedRenderer !== false
      ? { CLAUDE_CODE_NO_FLICKER: '1' }
      : undefined
  const env = { ...buildAgentLaunchEnv(settings?.agents[agentId], { extraEnv }), ...pendingEnv }
  return Object.keys(env).length > 0 ? env : undefined
}

export function agentRelaunchCommandFor(ptyId: string): string | null {
  const s = useAppStore.getState()
  if (s.exitedPtyIds.includes(ptyId)) return null
  const agentId = agentIdForPty(ptyId)
  if (!agentId) return null
  const entry = getAgentEntry(agentId)
  if (!entry) return null
  return buildAgentLaunchCommand(entry, agentConfigFor(ptyId, agentId))
}

const MODEL_FAMILY = /opus|sonnet|haiku|fable/i

export async function withSessionModel(command: string, cwd: string | undefined): Promise<string> {
  const resume = /(?:^|\s)--resume\s+([\w-]+)/.exec(command)
  if (!resume) return command
  const model = await window.api.pty.sessionModel(resume[1], cwd ?? '').catch(() => null)
  if (!model) return command
  const current = /(?:^|\s)--model[ =](\S+)/.exec(command)
  const family = (s: string): string | undefined => MODEL_FAMILY.exec(s)?.[0].toLowerCase()
  if (current && family(current[1]) && family(current[1]) === family(model)) return command
  const next = current
    ? command.replace(/(^|\s)--model[ =]\S+/, `$1--model ${model}`)
    : command.replace(/(\s)--resume(\s)/, `$1--model ${model} --resume$2`)
  console.log(`[claude-resume] session ${resume[1]} last ran on ${model}: ${current ? `--model ${current[1]} replaced` : '--model added'}`)
  return next
}
