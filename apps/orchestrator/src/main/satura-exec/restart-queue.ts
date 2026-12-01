import { resolve } from 'node:path'

export type RestartOutcome = { ok: boolean; seconds: number; reran: string[]; cut: string[]; error?: string }

type Active = { run: number; pane: string; by: string; phase: string; done: Promise<RestartOutcome>; finish: (o: RestartOutcome) => void }
type Last = { outcome: RestartOutcome; by: string; at: number; seen: Set<string> }

const active = new Map<string, Active>()
const last = new Map<string, Last>()

function keyOf(project: string): string {
  return resolve(project).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

export async function restartBegin(project: string, run: number, pane: string, by: string): Promise<{ lead: boolean; outcome?: RestartOutcome; by?: string }> {
  const key = keyOf(project)
  for (;;) {
    const a = active.get(key)
    if (!a) break
    if (a.run === run) throw new Error('unity.restart() is already running in this script.')
    const joined = a.phase === 'drain'
    const outcome = await a.done
    if (joined) return { lead: false, outcome, by: a.by }
  }
  let finish: (o: RestartOutcome) => void = () => undefined
  const done = new Promise<RestartOutcome>((r) => (finish = r))
  active.set(key, { run, pane, by, phase: 'drain', done, finish })
  return { lead: true }
}

export function restartPhase(project: string, run: number, phase: string): void {
  const a = active.get(keyOf(project))
  if (a && a.run === run) a.phase = phase
}

export function restartEnd(project: string, run: number, outcome: RestartOutcome): void {
  const key = keyOf(project)
  const a = active.get(key)
  if (!a || a.run !== run) return
  active.delete(key)
  last.set(key, { outcome, by: a.by, at: Date.now(), seen: new Set(a.pane ? [a.pane] : []) })
  a.finish(outcome)
}

export function releaseRestartRun(run: number): void {
  for (const [key, a] of active) {
    if (a.run !== run) continue
    active.delete(key)
    const outcome: RestartOutcome = { ok: false, seconds: 0, reran: [], cut: [], error: 'the script that called unity.restart() ended before the restart finished' }
    last.set(key, { outcome, by: a.by, at: Date.now(), seen: new Set(a.pane ? [a.pane] : []) })
    a.finish(outcome)
  }
}

export async function restartGate(project: string, run: number): Promise<{ ms: number; by: string } | null> {
  const a = active.get(keyOf(project))
  if (!a || a.run === run) return null
  const t0 = Date.now()
  await a.done
  return { ms: Date.now() - t0, by: a.by }
}

export function restartNotes(project: string, pane: string): string[] {
  const l = last.get(keyOf(project))
  if (!l || !pane || l.seen.has(pane)) return []
  l.seen.add(pane)
  const when = new Date(l.at).toLocaleTimeString('en-GB')
  if (!l.outcome.ok) return [`unity.restart() by ${l.by} at ${when} failed: ${l.outcome.error ?? 'unknown error'}. Check unity.status().`]
  const reran = l.outcome.reran.length ? `, and started these loops again: ${l.outcome.reran.join(', ')}` : ''
  const cut = l.outcome.cut.length ? ` It stopped runs that were still going: ${l.outcome.cut.join(', ')}.` : ''
  return [`unity.restart() by ${l.by} at ${when} recompiled and restarted Play${reran}. Run ids from before it are gone.${cut}`]
}
