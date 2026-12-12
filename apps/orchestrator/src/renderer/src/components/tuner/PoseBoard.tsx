import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Crosshair, Eye, Pause, Play, Redo2, RotateCcw, Save, ScanEye, SkipForward, Square, Tags, Undo2 } from 'lucide-react'
import type { TunerPoseBoard, TunerPoseBoardRequest, TunerPoseKey, TunerPoseNumber } from '@shared/tuner-poseboard'
import { PhoneOpsBar, type PhoneOps, type StagingAck } from './phone-ops'

type Send = (req: TunerPoseBoardRequest) => StagingAck

const SPEEDS: { v: number; label: string; tip: string }[] = [
  { v: 1, label: '1×', tip: 'Full speed' },
  { v: 0.5, label: '½', tip: 'Half speed' },
  { v: 0.25, label: '¼', tip: 'Quarter speed' },
  { v: 0.1, label: '⅒', tip: 'One tenth of the speed' },
  { v: 0, label: 'Pause', tip: 'Freeze the game clock' }
]
const FALLBACK = '#8a97a6'
const chip = 'flex h-[22px] shrink-0 items-center gap-1 rounded px-2 transition-colors'
const idle = 'bg-white/[0.07] text-ink hover:bg-white/[0.14]'
const iconBtn = 'flex h-[22px] shrink-0 items-center gap-1 rounded px-1.5 text-ink-2 transition-colors hover:bg-white/10 hover:text-ink disabled:opacity-35 disabled:hover:bg-transparent disabled:hover:text-ink-2'
const phoneChip = 'flex h-7 min-w-[var(--ph-ctl)] shrink-0 items-center justify-center gap-1.5 rounded-lg px-3 text-[13px] transition-colors'
const phoneIconBtn = 'flex h-[var(--ph-ctl)] min-w-[var(--ph-ctl)] shrink-0 items-center justify-center gap-1 rounded-lg px-2 text-ink-2 transition-colors active:bg-white/15 disabled:opacity-35'

function hex(color: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(color) ? color : FALLBACK
}

function bright(color: string): boolean {
  const c = hex(color)
  const r = parseInt(c.slice(1, 3), 16)
  const g = parseInt(c.slice(3, 5), 16)
  const b = parseInt(c.slice(5, 7), 16)
  return r * 0.3 + g * 0.6 + b * 0.1 > 140
}

function filled(color: string): { backgroundColor: string; color: string } {
  return { backgroundColor: hex(color), color: bright(color) ? '#14161a' : '#ffffff' }
}

function stepOf(item: TunerPoseNumber): number {
  if (item.kind === 'time') return 0.005
  const span = Math.abs(item.max - item.min)
  return span >= 50 ? 0.5 : span >= 5 ? 0.05 : 0.005
}

function show(item: TunerPoseNumber, v: number): string {
  if (item.kind === 'time') return v < 0.995 ? v.toFixed(2) : v.toFixed(1)
  const span = Math.abs(item.max - item.min) * Math.abs(item.scale)
  return (v * item.scale).toFixed(span >= 50 ? 0 : span >= 5 ? 1 : 2)
}

function clampTo(item: TunerPoseNumber, v: number): number {
  const step = stepOf(item)
  return Math.min(item.max, Math.max(item.min, Math.round(v / step) * step))
}

