import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, parse, resolve, sep } from 'node:path'
import { atomicWriteFileSync } from './safe-fs'
import { parseJsonConfig, updateConfigFile, type ConfigUpdateResult } from './agent-hooks/installer-shared'

export type TrustResult = ConfigUpdateResult | 'failed'

export interface TrustHome {
  home: string
  claudeJson: string
  codexDir: string
  cursorDir: string
  windows: boolean
}

function envDir(name: string): string {
  return process.env[name]?.trim() ?? ''
}

export function trustHome(home = homedir()): TrustHome {
  const own = home === homedir()
  const pick = (name: string, fallback: string): string => (own && envDir(name)) || fallback
  return {
    home,
    claudeJson: join(pick('CLAUDE_CONFIG_DIR', home), '.claude.json'),
    codexDir: pick('CODEX_HOME', join(home, '.codex')),
    cursorDir: pick('CURSOR_DATA_DIR', join(home, '.cursor')),
    windows: process.platform === 'win32'
  }
}

function spellings(folder: string): string[] {
  const plain = resolve(folder)
  let real = plain
  try {
    real = realpathSync.native(plain)
  } catch {
  }
  return real === plain ? [plain] : [real, plain]
}

function tooBroad(folder: string, h: TrustHome): boolean {
  const norm = (p: string): string => {
    const r = resolve(p)
    return h.windows ? r.toLowerCase() : r
  }
  const f = norm(folder)
  const home = norm(h.home)
  return f === norm(parse(f).root) || f === home || home.startsWith(f.endsWith(sep) ? f : f + sep)
}

function claudeKey(path: string, h: TrustHome): string {
  return h.windows ? path.replaceAll('\\', '/') : path
}

function trustClaude(folder: string, h: TrustHome): ConfigUpdateResult {
  const keys = spellings(folder).map((p) => claudeKey(p, h))
  return updateConfigFile(
    h.claudeJson,
    (raw) => {
      if (raw === null) return null
      const config = parseJsonConfig(raw, h.claudeJson)
      if (!config) return null
      const projects =
        config.projects && typeof config.projects === 'object' && !Array.isArray(config.projects)
          ? { ...(config.projects as Record<string, unknown>) }
          : {}
      let changed = false
      for (const key of keys) {
        const entry = projects[key] && typeof projects[key] === 'object' ? (projects[key] as Record<string, unknown>) : {}
        if (entry.hasTrustDialogAccepted === true) continue
        projects[key] = { ...entry, hasTrustDialogAccepted: true }
        changed = true
      }
      if (!changed) return raw
      return `${JSON.stringify({ ...config, projects }, null, 2)}\n`
    },
    { backup: false }
  )
}

function tomlBasicString(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
  return `"${escaped}"`
}

function tomlKey(value: string): string {
  return /^[^'\u0000-\u001f\u007f]*$/.test(value) ? `'${value}'` : tomlBasicString(value)
}

function readTomlString(text: string): { value: string; rest: string } | null {
  if (text.startsWith("'")) {
    const end = text.indexOf("'", 1)
    return end < 0 ? null : { value: text.slice(1, end), rest: text.slice(end + 1) }
  }
  if (!text.startsWith('"')) return null
  let value = ''
  for (let i = 1; i < text.length; i++) {
    const c = text[i]
    if (c === '"') return { value, rest: text.slice(i + 1) }
    if (c !== '\\') {
      value += c
      continue
    }
    const n = text[++i]
    const simple: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '"': '"', '\\': '\\' }
    if (n in simple) value += simple[n]
    else if (n === 'u' || n === 'U') {
      const len = n === 'u' ? 4 : 8
      value += String.fromCodePoint(parseInt(text.slice(i + 1, i + 1 + len), 16))
      i += len
    } else return null
  }
  return null
}

