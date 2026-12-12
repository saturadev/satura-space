import { app } from 'electron'
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto'
import { chmodSync, linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { openText, sealText } from './host-seal'
import { isMacKey, newMacKey, type MacE2eKey } from './e2e-host'
import type { StoredPush } from './phone-push'
import type { RemotePlace } from '@shared/remote-protocol'

export interface PairedPhone {
  phoneId: string
  pub?: string
  pairedAt: number
  ua?: string
  device?: string
  pairedEmail?: string
  pairedFrom?: RemotePlace
  email?: string
  lastSeenAt?: number
  lastFrom?: RemotePlace
}

export interface HostKey {
  x: string
  d: string
}

export interface MachineApp {
  name: string
  seenAt: number
  relay: string | null
  push?: Record<string, StoredPush>
}

export interface MachineFile {
  seed: string
  e2e: MacE2eKey
  phones: PairedPhone[]
  enabled?: boolean
  adopted?: { app: string; key: HostKey }
  apps: Record<string, MachineApp>
}

const HOST_ID_LENGTH = 16
const APP_KEPT_MS = 30 * 86_400_000
const ED25519_PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex')
const WATCH_SETTLE_MS = 150

const derived = new Map<string, HostKey>()
let lastRaw: string | null = null
let watcher: FSWatcher | null = null
const settling = new Map<string, NodeJS.Timeout>()

export function machineDir(): string {
  const dev = app.isPackaged ? '' : process.env.SATURA_REMOTE_MACHINE_DIR?.trim()
  return dev || join(homedir(), '.satura', 'remote')
}

export function hostFilePath(): string {
  return join(machineDir(), 'host.json')
}

function relayFilePath(): string {
  return join(machineDir(), 'relay.json')
}

export function thisApp(): string {
  return basename(app.getPath('userData'))
}

export function hostIdForKey(x: string): string {
  return createHash('sha256').update(Buffer.from(x, 'base64url')).digest('hex').slice(0, HOST_ID_LENGTH)
}

export function newHostKey(): HostKey {
  const jwk = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' })
  return { x: String(jwk.x), d: String(jwk.d) }
}

export function isHostKey(k: unknown): k is HostKey {
  const key = k as Partial<HostKey> | null
  return typeof key?.x === 'string' && typeof key.d === 'string' && key.x.length === 43 && key.d.length === 43
}

function newSeed(): string {
  return randomBytes(32).toString('base64url')
}

function appKey(seed: string, name: string): HostKey {
  const id = `${seed}\0${name}`
  const known = derived.get(id)
  if (known) return known
  const d = Buffer.from(hkdfSync('sha256', Buffer.from(seed, 'base64url'), 'satura-remote-app', name, 32))
  const jwk = createPublicKey(createPrivateKey({ key: Buffer.concat([ED25519_PKCS8, d]), format: 'der', type: 'pkcs8' })).export({ format: 'jwk' })
  const key = { x: String(jwk.x), d: d.toString('base64url') }
  derived.set(id, key)
  return key
}

export function keyOfApp(f: MachineFile, name: string): HostKey {
  return f.adopted?.app === name ? f.adopted.key : appKey(f.seed, name)
}

export function hostIdOfApp(f: MachineFile, name: string): string {
  return hostIdForKey(keyOfApp(f, name).x)
}

function cleanApps(raw: unknown): Record<string, MachineApp> {
  const out: Record<string, MachineApp> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [name, v] of Object.entries(raw as Record<string, Partial<MachineApp>>)) {
    if (!v || typeof v !== 'object' || !name || name.length > 120) continue
    out[name] = { name: typeof v.name === 'string' ? v.name.slice(0, 120) : '', seenAt: Number(v.seenAt) || 0, relay: typeof v.relay === 'string' ? v.relay : null, ...(v.push && typeof v.push === 'object' ? { push: v.push } : {}) }
  }
  return out
}

