import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, resolve } from 'node:path'
import { buildAgentLaunchCommand, getAgentEntry } from '@shared/agent-catalog'
import { PROMPT_FILE_DIR, resolveAgentId, type OpenDone } from '@shared/agent-exec'
import { DEFAULT_SETTINGS, type AgentConfig, type Settings } from '@shared/types'
import { rendererCall, writePromptFile } from './agent-exec'
import { trustFolder } from './agent-trust'
import { detectInstalledAgents } from './agents/agent-path-detection'
import { loadState } from './persistence'
import { findWorkspaceHolder, windowHasWorkspaces } from './session-registry'
import { unityProvider } from './unity/unity-instance-provider'
import { createProject, listEditorsForCreate, projectCreationBusy } from './unity/project-create'
import { createAppWindow, focusWindow, getManagedWindow, listWindows } from './window/window-manager'

export interface OpenRequest {
  folder: string
  create?: boolean
  unity?: string
  agent?: string
  model?: string
  effort?: string
  prompt?: string
  focus?: boolean
}

export interface OpenResult {
  folder: string
  created: boolean
  unity: boolean
  window: string
  workspaceId: string | null
  agent: { id: string; ptyId: string | null; promptFile: string | null } | null
}

const READY_MS = 90_000
const CREATE_WAIT_MS = 15 * 60_000

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function settings(): Settings {
  return { ...DEFAULT_SETTINGS, ...loadState().settings }
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

function pickOption(options: readonly { value: string; label: string }[] | undefined, raw: string, kind: string, agent: string): string | undefined {
  const want = raw.trim().toLowerCase()
  if (!want) return undefined
  if (!options) throw new Error(`${agent} has no ${kind} option in Satura Space.`)
  const hit = options.find((o) => o.value.toLowerCase() === want || o.label.toLowerCase() === want)
  if (!hit) throw new Error(`Unknown ${kind} "${raw.trim()}" for ${agent}. Use one of: ${options.map((o) => o.value).join(', ')}.`)
  return hit.value
}

async function newestEditor(): Promise<string> {
  const { editors } = await listEditorsForCreate()
  const pick = editors.find((e) => e.kinds.includes('3d'))
  if (!pick) throw new Error('No installed Unity editor has a 3D template. Install one in Unity Hub.')
  return pick.version
}

async function ensureProject(folder: string, req: OpenRequest): Promise<boolean> {
  if (isDir(folder) && !req.create) return false
  if (isDir(folder) && unityProvider.isProject(folder)) return false
  if (!req.create) throw new Error(`${folder} doesn't exist. Pass new to create a Unity project there.`)
  const parent = dirname(folder)
  if (!isDir(parent)) mkdirSync(parent, { recursive: true })
  const version = req.unity?.trim() || (await newestEditor())
  const until = Date.now() + CREATE_WAIT_MS
  while (projectCreationBusy()) {
    if (Date.now() > until) throw new Error('Another Unity project has been creating for a long time; try again when it finishes.')
    await sleep(1000)
  }
  console.log(`[open] creating Unity ${version} project ${folder}`)
  const res = await createProject({ kind: '3d', version, parent, name: basename(folder) }, () => {})
  if (!res.ok) throw new Error(res.error)
  return true
}

function agentLaunch(folder: string, req: OpenRequest): { order: { agentId: never; command: string; label: string } | null; promptFile: string | null } {
  const raw = req.agent?.trim() || (req.prompt?.trim() ? settings().defaultAgent ?? '' : '')
  if (!raw) return { order: null, promptFile: null }
  const agentId = resolveAgentId(raw)
  const entry = agentId ? getAgentEntry(agentId) : undefined
  if (!agentId || !entry) throw new Error(`Unknown agent "${raw}".`)
  const s = settings()
  if (s.agents[agentId]?.enabled === false || !detectInstalledAgents().includes(agentId)) {
    throw new Error(`${entry.label} isn't installed, or it's turned off in Settings.`)
  }
  const model = pickOption(entry.models, req.model ?? '', 'model', entry.label)
  const effort = pickOption(entry.efforts, req.effort ?? '', 'effort', entry.label)
  const config: AgentConfig = {
    ...((s.agents[agentId] as AgentConfig | undefined) ?? { enabled: true }),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {})
  }
  let command = buildAgentLaunchCommand(entry, config)
  let promptFile: string | null = null
  const prompt = req.prompt?.trim() ?? ''
  if (prompt) {
    if (!entry.promptArg) throw new Error(`${entry.label} can't take a first prompt. Use Claude Code, Codex or Cursor.`)
    const rel = `${PROMPT_FILE_DIR}/open-${randomUUID().slice(0, 8)}.md`
    if (!writePromptFile(folder, rel, prompt)) throw new Error(`Could not write the prompt file in ${folder}.`)
    promptFile = rel
    command += ` "Read ${rel} and do the task it describes."`
  }
  trustFolder(folder, agentId)
  return { order: { agentId: agentId as never, command, label: entry.label }, promptFile }
}

