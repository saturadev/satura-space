import { ipcMain } from 'electron'
import { statSync } from 'node:fs'
import { open, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import type { AgentMedia } from '@shared/api'
import { censusTrack } from '@shared/census'
import { claudeProjectsDir, resolveClaudeProjectDir } from './transcripts'

const MEDIA_EXT = 'png|jpe?g|gif|webp|bmp|svg|avif|mp4|mov|webm|m4v'
const QUOTED_RE = new RegExp(`["'\`]([^"'\`\\n]+?\\.(?:${MEDIA_EXT}))["'\`]`, 'gi')
const BARE_RE = new RegExp(`(?:~/|/|[A-Za-z]:[\\\\/]|\\.{1,2}/|[\\w.@-]+/)(?:\\\\ |[^\\s"'\`<>|*?()\\[\\]])*?\\.(?:${MEDIA_EXT})(?=$|[\\s"'\`<>|),\\];:!?]|\\.(?:\\s|$))`, 'gi')
const VIDEO_RE = /\.(mp4|mov|webm|m4v)$/i
const RANK: Record<AgentMedia['source'], number> = { you: 3, made: 2, viewed: 1 }
const MAX_ITEMS = 300

interface Blob {
  file: string
  offset: number
  length: number
  path: number[]
}

interface FileState {
  offset: number
  size: number
  tools: Map<string, { name: string; input: unknown; at: number }>
}

interface SessionState {
  main: string
  files: Map<string, FileState>
  items: Map<string, AgentMedia>
  blobs: Map<string, Blob>
}

const sessions = new Map<string, SessionState>()
censusTrack('session-media.sessions', sessions)

function mediaPaths(text: string): string[] {
  if (!text || !new RegExp(`\\.(?:${MEDIA_EXT})`, 'i').test(text)) return []
  const out = new Set<string>()
  for (const m of text.matchAll(QUOTED_RE)) out.add(m[1])
  for (const m of text.matchAll(BARE_RE)) out.add(m[0])
  return [...out]
}

function realFile(raw: string, cwd: string): { path: string; mtime: number } | null {
  let p = raw.trim().replace(/\\ /g, ' ')
  if (p.startsWith('file://')) p = decodeURIComponent(p.slice(7))
  if (p.startsWith('~/')) p = join(homedir(), p.slice(2))
  if (!isAbsolute(p)) {
    if (!cwd) return null
    p = resolve(cwd, p)
  }
  try {
    const st = statSync(p)
    return st.isFile() ? { path: resolve(p), mtime: st.mtimeMs } : null
  } catch {
    return null
  }
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((b) => (b && typeof b === 'object' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : '')).join('\n')
}

function isImageBlock(b: unknown): b is { type: 'image'; source: { type: string; media_type?: string; data?: string } } {
  return !!b && typeof b === 'object' && (b as { type?: unknown }).type === 'image' && !!(b as { source?: unknown }).source
}

function addPath(s: SessionState, raw: string, cwd: string, source: AgentMedia['source'], at: number, tool: string, since = 0): void {
  if (!new RegExp(`\\.(?:${MEDIA_EXT})$`, 'i').test(raw.trim())) return
  const hit = realFile(raw, cwd)
  if (!hit || (since && hit.mtime < since)) return
  const id = `p:${hit.path}`
  const old = s.items.get(id)
  if (old) {
    if (RANK[source] > RANK[old.source]) {
      old.source = source
      old.tool = tool
    }
    return
  }
  s.items.set(id, { id, kind: VIDEO_RE.test(hit.path) ? 'video' : 'image', source, at, path: hit.path, tool })
}

function addBlob(s: SessionState, file: string, offset: number, length: number, path: number[], source: AgentMedia['source'], at: number, tool: string): void {
  const id = `b:${file.length}:${offset}:${path.join('.')}`
  if (s.items.has(id)) return
  s.items.set(id, { id, kind: 'image', source, at, path: null, tool })
  s.blobs.set(id, { file, offset, length, path })
}

function scanLine(s: SessionState, f: FileState, file: string, line: string, offset: number, length: number, sub: boolean): void {
  if (!line.startsWith('{') || (!line.includes('"type":"assistant"') && !line.includes('"type":"user"'))) return
  let o: Record<string, unknown>
  try {
    o = JSON.parse(line) as Record<string, unknown>
  } catch {
    return
  }
  if (o.type !== 'user' && o.type !== 'assistant') return
  const at = Date.parse(String(o.timestamp ?? '')) || 0
  const cwd = typeof o.cwd === 'string' ? o.cwd : ''
  const content = (o.message as { content?: unknown } | undefined)?.content
  if (!Array.isArray(content)) {
    if (o.type === 'user' && !sub && typeof content === 'string') for (const p of mediaPaths(content)) addPath(s, p, cwd, 'you', at, '')
    return
  }
  if (o.type === 'assistant') {
    for (const b of content as Record<string, unknown>[]) {
      if (b?.type === 'tool_use' && typeof b.id === 'string') f.tools.set(b.id, { name: String(b.name ?? ''), input: b.input, at })
    }
    return
  }
  const results = (content as Record<string, unknown>[]).filter((b) => b?.type === 'tool_result')
  if (!results.length) {
    if (sub || o.isMeta) return
    content.forEach((b, i) => {
      if (isImageBlock(b) && b.source.type === 'base64' && (b.source.data?.length ?? 0) > 200) addBlob(s, file, offset, length, [i], 'you', at, '')
    })
    for (const p of mediaPaths(textOf(content))) addPath(s, p, cwd, 'you', at, '')
    return
  }
  const extra = o.toolUseResult
  let extraText = ''
  if (extra !== undefined) {
    try {
      extraText = typeof extra === 'string' ? extra : JSON.stringify(extra)
    } catch {
      extraText = ''
    }
    if (extraText.length > 400_000) extraText = ''
  }
  content.forEach((b, i) => {
    const r = b as Record<string, unknown>
    if (r?.type !== 'tool_result') return
    const use = typeof r.tool_use_id === 'string' ? f.tools.get(r.tool_use_id) : undefined
    const name = use?.name ?? ''
    const input = (use?.input ?? {}) as Record<string, unknown>
    if (name === 'Read') {
      if (typeof input.file_path === 'string') addPath(s, input.file_path, cwd, 'viewed', at, name)
      return
    }
    if ((name === 'Write' || name === 'Edit') && typeof input.file_path === 'string') addPath(s, input.file_path, cwd, 'made', at, name)
    const inner = r.content
    const text = textOf(inner) + (results.length === 1 ? '\n' + extraText.replace(/\\n/g, '\n') : '')
    const found = mediaPaths(text)
    const before = s.items.size
    for (const p of found) addPath(s, p, cwd, 'made', at, name, (use?.at ?? at) - 10_000)
    if (s.items.size > before || !Array.isArray(inner)) return
    inner.forEach((x, j) => {
      if (isImageBlock(x) && x.source.type === 'base64' && (x.source.data?.length ?? 0) > 200) addBlob(s, file, offset, length, [i, j], 'made', at, name)
    })
  })
}

async function readNew(s: SessionState, file: string, sub: boolean): Promise<void> {
  let st
  try {
    st = await stat(file)
  } catch {
    return
  }
  let f = s.files.get(file)
  if (!f || st.size < f.size) {
    f = { offset: 0, size: 0, tools: new Map() }
    s.files.set(file, f)
  }
  if (st.size === f.offset) return
  const fh = await open(file, 'r')
  try {
    const len = st.size - f.offset
    const buf = Buffer.alloc(len)
    await fh.read(buf, 0, len, f.offset)
    let start = 0
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] !== 10) continue
      const lineBuf = buf.subarray(start, i)
      if (lineBuf.length) scanLine(s, f, file, lineBuf.toString('utf8'), f.offset + start, lineBuf.length, sub)
      start = i + 1
    }
    f.offset += start
    f.size = st.size
  } finally {
    await fh.close()
  }
}

