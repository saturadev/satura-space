export type TaskKind = 'gameplay' | 'other'
export type TaskStatus = 'interview' | 'planning' | 'running' | 'paused' | 'done' | 'failed'
export type StepRole = 'research' | 'build' | 'logic' | 'visual' | 'fix' | 'critic-diff' | 'critic-gameplay' | 'critic-visual'
export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'blocked'
export type FindingArea = 'logic' | 'gameplay' | 'visual'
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

export const STEP_ROLES: StepRole[] = ['research', 'build', 'logic', 'visual', 'fix', 'critic-diff', 'critic-gameplay', 'critic-visual']
export const STEP_STATUSES: StepStatus[] = ['pending', 'running', 'done', 'failed', 'skipped', 'blocked']
export const TASK_STATUSES: TaskStatus[] = ['interview', 'planning', 'running', 'paused', 'done', 'failed']
export const AREAS: FindingArea[] = ['logic', 'gameplay', 'visual']
export const SEVERITIES: Severity[] = ['blocker', 'major', 'minor', 'polish']
export const FINDING_STATUSES: FindingStatus[] = ['open', 'routed', 'fixed', 'wontfix', 'regressed']
export const LOG_KEPT = 400
