import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown, ChevronRight, LayoutTemplate, MoreHorizontal, Plus, TriangleAlert } from 'lucide-react'
import type { TiCapture, TiPopup, TiTargetInfo, TiTouch, TiTouchGo, TiTouchOp, TiTouchRow, TiTouchSection, TunerInspectTarget } from '@shared/tuner-inspector'
import { asTunerPopup, type TunerColor, type TunerCurve, type TunerGradient, type TunerMenuData, type TunerObjectRef, type TunerPopup, type TunerPopupAction } from '@shared/tuner-inspector-popups'
import { TunerPopupHost } from './popups/TunerPopupHost'
import { ActionMenu } from '../../../lib/actions/ActionMenu'
import type { ActionNode } from '../../../lib/actions/action-tree'
import { componentIcon } from '../../../lib/tuner/component-icons'
import type { InspectorScope } from './TunerInspector'

const RETRY_MS = 2500
const SLOP_PX = 7
const AXES = ['X', 'Y', 'Z', 'W']
const AXIS_TINT = ['text-rose-300/90', 'text-emerald-300/90', 'text-sky-300/90', 'text-ink-3']
const WIDE = new Set(['Vector4', 'Quaternion', 'Rect', 'RectInt', 'Bounds', 'BoundsInt'])
const VEC = new Set(['Vector2', 'Vector3', 'Vector2Int', 'Vector3Int'])
const INT_KINDS = new Set(['Integer', 'Vector2Int', 'Vector3Int', 'RectInt', 'BoundsInt', 'ArraySize', 'FixedBufferSize'])
const AXIS_NAMES: Record<string, string[]> = {
  Rect: ['X', 'Y', 'W', 'H'],
  RectInt: ['X', 'Y', 'W', 'H'],
  Bounds: ['X', 'Y', 'Z', 'X', 'Y', 'Z'],
  BoundsInt: ['X', 'Y', 'Z', 'W', 'H', 'D']
}

const folds = new Map<string, Map<string, boolean>>()

interface Model {
  touch: TiTouch
  target: TiTargetInfo
  popups: TiPopup[]
}

interface Editing {
  key: string
  sec: string
  path: string
  popup: TunerPopup
  anchor: HTMLElement | null
  orig: string
  changed: boolean
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function fmtNum(v: unknown, int = false): string {
  if (typeof v === 'string') return v
  if (typeof v !== 'number' || !Number.isFinite(v)) return '0'
  if (int) return String(Math.round(v))
  if (v === 0) return '0'
  const a = Math.abs(v)
  if (a < 1e-4 || a >= 1e7) return v.toExponential(6).replace(/\.?0+e/, 'e')
  return String(Number(v.toPrecision(7)))
}

function parseNum(s: string): number | null {
  const src = s.trim().replace(/,/g, '.')
  if (!src) return null
  let i = 0
  const peek = (): string => src[i] ?? ''
  const space = (): void => {
    while (peek() === ' ') i++
  }
  const atom = (): number => {
    space()
    if (peek() === '(') {
      i++
      const v = sum()
      space()
      if (peek() !== ')') throw new Error('paren')
      i++
      return v
    }
    if (peek() === '-' || peek() === '+') {
      const neg = peek() === '-'
      i++
      const v = atom()
      return neg ? -v : v
    }
    const m = /^(\d+\.?\d*|\.\d+)(e[-+]?\d+)?/i.exec(src.slice(i))
    if (!m) throw new Error('number')
    i += m[0].length
    return Number(m[0])
  }
  const product = (): number => {
    let v = atom()
    for (;;) {
      space()
      const op = peek()
      if (op !== '*' && op !== '/') return v
      i++
      const r = atom()
      v = op === '*' ? v * r : v / r
    }
  }
  const sum = (): number => {
    let v = product()
    for (;;) {
      space()
      const op = peek()
      if (op !== '+' && op !== '-') return v
      i++
      const r = product()
      v = op === '+' ? v + r : v - r
    }
  }
  try {
    const v = sum()
    space()
    return i === src.length && Number.isFinite(v) ? v : null
  } catch {
    return null
  }
}

function sens(v0: number, int: boolean): number {
  const s = Math.max(1, Math.sqrt(Math.abs(v0))) * 0.03
  return int ? Math.max(s, 0.25) : s
}

function clampTo(v: number, r?: [number, number], mn?: number): number {
  if (r) return Math.min(r[1], Math.max(r[0], v))
  if (mn !== undefined) return Math.max(mn, v)
  return v
}

function colorCss(c: TunerColor): string {
  const ch = (x: number): number => Math.round(Math.min(1, Math.max(0, x)) * 255)
  return 'rgba(' + ch(c.r) + ',' + ch(c.g) + ',' + ch(c.b) + ',' + Math.min(1, Math.max(0, c.a)) + ')'
}

function colorHex(c: TunerColor): string {
  const ch = (x: number): string => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0').toUpperCase()
  return '#' + ch(c.r) + ch(c.g) + ch(c.b) + (c.a < 0.998 ? ch(c.a) : '')
}

function gradientCss(g: TunerGradient): string {
  const keys = [...g.colorKeys].sort((a, b) => a.time - b.time)
  if (keys.length === 0) return '#888'
  if (keys.length === 1) return colorCss({ ...keys[0].color, a: 1 })
  return 'linear-gradient(90deg,' + keys.map((k) => colorCss({ ...k.color, a: 1 }) + ' ' + Math.round(k.time * 100) + '%').join(',') + ')'
}

function curvePath(c: TunerCurve, w: number, h: number): string {
  const keys = c.keys ?? []
  if (keys.length === 0) return ''
  const t0 = keys[0].time
  const t1 = keys[keys.length - 1].time
  let lo = Infinity
  let hi = -Infinity
  for (const k of keys) {
    lo = Math.min(lo, k.value)
    hi = Math.max(hi, k.value)
  }
  if (hi - lo < 1e-6) {
    lo -= 1
    hi += 1
  }
  const x = (t: number): number => (t1 > t0 ? ((t - t0) / (t1 - t0)) * w : w / 2)
  const y = (v: number): number => h - 3 - ((v - lo) / (hi - lo)) * (h - 6)
  return keys.map((k, i) => (i ? 'L' : 'M') + x(k.time).toFixed(1) + ' ' + y(k.value).toFixed(1)).join(' ')
}

function menuNodes(data: TunerMenuData, pick: (i: number) => void): ActionNode[] {
  const out: ActionNode[] = []
  let group: ActionNode[] = []
  const subs = new Map<string, ActionNode>()
  const flush = (): void => {
    if (group.length) out.push({ id: 'g' + out.length, label: '', inline: true, children: group })
    group = []
    subs.clear()
  }
  data.options.forEach((text, i) => {
    if (data.separator[i] || !text) {
      flush()
      return
    }
    const parts = text.split('/')
    const leaf: ActionNode = { id: 'o' + i, label: parts[parts.length - 1], enabled: data.enabled[i] !== false, checked: data.selected.includes(i) || undefined, run: () => pick(i) }
    let list = group
    let path = ''
    for (const part of parts.slice(0, -1)) {
      path += '/' + part
      let sub = subs.get(path)
      if (!sub) {
        sub = { id: 's' + subs.size + '-' + i, label: part, children: [] }
        subs.set(path, sub)
        list.push(sub)
      }
      list = sub.children!
    }
    list.push(leaf)
  })
  flush()
  return out.length === 1 ? out[0].children ?? [] : out
}

function Switch({ on, onChange, disabled, label, busy }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string; busy?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      data-touch-switch={on ? 'on' : 'off'}
      onClick={() => onChange(!on)}
      className="flex h-[var(--ph-ctl)] w-10 shrink-0 items-center justify-center rounded-md active:bg-white/10 disabled:opacity-40"
    >
      <span className={'relative block h-[18px] w-[30px] rounded-full transition-colors ' + (on ? 'bg-accent' : 'bg-white/15') + (busy ? ' opacity-60' : '')}>
        <span className={'absolute top-[2px] block h-[14px] w-[14px] rounded-full bg-white shadow transition-[left] ' + (on ? 'left-[14px]' : 'left-[2px]')} />
      </span>
    </button>
  )
}

