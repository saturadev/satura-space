import Zdog from './vendor/zdog'
import { parseScene, type SceneCall, type SceneValue } from './shared'

type V3 = [number, number, number]
type Opts = { [k: string]: any }

const TAU: number = Zdog.TAU
const INK = '#f2f3f6'
const DIM = 'rgba(242,243,246,0.24)'
const ACC = '#8196ff'
const BG = '#0b0c0f'

export interface SceneCard {
  error: string | null
  pick(): void
  stop(): void
}

export function mountScene(canvas: HTMLCanvasElement, scene: string, view: Record<string, number> | null, phase: number): SceneCard {
  const illo = new Zdog.Illustration({ element: canvas, zoom: 1 })
  const root = new Zdog.Anchor({ addTo: illo })
  const v = { rx: -20, ry: -35, zoom: 1, sway: 8, y: 18, ...(view ?? {}) }
  const labels: { text: string; a: any; hot: boolean; size: number }[] = []
  const p3 = (p: unknown): V3 => (Array.isArray(p) ? [Number(p[0]) || 0, Number(p[1]) || 0, Number(p[2]) || 0] : [0, 0, 0])
  const pt = (p: unknown) => {
    const [x, y, z] = p3(p)
    return { x, y: -y, z }
  }
  const color = (o?: Opts) => (o?.hot ? ACC : o?.dim ? DIM : INK)
  const width = (o: Opts | undefined, d: number): number => o?.w || d
  const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
  const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
  const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s]
  const len = (a: V3) => Math.hypot(a[0], a[1], a[2])
  const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  const norm = (a: V3) => mul(a, 1 / (len(a) || 1))
  const kit: Record<string, (...a: any[]) => unknown> = {
    view(o?: Opts) {
      for (const k of Object.keys(o ?? {})) if (typeof o![k] === 'number') (v as Opts)[k] = o![k]
    },
    line(pts: unknown[], o?: Opts) {
      new Zdog.Shape({ addTo: root, path: (pts ?? []).map(pt), closed: !!o?.closed, stroke: width(o, 1.6), color: color(o) })
    },
    dash(a: unknown, b: unknown, o?: Opts) {
      const d = sub(p3(b), p3(a))
      const n = Math.max(3, Math.round(len(d) / 5))
      for (let i = 0; i < n; i += 2) kit.line([add(p3(a), mul(d, i / n)), add(p3(a), mul(d, (i + 1) / n))], o)
    },
    arc(a: unknown, b: unknown, h = 40, n = 20) {
      const out: V3[] = []
      for (let i = 0; i <= n; i++) {
        const q = add(p3(a), mul(sub(p3(b), p3(a)), i / n))
        q[1] += Math.sin(Math.PI * (i / n)) * h
        out.push(q)
      }
      return out
    },
    arrow(pts: unknown[], o?: Opts) {
      const ps = (pts ?? []).map(p3)
      if (ps.length < 2) return
      kit.line(ps, o)
      const e = ps[ps.length - 1]
      const d = norm(sub(e, ps[ps.length - 2]))
      let s = cross(d, [0, 0, 1])
      if (len(s) < 0.3) s = cross(d, [1, 0, 0])
      s = norm(s)
      const h = o?.head || 7
      const b = add(e, mul(d, -h))
      kit.line([add(b, mul(s, h * 0.6)), e, add(b, mul(s, -h * 0.6))], o)
    },
    floor(w = 140, d = 100, o?: Opts) {
      new Zdog.Rect({ addTo: root, width: w, height: d, rotate: { x: TAU / 4 }, stroke: width(o, 1.4), color: color(o) })
      const g = o?.grid || 20
      for (let x = -w / 2 + g; x < w / 2 - 0.1; x += g) kit.line([[x, 0, -d / 2], [x, 0, d / 2]], { w: 0.7, dim: true })
      for (let z = -d / 2 + g; z < d / 2 - 0.1; z += g) kit.line([[-w / 2, 0, z], [w / 2, 0, z]], { w: 0.7, dim: true })
    },
    player(x = 0, z = 0, o?: Opts) {
      const h = o?.h || 36
      const r = o?.r || 8
      const g = new Zdog.Group({ addTo: root, translate: { x, y: -(o?.y || 0), z } })
      const path = [{ y: -r }, { y: -(h - r) }]
      new Zdog.Shape({ addTo: g, path, stroke: r * 2 + 1.8, color: color(o) })
      new Zdog.Shape({ addTo: g, path, stroke: r * 2 - 1.8, color: BG })
    },
    crate(x = 0, z = 0, s = 16, o?: Opts) {
      new Zdog.Box({ addTo: root, width: s, height: s, depth: s, translate: { x, y: -(o?.y || 0) - s / 2, z }, stroke: width(o, 1.4), color: color(o), fill: false })
    },
    box(c: unknown, size: unknown, o?: Opts) {
      const s = p3(size)
      new Zdog.Box({ addTo: root, width: s[0], height: s[1], depth: s[2], translate: pt(c), stroke: width(o, 1.4), color: color(o), fill: false })
    },
    ring(x = 0, z = 0, r = 30, o?: Opts) {
      new Zdog.Ellipse({ addTo: root, diameter: r * 2, rotate: { x: TAU / 4 }, translate: { x, y: -(o?.y || 0.5), z }, stroke: width(o, 1.6), color: color(o) })
    },
    circle(c: unknown, r = 8, o?: Opts) {
      new Zdog.Ellipse({ addTo: root, diameter: r * 2, translate: pt(c), stroke: width(o, 1.6), color: color(o), fill: !!o?.fill })
    },
    rect(c: unknown, w = 20, h = 20, o?: Opts) {
      const opts = { addTo: root, width: w, height: h, translate: pt(c), stroke: width(o, 1.6), color: color(o), fill: !!o?.fill }
      if (o?.r) new Zdog.RoundedRect({ ...opts, cornerRadius: o.r })
      else new Zdog.Rect(opts)
    },
    camera(pos: unknown, o?: Opts) {
      const c = p3(pos)
      const to = p3(o?.to ?? [0, 18, 0])
      const d = norm(sub(to, c))
      let up: V3 = Math.abs(d[1]) > 0.9 ? [0, 0, -1] : [0, 1, 0]
      const right = norm(cross(d, up))
      up = cross(right, d)
      const far = Math.min(len(sub(to, c)) * 0.4, 30)
      const fw = ((o?.fw || 60) * far) / (len(sub(to, c)) || 1)
      const fh = ((o?.fh || 42) * far) / (len(sub(to, c)) || 1)
      const mid = add(c, mul(d, far))
      const corners = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([a, b]) => add(add(mid, mul(right, (a * fw) / 2)), mul(up, (b * fh) / 2)))
      const hot = o?.cold ? {} : { hot: true }
      for (const q of corners) kit.line([c, q], { ...hot, w: 1 })
      kit.line(corners, { ...hot, w: 1.4, closed: true })
      kit.dash(mid, to, { ...hot, w: 0.9 })
      new Zdog.Box({ addTo: root, width: 13, height: 10, depth: 10, translate: pt(c), stroke: 1.6, color: color(hot), fill: false })
      new Zdog.Shape({ addTo: root, translate: pt(add(c, mul(d, 7))), stroke: 7, color: color(hot) })
    },
    label(text: unknown, pos: unknown, o?: Opts) {
      labels.push({ text: String(text), a: new Zdog.Anchor({ addTo: root, translate: pt(pos) }), hot: !!o?.hot, size: o?.size || 9 })
    },
    key(x = 0, y = 0, text: unknown = '', o?: Opts) {
      kit.rect([x, y, 0], o?.wide || 18, 18, { ...o, r: 3 })
      kit.label(text, [x, y, 0], { ...o, size: 8 })
    },
  }
  const evaluate = (x: SceneValue): unknown => {
    if (Array.isArray(x)) return x.map(evaluate)
    if (x && typeof x === 'object') {
      if ('call' in x && 'args' in x && typeof x.call === 'string' && Array.isArray(x.args)) return kit[x.call](...(x.args as SceneValue[]).map(evaluate))
      return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, evaluate(y as SceneValue)]))
    }
    return x
  }
  let error: string | null = null
  try {
    for (const c of parseScene(scene) as SceneCall[]) evaluate(c)
  } catch (e) {
    error = (e as Error).message
  }
  let fit = 1
  let popAt = -1e9
  const resize = () => {
    const box = canvas.parentElement
    if (!box || !box.clientWidth || !box.clientHeight) return
    illo.setSize(box.clientWidth, box.clientHeight)
    fit = Math.min(box.clientWidth / 190, box.clientHeight / 140)
  }
  const observer = new ResizeObserver(resize)
  if (canvas.parentElement) observer.observe(canvas.parentElement)
  resize()
  let ux = 0
  let uy = 0
  let drag: { id: number; x: number; y: number; moved: boolean } | null = null
  let dragged = false
  let swayT = 0
  let last = -1
  canvas.style.touchAction = 'none'
  canvas.style.cursor = 'grab'
  const down = (e: PointerEvent) => {
    if (e.button !== 0 || drag) return
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false }
    dragged = false
    canvas.setPointerCapture(e.pointerId)
    canvas.style.cursor = 'grabbing'
    e.stopPropagation()
  }
  const move = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return
    const dx = e.clientX - drag.x
    const dy = e.clientY - drag.y
    if (!drag.moved && Math.hypot(dx, dy) < 3) return
    drag.moved = true
    drag.x = e.clientX
    drag.y = e.clientY
    uy -= dx * 0.6
    ux = Math.max(-85 - v.rx, Math.min(85 - v.rx, ux - dy * 0.6))
    canvas.dataset.orbit = `${Math.round(v.rx + ux)},${Math.round(v.ry + uy)}`
    e.preventDefault()
    e.stopPropagation()
  }
  const up = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return
    dragged = drag.moved
    drag = null
    canvas.style.cursor = 'grab'
    e.stopPropagation()
  }
  const click = (e: MouseEvent) => {
    if (!dragged) return
    dragged = false
    e.stopPropagation()
    e.preventDefault()
  }
  const touch = (e: TouchEvent) => {
    e.stopPropagation()
    if (e.type === 'touchmove' && e.cancelable) e.preventDefault()
  }
  canvas.addEventListener('pointerdown', down)
  canvas.addEventListener('pointermove', move)
  canvas.addEventListener('pointerup', up)
  canvas.addEventListener('pointercancel', up)
  canvas.addEventListener('click', click, true)
  canvas.addEventListener('touchstart', touch, { passive: true })
  canvas.addEventListener('touchmove', touch, { passive: false })
  let raf = 0
  const frame = (ms: number) => {
    if (last >= 0 && !drag) swayT += ms - last
    last = ms
    root.rotate.x = ((v.rx + ux) * Math.PI) / 180
    root.rotate.y = ((v.ry + uy) * Math.PI) / 180 + ((v.sway * Math.PI) / 180) * Math.sin((swayT / 1000) * 0.45 + phase)
    const o = new Zdog.Vector({ y: -v.y }).rotate(root.rotate)
    root.translate.set({ x: -o.x, y: -o.y, z: -o.z })
    const p = Math.min(1, Math.max(0, (ms - popAt) / 420))
    illo.zoom = fit * v.zoom * (1 + 0.07 * Math.sin(Math.PI * p))
    illo.updateRenderGraph()
    const ctx: CanvasRenderingContext2D = illo.ctx
    const pr: number = illo.pixelRatio
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (const l of labels) {
      const r = l.a.renderOrigin
      ctx.font = `600 ${l.size * illo.zoom * pr}px 'Inter Variable', system-ui, sans-serif`
      ctx.lineWidth = 4 * pr
      ctx.lineJoin = 'round'
      ctx.strokeStyle = BG
      ctx.strokeText(l.text, (illo.width / 2 + r.x * illo.zoom) * pr, (illo.height / 2 + r.y * illo.zoom) * pr)
      ctx.fillStyle = l.hot ? ACC : INK
      ctx.fillText(l.text, (illo.width / 2 + r.x * illo.zoom) * pr, (illo.height / 2 + r.y * illo.zoom) * pr)
    }
    raf = requestAnimationFrame(frame)
  }
  raf = requestAnimationFrame(frame)
  return {
    error,
    pick: () => {
      popAt = performance.now()
    },
    stop: () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
      canvas.removeEventListener('pointerdown', down)
      canvas.removeEventListener('pointermove', move)
      canvas.removeEventListener('pointerup', up)
      canvas.removeEventListener('pointercancel', up)
      canvas.removeEventListener('click', click, true)
      canvas.removeEventListener('touchstart', touch)
      canvas.removeEventListener('touchmove', touch)
    },
  }
}
