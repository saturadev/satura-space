import { app } from 'electron'
import type { ExecSnapshot } from '@shared/agent-exec'
import { rendererCall } from '../agent-exec'
import { openProject } from '../open-project'
import { markQuitConfirmed, setCloseTerminalsOnQuit } from '../quit-state'
import { getLiveWindowSession } from '../session-registry'
import { unityProvider } from '../unity/unity-instance-provider'
import { getManagedWindow, listWindows } from '../window/window-manager'
import { defineHandle } from './registry'

defineHandle({
  name: 'app.status',
  side: 'main',
  released: true,
  description:
    'What the running app has open: version, every window (id, label, primary or secondary, focused) and the projects open in it (name, folder, whether it is a Unity project, active) with their agent terminals (id, agent, status, parent). Works from anywhere, no project needed.',
  params: {},
  async run() {
    const windows = await Promise.all(
      listWindows().map(async (w) => {
        const state = getLiveWindowSession(w.id)?.workspace
        const wcId = getManagedWindow(w.id)?.webContents.id
        const projects = await Promise.all(
          (state?.workspaces ?? []).map(async (ws) => {
            const folder = ws.worktreePath || ws.folderPath || ''
            const snap = (wcId !== undefined && folder
              ? await rendererCall(wcId, { kind: 'snapshot', payload: { projectRoot: folder } }, 3000).catch(() => null)
              : null) as ExecSnapshot | null
            return {
              name: ws.name,
              folder,
              unity: folder ? unityProvider.isProject(folder) : false,
              active: state?.activeWorkspaceId === ws.id,
              agents: (snap?.terminals ?? []).map((t) => ({
                id: t.ptyId.slice(0, 8),
                label: t.label,
                agent: t.agentId,
                status: t.status,
                parent: t.parentPtyId ? t.parentPtyId.slice(0, 8) : null
              }))
            }
          })
        )
        return { id: w.id, label: w.label, role: w.role, focused: w.focused, projects }
      })
    )
    return { version: app.getVersion(), packaged: app.isPackaged, windows }
  }
})

defineHandle({
  name: 'project.open',
  side: 'main',
  released: true,
  description:
    "Opens a folder in Satura Space, each project in its own window, and can start an agent in it with a task. folder: absolute path. new: true creates a Unity 3D project there first (newest installed Unity, or unity: '6000.5.4f1'); several creations queue. agent: claude, codex, cursor and the other agent ids, with model and effort as in Settings; prompt: the agent's first task, saved under .sspace/agent-prompts and handed to it. A project already open gets its window focused and the agent opens in a new tab there. focus: false leaves the window where it is. Returns folder, created, unity, window, workspaceId and the agent's terminal id and prompt file.",
  params: { folder: '', new: false, unity: '', agent: '', model: '', effort: '', prompt: '', focus: true },
  long: true,
  agentOnly: true,
  async run(p, ctx) {
    const r = await openProject({
      folder: String(p.folder ?? ''),
      create: p.new === true,
      unity: String(p.unity ?? ''),
      agent: String(p.agent ?? ''),
      model: String(p.model ?? ''),
      effort: String(p.effort ?? ''),
      prompt: String(p.prompt ?? ''),
      focus: p.focus !== false
    })
    ctx.log(`opened ${r.folder} in window ${r.window}${r.created ? ', created it' : ''}${r.agent ? `, agent ${r.agent.id}` : ''}`)
    return r
  }
})

defineHandle({
  name: 'app.quit',
  side: 'main',
  released: true,
  agentOnly: true,
  description:
    "Quits Satura Space the way its Quit dialog does, without asking: Unity editors stop gracefully and the windows come back on the next start. keepTerminals: true keeps the terminal sessions and their agents running in the background, like 'Quit but keep terminals'.",
  params: { keepTerminals: false },
  async run(p, ctx) {
    setCloseTerminalsOnQuit(p.keepTerminals !== true)
    markQuitConfirmed()
    ctx.log(`quitting${p.keepTerminals === true ? ', keeping terminals' : ''}`)
    setTimeout(() => app.quit(), 300)
    return { quitting: true, keepTerminals: p.keepTerminals === true }
  }
})

