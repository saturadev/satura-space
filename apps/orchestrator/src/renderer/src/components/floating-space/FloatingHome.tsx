import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, Copy, History, Pencil, Play, Plus, Trash2, X } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { getAgentEntry } from '@shared/agent-catalog'
import {
  FLOATING_WORKSPACE_ID,
  PROMPT_AGENTS,
  WEEKDAYS,
  cronCheck,
  cronPick,
  describeCron,
  pickCron,
  type FloatingAgent,
  type FloatingJob,
  type FloatingPreset,
  type FloatingRun,
  type ScheduleKind
} from '@shared/floating'
import type { AgentId } from '@shared/types'
import { useAppStore } from '../../store'
import { AgentIcon } from '../../lib/agent-icon'
import { formatDateTime } from '../../lib/date-time'
import { requestConfirm } from '../../lib/confirm/confirm-store'
import { setFloatingView, useFloatingSpace } from '../../lib/floating-space/store'
import { activeProject, ensureFloatingWorktree, launchableAgent, showFloatingTab, startPreset } from '../../lib/floating-space/launch'
import { chordConflict, chordLabel, chordOf, chordParts } from '../../lib/floating-space/chords'
import { NewSessionMenu } from '../workbench/NewSessionMenu'
import { Select } from '../ui/Select'
import { Checkbox } from '../ui/Checkbox'
import { PendingState } from '../ui/PendingState'
import { IS_MAC } from '../../lib/shortcuts/shortcuts'

const rowClass = 'group flex min-h-8 items-center gap-2 rounded-md px-2 py-1 text-[13px] text-ink-2 transition-colors hover:bg-white/[0.05] focus-within:bg-white/[0.05]'
const iconClass = 'flex h-6 w-6 shrink-0 items-center justify-center rounded text-ink-3 transition-colors hover:bg-white/10 hover:text-ink focus-visible:bg-white/10 focus-visible:text-ink focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40'
const actionsClass = 'flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100'
const inputClass = 'w-full rounded border border-white/10 bg-sunken px-2 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-600 hover:border-white/20 focus:border-white/25 focus:outline-none'
const buttonClass = 'rounded px-3 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/30 disabled:cursor-not-allowed disabled:opacity-40'

export function FloatingHome() {
  const view = useFloatingSpace((s) => s.view)
  return (
    <div className="h-full overflow-y-auto" data-floating-home={view.kind}>
      {view.kind === 'preset' ? (
        <AgentForm key={`p${view.id ?? ''}${view.copy ?? ''}`} kind="preset" id={view.id} copy={view.copy} />
      ) : view.kind === 'job' ? (
        <AgentForm key={`j${view.id ?? ''}`} kind="job" id={view.id} />
      ) : view.kind === 'history' ? (
        <JobHistory id={view.id} />
      ) : (
        <HomeList />
      )}
    </div>
  )
}

function Section({ title, action, children }: { title: string; action: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-4" data-floating-section={title}>
      <div className="mb-1 flex h-6 items-center justify-between px-2">
        <h3 className="text-[11px] font-medium uppercase tracking-wide text-ink-3">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}

function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="flex h-6 items-center gap-1 rounded px-1.5 text-xs text-ink-3 transition-colors hover:bg-white/10 hover:text-ink focus-visible:bg-white/10 focus-visible:outline-none">
      <Plus size={13} strokeWidth={1.75} />
      {label}
    </button>
  )
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="px-2 py-1 text-xs leading-relaxed text-ink-3">{children}</p>
}

function Keys({ chord }: { chord: string }) {
  return (
    <span className="flex shrink-0 items-center gap-0.5" aria-label={chordLabel(chord)}>
      {chordParts(chord).map((p, i) => (
        <kbd key={i} className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-white/10 bg-white/[0.05] px-1 font-sans text-[11px] text-ink-2">
          {p}
        </kbd>
      ))}
    </span>
  )
}

