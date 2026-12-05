import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Workflow, Ban, Bug, ChevronDown, ChevronRight, Circle, CircleCheck, CirclePause, CircleX, Clock, Eye, FileText, Gamepad2, GitCompare, Hammer, ListChecks, LoaderCircle, Palette, Search, SkipForward, Wrench } from 'lucide-react'
import { debugLog, type PanelProps, type RendererPlugin } from '@satura/plugin'
import type { Finding, FindingStatus, Severity, Step, StepRole, StepStatus, Task, TaskRow, TaskStatus, UpdateEvent } from './shared'

interface PanelState {
  owner: string | null
  rows: TaskRow[]
  selected: string | null
  task: Task | null
  loading: boolean
  error: string | null
  loaded: number
}

let plugin: RendererPlugin
const states = new Map<string, { state: PanelState; listeners: Set<() => void>; seq: number }>()

const keyOf = (project: string, owner?: string | null): string => `${project.replace(/\\/g, '/').replace(/\/+$/, '')}${owner ? `#${owner}` : ''}`

function entry(project: string, owner: string | null = null) {
  const key = keyOf(project, owner)
  let e = states.get(key)
  if (!e) {
    e = { state: { owner, rows: [], selected: null, task: null, loading: false, error: null, loaded: 0 }, listeners: new Set(), seq: 0 }
    states.set(key, e)
  }
  return e
}

const projectOf = (key: string): string => key.split('#')[0]

function update(key: string, patch: Partial<PanelState>): void {
  const e = states.get(key)
  if (!e) return
  e.state = { ...e.state, ...patch }
  for (const l of e.listeners) l()
}

function usePanel(project: string, owner: string | null): PanelState {
  const e = entry(project, owner)
  return useSyncExternalStore(
    (cb) => {
      e.listeners.add(cb)
      return () => e.listeners.delete(cb)
    },
    () => e.state
  )
}

async function refresh(key: string, select?: string | null): Promise<void> {
  const e = states.get(key)
  if (!e) return
  const project = projectOf(key)
  const seq = ++e.seq
  if (!e.state.loaded) update(key, { loading: true })
  try {
    const all = await plugin.call<TaskRow[]>('list', project)
    const rows = e.state.owner ? all.filter((r) => r.owner === e.state.owner) : all
    const want = select !== undefined ? select : e.state.selected
    const selected = want && rows.some((r) => r.id === want) ? want : rows[0]?.id ?? null
    const task = selected ? await plugin.call<Task>('get', project, { id: selected }) : null
    if (seq !== e.seq) return
    update(key, { rows, selected, task, loading: false, error: null, loaded: e.state.loaded + 1 })
  } catch (err) {
    if (seq !== e.seq) return
    console.warn(`[complextask] refresh failed: ${(err as Error).message}`)
    update(key, { loading: false, error: (err as Error).message, loaded: e.state.loaded + 1 })
  }
}

function onUpdate(ev: UpdateEvent): void {
  for (const [key, e] of states) {
    if (projectOf(key) !== keyOf(ev.project)) continue
    void refresh(key, e.state.selected ?? ev.id)
  }
}

const ROLE: Record<StepRole, { label: string; icon: typeof Hammer; cls: string }> = {
  research: { label: 'Research', icon: Search, cls: 'bg-slate-400/15 text-slate-200 ring-slate-300/25' },
  build: { label: 'Build', icon: Hammer, cls: 'bg-sky-400/15 text-sky-200 ring-sky-300/25' },
  logic: { label: 'Logic', icon: Wrench, cls: 'bg-amber-400/15 text-amber-200 ring-amber-300/25' },
  visual: { label: 'Visual', icon: Palette, cls: 'bg-pink-400/15 text-pink-200 ring-pink-300/25' },
  fix: { label: 'Fix', icon: Bug, cls: 'bg-orange-400/15 text-orange-200 ring-orange-300/25' },
  'critic-diff': { label: 'Diff critic', icon: GitCompare, cls: 'bg-violet-400/15 text-violet-200 ring-violet-300/25' },
  'critic-gameplay': { label: 'Gameplay critic', icon: Gamepad2, cls: 'bg-violet-400/15 text-violet-200 ring-violet-300/25' },
  'critic-visual': { label: 'Visual critic', icon: Eye, cls: 'bg-violet-400/15 text-violet-200 ring-violet-300/25' }
}

