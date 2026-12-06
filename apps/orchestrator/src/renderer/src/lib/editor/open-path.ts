import { useAppStore } from '../../store'
import { toPosixPath } from '../path'
import { openFileInWorkbench, type WorkbenchOpenRequest } from './open-file'
import { FLOATING_WORKSPACE_ID } from '@shared/floating'

export type PathKind = 'absolute' | 'home' | 'relative'

export function pathKind(p: string): PathKind {
  const s = p.replace(/\\/g, '/')
  if (s === '~' || s.startsWith('~/')) return 'home'
  if (s.startsWith('/') || /^[A-Za-z]:\//.test(s)) return 'absolute'
  return 'relative'
}

export function joinPath(base: string, rel: string): string {
  const parts = toPosixPath(base).replace(/\/+$/, '').split('/')
  for (const seg of rel.replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return parts.join('/') || '/'
}

export async function resolvePath(p: string, bases: string[]): Promise<{ path: string; isDirectory: boolean } | null> {
  const raw = p.trim().replace(/^file:\/\//, '')
  if (!raw) return null
  const kind = pathKind(raw)
  const candidates = kind === 'relative' ? bases.filter(Boolean).map((b) => joinPath(b, raw)) : [raw]
  for (const c of candidates) {
    const info = await window.api.fs.statPath(c).catch(() => null)
    if (info?.exists) return { path: toPosixPath(info.resolved || c), isDirectory: info.isDirectory }
  }
  return null
}

function worktreeOf(file: string, projectPath?: string): string | null {
  const s = useAppStore.getState()
  const project = projectPath ? toPosixPath(projectPath).replace(/\/+$/, '') : ''
  let best: { id: string; len: number } | null = null
  for (const [workspaceId, wts] of Object.entries(s.worktreesByWorkspace)) {
    if (workspaceId === FLOATING_WORKSPACE_ID) continue
    for (const wt of wts) {
      const root = toPosixPath(wt.path).replace(/\/+$/, '')
      const inside = file === root || file.startsWith(`${root}/`)
      if (!inside && root !== project) continue
      const len = inside ? root.length : 0
      if (!best || len > best.len) best = { id: wt.id, len }
    }
  }
  return best?.id ?? null
}

export function revealFolder(dir: string, projectPath?: string): boolean {
  const file = toPosixPath(dir).replace(/\/+$/, '')
  const wt = worktreeOf(file, projectPath)
  if (!wt) return false
  const s = useAppStore.getState()
  if (!s.sidebarOpen) s.setSidebarOpen(true)
  s.requestExplorerReveal(wt, file)
  return true
}

export async function openPath(req: WorkbenchOpenRequest & { bases?: string[] }): Promise<boolean> {
  const bases = req.bases ?? (req.projectPath ? [req.projectPath] : [])
  const hit = await resolvePath(req.file, bases)
  if (!hit) return false
  if (hit.isDirectory) return revealFolder(hit.path, req.projectPath)
  return openFileInWorkbench({ ...req, file: hit.path })
}