function HomeList() {
  const { presets, jobs, runs, notice, pending } = useFloatingSpace(
    useShallow((s) => ({ presets: s.data.presets, jobs: s.data.jobs, runs: s.data.runs, notice: s.notice, pending: s.pending }))
  )
  return (
    <div className="px-2 pb-4 pt-2">
      {notice && (
        <div role="alert" className="mx-1 mb-2 flex items-start gap-2 rounded-md bg-red-500/10 px-2.5 py-2 text-xs leading-relaxed text-red-200" data-floating-notice>
          <span className="min-w-0 flex-1">{notice}</span>
          <button onClick={() => useFloatingSpace.setState({ notice: null })} aria-label="Dismiss" className={iconClass}>
            <X size={12} strokeWidth={1.75} />
          </button>
        </div>
      )}
      <NewAgentRow />
      <Section title="Shortcuts" action={<AddButton label="New shortcut" onClick={() => setFloatingView({ kind: 'preset', id: null })} />}>
        {presets.length === 0 ? (
          <Empty>A shortcut starts an agent with a prompt you wrote once. Give it keys to start it from anywhere in the app.</Empty>
        ) : (
          presets.map((p) => <PresetRow key={p.id} preset={p} pending={pending === p.id} />)
        )}
      </Section>
      <Section title="Schedules" action={<AddButton label="New schedule" onClick={() => setFloatingView({ kind: 'job', id: null })} />}>
        {jobs.length === 0 ? (
          <Empty>A schedule starts an agent on its own while the app is open. A run that falls while the app is closed or the computer sleeps is skipped.</Empty>
        ) : (
          jobs.map((j) => <JobRow key={j.id} job={j} last={lastRun(runs, j.id)} />)
        )}
      </Section>
      <Section title="Scratchpad" action={null}>
        <Scratchpad />
      </Section>
    </div>
  )
}

function lastRun(runs: FloatingRun[], jobId: string): FloatingRun | undefined {
  for (let i = runs.length - 1; i >= 0; i--) if (runs[i].jobId === jobId) return runs[i]
  return undefined
}

function NewAgentRow() {
  const [target, setTarget] = useState<{ groupId: string; worktreeId: string } | null>(null)
  const toggle = (): void => {
    if (target) {
      setTarget(null)
      return
    }
    const s = useAppStore.getState()
    const folder = activeProject(s) || s.workspaces.map((w) => w.worktreePath || w.folderPath || '').find(Boolean) || ''
    if (!folder) {
      useFloatingSpace.setState({ notice: 'Open a project first: a new agent starts in its project folder.' })
      return
    }
    useFloatingSpace.setState({ notice: null })
    setTarget({ groupId: s.ensureWorkbench(FLOATING_WORKSPACE_ID), worktreeId: ensureFloatingWorktree(folder) })
  }
  return (
    <div className="relative">
      <button
        onClick={toggle}
        title="Start an agent in this window’s project"
        className={`${rowClass} w-full text-left text-ink`}
        data-floating-new-agent
      >
        <span className="flex h-5 w-5 items-center justify-center rounded bg-white/[0.06] text-ink-2">
          <Plus size={13} strokeWidth={1.75} />
        </span>
        <span className="flex-1">New agent</span>
      </button>
      {target && <NewSessionMenu workspaceId={FLOATING_WORKSPACE_ID} groupId={target.groupId} defaultWorktreeId={target.worktreeId} onClose={() => setTarget(null)} />}
    </div>
  )
}

const SCRATCHPAD_SAVE_MS = 400

function Scratchpad() {
  const stored = useFloatingSpace((s) => s.data.scratchpad)
  const [text, setText] = useState(stored)
  const focused = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latest = useRef(text)
  useEffect(() => {
    if (!focused.current && stored !== latest.current) {
      latest.current = stored
      setText(stored)
    }
  }, [stored])
  const flush = (): void => {
    if (!timer.current) return
    clearTimeout(timer.current)
    timer.current = null
    window.api.floating.setScratchpad(latest.current)
  }
  useEffect(() => flush, [])
  return (
    <div className="px-2">
      <textarea
        value={text}
        onChange={(e) => {
          latest.current = e.target.value
          setText(e.target.value)
          if (timer.current) clearTimeout(timer.current)
          timer.current = setTimeout(flush, SCRATCHPAD_SAVE_MS)
        }}
        onFocus={() => {
          focused.current = true
        }}
        onBlur={() => {
          focused.current = false
          flush()
        }}
        spellCheck={false}
        placeholder="Notes, prompts, anything to keep at hand"
        aria-label="Scratchpad"
        className={`${inputClass} min-h-40 resize-y leading-relaxed`}
        data-floating-scratchpad
      />
    </div>
  )
}

async function confirmDelete(what: string, name: string): Promise<boolean> {
  return requestConfirm({ title: `Delete ${what}?`, message: `“${name}” goes away for good.`, confirmLabel: 'Delete', danger: true })
}