function NumberBox({ item, send, inline = false, label = true, phone = false }: { item: TunerPoseNumber; send: Send; inline?: boolean; label?: boolean; phone?: boolean }) {
  const [local, setLocal] = useState<number | null>(null)
  const [typing, setTyping] = useState<string | null>(null)
  const drag = useRef<{ x: number; start: number; gesture: string; moved: boolean; last: number; sentAt: number } | null>(null)
  const settle = useRef(0)
  const tapped = useRef(false)
  const value = local ?? item.value
  useEffect(() => {
    if (local === null || drag.current) return
    if (Math.abs(item.value - local) < 1e-6) {
      setLocal(null)
      return
    }
    clearTimeout(settle.current)
    settle.current = window.setTimeout(() => setLocal(null), 600)
    return () => clearTimeout(settle.current)
  }, [item.value, local])
  const commit = (text: string): void => {
    setTyping(null)
    const typed = Number(text.replace(',', '.'))
    if (!Number.isFinite(typed)) return
    const next = Math.min(item.max, Math.max(item.min, typed / (item.kind === 'time' ? 1 : item.scale)))
    setLocal(next)
    void send({ op: 'set', id: item.id, value: next, flag: true })
  }
  const what = item.kind === 'time' ? 'Move time' : inline ? 'Move setting' : 'Setting of the move'
  const tip = `${what} · ${item.label}${item.kind === 'time' ? ': how long the move into the next key pose takes' : ''}${item.hint ? `. ${item.hint[0].toUpperCase()}${item.hint.slice(1)}` : ''}${phone ? '. Drag left or right to change it, tap to type.' : '. Drag left or right to change it, Shift for finer steps. Double-click to type.'}`
  return (
    <div
      data-pose-box={item.id}
      data-value={value}
      data-ti-tip={tip}
      data-pose-box-kind={inline ? 'move' : 'setting'}
      className={`group relative flex shrink-0 cursor-ew-resize select-none items-center gap-1 ${
        phone ? `touch-pan-y rounded-lg ${inline ? 'h-7 min-w-[var(--ph-ctl)] justify-center px-2 active:bg-white/15' : 'h-7 min-w-[var(--ph-ctl)] bg-white/[0.06] px-3 text-[13px] active:bg-white/15'}` : `touch-none rounded ${inline ? 'h-5 px-1 hover:bg-white/10' : 'h-[22px] bg-white/[0.05] px-2 hover:bg-white/[0.12]'}`
      }`}
      onPointerDown={(e) => {
        if (e.button !== 0 || typing !== null) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { x: e.clientX, start: value, gesture: `b${Date.now().toString(36)}`, moved: false, last: value, sentAt: 0 }
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (!d) return
        const dx = e.clientX - d.x
        if (!d.moved && Math.abs(dx) < (e.pointerType === 'touch' ? 8 : 3)) return
        d.moved = true
        const span = Math.max(item.max - item.min, 0.05)
        const next = clampTo(item, d.start + (dx / 170) * span * (e.shiftKey ? 0.2 : 1))
        if (next === d.last) return
        d.last = next
        setLocal(next)
        const now = performance.now()
        if (now - d.sentAt < 40) return
        d.sentAt = now
        void send({ op: 'set', id: item.id, value: next, gesture: d.gesture, flag: false })
      }}
      onPointerUp={(e) => {
        const d = drag.current
        drag.current = null
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
        tapped.current = !!d && !d.moved
        if (!d || !d.moved) return
        void send({ op: 'set', id: item.id, value: d.last, gesture: d.gesture, flag: true })
      }}
      onPointerCancel={() => {
        const d = drag.current
        drag.current = null
        if (d?.moved) void send({ op: 'set', id: item.id, value: d.last, gesture: d.gesture, flag: true })
      }}
      onClick={() => {
        if (!phone || !tapped.current || typing !== null) return
        tapped.current = false
        setTyping(show(item, value))
      }}
      onDoubleClick={() => setTyping(show(item, value))}
    >
      {label && <span className={`text-ink-3 ${inline ? (phone ? 'text-[12px]' : 'text-[10px]') : ''}`}>{item.label}</span>}
      {typing !== null ? (
        <input
          autoFocus
          data-pose-box-input={item.id}
          value={typing}
          onChange={(e) => setTyping(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit(e.currentTarget.value)
            else if (e.key === 'Escape') setTyping(null)
            e.stopPropagation()
          }}
          onPointerDown={(e) => e.stopPropagation()}
          inputMode="decimal"
          enterKeyHint="done"
          className={phone ? 'h-7 w-16 cursor-text rounded-md bg-black/40 px-1.5 text-[length:var(--ph-text)] tabular-nums text-ink outline-none ring-1 ring-accent' : 'h-4 w-12 cursor-text rounded-sm bg-black/40 px-1 text-[11px] tabular-nums text-ink outline-none ring-1 ring-accent'}
        />
      ) : (
        <span className={`tabular-nums text-ink ${inline ? '' : 'font-medium'}`}>
          {show(item, value)}
          {item.unit && <span className="ml-0.5 font-normal text-ink-3">{item.unit}</span>}
        </span>
      )}
    </div>
  )
}

