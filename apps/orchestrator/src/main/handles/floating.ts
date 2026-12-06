import { defineHandle, TEST_PROJECT } from './registry'
import { deleteJob, deletePreset, floatingData, runJob, saveJob, savePreset, setJobDue, tickFloating } from '../floating'
import { describeCron } from '@shared/floating'

function agentInput(p: Record<string, unknown>, root: string): Record<string, unknown> {
  const agentId = String(p.agent || 'claude')
  if (agentId === 'claude' && String(p.model) !== 'haiku') throw new Error('Handles make Claude shortcuts and schedules on Haiku only, to keep test runs cheap. Pass model: haiku.')
  return { agentId, model: String(p.model ?? ''), effort: String(p.effort ?? ''), prompt: String(p.prompt ?? ''), folder: String(p.folder || root || TEST_PROJECT) }
}

function iso(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString()
}

defineHandle({
  name: 'floating.shortcuts',
  side: 'main',
  description:
    "Lists, creates, deletes and runs Floating Space shortcuts (agent presets, stored app-wide in userData). op: list, create (label, agent, model, effort, prompt, folder, chord like mod+alt+1; folder '' means the window's project), delete (id), run (id: starts it in the window like a click, through the floating.run window handle). Returns the shortcut list, or the created shortcut, or the run result.",
  params: { op: 'list', id: '', label: 'Say hi', agent: 'claude', model: 'haiku', effort: '', prompt: 'Say hi in one short sentence, then stop.', folder: '', chord: '' },
  async run(p, ctx) {
    const op = String(p.op || 'list')
    if (op === 'create') {
      const r = savePreset({ label: p.label, chord: p.chord, ...agentInput(p, ''), folder: String(p.folder ?? '') })
      if ('error' in r) throw new Error(r.error)
      return r.preset
    }
    if (op === 'delete') {
      if (!deletePreset(String(p.id))) throw new Error(`No shortcut ${String(p.id)}.`)
      return floatingData().presets
    }
    if (op === 'run') return ctx.renderer('floating.run', { id: String(p.id) }, 150_000)
    if (op !== 'list') throw new Error(`Unknown op ${op}. Use list, create, delete or run.`)
    return floatingData().presets
  }
})

defineHandle({
  name: 'floating.schedules',
  side: 'main',
  description:
    "Floating Space schedules (cron jobs in the main process, ticking every 30 s). op: list, create (name, agent, model, effort, prompt, folder, cron, enabled), delete (id), tick (runs the scheduler now on whatever is due), due (id, minutes: marks the job due that many minutes ago, then ticks: 0 fires it now, more than 2 is the overdue case a closed or sleeping app leaves, recorded as skipped), run (id: Run now), history (id: its runs, newest first). Returns the list, the job, the runs a tick recorded, the run, or the history.",
  params: { op: 'list', id: '', name: 'Hello schedule', agent: 'claude', model: 'haiku', effort: '', prompt: 'Say hi in one short sentence, then stop.', folder: '', cron: '0 9 * * 1-5', enabled: true, minutes: 0 },
  async run(p, ctx) {
    const op = String(p.op || 'list')
    const id = String(p.id ?? '')
    const runsOf = (jobId: string): unknown[] =>
      floatingData().runs.filter((r) => r.jobId === jobId).reverse().map((r) => ({ ...r, at: iso(r.at) }))
    if (op === 'create') {
      const r = saveJob({ name: p.name, cron: p.cron, enabled: p.enabled !== false, ...agentInput(p, ctx.projectRoot) })
      if ('error' in r) throw new Error(r.error)
      return { ...r.job, nextAt: iso(r.job.nextAt), schedule: describeCron(r.job.cron) }
    }
    if (op === 'delete') {
      if (!deleteJob(id)) throw new Error(`No schedule ${id}.`)
      return floatingData().jobs.map((j) => j.name)
    }
    if (op === 'tick') return (await tickFloating()).map((r) => ({ ...r, at: iso(r.at) }))
    if (op === 'due') {
      const job = setJobDue(id, Date.now() - Math.max(0, Number(p.minutes) || 0) * 60_000)
      if (!job) throw new Error(`No schedule ${id}.`)
      return (await tickFloating()).map((r) => ({ ...r, at: iso(r.at) }))
    }
    if (op === 'run') return runJob(id)
    if (op === 'history') return runsOf(id)
    if (op !== 'list') throw new Error(`Unknown op ${op}. Use list, create, delete, tick, due, run or history.`)
    return floatingData().jobs.map((j) => ({ ...j, nextAt: iso(j.nextAt), schedule: describeCron(j.cron), runs: runsOf(j.id).length }))
  }
})