const STEP_ICON: Record<StepStatus, { icon: typeof Circle; cls: string; label: string }> = {
  pending: { icon: Circle, cls: 'text-ink-4', label: 'Waiting' },
  running: { icon: LoaderCircle, cls: 'text-accent animate-spin', label: 'Running' },
  done: { icon: CircleCheck, cls: 'text-emerald-400', label: 'Done' },
  failed: { icon: CircleX, cls: 'text-red-400', label: 'Failed' },
  skipped: { icon: SkipForward, cls: 'text-ink-3', label: 'Skipped' },
  blocked: { icon: Ban, cls: 'text-amber-400', label: 'Blocked' }
}

type ShownStatus = TaskStatus | 'waiting' | 'stalled' | 'asking'
type AgentState = 'working' | 'idle' | 'needs-input' | 'gone' | null
const STALE_MS = 20 * 60 * 1000

function shownStatus(task: Pick<Task, 'status' | 'steps' | 'updatedAt'>, agent: AgentState): ShownStatus {
  if (task.status !== 'running') return task.status
  if (task.steps.length && task.steps.every((s) => s.status === 'done' || s.status === 'skipped')) return 'done'
  if (agent === 'needs-input') return 'asking'
  if (agent === 'idle' || agent === 'gone') return 'stalled'
  if (agent === null && Date.now() - task.updatedAt > STALE_MS) return 'stalled'
  return task.steps.some((s) => s.status === 'running') ? 'running' : 'waiting'
}

function useTaskAgent(owner: string | null | undefined): AgentState {
  return plugin.useAgentStatus(owner ?? null)
}

const ANIM = '@keyframes ct-sweep{0%{transform:translateX(-100%)}100%{transform:translateX(250%)}}@keyframes ct-ping{0%{transform:scale(1);opacity:.7}80%,100%{transform:scale(2.4);opacity:0}}@keyframes ct-dash{to{stroke-dashoffset:-11}}@keyframes ct-glow{0%,100%{box-shadow:0 0 0 0 rgba(120,140,255,0)}50%{box-shadow:0 0 0 3px rgba(120,140,255,.18)}}'

function LiveDot() {
  return (
    <span className="relative inline-flex h-1.5 w-1.5">
      <span className="absolute inset-0 rounded-full bg-current" style={{ animation: 'ct-ping 1.4s cubic-bezier(0,0,.2,1) infinite' }} />
      <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-current" />
    </span>
  )
}

const TASK_TONE: Record<ShownStatus, { label: string; cls: string }> = {
  interview: { label: 'Interview', cls: 'bg-white/[0.08] text-ink-2' },
  planning: { label: 'Plan to approve', cls: 'bg-sky-400/15 text-sky-200' },
  running: { label: 'Running', cls: 'bg-accent/20 text-accent' },
  waiting: { label: 'Between steps', cls: 'bg-white/[0.08] text-ink-2' },
  stalled: { label: 'Stopped', cls: 'bg-amber-400/15 text-amber-200' },
  asking: { label: 'Waiting for you', cls: 'bg-sky-400/15 text-sky-200' },
  paused: { label: 'Paused', cls: 'bg-amber-400/15 text-amber-200' },
  done: { label: 'Done', cls: 'bg-emerald-400/15 text-emerald-200' },
  failed: { label: 'Failed', cls: 'bg-red-500/15 text-red-200' }
}

