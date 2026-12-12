import { webContents, BrowserWindow } from 'electron'
import { checkStarPrompt, ghStarStatus, makeStarDue, readStarState, resetStarState, setGhFake, showStarPrompt, starPromptShowing, starStatePath } from '../star-prompt'
import { defineHandle } from './registry'

defineHandle({
  name: 'star.prompt',
  side: 'main',
  description:
    "Drives the GitHub star prompt. op: state (the saved state in ~/.satura/star-prompt.json, whether the prompt shows, what gh says about the star), show (opens the prompt in the calling window now), due (makes the prompt due now and runs the same check the minute timer runs, as if the app were packaged), tick (runs the minute timer's check once as it is, so a hidden or unfocused window or a time not yet due answers without showing), reset (forgets every answer). gh: 'ok' | 'fail' | 'starred' | 'missing' fakes the gh CLI for the rest of this app run so a click never stars for real; 'real' goes back to the real gh. Returns the state after it.",
  params: { op: 'state', gh: '' },
  async run(p, ctx) {
    const fake = String(p.gh ?? '')
    if (fake === 'real') setGhFake(null)
    else if (fake === 'ok' || fake === 'fail' || fake === 'starred' || fake === 'missing') setGhFake(fake)
    const op = String(p.op ?? 'state')
    let result: unknown = null
    if (op === 'reset') resetStarState()
    else if (op === 'due') {
      makeStarDue()
      result = await checkStarPrompt(true)
    } else if (op === 'tick') {
      result = await checkStarPrompt()
    } else if (op === 'show') {
      const wc = ctx.window === null ? null : webContents.fromId(ctx.window)
      const win = wc ? BrowserWindow.fromWebContents(wc) : null
      result = await showStarPrompt(win)
    }
    return { result, file: starStatePath(), state: readStarState(), showing: starPromptShowing(), gh: await ghStarStatus() }
  }
})
