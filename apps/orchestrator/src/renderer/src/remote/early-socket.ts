import { mark } from './timing'

const ROUTE_KEY = 'satura-remote-route'
const IDLE_MS = 10_000

interface Early {
  ws: WebSocket
  relay: string
  queue: unknown[]
  timer: number
}

let early: Early | null = null

function routes(): Record<string, { relay?: unknown; at?: unknown }> {
  try {
    const all = JSON.parse(localStorage.getItem(ROUTE_KEY) ?? 'null') as Record<string, { relay?: unknown; at?: unknown }> | null
    return all && typeof all === 'object' ? all : {}
  } catch {
    return {}
  }
}

export function rememberRoute(host: string, relay: string): void {
  const all = routes()
  if (all[host]?.relay === relay) return
  all[host] = { relay, at: Date.now() }
  try {
    localStorage.setItem(ROUTE_KEY, JSON.stringify(all))
  } catch {
  }
}

export function openEarlySocket(): void {
  const host = /^\/h\/([a-z0-9]{6,32})\//.exec(location.pathname)?.[1]
  if (!host || /[#&]pair=/.test(location.hash)) return
  const relay = routes()[host]?.relay
  if (typeof relay !== 'string' || !/^wss?:\/\//.test(relay)) return
  try {
    const ws = new WebSocket(relay)
    ws.binaryType = 'arraybuffer'
    const e: Early = { ws, relay, queue: [], timer: 0 }
    ws.onmessage = (m) => e.queue.push(m.data)
    e.timer = window.setTimeout(() => {
      if (early !== e) return
      early = null
      ws.close()
    }, IDLE_MS)
    early = e
    mark('socket start')
  } catch {
  }
}

export function takeEarlySocket(relay: string): { ws: WebSocket; queue: unknown[] } | null {
  const e = early
  early = null
  if (!e) return null
  clearTimeout(e.timer)
  e.ws.onmessage = null
  if (e.relay === relay && e.ws.readyState <= WebSocket.OPEN) return { ws: e.ws, queue: e.queue }
  e.ws.close()
  return null
}