function PresetRow({ preset, pending }: { preset: FloatingPreset; pending: boolean }) {
  return (
    <div className={rowClass} data-floating-preset={preset.id}>
      <button
        onClick={() => void startPreset(preset)}
        disabled={pending}
        title={`Start ${getAgentEntry(preset.agentId)?.label ?? preset.agentId} with this prompt`}
        className="flex min-w-0 flex-1 items-center gap-2 self-stretch text-left text-ink focus-visible:outline-none"
      >
        <AgentIcon id={preset.agentId} />
        <span className="min-w-0 flex-1 truncate">{preset.label}</span>
      </button>
      {pending && <PendingState label={`Starting ${preset.label}`} tag="floating-preset" bare delay={0} />}
      <span className={actionsClass}>
        <button onClick={() => setFloatingView({ kind: 'preset', id: preset.id })} title="Edit" aria-label={`Edit ${preset.label}`} className={iconClass}>
          <Pencil size={12} strokeWidth={1.75} />
        </button>
        <button onClick={() => setFloatingView({ kind: 'preset', id: null, copy: preset.id })} title="Duplicate" aria-label={`Duplicate ${preset.label}`} className={iconClass}>
          <Copy size={12} strokeWidth={1.75} />
        </button>
        <button
          onClick={() => void confirmDelete('shortcut', preset.label).then((ok) => ok && window.api.floating.deletePreset(preset.id))}
          title="Delete"
          aria-label={`Delete ${preset.label}`}
          className={iconClass}
        >
          <Trash2 size={12} strokeWidth={1.75} />
        </button>
      </span>
      {preset.chord && <Keys chord={preset.chord} />}
    </div>
  )
}

function whenText(at: number): string {
  const d = new Date(at)
  const today = new Date()
  const sameDay = d.toDateString() === today.toDateString()
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  if (sameDay) return `today ${time}`
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)
  if (d.toDateString() === tomorrow.toDateString()) return `tomorrow ${time}`
  return `${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}, ${time}`
}

const OUTCOME: Record<FloatingRun['outcome'], { label: string; dot: string }> = {
  started: { label: 'Started', dot: 'bg-emerald-400' },
  skipped: { label: 'Skipped', dot: 'bg-zinc-500' },
  failed: { label: 'Failed to launch', dot: 'bg-red-400' }
}

