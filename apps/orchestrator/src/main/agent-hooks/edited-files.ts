import type { AgentSignal } from './agent-events'

const MAX_FILES = 400
const WRITE_TOOL = /edit|write|patch|replace|create/i
const edits = new Map<string, Map<string, number>>()

function fileName(path: string): string {
  return (path.split(/[\\/]/).pop() ?? '').toLowerCase()
}

function pathsOf(input: unknown): string[] {
  if (!input || typeof input !== 'object') return []
  const o = input as Record<string, unknown>
  return ['file_path', 'filePath', 'path', 'notebook_path'].map((k) => o[k]).filter((v): v is string => typeof v === 'string')
}

export function noteAgentEdit(pane: string, signal: AgentSignal | null): void {
  if (!pane || !signal || signal.type !== 'tool' || signal.phase !== 'end' || !WRITE_TOOL.test(signal.tool) || /read/i.test(signal.tool)) return
  for (const path of pathsOf(signal.input)) {
    const name = fileName(path)
    if (!name.endsWith('.cs')) continue
    const files = edits.get(pane) ?? new Map<string, number>()
    files.delete(name)
    files.set(name, Date.now())
    if (files.size > MAX_FILES) files.delete(files.keys().next().value as string)
    edits.set(pane, files)
  }
}

export function forgetAgentEdits(pane: string): void {
  edits.delete(pane)
}

export function editedOnlyByOthers(pane: string, file: string): boolean {
  if (!pane) return false
  const name = fileName(file)
  if (edits.get(pane)?.has(name)) return false
  for (const [other, files] of edits) if (other !== pane && files.has(name)) return true
  return false
}