const DIALOGS_JS = `(() => {
  const seen = new Set()
  const out = []
  for (const el of document.querySelectorAll('[role=dialog], [role=alertdialog], [aria-modal=true]')) {
    if (seen.has(el) || el.offsetParent === null && getComputedStyle(el).position !== 'fixed') continue
    seen.add(el)
    const heading = el.querySelector('h1, h2, h3, [id$=title]')
    const buttons = [...el.querySelectorAll('button')].map((b) => b.innerText.trim()).filter(Boolean)
    const options = [...el.querySelectorAll('input[type=checkbox], [role=checkbox], input[type=radio], [role=radio]')].map((c) => {
      const row = c.closest('label, li, [role=option], div')
      return { label: (row ? row.innerText : c.getAttribute('aria-label') || '').trim().split('\\n')[0], checked: c.checked ?? c.getAttribute('aria-checked') === 'true' }
    })
    out.push({ title: (heading ? heading.innerText : el.innerText.split('\\n')[0]).trim(), text: el.innerText.trim().slice(0, 600), buttons, options })
  }
  return out
})()`

function answerJs(button: string, check: string[], uncheck: string[]): string {
  return `(async () => {
    const want = ${JSON.stringify(button.trim().toLowerCase())}
    const check = ${JSON.stringify(check.map((c) => c.trim().toLowerCase()))}
    const uncheck = ${JSON.stringify(uncheck.map((c) => c.trim().toLowerCase()))}
    for (const el of document.querySelectorAll('[role=dialog], [role=alertdialog], [aria-modal=true]')) {
      for (const c of el.querySelectorAll('input[type=checkbox], [role=checkbox]')) {
        const row = c.closest('label, li, [role=option], div')
        const label = (row ? row.innerText : c.getAttribute('aria-label') || '').trim().split('\\n')[0].toLowerCase()
        const on = c.checked ?? c.getAttribute('aria-checked') === 'true'
        if ((check.includes(label) && !on) || (uncheck.includes(label) && on)) c.click()
      }
      const b = [...el.querySelectorAll('button')].find((x) => x.innerText.trim().toLowerCase() === want)
      if (b) { b.click(); return el.innerText.trim().split('\\n')[0] }
    }
    return null
  })()`
}

async function windowDialogs(): Promise<{ window: string; label: string; dialogs: unknown[] }[]> {
  const out: { window: string; label: string; dialogs: unknown[] }[] = []
  for (const w of listWindows()) {
    const wc = getManagedWindow(w.id)?.webContents
    if (!wc || wc.isDestroyed()) continue
    const dialogs = (await wc.executeJavaScript(DIALOGS_JS).catch(() => [])) as unknown[]
    if (dialogs.length) out.push({ window: w.id, label: w.label, dialogs })
  }
  return out
}

defineHandle({
  name: 'app.dialogs',
  side: 'main',
  released: true,
  description:
    "Lists the dialogs open in the app's windows right now (Quit, Close window, Restore Claude sessions, unsaved changes and any other modal): per window its id and label, and per dialog the title, text, buttons and checkboxes with whether each is checked. Answer one with app.answer.",
  params: {},
  async run() {
    return windowDialogs()
  }
})

defineHandle({
  name: 'app.answer',
  side: 'main',
  released: true,
  agentOnly: true,
  description:
    "Answers an open app dialog by pressing the button with this label (case-insensitive), first setting checkboxes: check and uncheck are lists of option labels as app.dialogs shows them. window: a window id from app.dialogs, or empty for the first window that has a dialog with that button. Returns the window and the dialog's title, then the dialogs still open.",
  params: { button: '', window: '', check: [] as string[], uncheck: [] as string[] },
  async run(p, ctx) {
    const button = String(p.button ?? '').trim()
    if (!button) throw new Error('Pass button, the label of the button to press.')
    const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : typeof v === 'string' && v ? [v] : [])
    const only = String(p.window ?? '')
    for (const w of listWindows()) {
      if (only && w.id !== only) continue
      const wc = getManagedWindow(w.id)?.webContents
      if (!wc || wc.isDestroyed()) continue
      const title = (await wc.executeJavaScript(answerJs(button, list(p.check), list(p.uncheck))).catch(() => null)) as string | null
      if (title) {
        ctx.log(`pressed ${button} in "${title}" (window ${w.id})`)
        await new Promise((r) => setTimeout(r, 400))
        return { window: w.id, dialog: title, pressed: button, open: await windowDialogs() }
      }
    }
    throw new Error(`No open dialog has a ${button} button${only ? ` in window ${only}` : ''}. app.dialogs lists them.`)
  }
})
