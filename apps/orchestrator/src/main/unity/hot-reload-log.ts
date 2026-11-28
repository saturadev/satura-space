export const STARTED_SUPPRESS_MS = 1200

export interface HotReloadLineHit {
  phase: 'patched' | 'failed'
  methods: string
  file: string
  detail: string
}

const patchedRe = /\[HotReload\] (.+?) → patched (\d+) changed method/
const noChangeRe = /\[HotReload\] (.+?) compiled — no method-body changes to patch/
const skippedRe = /\[HotReload\] (.+?) skipped — not part of any patchable assembly/
const refusedRe = /\[HotReload\] (.+?) NOT applied — the game still runs the old code\. (.*)/
const partialRe = /\[HotReload\] (.+?) NOT applied in full — (.*)/
const compileRe = /\[HotReload\] compile errors in (.+?): (.*)/
const errorRe = /\[HotReload\] error patching (.+?): (.*)/
const MAX_DETAIL = 700

function failed(file: string, detail: string): HotReloadLineHit {
  const text = detail.trim()
  return { phase: 'failed', methods: '0', file, detail: text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}…` : text }
}

export function classifyHotReloadLine(message: string): HotReloadLineHit | null {
  if (!message.includes('[HotReload]')) return null
  let m = patchedRe.exec(message)
  if (m) return { phase: 'patched', methods: m[2], file: m[1], detail: '' }
  m = noChangeRe.exec(message) ?? skippedRe.exec(message)
  if (m) return { phase: 'patched', methods: '0', file: m[1], detail: '' }
  m = refusedRe.exec(message)
  if (m) return failed(m[1], m[2])
  m = partialRe.exec(message)
  if (m) return failed(m[1], `Only part of it was patched: ${m[2]}`)
  m = compileRe.exec(message)
  if (m) return failed(m[1], `It has compile errors: ${m[2]}`)
  m = errorRe.exec(message)
  if (m) return failed(m[1], m[2])
  return null
}

export function hotReloadNote(file: string, detail: string): string {
  const why = detail ? ` ${detail}${/[.!?…]$/.test(detail) ? '' : '.'}` : ''
  return `Hot reload did not apply ${file}, so the running game still uses the old code.${why} Fix and save the file again, or call unity.stop() then unity.refresh().`
}