async function findTranscript(session: string, cwd: string): Promise<string | null> {
  const name = `${session}.jsonl`
  const dir = cwd ? await resolveClaudeProjectDir(cwd) : null
  if (dir) {
    try {
      await stat(join(dir, name))
      return join(dir, name)
    } catch {
    }
  }
  const root = claudeProjectsDir()
  try {
    for (const d of await readdir(root)) {
      try {
        await stat(join(root, d, name))
        return join(root, d, name)
      } catch {
      }
    }
  } catch {
  }
  return null
}

export async function sessionMedia(session: string, cwd: string): Promise<AgentMedia[]> {
  if (!/^[\w-]{8,}$/.test(session)) return []
  let s = sessions.get(session)
  if (!s) {
    const main = await findTranscript(session, cwd)
    if (!main) return []
    s = { main, files: new Map(), items: new Map(), blobs: new Map() }
    sessions.set(session, s)
  }
  await readNew(s, s.main, false)
  const subDir = join(s.main.replace(/\.jsonl$/, ''), 'subagents')
  try {
    for (const n of await readdir(subDir)) if (n.endsWith('.jsonl')) await readNew(s, join(subDir, n), true)
  } catch {
  }
  return [...s.items.values()].sort((a, b) => b.at - a.at).slice(0, MAX_ITEMS)
}