function parse(text: string | null): MachineFile | null {
  if (!text) return null
  try {
    const raw = JSON.parse(openText(String((JSON.parse(text) as { sealed?: unknown }).sealed))) as Partial<MachineFile>
    if (typeof raw.seed !== 'string' || Buffer.from(raw.seed, 'base64url').length !== 32 || !isMacKey(raw.e2e)) return null
    const adopted = raw.adopted && typeof raw.adopted.app === 'string' && isHostKey(raw.adopted.key) ? { app: raw.adopted.app, key: raw.adopted.key } : null
    return {
      seed: raw.seed,
      e2e: raw.e2e,
      phones: Array.isArray(raw.phones) ? raw.phones.filter((p) => typeof p?.phoneId === 'string') : [],
      ...(typeof raw.enabled === 'boolean' ? { enabled: raw.enabled } : {}),
      ...(adopted ? { adopted } : {}),
      apps: cleanApps(raw.apps)
    }
  } catch {
    return null
  }
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function sealed(f: MachineFile): string {
  return JSON.stringify({ sealed: sealText(JSON.stringify(f)) })
}

function tempPath(path: string): string {
  return `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
}

function writeAtomic(path: string, text: string): void {
  mkdirSync(machineDir(), { recursive: true, mode: 0o700 })
  const tmp = tempPath(path)
  writeFileSync(tmp, text, { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, path)
}

function createOnce(path: string, text: string): boolean {
  mkdirSync(machineDir(), { recursive: true, mode: 0o700 })
  const tmp = tempPath(path)
  writeFileSync(tmp, text, { mode: 0o600 })
  try {
    linkSync(tmp, path)
    return true
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw e
  } finally {
    try {
      unlinkSync(tmp)
    } catch {
    }
  }
}

function legacyFile(path: string): MachineFile | null {
  try {
    const raw = JSON.parse(openText(String((JSON.parse(readFileSync(path, 'utf8')) as { sealed?: unknown }).sealed))) as { hostId?: unknown; key?: unknown; e2e?: unknown; phones?: unknown; enabled?: unknown }
    if (!isHostKey(raw.key) || raw.hostId !== hostIdForKey(raw.key.x) || !isMacKey(raw.e2e)) return null
    const phones = (Array.isArray(raw.phones) ? raw.phones : []) as (PairedPhone & { push?: StoredPush })[]
    const push: Record<string, StoredPush> = {}
    for (const p of phones) {
      if (p.push) push[p.phoneId] = p.push
      delete p.push
    }
    return {
      seed: newSeed(),
      e2e: raw.e2e,
      phones,
      ...(typeof raw.enabled === 'boolean' ? { enabled: raw.enabled } : {}),
      adopted: { app: thisApp(), key: raw.key },
      apps: { [thisApp()]: { name: '', seenAt: 0, relay: null, ...(Object.keys(push).length ? { push } : {}) } }
    }
  } catch {
    return null
  }
}

export function loadMachine(legacyPath: string, log: (line: string) => void): MachineFile {
  const path = hostFilePath()
  const text = readText(path)
  const known = parse(text)
  if (known) {
    lastRaw = text
    return known
  }
  if (text === null) {
    const adopted = legacyFile(legacyPath)
    const fresh = adopted ?? { seed: newSeed(), e2e: newMacKey(), phones: [], apps: {} }
    const out = sealed(fresh)
    if (createOnce(path, out)) {
      lastRaw = out
      log(adopted ? `moved this app's Satura Remote keys and ${adopted.phones.length} paired phone(s) from ${legacyPath} to ${path}, shared by every Satura on this computer` : `made this computer's Satura Remote keys in ${path}, shared by every Satura on this computer`)
      return fresh
    }
    const raced = readText(path)
    const other = parse(raced)
    if (other) {
      lastRaw = raced
      return other
    }
  }
  const fresh: MachineFile = { seed: newSeed(), e2e: newMacKey(), phones: [], apps: {} }
  lastRaw = sealed(fresh)
  writeAtomic(path, lastRaw)
  log(`made new Satura Remote keys for this computer: ${path} could not be opened`)
  return fresh
}

function prune(f: MachineFile, now: number): void {
  const me = thisApp()
  const phones = new Set(f.phones.map((p) => p.phoneId))
  for (const [name, a] of Object.entries(f.apps)) {
    if (name !== me && now - a.seenAt > APP_KEPT_MS) {
      delete f.apps[name]
      continue
    }
    if (!a.push) continue
    for (const id of Object.keys(a.push)) if (!phones.has(id)) delete a.push[id]
    if (!Object.keys(a.push).length) delete a.push
  }
}

export function renewKeys(f: MachineFile): void {
  if (f.enabled === undefined) f.enabled = f.phones.length > 0
  f.seed = newSeed()
  f.e2e = newMacKey()
  f.phones = []
  delete f.adopted
  for (const a of Object.values(f.apps)) delete a.push
}

export function updateMachine(current: MachineFile, change: (f: MachineFile) => void): MachineFile {
  const text = readText(hostFilePath())
  const f = parse(text) ?? current
  change(f)
  prune(f, Date.now())
  const out = sealed(f)
  writeAtomic(hostFilePath(), out)
  lastRaw = out
  return f
}

export function rereadMachine(): MachineFile | null {
  const text = readText(hostFilePath())
  if (text === null || text === lastRaw) return null
  const f = parse(text)
  if (f) lastRaw = text
  return f
}

export function relaySetting(): string {
  try {
    const raw = JSON.parse(readFileSync(relayFilePath(), 'utf8')) as { relay?: unknown }
    return typeof raw.relay === 'string' ? raw.relay.trim() : ''
  } catch {
    return ''
  }
}

export function saveRelaySetting(url: string): void {
  writeAtomic(relayFilePath(), `${JSON.stringify({ relay: url }, null, 2)}\n`)
}

export function normalizeRelay(input: string): { url: string } | { error: string } {
  let text = String(input ?? '').trim()
  if (!text) return { url: '' }
  if (text.length > 400) return { error: 'That relay address is too long.' }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `wss://${text}`
  let u: URL
  try {
    u = new URL(text)
  } catch {
    return { error: "That isn't a relay address. It looks like wss://relay.example.com/ws." }
  }
  if (u.protocol === 'https:') u.protocol = 'wss:'
  else if (u.protocol === 'http:') u.protocol = 'ws:'
  if (!/^wss?:$/.test(u.protocol)) return { error: 'A relay address starts with wss:// (or ws:// on your own network).' }
  if (u.username || u.password || u.search || u.hash) return { error: 'A relay address has no user name, query or #fragment.' }
  if (u.pathname === '/') u.pathname = '/ws'
  return { url: u.href }
}

export function watchMachine(onHost: () => void, onRelay: () => void, log: (line: string) => void): void {
  if (watcher) return
  try {
    mkdirSync(machineDir(), { recursive: true, mode: 0o700 })
    watcher = watch(machineDir(), (_event, name) => {
      const file = String(name ?? '')
      const run = file === 'host.json' ? onHost : file === 'relay.json' ? onRelay : null
      if (!run) return
      clearTimeout(settling.get(file))
      settling.set(
        file,
        setTimeout(() => {
          settling.delete(file)
          run()
        }, WATCH_SETTLE_MS)
      )
    })
    watcher.unref()
  } catch (e) {
    log(`could not watch ${machineDir()}: ${(e as Error).message}`)
  }
}
