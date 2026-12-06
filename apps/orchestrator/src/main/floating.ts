import { app, BrowserWindow, ipcMain, type WebContents } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  FLOATING_TOGGLE_CHORD,
  FLOATING_GRACE_MS,
  FLOATING_TICK_MS,
  PROMPT_AGENTS,
  cronCheck,
  type FloatingData,
  type FloatingJob,
  type FloatingLaunchResult,
  type FloatingPanel,
  type FloatingPreset,
  type FloatingRun
} from '@shared/floating'
import { getAgentEntry } from '@shared/agent-catalog'
import { rendererCall } from './agent-exec'
import { broadcastToAllWindows, oldestPrimaryWindow } from './window/window-manager'
import { agentPaneState } from './agent-hooks/attention'
import { ptyOwnerWebContentsId } from './ipc/pty'

const MAX_RUNS = 300
const LAUNCH_TIMEOUT_MS = 120_000
const SCRATCHPAD_MAX = 200_000

let data: FloatingData | null = null
let timer: ReturnType<typeof setInterval> | null = null
const inflight = new Set<string>()

function dataFile(): string {
  return join(app.getPath('userData'), 'floating-space.json')
}

function load(): FloatingData {
  if (data) return data
  let raw: Partial<FloatingData> = {}
  try {
    raw = JSON.parse(readFileSync(dataFile(), 'utf8')) as Partial<FloatingData>
  } catch {
  }
  data = { presets: raw.presets ?? [], jobs: raw.jobs ?? [], runs: raw.runs ?? [], panel: raw.panel ?? null, scratchpad: typeof raw.scratchpad === 'string' ? raw.scratchpad : '' }
  return data
}

function save(): void {
  const d = load()
  const file = dataFile()
  const tmp = `${file}.${process.pid}.tmp`
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(tmp, JSON.stringify(d, null, 2), 'utf8')
    renameSync(tmp, file)
  } catch (err) {
    console.error('[floating] save failed', err)
  }
  broadcastToAllWindows('floating:changed', d)
}

export function floatingData(): FloatingData {
  return load()
}

function text(v: unknown): string {
  return typeof v === 'string' ? v.trim() : ''
}

function agentProblem(input: Record<string, unknown>): string | null {
  const agentId = text(input.agentId)
  if (!PROMPT_AGENTS.includes(agentId as never)) return 'Pick an agent that takes a prompt: Claude Code, Codex or Cursor.'
  if (!text(input.prompt)) return 'Write the prompt the agent starts with.'
  const folder = text(input.folder)
  if (folder && !isAbsolute(folder)) return 'Pick a project folder from the list.'
  return null
}

function agentFields(input: Record<string, unknown>): Pick<FloatingPreset, 'agentId' | 'model' | 'effort' | 'prompt' | 'folder'> {
  const entry = getAgentEntry(text(input.agentId) as never)
  const model = text(input.model)
  const effort = text(input.effort)
  return {
    agentId: entry!.id,
    model: entry?.models?.some((o) => o.value === model) ? model : '',
    effort: entry?.efforts?.some((o) => o.value === effort) ? effort : '',
    prompt: typeof input.prompt === 'string' ? input.prompt.trim() : '',
    folder: text(input.folder)
  }
}

export function savePreset(input: Record<string, unknown>): { preset: FloatingPreset } | { error: string } {
  const label = text(input.label)
  if (!label) return { error: 'Give the shortcut a name.' }
  const problem = agentProblem(input)
  if (problem) return { error: problem }
  const d = load()
  const chord = text(input.chord).toLowerCase()
  const clash = chord ? d.presets.find((p) => p.chord === chord && p.id !== input.id) : null
  if (clash) return { error: `${clash.label} already uses these keys.` }
  if (chord === FLOATING_TOGGLE_CHORD) return { error: 'These keys show and hide the Floating Space. Pick other keys.' }
  const id = text(input.id) || randomUUID()
  const preset: FloatingPreset = { id, label, chord, ...agentFields(input) }
  const at = d.presets.findIndex((p) => p.id === id)
  if (at >= 0) d.presets[at] = preset
  else d.presets.push(preset)
  save()
  console.log(`[floating] shortcut ${at >= 0 ? 'saved' : 'created'}: ${label}${chord ? ` (${chord})` : ''}`)
  return { preset }
}

export function deletePreset(id: string): boolean {
  const d = load()
  const before = d.presets.length
  d.presets = d.presets.filter((p) => p.id !== id)
  if (d.presets.length === before) return false
  save()
  return true
}

export function saveJob(input: Record<string, unknown>): { job: FloatingJob } | { error: string } {
  const name = text(input.name)
  if (!name) return { error: 'Give the schedule a name.' }
  const problem = agentProblem(input)
  if (problem) return { error: problem }
  if (!text(input.folder)) return { error: 'Pick the project folder the agent runs in.' }
  const cron = text(input.cron).replace(/\s+/g, ' ')
  const check = cronCheck(cron)
  if ('error' in check) return { error: check.error }
  const d = load()
  const id = text(input.id) || randomUUID()
  const old = d.jobs.find((j) => j.id === id)
  const enabled = input.enabled !== false
  const job: FloatingJob = { id, name, cron, enabled, nextAt: enabled ? check.next : null, ptyId: old?.ptyId ?? '', ...agentFields(input) }
  if (old) d.jobs[d.jobs.indexOf(old)] = job
  else d.jobs.push(job)
  save()
  console.log(`[floating] schedule ${old ? 'saved' : 'created'}: ${name} "${cron}" next ${job.nextAt ? new Date(job.nextAt).toISOString() : 'off'}`)
  return { job }
}

