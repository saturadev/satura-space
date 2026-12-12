import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { MainPlugin, PluginCtx } from '@satura/plugin'
import {
  FINDING_STATUSES,
  METRICS,
  OLD_AREAS,
  OLD_ROLES,
  LOG_KEPT,
  SCENE_CALLS,
  parseScene,
  SEVERITIES,
  STEP_ROLES,
  STEP_STATUSES,
  TASK_STATUSES,
  type Finding,
  type Metric,
  type FindingStatus,
  type Severity,
  type Step,
  type StepRole,
  type StepStatus,
  type Task,
  type TaskKind,
  type TaskRow,
  type TaskStatus
} from './shared'

const DIR = join('.sspace', 'complextask')
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/
const STEP_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/

type Obj = Record<string, unknown>

const str = (v: unknown, max = 4000): string => (typeof v === 'string' ? v.trim().slice(0, max) : v == null ? '' : String(v).trim().slice(0, max))
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => str(x, 400)).filter(Boolean) : typeof v === 'string' && v.trim() ? [v.trim()] : [])

function oneOf<T extends string>(what: string, v: unknown, allowed: readonly T[], fallback?: T): T {
  const s = str(v) as T
  if (!s && fallback) return fallback
  if (!allowed.includes(s)) throw new Error(`${what} is "${s}"; use one of ${allowed.join(', ')}.`)
  return s
}

