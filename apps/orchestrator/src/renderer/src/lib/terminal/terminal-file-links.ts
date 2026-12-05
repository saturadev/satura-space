import { useSyncExternalStore } from 'react'
import type { IBufferLine, ILink, ILinkProvider, Terminal } from '@xterm/xterm'
import { linkLookup } from '@shared/remote-term'
import {
  findFileLinksInRows,
  findPlainPathLinksInRows,
  findUrlLinksInRows,
  type LinkRow,
  type RowLink
} from './terminal-file-paths'
import { isLinkActivation } from './terminal-links'
import { pathKind, resolvePath } from '../editor/open-path'
import { toPosixPath } from '../path'
import { useAppStore } from '../../store'

const ROW_WINDOW = 12

function readRow(term: Terminal, line: IBufferLine): LinkRow {
  const cell = term.buffer.active.getNullCell()
  let text = ''
  const cells: number[] = []
  for (let x = 0; x < line.length; x++) {
    line.getCell(x, cell)
    if (cell.getWidth() === 0) continue
    const chars = cell.getChars() || ' '
    for (let i = 0; i < chars.length; i++) {
      text += chars[i]
      cells.push(x)
    }
  }
  return { text, cells, wrapped: line.isWrapped }
}

const STAT_TTL_MS = 5000
const CWD_TTL_MS = 2000
const STAT_CACHE_MAX = 500

export interface ResolvedTerminalPath {
  path: string
  isDirectory: boolean
}

export interface TerminalPathMenuState extends ResolvedTerminalPath {
  ptyId?: string
  line?: number
  column?: number
  root?: string
  x: number
  y: number
}

let menu: TerminalPathMenuState | null = null
const menuSubs = new Set<() => void>()

function setMenu(next: TerminalPathMenuState | null): void {
  menu = next
  for (const s of [...menuSubs]) s()
}

export function useTerminalPathMenu(): TerminalPathMenuState | null {
  return useSyncExternalStore(
    (cb) => {
      menuSubs.add(cb)
      return () => menuSubs.delete(cb)
    },
    () => menu
  )
}

export function showTerminalPathMenu(next: TerminalPathMenuState): void {
  setMenu(next)
}

export function dismissTerminalPathMenu(): void {
  setMenu(null)
}

const statCache = new Map<string, { at: number; hit: Promise<ResolvedTerminalPath | null> }>()

export function resolveTerminalPathCached(path: string, bases: string[]): Promise<ResolvedTerminalPath | null> {
  const key = pathKind(path) === 'relative' ? `${bases.join('\n')}\n${path}` : path
  const now = Date.now()
  const cached = statCache.get(key)
  if (cached && now - cached.at < STAT_TTL_MS) return cached.hit
  const hit = resolvePath(path, bases).catch(() => null)
  statCache.delete(key)
  statCache.set(key, { at: now, hit })
  while (statCache.size > STAT_CACHE_MAX) {
    const oldest = statCache.keys().next().value
    if (oldest === undefined) break
    statCache.delete(oldest)
  }
  return hit
}

const cwdCache = new Map<string, { at: number; cwd: Promise<string> }>()

function liveCwd(ptyId: string): Promise<string> {
  const now = Date.now()
  const cached = cwdCache.get(ptyId)
  if (cached && now - cached.at < CWD_TTL_MS) return cached.cwd
  const cwd = window.api.pty
    .info(ptyId)
    .then((info) => (info?.cwd ? toPosixPath(info.cwd) : ''))
    .catch(() => '')
  cwdCache.set(ptyId, { at: now, cwd })
  return cwd
}

export function terminalRoot(ptyId?: string, fallback?: string): string | undefined {
  if (ptyId) {
    const s = useAppStore.getState()
    for (const [workspaceId, tabs] of Object.entries(s.tabsByWorkspace)) {
      const tab = tabs.find((t) => t.ptyId === ptyId)
      if (!tab) continue
      const wt = s.worktreesByWorkspace[workspaceId]?.find((w) => w.id === tab.worktreeId)
      if (wt?.path) return toPosixPath(wt.path).replace(/\/+$/, '')
    }
  }
  return fallback ? toPosixPath(fallback).replace(/\/+$/, '') : undefined
}

export async function terminalPathBases(ptyId: string, spawnCwd?: string): Promise<string[]> {
  const live = await liveCwd(ptyId)
  const out: string[] = []
  for (const b of [live, spawnCwd ? toPosixPath(spawnCwd) : '', terminalRoot(ptyId) ?? '']) {
    const base = b.replace(/\/+$/, '') || (b ? '/' : '')
    if (base && !out.includes(base)) out.push(base)
  }
  return out
}

function onRow(link: RowLink, from: number, y: number): boolean {
  return y >= link.start.row + from && y <= link.end.row + from
}

