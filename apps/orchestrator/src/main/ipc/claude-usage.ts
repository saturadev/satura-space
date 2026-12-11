import { ipcMain } from 'electron'
import type { ClaudeUsageRemaining, RateLimitWindow } from '@shared/api'
import { fetchClaudeUsageRemaining } from '../claude-usage/fetch-remaining'
import { isDefaultClaudeAccount, parseStatusLineUsage } from '../claude-usage/statusline-usage'
import { createUsageCache, type UsageCache } from '../usage/usage-cache'
import { readUsageSnapshot, writeUsageSnapshot } from '../usage/usage-store'
import { isUsageHidden } from '../usage/usage-visibility'
import { readUsage, registerUsageReader } from '../usage/usage-hub'

const EMPTY: ClaudeUsageRemaining = {
  provider: 'claude',
  session: null,
  weekly: null,
  updatedAt: 0,
  error: null,
  status: 'unavailable'
}

const STATUSLINE_REPROBE_MS = 60_000

let cache: UsageCache | null = null
let shown: ClaudeUsageRemaining | null = null
let reprobe = false
let lastReprobeAt = 0

function claudeUsageCache(): UsageCache {
  cache ??= createUsageCache(fetchClaudeUsageRemaining, {
    seed: readUsageSnapshot('claude'),
    onSuccess: (usage) => writeUsageSnapshot('claude', usage)
  })
  return cache
}

function samePercent(a: RateLimitWindow | null | undefined, b: RateLimitWindow | null | undefined): boolean {
  return Math.round(a?.usedPercent ?? -1) === Math.round(b?.usedPercent ?? -1)
}

export function publishClaudeStatusLineUsage(payload: string, configDir: string): void {
  if (!isDefaultClaudeAccount(configDir) || isUsageHidden('claude')) return
  const live = parseStatusLineUsage(payload)
  if (!live) return
  if (shown && samePercent(live.session, shown.session) && samePercent(live.weekly, shown.weekly)) return
  const now = Date.now()
  if (now - lastReprobeAt < STATUSLINE_REPROBE_MS) return
  lastReprobeAt = now
  reprobe = true
  void readUsage('claude').catch(() => {})
}

export function registerClaudeUsageHandlers(): void {
  registerUsageReader('claude', async (force) => {
    if (isUsageHidden('claude')) return EMPTY
    const refetch = force || reprobe
    reprobe = false
    shown = await claudeUsageCache().get(refetch)
    return shown
  })
  ipcMain.handle(
    'claudeUsage:getRemaining',
    (_event, args?: { force?: boolean }): Promise<ClaudeUsageRemaining> => readUsage('claude', args?.force)
  )
}