function SliderRow({ item, color, send, phone = false, still = '', selected = false }: { item: TunerPoseNumber; color: string; send: Send; phone?: boolean; still?: string; selected?: boolean }) {
  const [local, setLocal] = useState<number | null>(null)
  const [typing, setTyping] = useState<string | null>(null)
  const drag = useRef<{ x: number; touch: boolean; moved: boolean; gesture: string; last: number; sentAt: number } | null>(null)
  const settle = useRef(0)
  const value = local ?? item.value
  useEffect(() => {
    if (local === null || drag.current) return
    if (Math.abs(item.value - local) < 1e-6) {
      setLocal(null)
      return
    }
    clearTimeout(settle.current)
    settle.current = window.setTimeout(() => setLocal(null), 600)
    return () => clearTimeout(settle.current)
  }, [item.value, local])
  const span = item.max - item.min
  const share = span > 0 ? Math.min(1, Math.max(0, (value - item.min) / span)) : 0
  const tip = `${item.label}${item.hint ? `. ${item.hint[0].toUpperCase()}${item.hint.slice(1)}` : ''}${still ? `. ${still}: the pose did not move when it changed.` : ''}`
  const labelTone = still ? 'text-amber-300' : selected ? 'text-ink' : 'text-ink-2'
  const pick = (): void => {
    if (!selected) void send({ op: 'select', id: item.id })
  }
  const toggle = (): void => void send({ op: 'select', id: selected ? '' : item.id })
  const ring = selected ? 'rounded bg-white/[0.06] ring-1 ring-white/25' : ''
  if (item.kind === 'toggle') {
    const on = value > 0.5
    return (
      <div data-pose-slider={item.id} data-value={value} data-pose-still={still ? 'yes' : undefined} data-pose-selected={selected ? 'yes' : undefined} className={`flex items-center gap-2 ${ring} ${phone ? 'h-[var(--ph-row)] text-[length:var(--ph-text)]' : 'h-6'}`}>
        <span className={`min-w-0 flex-1 cursor-pointer truncate ${labelTone}`} data-ti-tip={`${tip}. Click to show only its dot in the scene view.`} onClick={toggle}>
          {item.label}
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={item.label}
          data-pose-slider-switch={item.id}
          onClick={() => {
            pick()
            setLocal(on ? 0 : 1)
            void send({ op: 'set', id: item.id, value: on ? 0 : 1, flag: true })
          }}
          className={`relative shrink-0 rounded-full transition-colors ${phone ? 'h-[22px] w-[40px]' : 'h-[14px] w-[26px]'}`}
          style={{ backgroundColor: on ? hex(color) : 'rgba(255,255,255,0.18)' }}
        >
          <span className={`absolute top-[2px] rounded-full bg-white transition-all ${phone ? 'h-[18px] w-[18px]' : 'h-[10px] w-[10px]'}`} style={{ left: on ? (phone ? 20 : 14) : 2 }} />
        </button>
      </div>
    )
  }
  const at = (el: HTMLElement, x: number): number => {
    const r = el.getBoundingClientRect()
    return clampTo(item, item.min + Math.min(1, Math.max(0, (x - r.left) / Math.max(1, r.width))) * span)
  }
  const commit = (text: string): void => {
    setTyping(null)
    const typed = Number(text.replace(',', '.'))
    if (!Number.isFinite(typed)) return
    const next = Math.min(item.max, Math.max(item.min, typed / item.scale))
    setLocal(next)
    void send({ op: 'set', id: item.id, value: next, flag: true })
  }
  const move = (el: HTMLElement, x: number, final: boolean): void => {
    const d = drag.current
    if (!d) return
    const next = at(el, x)
    const now = performance.now()
    if (!final && (next === d.last || now - d.sentAt < 40)) {
      if (next !== d.last) setLocal(next)
      d.last = next
      return
    }
    d.last = next
    d.sentAt = now
    setLocal(next)
    void send({ op: 'set', id: item.id, value: next, gesture: d.gesture, flag: final })
  }
  return (
    <div data-pose-slider={item.id} data-value={value} data-min={item.min} data-max={item.max} data-pose-still={still ? 'yes' : undefined} data-pose-selected={selected ? 'yes' : undefined} className={`grid items-center gap-2 ${ring} ${phone ? 'h-[var(--ph-row)] grid-cols-[minmax(0,30%)_minmax(0,1fr)_7.75rem] text-[length:var(--ph-text)]' : 'h-6 grid-cols-[minmax(0,9rem)_minmax(0,1fr)_7.5rem]'}`}>
      <span className={`min-w-0 cursor-pointer truncate ${labelTone}`} data-ti-tip={`${tip}. Click to show only its dot in the scene view.`} onClick={toggle}>
        {item.label}
      </span>
      <div
        data-pose-slider-track={item.id}
        data-ti-tip={`${tip}. ${phone ? 'Drag or tap to set it.' : 'Drag or click to set it.'}`}
        className={`relative h-full cursor-pointer select-none ${phone ? 'touch-pan-y mx-[9px]' : 'touch-none mx-[6px]'}`}
        onPointerDown={(e) => {
          if (e.button !== 0 || typing !== null) return
          e.currentTarget.setPointerCapture(e.pointerId)
          pick()
          const touch = e.pointerType === 'touch'
          drag.current = { x: e.clientX, touch, moved: !touch, gesture: `s${Date.now().toString(36)}`, last: value, sentAt: 0 }
          if (!touch) move(e.currentTarget, e.clientX, false)
        }}
        onPointerMove={(e) => {
          const d = drag.current
          if (!d) return
          if (!d.moved && Math.abs(e.clientX - d.x) < 6) return
          d.moved = true
          move(e.currentTarget, e.clientX, false)
        }}
        onPointerUp={(e) => {
          if (!drag.current) return
          move(e.currentTarget, e.clientX, true)
          drag.current = null
          if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
        }}
        onPointerCancel={() => {
          const d = drag.current
          drag.current = null
          if (d?.moved) void send({ op: 'set', id: item.id, value: d.last, gesture: d.gesture, flag: true })
        }}
      >
        <span className={`absolute inset-x-0 top-1/2 -translate-y-1/2 rounded-full bg-white/15 ${phone ? 'h-1' : 'h-[3px]'}`} />
        <span className={`absolute left-0 top-1/2 -translate-y-1/2 rounded-full ${phone ? 'h-1' : 'h-[3px]'}`} style={{ width: `${share * 100}%`, backgroundColor: hex(color) }} />
        <span
          className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_0_0_2px_rgba(0,0,0,0.45)] ${phone ? 'h-[18px] w-[18px]' : 'h-3 w-3'}`}
          style={{ left: `${share * 100}%` }}
        />
      </div>
      {typing !== null ? (
        <input
          autoFocus
          data-pose-slider-input={item.id}
          value={typing}
          onChange={(e) => setTyping(e.target.value)}
          onFocus={(e) => e.target.select()}
          onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit(e.currentTarget.value)
            else if (e.key === 'Escape') setTyping(null)
            e.stopPropagation()
          }}
          inputMode="decimal"
          enterKeyHint="done"
          className={phone ? 'h-7 w-16 rounded-md bg-black/40 px-1.5 text-right text-[length:var(--ph-text)] tabular-nums text-ink outline-none ring-1 ring-accent' : 'h-5 w-14 rounded-sm bg-black/40 px-1 text-right text-[11px] tabular-nums text-ink outline-none ring-1 ring-accent'}
        />
      ) : (
        <button
          type="button"
          data-pose-slider-value={item.id}
          data-ti-tip={phone ? 'Tap to type a value' : 'Click to type a value'}
          onClick={() => {
            pick()
            setTyping(show(item, value))
          }}
          className={`flex w-full min-w-0 items-center justify-end rounded tabular-nums text-ink ${phone ? 'h-7 px-1.5 active:bg-white/15' : 'h-5 px-1 hover:bg-white/10'}`}
        >
          <span className="shrink-0 font-medium">{show(item, value)}</span>
          {item.unit && <span className="ml-1 min-w-0 truncate text-ink-3">{item.unit}</span>}
        </button>
      )}
    </div>
  )
}

function Sliders({ k, send, phone = false, still, selected }: { k: TunerPoseKey; send: Send; phone?: boolean; still: Map<string, string>; selected: string }) {
  const groups = k.groups.filter((g) => g.sliders.length > 0)
  if (groups.length === 0) return null
  return (
    <div data-pose-sliders={k.id} className={`flex flex-col ${phone ? 'gap-2.5' : 'gap-2'}`}>
      {groups.map((g) => (
        <div key={g.id} data-pose-slider-group={g.id} data-pose-slider-color={hex(g.color)} className={`flex flex-col border-l-2 ${phone ? 'pl-2.5' : 'pl-2'}`} style={{ borderColor: hex(g.color) }}>
          <div className={`flex items-center gap-1.5 font-medium ${phone ? 'h-6 text-[length:var(--ph-text-sm)]' : 'h-5 text-[10px]'}`} style={{ color: hex(g.color) }} data-ti-tip={`${g.title}${g.about ? `. ${g.about}` : ''} Its numbers show as ${hex(g.color)} dots on the subject in the scene view.`}>
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: hex(g.color) }} />
            <span className="truncate">{g.title}</span>
          </div>
          {g.sliders.map((item) => (
            <SliderRow key={item.id} item={item} color={g.color} send={send} phone={phone} still={still.get(item.id) ?? ''} selected={selected === item.id} />
          ))}
        </div>
      ))}
    </div>
  )
}

function KeyPill({ board, k, end, send, phone = false }: { board: TunerPoseBoard; k: TunerPoseKey; end: boolean; send: Send; phone?: boolean }) {
  const chosen = board.key === k.id && !end
  const held = board.hold === k.id
  const there = held && board.heldOn === k.id
  const live = board.running && board.reached === k.id
  const mid = !!k.inside
  const what = end ? 'Key pose (the loop comes back to it)' : mid ? 'Pass-through pose (inside a move)' : 'Key pose'
  const tip = `${what} · ${k.title}${k.about ? `. ${k.about}` : '.'} ${k.holdable && board.scenario ? 'Click to go to this pose and hold on it; click again to play on.' : 'Click to show the handles of this pose.'}`
  return (
    <button
      type="button"
      data-pose-key-pill={end ? `${k.id}:end` : k.id}
      data-pose-key-state={there ? 'held' : held ? 'going' : live ? 'live' : ''}
      aria-pressed={chosen}
      data-ti-tip={tip}
      onClick={() => void send({ op: 'key', key: k.id })}
      className={`flex shrink-0 items-center gap-1.5 rounded-full border transition-colors ${phone ? (mid ? 'h-7 px-2.5 text-[11px]' : 'h-8 px-3 text-[length:var(--ph-text)]') : mid ? 'h-[20px] px-2 text-[10px]' : 'h-6 px-2.5'} ${
        chosen ? 'border-transparent font-medium' : `${mid ? 'border-dashed border-white/20 text-ink-2' : 'border-white/10 bg-white/[0.07] text-ink'} hover:border-white/30 hover:bg-white/[0.14] hover:text-ink`
      } ${live && !chosen ? 'ring-1 ring-white/60' : ''} ${end ? 'opacity-50' : ''}`}
      style={chosen ? filled(k.color) : undefined}
    >
      {there ? (
        <Pause className="h-2.5 w-2.5 fill-current" />
      ) : held ? (
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
      ) : (
        <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: chosen ? 'currentColor' : hex(k.color) }} />
      )}
      <span>{k.title}</span>
    </button>
  )
}

function Move({ times, to, send, phone = false }: { times: TunerPoseNumber[]; to: string; send: Send; phone?: boolean }) {
  return (
    <div data-pose-move className="flex shrink-0 items-center text-ink-3">
      <span className="h-px w-2.5 bg-white/20" />
      {times.map((t) => (
        <NumberBox key={t.id} item={t} send={send} inline label={t.label.trim().toLowerCase() !== to.trim().toLowerCase()} phone={phone} />
      ))}
      {times.length > 0 && <span className="h-px w-1.5 bg-white/20" />}
      <ChevronRight className="-ml-1 h-3 w-3 text-white/30" />
    </div>
  )
}

function Strip({ board, send, phone = false }: { board: TunerPoseBoard; send: Send; phone?: boolean }) {
  const keys = board.keys
  const wrap = keys.find((k) => k.wrap) ?? null
  const tops = keys.filter((k) => !k.inside && k !== wrap)
  const out: ReactNode[] = []
  const step = (id: string, times: TunerPoseNumber[] | null, k: TunerPoseKey, end = false, to = k.title): void => {
    out.push(
      <div key={id} className="flex shrink-0 items-center">
        {times && <Move times={times} to={to} send={send} phone={phone} />}
        <KeyPill board={board} k={k} end={end} send={send} phone={phone} />
      </div>
    )
  }
  if (wrap) step('wrap', null, wrap)
  for (const k of tops) {
    const segs = k.times.filter((t) => !t.extra)
    const inside = keys.filter((x) => x.inside === k.id)
    const first = out.length === 0 && segs.length === 0
    if (inside.length > 0) {
      inside.forEach((x, i) => step(x.id, i === 0 ? (first ? null : segs.slice(0, 1)) : [], x, false, k.title))
      step(k.id, segs.slice(1), k)
    } else step(k.id, first ? null : segs, k)
  }
  if (wrap && tops.length > 0) step('wrap-end', wrap.times.filter((x) => !x.extra), wrap, true)
  return (
    <div data-pose-strip className={`flex flex-wrap items-center ${phone ? 'gap-y-2' : 'gap-y-1.5'}`}>
      {out}
    </div>
  )
}

export function PoseBoard({ board, send, onFrame, phone = null }: { board: TunerPoseBoard; send: Send; onFrame?: () => void; phone?: { onBack: () => void; ops: PhoneOps; group: string } | null }) {
  const p = !!phone
  const ch = p ? phoneChip : chip
  const ib = p ? phoneIconBtn : iconBtn
  const ic = p ? 'h-4 w-4' : 'h-3 w-3'
  const key = board.keys.find((k) => k.id === board.key) ?? null
  const group = key?.groups.find((g) => g.id === board.group) ?? null
  const playable = !!board.scenario
  const running = board.running
  const title = (id: string): string => board.keys.find((k) => k.id === id)?.title ?? id
  const status = !playable
    ? ''
    : !board.playMode
      ? 'Plays in Play Mode'
      : !running
        ? 'Stopped'
        : board.heldOn
          ? `Holding on “${title(board.heldOn)}”`
          : board.hold
            ? `Going to “${title(board.hold)}”…`
            : `Looping${board.status ? ` · ${board.status}` : ''}`
  const extras = key?.times.filter((t) => t.extra) ?? []
  const still = new Map(board.still.map((s) => [s.id, s.text]))
  const check = board.check
  const checkTip = check.running ? 'Checking every value…' : 'Check every value: each one is changed for a moment on its key pose, and the ones that move nothing you can see are listed'
  const hint = board.error || board.hint || (board.keys.length === 0 ? '' : playable ? 'Pick a key pose: the subject goes there and holds. Then drag the handles in the scene view and the sliders below; the pose follows at once.' : 'Pick a key pose, then drag the handles in the scene view and the sliders below.')
  return (
    <div
      data-pose-board={board.name}
      data-pose-key={board.key}
      data-pose-group={board.group}
      data-pose-hold={board.hold}
      data-pose-held={board.heldOn}
      data-pose-running={running ? 'yes' : 'no'}
      data-pose-play-mode={board.playMode ? 'yes' : 'no'}
      data-pose-dirty={board.dirty ? 'yes' : 'no'}
      data-pose-eye={!board.eyeCan ? 'none' : board.eye ? 'on' : 'off'}
      data-pose-undo={board.undo}
      data-pose-redo={board.redo}
      data-pose-speed={board.speed}
      data-pose-variant={board.variant}
      data-pose-error={board.error}
      data-pose-crowd-list={board.crowd.join('\n')}
      data-pose-still-list={board.still.map((s) => s.id).join('\n')}
      data-pose-selected-id={board.selected}
      data-pose-drawn={board.drawn.join('\n')}
      data-pose-dots={board.dots}
      data-pose-check={check.running ? 'running' : check.text ? 'done' : ''}
      className={`flex min-h-0 min-w-0 flex-col ${p ? 'flex-1 text-[13px]' : ''}`}
    >
      {phone ? (
        <>
          <div className="flex h-[var(--ph-head)] shrink-0 items-center gap-1 pr-2">
            <button type="button" data-staging-back aria-label="Back to the staging list" className={phoneIconBtn} onClick={phone.onBack}>
              <ChevronLeft className="h-4 w-4" />
            </button>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[length:var(--ph-text)] font-medium leading-tight text-ink">Poses</span>
              <span className="truncate text-[11px] leading-tight text-ink-3">{board.title || phone.group}</span>
            </div>
            <button
              type="button"
              data-pose-btn="save"
              disabled={!board.dirty}
              onClick={() => void send({ op: 'save' })}
              className={`${phoneChip} ${board.dirty ? 'bg-amber-400/90 font-medium text-black' : 'text-ink-3'}`}
            >
              <Save className="h-4 w-4" />
              <span>{board.dirty ? 'Save' : 'Saved'}</span>
            </button>
          </div>
          <div className="flex h-[var(--ph-ctl)] shrink-0 items-center gap-0.5 border-b border-hairline px-1">
            {onFrame && (
              <button type="button" data-pose-btn="frame" aria-label="Frame this staging in the scene view" className={phoneIconBtn} onClick={onFrame}>
                <Crosshair className="h-4 w-4" />
              </button>
            )}
            {board.eyeCan && (
              <button type="button" data-pose-btn="eye" aria-pressed={board.eye} aria-label={board.eye ? 'Fly freely again' : 'Look through the game camera'} onClick={() => void send({ op: 'eye', flag: !board.eye })} className={`${phoneIconBtn} ${board.eye ? 'bg-accent/25 text-ink' : ''}`}>
                <Eye className="h-4 w-4" />
              </button>
            )}
            {board.keys.length > 0 && (
              <button type="button" data-pose-btn="check" aria-label={checkTip} disabled={check.running} onClick={() => void send({ op: 'check' })} className={phoneIconBtn}>
                <ScanEye className="h-4 w-4" />
              </button>
            )}
            <button type="button" data-pose-btn="labels" aria-pressed={board.labels} aria-label={board.labels ? 'Hide the handle labels' : 'Show the handle labels'} onClick={() => void send({ op: 'labels', flag: !board.labels })} className={`${phoneIconBtn} ${board.labels ? 'bg-white/10 text-ink' : ''}`}>
              <Tags className="h-4 w-4" />
            </button>
            <span className="min-w-0 flex-1" />
            <button type="button" data-pose-btn="undo" aria-label="Undo" className={phoneIconBtn} disabled={board.undo === 0} onClick={() => void send({ op: 'undo' })}>
              <Undo2 className="h-4 w-4" />
              {board.undo > 0 && <span className="tabular-nums text-[12px]">{board.undo}</span>}
            </button>
            <button type="button" data-pose-btn="redo" aria-label="Redo" className={phoneIconBtn} disabled={board.redo === 0} onClick={() => void send({ op: 'redo' })}>
              <Redo2 className="h-4 w-4" />
              {board.redo > 0 && <span className="tabular-nums text-[12px]">{board.redo}</span>}
            </button>
          </div>
          <PhoneOpsBar ops={phone.ops} tag="poses" />
        </>
      ) : (
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-hairline px-3">
        <span className="mr-1 min-w-0 truncate text-[12px] font-medium text-ink">{board.title || board.name}</span>
        <span className="min-w-0 flex-1" />
        {onFrame && (
          <button type="button" data-pose-btn="frame" className={iconBtn} onClick={onFrame} data-ti-tip="Move the scene camera to this staging (F)">
            <Crosshair className="h-3 w-3" />
          </button>
        )}
        {board.eyeCan && (
          <button
            type="button"
            data-pose-btn="eye"
            aria-pressed={board.eye}
            onClick={() => send({ op: 'eye', flag: !board.eye })}
            data-ti-tip={
              board.eye
                ? 'Eye view is on: the scene view looks through the game camera of this staging. Click to fly freely again.'
                : 'Eye view: look through the game camera of this staging (first person) and drag the handles from there'
            }
            className={`${iconBtn} ${board.eye ? 'bg-accent/25 text-ink' : ''}`}
          >
            <Eye className="h-3 w-3" />
          </button>
        )}
        <button type="button" data-pose-btn="undo" className={iconBtn} disabled={board.undo === 0} onClick={() => send({ op: 'undo' })} data-ti-tip="Undo the last change. One drag is one step.">
          <Undo2 className="h-3 w-3" />
          {board.undo > 0 && <span className="tabular-nums">{board.undo}</span>}
        </button>
        <button type="button" data-pose-btn="redo" className={iconBtn} disabled={board.redo === 0} onClick={() => send({ op: 'redo' })} data-ti-tip="Redo">
          <Redo2 className="h-3 w-3" />
        </button>
        <button
          type="button"
          data-pose-btn="save"
          disabled={!board.dirty}
          onClick={() => send({ op: 'save' })}
          data-ti-tip={board.dirty ? 'Write the changed values to disk. Nothing is saved until you press this.' : 'Everything is saved'}
          className={`${chip} ${board.dirty ? 'bg-amber-400/90 font-medium text-black hover:bg-amber-300' : 'text-ink-3'}`}
        >
          <Save className="h-3 w-3" />
          <span>{board.dirty ? 'Save' : 'Saved'}</span>
        </button>
        {board.keys.length > 0 && (
          <button type="button" data-pose-btn="check" className={iconBtn} disabled={check.running} onClick={() => send({ op: 'check' })} data-ti-tip={checkTip}>
            <ScanEye className="h-3 w-3" />
          </button>
        )}
        <button
          type="button"
          data-pose-btn="labels"
          aria-pressed={board.labels}
          onClick={() => send({ op: 'labels', flag: !board.labels })}
          data-ti-tip={board.labels ? 'Hide the handle labels: only the one under the pointer stays' : 'Show the labels of every handle'}
          className={`${iconBtn} ${board.labels ? 'bg-white/10 text-ink' : ''}`}
        >
          <Tags className="h-3 w-3" />
        </button>
      </div>
      )}
      <div data-pose-scroll className={`flex min-h-0 flex-1 flex-col overflow-y-auto ${p ? 'gap-3 overscroll-contain px-3 py-3' : 'gap-2 px-3 py-2'}`}>
        {board.variants.length > 0 && (
          <div className={`flex flex-wrap items-center ${p ? 'gap-2' : 'gap-1'}`} data-pose-variants>
            {board.variants.map((v, i) => (
              <button
                key={i}
                type="button"
                data-pose-variant-chip={i}
                aria-pressed={i === board.variant}
                data-ti-tip={`Situation · ${v.name}${v.about ? `. ${v.about}` : ''}`}
                onClick={() => i !== board.variant && send({ op: 'variant', index: i })}
                className={`${ch} ${i === board.variant ? 'bg-sky-400/25 text-sky-100' : idle}`}
              >
                {v.name}
              </button>
            ))}
          </div>
        )}
        {playable && (
          <div className={`flex flex-wrap items-center ${p ? 'gap-2' : 'gap-1'}`}>
            {!board.playMode || !running ? (
              <button
                type="button"
                data-pose-btn="play"
                onClick={() => send({ op: 'play' })}
                data-ti-tip={board.playMode ? 'Loop this animation' : 'Enter Play Mode and loop this animation'}
                className={`${ch} bg-emerald-400/90 font-medium text-black hover:bg-emerald-300`}
              >
                <Play className={`${ic} fill-current`} />
                <span>Play</span>
              </button>
            ) : (
              <>
                {board.hold ? (
                  <button type="button" data-pose-btn="resume" onClick={() => send({ op: 'hold', key: '' })} data-ti-tip="Let go: the animation plays on" className={`${ch} bg-emerald-400/90 font-medium text-black hover:bg-emerald-300`}>
                    <Play className={`${ic} fill-current`} />
                    <span>Resume</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    data-pose-btn="hold"
                    disabled={!key || !key.holdable}
                    onClick={() => key && send({ op: 'hold', key: key.id })}
                    data-ti-tip={key ? `Go to “${key.title}” and hold on it` : 'Pick a key pose first'}
                    className={`${ch} ${idle} disabled:opacity-40`}
                  >
                    <Pause className={`${ic} fill-current`} />
                    <span>Hold</span>
                  </button>
                )}
                <button type="button" data-pose-btn="next" onClick={() => send({ op: 'next' })} data-ti-tip="Play on to the next key pose and hold there" className={`${ch} ${idle}`}>
                  <SkipForward className={`${ic} fill-current`} />
                  {p && <span>Next</span>}
                </button>
                {board.canReplay && (
                  <button type="button" data-pose-btn="replay" disabled={!board.hold} onClick={() => send({ op: 'replay' })} data-ti-tip="Play the move into this pose once more and hold again" className={`${ch} ${idle} disabled:opacity-40`}>
                    <RotateCcw className={ic} />
                    {p && <span>Replay</span>}
                  </button>
                )}
                <button type="button" data-pose-btn="stop" onClick={() => send({ op: 'stop' })} data-ti-tip="Stop the animation" className={`${ch} ${idle}`}>
                  <Square className={`${p ? 'h-3.5 w-3.5' : 'h-2.5 w-2.5'} fill-current`} />
                  {p && <span>Stop</span>}
                </button>
              </>
            )}
            {board.playMode && (
              <div className={`flex items-center gap-px overflow-hidden bg-white/[0.05] ${p ? 'rounded-lg' : 'ml-2 rounded'}`} data-pose-speeds>
                {SPEEDS.map((sp) => {
                  const on = Math.abs(board.speed - sp.v) < 0.01
                  return (
                    <button
                      key={sp.v}
                      type="button"
                      data-pose-speed-chip={sp.v}
                      aria-pressed={on}
                      onClick={() => send({ op: 'speed', value: sp.v })}
                      data-ti-tip={sp.tip}
                      className={`flex items-center transition-colors ${p ? 'h-7 min-w-[var(--ph-ctl)] justify-center px-2 text-[13px]' : 'h-[22px] px-2'} ${on ? 'bg-sky-400/25 text-sky-100' : 'text-ink-2 hover:bg-white/10 hover:text-ink'}`}
                    >
                      {sp.label}
                    </button>
                  )
                })}
              </div>
            )}
            <span data-pose-status className={`${p ? 'w-full text-[12px]' : 'ml-2'} ${board.heldOn ? 'text-emerald-300' : 'text-ink-3'}`}>
              {status}
            </span>
          </div>
        )}
        {board.keys.length > 0 && <Strip board={board} send={send} phone={p} />}
        {key && (
          <div className={`flex flex-wrap items-center ${p ? 'gap-2' : 'gap-1'}`} data-pose-key-row={key.id}>
            <span className="mr-1 font-medium" style={{ color: hex(key.color) }}>
              {key.title}
            </span>
            {key.groups.length === 0 && <span className="text-ink-3">This pose comes out by itself: only its timing is tuned.</span>}
            {key.groups.filter((g) => g.spatial > 0 || g.action).map((g) => {
              const on = g.id === board.group
              return (
                <button
                  key={g.id}
                  type="button"
                  data-pose-group-chip={g.id}
                  aria-pressed={on}
                  data-ti-tip={`Handle group · ${g.title}${g.about ? `. ${g.about}` : ''} Its handles show on the subject in the scene view, one group at a time.`}
                  onClick={() => send({ op: 'group', group: g.id })}
                  className={`${ch} ${on ? 'font-medium' : idle}`}
                  style={on ? filled(g.color) : undefined}
                >
                  {!on && <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: hex(g.color) }} />}
                  {g.title}
                </button>
              )
            })}
            {group?.action && (
              <button type="button" data-pose-btn="act" onClick={() => send({ op: 'act', group: group.id })} data-ti-tip={`Action · ${group.action}${group.about ? `. ${group.about}` : ''}`} className={`${ch} border border-hairline text-ink hover:bg-white/10`}>
                {group.action}
              </button>
            )}
            {extras.length > 0 && <span className="ml-2 text-ink-3">Move into it</span>}
            {extras.map((t) => (
              <NumberBox key={t.id} item={t} send={send} phone={p} />
            ))}
          </div>
        )}
        {key && <Sliders k={key} send={send} phone={p} still={still} selected={board.selected} />}
        {board.crowd.length > 0 && (
          <div data-pose-crowd={board.crowd.join('\n')} className={`text-amber-300/90 ${p ? 'text-[12px] leading-snug' : 'leading-[14px]'}`}>
            On top of each other in the scene view: {board.crowd.join(', ')}. Handles this close belong in separate groups.
          </div>
        )}
        {(check.running || check.text) && (
          <div data-pose-check-text={check.text} className={`flex flex-col gap-1 ${p ? 'text-[12px] leading-snug' : 'leading-[14px]'} text-ink-2`}>
            {check.running && (
              <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/10">
                <div className="h-full rounded-full bg-sky-400/80 transition-[width]" style={{ width: `${check.total > 0 ? Math.round((check.done / check.total) * 100) : 0}%` }} />
              </div>
            )}
            <span>{check.text}</span>
          </div>
        )}
        {board.still.length > 0 && (
          <div data-pose-still-text={board.still.map((s) => s.text).join('\n')} className={`flex flex-col text-amber-300/90 ${p ? 'text-[12px] leading-snug' : 'leading-[14px]'}`}>
            {board.still.map((s) => (
              <span key={s.id}>{s.text}.</span>
            ))}
          </div>
        )}
        {hint && (
          <div data-pose-hint className={`${p ? 'text-[12px] leading-snug' : 'min-h-[28px] leading-[14px]'} ${board.error ? 'text-rose-300' : board.hint ? 'text-ink' : 'text-ink-3'}`}>
            {hint}
          </div>
        )}
      </div>
    </div>
  )
}