function obj(v: unknown, what: string): Obj {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${what} must be an object.`)
  return v as Obj
}

function slug(title: string): string {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'task'
  return `${base}-${Date.now().toString(36).slice(-5)}`
}

export default function setup(p: MainPlugin): void {
  const queues = new Map<string, Promise<unknown>>()

  function root(ctx: PluginCtx): string {
    if (!ctx.projectRoot) throw new Error('There is no project. Run this from a terminal of a Satura Space project.')
    return ctx.projectRoot
  }

  const fileOf = (project: string, id: string): string => join(project, DIR, `${id}.json`)

  async function load(project: string, id: string): Promise<Task> {
    if (!ID.test(id)) throw new Error(`"${id}" is not a task id. complextask.list() shows the tasks.`)
    const text = await readFile(fileOf(project, id), 'utf8').catch(() => null)
    if (text === null) throw new Error(`There is no task ${id} in this project. complextask.list() shows the tasks.`)
    return migrate(JSON.parse(text) as Task)
  }

  function migrate(t: Task): Task {
    for (const s of t.steps ?? []) {
      const old = OLD_ROLES[s.role]
      if (!old) continue
      s.role = old.role
      if (old.metrics && !s.metrics?.length) s.metrics = old.metrics
    }
    for (const f of t.findings ?? []) {
      const legacy = f as Finding & { area?: string }
      if (!f.metric) f.metric = OLD_AREAS[legacy.area ?? ''] ?? 'code'
      delete legacy.area
    }
    return t
  }

  async function save(project: string, task: Task): Promise<void> {
    await mkdir(join(project, DIR), { recursive: true })
    const path = fileOf(project, task.id)
    const tmp = `${path}.${process.pid}.tmp`
    await writeFile(tmp, JSON.stringify(task, null, 2) + '\n')
    await rename(tmp, path)
  }

  function change<T>(project: string, id: string, fn: (task: Task) => T, touch = true): Promise<T> {
    const key = fileOf(project, id)
    const run = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const task = await load(project, id)
      const out = fn(task)
      if (touch) task.updatedAt = Date.now()
      if (task.log.length > LOG_KEPT) task.log = task.log.slice(-LOG_KEPT)
      await save(project, task)
      p.emit('update', { project, id })
      return out
    })
    queues.set(key, run)
    return run
  }

  function stepOf(task: Task, id: unknown): Step {
    const s = task.steps.find((x) => x.id === str(id))
    if (!s) throw new Error(`Task ${task.id} has no step "${str(id)}". Its steps: ${task.steps.map((x) => x.id).join(', ') || 'none yet'}.`)
    return s
  }

  function metricsOf(id: string, raw: unknown): Metric[] {
    const items = Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw]
    const out = items.map((m) => oneOf<Metric>(`Step ${id} metric`, m, METRICS))
    if (!out.length) throw new Error(`Critic step ${id} needs metrics: one or more of ${METRICS.join(', ')}.`)
    return [...new Set(out)]
  }

  function toStep(raw: unknown, index: number, taken: Set<string>): Step {
    const o = obj(raw, `Step ${index + 1}`)
    const id = str(o.id) || `s${index + 1}`
    if (!STEP_ID.test(id)) throw new Error(`Step id "${id}" may hold letters, digits, dot, dash and underscore.`)
    if (taken.has(id)) throw new Error(`Two steps have the id ${id}.`)
    taken.add(id)
    const title = str(o.title, 200)
    if (!title) throw new Error(`Step ${id} needs a title.`)
    const old = OLD_ROLES[String(o.role)]
    const role = oneOf<StepRole>(`Step ${id} role`, old?.role ?? o.role, STEP_ROLES)
    const metrics = role === 'critic' ? metricsOf(id, o.metrics ?? o.metric ?? old?.metrics) : []
    return {
      id,
      title,
      role,
      metrics,
      round: typeof o.round === 'number' && o.round > 0 ? Math.floor(o.round) : null,
      agent: str(o.agent, 120),
      owns: list(o.owns),
      after: o.after === undefined || o.after === null ? (index > 0 ? ['<prev>'] : []) : list(o.after),
      scratchpad: str(o.scratchpad, 120) || null,
      status: 'pending',
      note: '',
      startedAt: null,
      endedAt: null
    }
  }

  async function reportsOf(project: string, t: Task): Promise<string[]> {
    const dirs = new Set([`.sspace/reports/complextask-${t.id}`])
    if (t.plan) dirs.add(t.plan.replace(/\\/g, '/').replace(/\/[^/]*$/, ''))
    const out = new Set<string>()
    for (const dir of dirs) {
      const names = await readdir(join(project, dir), { recursive: true }).catch(() => [] as string[])
      for (const n of names) {
        const rel = `${dir}/${String(n).replace(/\\/g, '/')}`
        if (/(^|[/.])report\.tsx$/i.test(rel) && !/(^|[/.])plan\.report\.tsx$/i.test(rel)) out.add(rel)
      }
    }
    return [...out].sort((a, b) => (/\/report\.tsx$/.test(a) ? -1 : /\/report\.tsx$/.test(b) ? 1 : a.localeCompare(b)))
  }

  async function row(project: string, t: Task): Promise<TaskRow> {
    return {
      id: t.id,
      title: t.title,
      kind: t.kind,
      status: t.status,
      createdAt: t.createdAt ?? t.updatedAt,
      updatedAt: t.updatedAt,
      steps: t.steps.length,
      done: t.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length,
      running: t.steps.find((s) => s.status === 'running')?.id ?? null,
      open: t.findings.filter((f) => f.status === 'open' || f.status === 'regressed').length,
      fixing: t.findings.filter((f) => f.status === 'routed').length,
      owner: t.owner ?? null,
      session: t.session ?? null,
      plan: t.plan ?? null,
      reports: await reportsOf(project, t),
      archivedAt: t.archivedAt ?? null
    }
  }

  async function all(project: string): Promise<Task[]> {
    const names = await readdir(join(project, DIR)).catch(() => [] as string[])
    const tasks = await Promise.all(
      names
        .filter((n) => n.endsWith('.json'))
        .map((n) => readFile(join(project, DIR, n), 'utf8').then((t) => migrate(JSON.parse(t) as Task)).catch(() => null))
    )
    return tasks.filter((t): t is Task => !!t && typeof t.id === 'string').sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async function create(ctx: PluginCtx, raw: unknown): Promise<string> {
    const project = root(ctx)
    const o = obj(raw, 'create() takes { title, kind, brief }')
    const title = str(o.title, 200)
    if (!title) throw new Error('create() needs a title.')
    const now = Date.now()
    const task: Task = {
      id: slug(title),
      title,
      kind: oneOf<TaskKind>('kind', o.kind, ['gameplay', 'other'], 'gameplay'),
      brief: str(o.brief, 20000),
      status: 'interview',
      owner: ctx.paneKey || null,
      session: null,
      plan: null,
      summary: '',
      createdAt: now,
      updatedAt: now,
      steps: [],
      findings: [],
      log: []
    }
    await save(project, task)
    p.emit('update', { project, id: task.id })
    ctx.log(`created ${task.id}`)
    return task.id
  }

  function plan(ctx: PluginCtx, id: string, raw: unknown): Promise<string> {
    const o = obj(raw, 'plan() takes { steps, report?, brief? }')
    if (!Array.isArray(o.steps) || !o.steps.length) throw new Error('plan() needs steps: [{ id?, title, role, agent?, owns?, after?, scratchpad? }, ...].')
    const taken = new Set<string>()
    const steps = o.steps.map((s, i) => toStep(s, i, taken))
    steps.forEach((s, i) => {
      s.after = s.after.map((a) => (a === '<prev>' ? steps[i - 1].id : a))
      for (const a of s.after) {
        const at = steps.findIndex((x) => x.id === a)
        if (at < 0) throw new Error(`Step ${s.id} runs after "${a}", which is not a step.`)
        if (at >= i) throw new Error(`Step ${s.id} runs after ${a}, which comes later in the list. List steps in the order they can start.`)
      }
    })
    return change(root(ctx), str(id), (task) => {
      const old = new Map(task.steps.map((s) => [s.id, s] as const))
      let kept = 0
      for (const s of steps) {
        const was = old.get(s.id)
        if (!was) continue
        kept++
        s.status = was.status
        s.note = was.note
        s.startedAt = was.startedAt
        s.endedAt = was.endedAt
        s.pct = was.pct ?? null
      }
      task.steps = steps
      dropRoutes(task)
      if (o.report !== undefined) task.plan = str(o.report, 400) || null
      if (o.brief !== undefined) task.brief = str(o.brief, 20000)
      settleStatus(task)
      return `ok, ${steps.length} steps`
    })
  }

  function dropRoutes(task: Task): void {
    const ids = new Set(task.steps.map((s) => s.id))
    for (const f of task.findings) {
      if (!f.fixStep || ids.has(f.fixStep)) continue
      f.fixStep = null
      if (f.status === 'routed') f.status = 'open'
    }
  }

  function settleStatus(task: Task): void {
    const started = task.steps.some((s) => s.status !== 'pending')
    const finished = task.steps.length > 0 && task.steps.every((s) => s.status === 'done' || s.status === 'skipped')
    if (!started) task.status = 'planning'
    else if (finished) task.status = 'done'
    else if (task.status === 'done' || task.status === 'planning' || task.status === 'interview') task.status = 'running'
  }

  function editStep(ctx: PluginCtx, id: string, stepId: unknown, raw: unknown): Promise<string> {
    const patch = obj(raw, 'editStep() takes the fields to change: { id?, title?, role?, metrics?, round?, agent?, owns?, after?, scratchpad?, note? }')
    return change(root(ctx), str(id), (task) => {
      const was = stepOf(task, stepId)
      const at = task.steps.indexOf(was)
      const taken = new Set(task.steps.filter((s) => s !== was).map((s) => s.id))
      const next = toStep({ ...was, ...patch, id: str(patch.id) || was.id, after: patch.after ?? was.after }, at, taken)
      for (const a of next.after) {
        const ai = task.steps.findIndex((x) => x.id === a)
        if (ai < 0 || a === was.id) throw new Error(`Step ${next.id} runs after "${a}", which is not another step.`)
        if (ai > at) throw new Error(`Step ${next.id} runs after ${a}, which comes later in the list. Call plan() with the whole list in the new order.`)
      }
      next.status = was.status
      next.note = patch.note !== undefined ? str(patch.note, 2000) : was.note
      next.startedAt = was.startedAt
      next.endedAt = was.endedAt
      next.pct = was.pct ?? null
      task.steps[at] = next
      if (next.id !== was.id) {
        for (const s of task.steps) s.after = s.after.map((a) => (a === was.id ? next.id : a))
        for (const f of task.findings) {
          if (f.step === was.id) f.step = next.id
          if (f.fixStep === was.id) f.fixStep = next.id
        }
        for (const l of task.log) if (l.step === was.id) l.step = next.id
      }
      return 'ok'
    })
  }

  function removeStep(ctx: PluginCtx, id: string, stepId: unknown): Promise<string> {
    return change(root(ctx), str(id), (task) => {
      const gone = stepOf(task, stepId)
      task.steps = task.steps.filter((s) => s !== gone)
      for (const s of task.steps) if (s.after.includes(gone.id)) s.after = [...new Set(s.after.flatMap((a) => (a === gone.id ? gone.after : [a])))]
      dropRoutes(task)
      settleStatus(task)
      return 'ok'
    })
  }

  function addStep(ctx: PluginCtx, id: string, raw: unknown): Promise<string> {
    return change(root(ctx), str(id), (task) => {
      const taken = new Set(task.steps.map((s) => s.id))
      const o = obj(raw, 'addStep() takes { title, role, ... }')
      const s = toStep({ ...o, id: str(o.id) || `s${task.steps.length + 1}` }, task.steps.length, taken)
      const before = str(o.before)
      const at = before ? task.steps.findIndex((x) => x.id === before) : -1
      if (before && at < 0) throw new Error(`There is no step "${before}" to put ${s.id} before.`)
      const explicit = o.after !== undefined && o.after !== null
      if (!explicit) s.after = at >= 0 ? [...task.steps[at].after] : task.steps.length ? [task.steps[task.steps.length - 1].id] : []
      const earlier = new Set((at >= 0 ? task.steps.slice(0, at) : task.steps).map((x) => x.id))
      for (const a of s.after) if (!earlier.has(a)) throw new Error(`Step ${s.id} runs after "${a}", which is not a step before it.`)
      if (at >= 0) {
        task.steps.splice(at, 0, s)
        task.steps[at + 1].after = [s.id]
      } else task.steps.push(s)
      return s.id
    })
  }

  function setStatus(ctx: PluginCtx, id: string, status: unknown, summary?: unknown): Promise<string> {
    const next = oneOf<TaskStatus>('status', status, TASK_STATUSES)
    return change(root(ctx), str(id), (task) => {
      task.status = next
      if (summary !== undefined) task.summary = str(summary, 4000)
      return 'ok'
    })
  }

  function step(ctx: PluginCtx, id: string, stepId: unknown, status: unknown, note?: unknown): Promise<string> {
    const next = oneOf<StepStatus>('step status', status, STEP_STATUSES)
    return change(root(ctx), str(id), (task) => {
      const s = stepOf(task, stepId)
      const now = Date.now()
      if (next === 'running' && s.status !== 'running') {
        if (s.status !== 'pending' || !s.startedAt) s.startedAt = now
        if (s.status !== 'pending') s.pct = null
        s.endedAt = null
        if (task.status === 'planning' || task.status === 'interview' || task.status === 'paused') task.status = 'running'
      } else if (next !== 'pending' && next !== 'blocked') s.endedAt = now
      s.status = next
      if (note !== undefined && str(note)) s.note = str(note, 2000)
      if (task.status === 'running' && task.steps.every((x) => x.status === 'done' || x.status === 'skipped')) task.status = 'done'
      return 'ok'
    })
  }

  function finding(ctx: PluginCtx, id: string, raw: unknown): Promise<string> {
    const o = obj(raw, 'finding() takes { step, metric, severity, title, evidence?, target?, files? }')
    return change(root(ctx), str(id), (task) => {
      const s = stepOf(task, o.step)
      const title = str(o.title, 300)
      if (!title) throw new Error('A finding needs a title.')
      const f: Finding = {
        id: `F${task.findings.length + 1}`,
        step: s.id,
        metric: oneOf<Metric>('metric', o.metric ?? OLD_AREAS[String(o.area)] ?? s.metrics?.[0], METRICS),
        severity: oneOf<Severity>('severity', o.severity, SEVERITIES),
        title,
        evidence: str(o.evidence, 1000),
        target: str(o.target, 400),
        files: list(o.files),
        status: 'open',
        fixStep: null,
        note: '',
        at: Date.now()
      }
      task.findings.push(f)
      return f.id
    })
  }

  function resolve(ctx: PluginCtx, id: string, findingId: unknown, status: unknown, extra?: unknown): Promise<string> {
    const next = oneOf<FindingStatus>('finding status', status, FINDING_STATUSES)
    const o = extra && typeof extra === 'object' && !Array.isArray(extra) ? (extra as Obj) : { note: extra }
    return change(root(ctx), str(id), (task) => {
      const f = task.findings.find((x) => x.id === str(findingId))
      if (!f) throw new Error(`Task ${task.id} has no finding "${str(findingId)}".`)
      f.status = next
      if (o.fixStep !== undefined) f.fixStep = stepOf(task, o.fixStep).id
      if (o.note !== undefined && str(o.note)) f.note = str(o.note, 1000)
      return 'ok'
    })
  }

  function log(ctx: PluginCtx, id: string, text: unknown, stepId?: unknown, pct?: unknown): Promise<string> {
    const t = str(text, 500)
    if (!t) throw new Error('log() needs text.')
    const n = pct === undefined || pct === null || pct === '' ? null : Number(pct)
    if (n !== null && !Number.isFinite(n)) throw new Error(`log() percent is "${str(pct)}"; pass a number from 0 to 100.`)
    const p = n === null ? null : Math.max(0, Math.min(100, Math.round(n)))
    return change(root(ctx), str(id), (task) => {
      const s = stepId === undefined || stepId === null || stepId === '' ? null : stepOf(task, stepId)
      task.log.push({ at: Date.now(), step: s?.id ?? null, text: t, ...(s && p !== null ? { pct: p } : {}) })
      if (s && p !== null) s.pct = p
      return 'ok'
    })
  }

  async function get(ctx: PluginCtx, id?: unknown): Promise<Task> {
    const project = root(ctx)
    if (str(id)) return load(project, str(id))
    const latest = (await all(project))[0]
    if (!latest) throw new Error('There are no complex tasks in this project yet. complextask.create({ title, kind, brief }) starts one.')
    return latest
  }

  function show(ctx: PluginCtx, id: string, raw: unknown): Promise<string> {
    const o = obj(raw, 'show() takes { title, options: [{ label, scene }] } or { title, html }')
    const title = str(o.title, 200)
    if (Array.isArray(o.options)) {
      if (o.options.length < 2 || o.options.length > 4) throw new Error('show() takes two to four options, one card per questionnaire option.')
      const options = o.options.map((x, i) => {
        const op = obj(x, `show() option ${i + 1} is { label, scene }`)
        const label = str(op.label, 120)
        if (!label) throw new Error(`show() option ${i + 1} needs the label of its questionnaire option.`)
        const scene = typeof op.scene === 'string' ? op.scene : ''
        if (scene.length > 6000) throw new Error(`show() option "${label}": the scene is over 6000 characters. Draw it with a few kit calls.`)
        try {
          parseScene(scene)
        } catch (e) {
          throw new Error(`show() option "${label}": ${(e as Error).message}. A scene is kit calls only: ${SCENE_CALLS.join(', ')}.`)
        }
        return { label, scene }
      })
      const view = o.view && typeof o.view === 'object' ? (Object.fromEntries(Object.entries(o.view as Obj).filter(([, n]) => typeof n === 'number' && Number.isFinite(n))) as Record<string, number>) : null
      return change(root(ctx), str(id), (task) => {
        task.visual = { title, html: '', options, view, at: Date.now() }
        return 'ok'
      })
    }
    const html = typeof o.html === 'string' ? o.html : ''
    if (!html.trim()) throw new Error('show() needs options: [{ label, scene }] (or html: one self-contained HTML block for real assets, images by project path).')
    if (html.length > 2_000_000) throw new Error('show() html is over 2 MB. Reference images by project path instead of inlining them.')
    return change(root(ctx), str(id), (task) => {
      task.visual = { title, html, at: Date.now() }
      return 'ok'
    })
  }

  function hide(ctx: PluginCtx, id: string, picked?: unknown): Promise<string> {
    return change(root(ctx), str(id), (task) => {
      const label = str(picked, 120).toLowerCase()
      const hit = label ? task.visual?.options?.find((x) => x.label.toLowerCase() === label) : undefined
      if (task.visual && hit) {
        task.visual.picked = hit.label
        task.visual.until = Date.now() + 1800
      } else task.visual = null
      return 'ok'
    }, false)
  }

  function archive(ctx: PluginCtx, id: string, on: unknown = true): Promise<string> {
    return change(root(ctx), str(id), (task) => {
      task.archivedAt = on === false ? null : Date.now()
      return 'ok'
    }, false)
  }

  async function remove(ctx: PluginCtx, id: string): Promise<string> {
    const project = root(ctx)
    const key = fileOf(project, str(id))
    await load(project, str(id))
    await (queues.get(key) ?? Promise.resolve()).catch(() => {})
    await rm(key, { force: true })
    queues.delete(key)
    p.emit('update', { project, id: str(id) })
    return 'ok'
  }

  p.exec('create', create)
  p.exec('archive', archive)
  p.exec('unarchive', (ctx, id) => archive(ctx, id, false))
  p.exec('remove', remove)
  p.exec('show', show)
  p.exec('hide', hide)
  p.exec('plan', plan)
  p.exec('addStep', addStep)
  p.exec('editStep', editStep)
  p.exec('removeStep', removeStep)
  p.exec('start', (ctx, id) => setStatus(ctx, id, 'running'))
  p.exec('pause', (ctx, id, why) => setStatus(ctx, id, 'paused', why))
  p.exec('finish', (ctx, id, summary) => setStatus(ctx, id, 'done', summary))
  p.exec('fail', (ctx, id, summary) => setStatus(ctx, id, 'failed', summary))
  p.exec('step', step)
  p.exec('finding', finding)
  p.exec('resolve', resolve)
  p.exec('log', log)
  p.exec('get', get)
  p.exec('list', async (ctx) => Promise.all((await all(root(ctx))).map((t) => row(root(ctx), t))))

  p.handle({
    name: 'list',
    description: 'Lists the complex tasks of the project, newest change first: id, title, kind, status, step counts, the running step and the open findings.',
    params: {},
    run: async (_params, ctx) => Promise.all((await all(root(ctx))).map((t) => row(root(ctx), t)))
  })
  p.handle({
    name: 'get',
    description: 'Returns one complex task with its steps, findings and log. id empty means the task changed last.',
    params: { id: '' },
    run: (params, ctx) => get(ctx, params.id)
  })
  p.handle({
    name: 'pin',
    description: 'The task a detached status tab shows, kept in the project so every window and the phone agree. With task set, pins tab to it; without, returns the pinned task id or null.',
    params: { tab: '', task: '' },
    run: (params, ctx) => {
      const next = pinQueue.then(() => pinNow(params, ctx))
      pinQueue = next.catch(() => {})
      return next
    }
  })
  let pinQueue: Promise<unknown> = Promise.resolve()
  async function pinNow(params: Record<string, unknown>, ctx: PluginCtx): Promise<string | null> {
    const file = join(root(ctx), '.sspace', 'complextask-pins.json')
    const pins = await readFile(file, 'utf8').then((t) => JSON.parse(t) as Record<string, string>).catch(() => ({}) as Record<string, string>)
    const tab = str(params.tab, 80)
    const task = str(params.task, 80)
    if (!tab) throw new Error('pin needs tab.')
    if (!task) return pins[tab] ?? null
    if (!ID.test(task)) throw new Error(`No task id "${task}".`)
    if (pins[tab] === task) return 'ok'
    pins[tab] = task
    const keys = Object.keys(pins)
    for (const k of keys.slice(0, Math.max(0, keys.length - 200))) delete pins[k]
    await mkdir(join(root(ctx), '.sspace'), { recursive: true })
    await writeFile(`${file}.tmp`, JSON.stringify(pins, null, 2))
    await rename(`${file}.tmp`, file)
    return 'ok'
  }
  p.handle({
    name: 'resume',
    description: 'Asks the window that has the project open to resume Claude session session in a new agent tab, as Resume agent in the Complex Task Manager does. The phone uses it, since it has no window of its own.',
    params: { session: '' },
    run: async (params, ctx) => {
      const session = String(params.session ?? '')
      if (!/^[\w-]{8,}$/.test(session)) throw new Error(`No session "${session}".`)
      p.emit('resume', { project: root(ctx), session })
      return 'ok'
    }
  })
  p.handle({
    name: 'archive',
    description: 'Archives task id (on: false brings it back). Archived tasks leave the main list of the Complex Task Manager and wait in its Archive section; nothing is deleted.',
    params: { id: '', on: true },
    run: (params, ctx) => archive(ctx, String(params.id ?? ''), params.on !== false)
  })
  p.handle({
    name: 'bind',
    description: 'Binds tasks to an agent: every task owned by owner (a pane id) or by session (a Claude session id) gets this owner and session; ids (comma-separated) limits it to those tasks. Called by the tab of a live agent when it is opened or resumed, never for a task another live agent owns. Returns the number of tasks changed.',
    params: { owner: '', session: '', ids: '' },
    run: async (params, ctx) => {
      const owner = String(params.owner ?? '')
      const session = String(params.session ?? '')
      const only = new Set(String(params.ids ?? '').split(',').filter(Boolean))
      if (!owner) return 0
      const project = root(ctx)
      const hits = (await all(project)).filter((t) => (!only.size || only.has(t.id)) && (t.owner === owner || (!!session && t.session === session))).filter((t) => t.owner !== owner || (!!session && t.session !== session))
      for (const t of hits) {
        await change(project, t.id, (task) => {
          task.owner = owner
          if (session) task.session = session
        }, false)
      }
      return hits.length
    }
  })
}
