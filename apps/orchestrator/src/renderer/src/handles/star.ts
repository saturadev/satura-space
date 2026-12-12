import { defineHandle } from './registry'

function read(): Record<string, unknown> {
  const el = document.querySelector<HTMLElement>('[data-star-prompt]')
  if (!el) return { open: false }
  return {
    open: true,
    phase: el.dataset.starPrompt,
    title: el.querySelector('h2')?.textContent ?? '',
    how: el.querySelector('[data-star-how]')?.textContent ?? '',
    buttons: [...el.querySelectorAll<HTMLButtonElement>('[data-star-action]')].map((b) => ({ action: b.dataset.starAction, text: b.textContent ?? '', enabled: !b.disabled }))
  }
}

defineHandle({
  name: 'star.ui',
  side: 'renderer',
  description:
    "Reads the GitHub star prompt in this window and optionally clicks one of its buttons like a user. click: 'star' (Star on GitHub or Open GitHub), 'later', 'escape' (presses Escape), 'backdrop' (clicks outside the card), '' only reads. Waits waitMs after a click. Returns open, phase (ask, starring, thanks), title, the how line and the buttons, before and after the click.",
  params: { click: '', waitMs: 600 },
  async run(p) {
    const before = read()
    const click = String(p.click ?? '')
    if (click) {
      const el = document.querySelector<HTMLElement>('[data-star-prompt]')
      if (!el) throw new Error('The star prompt is not open.')
      if (click === 'escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      else if (click === 'backdrop') el.parentElement?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      else {
        const b = el.querySelector<HTMLButtonElement>(`[data-star-action="${click}"]`)
        if (!b) throw new Error(`No ${click} button on the star prompt.`)
        b.click()
      }
      await new Promise((r) => setTimeout(r, Math.max(0, Number(p.waitMs) || 0)))
    }
    return { before, after: click ? read() : undefined }
  }
})
