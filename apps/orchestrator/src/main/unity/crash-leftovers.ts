import { readdirSync } from 'node:fs'
import { join } from 'node:path'

function names(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

export function crashLeftovers(projectPath: string): string {
  const found: string[] = []
  if (names(join(projectPath, 'Assets', '_Recovery')).some((f) => !f.endsWith('.meta'))) found.push('Assets/_Recovery')
  const dumps = names(projectPath).filter((f) => /^mono_crash\..+\.(json|blob)$/.test(f))
  if (dumps.length === 1) found.push(dumps[0])
  else if (dumps.length > 1) found.push(`${dumps.length} mono_crash.* files`)
  if (!found.length) return ''
  return `An earlier editor crash left ${found.join(' and ')} in the project. They are crash leftovers, not project files: keep them out of commits, and ask the user before deleting a recovered scene.`
}