export function deleteJob(id: string): boolean {
  const d = load()
  const before = d.jobs.length
  d.jobs = d.jobs.filter((j) => j.id !== id)
  if (d.jobs.length === before) return false
  d.runs = d.runs.filter((r) => r.jobId !== id)
  save()
  return true
}

export function setJobDue(id: string, at: number): FloatingJob | null {
  const job = load().jobs.find((j) => j.id === id)
  if (!job) return null
  job.nextAt = at
  save()
  return job
}

function record(job: FloatingJob, outcome: FloatingRun['outcome'], reason: string, ptyId: string, manual: boolean): FloatingRun {
  const d = load()
  const run: FloatingRun = { id: randomUUID(), jobId: job.id, at: Date.now(), outcome, reason, ptyId, manual }
  d.runs.push(run)
  if (d.runs.length > MAX_RUNS) d.runs.splice(0, d.runs.length - MAX_RUNS)
  console.log(`[floating] ${job.name}: ${outcome}${reason ? ` (${reason})` : ''}${ptyId ? ` pty=${ptyId.slice(0, 8)}` : ''}${manual ? ' manual' : ''}`)
  return run
}

function stillWorking(job: FloatingJob): boolean {
  if (!job.ptyId || ptyOwnerWebContentsId(job.ptyId) === undefined) return false
  const state = agentPaneState(job.ptyId)?.state
  return state !== 'done' && state !== 'idle'
}

async function launch(job: FloatingJob, manual: boolean, from?: WebContents): Promise<FloatingRun> {
  const win = from ? BrowserWindow.fromWebContents(from) : oldestPrimaryWindow()
  if (!win) return record(job, 'skipped', 'No Satura Space window was open.', '', manual)
  if (!existsSync(job.folder)) return record(job, 'failed', `The folder ${job.folder} is gone. Edit the schedule and pick another folder.`, '', manual)
  inflight.add(job.id)
  try {
    const payload = { agentId: job.agentId, model: job.model, effort: job.effort, prompt: job.prompt, folder: job.folder, label: job.name, background: !from }
    const r = (await rendererCall(win.webContents.id, { kind: 'floatingLaunch', payload }, LAUNCH_TIMEOUT_MS)) as FloatingLaunchResult | null
    if (!r) return record(job, 'failed', 'The window did not answer in time. Try Run now once the window is ready.', '', manual)
    if ('error' in r) return record(job, 'failed', r.error, '', manual)
    job.ptyId = r.ptyId
    return record(job, 'started', '', r.ptyId, manual)
  } finally {
    inflight.delete(job.id)
  }
}

export async function runJob(id: string, from?: WebContents): Promise<FloatingRun | { error: string }> {
  const job = load().jobs.find((j) => j.id === id)
  if (!job) return { error: 'That schedule was deleted.' }
  if (inflight.has(id)) return { error: `${job.name} is starting already.` }
  const run = await launch(job, true, from)
  save()
  return run
}

function nextAfter(job: FloatingJob, now: number): number | null {
  const check = cronCheck(job.cron, now)
  return 'next' in check ? check.next : null
}

export async function tickFloating(now = Date.now()): Promise<FloatingRun[]> {
  const d = load()
  const out: FloatingRun[] = []
  for (const job of d.jobs) {
    if (!job.enabled || job.nextAt === null || job.nextAt > now || inflight.has(job.id)) continue
    const due = job.nextAt
    job.nextAt = nextAfter(job, now)
    if (now - due > FLOATING_GRACE_MS) out.push(record(job, 'skipped', 'The app was closed or the computer was asleep.', '', false))
    else if (stillWorking(job)) out.push(record(job, 'skipped', 'The previous run was still working.', job.ptyId, false))
    else out.push(await launch(job, false))
  }
  if (out.length) save()
  return out
}

export function registerFloatingHandlers(): void {
  ipcMain.handle('floating:get', () => load())
  ipcMain.handle('floating:savePreset', (_e, input: Record<string, unknown>) => savePreset(input ?? {}))
  ipcMain.handle('floating:deletePreset', (_e, id: unknown) => deletePreset(text(id)))
  ipcMain.handle('floating:saveJob', (_e, input: Record<string, unknown>) => saveJob(input ?? {}))
  ipcMain.handle('floating:deleteJob', (_e, id: unknown) => deleteJob(text(id)))
  ipcMain.handle('floating:runJob', (e, id: unknown) => runJob(text(id), e.sender))
  ipcMain.on('floating:setPanel', (_e, panel: FloatingPanel) => {
    if (!panel || typeof panel !== 'object') return
    load().panel = panel
    save()
  })
  ipcMain.on('floating:setScratchpad', (_e, text: unknown) => {
    if (typeof text !== 'string') return
    load().scratchpad = text.slice(0, SCRATCHPAD_MAX)
    save()
  })
  if (timer) return
  timer = setInterval(() => void tickFloating(), FLOATING_TICK_MS)
}
