import { Cron } from 'croner'
import type { AgentId } from './types'
import { AGENT_CATALOG } from './agent-catalog'

export const FLOATING_WORKSPACE_ID = 'floating-space'
export const FLOATING_TICK_MS = 30_000
export const FLOATING_GRACE_MS = 2 * 60_000
export const FLOATING_TOGGLE_CHORD = 'mod+shift+e'

export interface FloatingAgent {
  agentId: AgentId
  model: string
  effort: string
  prompt: string
  folder: string
}

export interface FloatingPreset extends FloatingAgent {
  id: string
  label: string
  chord: string
}

export interface FloatingJob extends FloatingAgent {
  id: string
  name: string
  cron: string
  enabled: boolean
  nextAt: number | null
  ptyId: string
}

export type FloatingOutcome = 'started' | 'skipped' | 'failed'

export interface FloatingRun {
  id: string
  jobId: string
  at: number
  outcome: FloatingOutcome
  reason: string
  ptyId: string
  manual: boolean
}

export interface FloatingPanel {
  open: boolean
  x: number
  y: number
  width: number
  height: number
  maximized: boolean
}

export interface FloatingData {
  presets: FloatingPreset[]
  jobs: FloatingJob[]
  runs: FloatingRun[]
  panel: FloatingPanel | null
  scratchpad: string
}

export interface FloatingLaunch extends FloatingAgent {
  label: string
  background: boolean
}

export type FloatingLaunchResult = { ptyId: string; tabId: string } | { error: string }

export const PROMPT_AGENTS: AgentId[] = AGENT_CATALOG.filter((e) => e.promptArg).map((e) => e.id)

export function cronCheck(expr: string, from = Date.now()): { next: number } | { error: string } {
  const text = expr.trim().replace(/\s+/g, ' ')
  if (!text) return { error: 'Enter a cron expression, like 0 9 * * 1-5.' }
  try {
    const next = new Cron(text, { mode: '5-part', paused: true }).nextRun(new Date(from))
    return next ? { next: next.getTime() } : { error: 'This schedule never comes round. Check the day and month fields.' }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    if (/exactly|parts are required/.test(message)) return { error: 'Use five fields: minute, hour, day of month, month, day of week.' }
    return { error: message.replace(/^CronPattern:\s*/, '') }
  }
}

export type ScheduleKind = 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'custom'

export interface SchedulePick {
  kind: ScheduleKind
  time: string
  day: number
  cron: string
}

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export function pickCron(p: SchedulePick): string {
  if (p.kind === 'custom') return p.cron.trim().replace(/\s+/g, ' ')
  if (p.kind === 'hourly') return '0 * * * *'
  const [h, m] = p.time.split(':').map((n) => Number(n) || 0)
  const dow = p.kind === 'weekdays' ? '1-5' : p.kind === 'weekly' ? String(p.day) : '*'
  return `${m} ${h} * * ${dow}`
}

export function cronPick(cron: string): SchedulePick {
  const base = { time: '09:00', day: 1, cron }
  if (cron === '0 * * * *') return { ...base, kind: 'hourly' }
  const m = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6])$/.exec(cron)
  if (!m || Number(m[1]) > 59 || Number(m[2]) > 23) return { ...base, kind: 'custom' }
  const time = `${m[2].padStart(2, '0')}:${m[1].padStart(2, '0')}`
  if (m[3] === '*') return { ...base, time, kind: 'daily' }
  if (m[3] === '1-5') return { ...base, time, kind: 'weekdays' }
  return { ...base, time, day: Number(m[3]), kind: 'weekly' }
}

export function describeCron(cron: string): string {
  const p = cronPick(cron)
  if (p.kind === 'hourly') return 'Every hour'
  if (p.kind === 'daily') return `Every day at ${p.time}`
  if (p.kind === 'weekdays') return `Weekdays at ${p.time}`
  if (p.kind === 'weekly') return `Every ${WEEKDAYS[p.day]} at ${p.time}`
  return cron
}
