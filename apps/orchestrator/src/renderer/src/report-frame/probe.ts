import { announceFind, findRanges, revealRange, scrollRangeIntoView, setFindHighlights } from '../lib/find-in-view'
import { emit } from './channel'

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function hostEl(): HTMLElement {
  const host = document.querySelector<HTMLElement>('.rk-host')
  if (!host) throw new Error('The report is not on screen.')
  return host
}

function readView(host: HTMLElement): Record<string, unknown> {
  const hb = host.getBoundingClientRect()
  const unit = host.clientHeight > 0 ? hb.height / host.clientHeight || 1 : 1
  const items = [...host.querySelectorAll<HTMLElement>('[data-rk-item]')]
  const shown = items
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ r }) => r.bottom > hb.top + 1 && r.top < hb.bottom - 1)
    .sort((a, b) => a.r.top - b.r.top)
  const first = shown[0]
  return {
    blocks: Number(host.querySelector<HTMLElement>('[data-rk-blocks]')?.dataset.rkBlocks ?? 0),
    mounted: items.map((el) => Number(el.dataset.rkItem)).sort((a, b) => a - b),
    visible: shown.map(({ el }) => Number(el.dataset.rkItem)),
    first: first ? { index: Number(first.el.dataset.rkItem), top: Math.round((first.r.top - hb.top) / unit), text: (first.el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) } : null,
    scrollTop: Math.round(host.scrollTop),
    scrollHeight: host.scrollHeight,
    clientHeight: host.clientHeight,
    nodes: host.getElementsByTagName('*').length
  }
}

async function watchView(host: HTMLElement, ms: number): Promise<Record<string, unknown>> {
  const unit = (): number => (host.clientHeight > 0 ? host.getBoundingClientRect().height / host.clientHeight || 1 : 1)
  const hb = host.getBoundingClientRect()
  const hit = document.elementFromPoint(hb.left + hb.width / 2, hb.top + hb.height / 2)
  const anchor = hit?.closest<HTMLElement>('.rk-card, [data-rk-item]') ?? null
  const read = (): { top: number; at: number | null; heights: Map<string, number>; views: Map<Element, number> } => ({
    top: Math.round(host.scrollTop),
    at: anchor?.isConnected ? Math.round((anchor.getBoundingClientRect().top - host.getBoundingClientRect().top) / unit()) : null,
    heights: new Map([...host.querySelectorAll<HTMLElement>('[data-rk-item]')].map((el) => [el.dataset.rkItem ?? '', el.offsetHeight])),
    views: new Map([...host.querySelectorAll<HTMLElement>('.srv-main > .sr-viewport, .srv-stage > .sr-viewport')].map((el) => [el, el.offsetHeight]))
  })
  const started = performance.now()
  const log: string[] = []
  let samples = 0
  let scrollMoves = 0
  let anchorMoves = 0
  let maxAnchorMove = 0
  let heightChanges = 0
  let viewportChanges = 0
  let last = read()
  while (performance.now() - started < ms) {
    await wait(33)
    const now = read()
    samples++
    const t = Math.round(performance.now() - started)
    if (now.top !== last.top) {
      scrollMoves++
      log.push(`${t} scrollTop ${last.top} -> ${now.top}`)
    }
    if (now.at !== null && last.at !== null && now.at !== last.at) {
      anchorMoves++
      maxAnchorMove = Math.max(maxAnchorMove, Math.abs(now.at - last.at))
      log.push(`${t} on screen ${last.at} -> ${now.at}`)
    }
    for (const [k, h] of now.heights) {
      const before = last.heights.get(k)
      if (before !== undefined && before !== h) {
        heightChanges++
        log.push(`${t} block ${k} ${before} -> ${h}`)
      }
    }
    for (const [el, h] of now.views) {
      const before = last.views.get(el)
      if (before !== undefined && before !== h) viewportChanges++
    }
    last = now
  }
  return { ms: Math.round(performance.now() - started), samples, scrollMoves, anchorMoves, maxAnchorMove, heightChanges, viewportChanges, anchor: anchor ? (anchor.querySelector('.rk-card-title')?.textContent ?? anchor.className).slice(0, 60) : null, log: log.slice(0, 80) }
}

export async function probeView(p: { scrollTop?: number; anchor?: string; click?: string; watch?: number }): Promise<Record<string, unknown>> {
  let host = hostEl()
  const out: Record<string, unknown> = {}
  const top = Number(p.scrollTop)
  if (Number.isFinite(top) && top >= 0) {
    host.scrollTop = top
    if (!p.watch) await wait(700)
  }
  const anchor = String(p.anchor ?? '')
  if (anchor) {
    const link = document.createElement('a')
    link.href = `#${encodeURIComponent(anchor)}`
    link.hidden = true
    host.appendChild(link)
    link.click()
    link.remove()
    await wait(1500)
    host = hostEl()
    const target = host.querySelector<HTMLElement>(`#${CSS.escape(anchor)}`)
    const hb = host.getBoundingClientRect()
    const unit = host.clientHeight > 0 ? hb.height / host.clientHeight || 1 : 1
    out.anchor = target ? { top: Math.round((target.getBoundingClientRect().top - hb.top) / unit), scrollTop: Math.round(host.scrollTop) } : null
  }
  const click = String(p.click ?? '')
  if (click) {
    const el = host.querySelector<HTMLElement>(click) ?? document.querySelector<HTMLElement>(click)
    if (!el) throw new Error(`Nothing in the report matches ${click}.`)
    el.click()
    await wait(2500)
    host = hostEl()
  }
  const watch = Math.min(60000, Math.max(0, Number(p.watch) || 0))
  if (watch) out.watch = await watchView(host, watch)
  return { ...readView(host), ...out }
}

const owner = Symbol('frame-find')
let ranges: Range[] = []
let watching: MutationObserver | null = null
let changedTimer = 0

function findRoot(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.rk-host') ?? document.querySelector<HTMLElement>('.dk-tile-content') ?? document.querySelector<HTMLElement>('#root')
}

export async function findOpen(open: boolean): Promise<boolean> {
  const root = findRoot()
  if (!open) {
    watching?.disconnect()
    watching = null
    ranges = []
    setFindHighlights(owner, [], null)
    await announceFind(root, false)
    return true
  }
  await announceFind(root, true)
  watching?.disconnect()
  watching = new MutationObserver(() => {
    window.clearTimeout(changedTimer)
    changedTimer = window.setTimeout(() => emit({ e: 'findChanged' }), 150)
  })
  if (root) watching.observe(root, { childList: true, subtree: true, characterData: true })
  return true
}

export function findText(text: string): number {
  const root = findRoot()
  ranges = root ? findRanges(root, text) : []
  setFindHighlights(owner, ranges, null)
  return ranges.length
}

export function findShow(index: number, scroll: boolean): Record<string, number> | null {
  const root = findRoot()
  const current = index >= 0 ? (ranges[index] ?? null) : null
  setFindHighlights(owner, ranges, current)
  if (!current || !root || !scroll) return null
  if (revealRange(current, root)) requestAnimationFrame(() => requestAnimationFrame(() => scrollRangeIntoView(current, root)))
  else scrollRangeIntoView(current, root)
  const r = current.getBoundingClientRect()
  return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: window.innerHeight }
}