function windowFor(folder: string): { id: string; fresh: boolean } {
  const held = findWorkspaceHolder({ folderPath: folder, worktreePath: folder }, null, () => true)
  if (held && getManagedWindow(held)) return { id: held, fresh: false }
  if (process.env.SATURA_SINGLE_WINDOW === '1') {
    const main = listWindows().find((w) => w.role === 'primary')
    if (main) return { id: main.id, fresh: false }
    return { id: createAppWindow(undefined, { role: 'primary' }), fresh: true }
  }
  const empty = listWindows().find((w) => w.role === 'primary' && !windowHasWorkspaces(w.id))
  if (empty) return { id: empty.id, fresh: false }
  return { id: createAppWindow(undefined, { role: 'secondary', label: basename(folder) }), fresh: true }
}

let queue: Promise<unknown> = Promise.resolve()

export function openProject(req: OpenRequest): Promise<OpenResult> {
  const run = queue.then(() => openNow(req), () => openNow(req))
  queue = run.catch(() => undefined)
  return run
}

async function openNow(req: OpenRequest): Promise<OpenResult> {
  const raw = String(req.folder ?? '').trim()
  if (!raw || !isAbsolute(raw)) throw new Error('folder must be an absolute path.')
  const folder = resolve(raw)
  const created = await ensureProject(folder, req)
  const unity = unityProvider.isProject(folder)
  const { order, promptFile } = agentLaunch(folder, req)
  const target = windowFor(folder)
  const win = getManagedWindow(target.id)
  if (!win) throw new Error('The window closed before the project opened.')
  const wcId = win.webContents.id
  const until = Date.now() + READY_MS
  let done: OpenDone | null = null
  while (Date.now() < until) {
    if (win.isDestroyed()) throw new Error('The window closed before the project opened.')
    done = (await rendererCall(wcId, { kind: 'open', payload: { folderPath: folder, unity, agent: order } }, 5000).catch(() => null)) as OpenDone | null
    if (done?.ready) break
    await sleep(500)
  }
  if (!done?.ready) throw new Error('The window did not get ready to open the project.')
  if (req.focus !== false) focusWindow(target.id)
  console.log(`[open] ${folder} in window ${target.id}${created ? ' (created)' : ''}${order ? `, agent ${order.label}` : ''}`)
  return {
    folder,
    created,
    unity,
    window: target.id,
    workspaceId: done.workspaceId ?? null,
    agent: order ? { id: order.agentId, ptyId: done.ptyId ?? null, promptFile } : null
  }
}

const FLAGS = ['--open', '--new', '--unity', '--agent', '--model', '--effort', '--prompt', '--prompt-file', '--result'] as const

export function openRequestFromArgv(argv: string[], cwd: string): { req: OpenRequest; result: string | null } | null {
  const at = argv.indexOf('--open')
  if (at < 0) return null
  const value = (flag: (typeof FLAGS)[number]): string => {
    const i = argv.indexOf(flag)
    const v = i >= 0 ? argv[i + 1] : undefined
    return v && !(FLAGS as readonly string[]).includes(v) ? v : ''
  }
  const abs = (p: string): string => (p ? resolve(cwd || process.cwd(), p) : '')
  const promptFile = abs(value('--prompt-file'))
  const prompt = value('--prompt') || (promptFile && existsSync(promptFile) ? readFileSync(promptFile, 'utf8') : '')
  return {
    req: {
      folder: abs(value('--open')),
      create: argv.includes('--new'),
      unity: value('--unity'),
      agent: value('--agent'),
      model: value('--model'),
      effort: value('--effort'),
      prompt
    },
    result: abs(value('--result')) || null
  }
}

export function openFromArgv(argv: string[], cwd: string): boolean {
  const parsed = openRequestFromArgv(argv, cwd)
  if (!parsed) return false
  const write = (body: unknown): void => {
    if (!parsed.result) return
    try {
      writeFileSync(parsed.result, JSON.stringify(body, null, 2))
    } catch (e) {
      console.log(`[open] could not write ${parsed.result}: ${(e as Error).message}`)
    }
  }
  void app
    .whenReady()
    .then(() => openProject(parsed.req))
    .then((r) => write({ ok: true, ...r }))
    .catch((e: Error) => {
      console.log(`[open] ${parsed.req.folder}: ${e.message}`)
      write({ ok: false, error: e.message })
    })
  return true
}
