import { ipcMain } from 'electron'
import type { AgentId } from '@shared/types'
import { detectInstalledAgents } from '../agents/agent-path-detection'
import { trustFolderForAgents } from '../agent-trust'

export function registerAgentHandlers(): void {
  ipcMain.handle('agents:detect', (): AgentId[] => detectInstalledAgents())
  ipcMain.handle('agents:trust', (_e, folder: unknown, agentIds: unknown): void => {
    if (typeof folder !== 'string' || !Array.isArray(agentIds)) return
    trustFolderForAgents(folder, agentIds.filter((id): id is AgentId => typeof id === 'string'))
  })
}
