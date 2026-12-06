import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Activity as ActivityIcon, Bot, Archive, ArchiveRestore, Route, SquareKanban, Ban, Bug, ChevronDown, ChevronRight, Circle, CircleCheck, CirclePause, CircleX, Clock, Eye, FileText, Hammer, Image as ImageIcon, ListChecks, LoaderCircle, Palette, Search, SkipForward, Wrench } from 'lucide-react'
import { debugLog, type AgentActivityItem, type AgentMedia, type PanelProps, type RendererPlugin, type SubagentRun } from '@satura/plugin'
import type { Finding, FindingStatus, Metric, Severity, Step, StepRole, StepStatus, Task, TaskRow, TaskStatus, UpdateEvent, VisualOption } from './shared'
import { mountScene, type SceneCard } from './visual-kit'

interface PanelState {
  owner: string | null
  session: string | null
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

function entry(project: string, owner: string | null = null, session: string | null = null) {
  const key = keyOf(project, owner)
  let e = states.get(key)
  if (!e) {
    e = { state: { owner, session, rows: [], selected: null, task: null, loading: false, error: null, loaded: 0 }, listeners: new Set(), seq: 0 }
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

function usePanel(project: string, owner: string | null, session: string | null): PanelState {
  const e = entry(project, owner, session)
  if (e.state.session !== session) e.state = { ...e.state, session }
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
    const mine = e.state.owner ? all.filter((r) => r.owner === e.state.owner || (!!e.state.session && r.session === e.state.session)) : all
    const newest = [...mine].sort((a, b) => b.createdAt - a.createdAt)[0]
    const rows = e.state.owner ? (newest ? [newest] : []) : all
    const claim = e.state.owner && plugin.agentAlive(e.state.owner) ? mine.filter((r) => (r.owner !== e.state.owner || (!!e.state.session && r.session !== e.state.session)) && !(r.owner && r.owner !== e.state.owner && plugin.agentAlive(r.owner))) : []
    if (claim.length) void plugin.call('bind', project, { owner: e.state.owner, session: e.state.session ?? '', ids: claim.map((r) => r.id).join(',') }).catch(() => undefined)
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

const ROLE: Record<StepRole, { label: string; icon: typeof Wrench; cls: string }> = {
  research: { label: 'Research', icon: Search, cls: 'bg-slate-400/15 text-slate-200 ring-slate-300/25' },
  reference: { label: 'Reference', icon: ImageIcon, cls: 'bg-pink-400/15 text-pink-200 ring-pink-300/25' },
  builder: { label: 'Builder', icon: Hammer, cls: 'bg-sky-400/15 text-sky-200 ring-sky-300/25' },
  tools: { label: 'Tools', icon: Wrench, cls: 'bg-amber-400/15 text-amber-200 ring-amber-300/25' },
  critic: { label: 'Critic', icon: Eye, cls: 'bg-violet-400/15 text-violet-200 ring-violet-300/25' }
}

const METRIC_LABEL: Record<Metric, string> = { code: 'code', gameplay: 'gameplay', style: 'style', design: 'design', motion: 'motion', performance: 'performance' }

function roleLabel(step: Pick<Step, 'role' | 'metrics'>): string {
  const r = ROLE[step.role] ?? ROLE.builder
  return step.role === 'critic' && step.metrics?.length ? `Critic · ${step.metrics.map((m) => METRIC_LABEL[m] ?? m).join(', ')}` : r.label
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

function useTaskAgent(owner: string | null | undefined, session?: string | null): AgentState {
  return plugin.useAgentStatus(owner ?? null, session ?? null)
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
  regressed: 'text-orange-300',
  reverted: 'text-ink-3'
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

function relPath(p: string, projectPath: string): string {
  const root = projectPath.replace(/\\/g, '/').replace(/\/+$/, '') + '/'
  const n = p.replace(/\\/g, '/')
  return n.startsWith(root) ? n.slice(root.length) : n
}

const PATH_TOOLS = new Set(['Read', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit'])

function ActivityRow({ item, projectPath, now, owner, done }: { item: AgentActivityItem; projectPath: string; now: number; owner: string | null; done?: boolean }) {
  const isPath = PATH_TOOLS.has(item.tool) && !!item.detail
  return (
    <div className={`flex min-w-0 items-baseline gap-2 text-[12.5px] ${done ? 'text-ink-3' : 'text-ink'}`}>
      {done ? <CircleCheck className="h-3.5 w-3.5 shrink-0 self-center text-emerald-400/70" /> : <LoaderCircle className="h-3.5 w-3.5 shrink-0 animate-spin self-center text-accent" />}
      <span className={`shrink-0 font-medium ${done ? '' : 'text-ink'}`}>{item.label}</span>
      {item.child && <span className="shrink-0 rounded bg-white/[0.06] px-1 text-[10.5px] text-ink-3">subagent</span>}
      {item.detail &&
        (isPath ? (
          <button type="button" onClick={() => plugin.openFile(item.detail, projectPath, owner)} className="min-w-0 truncate font-mono text-[11.5px] text-ink-2 underline decoration-white/20 underline-offset-2 hover:text-ink">
            {relPath(item.detail, projectPath)}
          </button>
        ) : (
          <span className="min-w-0 truncate font-mono text-[11.5px] text-ink-2">{item.detail}</span>
        ))}
      <span className="ml-auto shrink-0 pl-2 text-[11px] tabular-nums text-ink-4">{done ? ago(item.end ?? item.at, now) : took(now - item.at)}</span>
    </div>
  )
}

function AgentLive({ task, projectPath, agent, lost }: { task: Pick<Task, 'owner' | 'session'>; projectPath: string; agent: AgentState; lost?: boolean }) {
  const a = plugin.useAgentActivity(task.owner, task.session)
  const now = useNow(agent === 'working' || agent === 'needs-input')
  if (!task.owner && !task.session) return null
  const gone = agent === 'gone' || agent === null
  const state = gone ? 'gone' : a?.state ?? (agent === 'working' ? 'working' : agent === 'needs-input' ? 'waiting' : 'idle')
  const head =
    state === 'gone'
      ? { text: lost ? 'Agent session is lost' : 'Agent tab is closed', cls: lost ? 'text-red-300/80' : 'text-ink-3', box: 'border-white/[0.08] bg-white/[0.02]' }
      : state === 'working'
        ? { text: 'Agent is working', cls: 'text-accent', box: 'border-accent/30 bg-accent/[0.05]' }
        : state === 'waiting'
          ? { text: 'Agent is waiting for you', cls: 'text-amber-300', box: 'border-amber-400/40 bg-amber-400/[0.07]' }
          : a?.outcome === 'failed'
            ? { text: 'Agent stopped with an error', cls: 'text-red-300', box: 'border-red-500/30 bg-red-500/[0.05]' }
            : a?.outcome === 'interrupted'
              ? { text: 'Agent was interrupted', cls: 'text-amber-200', box: 'border-white/[0.08] bg-white/[0.02]' }
              : { text: 'Agent is idle, its turn is over', cls: 'text-ink-2', box: 'border-white/[0.08] bg-white/[0.02]' }
  const since = state === 'working' ? a?.turnAt || a?.since || 0 : state === 'waiting' ? a?.wait?.since || a?.since || 0 : a?.stopAt || a?.since || 0
  const active = a?.active ?? []
  const main = active.filter((x) => !x.child)
  const sub = active.filter((x) => x.child)
  const recent = (a?.recent ?? []).filter((x) => x.end !== null).slice(0, 4)
  const todos = a?.todos ?? []
  const doneTodos = todos.filter((t) => t.status === 'completed').length
  const owner = task.owner
  return (
    <div className={`mt-3 rounded-lg border px-3 py-2.5 ${head.box}`} data-complextask-agent={state}>
      <div className="flex items-center gap-2">
        <span className={`flex items-center gap-1.5 text-[13px] font-semibold ${head.cls}`}>
          {state === 'working' && <LiveDot />}
          {head.text}
        </span>
        {since > 0 && state !== 'gone' && <span className="text-[11.5px] tabular-nums text-ink-4">{state === 'working' || state === 'waiting' ? took(now - since) : ago(since, now)}</span>}
        {state !== 'gone' && (
          <button type="button" data-complextask-focus-agent onClick={() => plugin.focusAgent({ ptyId: task.owner, session: task.session })} className="ml-auto rounded-md px-2 py-0.5 text-[11.5px] text-ink-2 hover:bg-white/[0.06] hover:text-ink">
            Show agent
          </button>
        )}
      </div>
      {state === 'waiting' && (
        <div className="mt-1.5 text-[13px] text-amber-100">
          <span className="font-medium">{a?.wait?.label || 'Needs your answer in the agent tab'}</span>
          {a?.wait?.detail && <span className="ml-2 break-words font-mono text-[11.5px] text-amber-100/80">{a.wait.detail}</span>}
        </div>
      )}
      {state === 'working' && (
        <div className="mt-1.5 space-y-1">
          {main.map((x) => <ActivityRow key={x.id} item={x} projectPath={projectPath} now={now} owner={owner} />)}
          {sub.slice(-3).map((x) => <ActivityRow key={x.id} item={x} projectPath={projectPath} now={now} owner={owner} />)}
          {!main.length && !sub.length && <div className="text-[12.5px] text-ink-2">Thinking and writing a reply</div>}
        </div>
      )}
      {(state === 'idle' || state === 'done') && a?.lastMessage && (
        <div className="mt-1.5 line-clamp-3 whitespace-pre-wrap text-[12.5px] text-ink-2">
          <span className="text-ink-4">Last reply: </span>
          {a.lastMessage}
        </div>
      )}
      {state === 'gone' && <div className="mt-1 text-[12px] text-ink-3">{lost ? 'Its Claude session no longer exists, so this status is open on its own, not attached to an agent.' : 'Resume its Claude session and this task, its plan and status come back with it.'}</div>}
      {todos.length > 0 && state !== 'gone' && (
        <div className="mt-2 border-t border-white/[0.06] pt-1.5">
          <div className="text-[10.5px] uppercase tracking-wide text-ink-4">
            Agent todo · {doneTodos} / {todos.length}
          </div>
          <div className="mt-1 space-y-0.5">
            {todos.slice(0, 8).map((t, i) => (
              <div key={i} className={`flex min-w-0 items-center gap-1.5 text-[12px] ${t.status === 'in_progress' ? 'font-medium text-ink' : t.status === 'completed' ? 'text-ink-4 line-through' : 'text-ink-3'}`}>
                {t.status === 'completed' ? <CircleCheck className="h-3 w-3 shrink-0 text-emerald-400/70" /> : t.status === 'in_progress' ? <LoaderCircle className="h-3 w-3 shrink-0 animate-spin text-accent" /> : <Circle className="h-3 w-3 shrink-0" />}
                <span className="min-w-0 truncate">{t.text}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      {recent.length > 0 && state !== 'gone' && (
        <div className="mt-2 space-y-0.5 border-t border-white/[0.06] pt-1.5">
          {recent.map((x) => <ActivityRow key={x.id} item={x} projectPath={projectPath} now={now} owner={owner} done />)}
        </div>
      )}
      {a?.prompt && state !== 'gone' && (
        <div className="mt-2 line-clamp-2 border-t border-white/[0.06] pt-1.5 text-[11.5px] text-ink-3">
          <span className="text-ink-4">Your last message: </span>
          {a.prompt}
        </div>
      )}
    </div>
  )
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

function modelLabel(model: string): string {
  const parts = model.replace(/^claude-/i, '').replace(/\[.*\]$/, '').split('-')
  const family = parts[0] ? parts[0][0].toUpperCase() + parts[0].slice(1) : model
  const version = parts.slice(1).filter((x) => /^\d{1,2}$/.test(x)).join('.')
  return version ? `${family} ${version}` : family
}

function effortLabel(effort: string): string {
  return effort === 'xhigh' ? 'XHigh' : effort ? effort[0].toUpperCase() + effort.slice(1) : effort
}

function AgentChip({ model, effort, who, inherits }: { model: string | null | undefined; effort: string | null | undefined; who: string; inherits?: { model: boolean; effort: boolean } }) {
  if (!model && !effort) return null
  const m = model ? modelLabel(model) : ''
  const e = effort ? effortLabel(effort) : ''
  const both = !!inherits?.model && !!inherits.effort
  const text = both ? `inherits ${[m, e].filter(Boolean).join(' · ')}` : [m && inherits?.model ? `${m} inherited` : m, e && inherits?.effort ? `${e} inherited` : e].filter(Boolean).join(' · ')
  return (
    <span className="inline-flex min-w-0 max-w-full items-start gap-1 rounded bg-white/[0.05] px-1.5 py-[3px] text-[11px] font-medium leading-[14px] text-ink-2 ring-1 ring-inset ring-white/10">
      <Bot className="mt-px h-3 w-3 shrink-0" strokeWidth={2.2} />
      <span className="min-w-0 break-words">
        {who ? `${who} · ` : ''}
        {text}
      </span>
    </span>
  )
}

function stepRuns(runs: SubagentRun[], task: Pick<Task, 'id' | 'steps'>): Map<string, SubagentRun> {
  const out = new Map<string, SubagentRun>()
  const ids = new Set(task.steps.map((s) => s.id))
  for (const r of runs) {
    const forTask = /complex task ([a-z0-9][a-z0-9-]*)/.exec(r.prompt)?.[1]
    if (forTask && forTask !== task.id) continue
    const id = /You are step ([A-Za-z0-9][A-Za-z0-9_.-]*)/.exec(r.prompt)?.[1] ?? r.description.split(/\s/)[0]
    if (id && ids.has(id)) out.set(id, r)
  }
  return out
}

function OrchestratorChip({ task, projectPath }: { task: Pick<Task, 'owner' | 'session'>; projectPath: string }) {
  const launch = plugin.useAgentLaunch({ ptyId: task.owner, session: task.session }, projectPath)
  return <AgentChip model={launch.model} effort={launch.effort} who="Orchestrator" />
}

function RoleChip({ step }: { step: Pick<Step, 'role' | 'metrics'> }) {
  const r = ROLE[step.role] ?? ROLE.builder
  const Icon = r.icon
  return (
    <Chip className={`ring-1 ring-inset ${r.cls}`}>
      <Icon className="h-3 w-3" strokeWidth={2.2} />
      {roleLabel(step)}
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

function FlowNode({ step, index, findings, now, live, run, nodeRef }: { step: Step; index: number; findings: Finding[]; now: number; live: boolean; run?: SubagentRun; nodeRef: (el: HTMLDivElement | null) => void }) {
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
      data-agent={run ? [run.model, run.effort].filter(Boolean).join(' ') : ''}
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
      <div className="mt-1.5 flex flex-wrap gap-1">
        <RoleChip step={step} />
        {run && <AgentChip who="Subagent" model={run.model} effort={run.effort} inherits={{ model: run.modelInherited, effort: run.effortInherited }} />}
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

function Flowchart({ steps, findings, now, live, runs }: { steps: Step[]; findings: Finding[]; now: number; live: boolean; runs: Map<string, SubagentRun> }) {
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
                run={runs.get(s.id)}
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

const MEDIA_SOURCE: Record<AgentMedia['source'], { label: string; cls: string }> = {
  you: { label: 'You gave', cls: 'bg-sky-500/80 text-white' },
  made: { label: 'Agent made', cls: 'bg-emerald-500/80 text-white' },
  viewed: { label: 'Agent viewed', cls: 'bg-black/60 text-white/90' }
}

function MediaThumb({ item, agent, projectPath, onZoom }: { item: AgentMedia; agent: { ptyId: string | null; session: string | null }; projectPath: string; onZoom: (src: string, item: AgentMedia) => void }) {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || src) return
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return
      io.disconnect()
      void plugin.agentMediaSrc(agent, projectPath, item).then((s) => (s ? setSrc(s) : setFailed(true)))
    })
    io.observe(el)
    return () => io.disconnect()
  }, [item.id])
  const name = !item.path ? 'Pasted image' : /[\\/]tool-results[\\/]/.test(item.path) ? `${item.kind === 'video' ? 'Video' : 'Image'} from ${(item.tool.split('__').pop() || 'a tool').replace(/^mcp-/, '')}` : item.path.split(/[\\/]/).pop()
  const tone = MEDIA_SOURCE[item.source]
  return (
    <button
      ref={ref}
      type="button"
      data-complextask-media={item.source}
      title={`${tone.label}${item.tool ? ` · ${item.tool}` : ''}\n${item.path ?? 'Pasted into the chat'}\n${new Date(item.at).toLocaleString()}`}
      onClick={() => {
        if (item.path) plugin.openFile(item.path, projectPath, agent.ptyId)
        else if (src) onZoom(src, item)
      }}
      className="group relative aspect-video min-w-0 overflow-hidden rounded-md border border-white/[0.08] bg-white/[0.03] hover:border-accent/60"
    >
      {src && !failed && item.kind === 'video' ? (
        <video src={src} muted preload="metadata" className="h-full w-full object-cover" />
      ) : src && !failed ? (
        <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} className="h-full w-full object-cover" />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-[10.5px] text-ink-4">{failed ? 'Not available' : '…'}</div>
      )}
      {item.kind === 'video' && <span className="absolute right-1 top-1 rounded bg-black/60 px-1 text-[9.5px] font-medium text-white">Video</span>}
      <span className={`absolute left-1 top-1 rounded px-1 text-[9.5px] font-medium ${tone.cls}`}>{tone.label}</span>
      <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/80 to-transparent px-1.5 pb-0.5 pt-3 text-left text-[10.5px] text-white/90">{name}</span>
    </button>
  )
}

function AgentMediaSection({ task, projectPath }: { task: Task; projectPath: string }) {
  const agent = { ptyId: task.owner, session: task.session ?? null }
  const items = plugin.useAgentMedia(agent, projectPath, true)
  const [filter, setFilter] = useState<'all' | AgentMedia['source']>('all')
  const [zoom, setZoom] = useState<{ src: string; item: AgentMedia } | null>(null)
  if (!task.owner && !task.session) return null
  const list = items ?? []
  const shown = filter === 'all' ? list : list.filter((m) => m.source === filter)
  const count = (s: AgentMedia['source']): number => list.filter((m) => m.source === s).length
  return (
    <Section title="Media" count={list.length} open={false}>
      {!list.length ? (
        <div className="text-[12px] text-ink-4">{items === null ? 'The agent has no Claude session yet.' : 'No images or videos in this agent session yet.'}</div>
      ) : (
        <>
          <div className="mb-2 flex flex-wrap gap-1">
            {(['all', 'you', 'made', 'viewed'] as const).map((k) => {
              const n = k === 'all' ? list.length : count(k)
              if (k !== 'all' && !n) return null
              return (
                <button key={k} type="button" onClick={() => setFilter(k)} className={`rounded-md px-2 py-0.5 text-[11.5px] ${filter === k ? 'bg-accent/20 text-accent' : 'bg-white/[0.04] text-ink-3 hover:text-ink-2'}`}>
                  {k === 'all' ? 'All' : MEDIA_SOURCE[k].label} · {n}
                </button>
              )
            })}
          </div>
          <div className="grid grid-cols-2 gap-2 @xl:grid-cols-3 @3xl:grid-cols-4">
            {shown.map((m) => (
              <MediaThumb key={m.id} item={m} agent={agent} projectPath={projectPath} onZoom={(src, item) => setZoom({ src, item })} />
            ))}
          </div>
        </>
      )}
      {zoom && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6" onClick={() => setZoom(null)}>
          <img src={zoom.src} alt="" className="max-h-full max-w-full rounded-md shadow-2xl" />
        </div>
      )}
    </Section>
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

function Findings({ findings, projectPath, owner }: { findings: Finding[]; projectPath: string; owner: string | null }) {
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
            <Chip className="bg-white/[0.06] text-ink-2">{f.metric}</Chip>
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
          {f.files.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-x-3 font-mono text-[10.5px] text-ink-3">
              {f.files.map((file) => (
                <button key={file} type="button" data-complextask-file={file} onClick={() => plugin.openFile(file, projectPath, owner)} className="min-w-0 truncate underline decoration-white/20 underline-offset-2 hover:text-ink">
                  {file}
                </button>
              ))}
            </div>
          )}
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

function resolveMedia(html: string, projectPath: string): string {
  const root = projectPath.replace(/\\/g, '/').replace(/\/+$/, '')
  return html.replace(/\b(src|poster)=(["'])([^"']+)\2/gi, (m, attr: string, q: string, url: string) => {
    if (/^(https?:|data:|blob:|#|satura-media:)/i.test(url)) return m
    const abs = /^(\/|[A-Za-z]:[\\/])/.test(url) ? url : `${root}/${url.replace(/^\.\//, '')}`
    return `${attr}=${q}${plugin.mediaUrl(abs)}${q}`
  })
}

function SceneCardView({ option, index, view, picked }: { option: VisualOption; index: number; view: string; picked: boolean | null }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const card = useRef<SceneCard | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!ref.current) return
    const c = mountScene(ref.current, option.scene, JSON.parse(view), index * 1.9)
    card.current = c
    setError(c.error)
    return () => c.stop()
  }, [option.scene, view, index])
  useEffect(() => {
    if (picked) card.current?.pick()
  }, [picked])
  return (
    <div className={`flex min-w-0 flex-col overflow-hidden rounded-[10px] border bg-[#0b0c0f] ${picked ? 'border-accent shadow-[0_0_0_1px_var(--accent)]' : 'border-white/10'} ${picked === false ? 'opacity-40' : ''}`} data-complextask-card={option.label}>
      <div className="relative aspect-[4/3]">
        <canvas ref={ref} className="absolute inset-0 block" />
        {error && <div className="absolute inset-x-2 bottom-1.5 font-mono text-[11px] text-red-400">{error}</div>}
      </div>
      <div className={`flex items-center justify-center gap-2 border-t border-white/[0.07] px-2.5 pb-2.5 pt-2 text-center text-[14px] font-semibold ${picked ? 'text-accent' : 'text-ink'}`}>
        <span className={`inline-flex size-[18px] shrink-0 items-center justify-center rounded-[5px] font-mono text-[11px] ${picked ? 'bg-accent text-accent-fg' : 'bg-white/[0.08] text-ink-3'}`}>{index + 1}</span>
        {option.label}
      </div>
    </div>
  )
}

function VisualBlock({ task, projectPath }: { task: Task; projectPath: string }) {
  const v = task.visual
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const until = v?.until
    if (!until) return
    const t = setTimeout(() => setNow(Date.now()), Math.max(0, until - Date.now()) + 30)
    return () => clearTimeout(t)
  }, [v?.until])
  if (!v || (v.until && v.until <= now)) return null
  const options = v.options ?? []
  const view = JSON.stringify(v.view ?? null)
  const picked = v.picked ?? null
  return (
    <div className="mt-3 overflow-hidden rounded-lg border border-accent/40 bg-accent/[0.04]" data-complextask-visual>
      <div className="flex items-center gap-2 border-b border-white/[0.06] px-3 py-1.5">
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-ink">{v.title || 'From the agent'}</span>
        <span className="shrink-0 text-[11px] text-ink-3">{picked ? `Picked: ${picked}` : 'Answer in the agent tab'}</span>
      </div>
      {options.length ? (
        <div className="grid gap-2.5 p-2.5" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
          {options.map((o, i) => (
            <SceneCardView key={`${v.at}-${i}`} option={o} index={i} view={view} picked={picked ? o.label === picked : null} />
          ))}
        </div>
      ) : (
        <div className="resize-y overflow-hidden" style={{ height: 420, minHeight: 160 }}>
          <iframe title={v.title || 'Visual'} sandbox="allow-scripts" srcDoc={`<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#17181b;color:#e6e6e9;font:13px -apple-system,system-ui,sans-serif}</style>${resolveMedia(v.html, projectPath)}`} className="h-full w-full border-0 bg-transparent" />
        </div>
      )}
    </div>
  )
}

function StartingView({ owner, session, projectPath }: { owner: string; session: string | null; projectPath: string }) {
  const agent = useTaskAgent(owner, session)
  return (
    <div className="mx-auto w-full max-w-[980px] px-4 pb-8 pt-4" data-complextask-starting>
      <div className="flex items-center gap-2">
        <h1 className="min-w-0 flex-1 truncate text-[17px] font-semibold text-ink">Complex task is starting</h1>
        <Chip className="bg-white/[0.06] text-ink-2">Setting up</Chip>
      </div>
      <div className="mt-1.5">
        <OrchestratorChip task={{ owner, session }} projectPath={projectPath} />
      </div>
      <div className="mt-1 text-[12.5px] text-ink-3">The agent is reading the request, interviewing you and drafting the plan. This tab fills in as the orchestrator creates the task and moves through it.</div>
      <AgentLive task={{ owner, session }} projectPath={projectPath} agent={agent} />
      <div className="mt-3 grid grid-cols-2 gap-2 opacity-50 @2xl:grid-cols-4">
        {['Steps', 'Current step', 'Open findings', 'Blockers'].map((l) => (
          <Stat key={l} label={l} value="—" />
        ))}
      </div>
    </div>
  )
}

function TaskView({ task, projectPath, owner, lost }: { task: Task; projectPath: string; owner: string | null; lost?: boolean }) {
  const agent = useTaskAgent(task.owner, task.session)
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
  const subagents = plugin.useAgentSubagents({ ptyId: task.owner, session: task.session }, projectPath)
  const runs = useMemo(() => stepRuns(subagents, task), [subagents, task])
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
      <div className="mt-1.5">
        <OrchestratorChip task={task} projectPath={projectPath} />
      </div>
      <AgentLive task={task} projectPath={projectPath} agent={agent} lost={lost} />
      <VisualBlock task={task} projectPath={projectPath} />
      <div className="mt-3 grid grid-cols-2 gap-2 @2xl:grid-cols-4">
        <Stat label="Steps" value={`${done} / ${task.steps.length}`} />
        <Stat label="Current step" value={current ? `${current.id} · ${roleLabel(current)}` : shown === 'done' ? 'Finished' : '—'} />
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
      <AgentMediaSection task={task} projectPath={projectPath} />
      <Section title="Pipeline" count={task.steps.length}>
        {task.steps.length ? (
          <Flowchart steps={task.steps} findings={task.findings} now={now} live={live} runs={runs} />
        ) : (
          <div className="text-[12px] text-ink-4">{task.status === 'interview' ? 'Interview in progress. The plan comes next.' : 'No steps yet.'}</div>
        )}
      </Section>
      <Section title="Findings" count={task.findings.length}>
        <Findings findings={task.findings} projectPath={projectPath} owner={owner ?? task.owner} />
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

function reportName(file: string): string {
  const parts = file.replace(/\\/g, '/').split('/')
  const base = parts[parts.length - 1] ?? file
  if (/^report\.tsx$/i.test(base)) return parts.length > 1 && !/^complextask-/.test(parts[parts.length - 2] ?? '') ? parts[parts.length - 2] : 'Final report'
  return base.replace(/\.report\.tsx$/i, '').replace(/[-_]+/g, ' ')
}

const AGENT_WORD: Record<'working' | 'idle' | 'needs-input' | 'gone' | 'lost', { text: string; cls: string }> = {
  working: { text: 'Agent working', cls: 'text-accent' },
  'needs-input': { text: 'Agent waiting for you', cls: 'text-amber-300' },
  idle: { text: 'Agent idle', cls: 'text-ink-2' },
  gone: { text: 'Agent closed', cls: 'text-ink-4' },
  lost: { text: 'Session lost', cls: 'text-red-300/80' }
}

const PINNED_KEY = 'complextask.pinned'

function pinned(): Record<string, { task: string; project: string }> {
  try {
    return JSON.parse(localStorage.getItem(PINNED_KEY) || '{}') as Record<string, { task: string; project: string }>
  } catch {
    return {}
  }
}

function pin(tabId: string, task: string, project: string): void {
  const all = pinned()
  all[tabId] = { task, project }
  const keys = Object.keys(all)
  for (const k of keys.slice(0, Math.max(0, keys.length - 100))) delete all[k]
  localStorage.setItem(PINNED_KEY, JSON.stringify(all))
}

function useLost(r: { owner: string | null; session: string | null }, agent: AgentState, projectPath: string): boolean {
  const closed = agent === 'gone' || agent === null
  const exists = plugin.useSessionExists(closed ? r.session : null, projectPath)
  return closed && (!r.session || exists === false)
}

function ReportButtons({ r, projectPath, live, btn }: { r: TaskRow; projectPath: string; live: boolean; btn: string }) {
  const who = { ptyId: r.owner, session: r.session }
  return (
    <>
      {r.reports.map((f) => (
        <button
          key={f}
          type="button"
          data-complextask-hub="report"
          title={f}
          className={btn}
          onClick={() => {
            if (!live || !plugin.openWithAgent(f, projectPath, who)) plugin.openFile(f, projectPath)
          }}
        >
          <FileText className="h-3.5 w-3.5" />
          {reportName(f)}
        </button>
      ))}
    </>
  )
}

function HubCard({ r, earlier, projectPath, archived }: { r: TaskRow; earlier: TaskRow[]; projectPath: string; archived?: boolean }) {
  const agent = useTaskAgent(r.owner, r.session)
  const lost = useLost(r, agent, projectPath)
  const shown = shownStatus({ status: r.status, updatedAt: r.updatedAt, steps: Array.from({ length: r.steps }, (_, i) => ({ status: i < r.done ? 'done' : r.running && i === r.done ? 'running' : 'pending' }) as Step) }, agent)
  const tone = TASK_TONE[shown]
  const live = agent === 'working' || agent === 'idle' || agent === 'needs-input'
  const who = { ptyId: r.owner, session: r.session }
  const word = lost ? AGENT_WORD.lost : agent ? AGENT_WORD[agent] : AGENT_WORD.lost
  const can = live || lost
  const btn = 'inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium disabled:cursor-not-allowed'
  const on = 'bg-white/[0.06] text-ink hover:bg-white/[0.1]'
  const off = 'bg-white/[0.02] text-ink-4'
  const why = can ? (lost ? 'The agent session is lost, so this opens on its own' : undefined) : 'Status and plan open only next to their agent. Resume the agent first.'
  const openStatus = (): void => {
    if (lost) {
      const tab = plugin.openDetached('task', projectPath, `Status · ${r.title}`)
      if (tab) pin(tab, r.id, projectPath)
      return
    }
    plugin.focusAgent(who)
    plugin.attachToAgent('complextask', who)
  }
  const openPlan = (): void => {
    if (!r.plan) return
    if (lost) plugin.openFile(r.plan, projectPath)
    else plugin.openWithAgent(r.plan, projectPath, who)
  }
  return (
    <div className="rounded-lg border border-white/[0.07] bg-white/[0.02] px-3 py-2.5" data-complextask-hub-row={r.id} data-agent={lost ? 'lost' : agent ?? 'none'}>
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold text-ink">{r.title}</span>
        <Chip className={tone.cls}>
          {shown === 'running' && <LiveDot />}
          {tone.label}
        </Chip>
      </div>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11.5px] text-ink-3">
        <span className={word.cls}>{word.text}</span>
        <span>·</span>
        <span className="tabular-nums">
          {r.done} / {r.steps} steps
        </span>
        {r.open > 0 && (
          <>
            <span>·</span>
            <span className="text-amber-200">{r.open} open findings</span>
          </>
        )}
        <span>·</span>
        <span>{ago(r.updatedAt, Date.now())}</span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <button type="button" data-complextask-hub="status" disabled={!can} title={why} className={`${btn} ${can ? on : off}`} onClick={openStatus}>
          <ActivityIcon className="h-3.5 w-3.5" />
          Status
        </button>
        <button type="button" data-complextask-hub="plan" disabled={!can || !r.plan} title={!r.plan ? 'No plan yet' : why} className={`${btn} ${can && r.plan ? on : off}`} onClick={openPlan}>
          <Route className="h-3.5 w-3.5" />
          Plan
        </button>
        <ReportButtons r={r} projectPath={projectPath} live={live} btn={`${btn} ${on}`} />
        {!live && !lost && r.session && (
          <button type="button" data-complextask-hub="resume" className={`${btn} bg-accent/15 text-accent hover:bg-accent/25`} onClick={() => plugin.resumeAgent(r.session!, projectPath)}>
            Resume agent
          </button>
        )}
        <button
          type="button"
          data-complextask-hub={archived ? 'restore' : 'archive'}
          title={archived ? 'Back to the list' : 'Move to Archived. Nothing is deleted; to delete a task, ask the agent.'}
          className={`${btn} ml-auto bg-transparent text-ink-3 hover:bg-white/[0.06] hover:text-ink`}
          onClick={() => {
            for (const t of [r, ...earlier]) void plugin.call('archive', projectPath, { id: t.id, on: !archived })
          }}
        >
          {archived ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
          {archived ? 'Restore' : 'Archive'}
        </button>
      </div>
      {earlier.length > 0 && (
        <details className="mt-2 border-t border-white/[0.06] pt-1.5">
          <summary className="cursor-pointer text-[11.5px] text-ink-3 hover:text-ink-2">Earlier tasks of this agent · {earlier.length}</summary>
          <div className="mt-1 space-y-1">
            {earlier.map((e) => (
              <div key={e.id} className="flex flex-wrap items-center gap-1.5 text-[12px] text-ink-3" data-complextask-hub-earlier={e.id}>
                <span className="min-w-0 truncate">{e.title}</span>
                <span className={`rounded px-1 text-[10.5px] ${TASK_TONE[e.status as ShownStatus]?.cls ?? ''}`}>{TASK_TONE[e.status as ShownStatus]?.label ?? e.status}</span>
                <ReportButtons r={e} projectPath={projectPath} live={live} btn={`${btn} ${on}`} />
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  )
}

function cardsOf(rows: TaskRow[]): { main: TaskRow; earlier: TaskRow[]; at: number }[] {
  const groups = new Map<string, TaskRow[]>()
  for (const r of rows) {
    const k = r.session ? `s:${r.session}` : r.owner ? `o:${r.owner}` : `t:${r.id}`
    const list = groups.get(k) ?? []
    list.push(r)
    groups.set(k, list)
  }
  return [...groups.values()]
    .map((list) => {
      const sorted = [...list].sort((a, b) => b.createdAt - a.createdAt)
      return { main: sorted[0], earlier: sorted.slice(1), at: Math.max(...list.map((x) => x.updatedAt)) }
    })
    .sort((a, b) => b.at - a.at)
}

function TaskHub({ rows, projectPath }: { rows: TaskRow[]; projectPath: string }) {
  const active = cardsOf(rows.filter((r) => !r.archivedAt))
  const archived = cardsOf(rows.filter((r) => !!r.archivedAt))
  return (
    <div className="mx-auto w-full max-w-[760px] px-4 pb-8 pt-4" data-complextask-hub>
      <div className="mb-3 flex items-center gap-1.5 text-[13px] font-semibold text-ink-2">
        <SquareKanban className="h-4 w-4 text-accent" />
        Complex Task Manager
        <span className="rounded bg-white/[0.06] px-1.5 text-[11px] font-medium text-ink-3">{active.length}</span>
      </div>
      <div className="space-y-2">
        {active.map((c) => (
          <HubCard key={c.main.id} r={c.main} earlier={c.earlier} projectPath={projectPath} />
        ))}
        {!active.length && <div className="text-[12px] text-ink-4">No active tasks. Archived ones are below.</div>}
      </div>
      {archived.length > 0 && (
        <details className="mt-4" data-complextask-archived>
          <summary className="cursor-pointer text-[11.5px] font-semibold uppercase tracking-wide text-ink-3 hover:text-ink-2">Archived · {archived.length}</summary>
          <div className="mt-2 space-y-2 opacity-80">
            {archived.map((c) => (
              <HubCard key={c.main.id} r={c.main} earlier={c.earlier} projectPath={projectPath} archived />
            ))}
          </div>
        </details>
      )}
    </div>
  )
}

function PinnedPanel({ projectPath, tabId }: PanelProps) {
  const id = pinned()[tabId]?.task ?? null
  const [task, setTask] = useState<Task | null>(null)
  useEffect(() => {
    if (!id) return
    let alive = true
    const load = (): void => {
      void plugin.call<Task>('get', projectPath, { id }).then((t) => alive && setTask(t)).catch(() => alive && setTask(null))
    }
    load()
    const off = plugin.on<UpdateEvent>('update', (ev) => {
      if (ev.id === id) load()
    })
    return () => {
      alive = false
      off()
    }
  }, [id, projectPath])
  return (
    <div className="@container flex h-full min-h-0 bg-canvas text-ink" data-complextask-pinned={id ?? ''}>
      <style>{ANIM}</style>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {task ? <TaskView task={task} projectPath={projectPath} owner={null} lost /> : <div className="m-4 text-[12.5px] text-ink-4">{id ? 'Loading…' : 'This tab lost its task. Open it again from Complex Task.'}</div>}
      </div>
    </div>
  )
}

function ComplexTaskPanel({ projectPath, tabId }: PanelProps) {
  const owner = plugin.ownerOf(tabId)
  const session = plugin.sessionOf(tabId)
  const stateKey = keyOf(projectPath, owner)
  const s = usePanel(projectPath, owner, session)
  useEffect(() => {
    void refresh(stateKey)
  }, [stateKey, session])
  return (
    <div className="@container flex h-full min-h-0 bg-canvas text-ink" data-complextask-panel={projectPath} data-owner={owner ?? ''}>
      <style>{ANIM}</style>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {s.error && <div className="m-4 rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-200">{s.error}</div>}
        {!owner && s.rows.length ? (
          <TaskHub rows={s.rows} projectPath={projectPath} />
        ) : owner && s.task ? (
          <TaskView task={s.task} projectPath={projectPath} owner={owner} />
        ) : owner && !s.loading ? (
          <StartingView owner={owner} session={session} projectPath={projectPath} />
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
    steps: el ? [...el.querySelectorAll('[data-complextask-step]')].map((n) => `${n.getAttribute('data-complextask-step')}:${n.getAttribute('data-status')}${n.getAttribute('data-agent') ? `:${n.getAttribute('data-agent')}` : ''}`) : [],
    findings: el ? el.querySelectorAll('[data-complextask-finding]').length : 0,
    error: s.error
  }
}

export default function setup(p: RendererPlugin): void {
  plugin = p
  p.on<UpdateEvent>('update', onUpdate)
  p.panel({ id: 'manager', title: 'Complex Task Manager', icon: SquareKanban, component: ComplexTaskPanel, symbol: 'checklist', hint: 'Every complex task of the project, one per agent: opens its status, plan and reports' })
  p.panel({ id: 'complextask', title: 'Complex Task', icon: ActivityIcon, component: ComplexTaskPanel, hidden: true, looseAs: 'manager' })
  p.panel({ id: 'task', title: 'Task status', icon: ActivityIcon, component: PinnedPanel, hidden: true })
  p.handle({
    name: 'panel',
    description: 'Opens the Complex Task panel for the project (or shows the open one), selects task id when given, and returns what it shows: tasks, the selected task, its step statuses as rendered and the number of findings rows.',
    params: { id: '', waitMs: 10000 },
    async run(params, ctx) {
      const opened = p.openPanel('manager', ctx.projectRoot)
      if (!opened) throw new Error(`No workspace has ${ctx.projectRoot} open.`)
      const id = String(params.id ?? '')
      entry(ctx.projectRoot)
      await refresh(keyOf(ctx.projectRoot), id || undefined)
      const wait = Number(params.waitMs) || 10000
      await until(() => !!document.querySelector(`[data-complextask-panel="${CSS.escape(ctx.projectRoot)}"]`) && entry(ctx.projectRoot).state.loaded > 0, wait)
      await until(() => !entry(ctx.projectRoot).state.rows.length || !!document.querySelector('[data-complextask-hub-row]'), wait)
      debugLog(`[complextask] panel for ${ctx.projectRoot}: ${entry(ctx.projectRoot).state.rows.length} tasks`)
      return { ...opened, ...summary(ctx.projectRoot) }
    }
  })
}