function NumberBox({
  value,
  int,
  axis,
  axisTint,
  range,
  min,
  disabled,
  label,
  onLive,
  onCommit
}: {
  value: number
  int: boolean
  axis?: string
  axisTint?: string
  range?: [number, number]
  min?: number
  disabled?: boolean
  label: string
  onLive: (v: number, gesture: string) => void
  onCommit: (v: number, gesture: string | null) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const [scrub, setScrub] = useState<number | null>(null)
  const ref = useRef<HTMLInputElement>(null)
  const drag = useRef<{ id: number; x: number; y: number; v0: number; on: boolean; g: string; v: number } | null>(null)
  const shown = scrub ?? value
  const end = (commit: boolean): void => {
    const d = drag.current
    drag.current = null
    if (!d || !d.on) return
    setScrub(null)
    if (commit) onCommit(d.v, d.g)
  }
  return (
    <label
      className={'relative flex h-[var(--ph-ctl)] min-w-0 flex-1 items-center rounded-md bg-sunken pl-2 pr-1 ' + (scrub !== null ? 'ring-1 ring-accent/70' : '') + (disabled ? ' opacity-50' : '')}
      data-touch-number={label}
      style={{ touchAction: 'pan-y' }}
      onPointerDown={(e) => {
        if (disabled || draft !== null || e.button !== 0) return
        drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, v0: value, on: false, g: Math.random().toString(36).slice(2, 10), v: value }
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (!d || d.id !== e.pointerId) return
        const dx = e.clientX - d.x
        const dy = e.clientY - d.y
        if (!d.on) {
          if (Math.abs(dx) < SLOP_PX || Math.abs(dx) < Math.abs(dy)) {
            if (Math.abs(dy) > SLOP_PX) drag.current = null
            return
          }
          d.on = true
          d.x = e.clientX
          try {
            ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
          } catch {
          }
          console.info('[tuner] touch scrubs ' + label + ' from ' + d.v0)
        }
        e.preventDefault()
        const raw = d.v0 + (e.clientX - d.x) * sens(d.v0, int)
        const next = clampTo(int ? Math.round(raw) : Number(raw.toPrecision(6)), range, min)
        if (next === d.v) return
        d.v = next
        setScrub(next)
        onLive(next, d.g)
      }}
      onPointerUp={() => end(true)}
      onPointerCancel={() => end(true)}
      onClick={(e) => {
        if (scrub !== null) e.preventDefault()
      }}
    >
      {axis && <span className={'mr-1 w-3 shrink-0 text-center text-[length:var(--ph-text-sm)] font-medium ' + (axisTint ?? 'text-ink-3')}>{axis}</span>}
      <input
        ref={ref}
        type="text"
        inputMode={int ? 'numeric' : 'decimal'}
        enterKeyHint="done"
        aria-label={label}
        disabled={disabled}
        value={draft ?? fmtNum(shown, int)}
        onFocus={(e) => {
          if (drag.current?.on) return
          setDraft(fmtNum(value, int))
          const el = e.currentTarget
          requestAnimationFrame(() => el.select())
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft === null) return
          const n = parseNum(draft)
          setDraft(null)
          if (n === null) return
          const v = clampTo(int ? Math.round(n) : n, range, min)
          if (v !== value) onCommit(v, null)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') ref.current?.blur()
          else if (e.key === 'Escape') {
            setDraft(null)
            requestAnimationFrame(() => ref.current?.blur())
          }
        }}
        className="h-full min-w-0 flex-1 bg-transparent text-[length:var(--ph-text)] tabular-nums text-ink outline-none"
      />
    </label>
  )
}

function Slider({ value, range, int, disabled, label, onLive, onCommit }: { value: number; range: [number, number]; int: boolean; disabled?: boolean; label: string; onLive: (v: number, g: string) => void; onCommit: (v: number, g: string) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; x: number; y: number; on: boolean; g: string; v: number } | null>(null)
  const [held, setHeld] = useState<number | null>(null)
  const span = range[1] - range[0] || 1
  const at = (clientX: number): number => {
    const r = ref.current!.getBoundingClientRect()
    const t = Math.min(1, Math.max(0, (clientX - r.left - 10) / Math.max(1, r.width - 20)))
    const v = range[0] + t * span
    return int ? Math.round(v) : Number(v.toPrecision(5))
  }
  const shown = held ?? value
  const pct = Math.min(1, Math.max(0, (shown - range[0]) / span)) * 100
  return (
    <div
      ref={ref}
      role="slider"
      aria-label={label}
      aria-valuemin={range[0]}
      aria-valuemax={range[1]}
      aria-valuenow={shown}
      data-touch-slider={label}
      className={'relative h-[var(--ph-ctl)] min-w-0 flex-1 ' + (disabled ? 'opacity-50' : '')}
      style={{ touchAction: 'pan-y' }}
      onPointerDown={(e) => {
        if (disabled) return
        drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, on: false, g: Math.random().toString(36).slice(2, 10), v: value }
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (!d || d.id !== e.pointerId) return
        if (!d.on) {
          const dx = e.clientX - d.x
          const dy = e.clientY - d.y
          if (Math.abs(dx) < SLOP_PX || Math.abs(dx) < Math.abs(dy)) {
            if (Math.abs(dy) > SLOP_PX) drag.current = null
            return
          }
          d.on = true
          try {
            ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
          } catch {
          }
        }
        const v = at(e.clientX)
        if (v === d.v) return
        d.v = v
        setHeld(v)
        onLive(v, d.g)
      }}
      onPointerUp={(e) => {
        const d = drag.current
        drag.current = null
        if (!d) return
        const v = d.on ? d.v : at(e.clientX)
        setHeld(null)
        if (v !== value || d.on) onCommit(v, d.g)
      }}
      onPointerCancel={() => {
        const d = drag.current
        drag.current = null
        setHeld(null)
        if (d?.on) onCommit(d.v, d.g)
      }}
    >
      <div className="absolute left-[10px] right-[10px] top-1/2 h-[4px] -translate-y-1/2 rounded-full bg-white/15">
        <div className="h-full rounded-full bg-accent/80" style={{ width: pct + '%' }} />
      </div>
      <div className="absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow" style={{ left: 'calc(10px + (100% - 20px) * ' + pct / 100 + ')' }} />
    </div>
  )
}

