export interface TunerPoseNumber {
  id: string
  label: string
  hint: string
  unit: string
  kind: 'time' | 'number' | 'toggle'
  min: number
  max: number
  scale: number
  value: number
  extra: boolean
}

export interface TunerPoseGroup {
  id: string
  title: string
  about: string
  color: string
  action: string
  count: number
  spatial: number
  sliders: TunerPoseNumber[]
}

export interface TunerPoseKey {
  id: string
  title: string
  about: string
  color: string
  inside: string
  wrap: boolean
  holdable: boolean
  times: TunerPoseNumber[]
  groups: TunerPoseGroup[]
}

export interface TunerPoseVariant {
  name: string
  about: string
}

export interface TunerPoseBoardRef {
  name: string
  path: string
}

export interface TunerPoseStill {
  id: string
  label: string
  key: string
  text: string
}

export interface TunerPoseCheck {
  running: boolean
  done: number
  total: number
  text: string
  rows: string[]
}

export interface TunerPoseFocus {
  center: [number, number, number]
  size: [number, number, number]
  yaw?: number
  pitch?: number
  group: string
}

export interface TunerPoseBoard {
  boards: TunerPoseBoardRef[]
  name: string
  title: string
  playMode: boolean
  shown: boolean
  labels: boolean
  eye: boolean
  eyeCan: boolean
  undo: number
  redo: number
  dirty: boolean
  hint: string
  error: string
  speed: number
  crowd: string[]
  still: TunerPoseStill[]
  check: TunerPoseCheck
  selected: string
  drawn: string[]
  dots: number
  scenario: string
  running: boolean
  canReplay: boolean
  variant: number
  variants: TunerPoseVariant[]
  key: string
  group: string
  hold: string
  heldOn: string
  reached: string
  status: string
  keys: TunerPoseKey[]
}

export const TUNER_POSE_OPS = ['show', 'board', 'variant', 'key', 'group', 'play', 'stop', 'hold', 'next', 'replay', 'speed', 'set', 'act', 'undo', 'redo', 'save', 'labels', 'eye', 'clear', 'check', 'select'] as const

export type TunerPoseBoardOp = (typeof TUNER_POSE_OPS)[number]

export interface TunerPoseBoardRequest {
  op: TunerPoseBoardOp
  name?: string
  key?: string
  group?: string
  id?: string
  gesture?: string
  value?: number
  index?: number
  flag?: boolean
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const s = (v: unknown): string => (typeof v === 'string' ? v : '')
const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

function parseNumber(v: unknown): TunerPoseNumber {
  const x = rec(v)
  return {
    id: s(x.id),
    label: s(x.label),
    hint: s(x.hint),
    unit: s(x.unit),
    kind: x.kind === 'time' || x.kind === 'toggle' ? x.kind : 'number',
    min: n(x.min),
    max: n(x.max),
    scale: n(x.scale) || 1,
    value: n(x.value),
    extra: x.extra === true
  }
}

export function parseTunerPoseBoard(v: unknown): TunerPoseBoard | null {
  const r = rec(v)
  if (!('boards' in r)) return null
  return {
    boards: arr(r.boards).map((b) => {
      const x = rec(b)
      return { name: s(x.name), path: s(x.path) }
    }),
    name: s(r.name),
    title: s(r.title),
    playMode: r.playMode === true,
    shown: r.shown === true,
    labels: r.labels !== false,
    eye: r.eye === true,
    eyeCan: r.eyeCan === true,
    undo: n(r.undo),
    redo: n(r.redo),
    dirty: r.dirty === true,
    hint: s(r.hint),
    error: s(r.error),
    speed: typeof r.speed === 'number' ? n(r.speed) : 1,
    crowd: arr(r.crowd).map(s).filter((x) => x.length > 0),
    still: arr(r.still).map((v) => {
      const x = rec(v)
      return { id: s(x.id), label: s(x.label), key: s(x.key), text: s(x.text) }
    }),
    check: (() => {
      const c = rec(r.check)
      return { running: c.running === true, done: n(c.done), total: n(c.total), text: s(c.text), rows: arr(c.rows).map(s) }
    })(),
    selected: s(r.selected),
    drawn: arr(r.drawn).map(s),
    dots: n(r.dots),
    scenario: s(r.scenario),
    running: r.running === true,
    canReplay: r.canReplay === true,
    variant: n(r.variant),
    variants: arr(r.variants).map((b) => {
      const x = rec(b)
      return { name: s(x.name), about: s(x.about) }
    }),
    key: s(r.key),
    group: s(r.group),
    hold: s(r.hold),
    heldOn: s(r.heldOn),
    reached: s(r.reached),
    status: s(r.status),
    keys: arr(r.keys).map((k) => {
      const x = rec(k)
      return {
        id: s(x.id),
        title: s(x.title),
        about: s(x.about),
        color: s(x.color),
        inside: s(x.inside),
        wrap: x.wrap === true,
        holdable: x.holdable !== false,
        times: arr(x.times).map(parseNumber),
        groups: arr(x.groups).map((g) => {
          const y = rec(g)
          return { id: s(y.id), title: s(y.title), about: s(y.about), color: s(y.color), action: s(y.action), count: n(y.count), spatial: n(y.spatial), sliders: arr(y.sliders).map(parseNumber) }
        })
      }
    })
  }
}

const vec3 = (v: unknown): [number, number, number] | null =>
  Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? (v as [number, number, number]) : null

export function parseTunerPoseFocus(v: unknown): TunerPoseFocus | null {
  const r = rec(v)
  const center = vec3(r.center)
  const size = vec3(r.size)
  if (!center || !size) return null
  const out: TunerPoseFocus = { center, size, group: s(r.group) }
  if (typeof r.yaw === 'number' && Number.isFinite(r.yaw)) out.yaw = r.yaw
  if (typeof r.pitch === 'number' && Number.isFinite(r.pitch)) out.pitch = r.pitch
  return out
}

const text = (v: unknown): string | null => {
  if (typeof v !== 'string') return null
  return v.length > 512 || /[\r\n]/.test(v) ? null : v
}

export function cleanTunerPoseBoardRequest(raw: unknown): TunerPoseBoardRequest | null {
  const r = rec(raw)
  const op = TUNER_POSE_OPS.find((o) => o === r.op)
  if (!op) return null
  const out: TunerPoseBoardRequest = { op }
  for (const k of ['name', 'key', 'group', 'id', 'gesture'] as const) {
    if (r[k] === undefined) continue
    const v = text(r[k])
    if (v === null) return null
    out[k] = v
  }
  if (r.value !== undefined) {
    if (typeof r.value !== 'number' || !Number.isFinite(r.value)) return null
    out.value = r.value
  }
  if (r.index !== undefined) {
    if (typeof r.index !== 'number' || !Number.isInteger(r.index) || r.index < 0 || r.index > 1000) return null
    out.index = r.index
  }
  if (r.flag !== undefined) out.flag = r.flag === true
  return out
}
