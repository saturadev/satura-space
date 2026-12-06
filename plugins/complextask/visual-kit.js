const TAU = Zdog.TAU
const INK = '#f2f3f6'
const DIM = 'rgba(242,243,246,0.24)'
const ACC = '#8196ff'
const BG = '#0b0c0f'
const data = JSON.parse(document.getElementById('ct-data').textContent)
const cards = []
let pick = null

function makeKit(root, card) {
  const p3 = (p) => [(p && p[0]) || 0, (p && p[1]) || 0, (p && p[2]) || 0]
  const pt = (p) => ({ x: p3(p)[0], y: -p3(p)[1], z: p3(p)[2] })
  const color = (o) => (o && o.hot ? ACC : o && o.dim ? DIM : INK)
  const width = (o, d) => (o && o.w) || d
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
  const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s]
  const len = (a) => Math.hypot(a[0], a[1], a[2])
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
  const norm = (a) => mul(a, 1 / (len(a) || 1))
  const k = {
    Z: Zdog,
    root,
    view(o) {
      Object.assign(card.view, o)
    },
    line(pts, o) {
      new Zdog.Shape({ addTo: root, path: pts.map(pt), closed: !!(o && o.closed), stroke: width(o, 1.6), color: color(o) })
    },
    dash(a, b, o) {
      const d = sub(p3(b), p3(a))
      const n = Math.max(3, Math.round(len(d) / 5))
      for (let i = 0; i < n; i += 2) k.line([add(p3(a), mul(d, i / n)), add(p3(a), mul(d, (i + 1) / n))], o)
    },
    arc(a, b, h = 40, n = 20) {
      const out = []
      for (let i = 0; i <= n; i++) {
        const q = add(p3(a), mul(sub(p3(b), p3(a)), i / n))
        q[1] += Math.sin(Math.PI * (i / n)) * h
        out.push(q)
      }
      return out
    },
    arrow(pts, o) {
      const ps = pts.map(p3)
      k.line(ps, o)
      const e = ps[ps.length - 1]
      const d = norm(sub(e, ps[ps.length - 2]))
      let s = cross(d, [0, 0, 1])
      if (len(s) < 0.3) s = cross(d, [1, 0, 0])
      s = norm(s)
      const h = (o && o.head) || 7
      const b = add(e, mul(d, -h))
      k.line([add(b, mul(s, h * 0.6)), e, add(b, mul(s, -h * 0.6))], o)
    },
    floor(w = 140, d = 100, o) {
      new Zdog.Rect({ addTo: root, width: w, height: d, rotate: { x: TAU / 4 }, stroke: width(o, 1.4), color: color(o) })
      const g = (o && o.grid) || 20
      for (let x = -w / 2 + g; x < w / 2 - 0.1; x += g) k.line([[x, 0, -d / 2], [x, 0, d / 2]], { w: 0.7, dim: true })
      for (let z = -d / 2 + g; z < d / 2 - 0.1; z += g) k.line([[-w / 2, 0, z], [w / 2, 0, z]], { w: 0.7, dim: true })
    },
    player(x = 0, z = 0, o) {
      const h = (o && o.h) || 36
      const r = (o && o.r) || 8
      const y = (o && o.y) || 0
      const g = new Zdog.Group({ addTo: root, translate: { x, y: -y, z } })
      const path = [{ y: -r }, { y: -(h - r) }]
      new Zdog.Shape({ addTo: g, path, stroke: r * 2 + 1.8, color: color(o) })
      new Zdog.Shape({ addTo: g, path, stroke: r * 2 - 1.8, color: BG })
    },
    crate(x = 0, z = 0, s = 16, o) {
      new Zdog.Box({ addTo: root, width: s, height: s, depth: s, translate: { x, y: -((o && o.y) || 0) - s / 2, z }, stroke: width(o, 1.4), color: color(o), fill: false })
    },
    box(c, size, o) {
      const s = p3(size)
      new Zdog.Box({ addTo: root, width: s[0], height: s[1], depth: s[2], translate: pt(c), stroke: width(o, 1.4), color: color(o), fill: false })
    },
    ring(x = 0, z = 0, r = 30, o) {
      new Zdog.Ellipse({ addTo: root, diameter: r * 2, rotate: { x: TAU / 4 }, translate: { x, y: -((o && o.y) || 0.5), z }, stroke: width(o, 1.6), color: color(o) })
    },
    circle(c, r = 8, o) {
      new Zdog.Ellipse({ addTo: root, diameter: r * 2, translate: pt(c), stroke: width(o, 1.6), color: color(o), fill: !!(o && o.fill) })
    },
    rect(c, w, h, o) {
      const opts = { addTo: root, width: w, height: h, translate: pt(c), stroke: width(o, 1.6), color: color(o), fill: !!(o && o.fill) }
      if (o && o.r) new Zdog.RoundedRect({ ...opts, cornerRadius: o.r })
      else new Zdog.Rect(opts)
    },
    camera(pos, o) {
      const q = o || {}
      const c = p3(pos)
      const to = p3(q.to || [0, 18, 0])
      const d = norm(sub(to, c))
      let up = Math.abs(d[1]) > 0.9 ? [0, 0, -1] : [0, 1, 0]
      const right = norm(cross(d, up))
      up = cross(right, d)
      const fw = q.fw || 60
      const fh = q.fh || 42
      const corners = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([a, b]) => add(add(to, mul(right, (a * fw) / 2)), mul(up, (b * fh) / 2)))
      const hot = q.cold ? {} : { hot: true }
      corners.forEach((p) => k.line([c, p], { ...hot, w: 0.8 }))
      k.line(corners, { ...hot, w: 1.2, closed: true })
      new Zdog.Box({ addTo: root, width: 13, height: 10, depth: 10, translate: pt(c), stroke: 1.6, color: color(hot), fill: false })
      new Zdog.Shape({ addTo: root, translate: pt(add(c, mul(d, 7))), stroke: 7, color: color(hot) })
    },
    label(text, pos, o) {
      card.labels.push({ text: String(text), a: new Zdog.Anchor({ addTo: root, translate: pt(pos) }), hot: !!(o && o.hot), size: (o && o.size) || 9 })
    },
    key(x, y, text, o) {
      const w = (o && o.wide) || 18
      k.rect([x, y, 0], w, 18, { ...o, r: 3 })
      k.label(text, [x, y, 0], { ...o, size: 8 })
    },
  }
  return k
}

