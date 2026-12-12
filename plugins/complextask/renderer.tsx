import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { Activity as ActivityIcon, Bot, Archive, ArchiveRestore, Route, SquareKanban, Ban, Bug, ChevronRight, Circle, CircleCheck, CirclePause, CircleX, Clock, Eye, FileText, Hammer, Image as ImageIcon, ListChecks, LoaderCircle, Palette, Search, SkipForward, Wrench, X } from 'lucide-react'
import { createPortal, debugLog, isMobileLayout, useMobileBack, type AgentActivityItem, type AgentMedia, type PanelProps, type RendererPlugin, type SubagentRun, MediaViewer } from '@satura/plugin'
import type { Finding, FindingStatus, LogEntry, Metric, Severity, Step, StepRole, StepStatus, Task, TaskRow, TaskStatus, UpdateEvent, VisualOption } from './shared'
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
    const claim = e.state.owner && !isMobileLayout() && plugin.agentAlive(e.state.owner) ? mine.filter((r) => (r.owner !== e.state.owner || (!!e.state.session && r.session !== e.state.session)) && !(r.owner && r.owner !== e.state.owner && plugin.agentAlive(r.owner))) : []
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

function clock(at: number, now: number): string {
  const d = new Date(at)
  const t = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return new Date(now).toDateString() === d.toDateString() ? t : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${t}`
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
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className={`flex items-center gap-1.5 text-[13px] font-semibold ${head.cls}`}>
          {state === 'working' && <LiveDot />}
          {head.text}
        </span>
        {since > 0 && state !== 'gone' && <span className="text-[11.5px] tabular-nums text-ink-4">{state === 'working' || state === 'waiting' ? took(now - since) : ago(since, now)}</span>}
        {state !== 'gone' && (
          <button type="button" data-complextask-focus-agent onClick={() => plugin.focusAgent({ ptyId: task.owner, session: task.session })} className={`ml-auto shrink-0 whitespace-nowrap rounded-md px-2 text-[11.5px] text-ink-2 hover:bg-white/[0.06] hover:text-ink ${isMobileLayout() ? 'min-h-[44px] bg-white/[0.05]' : 'py-0.5'}`}>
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
    <Chip className={`min-w-0 max-w-full shrink ring-1 ring-inset ${r.cls}`}>
      <Icon className="h-3 w-3 shrink-0" strokeWidth={2.2} />
      <span className="truncate" title={roleLabel(step)}>{roleLabel(step)}</span>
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

function FlowNode({ step, index, findings, now, live, run, last, open, onOpen, nodeRef }: { step: Step; index: number; findings: Finding[]; now: number; live: boolean; run?: SubagentRun; last?: LogEntry; open: boolean; onOpen: () => void; nodeRef: (el: HTMLDivElement | null) => void }) {
  const stopped = step.status === 'running' && !live
  const st = stopped ? { icon: CirclePause, cls: 'text-amber-300', label: 'Stopped' } : STEP_ICON[step.status]
  const Icon = st.icon
  const running = step.status === 'running' && live
  const span = step.startedAt && !stopped ? (step.endedAt ?? now) - step.startedAt : null
  const raised = findings.filter((f) => f.step === step.id)
  const fixing = findings.filter((f) => f.fixStep === step.id)
  const pct = step.status === 'running' && typeof step.pct === 'number' ? step.pct : null
  const tone = running ? 'border-accent/55' : stopped ? 'border-amber-400/35' : step.status === 'failed' ? 'border-red-500/45' : step.status === 'done' ? 'border-emerald-400/25' : step.status === 'blocked' ? 'border-amber-400/35' : 'border-white/[0.09]'
  const wash = running ? 'from-accent/[0.10]' : stopped || step.status === 'blocked' ? 'from-amber-400/[0.06]' : step.status === 'failed' ? 'from-red-500/[0.08]' : step.status === 'done' ? 'from-emerald-400/[0.05]' : 'from-white/[0.03]'
  return (
    <div
      ref={nodeRef}
      role="button"
      tabIndex={0}
      aria-expanded={open}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onOpen()
        }
      }}
      data-complextask-step={step.id}
      data-status={step.status}
      data-pct={pct ?? ''}
      data-agent={run ? [run.model, run.effort].filter(Boolean).join(' ') : ''}
      style={running ? { animation: 'ct-glow 2s ease-in-out infinite' } : undefined}
      className={`relative ${isMobileLayout() ? 'w-[170px]' : 'w-[220px]'} shrink-0 cursor-pointer select-none overflow-hidden rounded-xl border bg-[#1a1b1f] bg-gradient-to-b to-transparent to-60% px-3 pb-2.5 pt-2 text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_10px_24px_-14px_rgba(0,0,0,0.75)] outline-none transition-[border-color,transform] duration-150 hover:-translate-y-px hover:border-white/25 focus-visible:ring-2 focus-visible:ring-accent/60 ${wash} ${tone} ${open ? 'ring-2 ring-accent/70' : ''} ${step.status === 'pending' ? 'opacity-75' : ''}`}
    >
      {running && (
        <div className="pointer-events-none absolute inset-x-0 top-0 h-[2px] overflow-hidden">
          <div className="h-[2px] w-1/3 bg-gradient-to-r from-transparent via-accent to-transparent" style={{ animation: 'ct-sweep 1.6s linear infinite' }} />
        </div>
      )}
      <div className="flex items-center gap-1.5">
        <Icon className={`h-3.5 w-3.5 shrink-0 ${st.cls}`} strokeWidth={2.2} aria-label={st.label} />
        <span className="min-w-0 truncate font-mono text-[10.5px] text-ink-4">{index + 1} · {step.id}</span>
        <span className="flex-1" />
        {pct !== null && <span className="shrink-0 text-[10.5px] font-semibold tabular-nums text-accent">{pct}%</span>}
        {span !== null && (
          <span className="flex shrink-0 items-center gap-0.5 text-[10.5px] tabular-nums text-ink-3">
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
      {step.owns.length > 0 && (
        <div className="mt-1 truncate font-mono text-[10px] text-ink-4">
          {step.owns[0]}
          {step.owns.length > 1 ? ` +${step.owns.length - 1}` : ''}
        </div>
      )}
      {step.status === 'running' && last ? (
        <div className="mt-1.5 line-clamp-2 text-[11.5px] leading-snug text-ink-2" data-complextask-milestone>
          {last.text}
        </div>
      ) : (
        step.note && <div className={`mt-1.5 line-clamp-3 text-[11.5px] leading-snug ${step.status === 'failed' ? 'text-red-200' : 'text-ink-2'}`}>{step.note}</div>
      )}
      {(raised.length > 0 || fixing.length > 0) && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {raised.map((f) => (
            <Chip key={`r${f.id}`} className={f.status === 'fixed' ? 'bg-emerald-400/10 text-emerald-200/80' : f.status === 'wontfix' || f.status === 'reverted' ? 'bg-white/[0.04] text-ink-3' : SEVERITY[f.severity]}>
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
      {pct !== null && (
        <div className="absolute inset-x-0 bottom-0 h-[3px] bg-white/[0.06]">
          <div className="h-full bg-accent transition-all duration-500" style={{ width: `${pct}%` }} />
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

function Flowchart({ task, now, live, runs, projectPath, open, setOpen }: { task: Task; now: number; live: boolean; runs: Map<string, SubagentRun>; projectPath: string; open: string | null; setOpen: (id: string | null | ((o: string | null) => string | null)) => void }) {
  const steps = task.steps
  const findings = task.findings
  const rows = levelsOf(steps)
  const box = useRef<HTMLDivElement>(null)
  const nodes = useRef(new Map<string, HTMLDivElement>())
  const [edges, setEdges] = useState<Edge[]>([])
  const scroller = useRef<HTMLDivElement>(null)
  const centered = useRef(-1)
  const touched = useRef(false)
  const lastOf = useMemo(() => {
    const out = new Map<string, LogEntry>()
    for (const l of task.log) if (l.step) out.set(l.step, l)
    return out
  }, [task.log])
  const shape = steps.map((s) => `${s.id}<${s.after.join(',')}:${s.status}:${s.note.length}:${lastOf.get(s.id)?.at ?? 0}`).join('|')
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const pos = (n: HTMLElement): { x: number; y: number } => {
      let x = 0
      let y = 0
      let c: HTMLElement | null = n
      while (c && c !== el) {
        x += c.offsetLeft
        y += c.offsetTop
        c = c.offsetParent as HTMLElement | null
      }
      return { x, y }
    }
    const measure = (): void => {
      const at = (id: string) => {
        const n = nodes.current.get(id)
        if (!n) return null
        const p = pos(n)
        return { x: p.x + n.offsetWidth / 2, top: p.y, bottom: p.y + n.offsetHeight }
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
          const mid = Math.max(y1 + 6, to.top - 18)
          const parent = byId.get(p)!
          const state: Edge['state'] = s.status === 'running' && live ? 'live' : s.status === 'running' ? 'wait' : parent.status === 'done' || parent.status === 'skipped' ? 'done' : 'wait'
          const dx = to.x - from.x
          const k = Math.min(8, Math.abs(dx) / 2, (y2 - y1) / 4)
          const dir = Math.sign(dx)
          const d = Math.abs(dx) < 1 ? `M ${from.x} ${y1} V ${y2}` : `M ${from.x} ${y1} V ${mid - k} Q ${from.x} ${mid} ${from.x + dir * k} ${mid} H ${to.x - dir * k} Q ${to.x} ${mid} ${to.x} ${mid + k} V ${y2}`
          out.push({ from: p, to: s.id, d, state })
        }
      }
      const rank = { wait: 0, done: 1, live: 2 }
      out.sort((a, b) => rank[a.state] - rank[b.state])
      setEdges((prev) => (JSON.stringify(prev) === JSON.stringify(out) ? prev : out))
      const sc = scroller.current
      if (sc && !touched.current && sc.scrollWidth > sc.clientWidth + 1 && centered.current !== sc.scrollWidth - sc.clientWidth) {
        centered.current = sc.scrollWidth - sc.clientWidth
        const cw = sc.clientWidth
        const mid = (sc.scrollWidth - cw) / 2
        const runs = steps.filter((s) => s.status === 'running').map((s) => nodes.current.get(s.id)).filter((n): n is HTMLDivElement => !!n)
        const seen = (left: number): boolean => runs.some((n) => pos(n).x < left + cw - 24 && pos(n).x + n.offsetWidth > left + 24)
        const first = runs[0]
        sc.scrollLeft = !first || seen(mid) ? mid : Math.max(0, pos(first).x + first.offsetWidth / 2 - cw / 2)
      }
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    if (scroller.current) ro.observe(scroller.current)
    for (const n of nodes.current.values()) ro.observe(n)
    return () => ro.disconnect()
  }, [shape, live])
  useEffect(() => {
    if (open && !steps.some((s) => s.id === open)) setOpen(null)
  }, [shape])
  let n = 0
  const order = new Map(steps.map((s) => [s.id, n++]))
  const openStep = open ? steps.find((s) => s.id === open) : undefined
  const anchor = open ? nodes.current.get(open) : undefined
  return (
    <div ref={scroller} className="overflow-x-auto overflow-y-hidden pb-2" data-complextask-flow-scroll onPointerDown={() => (touched.current = true)} onWheel={() => (touched.current = true)} onTouchStart={() => (touched.current = true)}>
      <div ref={box} className="relative mx-auto flex w-max min-w-full flex-col items-center gap-9 px-1 pb-2 pt-7" data-complextask-flow>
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
              data-from={e.from}
              data-to={e.to}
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
          <div key={i} className="relative flex items-start justify-center gap-3" data-complextask-stage={i}>
            {row.length > 1 && (
              <div className="pointer-events-none absolute -top-5 left-0 right-0 flex justify-center">
                <span className="rounded-full bg-canvas px-0.5"><span className="block rounded-full bg-white/[0.06] px-2 text-[10px] font-medium uppercase tracking-wide text-ink-3">parallel × {row.length}</span></span>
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
                last={lastOf.get(s.id)}
                open={open === s.id}
                onOpen={() => setOpen((o) => (o === s.id ? null : s.id))}
                nodeRef={(el) => {
                  if (el) nodes.current.set(s.id, el)
                  else nodes.current.delete(s.id)
                }}
              />
            ))}
          </div>
        ))}
      </div>
      {openStep && anchor && (
        <StepPopover key={openStep.id} step={openStep} index={order.get(openStep.id)!} task={task} anchor={anchor} run={runs.get(openStep.id)} live={live} projectPath={projectPath} onClose={() => setOpen(null)} />
      )}
    </div>
  )
}

function StepPopover({ step, index, task, anchor, run, live, projectPath, onClose }: { step: Step; index: number; task: Task; anchor: HTMLElement; run?: SubagentRun; live: boolean; projectPath: string; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<CSSProperties | null>(null)
  const [sheet, setSheet] = useState(false)
  const view = useContext(ViewerCtx)
  const stopped = step.status === 'running' && !live
  const running = step.status === 'running' && live
  const now = useNow(running)
  const close = useRef(onClose)
  close.current = onClose
  useMobileBack(onClose, step.title)
  useLayoutEffect(() => {
    const place = (): void => {
      const pop = ref.current
      const ar = anchor.getBoundingClientRect()
      if (!ar.width) return close.current()
      const root = anchor.closest('[data-complextask-root]') as HTMLElement | null
      const pr = (root ?? document.documentElement).getBoundingClientRect()
      if (isMobileLayout()) {
        setSheet(true)
        setPos({ left: pr.left, width: pr.width, top: pr.top, height: pr.height })
        return
      }
      if (pr.width < 560) {
        setSheet(true)
        setPos({ left: pr.left, width: pr.width, bottom: Math.max(0, window.innerHeight - pr.bottom), maxHeight: Math.round(pr.height * 0.8) })
        return
      }
      setSheet(false)
      const w = Math.min(400, pr.width - 16)
      const h = pop?.scrollHeight ?? 320
      const left = Math.max(pr.left + 8, Math.min(ar.left + ar.width / 2 - w / 2, pr.right - 8 - w))
      const below = pr.bottom - ar.bottom - 14
      const above = ar.top - pr.top - 14
      if (below >= Math.min(h, 260) || below >= above) setPos({ left, width: w, top: ar.bottom + 6, maxHeight: Math.max(140, below) })
      else setPos({ left, width: w, top: Math.max(pr.top + 8, ar.top - 6 - Math.min(h, above)), maxHeight: Math.max(140, above) })
    }
    place()
    const ro = new ResizeObserver(place)
    ro.observe(anchor)
    if (ref.current) ro.observe(ref.current)
    window.addEventListener('resize', place)
    const viewing = (): boolean => !!document.querySelector('[data-complextask-viewer], [data-report-overlay]')
    const io = new IntersectionObserver((e) => {
      if (e.every((x) => !x.isIntersecting) && !viewing()) close.current()
    })
    io.observe(anchor)
    const down = (e: PointerEvent): void => {
      const t = e.target as Node
      if (ref.current?.contains(t) || anchor.contains(t)) return
      if ((t as Element).closest?.('[data-complextask-step], [data-report-overlay], [data-complextask-viewer]')) return
      if (isMobileLayout() && !anchor.closest('[data-complextask-root]')?.contains(t)) return
      close.current()
    }
    const scroll = (e: Event): void => {
      const t = e.target as Node
      if (ref.current?.contains(t)) return
      if (t instanceof Element && t.matches('[data-complextask-flow-scroll]')) return place()
      close.current()
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !viewing()) close.current()
    }
    document.addEventListener('pointerdown', down, true)
    document.addEventListener('scroll', scroll, true)
    window.addEventListener('keydown', key)
    return () => {
      ro.disconnect()
      io.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('pointerdown', down, true)
      document.removeEventListener('scroll', scroll, true)
      window.removeEventListener('keydown', key)
    }
  }, [anchor])
  const st = stopped ? { icon: CirclePause, cls: 'text-amber-300', label: 'Stopped' } : STEP_ICON[step.status]
  const Icon = st.icon
  const milestones = task.log.filter((l) => l.step === step.id).reverse()
  const raised = task.findings.filter((f) => f.step === step.id)
  const fixing = task.findings.filter((f) => f.fixStep === step.id)
  const pct = typeof step.pct === 'number' ? (step.status === 'done' ? 100 : step.pct) : null
  const timing = running
    ? `Running for ${took(now - (step.startedAt ?? now))}`
    : stopped
      ? `Stopped after ${took(Math.max(0, task.updatedAt - (step.startedAt ?? task.updatedAt)))}: its orchestrator is not running`
      : step.startedAt && step.endedAt
        ? `${st.label} · took ${took(step.endedAt - step.startedAt)}`
        : st.label
  const media = plugin.useAgentMedia({ ptyId: task.owner, session: task.session ?? null }, projectPath, !!run)
  const mine = run ? (media ?? []).filter((m) => m.agents?.includes(run.agentId)) : []
  const agent = { ptyId: task.owner, session: task.session ?? null }
  const full = sheet && isMobileLayout()
  return createPortal(
    <div
      ref={ref}
      role="dialog"
      aria-label={step.title}
      data-complextask-popover={step.id}
      data-sheet={sheet ? '' : undefined}
      style={{ position: 'fixed', visibility: pos ? 'visible' : 'hidden', ...(pos ?? { left: 0, top: 0, width: 380 }) }}
      className={`z-[60] flex flex-col overflow-hidden bg-[#1b1c20] text-ink ${full ? '' : 'border border-white/[0.1] shadow-2xl shadow-black/60'} ${full ? '' : sheet ? 'rounded-t-xl border-b-0' : 'rounded-lg'}`}
    >
      {sheet && !full && <div className="mx-auto mt-1.5 h-1 w-9 shrink-0 rounded-full bg-white/20" />}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-white/[0.06] py-1 pl-3 pr-1">
        <Icon className={`h-3.5 w-3.5 shrink-0 ${st.cls}`} strokeWidth={2.2} aria-label={st.label} />
        <span className="font-mono text-[11px] text-ink-4">
          {index + 1} · {step.id}
        </span>
        <span className="flex-1" />
        <button type="button" onClick={onClose} aria-label="Close" className={`flex items-center justify-center rounded-md text-ink-3 hover:bg-white/[0.08] hover:text-ink ${sheet ? 'h-11 w-11' : 'h-7 w-7'}`}>
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3 pt-2">
        <div className="text-[14px] font-semibold leading-snug">{step.title}</div>
        <div className="mt-1.5 flex flex-wrap gap-1">
          <RoleChip step={step} />
          {run && <AgentChip who="Subagent" model={run.model} effort={run.effort} inherits={{ model: run.modelInherited, effort: run.effortInherited }} />}
        </div>
        <div className={`mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] font-medium ${running ? 'text-accent' : stopped ? 'text-amber-200' : step.status === 'failed' ? 'text-red-300' : 'text-ink-2'}`} data-complextask-timing>
          {running && <LiveDot />}
          <span className="tabular-nums">{timing}</span>
          {step.startedAt && <span className="ml-auto text-[11.5px] font-normal tabular-nums text-ink-4">started {clock(step.startedAt, now)}</span>}
        </div>
        {pct !== null && (
          <div className="mt-2 flex items-center gap-2">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/[0.07]">
              <div className={`h-full rounded-full transition-all duration-500 ${step.status === 'done' ? 'bg-emerald-400' : 'bg-accent'}`} style={{ width: `${pct}%` }} />
            </div>
            <span className="text-[12px] font-semibold tabular-nums text-ink">{pct}%</span>
          </div>
        )}
        {step.note && <div className={`mt-2 text-[12.5px] leading-snug ${step.status === 'failed' ? 'text-red-200' : 'text-ink-2'}`}>{step.note}</div>}
        <div className="mt-3.5 text-[12px] font-semibold text-ink-2">Milestones · {milestones.length}</div>
        {milestones.length ? (
          <ol className="mt-1 space-y-1.5" data-complextask-milestones>
            {milestones.map((l, i) => (
              <li key={`${l.at}-${i}`} className="flex gap-2 text-[12.5px] leading-snug">
                <span className="w-11 shrink-0 pt-px text-[11px] tabular-nums text-ink-4">{clock(l.at, now)}</span>
                <span className={`min-w-0 flex-1 break-words ${i === 0 ? 'text-ink' : 'text-ink-2'}`}>{l.text}</span>
                {typeof l.pct === 'number' && <span className="shrink-0 pt-px text-[11px] font-medium tabular-nums text-ink-3">{l.pct}%</span>}
              </li>
            ))}
          </ol>
        ) : (
          <div className="mt-1 text-[12px] text-ink-4">{step.status === 'pending' ? 'Not started yet.' : 'No milestones logged by its subagent.'}</div>
        )}
        {mine.length > 0 && (
          <>
            <div className="mt-3.5 text-[12px] font-semibold text-ink-2">Media · {mine.length}</div>
            <div className="mt-1 grid grid-cols-3 gap-1.5">
              {mine.map((m) => (
                <MediaThumb
                  key={m.id}
                  item={m}
                  agent={agent}
                  projectPath={projectPath}
                  onZoom={(src, item) => view({ src, item })}
                />
              ))}
            </div>
          </>
        )}
        {step.owns.length > 0 && (
          <>
            <div className="mt-3.5 text-[12px] font-semibold text-ink-2">Owns</div>
            <div className="mt-1 space-y-0.5">
              {step.owns.map((o) => (
                <div key={o} className="break-all font-mono text-[11px] text-ink-3">
                  {o}
                </div>
              ))}
            </div>
          </>
        )}
        {(raised.length > 0 || fixing.length > 0) && (
          <>
            <div className="mt-3.5 text-[12px] font-semibold text-ink-2">Findings</div>
            <div className="mt-1 space-y-1">
              {[...raised, ...fixing.filter((f) => !raised.includes(f))].map((f) => (
                <div key={f.id} className="flex items-baseline gap-1.5 text-[12px]">
                  <span className="font-mono text-[11px] text-ink-3">{f.id}</span>
                  <Chip className={SEVERITY[f.severity]}>{f.severity}</Chip>
                  <span className="min-w-0 flex-1 text-ink-2">{f.title}</span>
                  <span className={`shrink-0 text-[11px] ${FINDING_TONE[f.status]}`}>{f.fixStep === step.id && f.step !== step.id ? 'to fix' : f.status}</span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>,
    document.body
  )
}

const MEDIA_SOURCE: Record<AgentMedia['source'], { label: string; cls: string }> = {
  you: { label: 'You gave', cls: 'bg-sky-500/80 text-white' },
  made: { label: 'Agent made', cls: 'bg-emerald-500/80 text-white' },
  viewed: { label: 'Agent viewed', cls: 'bg-black/60 text-white/90' }
}

function mediaName(item: AgentMedia): string {
  return !item.path ? 'Pasted image' : /[\\/]tool-results[\\/]/.test(item.path) ? `${item.kind === 'video' ? 'Video' : 'Image'} from ${(item.tool.split('__').pop() || 'a tool').replace(/^mcp-/, '')}` : item.path.split(/[\\/]/).pop() || item.path
}

interface Viewing {
  src: string
  item: AgentMedia
}

const ViewerCtx = createContext<(v: Viewing) => void>(() => undefined)

function MediaHost({ children }: { children: ReactNode }) {
  const [v, setV] = useState<Viewing | null>(null)
  return (
    <ViewerCtx.Provider value={setV}>
      {children}
      {v && (
        <div className="contents" data-complextask-viewer={v.item.kind}>
          <MediaViewer src={v.src} kind={v.item.kind === 'video' ? 'video' : 'image'} name={mediaName(v.item)} onClose={() => setV(null)} />
        </div>
      )}
    </ViewerCtx.Provider>
  )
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
  const name = mediaName(item)
  const tone = MEDIA_SOURCE[item.source]
  return (
    <button
      ref={ref}
      type="button"
      data-complextask-media={item.source}
      title={`${tone.label}${item.tool ? ` · ${item.tool}` : ''}\n${item.path ?? 'Pasted into the chat'}\n${new Date(item.at).toLocaleString()}`}
      onClick={() => {
        if (src && !failed) onZoom(src, item)
        else void plugin.agentMediaSrc(agent, projectPath, item).then((s) => (s ? onZoom(s, item) : setFailed(true)), () => setFailed(true))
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
  const view = useContext(ViewerCtx)
  if (!task.owner && !task.session) return null
  const list = (items ?? []).filter((m) => !m.agents || m.agents.includes('main'))
  const shown = filter === 'all' ? list : list.filter((m) => m.source === filter)
  const count = (s: AgentMedia['source']): number => list.filter((m) => m.source === s).length
  return (
    <Section title="Media" count={list.length} open={false}>
      {!list.length ? (
        <div className="text-[12px] text-ink-4">{items === null ? 'The agent has no Claude session yet.' : "No images or videos from the orchestrator yet. A step's own media are in its card."}</div>
      ) : (
        <>
          <div className="mb-2 flex flex-wrap gap-1">
            {(['all', 'you', 'made', 'viewed'] as const).map((k) => {
              const n = k === 'all' ? list.length : count(k)
              if (k !== 'all' && !n) return null
              return (
                <button key={k} type="button" onClick={() => setFilter(k)} className={`rounded-md px-2 text-[11.5px] ${isMobileLayout() ? 'min-h-[44px] px-3' : 'py-0.5'} ${filter === k ? 'bg-accent/20 text-accent' : 'bg-white/[0.04] text-ink-3 hover:text-ink-2'}`}>
                  {k === 'all' ? 'All' : MEDIA_SOURCE[k].label} · {n}
                </button>
              )
            })}
          </div>
          <div className="grid grid-cols-2 gap-2 @xl:grid-cols-3 @3xl:grid-cols-4">
            {shown.map((m) => (
              <MediaThumb key={m.id} item={m} agent={agent} projectPath={projectPath} onZoom={(src, item) => view({ src, item })} />
            ))}
          </div>
        </>
      )}
    </Section>
  )
}

function Section({ title, count, extra, inset, children, open: initial = true }: { title: string; count?: number; extra?: ReactNode; inset?: boolean; children: ReactNode; open?: boolean }) {
  const [open, setOpen] = useState(initial)
  return (
    <section className="mt-5" data-complextask-section={title}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={`group flex w-full items-center gap-2 text-left ${inset ? 'mx-auto max-w-[956px] px-1' : ''} ${isMobileLayout() ? 'min-h-[44px]' : 'py-1'}`}>
        <ChevronRight className={`h-3.5 w-3.5 shrink-0 text-ink-4 transition-transform group-hover:text-ink-2 ${open ? 'rotate-90' : ''}`} />
        <span className="text-[13.5px] font-semibold text-ink">{title}</span>
        {count !== undefined && <span className="text-[12.5px] tabular-nums text-ink-3">{count}</span>}
        {extra && <span className="flex min-w-0 items-center gap-1.5 truncate text-[12px] text-ink-3">{extra}</span>}
        <span className="ml-1 h-px min-w-4 flex-1 bg-white/[0.07]" />
      </button>
      {open && <div className="mt-2">{children}</div>}
    </section>
  )
}

type FindingBucket = 'open' | 'progress' | 'done'

const bucketOf = (f: Finding): FindingBucket => (f.status === 'routed' ? 'progress' : f.status === 'open' || f.status === 'regressed' ? 'open' : 'done')

const SEVERITY_ORDER: Severity[] = ['blocker', 'major', 'minor', 'polish']

function StepRef({ step, run, now, live, onStep }: { step: Step; run?: SubagentRun; now: number; live: boolean; onStep: (id: string, from: HTMLElement) => void }) {
  const stopped = step.status === 'running' && !live
  const st = stopped ? { icon: CirclePause, cls: 'text-amber-300', label: 'Stopped' } : STEP_ICON[step.status]
  const Icon = st.icon
  const running = step.status === 'running' && live
  const pct = step.status === 'running' && typeof step.pct === 'number' ? step.pct : null
  return (
    <button
      type="button"
      data-complextask-stepref={step.id}
      onClick={(e) => onStep(step.id, e.currentTarget)}
      className={`inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border px-2 text-left text-[12px] hover:bg-white/[0.06] ${running ? 'border-accent/40 bg-accent/[0.07]' : 'border-white/[0.08] bg-white/[0.03]'} ${isMobileLayout() ? 'min-h-[44px]' : 'py-1'}`}
    >
      <Icon className={`h-3.5 w-3.5 shrink-0 ${st.cls}`} strokeWidth={2.2} aria-label={st.label} />
      <span className="shrink-0 font-mono text-[11px] text-ink-3">{step.id}</span>
      <span className="min-w-0 truncate font-medium text-ink">{step.title}</span>
      {run?.model && <span className="shrink-0 text-[11px] text-ink-3">{modelLabel(run.model)}</span>}
      {pct !== null && <span className="shrink-0 text-[11px] font-semibold tabular-nums text-accent">{pct}%</span>}
      {running && step.startedAt && <span className="shrink-0 text-[11px] tabular-nums text-ink-3">{took(now - step.startedAt)}</span>}
    </button>
  )
}

function FindingRow({ f, task, runs, now, live, projectPath, owner, onStep }: { f: Finding; task: Task; runs: Map<string, SubagentRun>; now: number; live: boolean; projectPath: string; owner: string | null; onStep: (id: string, from: HTMLElement) => void }) {
  const bucket = bucketOf(f)
  const from = task.steps.find((s) => s.id === f.step)
  const fixer = f.fixStep ? task.steps.find((s) => s.id === f.fixStep) : undefined
  const done = bucket === 'done'
  return (
    <div className={`px-3 py-2.5 ${done ? 'opacity-75' : ''}`} data-complextask-finding={f.id} data-bucket={bucket}>
      <div className="flex items-start gap-2">
        <Chip className={SEVERITY[f.severity]}>{f.severity}</Chip>
        <span className={`min-w-0 flex-1 pt-px text-[13px] leading-snug ${done ? 'text-ink-2' : 'text-ink'}`}>{f.title}</span>
        {f.status === 'regressed' && <Chip className="bg-orange-400/15 text-orange-200">regressed</Chip>}
        <span className="shrink-0 pt-0.5 font-mono text-[11px] text-ink-4">{f.id}</span>
      </div>
      {!done && (f.evidence || f.target) && (
        <div className="mt-1.5 space-y-0.5 text-[12px] leading-snug text-ink-3">
          {f.evidence && <div>Seen: <span className="text-ink-2">{f.evidence}</span></div>}
          {f.target && <div>Target: <span className="text-ink-2">{f.target}</span></div>}
        </div>
      )}
      {!done && f.files.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-x-3 font-mono text-[11px] text-ink-3">
          {f.files.map((file) => (
            <button key={file} type="button" data-complextask-file={file} onClick={() => plugin.openFile(file, projectPath, owner)} className={`min-w-0 truncate text-left underline decoration-white/20 underline-offset-2 hover:text-ink ${isMobileLayout() ? 'min-h-[44px]' : ''}`}>
              {file}
            </button>
          ))}
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[12px] text-ink-3">
        {bucket === 'progress' && (fixer ? <><span>Fixing:</span><StepRef step={fixer} run={runs.get(fixer.id)} now={now} live={live} onStep={onStep} /></> : <span className="text-amber-200/90">Routed, no step named</span>)}
        {bucket === 'open' && <span className="text-amber-200/90">{f.status === 'regressed' ? 'Came back after a fix, not assigned yet' : 'Not assigned yet'}</span>}
        {done && <span className={FINDING_TONE[f.status]}>{f.status === 'fixed' ? 'Fixed' : f.status === 'wontfix' ? "Won't fix" : 'Reverted'}{fixer ? ` in ${fixer.id}` : ''}</span>}
        {done && f.note && <span className="min-w-0 text-ink-3">· {f.note}</span>}
        {from && (
          <span className="ml-auto inline-flex items-center gap-1 text-[11.5px] text-ink-4">
            from
            <button type="button" onClick={(e) => onStep(from.id, e.currentTarget)} className={`rounded px-1 font-mono text-ink-3 hover:bg-white/[0.06] hover:text-ink ${isMobileLayout() ? 'min-h-[44px] min-w-[44px] bg-white/[0.04]' : ''}`}>
              {from.id}
            </button>
            · {f.metric}
          </span>
        )}
      </div>
      {!done && f.note && <div className="mt-1 text-[12px] text-ink-3">{f.note}</div>}
    </div>
  )
}

function FindingGroup({ title, dot, list, initial, children }: { title: string; dot: string; list: Finding[]; initial: boolean; children: (f: Finding) => ReactNode }) {
  const [open, setOpen] = useState(initial)
  return (
    <div className="mt-2 first:mt-0" data-complextask-findings-group={title}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={`group flex w-full items-center gap-2 rounded-md px-1 text-left hover:bg-white/[0.03] ${isMobileLayout() ? 'min-h-[44px]' : 'py-1'}`}>
        <ChevronRight className={`h-3.5 w-3.5 shrink-0 text-ink-4 transition-transform ${open ? 'rotate-90' : ''}`} />
        <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
        <span className="text-[12.5px] font-semibold text-ink-2">{title}</span>
        <span className="text-[12px] tabular-nums text-ink-4">{list.length}</span>
      </button>
      {open && <div className="mt-1 divide-y divide-white/[0.05] overflow-hidden rounded-lg border border-white/[0.07] bg-white/[0.02]">{list.map(children)}</div>}
    </div>
  )
}

function Findings({ task, runs, now, live, projectPath, owner, onStep }: { task: Task; runs: Map<string, SubagentRun>; now: number; live: boolean; projectPath: string; owner: string | null; onStep: (id: string, from: HTMLElement) => void }) {
  if (!task.findings.length) return <div className="text-[12px] text-ink-4">No findings from the critics yet.</div>
  const sorted = [...task.findings].sort((a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) || a.at - b.at)
  const groups: { key: FindingBucket; title: string; dot: string; initial: boolean }[] = [
    { key: 'open', title: 'Open', dot: 'bg-amber-300', initial: true },
    { key: 'progress', title: 'In progress', dot: 'bg-accent', initial: true },
    { key: 'done', title: 'Done', dot: 'bg-emerald-400', initial: false }
  ]
  const row = (f: Finding) => <FindingRow key={f.id} f={f} task={task} runs={runs} now={now} live={live} projectPath={projectPath} owner={owner} onStep={onStep} />
  return (
    <div>
      {groups.map((g) => {
        const list = sorted.filter((f) => bucketOf(f) === g.key)
        return list.length ? (
          <FindingGroup key={g.key} title={g.title} dot={g.dot} list={list} initial={g.initial}>
            {row}
          </FindingGroup>
        ) : null
      })}
    </div>
  )
}

function OrchestratorLog({ task, now }: { task: Task; now: number }) {
  const [all, setAll] = useState(false)
  const lines = task.log.filter((l) => !l.step).reverse()
  if (!lines.length) return <div className="text-[12px] text-ink-4">No milestones yet. The orchestrator writes one at each key point of the task.</div>
  const shown = all ? lines : lines.slice(0, 8)
  return (
    <div data-complextask-log>
      <ol className="overflow-hidden rounded-lg border border-white/[0.06] bg-white/[0.02]">
        {shown.map((l, i) => (
          <li key={`${l.at}-${i}`} className="flex gap-3 border-b border-white/[0.05] px-3 py-2 last:border-b-0">
            <span className="w-[52px] shrink-0 pt-[2px] text-[11.5px] tabular-nums text-ink-4" title={new Date(l.at).toLocaleString()}>
              {clock(l.at, now)}
            </span>
            <span className={`min-w-0 flex-1 whitespace-pre-wrap break-words text-[13px] leading-relaxed ${i === 0 ? 'text-ink' : 'text-ink-2'}`}>{l.text}</span>
          </li>
        ))}
      </ol>
      {lines.length > 8 && (
        <button type="button" onClick={() => setAll(!all)} className={`mt-1.5 rounded-md px-2 text-[12px] text-ink-3 hover:bg-white/[0.06] hover:text-ink-2 ${isMobileLayout() ? 'min-h-[44px]' : 'py-1'}`}>
          {all ? 'Show the latest 8' : `Show all ${lines.length}`}
        </button>
      )}
    </div>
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

function usePhoneFrameHtml(html: string, projectPath: string): string | null {
  const phone = isMobileLayout()
  const [out, setOut] = useState<string | null>(phone ? null : html)
  useEffect(() => {
    if (!phone) return setOut(html)
    let alive = true
    setOut(null)
    const root = projectPath.replace(/\\/g, '/').replace(/\/+$/, '')
    const urls = [...new Set([...html.matchAll(/\b(?:src|poster)=(["'])([^"']+)\1/gi)].map((m) => m[2]).filter((u) => !/^(https?:|data:|blob:|#)/i.test(u)))]
    const inline = async (url: string): Promise<[string, string | null]> => {
      const abs = /^(\/|[A-Za-z]:[\\/])/.test(url) ? url : `${root}/${url.replace(/^\.\//, '')}`
      const kind = /\.(mp4|webm|mov|m4v)$/i.test(abs) ? 'video' : 'image'
      const src = await plugin.agentMediaSrc({ ptyId: null, session: null }, projectPath, { id: abs, kind, source: 'made', at: 0, path: abs, tool: '' } as AgentMedia).catch(() => null)
      if (!src || kind === 'video') return [url, src]
      return [
        url,
        await new Promise<string | null>((res) => {
          const im = new Image()
          im.onload = () => {
            try {
              const c = document.createElement('canvas')
              c.width = im.naturalWidth || 300
              c.height = im.naturalHeight || 150
              c.getContext('2d')!.drawImage(im, 0, 0, c.width, c.height)
              res(c.toDataURL('image/png'))
            } catch {
              res(null)
            }
          }
          im.onerror = () => res(null)
          im.src = src
        })
      ]
    }
    void Promise.all(urls.map(inline)).then((pairs) => {
      if (!alive) return
      const map = new Map(pairs.filter((p): p is [string, string] => !!p[1]))
      setOut(html.replace(/\b(src|poster)=(["'])([^"']+)\2/gi, (m, attr: string, q: string, url: string) => (map.has(url) ? `${attr}=${q}${map.get(url)}${q}` : m)))
    })
    return () => {
      alive = false
    }
  }, [html, projectPath, phone])
  return out
}

function SceneCardView({ option, index, view, picked, onExpand, big }: { option: VisualOption; index: number; view: string; picked: boolean | null; onExpand?: (el: HTMLElement) => void; big?: boolean }) {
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
    <div
      className={`flex min-w-0 flex-col overflow-hidden rounded-[10px] border bg-[#0b0c0f] ${big ? 'h-full' : ''} ${picked ? 'border-accent shadow-[0_0_0_1px_var(--accent)]' : 'border-white/10'} ${picked === false ? 'opacity-40' : ''} ${onExpand ? 'cursor-pointer' : ''}`}
      data-complextask-card={option.label}
      {...(onExpand ? { role: 'button', tabIndex: 0, 'aria-label': `${option.label}, full size`, onClick: (e: { currentTarget: HTMLElement }) => onExpand(e.currentTarget) } : {})}
    >
      <div className={`relative ${big ? 'min-h-0 flex-1' : 'aspect-[4/3]'}`}>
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

function SceneFull({ option, index, view, picked, from, onClose }: { option: VisualOption; index: number; view: string; picked: boolean | null; from: HTMLElement; onClose: () => void }) {
  const [rect, setRect] = useState<CSSProperties | null>(null)
  useMobileBack(onClose, option.label)
  useLayoutEffect(() => {
    const place = (): void => {
      const root = (from.closest('[data-complextask-root]') as HTMLElement | null) ?? document.documentElement
      const r = root.getBoundingClientRect()
      setRect({ left: r.left, top: r.top, width: r.width, height: r.height })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [from])
  return createPortal(
    <div role="dialog" aria-label={option.label} data-complextask-card-full={option.label} style={{ position: 'fixed', visibility: rect ? 'visible' : 'hidden', ...(rect ?? { left: 0, top: 0, width: 0, height: 0 }) }} className="z-[60] flex flex-col bg-canvas p-3">
      <SceneCardView option={option} index={index} view={view} picked={picked} big />
    </div>,
    document.body
  )
}

function VisualBlock({ task, projectPath, agent }: { task: Task; projectPath: string; agent: AgentState }) {
  const v = task.visual
  const [now, setNow] = useState(() => Date.now())
  const [full, setFull] = useState<{ index: number; from: HTMLElement } | null>(null)
  useEffect(() => {
    const until = v?.until
    if (!until) return
    const t = setTimeout(() => setNow(Date.now()), Math.max(0, until - Date.now()) + 30)
    return () => clearTimeout(t)
  }, [v?.until])
  useEffect(() => setFull(null), [v?.at])
  const frameHtml = usePhoneFrameHtml(v && !v.options?.length ? (isMobileLayout() ? v.html : resolveMedia(v.html, projectPath)) : '', projectPath)
  if (!v || (v.until && v.until <= now)) return null
  const options = v.options ?? []
  const view = JSON.stringify(v.view ?? null)
  const picked = v.picked ?? null
  const phone = isMobileLayout()
  const alive = agent === 'working' || agent === 'idle' || agent === 'needs-input'
  const shown = full ? options[full.index] : undefined
  const frame = options.length ? '' : frameHtml
  return (
    <div className="mt-3 overflow-hidden rounded-lg border border-accent/40 bg-accent/[0.04]" data-complextask-visual>
      <div className="flex items-center gap-2 border-b border-white/[0.06] px-3 py-1.5">
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-semibold text-ink">{v.title || 'From the agent'}</span>
        {picked ? (
          <span className="shrink-0 text-[11px] text-ink-3">Picked: {picked}</span>
        ) : phone && alive ? (
          <button type="button" data-complextask-answer onClick={() => plugin.focusAgent({ ptyId: task.owner, session: task.session ?? null })} className="-my-1 min-h-[44px] shrink-0 rounded-md px-2 text-[12px] font-medium text-accent hover:bg-white/[0.06]">
            Answer in the agent tab
          </button>
        ) : (
          <span className="shrink-0 text-[11px] text-ink-3">Answer in the agent tab</span>
        )}
      </div>
      {options.length ? (
        <div className="flex snap-x snap-mandatory gap-2.5 overflow-x-auto overscroll-x-contain p-2.5 @lg:grid @lg:overflow-visible" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }} data-complextask-cards>
          {options.map((o, i) => (
            <div key={`${v.at}-${i}`} className={`shrink-0 snap-center @lg:w-auto @lg:max-w-none ${options.length > 1 ? 'w-[78%] max-w-[320px]' : 'w-full'}`}>
              <SceneCardView option={o} index={i} view={view} picked={picked ? o.label === picked : null} onExpand={phone ? (from) => setFull({ index: i, from }) : undefined} />
            </div>
          ))}
        </div>
      ) : (
        <div className={phone ? 'overflow-hidden' : 'resize-y overflow-hidden'} style={{ height: phone ? 'min(420px, 60vh)' : 420, minHeight: 160 }}>
          {frame === null ? (
            <LoadBar label="Loading the images" />
          ) : (
            <iframe title={v.title || 'Visual'} sandbox="allow-scripts" srcDoc={`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;background:#17181b;color:#e6e6e9;font:13px -apple-system,system-ui,sans-serif}img,video{max-width:100%;height:auto}</style>${frame}`} className="h-full w-full border-0 bg-transparent" />
          )}
        </div>
      )}
      {full && shown && <SceneFull option={shown} index={full.index} view={view} picked={picked ? shown.label === picked : null} from={full.from} onClose={() => setFull(null)} />}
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
      <div className="mt-3 grid grid-cols-1 gap-2 opacity-50 @[300px]:grid-cols-2 @2xl:grid-cols-4">
        {['Steps', 'Current step', 'Open findings', 'Blockers'].map((l) => (
          <Stat key={l} label={l} value="—" />
        ))}
      </div>
    </div>
  )
}

function TaskView({ task, projectPath, owner, lost }: { task: Task; projectPath: string; owner: string | null; lost?: boolean }) {
  const agent = useTaskAgent(task.owner, task.session)
  const shown = shownStatus(task, lost ? 'gone' : agent)
  const live = shown === 'running' || shown === 'waiting'
  const running = live && task.steps.some((s) => s.status === 'running')
  const now = useNow(running)
  const done = task.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length
  const failed = task.steps.filter((s) => s.status === 'failed').length
  const open = task.findings.filter((f) => f.status === 'open' || f.status === 'regressed')
  const blockers = task.findings.filter((f) => f.severity === 'blocker' && bucketOf(f) !== 'done').length
  const pct = task.steps.length ? Math.round((done / task.steps.length) * 100) : 0
  const current = task.steps.find((s) => s.status === 'running')
  const tone = TASK_TONE[shown]
  const reportPath = task.plan ? task.plan.replace(/[^/\\]*$/, 'report.tsx') : null
  const subagents = plugin.useAgentSubagents({ ptyId: task.owner, session: task.session }, projectPath)
  const runs = useMemo(() => stepRuns(subagents, task), [subagents, task])
  const [openStep, setOpenStep] = useState<string | null>(null)
  const showStep = (id: string, from: HTMLElement): void => {
    const node = from.closest('[data-complextask-root]')?.querySelector<HTMLElement>(`[data-complextask-step="${CSS.escape(id)}"]`)
    if (!node) return
    setOpenStep(null)
    node.scrollIntoView({ block: 'center', inline: 'center' })
    setTimeout(() => setOpenStep(id), 120)
  }
  return (
    <div className="w-full pb-8 pt-4" data-complextask-task={task.id} data-status={task.status}>
      <div className="mx-auto w-full max-w-[980px] px-4">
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
      <VisualBlock task={task} projectPath={projectPath} agent={lost ? 'gone' : agent} />
      <div className="mt-3 grid grid-cols-1 gap-2 @[300px]:grid-cols-2 @2xl:grid-cols-4">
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
      <Section title="Log" count={task.log.filter((l) => !l.step).length}>
        <OrchestratorLog task={task} now={now} />
      </Section>
      </div>
      <div className={task.steps.length ? 'px-3' : 'mx-auto max-w-[980px] px-4'}>
        <Section title="Pipeline" count={task.steps.length} inset={task.steps.length > 0}>
          {task.steps.length ? (
            <Flowchart task={task} now={now} live={live} runs={runs} projectPath={projectPath} open={openStep} setOpen={setOpenStep} />
          ) : (
            <div className="text-[12px] text-ink-4">{task.status === 'interview' ? 'Interview in progress. The plan comes next.' : 'No steps yet.'}</div>
          )}
        </Section>
      </div>
      <div className="mx-auto w-full max-w-[980px] px-4">
      <AgentMediaSection task={task} projectPath={projectPath} />
      <Section
        title="Findings"
        count={task.findings.length}
        extra={
          task.findings.length > 0 && (
            <>
              <span className="text-ink-4">·</span>
              {(() => {
                const o = task.findings.filter((f) => bucketOf(f) === 'open').length
                const p = task.findings.filter((f) => bucketOf(f) === 'progress').length
                return !o && !p ? <span className="text-emerald-300/80">all closed</span> : <>{o > 0 && <span className="text-amber-200/90">{o} open</span>}{o > 0 && p > 0 && <span className="text-ink-4">·</span>}{p > 0 && <span className="text-accent">{p} in progress</span>}</>
              })()}
              {blockers > 0 && <span className="text-red-300">· {blockers} blocker{blockers > 1 ? 's' : ''}</span>}
            </>
          )
        }
      >
        <Findings task={task} runs={runs} now={now} live={live} projectPath={projectPath} owner={owner ?? task.owner} onStep={showStep} />
      </Section>
      {task.brief && (
        <Section title="Brief" open={false}>
          <div className="whitespace-pre-wrap rounded-lg bg-white/[0.025] px-3 py-2 text-[12px] leading-relaxed text-ink-2">{task.brief}</div>
        </Section>
      )}
      </div>
    </div>
  )
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'warn' | 'error' }) {
  return (
    <div className="rounded-lg border border-white/[0.06] bg-white/[0.025] px-3 py-2">
      <div className="text-[11.5px] text-ink-3">{label}</div>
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
  void plugin.call('pin', project, { tab: tabId, task }).catch(() => {})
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
            if (isMobileLayout() || !live || !plugin.openWithAgent(f, projectPath, who)) plugin.openFile(f, projectPath)
          }}
        >
          <FileText className="h-3.5 w-3.5" />
          {reportName(f)}
        </button>
      ))}
    </>
  )
}

function HubCard({ r, earlier, projectPath, archived, onOpen }: { r: TaskRow; earlier: TaskRow[]; projectPath: string; archived?: boolean; onOpen?: (id: string) => void }) {
  const agent = useTaskAgent(r.owner, r.session)
  const lost = useLost(r, agent, projectPath)
  const [failed, setFailed] = useState<string | null>(null)
  const shown = shownStatus({ status: r.status, updatedAt: r.updatedAt, steps: Array.from({ length: r.steps }, (_, i) => ({ status: i < r.done ? 'done' : r.running && i === r.done ? 'running' : 'pending' }) as Step) }, lost ? 'gone' : agent)
  const tone = TASK_TONE[shown]
  const live = agent === 'working' || agent === 'idle' || agent === 'needs-input'
  const who = { ptyId: r.owner, session: r.session }
  const word = lost ? AGENT_WORD.lost : agent ? AGENT_WORD[agent] : AGENT_WORD.lost
  const phone = isMobileLayout() && !!onOpen
  const can = phone || live || lost
  const btn = `inline-flex items-center gap-1 rounded-md font-medium disabled:cursor-not-allowed ${isMobileLayout() ? 'min-h-[44px] px-3 text-[13px]' : 'px-2 py-1 text-[12px]'}`
  const on = 'bg-white/[0.06] text-ink hover:bg-white/[0.1]'
  const off = 'bg-white/[0.02] text-ink-4'
  const why = can ? (lost && !phone ? 'The agent session is lost, so this opens on its own' : undefined) : 'Status and plan open only next to their agent. Resume the agent first.'
  const openStatus = (): void => {
    if (phone) return onOpen!(r.id)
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
    if (phone || lost) plugin.openFile(r.plan, projectPath)
    else plugin.openWithAgent(r.plan, projectPath, who)
  }
  const resume = (): void => {
    setFailed(null)
    if (!phone) {
      plugin.resumeAgent(r.session!, projectPath)
      return
    }
    void plugin.call('resume', projectPath, { session: r.session }).catch((e: Error) => setFailed(`Resume didn't go through: ${e.message}`))
  }
  const head = phone ? { role: 'button', tabIndex: 0, 'data-complextask-hub-open': r.id, onClick: () => onOpen!(r.id) } : {}
  return (
    <div className="rounded-lg border border-white/[0.07] bg-white/[0.02] px-3 py-2.5" data-complextask-hub-row={r.id} data-agent={lost ? 'lost' : agent ?? 'none'}>
      <div className={phone ? 'cursor-pointer' : ''} {...head}>
        <div className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold text-ink">{r.title}</span>
          <Chip className={tone.cls}>
            {shown === 'running' && <LiveDot />}
            {tone.label}
          </Chip>
          {phone && <ChevronRight className="h-4 w-4 shrink-0 text-ink-4" />}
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
              <span className="text-amber-200">{r.open} open</span>
            </>
          )}
          {(r.fixing ?? 0) > 0 && (
            <>
              <span>·</span>
              <span className="text-accent">{r.fixing} in progress</span>
            </>
          )}
          <span>·</span>
          <span>{ago(r.updatedAt, Date.now())}</span>
        </div>
        {r.steps > 0 && (
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/[0.06]">
            <div className={`h-full rounded-full ${shown === 'done' ? 'bg-emerald-400/80' : r.status === 'failed' ? 'bg-red-400/80' : 'bg-accent/80'}`} style={{ width: `${Math.round((r.done / r.steps) * 100)}%` }} />
          </div>
        )}
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <button type="button" data-complextask-hub="status" disabled={!can} title={why} className={`${btn} ${can ? on : off}`} onClick={openStatus}>
          <ActivityIcon className="h-3.5 w-3.5" />
          Status
        </button>
        {(!phone || r.plan) && (
          <button type="button" data-complextask-hub="plan" disabled={!can || !r.plan} title={!r.plan ? 'No plan yet' : why} className={`${btn} ${can && r.plan ? on : off}`} onClick={openPlan}>
            <Route className="h-3.5 w-3.5" />
            Plan
          </button>
        )}
        <ReportButtons r={r} projectPath={projectPath} live={live} btn={`${btn} ${on}`} />
        {!live && !lost && r.session && (
          <button type="button" data-complextask-hub="resume" className={`${btn} bg-accent/15 text-accent hover:bg-accent/25`} onClick={resume}>
            Resume agent
          </button>
        )}
        <button
          type="button"
          data-complextask-hub={archived ? 'restore' : 'archive'}
          aria-label={archived ? 'Restore' : 'Archive'}
          title={archived ? 'Back to the list' : 'Move to Archived. Nothing is deleted; to delete a task, ask the agent.'}
          className={`${btn} ml-auto bg-transparent text-ink-3 hover:bg-white/[0.06] hover:text-ink ${isMobileLayout() ? 'min-w-[44px] justify-center' : ''}`}
          onClick={() => {
            setFailed(null)
            for (const t of [r, ...earlier]) void plugin.call('archive', projectPath, { id: t.id, on: !archived }).catch((e: Error) => setFailed(`${archived ? 'Restore' : 'Archive'} didn't go through: ${e.message}`))
          }}
        >
          {archived ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
          {!isMobileLayout() && (archived ? 'Restore' : 'Archive')}
        </button>
      </div>
      {failed && <div className="mt-1.5 text-[12px] text-red-300" data-complextask-hub-error>{failed}</div>}
      {earlier.length > 0 && (
        <details className="mt-2 border-t border-white/[0.06] pt-1.5">
          <summary className={`cursor-pointer text-[11.5px] text-ink-3 hover:text-ink-2 ${isMobileLayout() ? 'flex min-h-[44px] items-center' : ''}`}>Earlier tasks of this agent · {earlier.length}</summary>
          <div className="mt-1 space-y-1">
            {earlier.map((e) => (
              <div key={e.id} className="flex flex-wrap items-center gap-1.5 text-[12px] text-ink-3" data-complextask-hub-earlier={e.id}>
                {phone ? (
                  <button type="button" data-complextask-hub-open={e.id} onClick={() => onOpen!(e.id)} className="flex min-h-[44px] min-w-0 items-center gap-1 truncate text-left text-ink-2">
                    <span className="min-w-0 truncate">{e.title}</span>
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-4" />
                  </button>
                ) : (
                  <span className="min-w-0 truncate">{e.title}</span>
                )}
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

function ArchivedView({ cards, projectPath, onOpen, onBack }: { cards: ReturnType<typeof cardsOf>; projectPath: string; onOpen?: (id: string) => void; onBack: () => void }) {
  useMobileBack(onBack, 'Archived')
  return (
    <div className="mx-auto w-full max-w-[760px] px-4 pb-8 pt-4" data-complextask-archived-view>
      <div className="mb-3 flex items-center gap-2">
        <Archive className="h-4 w-4 text-ink-3" />
        <span className="text-[15px] font-semibold text-ink">Archived</span>
        <span className="text-[13px] tabular-nums text-ink-3">{cards.length}</span>
      </div>
      <div className="space-y-2">
        {cards.map((c) => (
          <HubCard key={c.main.id} r={c.main} earlier={c.earlier} projectPath={projectPath} archived onOpen={onOpen} />
        ))}
      </div>
    </div>
  )
}

function TaskHub({ rows, projectPath, onOpen }: { rows: TaskRow[]; projectPath: string; onOpen?: (id: string) => void }) {
  const active = cardsOf(rows.filter((r) => !r.archivedAt))
  const archived = cardsOf(rows.filter((r) => !!r.archivedAt))
  const [inArchive, setInArchive] = useState(false)
  const phone = isMobileLayout()
  useEffect(() => {
    if (!archived.length) setInArchive(false)
  }, [archived.length])
  if (phone && inArchive && archived.length) return <ArchivedView cards={archived} projectPath={projectPath} onOpen={onOpen} onBack={() => setInArchive(false)} />
  return (
    <div className="mx-auto w-full max-w-[760px] px-4 pb-8 pt-4" data-complextask-hub>
      <div className="mb-3 flex items-center gap-2">
        <SquareKanban className="h-4 w-4 text-accent" />
        <span className="text-[15px] font-semibold text-ink">Complex tasks</span>
        <span className="text-[13px] tabular-nums text-ink-3">{active.length}</span>
      </div>
      <div className="space-y-2">
        {active.map((c) => (
          <HubCard key={c.main.id} r={c.main} earlier={c.earlier} projectPath={projectPath} onOpen={onOpen} />
        ))}
        {!active.length && <div className="text-[12px] text-ink-4">{archived.length ? 'No active tasks. Archived ones are below.' : 'No active tasks.'}</div>}
      </div>
      {archived.length > 0 &&
        (phone ? (
          <button type="button" data-complextask-archived onClick={() => setInArchive(true)} className="mt-4 flex min-h-[44px] w-full items-center gap-2 rounded-lg border border-white/[0.07] bg-white/[0.02] px-3 text-left">
            <Archive className="h-4 w-4 shrink-0 text-ink-3" />
            <span className="text-[13px] font-semibold text-ink-2">Archived</span>
            <span className="text-[13px] tabular-nums text-ink-3">{archived.length}</span>
            <ChevronRight className="ml-auto h-4 w-4 shrink-0 text-ink-4" />
          </button>
        ) : (
          <details className="mt-4" data-complextask-archived>
            <summary className="cursor-pointer text-[13px] font-semibold text-ink-2 hover:text-ink">Archived <span className="font-normal tabular-nums text-ink-3">{archived.length}</span></summary>
            <div className="mt-2 space-y-2 opacity-80">
              {archived.map((c) => (
                <HubCard key={c.main.id} r={c.main} earlier={c.earlier} projectPath={projectPath} archived />
              ))}
            </div>
          </details>
        ))}
    </div>
  )
}

function LoadBar({ label }: { label: string }) {
  return (
    <div className="mx-auto w-full max-w-[420px] px-6 pt-10" data-complextask-loading>
      <div className="text-[12.5px] text-ink-3">{label}</div>
      <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/[0.06]">
        <div className="h-full w-1/3 rounded-full bg-accent" style={{ animation: 'ct-sweep 1.4s linear infinite' }} />
      </div>
    </div>
  )
}

function Retry({ text, tone = 'error', onRetry }: { text: string; tone?: 'error' | 'plain'; onRetry: () => unknown }) {
  const [busy, setBusy] = useState(false)
  return (
    <div className={`m-4 rounded-lg border px-3 py-2.5 ${tone === 'error' ? 'border-red-500/25 bg-red-500/10' : 'border-white/[0.08] bg-white/[0.03]'}`} data-complextask-retry={tone}>
      <div className={`text-[12.5px] ${tone === 'error' ? 'text-red-200' : 'text-ink-2'}`}>{text}</div>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setBusy(true)
          void Promise.resolve(onRetry()).finally(() => setBusy(false))
        }}
        className={`mt-2 rounded-md bg-white/[0.08] px-3 text-[12.5px] font-medium text-ink hover:bg-white/[0.12] disabled:opacity-60 ${isMobileLayout() ? 'min-h-[44px]' : 'py-1'}`}
      >
        {busy ? 'Trying again…' : 'Try again'}
      </button>
    </div>
  )
}

function TaskDetail({ id, projectPath, onBack }: { id: string; projectPath: string; onBack: () => void }) {
  const [task, setTask] = useState<Task | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [seq, setSeq] = useState(0)
  const agent = useTaskAgent(task?.owner, task?.session)
  const lost = useLost({ owner: task?.owner ?? null, session: task?.session ?? null }, agent, projectPath)
  useMobileBack(onBack, task?.title || 'Task')
  useEffect(() => {
    let alive = true
    const load = (): Promise<void> =>
      plugin.call<Task>('get', projectPath, { id }).then(
        (t) => {
          if (!alive) return
          setTask(t)
          setError(null)
        },
        (e: Error) => {
          if (alive) setError(e.message)
        }
      )
    void load()
    const off = plugin.on<UpdateEvent>('update', (ev) => {
      if (ev.id === id) void load()
    })
    return () => {
      alive = false
      off()
    }
  }, [id, projectPath, seq])
  if (error) return <Retry text={`Couldn't load this task: ${error}`} onRetry={() => setSeq((n) => n + 1)} />
  if (!task) return <LoadBar label="Loading the task" />
  return <TaskView task={task} projectPath={projectPath} owner={null} lost={lost} />
}

function PinnedPanel({ projectPath, tabId }: PanelProps) {
  const phone = isMobileLayout()
  const [id, setId] = useState<string | null>(() => (phone ? null : pinned()[tabId]?.task ?? null))
  const [asked, setAsked] = useState(!!id)
  const [task, setTask] = useState<Task | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [seq, setSeq] = useState(0)
  useEffect(() => {
    if (id) {
      if (!phone) void plugin.call('pin', projectPath, { tab: tabId, task: id }).catch(() => {})
      return
    }
    let alive = true
    void plugin
      .call<string | null>('pin', projectPath, { tab: tabId })
      .then((t) => {
        if (!alive) return
        setId(t || null)
        setError(null)
      })
      .catch((e: Error) => alive && setError(e.message))
      .finally(() => alive && setAsked(true))
    return () => {
      alive = false
    }
  }, [tabId, projectPath, seq])
  useEffect(() => {
    if (!id) return
    let alive = true
    const load = (): void => {
      void plugin.call<Task>('get', projectPath, { id }).then(
        (t) => {
          if (!alive) return
          setTask(t)
          setError(null)
        },
        (e: Error) => alive && setError(e.message)
      )
    }
    load()
    const off = plugin.on<UpdateEvent>('update', (ev) => {
      if (ev.id === id) load()
    })
    return () => {
      alive = false
      off()
    }
  }, [id, projectPath, seq])
  const again = (): void => setSeq((n) => n + 1)
  return (
    <div className="@container relative flex h-full min-h-0 bg-canvas text-ink" data-complextask-root data-complextask-pinned={id ?? ''}>
      <style>{ANIM}</style>
      <MediaHost>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {error ? (
            <Retry text={`Couldn't load this task status: ${error}`} onRetry={again} />
          ) : task ? (
            <TaskView task={task} projectPath={projectPath} owner={null} lost />
          ) : id || !asked ? (
            <LoadBar label="Loading the task status" />
          ) : (
            <Retry tone="plain" text="This tab lost its task. Open it again from the Complex Task Manager." onRetry={again} />
          )}
        </div>
      </MediaHost>
    </div>
  )
}

function ComplexTaskPanel({ projectPath, tabId }: PanelProps) {
  const owner = plugin.ownerOf(tabId)
  const session = plugin.sessionOf(tabId)
  const stateKey = keyOf(projectPath, owner)
  const s = usePanel(projectPath, owner, session)
  const [detail, setDetail] = useState<string | null>(null)
  const phone = isMobileLayout() && !owner
  useEffect(() => {
    void refresh(stateKey)
  }, [stateKey, session])
  return (
    <div className="@container relative flex h-full min-h-0 bg-canvas text-ink" data-complextask-root data-complextask-panel={projectPath} data-owner={owner ?? ''}>
      <style>{ANIM}</style>
      <MediaHost>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {s.error ? (
          <Retry text={`Couldn't load the complex tasks: ${s.error}`} onRetry={() => refresh(stateKey)} />
        ) : phone && detail ? (
          <TaskDetail key={detail} id={detail} projectPath={projectPath} onBack={() => setDetail(null)} />
        ) : !owner && s.rows.length ? (
          <TaskHub rows={s.rows} projectPath={projectPath} onOpen={phone ? setDetail : undefined} />
        ) : owner && s.task ? (
          <TaskView task={s.task} projectPath={projectPath} owner={owner} />
        ) : s.loading || !s.loaded ? (
          <LoadBar label={owner ? 'Loading the task status' : 'Loading the complex tasks'} />
        ) : owner ? (
          <StartingView owner={owner} session={session} projectPath={projectPath} />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
            <CirclePause className="h-6 w-6 text-ink-4" />
            <div className="text-[13px] text-ink-2">No complex task in this project yet.</div>
            <div className="max-w-[420px] text-[12px] text-ink-4">Ask an agent for a task with /ai-gamedev-complextask. Its plan, steps and the critics' findings show up here live.</div>
          </div>
        )}
      </div>
      </MediaHost>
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
  p.agentCardRows(async (agent, projectRoot) => {
    if (!agent.ptyId && !agent.session) return []
    const rows = await p.call<TaskRow[]>('list', projectRoot).catch(() => [] as TaskRow[])
    const live = (r: TaskRow): number => (r.status === 'done' || r.status === 'failed' ? 0 : 1)
    const t = rows
      .filter((r) => !r.archivedAt && ((!!agent.ptyId && r.owner === agent.ptyId) || (!!agent.session && r.session === agent.session)))
      .sort((a, b) => live(b) - live(a) || b.updatedAt - a.updatedAt)[0]
    if (!t) return []
    const base = projectRoot.replace(/[\\/]+$/, '')
    return [{ label: 'Task', path: t.plan || t.reports.length ? `${base}/.sspace/reports/complextask-${t.id}` : `${base}/.sspace/complextask/${t.id}.json` }]
  })
  p.on<UpdateEvent>('update', onUpdate)
  p.on<{ project: string; session: string }>('resume', (ev) => {
    if (isMobileLayout() || !ev?.session || !p.hasProject(ev.project)) return
    const ok = p.resumeAgent(ev.session, ev.project)
    debugLog(`[complextask] the phone asked to resume session ${ev.session} in ${ev.project}: ${ok ? 'opened' : 'not opened'}`)
  })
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
