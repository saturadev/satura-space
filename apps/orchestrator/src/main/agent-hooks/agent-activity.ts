import type { AgentActivity, AgentActivityItem, AgentTodo } from '@shared/api'
import type { AgentSignal } from './agent-events'
import { parseJsonObject, readString } from './agent-events'

interface PaneActivity {
  prompt: string
  turnAt: number
  stopAt: number
  outcome: AgentActivity['outcome']
  lastMessage: string
  active: Map<string, AgentActivityItem>
  recent: AgentActivityItem[]
  todos: AgentTodo[]
  wait: AgentActivity['wait']
  seq: number
}

const MAX_RECENT = 12
const panes = new Map<string, PaneActivity>()

function clip(s: string, n = 160): string {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > n ? one.slice(0, n - 1) + '…' : one
}

function str(input: unknown, key: string): string {
  if (!input || typeof input !== 'object') return ''
  const v = (input as Record<string, unknown>)[key]
  return typeof v === 'string' ? v : ''
}

function firstLine(s: string): string {
  return s.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('//')) ?? ''
}

export function describeTool(tool: string, input: unknown): { label: string; detail: string } {
  const desc = str(input, 'description')
  switch (tool) {
    case 'Bash':
      return { label: 'Running', detail: clip(desc || firstLine(str(input, 'command'))) }
    case 'Read':
      return { label: 'Reading', detail: str(input, 'file_path') }
    case 'Edit':
    case 'MultiEdit':
      return { label: 'Editing', detail: str(input, 'file_path') }
    case 'Write':
      return { label: 'Writing', detail: str(input, 'file_path') }
    case 'NotebookEdit':
      return { label: 'Editing', detail: str(input, 'notebook_path') }
    case 'Grep':
      return { label: 'Searching code', detail: clip(str(input, 'pattern') + (str(input, 'path') ? ` in ${str(input, 'path')}` : '')) }
    case 'Glob':
      return { label: 'Finding files', detail: clip(str(input, 'pattern')) }
    case 'WebFetch':
      return { label: 'Reading the web', detail: clip(str(input, 'url')) }
    case 'WebSearch':
      return { label: 'Searching the web', detail: clip(str(input, 'query')) }
    case 'Agent':
    case 'Task':
      return { label: 'Subagent', detail: clip([str(input, 'subagent_type'), desc].filter(Boolean).join(' · ')) }
    case 'TodoWrite':
      return { label: 'Updating the todo list', detail: '' }
    case 'TaskCreate':
      return { label: 'Adding a task', detail: clip(str(input, 'subject')) }
    case 'TaskUpdate':
      return { label: 'Updating a task', detail: clip(str(input, 'subject') || str(input, 'status')) }
    case 'AskUserQuestion': {
      const qs = (input as { questions?: { question?: string }[] } | null)?.questions
      return { label: 'Asking you', detail: clip(Array.isArray(qs) ? qs.map((q) => q?.question ?? '').filter(Boolean).join(' / ') : '') }
    }
    case 'ExitPlanMode':
      return { label: 'Plan ready for approval', detail: '' }
    case 'Skill':
      return { label: 'Using skill', detail: clip(str(input, 'skill')) }
    case 'REPL':
      return { label: 'Running a script', detail: clip(desc || firstLine(str(input, 'code'))) }
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool)
  if (mcp) {
    const code = str(input, 'code')
    return { label: `${mcp[1]} · ${mcp[2]}`, detail: clip(desc || (code ? firstLine(code) : '')) }
  }
  return { label: tool || 'Tool', detail: clip(desc) }
}

function pane(id: string): PaneActivity {
  let p = panes.get(id)
  if (!p) {
    p = { prompt: '', turnAt: 0, stopAt: 0, outcome: null, lastMessage: '', active: new Map(), recent: [], todos: [], wait: null, seq: 0 }
    panes.set(id, p)
  }
  return p
}

function readTodos(input: unknown): AgentTodo[] | null {
  const list = (input as { todos?: unknown } | null)?.todos
  if (!Array.isArray(list)) return null
  return list
    .map((t) => {
      const o = (t ?? {}) as Record<string, unknown>
      const status = o.status === 'in_progress' || o.status === 'completed' ? o.status : 'pending'
      const text = String((status === 'in_progress' ? o.activeForm || o.content : o.content) ?? '')
      return { text: clip(text, 120), status } as AgentTodo
    })
    .filter((t) => t.text)
}

export function noteActivity(id: string, signal: AgentSignal | null, payload: string, now = Date.now()): void {
  const obj = parseJsonObject(payload)
  if (!signal) return
  const p = pane(id)
  switch (signal.type) {
    case 'session':
      if (signal.reason === 'end') {
        p.active.clear()
        p.wait = null
      }
      return
    case 'prompt':
      p.prompt = clip(readString(obj, 'prompt'), 300)
      p.turnAt = now
      p.stopAt = 0
      p.outcome = null
      p.lastMessage = ''
      p.active.clear()
      p.wait = null
      return
    case 'tool': {
      if (signal.phase === 'start') {
        const { label, detail } = describeTool(signal.tool, signal.input)
        const key = signal.id || `${signal.tool}#${++p.seq}`
        const item: AgentActivityItem = { id: key, tool: signal.tool, label, detail, child: signal.child, at: now, end: null }
        p.active.set(key, item)
        p.recent.push(item)
        if (p.recent.length > MAX_RECENT) p.recent.shift()
        if (signal.tool === 'TodoWrite' && !signal.child) {
          const todos = readTodos(signal.input)
          if (todos) p.todos = todos
        }
        if (p.wait && signal.child === '' && p.wait.kind !== 'question') p.wait = null
      } else {
        let key = signal.id && p.active.has(signal.id) ? signal.id : ''
        if (!key) for (const [k, v] of p.active) if (v.tool === signal.tool && v.child === signal.child) key = k
        const item = key ? p.active.get(key) : undefined
        if (item) {
          item.end = now
          p.active.delete(key)
        }
        if (p.wait && p.wait.label && signal.child === '') p.wait = null
      }
      return
    }
    case 'wait': {
      const d = describeTool(signal.tool, signal.input)
      const label = signal.kind === 'question' ? 'Question for you' : signal.kind === 'permission' ? `Permission: ${d.label}` : 'Input needed'
      p.wait = { kind: signal.kind, label, detail: signal.kind === 'question' ? d.detail : signal.message ? clip(signal.message) : d.detail, since: now }
      return
    }
    case 'wait-end':
    case 'batch':
      p.wait = null
      return
    case 'stop':
      p.stopAt = now
      p.outcome = signal.interrupted ? 'interrupted' : signal.failed ? 'failed' : 'finished'
      p.lastMessage = clip(signal.message, 400)
      for (const item of p.active.values()) item.end = now
      p.active.clear()
      p.wait = null
      return
  }
}

export function forgetActivity(id: string): void {
  panes.delete(id)
}

export function activityOf(id: string, state: { state: AgentActivity['state']; since: number; title: string } | null): AgentActivity | null {
  const p = panes.get(id)
  if (!p && !state) return null
  const a = p ?? pane(id)
  return {
    state: state?.state ?? 'idle',
    since: state?.since ?? 0,
    title: state?.title ?? '',
    prompt: a.prompt,
    turnAt: a.turnAt,
    stopAt: a.stopAt,
    outcome: a.outcome,
    lastMessage: a.lastMessage,
    active: [...a.active.values()].sort((x, y) => x.at - y.at),
    recent: [...a.recent].reverse().slice(0, 8),
    todos: a.todos,
    wait: state?.state === 'waiting' ? a.wait : null
  }
}
