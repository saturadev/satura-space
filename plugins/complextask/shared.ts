export type TaskKind = 'gameplay' | 'other'
export type TaskStatus = 'interview' | 'planning' | 'running' | 'paused' | 'done' | 'failed'
export type StepRole = 'research' | 'code' | 'visual' | 'fix' | 'critic-code' | 'critic-visual'
export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'blocked'
export type FindingArea = 'code' | 'visual'
export type Severity = 'blocker' | 'major' | 'minor' | 'polish'
export type FindingStatus = 'open' | 'routed' | 'fixed' | 'wontfix' | 'regressed'

export interface Step {
  id: string
  title: string
  role: StepRole
  agent: string
  owns: string[]
  after: string[]
  scratchpad: string | null
  status: StepStatus
  note: string
  startedAt: number | null
  endedAt: number | null
}

export interface Finding {
  id: string
  step: string
  area: FindingArea
  severity: Severity
  title: string
  evidence: string
  target: string
  files: string[]
  status: FindingStatus
  fixStep: string | null
  note: string
  at: number
}

export interface LogEntry {
  at: number
  step: string | null
  text: string
}

export interface Task {
  id: string
  title: string
  kind: TaskKind
  brief: string
  status: TaskStatus
  owner: string | null
  session?: string | null
  plan: string | null
  summary: string
  createdAt: number
  updatedAt: number
  steps: Step[]
  findings: Finding[]
  log: LogEntry[]
  visual?: { title: string; html: string; at: number } | null
  archivedAt?: number | null
}

export interface TaskRow {
  id: string
  title: string
  kind: TaskKind
  status: TaskStatus
  createdAt: number
  updatedAt: number
  steps: number
  done: number
  running: string | null
  open: number
  owner: string | null
  session: string | null
  plan: string | null
  reports: string[]
  archivedAt: number | null
}

export interface UpdateEvent {
  project: string
  id: string
}

export const STEP_ROLES: StepRole[] = ['research', 'code', 'visual', 'fix', 'critic-code', 'critic-visual']
export const OLD_ROLES: Record<string, StepRole> = { build: 'code', logic: 'code', 'critic-diff': 'critic-code', 'critic-gameplay': 'critic-code' }
export const OLD_AREAS: Record<string, FindingArea> = { logic: 'code', gameplay: 'code' }
export const STEP_STATUSES: StepStatus[] = ['pending', 'running', 'done', 'failed', 'skipped', 'blocked']
export const TASK_STATUSES: TaskStatus[] = ['interview', 'planning', 'running', 'paused', 'done', 'failed']
export const AREAS: FindingArea[] = ['code', 'visual']
export const SEVERITIES: Severity[] = ['blocker', 'major', 'minor', 'polish']
export const FINDING_STATUSES: FindingStatus[] = ['open', 'routed', 'fixed', 'wontfix', 'regressed']
export const LOG_KEPT = 400
