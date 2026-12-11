import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Crosshair, Eye, Pause, Play, Redo2, RotateCcw, Save, SkipForward, Square, Tags, Undo2 } from 'lucide-react'
import type { TunerPoseBoard, TunerPoseBoardRequest, TunerPoseKey, TunerPoseNumber } from '@shared/tuner-poseboard'

type Send = (req: TunerPoseBoardRequest) => void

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

function NumberBox({ item, send, inline = false, label = true }: { item: TunerPoseNumber; send: Send; inline?: boolean; label?: boolean }) {
  const [local, setLocal] = useState<number | null>(null)
  const [typing, setTyping] = useState<string | null>(null)
  const drag = useRef<{ x: number; start: number; gesture: string; moved: boolean; last: number; sentAt: number } | null>(null)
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
  const commit = (text: string): void => {
    setTyping(null)
    const typed = Number(text.replace(',', '.'))
    if (!Number.isFinite(typed)) return
    const next = Math.min(item.max, Math.max(item.min, typed / (item.kind === 'time' ? 1 : item.scale)))
    setLocal(next)
    send({ op: 'set', id: item.id, value: next, flag: true })
  }
  const what = item.kind === 'time' ? 'Move time' : inline ? 'Move setting' : 'Setting of the move'
  const tip = `${what} · ${item.label}${item.kind === 'time' ? ': how long the move into the next key pose takes' : ''}${item.hint ? `. ${item.hint[0].toUpperCase()}${item.hint.slice(1)}` : ''}. Drag left or right to change it, Shift for finer steps. Double-click to type.`
  return (
    <div
      data-pose-box={item.id}
      data-value={value}
      data-ti-tip={tip}
      data-pose-box-kind={inline ? 'move' : 'setting'}
      className={`group relative flex shrink-0 cursor-ew-resize touch-none select-none items-center gap-1 rounded ${inline ? 'h-5 px-1 hover:bg-white/10' : 'h-[22px] bg-white/[0.05] px-2 hover:bg-white/[0.12]'}`}
      onPointerDown={(e) => {
        if (e.button !== 0 || typing !== null) return
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { x: e.clientX, start: value, gesture: `b${Date.now().toString(36)}`, moved: false, last: value, sentAt: 0 }
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (!d) return
        const dx = e.clientX - d.x
        if (!d.moved && Math.abs(dx) < 3) return
        d.moved = true
        const span = Math.max(item.max - item.min, 0.05)
        const next = clampTo(item, d.start + (dx / 170) * span * (e.shiftKey ? 0.2 : 1))
        if (next === d.last) return
        d.last = next
        setLocal(next)
        const now = performance.now()
        if (now - d.sentAt < 40) return
        d.sentAt = now
        send({ op: 'set', id: item.id, value: next, gesture: d.gesture, flag: false })
      }}
      onPointerUp={(e) => {
        const d = drag.current
        drag.current = null
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
        if (!d || !d.moved) return
        send({ op: 'set', id: item.id, value: d.last, gesture: d.gesture, flag: true })
      }}
      onPointerCancel={() => {
        drag.current = null
      }}
      onDoubleClick={() => setTyping(show(item, value))}
    >
      {label && <span className={`text-ink-3 ${inline ? 'text-[10px]' : ''}`}>{item.label}</span>}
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
          className="h-4 w-12 cursor-text rounded-sm bg-black/40 px-1 text-[11px] tabular-nums text-ink outline-none ring-1 ring-accent"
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

function KeyPill({ board, k, end, send }: { board: TunerPoseBoard; k: TunerPoseKey; end: boolean; send: Send }) {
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
      onClick={() => send({ op: 'key', key: k.id })}
      className={`flex shrink-0 items-center gap-1.5 rounded-full border transition-colors ${mid ? 'h-[20px] px-2 text-[10px]' : 'h-6 px-2.5'} ${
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

function Move({ times, to, send }: { times: TunerPoseNumber[]; to: string; send: Send }) {
  return (
    <div data-pose-move className="flex shrink-0 items-center text-ink-3">
      <span className="h-px w-2.5 bg-white/20" />
      {times.map((t) => (
        <NumberBox key={t.id} item={t} send={send} inline label={t.label.trim().toLowerCase() !== to.trim().toLowerCase()} />
      ))}
      {times.length > 0 && <span className="h-px w-1.5 bg-white/20" />}
      <ChevronRight className="-ml-1 h-3 w-3 text-white/30" />
    </div>
  )
}

function Strip({ board, send }: { board: TunerPoseBoard; send: Send }) {
  const keys = board.keys
  const wrap = keys.find((k) => k.wrap) ?? null
  const tops = keys.filter((k) => !k.inside && k !== wrap)
  const out: ReactNode[] = []
  const step = (id: string, times: TunerPoseNumber[] | null, k: TunerPoseKey, end = false, to = k.title): void => {
    out.push(
      <div key={id} className="flex shrink-0 items-center">
        {times && <Move times={times} to={to} send={send} />}
        <KeyPill board={board} k={k} end={end} send={send} />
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
    <div data-pose-strip className="flex flex-wrap items-center gap-y-1.5">
      {out}
    </div>
  )
}

export function PoseBoard({ board, send, onFrame }: { board: TunerPoseBoard; send: Send; onFrame?: () => void }) {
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
  const hint = board.error || board.hint || (board.keys.length === 0 ? '' : playable ? 'Pick a key pose: the subject goes there and holds. Then drag the handles in the scene view; the pose follows at once.' : 'Pick a key pose, then drag the handles in the scene view.')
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
      className="flex min-h-0 min-w-0 flex-col"
    >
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
      <div data-pose-scroll className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-2">
        {board.variants.length > 0 && (
          <div className="flex flex-wrap items-center gap-1" data-pose-variants>
            {board.variants.map((v, i) => (
              <button
                key={i}
                type="button"
                data-pose-variant-chip={i}
                aria-pressed={i === board.variant}
                data-ti-tip={`Situation · ${v.name}${v.about ? `. ${v.about}` : ''}`}
                onClick={() => i !== board.variant && send({ op: 'variant', index: i })}
                className={`${chip} ${i === board.variant ? 'bg-sky-400/25 text-sky-100' : idle}`}
              >
                {v.name}
              </button>
            ))}
          </div>
        )}
        {playable && (
          <div className="flex flex-wrap items-center gap-1">
            {!board.playMode || !running ? (
              <button
                type="button"
                data-pose-btn="play"
                onClick={() => send({ op: 'play' })}
                data-ti-tip={board.playMode ? 'Loop this animation' : 'Enter Play Mode and loop this animation'}
                className={`${chip} bg-emerald-400/90 font-medium text-black hover:bg-emerald-300`}
              >
                <Play className="h-3 w-3 fill-current" />
                <span>Play</span>
              </button>
            ) : (
              <>
                {board.hold ? (
                  <button type="button" data-pose-btn="resume" onClick={() => send({ op: 'hold', key: '' })} data-ti-tip="Let go: the animation plays on" className={`${chip} bg-emerald-400/90 font-medium text-black hover:bg-emerald-300`}>
                    <Play className="h-3 w-3 fill-current" />
                    <span>Resume</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    data-pose-btn="hold"
                    disabled={!key || !key.holdable}
                    onClick={() => key && send({ op: 'hold', key: key.id })}
                    data-ti-tip={key ? `Go to “${key.title}” and hold on it` : 'Pick a key pose first'}
                    className={`${chip} ${idle} disabled:opacity-40`}
                  >
                    <Pause className="h-3 w-3 fill-current" />
                    <span>Hold</span>
                  </button>
                )}
                <button type="button" data-pose-btn="next" onClick={() => send({ op: 'next' })} data-ti-tip="Play on to the next key pose and hold there" className={`${chip} ${idle}`}>
                  <SkipForward className="h-3 w-3 fill-current" />
                </button>
                {board.canReplay && (
                  <button type="button" data-pose-btn="replay" disabled={!board.hold} onClick={() => send({ op: 'replay' })} data-ti-tip="Play the move into this pose once more and hold again" className={`${chip} ${idle} disabled:opacity-40`}>
                    <RotateCcw className="h-3 w-3" />
                  </button>
                )}
                <button type="button" data-pose-btn="stop" onClick={() => send({ op: 'stop' })} data-ti-tip="Stop the animation" className={`${chip} ${idle}`}>
                  <Square className="h-2.5 w-2.5 fill-current" />
                </button>
              </>
            )}
            {board.playMode && (
              <div className="ml-2 flex items-center gap-px overflow-hidden rounded bg-white/[0.05]" data-pose-speeds>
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
                      className={`flex h-[22px] items-center px-2 transition-colors ${on ? 'bg-sky-400/25 text-sky-100' : 'text-ink-2 hover:bg-white/10 hover:text-ink'}`}
                    >
                      {sp.label}
                    </button>
                  )
                })}
              </div>
            )}
            <span data-pose-status className={`ml-2 ${board.heldOn ? 'text-emerald-300' : 'text-ink-3'}`}>
              {status}
            </span>
          </div>
        )}
        {board.keys.length > 0 && <Strip board={board} send={send} />}
        {key && (
          <div className="flex flex-wrap items-center gap-1" data-pose-key-row={key.id}>
            <span className="mr-1 font-medium" style={{ color: hex(key.color) }}>
              {key.title}
            </span>
            {key.groups.length === 0 && <span className="text-ink-3">This pose comes out by itself: only its timing is tuned.</span>}
            {key.groups.map((g) => {
              const on = g.id === board.group
              return (
                <button
                  key={g.id}
                  type="button"
                  data-pose-group-chip={g.id}
                  aria-pressed={on}
                  data-ti-tip={`Handle group · ${g.title}${g.about ? `. ${g.about}` : ''} Its handles show on the subject in the scene view.`}
                  onClick={() => send({ op: 'group', group: g.id })}
                  className={`${chip} ${on ? 'font-medium' : idle}`}
                  style={on ? filled(g.color) : undefined}
                >
                  {g.title}
                </button>
              )
            })}
            {group?.action && (
              <button type="button" data-pose-btn="act" onClick={() => send({ op: 'act', group: group.id })} data-ti-tip={`Action · ${group.action}${group.about ? `. ${group.about}` : ''}`} className={`${chip} border border-hairline text-ink hover:bg-white/10`}>
                {group.action}
              </button>
            )}
            {extras.length > 0 && <span className="ml-2 text-ink-3">Move into it</span>}
            {extras.map((t) => (
              <NumberBox key={t.id} item={t} send={send} />
            ))}
          </div>
        )}
        {hint && (
          <div data-pose-hint className={`min-h-[28px] leading-[14px] ${board.error ? 'text-rose-300' : board.hint ? 'text-ink' : 'text-ink-3'}`}>
            {hint}
          </div>
        )}
      </div>
    </div>
  )
}