const SEVERITY: Record<Severity, string> = {
  blocker: 'bg-red-500/20 text-red-200',
  major: 'bg-orange-400/15 text-orange-200',
  minor: 'bg-white/[0.08] text-ink-2',
  polish: 'bg-white/[0.05] text-ink-3'
}

const FINDING_TONE: Record<FindingStatus, string> = {
  open: 'text-red-300',
  routed: 'text-sky-300',
  fixed: 'text-emerald-300',
  wontfix: 'text-ink-3',
  regressed: 'text-orange-300'
}

function ago(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

function took(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${s % 60}s`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), active ? 1000 : 15000)
    return () => clearInterval(t)
  }, [active])
  return now
}

function Chip({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <span className={`inline-flex h-5 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] font-medium ${className}`}>{children}</span>
}

function RoleChip({ role }: { role: StepRole }) {
  const r = ROLE[role]
  const Icon = r.icon
  return (
    <Chip className={`ring-1 ring-inset ${r.cls}`}>
      <Icon className="h-3 w-3" strokeWidth={2.2} />
      {r.label}
    </Chip>
  )
}

function levelsOf(steps: Step[]): Step[][] {
  const level = new Map<string, number>()
  for (const s of steps) level.set(s.id, s.after.length ? Math.max(...s.after.map((x) => (level.get(x) ?? -1) + 1)) : 0)
  const rows: Step[][] = []
  for (const s of steps) (rows[level.get(s.id)!] ??= []).push(s)
  return rows.filter(Boolean)
}

function FlowNode({ step, index, findings, now, live, nodeRef }: { step: Step; index: number; findings: Finding[]; now: number; live: boolean; nodeRef: (el: HTMLDivElement | null) => void }) {
  const stopped = step.status === 'running' && !live
  const st = stopped ? { icon: CirclePause, cls: 'text-amber-300', label: 'Stopped' } : STEP_ICON[step.status]
  const Icon = st.icon
  const running = step.status === 'running' && live
  const span = step.startedAt && !stopped ? (step.endedAt ?? now) - step.startedAt : null
  const raised = findings.filter((f) => f.step === step.id)
  const fixing = findings.filter((f) => f.fixStep === step.id)
  const tone = running ? 'border-accent/50 bg-[#1d2033]' : stopped ? 'border-amber-400/30 bg-[#28231a]' : step.status === 'failed' ? 'border-red-500/40 bg-[#2a1a1c]' : step.status === 'done' ? 'border-emerald-400/20 bg-[#1a2320]' : step.status === 'blocked' ? 'border-amber-400/30 bg-[#28231a]' : 'border-white/[0.08] bg-[#1c1d21]'
  return (
    <div
      ref={nodeRef}
      data-complextask-step={step.id}
      data-status={step.status}
      style={running ? { animation: 'ct-glow 2s ease-in-out infinite' } : undefined}
      className={`relative min-w-0 max-w-[230px] flex-1 basis-0 overflow-hidden rounded-lg border px-3 py-2 ${tone} ${step.status === 'pending' ? 'opacity-80' : ''}`}
    >
      {running && (
        <div className="pointer-events-none absolute inset-x-0 top-0 h-[2px] overflow-hidden">
          <div className="h-[2px] w-1/3 bg-gradient-to-r from-transparent via-accent to-transparent" style={{ animation: 'ct-sweep 1.6s linear infinite' }} />
        </div>
      )}
      <div className="flex items-center gap-1.5">
        <Icon className={`h-3.5 w-3.5 shrink-0 ${st.cls}`} strokeWidth={2.2} aria-label={st.label} />
        <span className="font-mono text-[10.5px] text-ink-4">{index + 1} · {step.id}</span>
        <span className="flex-1" />
        {span !== null && (
          <span className="flex items-center gap-0.5 text-[10.5px] tabular-nums text-ink-3">
            <Clock className="h-2.5 w-2.5" />
            {took(span)}
          </span>
        )}
      </div>
      <div className="mt-1.5">
        <RoleChip role={step.role} />
      </div>
      <div className={`mt-1.5 line-clamp-2 text-[12.5px] font-medium leading-snug ${step.status === 'skipped' ? 'text-ink-3 line-through' : 'text-ink'}`}>{step.title}</div>
      {(step.agent || step.scratchpad) && (
        <div className="mt-1 truncate text-[11px] text-ink-3">
          {step.agent}
          {step.agent && step.scratchpad ? ' · ' : ''}
          {step.scratchpad ? `scratchpad ${step.scratchpad}` : ''}
        </div>
      )}
      {step.owns.length > 0 && (
        <div className="mt-1 truncate font-mono text-[10px] text-ink-4" title={step.owns.join('\n')}>
          {step.owns[0]}
          {step.owns.length > 1 ? ` +${step.owns.length - 1}` : ''}
        </div>
      )}
      {step.note && <div className={`mt-1.5 line-clamp-3 text-[11.5px] leading-snug ${step.status === 'failed' ? 'text-red-200' : 'text-ink-2'}`} title={step.note}>{step.note}</div>}
      {(raised.length > 0 || fixing.length > 0) && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {raised.map((f) => (
            <Chip key={`r${f.id}`} className={SEVERITY[f.severity]}>
              {f.id} {f.status}
            </Chip>
          ))}
          {fixing.map((f) => (
            <Chip key={`f${f.id}`} className="bg-orange-400/10 text-orange-200">
              fixes {f.id}
            </Chip>
          ))}
        </div>
      )}
    </div>
  )
}

interface Edge {
  from: string
  to: string
  d: string
  state: 'live' | 'done' | 'wait'
}

function Flowchart({ steps, findings, now, live }: { steps: Step[]; findings: Finding[]; now: number; live: boolean }) {
  const rows = levelsOf(steps)
  const box = useRef<HTMLDivElement>(null)
  const nodes = useRef(new Map<string, HTMLDivElement>())
  const [edges, setEdges] = useState<Edge[]>([])
  const shape = steps.map((s) => `${s.id}<${s.after.join(',')}:${s.status}:${s.note.length}`).join('|')
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = (): void => {
      const base = el.getBoundingClientRect()
      const at = (id: string) => {
        const n = nodes.current.get(id)
        if (!n) return null
        const r = n.getBoundingClientRect()
        return { x: r.left - base.left + r.width / 2, top: r.top - base.top, bottom: r.bottom - base.top }
      }
      const byId = new Map(steps.map((s) => [s.id, s]))
      const out: Edge[] = []
      for (const s of steps) {
        const to = at(s.id)
        if (!to) continue
        for (const p of s.after) {
          const from = at(p)
          if (!from) continue
          const y1 = from.bottom + 2
          const y2 = to.top - 6
          const mid = (y1 + y2) / 2
          const parent = byId.get(p)!
          const state: Edge['state'] = s.status === 'running' && live ? 'live' : s.status === 'running' ? 'wait' : parent.status === 'done' || parent.status === 'skipped' ? 'done' : 'wait'
          out.push({ from: p, to: s.id, d: `M ${from.x} ${y1} C ${from.x} ${mid}, ${to.x} ${mid}, ${to.x} ${y2}`, state })
        }
      }
      setEdges(out)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [shape])
  let n = 0
  const order = new Map(steps.map((s) => [s.id, n++]))
  return (
    <div className="overflow-hidden pb-1">
      <div ref={box} className="relative flex w-full flex-col items-center gap-9 py-2" data-complextask-flow>
        <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" aria-hidden>
          <defs>
            <marker id="ct-arrow-wait" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 L8 4 L0 8 z" fill="rgba(255,255,255,0.22)" />
            </marker>
            <marker id="ct-arrow-done" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 L8 4 L0 8 z" fill="rgba(52,211,153,0.55)" />
            </marker>
            <marker id="ct-arrow-live" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 L8 4 L0 8 z" fill="rgb(129,140,248)" />
            </marker>
          </defs>
          {edges.map((e) => (
            <path
              key={`${e.from}-${e.to}`}
              d={e.d}
              fill="none"
              strokeWidth={e.state === 'live' ? 2 : 1.5}
              stroke={e.state === 'live' ? 'rgb(129,140,248)' : e.state === 'done' ? 'rgba(52,211,153,0.45)' : 'rgba(255,255,255,0.18)'}
              strokeDasharray={e.state === 'done' ? undefined : e.state === 'live' ? '6 5' : '4 4'}
              style={e.state === 'live' ? { animation: 'ct-dash 0.8s linear infinite' } : undefined}
              markerEnd={`url(#ct-arrow-${e.state})`}
            />
          ))}
        </svg>
        {rows.map((row, i) => (
          <div key={i} className="relative flex w-full items-start justify-center gap-3 px-1" data-complextask-stage={i}>
            {row.length > 1 && (
              <div className="pointer-events-none absolute -top-5 left-0 right-0 flex justify-center">
                <span className="rounded-full bg-white/[0.06] px-2 text-[10px] font-medium uppercase tracking-wide text-ink-3">parallel × {row.length}</span>
              </div>
            )}
            {row.map((s) => (
              <FlowNode
                live={live}
                key={s.id}
                step={s}
                index={order.get(s.id)!}
                findings={findings}
                now={now}
                nodeRef={(el) => {
                  if (el) nodes.current.set(s.id, el)
                  else nodes.current.delete(s.id)
                }}
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

function Section({ title, count, children, open: initial = true }: { title: string; count?: number; children: ReactNode; open?: boolean }) {
  const [open, setOpen] = useState(initial)
  return (
    <section className="mt-4">
      <button type="button" onClick={() => setOpen(!open)} className="flex items-center gap-1 text-[11.5px] font-semibold uppercase tracking-wide text-ink-3 hover:text-ink-2">
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        {title}
        {count !== undefined && <span className="ml-1 rounded bg-white/[0.06] px-1.5 text-[10.5px] font-medium normal-case tracking-normal text-ink-2">{count}</span>}
      </button>
      {open && <div className="mt-2">{children}</div>}
    </section>
  )
}

function Findings({ findings }: { findings: Finding[] }) {
  if (!findings.length) return <div className="text-[12px] text-ink-4">No findings from the critics yet.</div>
  const order: Severity[] = ['blocker', 'major', 'minor', 'polish']
  const sorted = [...findings].sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity) || a.at - b.at)
  return (
    <div className="overflow-hidden rounded-lg border border-white/[0.06]">
      {sorted.map((f) => (
        <div key={f.id} className="border-b border-white/[0.05] px-3 py-2 last:border-b-0" data-complextask-finding={f.id}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[11px] text-ink-3">{f.id}</span>
            <Chip className={SEVERITY[f.severity]}>{f.severity}</Chip>
            <Chip className="bg-white/[0.06] text-ink-2">{f.area}</Chip>
            <span className="min-w-0 flex-1 text-[12.5px] text-ink">{f.title}</span>
            <span className={`text-[11.5px] font-medium ${FINDING_TONE[f.status]}`}>
              {f.status}
              {f.fixStep ? ` → ${f.fixStep}` : ''}
            </span>
          </div>
          {(f.evidence || f.target || f.note) && (
            <div className="mt-1 space-y-0.5 text-[11.5px] leading-snug text-ink-3">
              {f.evidence && <div>evidence: <span className="text-ink-2">{f.evidence}</span></div>}
              {f.target && <div>target: <span className="text-ink-2">{f.target}</span></div>}
              {f.note && <div>note: <span className="text-ink-2">{f.note}</span></div>}
            </div>
          )}
          {f.files.length > 0 && <div className="mt-1 truncate font-mono text-[10.5px] text-ink-4">{f.files.join('  ')}</div>}
        </div>
      ))}
    </div>
  )
}

function Activity({ task, now }: { task: Task; now: number }) {
  const lines = task.log.slice(-60).reverse()
  return (
    <ol className="space-y-1">
      {lines.map((l, i) => (
        <li key={`${l.at}-${i}`} className="flex gap-2 text-[11.5px] leading-snug">
          <span className="w-14 shrink-0 text-right tabular-nums text-ink-4">{ago(l.at, now)}</span>
          {l.step && <span className="shrink-0 font-mono text-ink-3">{l.step}</span>}
          <span className="min-w-0 flex-1 break-words text-ink-2">{l.text}</span>
        </li>
      ))}
    </ol>
  )
}

function TaskView({ task, projectPath, owner }: { task: Task; projectPath: string; owner: string | null }) {
  const agent = useTaskAgent(task.owner)
  const shown = shownStatus(task, agent)
  const live = shown === 'running' || shown === 'waiting'
  const running = live && task.steps.some((s) => s.status === 'running')
  const now = useNow(running)
  const done = task.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length
  const failed = task.steps.filter((s) => s.status === 'failed').length
  const open = task.findings.filter((f) => f.status === 'open' || f.status === 'routed' || f.status === 'regressed')
  const blockers = open.filter((f) => f.severity === 'blocker').length
  const pct = task.steps.length ? Math.round((done / task.steps.length) * 100) : 0
  const current = task.steps.find((s) => s.status === 'running')
  const tone = TASK_TONE[shown]
  const reportPath = task.plan ? task.plan.replace(/[^/\\]*$/, 'report.tsx') : null
  return (
    <div className="mx-auto w-full max-w-[980px] px-4 pb-8 pt-4" data-complextask-task={task.id} data-status={task.status}>
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="min-w-0 flex-1 truncate text-[17px] font-semibold text-ink">{task.title}</h1>
        <Chip className={tone.cls}>
          {shown === 'running' && <LiveDot />}
          {tone.label}
        </Chip>
        <Chip className="bg-white/[0.06] text-ink-2">{task.kind === 'gameplay' ? 'Gameplay' : 'Other'}</Chip>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 @2xl:grid-cols-4">
        <Stat label="Steps" value={`${done} / ${task.steps.length}`} />
        <Stat label="Now" value={shown === 'stalled' ? (agent === 'gone' ? 'Agent closed' : 'Agent idle') : shown === 'asking' ? 'Agent asks you' : current ? `${current.id} · ${ROLE[current.role].label}` : shown === 'done' ? 'Finished' : shown === 'waiting' ? 'Next step soon' : '—'} />
        <Stat label="Open findings" value={String(open.length)} tone={open.length ? 'warn' : undefined} />
        <Stat label="Blockers" value={String(blockers)} tone={blockers ? 'error' : undefined} />
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
        <div className={`relative h-full overflow-hidden rounded-full transition-all duration-500 ${failed ? 'bg-red-400' : shown === 'done' ? 'bg-emerald-400' : 'bg-accent'}`} style={{ width: `${shown === 'done' ? 100 : pct}%` }}>
          {shown === 'running' && <div className="absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-white/40 to-transparent" style={{ animation: 'ct-sweep 1.4s linear infinite' }} />}
        </div>
      </div>
      {task.plan && (
        <div className="mt-3 flex items-center gap-1.5 text-[12px] text-ink-3">
          <FileText className="h-3.5 w-3.5" />
          <button type="button" data-complextask-open="plan" onClick={() => plugin.openFile(task.plan!, projectPath, owner ?? task.owner)} className="min-w-0 truncate rounded px-1 font-mono text-ink-2 underline decoration-white/20 underline-offset-2 hover:bg-white/[0.06] hover:text-ink">Plan · {task.plan}</button>
          {reportPath && reportPath !== task.plan && (shown === 'done' || task.status === 'failed') && (
            <button type="button" data-complextask-open="report" onClick={() => plugin.openFile(reportPath, projectPath, owner ?? task.owner)} className="shrink-0 rounded px-1 font-mono text-ink-2 underline decoration-white/20 underline-offset-2 hover:bg-white/[0.06] hover:text-ink">Report</button>
          )}
        </div>
      )}
      {task.summary && (shown === 'done' || task.status === 'failed' || task.status === 'paused') && (
        <div className={`mt-3 rounded-lg border px-3 py-2 text-[12.5px] ${task.status === 'failed' ? 'border-red-500/30 bg-red-500/[0.06] text-red-100' : 'border-white/[0.08] bg-white/[0.03] text-ink-2'}`}>{task.summary}</div>
      )}
      <Section title="Pipeline" count={task.steps.length}>
        {task.steps.length ? (
          <Flowchart steps={task.steps} findings={task.findings} now={now} live={live} />
        ) : (
          <div className="text-[12px] text-ink-4">{task.status === 'interview' ? 'Interview in progress. The plan comes next.' : 'No steps yet.'}</div>
        )}
      </Section>
      <Section title="Findings" count={task.findings.length}>
        <Findings findings={task.findings} />
      </Section>
      {task.brief && (
        <Section title="Brief" open={false}>
          <div className="whitespace-pre-wrap rounded-lg bg-white/[0.025] px-3 py-2 text-[12px] leading-relaxed text-ink-2">{task.brief}</div>
        </Section>
      )}
      <Section title="Activity" count={task.log.length} open={false}>
        <Activity task={task} now={now} />
      </Section>
    </div>
  )
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'warn' | 'error' }) {
  return (
    <div className="rounded-lg border border-white/[0.06] bg-white/[0.025] px-3 py-2">
      <div className="text-[10.5px] uppercase tracking-wide text-ink-4">{label}</div>
      <div className={`mt-0.5 truncate text-[14px] font-semibold tabular-nums ${tone === 'error' ? 'text-red-300' : tone === 'warn' ? 'text-amber-200' : 'text-ink'}`}>{value}</div>
    </div>
  )
}

function TaskList({ stateKey, s }: { stateKey: string; s: PanelState }) {
  return (
    <div className="hidden w-[230px] shrink-0 flex-col border-r border-white/[0.06] @3xl:flex">
      <div className="flex h-10 items-center gap-1.5 px-3 text-[12px] font-semibold text-ink-2">
        <ListChecks className="h-4 w-4 text-accent" />
        Complex tasks
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        {s.rows.map((r) => <TaskRowButton key={r.id} r={r} selected={r.id === s.selected} stateKey={stateKey} />)}
      </div>
    </div>
  )
}

function TaskRowButton({ r, selected, stateKey }: { r: TaskRow; selected: boolean; stateKey: string }) {
  const agent = useTaskAgent(r.owner)
  const shown = shownStatus({ status: r.status, updatedAt: r.updatedAt, steps: Array.from({ length: r.steps }, (_, i) => ({ status: i < r.done ? 'done' : r.running && i === r.done ? 'running' : 'pending' }) as Step) }, agent)
  const tone = TASK_TONE[shown]
  return (
            <button
              type="button"
              onClick={() => void refresh(stateKey, r.id)}
              data-complextask-row={r.id}
              className={`mb-0.5 flex w-full flex-col items-start gap-1 rounded-md px-2 py-1.5 text-left ${selected ? 'bg-white/[0.08]' : 'hover:bg-white/[0.04]'}`}
            >
              <span className="w-full truncate text-[12.5px] text-ink">{r.title}</span>
              <span className="flex items-center gap-1.5 text-[10.5px] text-ink-3">
                <span className={`inline-flex items-center gap-1 rounded px-1 ${tone.cls}`}>
                  {shown === 'running' && <LiveDot />}
                  {tone.label}
                </span>
                {r.done}/{r.steps}
                {r.open > 0 && <span className="text-amber-200">· {r.open} open</span>}
              </span>
            </button>
  )
}

function ComplexTaskPanel({ projectPath, tabId }: PanelProps) {
  const owner = plugin.ownerOf(tabId)
  const stateKey = keyOf(projectPath, owner)
  const s = usePanel(projectPath, owner)
  useEffect(() => {
    void refresh(stateKey)
  }, [stateKey])
  return (
    <div className="@container flex h-full min-h-0 bg-canvas text-ink" data-complextask-panel={projectPath} data-owner={owner ?? ''}>
      <style>{ANIM}</style>
      {s.rows.length > 1 && <TaskList stateKey={stateKey} s={s} />}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {s.error && <div className="m-4 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-200">{s.error}</div>}
        {s.task ? (
          <TaskView task={s.task} projectPath={projectPath} owner={owner} />
        ) : (
          !s.loading && (
            <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
              <CirclePause className="h-6 w-6 text-ink-4" />
              <div className="text-[13px] text-ink-2">No complex task in this project yet.</div>
              <div className="max-w-[420px] text-[12px] text-ink-4">{owner ? 'This agent has no complex task yet. Start one with /ai-gamedev-complextask; its plan, steps and findings show up here live.' : "Ask an agent for a task with /ai-gamedev-complextask. Its plan, steps and the critics' findings show up here live."}</div>
            </div>
          )
        )}
      </div>
    </div>
  )
}

async function until(test: () => boolean, ms: number): Promise<boolean> {
  const end = performance.now() + ms
  while (performance.now() < end) {
    if (test()) return true
    await new Promise((r) => setTimeout(r, 50))
  }
  return test()
}

function summary(project: string) {
  const s = entry(project).state
  const el = document.querySelector(`[data-complextask-panel="${CSS.escape(project)}"][data-owner=""]`)
  return {
    shown: !!el,
    tasks: s.rows.length,
    selected: s.selected,
    status: s.task?.status ?? null,
    steps: el ? [...el.querySelectorAll('[data-complextask-step]')].map((n) => `${n.getAttribute('data-complextask-step')}:${n.getAttribute('data-status')}`) : [],
    findings: el ? el.querySelectorAll('[data-complextask-finding]').length : 0,
    error: s.error
  }
}

export default function setup(p: RendererPlugin): void {
  plugin = p
  p.on<UpdateEvent>('update', onUpdate)
  p.panel({ id: 'complextask', title: 'Complex Task', icon: Workflow, component: ComplexTaskPanel, symbol: 'checklist', hint: 'Live progress of a complex task: plan, subagent steps, critics and their findings' })
  p.handle({
    name: 'panel',
    description: 'Opens the Complex Task panel for the project (or shows the open one), selects task id when given, and returns what it shows: tasks, the selected task, its step statuses as rendered and the number of findings rows.',
    params: { id: '', waitMs: 10000 },
    async run(params, ctx) {
      const opened = p.openPanel('complextask', ctx.projectRoot)
      if (!opened) throw new Error(`No workspace has ${ctx.projectRoot} open.`)
      const id = String(params.id ?? '')
      entry(ctx.projectRoot)
      await refresh(keyOf(ctx.projectRoot), id || undefined)
      const wait = Number(params.waitMs) || 10000
      await until(() => !!document.querySelector(`[data-complextask-panel="${CSS.escape(ctx.projectRoot)}"]`) && entry(ctx.projectRoot).state.loaded > 0, wait)
      await until(() => !entry(ctx.projectRoot).state.task || !!document.querySelector(`[data-complextask-task="${CSS.escape(entry(ctx.projectRoot).state.task!.id)}"]`), wait)
      debugLog(`[complextask] panel for ${ctx.projectRoot}: ${entry(ctx.projectRoot).state.rows.length} tasks`)
      return { ...opened, ...summary(ctx.projectRoot) }
    }
  })
}
