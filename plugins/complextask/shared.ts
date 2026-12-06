export type TaskKind = 'gameplay' | 'other'
export type TaskStatus = 'interview' | 'planning' | 'running' | 'paused' | 'done' | 'failed'
export type StepRole = 'research' | 'reference' | 'builder' | 'tools' | 'critic'
export type Metric = 'code' | 'gameplay' | 'style' | 'design' | 'motion' | 'performance'
export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped' | 'blocked'
export type Severity = 'blocker' | 'major' | 'minor' | 'polish'
export type FindingStatus = 'open' | 'routed' | 'fixed' | 'wontfix' | 'regressed' | 'reverted'

export interface Step {
  id: string
  title: string
  role: StepRole
  metrics?: Metric[]
  round?: number | null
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
  metric: Metric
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
  visual?: Visual | null
  archivedAt?: number | null
}

export interface VisualOption {
  label: string
  scene: string
}

export interface Visual {
  title: string
  html: string
  options?: VisualOption[]
  view?: Record<string, number> | null
  picked?: string | null
  until?: number | null
  at: number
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

export const STEP_ROLES: StepRole[] = ['research', 'reference', 'builder', 'tools', 'critic']
export const METRICS: Metric[] = ['code', 'gameplay', 'style', 'design', 'motion', 'performance']
export const OLD_ROLES: Record<string, { role: StepRole; metrics?: Metric[] }> = {
  build: { role: 'builder' },
  logic: { role: 'builder' },
  code: { role: 'builder' },
  visual: { role: 'builder' },
  fix: { role: 'builder' },
  'critic-diff': { role: 'critic', metrics: ['code'] },
  'critic-gameplay': { role: 'critic', metrics: ['gameplay'] },
  'critic-code': { role: 'critic', metrics: ['code', 'gameplay'] },
  'critic-visual': { role: 'critic', metrics: ['style'] }
}
export const OLD_AREAS: Record<string, Metric> = { logic: 'code', gameplay: 'gameplay', code: 'code', visual: 'style' }
export const STEP_STATUSES: StepStatus[] = ['pending', 'running', 'done', 'failed', 'skipped', 'blocked']
export const TASK_STATUSES: TaskStatus[] = ['interview', 'planning', 'running', 'paused', 'done', 'failed']
export const SEVERITIES: Severity[] = ['blocker', 'major', 'minor', 'polish']
export const FINDING_STATUSES: FindingStatus[] = ['open', 'routed', 'fixed', 'wontfix', 'regressed', 'reverted']
export const LOG_KEPT = 400