function linksOverlap(a: RowLink, b: RowLink): boolean {
  return comparePos(a.start, b.end) <= 0 && comparePos(a.end, b.start) >= 0
}

function comparePos(a: { row: number; x: number }, b: { row: number; x: number }): number {
  return a.row - b.row || a.x - b.x
}

export function createFilePathLinkProvider(
  term: Terminal,
  ptyId: string,
  getCwd: () => string | undefined
): ILinkProvider {
  return {
    provideLinks(bufferLineNumber, callback) {
      const y = bufferLineNumber - 1
      const { rows, from } = rowsAround(term, y)
      const files = findFileLinksInRows(rows, term.cols)
      const plain = findPlainPathLinksInRows(rows, term.cols).filter((p) => !files.some((f) => linksOverlap(f, p)))
      const urls = findUrlLinksInRows(rows, term.cols)
      const found = [...files, ...plain].filter((l) => onRow(l, from, y) && !urls.some((u) => linksOverlap(u, l)))
      if (!found.length) {
        callback(undefined)
        return
      }
      const spawnCwd = getCwd()
      void terminalPathBases(ptyId, spawnCwd)
        .then((bases) => Promise.all(found.map((l) => resolveTerminalPathCached(l.path, bases))))
        .then((hits) => {
          const links: ILink[] = []
          found.forEach((link, i) => {
            const hit = hits[i]
            if (!hit) return
            links.push({
              range: {
                start: { x: link.start.x + 1, y: link.start.row + from + 1 },
                end: { x: link.end.x + 1, y: link.end.row + from + 1 }
              },
              text: link.path,
              decorations: { pointerCursor: true, underline: true },
              activate: (event) => {
                if (!isLinkActivation(event)) return
                if (event.shiftKey) {
                  void window.api.shell.showItemInFolder(hit.path).catch(() => {})
                  return
                }
                showTerminalPathMenu({
                  ...hit,
                  ptyId,
                  line: hit.isDirectory ? undefined : link.line,
                  column: hit.isDirectory ? undefined : link.column,
                  root: terminalRoot(ptyId, spawnCwd),
                  x: event.clientX,
                  y: event.clientY
                })
              }
            })
          })
          callback(links.length ? links : undefined)
        })
        .catch(() => callback(undefined))
    }
  }
}

export type TerminalLinkHit = { kind: 'url'; url: string } | { kind: 'file'; path: string; line?: number; column?: number }

function rowsAround(term: Terminal, y: number): { rows: LinkRow[]; from: number } {
  const buffer = term.buffer.active
  const from = Math.max(0, y - ROW_WINDOW)
  const to = Math.min(buffer.length - 1, y + ROW_WINDOW)
  const rows: LinkRow[] = []
  for (let r = from; r <= to; r++) {
    const line = buffer.getLine(r)
    rows.push(line ? readRow(term, line) : { text: '', cells: [], wrapped: false })
  }
  return { rows, from }
}

function covers(link: RowLink, from: number, y: number, x: number): boolean {
  const top = link.start.row + from
  const bottom = link.end.row + from
  if (y < top || y > bottom) return false
  if (y === top && x < link.start.x) return false
  return !(y === bottom && x > link.end.x)
}

function oscLinkAt(term: Terminal, y: number, x: number): TerminalLinkHit | null {
  const cell = term.buffer.active.getLine(y)?.getCell(x) as unknown as { hasExtendedAttrs?: () => number; extended?: { urlId?: number } } | undefined
  const id = cell?.hasExtendedAttrs?.() ? cell.extended?.urlId : 0
  const uri = id ? linkLookup(term)?.(id)?.uri : undefined
  if (!uri) return null
  if (/^https?:\/\//i.test(uri)) return { kind: 'url', url: uri }
  if (/^file:\/\//i.test(uri)) {
    try {
      return { kind: 'file', path: decodeURIComponent(new URL(uri).pathname) }
    } catch {
      return null
    }
  }
  return uri.startsWith('/') ? { kind: 'file', path: uri } : null
}

export function terminalLinkAt(term: Terminal, y: number, x: number): TerminalLinkHit | null {
  const { rows, from } = rowsAround(term, y)
  const urls = findUrlLinksInRows(rows, term.cols)
  const files = findFileLinksInRows(rows, term.cols)
  for (const at of [x, x - 1, x + 1]) {
    if (at < 0 || at >= term.cols) continue
    const osc = oscLinkAt(term, y, at)
    if (osc) return osc
    const url = urls.find((l) => covers(l, from, y, at))
    if (url) return { kind: 'url', url: url.path }
    const file = files.find((l) => covers(l, from, y, at))
    if (file) return { kind: 'file', path: file.path, line: file.line, column: file.column }
  }
  return null
}
