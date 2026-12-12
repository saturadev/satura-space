import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { StarPromptInfo, StarPromptResult } from '@shared/api'
import { cliAugmentedPath } from './agents/cli-command-resolver'
import { oldestPrimaryWindow } from './window/window-manager'

export const STAR_REPO = 'saturadev/satura-space'
export const STAR_URL = `https://github.com/${STAR_REPO}`
const FIRST_DELAY_MS = 30 * 60_000
const LATER_MS = 3 * 24 * 60 * 60_000
const CHECK_MS = 60_000

interface StarState {
  firstSeenAt: number
  nextAt: number
  done: boolean
  doneVia?: 'gh' | 'browser' | 'starred'
  laterCount: number
}

type GhFake = 'ok' | 'fail' | 'starred' | 'missing' | null

let ghFake: GhFake = null
let showing = false
let timer: ReturnType<typeof setInterval> | null = null

export function starStatePath(): string {
  return join(homedir(), '.satura', 'star-prompt.json')
}

export function readStarState(): StarState | null {
  try {
    const raw = JSON.parse(readFileSync(starStatePath(), 'utf8'))
    if (typeof raw?.nextAt !== 'number') return null
    return { firstSeenAt: Number(raw.firstSeenAt) || raw.nextAt, nextAt: raw.nextAt, done: !!raw.done, ...(raw.doneVia ? { doneVia: raw.doneVia } : {}), laterCount: Number(raw.laterCount) || 0 }
  } catch {
    return null
  }
}

function writeStarState(s: StarState): void {
  const path = starStatePath()
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(s))
  renameSync(tmp, path)
}

function stateOrNew(): StarState {
  const s = readStarState()
  if (s) return s
  const now = Date.now()
  const fresh = { firstSeenAt: now, nextAt: now + FIRST_DELAY_MS, done: false, laterCount: 0 }
  writeStarState(fresh)
  return fresh
}

export function resetStarState(): void {
  try {
    writeStarState({ firstSeenAt: Date.now(), nextAt: Date.now() + FIRST_DELAY_MS, done: false, laterCount: 0 })
  } catch {
  }
}

export function makeStarDue(): StarState {
  const s = { ...stateOrNew(), nextAt: Date.now() - 1 }
  writeStarState(s)
  return s
}

export function setGhFake(v: GhFake): void {
  ghFake = v
}

function gh(args: string[]): Promise<{ ok: boolean; out: string }> {
  if (ghFake) {
    if (ghFake === 'missing') return Promise.resolve({ ok: false, out: 'gh: command not found' })
    const put = args.includes('PUT')
    if (put) return Promise.resolve(ghFake === 'fail' ? { ok: false, out: 'HTTP 403: Resource not accessible' } : { ok: true, out: '' })
    return Promise.resolve(ghFake === 'starred' ? { ok: true, out: '' } : { ok: false, out: 'HTTP 404: Not Found' })
  }
  return new Promise((done) => {
    execFile('gh', args, { timeout: 15_000, windowsHide: true, env: { ...process.env, PATH: cliAugmentedPath(), GH_PROMPT_DISABLED: '1' } }, (err, stdout, stderr) => {
      done({ ok: !err, out: `${stdout ?? ''}${stderr ?? ''}`.trim() })
    })
  })
}

export async function ghStarStatus(): Promise<'starred' | 'not-starred' | 'no-gh'> {
  const r = await gh(['api', `user/starred/${STAR_REPO}`, '--silent'])
  if (r.ok) return 'starred'
  if (/HTTP 404/.test(r.out)) return 'not-starred'
  return 'no-gh'
}

function enabled(): boolean {
  if (process.env.SATURA_STAR_PROMPT === '1') return true
  if (process.env.SATURA_STAR_PROMPT === '0') return false
  return app.isPackaged
}

async function openRepo(): Promise<void> {
  if (ghFake) {
    console.log(`[star] would open ${STAR_URL} (gh is faked, no browser)`)
    return
  }
  await shell.openExternal(STAR_URL)
}

function finish(via: NonNullable<StarState['doneVia']>): void {
  writeStarState({ ...stateOrNew(), done: true, doneVia: via })
}

export async function showStarPrompt(win: BrowserWindow | null = oldestPrimaryWindow()): Promise<StarPromptInfo | null> {
  if (!win || win.isDestroyed()) return null
  const status = await ghStarStatus()
  if (status === 'starred') {
    finish('starred')
    console.log('[star] already starred with the gh account, never asking')
    return null
  }
  const info: StarPromptInfo = { gh: status === 'not-starred', repo: STAR_REPO, url: STAR_URL }
  showing = true
  win.webContents.send('star:show', info)
  console.log(`[star] asking for a star (${info.gh ? 'gh can star' : 'no gh login, opens GitHub'})`)
  return info
}

export async function checkStarPrompt(force = false): Promise<'shown' | 'done' | 'later' | 'off' | 'busy' | 'no-window'> {
  if (!force && !enabled()) return 'off'
  if (showing) return 'busy'
  const s = stateOrNew()
  if (s.done) return 'done'
  if (!force && Date.now() < s.nextAt) return 'later'
  const win = oldestPrimaryWindow()
  if (!win || win.isDestroyed() || (!force && !win.isFocused())) return 'no-window'
  const info = await showStarPrompt(win)
  return info ? 'shown' : 'done'
}

async function starNow(): Promise<StarPromptResult> {
  showing = false
  const status = await ghStarStatus()
  if (status !== 'no-gh') {
    const r = await gh(['api', '-X', 'PUT', `user/starred/${STAR_REPO}`, '--silent'])
    if (r.ok) {
      finish('gh')
      console.log('[star] starred with gh')
      return { ok: true, via: 'gh' }
    }
    console.log(`[star] gh could not star: ${r.out.slice(0, 200)}`)
    await openRepo()
    finish('browser')
    return { ok: true, via: 'browser', error: r.out.split('\n')[0]?.slice(0, 160) || 'gh could not star' }
  }
  await openRepo()
  finish('browser')
  console.log('[star] opened the repository on GitHub')
  return { ok: true, via: 'browser' }
}

function later(): void {
  showing = false
  const s = stateOrNew()
  writeStarState({ ...s, nextAt: Date.now() + LATER_MS, laterCount: s.laterCount + 1 })
  console.log('[star] later: asking again in 3 days')
}

export function registerStarPrompt(): void {
  ipcMain.handle('star:star', () => starNow())
  ipcMain.handle('star:later', () => later())
  if (!enabled()) return
  stateOrNew()
  timer = setInterval(() => void checkStarPrompt().catch(() => {}), CHECK_MS)
}

export function starPromptShowing(): boolean {
  return showing
}

export function stopStarPrompt(): void {
  if (timer) clearInterval(timer)
  timer = null
}
