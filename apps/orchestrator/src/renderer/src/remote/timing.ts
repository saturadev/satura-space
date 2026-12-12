const LAUNCH_KEY = 'satura-remote-launch'
const MAX_CALLS = 24

const marks: Record<string, number> = {}
const calls: string[] = []
let summed = false

function now(): number {
  return Math.round(performance.now())
}

export function mark(step: string): void {
  if (step in marks) return
  marks[step] = now()
  console.info(`[timing] ${step} at ${marks[step]} ms`)
}

export function timedCall(ch: string, startedAt: number, ok: boolean): void {
  if (summed || calls.length >= MAX_CALLS) return
  calls.push(`${ch} ${Math.round(startedAt)}-${now()}${ok ? '' : ' failed'}`)
}

function launchGap(): number | null {
  try {
    const at = Number(sessionStorage.getItem(LAUNCH_KEY))
    sessionStorage.removeItem(LAUNCH_KEY)
    const gap = Math.round(performance.timeOrigin - at)
    return at > 0 && gap >= 0 && gap < 60_000 ? gap : null
  } catch {
    return null
  }
}

export function timingSummary(what: string): void {
  if (summed) return
  summed = true
  const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
  const fcp = performance.getEntriesByName('first-contentful-paint')[0]
  const gap = launchGap()
  const head = [
    ...(gap !== null ? [`launch page ${gap}`] : []),
    ...(nav ? [`html ${Math.round(nav.responseEnd)}`] : []),
    ...(fcp ? [`first paint ${Math.round(fcp.startTime)}`] : [])
  ]
  const steps = Object.entries(marks).map(([k, v]) => `${k} ${v}`)
  console.info(`[timing] ${what} ${location.pathname} (${nav?.type ?? 'unknown'}): ${[...head, ...steps].join(', ')} ms; calls ${calls.join(', ') || 'none'}`)
}
