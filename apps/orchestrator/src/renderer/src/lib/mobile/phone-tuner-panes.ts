import { cleanPhoneTunerPanes, type PhoneTunerPanes } from '@shared/types'

const stored = new Map<string, PhoneTunerPanes>()
const loads = new Map<string, Promise<PhoneTunerPanes>>()

export function loadPhoneTunerPanes(project: string): Promise<PhoneTunerPanes> {
  if (!project) return Promise.resolve({})
  const known = loads.get(project)
  if (known) return known
  const run = window.api.unity.getRemotePrefs(project).then(
    (prefs) => {
      const panes = { ...cleanPhoneTunerPanes(prefs?.tunerPanes), ...stored.get(project) }
      stored.set(project, panes)
      console.info(`[tuner] phone panes of ${project}: ${JSON.stringify(panes)}${prefs?.tunerPanes ? ' (stored)' : ' (defaults)'}`)
      return panes
    },
    (e: unknown) => {
      loads.delete(project)
      console.warn(`[tuner] couldn't read the phone panes of ${project}: ${e instanceof Error ? e.message : String(e)}`)
      return stored.get(project) ?? {}
    }
  )
  loads.set(project, run)
  return run
}

export function savePhoneTunerPanes(project: string, patch: PhoneTunerPanes, why: string): void {
  if (!project) return
  const prev = stored.get(project) ?? {}
  const next: PhoneTunerPanes = { ...prev, ...patch }
  if ('expanded' in patch && !patch.expanded) delete next.expanded
  if (JSON.stringify(next) === JSON.stringify(prev)) return
  stored.set(project, next)
  void window.api.unity.setRemotePrefs(project, { tunerPanes: next }).then(
    (saved) => console.info(`[tuner] phone panes saved (${why}): ${JSON.stringify(saved.tunerPanes ?? {})}`),
    (e: unknown) => console.warn(`[tuner] couldn't save the phone panes of ${project}: ${e instanceof Error ? e.message : String(e)}`)
  )
}