function build(el, opt, i) {
  const canvas = el.querySelector('canvas')
  const card = { el, view: { rx: -20, ry: -35, zoom: 1, sway: 8, y: 18, ...(data.view || {}) }, labels: [], fit: 1, phase: i * 1.9, popAt: -1e9 }
  card.illo = new Zdog.Illustration({ element: canvas, zoom: 1 })
  card.root = new Zdog.Anchor({ addTo: card.illo })
  const kit = makeKit(card.root, card)
  try {
    new Function(...Object.keys(kit), opt.scene)(...Object.values(kit))
  } catch (e) {
    el.querySelector('.err').textContent = String((e && e.message) || e)
  }
  const fit = () => {
    const w = canvas.parentElement.clientWidth
    const h = canvas.parentElement.clientHeight
    if (!w || !h) return
    card.illo.setSize(w, h)
    card.fit = Math.min(w / 190, h / 140)
  }
  new ResizeObserver(fit).observe(canvas.parentElement)
  fit()
  return card
}

function labels(card) {
  const il = card.illo
  const ctx = il.ctx
  const pr = il.pixelRatio
  for (const l of card.labels) {
    const o = l.a.renderOrigin
    ctx.font = '600 ' + l.size * il.zoom * pr + 'px system-ui, -apple-system, "Segoe UI", sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillStyle = l.hot ? ACC : INK
    ctx.fillText(l.text, (il.width / 2 + o.x * il.zoom) * pr, (il.height / 2 + o.y * il.zoom) * pr)
  }
}

function frame(ms) {
  const t = ms / 1000
  for (const c of cards) {
    const v = c.view
    c.root.rotate.x = (v.rx * Math.PI) / 180
    c.root.rotate.y = (v.ry * Math.PI) / 180 + ((v.sway * Math.PI) / 180) * Math.sin(t * 0.45 + c.phase)
    const o = new Zdog.Vector({ y: -v.y }).rotate(c.root.rotate)
    c.root.translate.set({ x: -o.x, y: -o.y, z: -o.z })
    const p = Math.min(1, Math.max(0, (ms - c.popAt) / 420))
    c.illo.zoom = c.fit * v.zoom * (1 + 0.07 * Math.sin(Math.PI * p))
    c.illo.updateRenderGraph()
    labels(c)
  }
  requestAnimationFrame(frame)
}

function setPick(label) {
  if (label === pick) return
  pick = label
  for (const c of cards) {
    const on = label != null && c.el.dataset.label === label
    c.el.classList.toggle('on', on)
    c.el.classList.toggle('off', label != null && !on)
    if (on) c.popAt = performance.now()
  }
}

document.querySelectorAll('.c').forEach((el, i) => cards.push(build(el, data.options[i], i)))
window.addEventListener('message', (e) => {
  if (e.data && 'pick' in e.data) setPick(e.data.pick)
})
const post = () => parent.postMessage({ ctVisual: document.documentElement.scrollHeight }, '*')
new ResizeObserver(post).observe(document.body)
post()
requestAnimationFrame(frame)
