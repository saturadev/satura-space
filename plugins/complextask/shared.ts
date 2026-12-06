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
  pct?: number | null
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
  pct?: number | null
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
  fixing: number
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
export const LOG_KEPT = 1500

export type SceneValue = number | string | boolean | SceneValue[] | { [k: string]: SceneValue } | SceneCall
export interface SceneCall {
  call: string
  args: SceneValue[]
}

export const SCENE_CALLS = ['floor', 'player', 'crate', 'box', 'ring', 'circle', 'rect', 'line', 'dash', 'arrow', 'arc', 'camera', 'label', 'key', 'view']

export function parseScene(src: string): SceneCall[] {
  let i = 0
  const fail = (what: string): never => {
    throw new Error(`${what} at character ${i + 1}: "${src.slice(i, i + 24)}"`)
  }
  const ws = () => {
    while (i < src.length && /[\s;]/.test(src[i])) i++
  }
  const skip = () => {
    while (i < src.length && /\s/.test(src[i])) i++
  }
  const ident = (): string => {
    const m = /^[A-Za-z_$][\w$]*/.exec(src.slice(i))
    if (!m) fail('expected a name')
    i += m![0].length
    return m![0]
  }
  const list = (close: string): SceneValue[] => {
    const out: SceneValue[] = []
    skip()
    while (src[i] !== close) {
      out.push(value())
      skip()
      if (src[i] === ',') {
        i++
        skip()
      } else if (src[i] !== close) fail(`expected , or ${close}`)
    }
    i++
    return out
  }
  const value = (): SceneValue => {
    skip()
    const c = src[i]
    if (c === '[') {
      i++
      return list(']')
    }
    if (c === '{') {
      i++
      const o: { [k: string]: SceneValue } = {}
      skip()
      while (src[i] !== '}') {
        const k = src[i] === '"' || src[i] === "'" ? (value() as string) : ident()
        skip()
        if (src[i] !== ':') fail('expected :')
        i++
        o[k] = value()
        skip()
        if (src[i] === ',') {
          i++
          skip()
        } else if (src[i] !== '}') fail('expected , or }')
      }
      i++
      return o
    }
    if (c === '"' || c === "'") {
      const end = src.indexOf(c, i + 1)
      if (end < 0) fail('unclosed string')
      const s = src.slice(i + 1, end)
      i = end + 1
      return s
    }
    const num = /^-?(\d+\.?\d*|\.\d+)(e-?\d+)?/.exec(src.slice(i))
    if (num) {
      i += num[0].length
      return Number(num[0])
    }
    const name = ident()
    if (name === 'true' || name === 'false') return name === 'true'
    return callRest(name)
  }
  const callRest = (name: string): SceneCall => {
    if (!SCENE_CALLS.includes(name)) fail(`unknown kit call ${name}()`)
    skip()
    if (src[i] !== '(') fail(`expected ( after ${name}`)
    i++
    return { call: name, args: list(')') }
  }
  const out: SceneCall[] = []
  ws()
  while (i < src.length) {
    out.push(callRest(ident()))
    ws()
  }
  return out
}