export async function sessionMediaData(session: string, id: string): Promise<string | null> {
  const blob = sessions.get(session)?.blobs.get(id)
  if (!blob) return null
  const fh = await open(blob.file, 'r')
  try {
    const buf = Buffer.alloc(blob.length)
    await fh.read(buf, 0, blob.length, blob.offset)
    const o = JSON.parse(buf.toString('utf8')) as { message?: { content?: unknown[] } }
    let node: unknown = o.message?.content
    for (const k of blob.path) node = Array.isArray(node) ? node[k] : (node as { content?: unknown[] } | undefined)?.content?.[k]
    const img = isImageBlock(node) ? node : null
    if (!img || img.source.type !== 'base64' || !img.source.data) return null
    return `data:${img.source.media_type || 'image/png'};base64,${img.source.data}`
  } catch {
    return null
  } finally {
    await fh.close()
  }
}

export function sessionMediaFiles(): string[] {
  const out: string[] = []
  for (const s of sessions.values()) for (const m of s.items.values()) if (m.path) out.push(m.path)
  return out
}

export async function sessionModel(session: string, cwd: string): Promise<string | null> {
  if (!/^[\w-]{8,}$/.test(session)) return null
  const path = await findTranscript(session, cwd)
  if (!path) return null
  const fh = await open(path, 'r').catch(() => null)
  if (!fh) return null
  try {
    const size = (await fh.stat()).size
    let span = 256 * 1024
    while (true) {
      const start = Math.max(0, size - span)
      const buf = Buffer.alloc(size - start)
      await fh.read(buf, 0, buf.length, start)
      const lines = buf.toString('utf8').split('\n')
      for (let i = lines.length - 1; i >= (start > 0 ? 1 : 0); i--) {
        const line = lines[i]
        if (!line.includes('"type":"assistant"')) continue
        const m = /"model":"(claude-[^"]+)"/.exec(line)
        if (m) return m[1]
      }
      if (start === 0) return null
      span *= 4
    }
  } finally {
    await fh.close().catch(() => {})
  }
}

export function registerSessionMedia(): void {
  ipcMain.handle('pty:sessionModel', (_e, session: unknown, cwd: unknown) => sessionModel(String(session ?? ''), String(cwd ?? '')).catch(() => null))
  ipcMain.handle('pty:sessionExists', async (_e, session: unknown, cwd: unknown) => {
    const id = String(session ?? '')
    return /^[\w-]{8,}$/.test(id) ? !!(await findTranscript(id, String(cwd ?? ''))) : false
  })
  ipcMain.handle('pty:sessionMedia', (_e, session: unknown, cwd: unknown) => sessionMedia(String(session ?? ''), String(cwd ?? '')))
  ipcMain.handle('pty:sessionMediaData', (_e, session: unknown, _cwd: unknown, id: unknown) => sessionMediaData(String(session ?? ''), String(id ?? '')))
}