function JobRow({ job, last }: { job: FloatingJob; last: FloatingRun | undefined }) {
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const runNow = async (): Promise<void> => {
    setRunning(true)
    setError(null)
    const r = await window.api.floating.runJob(job.id).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }))
    setRunning(false)
    if ('error' in r) setError(r.error)
    else if (r.outcome !== 'started') setError(`${OUTCOME[r.outcome].label}: ${r.reason}`)
  }
  const when = job.enabled ? (job.nextAt ? `next ${whenText(job.nextAt)}` : 'never comes round') : 'paused'
  return (
    <div data-floating-job={job.id}>
      <div className={rowClass}>
        <AgentIcon id={job.agentId} />
        <button
          onClick={() => setFloatingView({ kind: 'history', id: job.id })}
          title="Show the runs of this schedule"
          className="flex min-w-0 flex-1 flex-col items-start self-stretch justify-center text-left focus-visible:outline-none"
        >
          <span className={`max-w-full truncate ${job.enabled ? 'text-ink' : 'text-ink-3'}`}>{job.name}</span>
          <span className="max-w-full truncate text-[11px] text-ink-3">
            {describeCron(job.cron)} · {when}
          </span>
        </button>
        {last && !running && (
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${OUTCOME[last.outcome].dot}`} title={`Last run: ${OUTCOME[last.outcome].label}${last.reason ? `. ${last.reason}` : ''}`} />
        )}
        {running && <PendingState label={`Starting ${job.name}`} tag="floating-job" bare delay={0} />}
        <span className={actionsClass}>
          <button onClick={() => void runNow()} disabled={running} title="Run now" aria-label={`Run ${job.name} now`} className={iconClass}>
            <Play size={12} strokeWidth={1.75} />
          </button>
          <button onClick={() => setFloatingView({ kind: 'history', id: job.id })} title="History" aria-label={`History of ${job.name}`} className={iconClass}>
            <History size={12} strokeWidth={1.75} />
          </button>
          <button onClick={() => setFloatingView({ kind: 'job', id: job.id })} title="Edit" aria-label={`Edit ${job.name}`} className={iconClass}>
            <Pencil size={12} strokeWidth={1.75} />
          </button>
          <button
            onClick={() => void confirmDelete('schedule', job.name).then((ok) => ok && window.api.floating.deleteJob(job.id))}
            title="Delete"
            aria-label={`Delete ${job.name}`}
            className={iconClass}
          >
            <Trash2 size={12} strokeWidth={1.75} />
          </button>
        </span>
      </div>
      {error && <p role="alert" className="px-9 pb-1 text-[11px] leading-relaxed text-red-300">{error}</p>}
    </div>
  )
}

function BackHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex h-9 items-center gap-1.5 px-2">
      <button onClick={() => setFloatingView({ kind: 'home' })} title="Back" aria-label="Back" className={iconClass}>
        <ArrowLeft size={14} strokeWidth={1.75} />
      </button>
      <h3 className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">{title}</h3>
      {children}
    </div>
  )
}

function JobHistory({ id }: { id: string }) {
  const job = useFloatingSpace((s) => s.data.jobs.find((j) => j.id === id))
  const runs = useFloatingSpace(useShallow((s) => s.data.runs.filter((r) => r.jobId === id).reverse()))
  const openPtys = useAppStore(useShallow((s) => (s.tabsByWorkspace[FLOATING_WORKSPACE_ID] ?? []).map((t) => t.ptyId)))
  if (!job) {
    return (
      <div>
        <BackHeader title="Schedule deleted" />
        <Empty>This schedule was deleted. Go back to see the others.</Empty>
      </div>
    )
  }
  return (
    <div className="pb-4" data-floating-history={id}>
      <BackHeader title={job.name}>
        <button onClick={() => setFloatingView({ kind: 'job', id })} className={`${buttonClass} text-ink-2 hover:bg-white/10 hover:text-ink`}>
          Edit
        </button>
      </BackHeader>
      <p className="px-4 pb-2 text-[11px] text-ink-3">
        {describeCron(job.cron)} · {job.enabled ? (job.nextAt ? `next ${whenText(job.nextAt)}` : 'never comes round') : 'paused'}
      </p>
      {runs.length === 0 ? (
        <div className="px-2">
          <Empty>No runs yet.</Empty>
        </div>
      ) : (
        <ul className="px-2">
          {runs.map((r) => (
            <li key={r.id} className={rowClass} data-floating-run={r.outcome}>
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${OUTCOME[r.outcome].dot}`} aria-hidden />
              <span className="w-36 shrink-0 tabular-nums text-ink-3">{formatDateTime(r.at)}</span>
              <span className="min-w-0 flex-1">
                <span className="text-ink">{OUTCOME[r.outcome].label}</span>
                {r.manual && <span className="text-ink-3"> · run now</span>}
                {r.reason && <span className="block text-[11px] leading-snug text-ink-3">{r.reason}</span>}
              </span>
              {r.outcome === 'started' && r.ptyId && openPtys.includes(r.ptyId) && (
                <button onClick={() => showFloatingTab(r.ptyId)} className={`${buttonClass} shrink-0 text-ink-2 hover:bg-white/10 hover:text-ink`}>
                  Show tab
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Field({ label, children, note }: { label: string; children: ReactNode; note?: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] font-medium text-ink-3">{label}</span>
      {children}
      {note}
    </label>
  )
}

function useKnownFolders(extra: string): string[] {
  const open = useAppStore(useShallow((s) => s.workspaces.flatMap((w) => [w.worktreePath || w.folderPath || ''])))
  const [recent, setRecent] = useState<string[]>([])
  useEffect(() => {
    let alive = true
    void window.api.recents.list().then((list: string[]) => {
      if (alive) setRecent(list)
    })
    return () => {
      alive = false
    }
  }, [])
  return useMemo(() => [...new Set([...open, ...recent, extra].filter(Boolean))], [open, recent, extra])
}

function folderName(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
}

const SCHEDULE_KINDS: { value: ScheduleKind; label: string }[] = [
  { value: 'hourly', label: 'Every hour' },
  { value: 'daily', label: 'Every day' },
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'weekly', label: 'Every week' },
  { value: 'custom', label: 'Custom (cron)' }
]

function AgentForm({ kind, id, copy }: { kind: 'preset' | 'job'; id: string | null; copy?: string }) {
  const presets = useFloatingSpace((s) => s.data.presets)
  const source = useFloatingSpace((s) => (kind === 'preset' ? s.data.presets.find((p) => p.id === (id ?? copy)) : s.data.jobs.find((j) => j.id === id)))
  const agents = useAppStore(useShallow((s) => PROMPT_AGENTS.filter((a) => launchableAgent(s, a))))
  const project = useAppStore(activeProject)
  const base: FloatingAgent = source ?? { agentId: agents[0] ?? 'claude', model: '', effort: '', prompt: '', folder: kind === 'job' ? project : '' }
  const [name, setName] = useState(source ? (kind === 'preset' ? (source as FloatingPreset).label + (copy ? ' copy' : '') : (source as FloatingJob).name) : '')
  const [agentId, setAgentId] = useState<AgentId>(base.agentId)
  const [model, setModel] = useState(base.model)
  const [effort, setEffort] = useState(base.effort)
  const [prompt, setPrompt] = useState(base.prompt)
  const [folder, setFolder] = useState(base.folder)
  const [chord, setChord] = useState(kind === 'preset' && source && !copy ? (source as FloatingPreset).chord : '')
  const initialPick = cronPick(kind === 'job' && source ? (source as FloatingJob).cron : '0 9 * * 1-5')
  const [schedule, setSchedule] = useState(initialPick)
  const [enabled, setEnabled] = useState(kind === 'job' && source ? (source as FloatingJob).enabled : true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const folders = useKnownFolders(folder)
  const entry = getAgentEntry(agentId)
  const cron = pickCron(schedule)
  const check = kind === 'job' ? cronCheck(cron) : null
  const conflict = chord ? chordConflict(chord, presets, kind === 'preset' && !copy ? id : null) : null
  const missing = !name.trim() ? 'Give it a name.' : !prompt.trim() ? 'Write the prompt the agent starts with.' : kind === 'job' && !folder ? 'Pick the project folder the agent runs in.' : null
  const blocked = missing ?? (conflict ? 'Pick other keys.' : check && 'error' in check ? 'Fix the schedule.' : null)
  const title = kind === 'preset' ? (id ? 'Edit shortcut' : 'New shortcut') : id ? 'Edit schedule' : 'New schedule'

  const save = async (): Promise<void> => {
    if (blocked) return
    setSaving(true)
    setError(null)
    const fields = { agentId, model, effort, prompt, folder }
    const r =
      kind === 'preset'
        ? await window.api.floating.savePreset({ ...(id ? { id } : {}), label: name, chord, ...fields })
        : await window.api.floating.saveJob({ ...(id ? { id } : {}), name, cron, enabled, ...fields })
    setSaving(false)
    if ('error' in r) setError(r.error)
    else setFloatingView({ kind: 'home' })
  }

  if (agents.length === 0) {
    return (
      <div>
        <BackHeader title={title} />
        <Empty>No agent that takes a prompt is turned on. Turn on Claude Code, Codex or Cursor in Settings, then come back.</Empty>
      </div>
    )
  }

  return (
    <form
      className="pb-4"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
      data-floating-form={kind}
    >
      <BackHeader title={title} />
      <div className="space-y-3 px-4">
        <Field label="Name">
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === 'preset' ? 'Review my changes' : 'Morning build check'} className={inputClass} data-floating-field="name" />
        </Field>
        <div className="flex gap-2">
          <Field label="Agent">
            <Select
              value={agentId}
              onChange={(v) => {
                setAgentId(v)
                setModel('')
                setEffort('')
              }}
              options={agents.map((a) => ({ value: a, label: <span className="flex items-center gap-1.5"><AgentIcon id={a} className="h-3 w-3" />{getAgentEntry(a)?.label ?? a}</span> }))}
              className="w-40"
            />
          </Field>
          {entry?.models && (
            <Field label="Model">
              <Select value={model} onChange={setModel} options={[{ value: '', label: 'Agent default' }, ...entry.models.map((o) => ({ value: o.value, label: o.label, hint: o.hint }))]} className="w-36" />
            </Field>
          )}
          {entry?.efforts && (
            <Field label="Effort">
              <Select value={effort} onChange={setEffort} options={[{ value: '', label: 'Agent default' }, ...entry.efforts.map((o) => ({ value: o.value, label: o.label }))]} className="w-32" />
            </Field>
          )}
        </div>
        <Field label="Prompt">
          <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={4} placeholder="What the agent should do" className={`${inputClass} resize-y leading-relaxed`} data-floating-field="prompt" />
        </Field>
        <Field label="Folder">
          <Select
            value={folder}
            onChange={setFolder}
            placeholder="Pick a project folder"
            options={[
              ...(kind === 'preset' ? [{ value: '', label: 'The project of the window it starts from' }] : []),
              ...folders.map((f) => ({ value: f, label: folderName(f), hint: f.replace(/^\/Users\/[^/]+/, '~') }))
            ]}
          />
        </Field>
        {kind === 'preset' ? (
          <Field label="Keys" note={conflict && <span className="mt-1 block text-[11px] text-red-300" role="alert">Taken: {conflict}</span>}>
            <ChordInput chord={chord} onChange={setChord} />
          </Field>
        ) : (
          <>
            <Field
              label="Runs"
              note={
                check && (
                  <span className={`mt-1 block text-[11px] ${'error' in check ? 'text-red-300' : 'text-ink-3'}`} role={'error' in check ? 'alert' : undefined} data-floating-next>
                    {'error' in check ? check.error : `Next run ${whenText(check.next)}, local time`}
                  </span>
                )
              }
            >
              <div className="flex items-center gap-2">
                <Select value={schedule.kind} onChange={(k) => setSchedule({ ...schedule, kind: k, cron: k === 'custom' ? cron : schedule.cron })} options={SCHEDULE_KINDS} className="w-36" />
                {schedule.kind === 'weekly' && (
                  <Select value={String(schedule.day)} onChange={(d) => setSchedule({ ...schedule, day: Number(d) })} options={WEEKDAYS.map((d, i) => ({ value: String(i), label: d }))} className="w-32" />
                )}
                {schedule.kind !== 'hourly' && schedule.kind !== 'custom' && (
                  <input type="time" value={schedule.time} onChange={(e) => setSchedule({ ...schedule, time: e.target.value || '09:00' })} className={`${inputClass} w-28 [color-scheme:dark]`} aria-label="Time" />
                )}
                {schedule.kind === 'custom' && (
                  <input value={schedule.cron} onChange={(e) => setSchedule({ ...schedule, cron: e.target.value })} placeholder="0 9 * * 1-5" spellCheck={false} className={`${inputClass} flex-1 font-mono`} aria-label="Cron expression" data-floating-field="cron" />
                )}
              </div>
            </Field>
            <label className="flex items-center gap-2 text-xs text-ink-2">
              <Checkbox checked={enabled} onChange={setEnabled} />
              On
            </label>
            <p className="text-[11px] leading-relaxed text-ink-3">
              The agent runs unattended with the arguments set for {entry?.label ?? agentId} in Settings.
            </p>
          </>
        )}
        {error && (
          <p role="alert" className="text-[11px] leading-relaxed text-red-300">
            {error}
          </p>
        )}
        <div className="flex items-center justify-end gap-2 pt-1">
          {blocked && <span className="mr-auto text-[11px] text-ink-3">{blocked}</span>}
          <button type="button" onClick={() => setFloatingView({ kind: 'home' })} className={`${buttonClass} text-ink-2 hover:bg-white/10 hover:text-ink`}>
            Cancel
          </button>
          <button type="submit" disabled={!!blocked || saving} className={`${buttonClass} bg-accent/80 text-white hover:bg-accent`} data-floating-save>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </form>
  )
}

function ChordInput({ chord, onChange }: { chord: string; onChange: (chord: string) => void }) {
  const recording = useFloatingSpace((s) => s.recording)
  useEffect(() => {
    if (!recording) return
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopImmediatePropagation()
      if (e.key === 'Escape') return useFloatingSpace.setState({ recording: false })
      const c = chordOf(e)
      if (!c) return
      onChange(c)
      useFloatingSpace.setState({ recording: false })
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      useFloatingSpace.setState({ recording: false })
    }
  }, [recording, onChange])
  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={() => useFloatingSpace.setState({ recording: !recording })}
        className={`flex h-7 min-w-36 items-center rounded border px-2 text-xs transition-colors focus-visible:outline-none ${recording ? 'border-accent/60 bg-accent/10 text-ink' : 'border-white/10 bg-sunken text-ink-2 hover:border-white/20'}`}
        data-floating-chord
      >
        {recording ? 'Press the keys… Esc cancels' : chord ? <Keys chord={chord} /> : 'Record keys'}
      </button>
      {chord && !recording && (
        <button type="button" onClick={() => onChange('')} className={`${buttonClass} text-ink-3 hover:bg-white/10 hover:text-ink`}>
          Clear
        </button>
      )}
      {!chord && !recording && <span className="text-[11px] text-ink-3">Optional. Hold {IS_MAC ? '⌘, ⌃ or ⌥' : 'Ctrl or Alt'} with a key.</span>}
    </div>
  )
}
