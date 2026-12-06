import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { SSPACE_DIR, ensureProjectSspaceSync } from '../sspace'

const FILE = 'agent-panels.json'
const MAX_SESSIONS = 200
const SESSION = /^[\w-]{1,80}$/
const KEY = /^[\w.:-]{1,120}$/

function fileOf(project: string): string | null {
  return project && isAbsolute(project) && existsSync(project) ? join(project, SSPACE_DIR, FILE) : null
}

function read(file: string): Record<string, string[]> {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as unknown
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    const out: Record<string, string[]> = {}
    for (const [session, keys] of Object.entries(v)) if (Array.isArray(keys)) out[session] = keys.filter((k): k is string => typeof k === 'string')
    return out
  } catch {
    return {}
  }
}

export function agentPanels(project: string, session: string): string[] {
  const file = fileOf(project)
  return file && SESSION.test(session) ? (read(file)[session] ?? []) : []
}

export function setAgentPanel(project: string, session: string, key: string, on: boolean): void {
  const file = fileOf(project)
  if (!file || !SESSION.test(session) || !KEY.test(key)) return
  const map = read(file)
  const had = map[session] ?? []
  if (had.includes(key) === on) return
  const left = on ? [...had, key] : had.filter((k) => k !== key)
  delete map[session]
  if (left.length) map[session] = left
  const sessions = Object.keys(map)
  const kept = sessions.length > MAX_SESSIONS ? Object.fromEntries(sessions.slice(-MAX_SESSIONS).map((s) => [s, map[s]])) : map
  try {
    ensureProjectSspaceSync(project)
    writeFileSync(file, JSON.stringify(kept))
    console.log(on ? `[plugin] ${key} remembered for session ${session} in ${project}` : `[plugin] ${key} forgotten for session ${session} in ${project}: closed on purpose`)
  } catch (e) {
    console.warn(`[plugin] couldn't save the agent panels of ${project}: ${(e as Error)?.message ?? e}`)
  }
}