function TextBox({ value, multi, disabled, label, onCommit }: { value: string; multi?: boolean; disabled?: boolean; label: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  const cls = 'w-full min-w-0 rounded-md bg-sunken px-2 text-[length:var(--ph-text)] text-ink outline-none focus:ring-1 focus:ring-accent/60 disabled:opacity-50'
  const blur = (): void => {
    if (draft !== null && draft !== value) onCommit(draft)
    setDraft(null)
  }
  if (multi)
    return (
      <textarea
        aria-label={label}
        disabled={disabled}
        value={draft ?? value}
        rows={3}
        onFocus={() => setDraft(value)}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={blur}
        className={cls + ' min-h-[60px] py-1.5 leading-snug'}
      />
    )
  return (
    <input
      type="text"
      aria-label={label}
      disabled={disabled}
      value={draft ?? value}
      enterKeyHint="done"
      onFocus={() => setDraft(value)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={blur}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
      className={cls + ' h-[var(--ph-ctl)]'}
    />
  )
}

function PickButton({ text, sub, caption, onPick, disabled, label, mark }: { text: string; sub?: string; caption?: string; onPick: (el: HTMLElement) => void; disabled?: boolean; label: string; mark?: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-haspopup="menu"
      disabled={disabled}
      onClick={(e) => onPick(e.currentTarget)}
      className="flex h-[var(--ph-ctl)] min-w-0 flex-1 items-center gap-1.5 rounded-md bg-sunken pl-2 pr-1.5 text-left active:bg-white/10 disabled:opacity-50"
    >
      {mark}
      {caption ? (
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className="shrink-0 text-[length:var(--ph-text-sm)] text-ink-3">{caption}</span>
          <span className="truncate text-[length:var(--ph-text)] text-ink">{text}</span>
        </span>
      ) : (
        <span className="min-w-0 flex-1 truncate text-[length:var(--ph-text)] text-ink">{text}</span>
      )}
      {sub && <span className="shrink-0 truncate text-[length:var(--ph-text-sm)] text-ink-3">{sub}</span>}
      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-3" />
    </button>
  )
}

function FailLine({ text, pad = 12 }: { text: string; pad?: number }) {
  return (
    <div data-touch-fail className="flex items-start gap-1.5 border-b border-rose-400/20 bg-rose-500/10 py-1 pr-3 text-[length:var(--ph-text-sm)] leading-snug text-rose-200" style={{ paddingLeft: pad }}>
      <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0">{text}</span>
    </div>
  )
}

export function TouchInspector({
  projectPath,
  target,
  scope,
  changed,
  onUnityLayout
}: {
  projectPath: string
  target: TunerInspectTarget
  scope?: InspectorScope
  changed?: (componentKey: string, propertyPath: string) => boolean
  onUnityLayout: (component?: string) => void
}) {
  const session = useMemo(() => 'tt-' + Math.random().toString(36).slice(2, 10), [])
  const [model, setModel] = useState<Model | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [old, setOld] = useState(false)
  const [busy, setBusy] = useState<Record<string, number>>({})
  const [fails, setFails] = useState<Record<string, string>>({})
  const [local, setLocal] = useState<Record<string, unknown>>({})
  const [menu, setMenu] = useState<{ x: number; y: number; nodes: ActionNode[]; onDismiss?: () => void } | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const popupAnchor = useRef<HTMLElement | null>(null)
  const alive = useRef(true)
  const live = useRef(new Map<string, { inflight: boolean; next: TiTouchOp | null }>())
  const renamed = useRef<string | null>(null)
  let foldMap = folds.get(projectPath)
  if (!foldMap) folds.set(projectPath, (foldMap = new Map()))
  const fold = useRef(foldMap)
  const targetJson = JSON.stringify(target)
  const full = useMemo(() => ({ ...target, touch: true }) as TunerInspectTarget, [targetJson])
  const targetKey = JSON.stringify(full)

  const apply = useCallback((c: TiCapture | undefined) => {
    if (!c || !alive.current) return
    if (!c.touch) {
      setOld(true)
      return
    }
    setOld(false)
    setModel({ touch: c.touch, target: c.target, popups: c.popups ?? [] })
    setError(null)
  }, [])

  const fail = useCallback((key: string, why: string, label: string) => {
    console.warn('[tuner] touch ' + label + ' failed: ' + why)
    setFails((m) => ({ ...m, [key]: why }))
  }, [])

  const send = useCallback((data: TiTouchOp) => window.api.tunerInspector.input(projectPath, session, { op: 'touch', data }), [projectPath, session])

  const sendFold = useCallback((): void => {
    const v = [...fold.current].map(([k, o]) => k + '=' + (o ? 1 : 0)).join('\n')
    void send({ a: 'fold', v }).then(
      (r) => (r.ok ? apply(r.data) : setError(r.error ?? 'Unity did not answer')),
      (e: unknown) => setError(message(e))
    )
  }, [send, apply])

  useEffect(() => {
    alive.current = true
    const off = window.api.tunerInspector.onCapture((e) => {
      if (e.session === session && e.projectPath === projectPath) apply(e.capture)
    })
    return () => {
      alive.current = false
      off()
      void window.api.tunerInspector.close(projectPath, session)
    }
  }, [session, projectPath, apply])

  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const open = async (): Promise<void> => {
      try {
        const r = await window.api.tunerInspector.open(projectPath, session, full, 360)
        if (cancelled) return
        if (!r.ok) {
          setError(r.error ?? 'Unity did not open the inspector')
          timer = setTimeout(() => void open(), RETRY_MS)
          return
        }
        apply(r.data)
        if (fold.current.size) sendFold()
      } catch (e) {
        if (cancelled) return
        setError(message(e))
        timer = setTimeout(() => void open(), RETRY_MS)
      }
    }
    if (renamed.current !== null && renamed.current === target.path) console.info('[tuner] touch inspector follows the rename to ' + target.path)
    else {
      setModel(null)
      setFails({})
      setLocal({})
      console.info('[tuner] touch inspector opens ' + target.path)
    }
    renamed.current = null
    void open()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [targetKey, projectPath, session])

  const run = useCallback(
    (key: string, data: TiTouchOp, label: string, optimistic?: unknown): Promise<boolean> => {
      if (optimistic !== undefined) setLocal((m) => ({ ...m, [key]: optimistic }))
      setBusy((m) => ({ ...m, [key]: (m[key] ?? 0) + 1 }))
      setFails((m) => {
        if (!(key in m)) return m
        const n = { ...m }
        delete n[key]
        return n
      })
      console.info('[tuner] touch ' + label)
      return send(data)
        .then(
          (r) => {
            if (!r.ok) {
              fail(key, r.error ?? 'Unity refused it', label)
              return false
            }
            apply(r.data)
            return true
          },
          (e: unknown) => {
            fail(key, message(e), label)
            return false
          }
        )
        .finally(() => {
          setBusy((m) => {
            const n = { ...m }
            if ((n[key] ?? 0) <= 1) delete n[key]
            else n[key] -= 1
            return n
          })
          if (optimistic !== undefined)
            setLocal((m) => {
              const n = { ...m }
              delete n[key]
              return n
            })
        })
    },
    [send, apply, fail]
  )

  const liveRun = useCallback(
    (key: string, data: TiTouchOp, label: string): void => {
      let slot = live.current.get(key)
      if (!slot) live.current.set(key, (slot = { inflight: false, next: null }))
      if (slot.inflight) {
        slot.next = data
        return
      }
      slot.inflight = true
      const s = slot
      const go = (d: TiTouchOp): void => {
        void send(d)
          .then(
            (r) => {
              if (!r.ok) fail(key, r.error ?? 'Unity refused it', label)
              else apply(r.data)
            },
            (e: unknown) => fail(key, message(e), label)
          )
          .finally(() => {
            const n = s.next
            s.next = null
            if (n) go(n)
            else s.inflight = false
          })
      }
      go(data)
    },
    [send, apply, fail]
  )

  const toggleFold = (key: string, open: boolean): void => {
    fold.current.set(key, open)
    console.info('[tuner] touch ' + (open ? 'opens ' : 'folds ') + key)
    setModel((m) => {
      if (!m) return m
      const secs = m.touch.secs.map((s) => (s.key === key ? { ...s, open } : { ...s, rows: s.rows?.map((r) => (s.key + '/' + r.p === key ? { ...r, o: open } : r)) }))
      return { ...m, touch: { ...m.touch, secs } }
    })
    sendFold()
  }

  const answer = useCallback(
    (p: TiPopup, action: TunerPopupAction, value?: unknown): void => {
      if (action !== 'change') setModel((m) => (m ? { ...m, popups: m.popups.filter((x) => x.id !== p.id) } : m))
      console.info('[tuner] touch popup ' + p.kind + ' ' + action)
      void window.api.tunerInspector.input(projectPath, session, { op: 'popup', id: Number(p.id), action, value }).then(
        (r) => (r.ok ? apply(r.data) : setError(r.error ?? 'Unity refused it')),
        (e: unknown) => setError(message(e))
      )
    },
    [projectPath, session, apply]
  )

  const unityMenu = model?.popups.find((p) => p.kind === 'menu')
  useEffect(() => {
    if (!unityMenu) return
    const data = unityMenu.data as TunerMenuData
    if (!Array.isArray(data?.options)) return
    const r = popupAnchor.current?.getBoundingClientRect()
    let picked = false
    setMenu({
      x: r ? r.right - 8 : 40,
      y: r ? r.bottom : 120,
      nodes: menuNodes(data, (i) => {
        picked = true
        answer(unityMenu, 'commit', i)
      }),
      onDismiss: () => {
        if (!picked) answer(unityMenu, 'cancel')
      }
    })
  }, [unityMenu?.id])

  const otherPopup = model?.popups.find((p) => p.kind !== 'menu')
  const otherTuner = otherPopup ? asTunerPopup(otherPopup) : null

  const keyOf = (sec: string, path: string): string => sec + '|' + path

  const setValue = (sec: string, row: TiTouchRow, v: string, optimistic: unknown, label: string, gesture?: string | null): Promise<boolean> =>
    run(keyOf(sec, row.p), { a: 'set', s: sec, p: row.p, v, ...(gesture ? { g: gesture } : {}) }, label + ' = ' + v.slice(0, 80), optimistic)

  const liveValue = (sec: string, row: TiTouchRow, v: string, gesture: string): void =>
    liveRun(keyOf(sec, row.p), { a: 'set', s: sec, p: row.p, v, g: gesture }, 'drag ' + row.l)

  const openEditor = (sec: string, row: TiTouchRow, el: HTMLElement): void => {
    const key = keyOf(sec, row.p)
    const anchor = { x: 0, y: 0, w: 0, h: 0 }
    let popup: TunerPopup | null = null
    let orig = ''
    if (row.k === 'Color' && row.v) {
      const c = row.v as TunerColor
      popup = { id: 'touch-' + key, kind: 'color', anchor, data: { value: c, hdr: !!row.hdr, showAlpha: !row.na } }
      orig = [c.r, c.g, c.b, c.a].join(',')
    } else if (row.k === 'ObjectReference') {
      const current = (row.v as TunerObjectRef | null) ?? null
      popup = {
        id: 'touch-' + key,
        kind: 'object',
        anchor,
        data: { type: row.ot ?? 'UnityEngine.Object', typeName: row.otn ?? 'Object', allowSceneObjects: !!row.sc, current, currentName: row.on, property: row.p }
      }
      orig = JSON.stringify(current)
    } else if (row.k === 'AnimationCurve' && row.v) {
      popup = { id: 'touch-' + key, kind: 'curve', anchor, data: { value: row.v as TunerCurve } }
      orig = JSON.stringify(row.v)
    } else if (row.k === 'Gradient' && row.v) {
      popup = { id: 'touch-' + key, kind: 'gradient', anchor, data: { value: row.v as TunerGradient, hdr: !!row.hdr } }
      orig = JSON.stringify(row.v)
    }
    if (!popup) return
    console.info('[tuner] touch opens the ' + popup.kind + ' editor of ' + row.l)
    setEditing({ key, sec, path: row.p, popup, anchor: el, orig, changed: false })
  }

  const editAnswer = (p: TunerPopup, action: TunerPopupAction, value?: unknown): void => {
    const e = editing
    if (!e || p.id !== e.popup.id) return
    const row = { p: e.path, l: e.path, k: p.kind } as TiTouchRow
    const encode = (v: unknown): string => {
      if (p.kind === 'color') {
        const c = v as TunerColor
        return [c.r, c.g, c.b, c.a].join(',')
      }
      return v === null || v === undefined ? 'null' : JSON.stringify(v)
    }
    if (action === 'change') {
      if (!e.changed) setEditing({ ...e, changed: true })
      liveValue(e.sec, row, encode(value), 'ed-' + e.key)
      return
    }
    setEditing(null)
    if (action === 'commit') {
      if (value !== undefined) void setValue(e.sec, row, encode(value), undefined, 'set ' + e.path, 'ed-' + e.key)
      return
    }
    if (e.changed) void setValue(e.sec, row, e.orig, undefined, 'revert ' + e.path, 'ed-' + e.key)
  }

  const enumMenu = (sec: string, row: TiTouchRow, el: HTMLElement): void => {
    const names = row.e ?? []
    const r = el.getBoundingClientRect()
    const cur = Number(row.v ?? 0)
    let nodes: ActionNode[]
    if (row.f) {
      const vals = row.fv ?? []
      const all = vals.reduce((a, b) => (b > 0 && (b & (b - 1)) === 0 ? a | b : a), 0)
      const setMask = (m: number, label: string): void => void setValue(sec, row, String(m), m, label + ' ' + row.l)
      const single = names.map((n, i) => ({ n, i, bit: vals[i] ?? 0 })).filter((x) => x.bit > 0 && (x.bit & (x.bit - 1)) === 0)
      nodes = [
        {
          id: 'g0',
          label: '',
          inline: true,
          children: [
            { id: 'none', label: 'Nothing', checked: cur === 0 || undefined, run: () => setMask(0, 'clear') },
            { id: 'all', label: 'Everything', checked: cur === -1 || (all !== 0 && (cur & all) === all) || undefined, run: () => setMask(row.k === 'LayerMask' ? -1 : all, 'fill') }
          ]
        },
        {
          id: 'g1',
          label: '',
          inline: true,
          children: single.map((x) => {
            const on = (cur & x.bit) === x.bit
            return { id: 'f' + x.i, label: x.n, checked: on || undefined, run: () => setMask(on ? cur & ~x.bit : cur | x.bit, 'toggle ' + x.n + ' in') }
          })
        }
      ]
    } else nodes = names.map((n, i) => ({ id: 'e' + i, label: n, checked: i === cur || undefined, run: () => void setValue(sec, row, String(i), i, 'pick ' + n + ' for ' + row.l) }))
    setMenu({ x: r.left + 8, y: r.bottom, nodes })
  }

  const elementMenu = (sec: string, arrayPath: string, index: number, count: number, el: HTMLElement): void => {
    const r = el.getBoundingClientRect()
    const key = keyOf(sec, arrayPath)
    const act = (v: string, i: number, j: number, label: string): void => void run(key, { a: 'array', s: sec, p: arrayPath, v, i, j }, label)
    setMenu({
      x: r.left + 24,
      y: r.top + r.height / 2,
      nodes: [
        { id: 'up', label: 'Move up', icon: 'arrow.up', enabled: index > 0, run: () => act('move', index, index - 1, 'move element ' + index + ' up in ' + arrayPath) },
        { id: 'down', label: 'Move down', icon: 'arrow.down', enabled: index < count - 1, run: () => act('move', index, index + 1, 'move element ' + index + ' down in ' + arrayPath) },
        { id: 'dup', label: 'Duplicate', icon: 'plus.square.on.square', run: () => act('insert', index, -1, 'duplicate element ' + index + ' of ' + arrayPath) },
        { id: 'del', label: 'Delete', icon: 'trash', destructive: true, run: () => act('delete', index, -1, 'delete element ' + index + ' of ' + arrayPath) }
      ]
    })
  }

  const goEdit = (field: string, v: string, label: string, optimistic?: unknown): void => {
    if (field === 'name') {
      const cut = target.path.lastIndexOf('/')
      renamed.current = target.path.slice(0, cut + 1) + v.trim()
    }
    void run('go|' + field, { a: 'go', p: field, v }, label, optimistic).then((ok) => {
      if (!ok && field === 'name') renamed.current = null
    })
  }

  const header = (go: TiTouchGo): ReactNode => {
    const ro = !!go.ro
    const layerName = go.layers.find(([i]) => i === go.layer)?.[1] ?? 'Layer ' + go.layer
    const active = typeof local['go|active'] === 'boolean' ? (local['go|active'] as boolean) : go.active
    const stat = typeof local['go|static'] === 'boolean' ? (local['go|static'] as boolean) : go.static
    return (
      <div data-touch-go className="border-b border-white/[0.06] px-1.5 py-1">
        <div className="flex items-center gap-0.5">
          <Switch on={active} label="Active" disabled={ro} busy={!!busy['go|active']} onChange={(v) => goEdit('active', String(v), (v ? 'activate ' : 'deactivate ') + go.name, v)} />
          <div className="min-w-0 flex-1">
            <TextBox value={go.name} label="Name" disabled={ro || !!go.multi} onCommit={(v) => goEdit('name', v, 'rename to ' + v)} />
          </div>
        </div>
        {go.multi ? <div className="px-2 pt-1 text-[length:var(--ph-text-sm)] text-ink-3">{go.multi} objects selected. Edits change all of them.</div> : null}
        <div className="mt-1 flex items-center gap-1 pl-0.5 [&>*:not([data-touch-static])]:min-w-0 [&>*:not([data-touch-static])]:flex-1">
          <PickButton
            label="Tag"
            text={go.tag}
            caption="Tag"
            disabled={ro}
            onPick={(el) => {
              const r = el.getBoundingClientRect()
              setMenu({ x: r.left + 8, y: r.bottom, nodes: go.tags.map((t, i) => ({ id: 't' + i, label: t, checked: t === go.tag || undefined, run: () => goEdit('tag', t, 'tag ' + t) })) })
            }}
          />
          <PickButton
            label="Layer"
            text={layerName}
            caption="Layer"
            disabled={ro}
            onPick={(el) => {
              const r = el.getBoundingClientRect()
              setMenu({ x: r.left + 8, y: r.bottom, nodes: go.layers.map(([i, n]) => ({ id: 'l' + i, label: i + ': ' + n, checked: i === go.layer || undefined, run: () => goEdit('layer', String(i), 'layer ' + n) })) })
            }}
          />
          <button
            type="button"
            aria-pressed={stat}
            disabled={ro}
            data-touch-static={stat ? 'on' : 'off'}
            onClick={() => goEdit('static', String(!stat), (stat ? 'clear' : 'set') + ' Static', !stat)}
            className="flex h-[var(--ph-ctl)] shrink-0 items-center gap-1.5 rounded-md bg-sunken px-2 text-[length:var(--ph-text)] text-ink-2 active:bg-white/10 disabled:opacity-50"
          >
            <span className={'flex h-[15px] w-[15px] items-center justify-center rounded-[4px] border ' + (stat ? 'border-accent bg-accent text-white' : 'border-white/30')}>
              {stat && <Check className="h-3 w-3" strokeWidth={3} />}
            </span>
            Static
          </button>
        </div>
        {['go|name', 'go|active', 'go|static', 'go|tag', 'go|layer'].map((k) => (fails[k] ? <FailLine key={k} text={fails[k]} /> : null))}
      </div>
    )
  }

  const control = (sec: TiTouchSection, row: TiTouchRow): ReactNode => {
    const key = keyOf(sec.key, row.p)
    const ro = !!row.ro || !!sec.ro
    const v = key in local ? local[key] : row.v
    const int = INT_KINDS.has(row.k)
    switch (row.k) {
      case 'Boolean':
        return <Switch on={v === true} label={row.l} disabled={ro} busy={!!busy[key]} onChange={(on) => void setValue(sec.key, row, String(on), on, (on ? 'check ' : 'uncheck ') + row.l)} />
      case 'Integer':
      case 'Float':
      case 'ArraySize':
      case 'FixedBufferSize': {
        const n = typeof v === 'number' ? v : Number(v ?? 0)
        const box = (
          <NumberBox
            value={n}
            int={int}
            range={row.r}
            min={row.mn}
            disabled={ro}
            label={row.l}
            onLive={(x, g) => liveValue(sec.key, row, String(x), g)}
            onCommit={(x, g) => void setValue(sec.key, row, String(x), x, 'set ' + row.l, g)}
          />
        )
        if (!row.r) return box
        return (
          <div className="flex w-full items-center gap-2">
            <Slider
              value={n}
              range={row.r}
              int={int}
              disabled={ro}
              label={row.l}
              onLive={(x, g) => liveValue(sec.key, row, String(x), g)}
              onCommit={(x, g) => void setValue(sec.key, row, String(x), x, 'slide ' + row.l, g)}
            />
            <div className="flex w-[72px] shrink-0">{box}</div>
          </div>
        )
      }
      case 'String':
      case 'Character':
        return <TextBox value={String(v ?? '')} multi={!!row.ml} disabled={ro} label={row.l} onCommit={(x) => void setValue(sec.key, row, x, x, 'type ' + row.l)} />
      case 'Enum':
      case 'LayerMask': {
        const names = row.e ?? []
        const cur = Number(v ?? 0)
        let text: string
        if (row.f) {
          const vals = row.fv ?? []
          const on = names.filter((_, i) => vals[i] > 0 && (vals[i] & (vals[i] - 1)) === 0 && (cur & vals[i]) === vals[i])
          const singles = vals.filter((b) => b > 0 && (b & (b - 1)) === 0).length
          text = cur === 0 ? 'Nothing' : cur === -1 || (singles > 1 && on.length === singles) ? 'Everything' : on.length && on.length <= 3 ? on.join(', ') : on.length ? 'Mixed…' : String(cur)
        } else text = names[cur] ?? String(cur)
        return <PickButton text={text} label={row.l} disabled={ro} onPick={(el) => enumMenu(sec.key, row, el)} />
      }
      case 'Color': {
        const c = v as TunerColor | undefined
        if (!c) return null
        return (
          <PickButton
            text={colorHex(c)}
            label={row.l}
            disabled={ro}
            mark={<span className="h-4 w-7 shrink-0 rounded border border-white/20" style={{ background: colorCss(c) }} />}
            onPick={(el) => openEditor(sec.key, row, el)}
          />
        )
      }
      case 'ObjectReference':
        return <PickButton text={row.on ?? 'None'} sub={row.on ? row.oc : row.otn} label={row.l} disabled={ro} onPick={(el) => openEditor(sec.key, row, el)} />
      case 'AnimationCurve': {
        const c = v as TunerCurve | undefined
        return (
          <PickButton
            text={c ? (c.keys?.length ?? 0) + ' keys' : 'Curve'}
            label={row.l}
            disabled={ro || !c}
            mark={
              c ? (
                <svg width="44" height="18" className="shrink-0 rounded bg-black/30">
                  <path d={curvePath(c, 44, 18)} fill="none" stroke="#7dd3a0" strokeWidth="1.5" />
                </svg>
              ) : undefined
            }
            onPick={(el) => openEditor(sec.key, row, el)}
          />
        )
      }
      case 'Gradient': {
        const g = v as TunerGradient | undefined
        return (
          <PickButton
            text={g ? g.colorKeys.length + ' colours' : 'Gradient'}
            label={row.l}
            disabled={ro || !g}
            mark={g ? <span className="h-4 w-12 shrink-0 rounded border border-white/20" style={{ background: gradientCss(g) }} /> : undefined}
            onPick={(el) => openEditor(sec.key, row, el)}
          />
        )
      }
      default: {
        if ((WIDE.has(row.k) || VEC.has(row.k)) && Array.isArray(v)) {
          const arr = v as number[]
          const names = AXIS_NAMES[row.k] ?? AXES
          const boxes = arr.map((x, i) => (
            <NumberBox
              key={i}
              value={typeof x === 'number' ? x : Number(x)}
              int={int}
              axis={names[i]}
              axisTint={row.k === 'Rect' || row.k === 'RectInt' ? undefined : AXIS_TINT[i % 3]}
              disabled={ro}
              label={row.l + ' ' + names[i]}
              onLive={(n, g) => {
                const next = arr.slice()
                next[i] = n
                liveValue(sec.key, row, next.join(','), g)
              }}
              onCommit={(n, g) => {
                const next = arr.slice()
                next[i] = n
                void setValue(sec.key, row, next.join(','), next, 'set ' + row.l + ' ' + names[i], g)
              }}
            />
          ))
          if (arr.length <= 4) return <div className="flex w-full gap-1">{boxes}</div>
          return (
            <div className="flex w-full flex-col gap-1">
              <div className="flex gap-1">{boxes.slice(0, 3)}</div>
              <div className="flex gap-1">{boxes.slice(3)}</div>
            </div>
          )
        }
        if (v === undefined || v === null) return null
        return <span className="truncate text-[length:var(--ph-text)] text-ink-3">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</span>
      }
    }
  }

  const sectionRows = (sec: TiTouchSection): ReactNode[] => {
    const rows = sec.rows ?? []
    const out: ReactNode[] = []
    const stack: { path: string; depth: number; n: number }[] = []
    const closeTo = (depth: number): void => {
      while (stack.length && stack[stack.length - 1].depth >= depth) {
        const a = stack.pop()!
        const k = keyOf(sec.key, a.path)
        out.push(
          <button
            key={'add|' + a.path}
            type="button"
            data-touch-add-element={a.path}
            onClick={() => void run(k, { a: 'array', s: sec.key, p: a.path, v: 'insert', i: a.n }, 'add an element to ' + a.path)}
            disabled={!!sec.ro || !!busy[k]}
            className="flex h-[var(--ph-row)] w-full items-center gap-1.5 border-b border-white/[0.04] text-[length:var(--ph-text)] text-accent active:bg-white/5 disabled:opacity-40"
            style={{ paddingLeft: 16 + (a.depth + 1) * 14 }}
          >
            <Plus className="h-3.5 w-3.5" />
            Add element
          </button>
        )
        if (fails[k]) out.push(<FailLine key={'fa|' + a.path} text={fails[k]} pad={16 + (a.depth + 1) * 14} />)
      }
    }
    for (const row of rows) {
      const depth = row.d ?? 0
      closeTo(depth)
      const key = keyOf(sec.key, row.p)
      const pad = 12 + depth * 14
      const failed = fails[key]
      const pending = !!busy[key]
      const mark = changed?.(sec.key, row.p) ?? false
      const parentArray = row.ei !== undefined ? row.p.replace(/\.Array\.data\[\d+\]$/, '') : null
      const parentCount = parentArray ? rows.find((x) => x.p === parentArray)?.n ?? 0 : 0
      const elementActions = parentArray !== null && !sec.ro
      if (row.h)
        out.push(
          <div key={'h|' + row.p} className="pb-0.5 pr-3 pt-2 text-[length:var(--ph-text-sm)] font-semibold uppercase tracking-wide text-ink-3" style={{ paddingLeft: pad }}>
            {row.h}
          </div>
        )
      const vec = VEC.has(row.k) || (row.k === 'Quaternion' && Array.isArray(row.v) && row.v.length === 3)
      const wide = (WIDE.has(row.k) && !vec) || (row.k === 'String' && !!row.ml) || !!row.r
      const label = (
        <span className={'min-w-0 truncate text-[length:var(--ph-text)] ' + (row.po ? 'font-semibold text-ink' : 'text-ink-2')} title={row.t}>
          {row.l}
        </span>
      )
      const marks = (
        <>
          {row.po && <span className="absolute inset-y-1 left-0 w-0.5 rounded bg-[#0199eb]/80" />}
          {pending && (
            <span className="ws-bar pointer-events-none absolute inset-x-0 bottom-0 h-[2px] !rounded-none" data-indeterminate="" role="status" aria-label="Saving">
              <i />
            </span>
          )}
        </>
      )
      const dot = mark && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-sky-400/80" title="Changed in this Tuner" />
      const more = elementActions && (
        <button
          type="button"
          aria-label={'Actions for ' + row.l}
          data-touch-element-menu={row.p}
          onClick={(e) => elementMenu(sec.key, parentArray!, row.ei!, parentCount, e.currentTarget)}
          className="flex h-[var(--ph-ctl)] w-8 shrink-0 items-center justify-center rounded-md text-ink-3 active:bg-white/10"
        >
          <MoreHorizontal className="h-[var(--ph-icon)] w-[var(--ph-icon)]" />
        </button>
      )
      const ctx = elementActions
        ? {
            'data-ctx-menu': '',
            onContextMenu: (e: React.MouseEvent<HTMLDivElement>) => {
              e.preventDefault()
              elementMenu(sec.key, parentArray!, row.ei!, parentCount, e.currentTarget)
            }
          }
        : {}
      if (row.x) {
        out.push(
          <div key={key} data-touch-row={row.p} data-touch-kind={row.k} className="relative flex min-h-[var(--ph-row)] items-center border-b border-white/[0.04]" {...ctx}>
            {marks}
            <button
              type="button"
              aria-expanded={!!row.o}
              onClick={() => toggleFold(sec.key + '/' + row.p, !row.o)}
              className="flex h-[var(--ph-row)] min-w-0 flex-1 items-center gap-1 pr-3 text-left active:bg-white/5"
              style={{ paddingLeft: Math.max(4, pad - 6) }}
            >
              <ChevronRight className={'h-3.5 w-3.5 shrink-0 text-ink-3 transition-transform ' + (row.o ? 'rotate-90' : '')} />
              {label}
              {dot}
              {row.n !== undefined && <span className="ml-auto shrink-0 pl-2 text-[length:var(--ph-text-sm)] tabular-nums text-ink-3">{row.n === 1 ? '1 element' : row.n + ' elements'}</span>}
            </button>
            {more}
          </div>
        )
        if (row.k === 'Array' && row.o) stack.push({ path: row.p, depth, n: row.n ?? 0 })
      } else {
        out.push(
          <div
            key={key}
            data-touch-row={row.p}
            data-touch-kind={row.k}
            data-touch-failed={failed ? '' : undefined}
            className={'relative border-b border-white/[0.04] ' + (wide ? 'flex flex-col gap-1 py-1 pr-1.5' : 'flex min-h-[var(--ph-row)] items-center gap-2 py-0.5 pr-1.5') + (failed ? ' bg-rose-500/[0.06]' : '')}
            style={{ paddingLeft: pad }}
            {...ctx}
          >
            {marks}
            <div className={'flex min-w-0 items-center gap-1.5 ' + (wide ? 'h-5 pr-1' : vec ? 'w-[24%] shrink-0' : 'flex-[0_1_40%]')}>
              {label}
              {dot}
              {wide && <span className="ml-auto" />}
              {wide && more}
            </div>
            <div className={'flex min-w-0 items-center justify-end ' + (wide ? 'w-full' : 'flex-1')}>{control(sec, row)}</div>
            {!wide && more}
          </div>
        )
      }
      if (failed) out.push(<FailLine key={'f|' + key} text={failed} pad={pad} />)
    }
    closeTo(0)
    if (sec.more) out.push(<div key="more" className="px-3 py-1.5 text-[length:var(--ph-text-sm)] text-ink-3">This component has more fields than the phone lists. Unity's layout shows all of them.</div>)
    return out
  }

  const section = (sec: TiTouchSection): ReactNode => {
    const Icon = componentIcon(sec.type ?? sec.title)
    const open = sec.open !== false
    const enKey = keyOf(sec.key, 'm_Enabled')
    const menuKey = keyOf(sec.key, '#menu')
    if (sec.kind === 'material' && open && !sec.rows)
      return (
        <div key={sec.key} data-touch-section={sec.key} className="border-b border-white/[0.06]">
          <div className="flex min-h-[var(--ph-head)] items-center gap-2 bg-white/[0.03] px-3">
            <Icon className="h-4 w-4 shrink-0 text-ink-3" />
            <span className="min-w-0 flex-1 truncate text-[length:var(--ph-text)] font-medium text-ink">{sec.title}</span>
            {sec.shader && <span className="max-w-[45%] shrink-0 truncate text-[12px] text-ink-3">{sec.shader}</span>}
          </div>
          <button type="button" onClick={() => onUnityLayout()} className="flex h-[var(--ph-ctl)] w-full items-center gap-2 px-3 text-left text-[length:var(--ph-text)] text-accent active:bg-white/5">
            <LayoutTemplate className="h-4 w-4 shrink-0" />
            Edit the material in Unity's layout
          </button>
        </div>
      )
    return (
      <div key={sec.key} data-touch-section={sec.key} data-touch-open={open ? 'true' : 'false'} className="border-b border-white/[0.06]">
        <div className="sticky top-0 z-[2] flex min-h-[var(--ph-head)] items-center bg-[color-mix(in_srgb,var(--panel)_90%,white)]">
          <button type="button" aria-expanded={open} onClick={() => toggleFold(sec.key, !open)} className="flex min-h-[var(--ph-head)] min-w-0 flex-1 items-center gap-1.5 pl-1.5 pr-1 text-left active:bg-white/5">
            <ChevronRight className={'h-3.5 w-3.5 shrink-0 text-ink-3 transition-transform ' + (open ? 'rotate-90' : '')} />
            <Icon className="h-[var(--ph-icon)] w-[var(--ph-icon)] shrink-0 text-ink-2" />
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="truncate text-[length:var(--ph-text)] font-semibold text-ink">{sec.title}</span>
              {sec.shader && <span className="truncate text-[length:var(--ph-text-sm)] font-normal text-ink-3" data-touch-shader>{sec.shader}</span>}
            </span>
            {sec.filter && sec.filter.shown < sec.filter.total && (
              <span className="shrink-0 text-[length:var(--ph-text-sm)] text-ink-3">
                {sec.filter.shown}/{sec.filter.total}
              </span>
            )}
          </button>
          {sec.enabled !== undefined && (
            <Switch
              on={typeof local[enKey] === 'boolean' ? (local[enKey] as boolean) : sec.enabled}
              label={'Enable ' + sec.title}
              disabled={!!sec.ro}
              busy={!!busy[enKey]}
              onChange={(on) => void run(enKey, { a: 'set', s: sec.key, p: 'm_Enabled', v: String(on) }, (on ? 'enable ' : 'disable ') + sec.title, on)}
            />
          )}
          <button
            type="button"
            aria-label={'Component menu of ' + sec.title}
            data-touch-menu={sec.key}
            disabled={!!busy[menuKey]}
            onClick={(e) => {
              popupAnchor.current = e.currentTarget
              void run(menuKey, { a: 'menu', s: sec.key }, 'component menu of ' + sec.title)
            }}
            className="flex h-[var(--ph-head)] w-9 shrink-0 items-center justify-center text-ink-2 active:bg-white/10 disabled:opacity-50"
          >
            <MoreHorizontal className="h-[var(--ph-icon)] w-[var(--ph-icon)]" />
          </button>
        </div>
        {fails[enKey] && <FailLine text={fails[enKey]} />}
        {fails[menuKey] && <FailLine text={fails[menuKey]} />}
        {open && sec.editor && sec.type !== 'Transform' && (
          <button type="button" data-touch-custom-editor={sec.key} onClick={() => onUnityLayout(sec.key)} className="flex min-h-[var(--ph-row)] w-full items-center gap-2 border-b border-white/[0.04] px-2.5 py-1 text-left text-[length:var(--ph-text-sm)] leading-snug text-ink-3 active:bg-white/5">
            <span className="min-w-0 flex-1">{(sec.rows?.length ?? 0) === 0 ? 'Unity draws this component with its own editor.' : 'Unity draws this component with its own editor. This list shows every saved field.'}</span>
            <span className="shrink-0 text-accent">Unity's layout</span>
          </button>
        )}
        {open && sectionRows(sec)}
      </div>
    )
  }

  const t = model?.touch
  const addBusy = !!busy['#add']
  return (
    <div data-touch-inspector data-touch-session={session} data-touch-target={target.path} className="relative h-full min-h-0 w-full overflow-y-auto overflow-x-hidden overscroll-contain bg-panel text-ink">
      {!model && !error && !old && (
        <div className="relative h-24" data-touch-loading>
          <div className="ws-bar pointer-events-none absolute inset-x-0 top-0 h-[3px] !rounded-none" data-indeterminate="" role="status" aria-label="Loading the inspector">
            <i />
          </div>
          <div className="px-3 pt-3 text-[length:var(--ph-text)] text-ink-3">Loading the inspector…</div>
        </div>
      )}
      {error && (
        <div data-touch-error className="m-2 flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[length:var(--ph-text)] text-amber-200/90">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0">{error}</span>
        </div>
      )}
      {old && (
        <div className="m-2 rounded-lg border border-white/10 px-3 py-2 text-[length:var(--ph-text)] text-ink-2">
          The desktop app is older than this phone app, so it only sends Unity's layout.
          <button type="button" onClick={() => onUnityLayout()} className="mt-2 flex h-[var(--ph-ctl)] w-full items-center justify-center rounded-lg bg-white/10 text-ink active:bg-white/15">
            Show Unity's layout
          </button>
        </div>
      )}
      {model?.target.error && <div className="m-2 rounded-lg border border-white/10 px-3 py-2 text-[length:var(--ph-text)] text-ink-2">{model.target.error}</div>}
      {scope && (
        <button type="button" data-touch-scope={scope.mode} onClick={scope.onToggle} className="flex h-[var(--ph-row)] w-full items-center justify-between gap-2 border-b border-white/[0.06] px-2.5 text-left text-[length:var(--ph-text-sm)] text-ink-3 active:bg-white/5">
          <span className="truncate">{scope.mode === 'all' ? 'Showing every component' : 'Showing the filtered fields'}</span>
          <span className="shrink-0 text-accent">{scope.mode === 'all' ? 'Back to the filter' : 'Show all'}</span>
        </button>
      )}
      {t?.go && header(t.go)}
      {t?.secs.map(section)}
      {t && (
        <div className="flex flex-col gap-1.5 px-2 pb-4 pt-2">
          {t.add && (
            <button
              type="button"
              data-touch-add-component
              disabled={addBusy || !!t.go?.ro}
              onClick={(e) => {
                popupAnchor.current = e.currentTarget
                void run('#add', { a: 'add' }, 'add component')
              }}
              className="flex h-[var(--ph-ctl)] w-full items-center justify-center gap-1.5 rounded-md bg-white/[0.08] text-[length:var(--ph-text)] text-ink active:bg-white/15 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Component
            </button>
          )}
          {fails['#add'] && <FailLine text={fails['#add']} />}
          <button type="button" data-touch-unity-layout onClick={() => onUnityLayout()} className="flex h-[var(--ph-ctl)] w-full items-center justify-center gap-1.5 rounded-md text-[length:var(--ph-text)] text-ink-3 active:bg-white/10">
            <LayoutTemplate className="h-3.5 w-3.5" />
            Show Unity's layout
          </button>
        </div>
      )}
      {menu && (
        <ActionMenu
          x={menu.x}
          y={menu.y}
          nodes={menu.nodes}
          onDismiss={() => {
            const m = menu
            setMenu(null)
            m.onDismiss?.()
          }}
        />
      )}
      {otherTuner && otherPopup && (
        <TunerPopupHost
          popup={otherTuner}
          projectPath={projectPath}
          anchor={() => {
            const r = popupAnchor.current?.getBoundingClientRect()
            return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null
          }}
          onAnswer={(_p, action, value) => answer(otherPopup, action, value)}
        />
      )}
      {editing && (
        <TunerPopupHost
          popup={editing.popup}
          projectPath={projectPath}
          anchor={() => {
            const r = editing.anchor?.getBoundingClientRect()
            return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null
          }}
          onAnswer={editAnswer}
        />
      )}
    </div>
  )
}