function projectHeaderPath(line: string): string | null {
  const m = /^\s*\[\s*projects\s*\.\s*(.*)$/.exec(line)
  if (!m || line.trimStart().startsWith('[[')) return null
  const key = readTomlString(m[1])
  if (!key || !/^\s*\](\s*#.*)?\s*$/.test(key.rest)) return null
  return key.value
}

function trustCodex(folder: string, h: TrustHome): ConfigUpdateResult {
  if (!existsSync(h.codexDir)) return 'skipped'
  const fold = (p: string): string => (h.windows ? p.toLowerCase() : p)
  const keys = spellings(folder).map(fold)
  const file = join(h.codexDir, 'config.toml')
  return updateConfigFile(file, (raw) => {
    const text = raw ?? ''
    const eol = text.includes('\r\n') ? '\r\n' : '\n'
    const lines = text.length ? text.split(/\r?\n/) : []
    const header = lines.findIndex((l) => {
      const p = projectHeaderPath(l)
      return p !== null && keys.includes(fold(p))
    })
    if (header < 0) {
      const inline = lines.some((l) => {
        if (/^\s*projects\s*=/.test(l)) return true
        const key = readTomlString(l.trimStart())
        return key !== null && /^\s*[.=]/.test(key.rest) && keys.includes(fold(key.value))
      })
      if (inline) {
        console.warn(`[trust] codex: ${file} keeps projects inline, not as [projects."…"] tables; leaving it untouched`)
        return null
      }
      const body = text.replace(/\s+$/, '')
      const block = [`[projects.${tomlKey(keys[0])}]`, 'trust_level = "trusted"'].join(eol)
      return body ? `${body}${eol}${eol}${block}${eol}` : `${block}${eol}`
    }
    let end = lines.findIndex((l, i) => i > header && /^\s*\[/.test(l))
    if (end < 0) end = lines.length
    const at = lines.findIndex((l, i) => i > header && i < end && /^\s*trust_level\s*=/.test(l))
    const want = 'trust_level = "trusted"'
    if (at >= 0) {
      if (/^\s*trust_level\s*=\s*["']trusted["']\s*(#.*)?$/.test(lines[at])) return raw
      if (/^\s*trust_level\s*=\s*["']untrusted["']/.test(lines[at])) {
        console.log(`[trust] codex: ${keys[0]} is marked untrusted in ${file}; leaving that choice alone`)
        return null
      }
      lines[at] = want
    } else lines.splice(header + 1, 0, want)
    return lines.join(eol)
  }, { backup: false })
}

function cursorSlug(path: string): string {
  return path.replace(/[^a-zA-Z0-9]/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '')
}

function trustCursor(folder: string, h: TrustHome): ConfigUpdateResult {
  if (!existsSync(h.cursorDir)) return 'skipped'
  let result: ConfigUpdateResult = 'unchanged'
  for (const path of spellings(folder)) {
    const dir = join(h.cursorDir, 'projects', cursorSlug(path))
    const marker = join(dir, '.workspace-trusted')
    if (existsSync(marker)) continue
    mkdirSync(dir, { recursive: true })
    const body = { trustedAt: new Date().toISOString(), workspacePath: path, trustMethod: 'cli-flag' }
    atomicWriteFileSync(marker, JSON.stringify(body, null, 2))
    result = 'written'
  }
  return result
}

const TRUSTERS: Record<string, (folder: string, h: TrustHome) => ConfigUpdateResult> = {
  claude: trustClaude,
  codex: trustCodex,
  cursor: trustCursor
}

export function trustFolder(folder: string, agentId: string, h: TrustHome = trustHome()): TrustResult {
  const trust = TRUSTERS[agentId]
  if (!trust || !folder) return 'skipped'
  if (tooBroad(folder, h)) {
    console.log(`[trust] ${agentId}: ${folder} is the home folder, one of its parents or a drive root; not trusting it`)
    return 'skipped'
  }
  try {
    const result = trust(folder, h)
    if (result === 'written') console.log(`[trust] ${agentId}: marked ${folder} trusted`)
    return result
  } catch (e) {
    console.warn(`[trust] ${agentId}: could not mark ${folder} trusted: ${(e as Error).message}`)
    return 'failed'
  }
}

export function trustFolderForAgents(folder: string, agentIds: readonly string[]): void {
  for (const id of new Set(agentIds)) trustFolder(folder, id)
}
