import { useEffect, useState } from 'react'
import { DEFAULT_STREAM_RES } from '@shared/unity/stream-size'
import { useWorldStore } from './world-store'
import { primaryWorldId } from './instance-ids'

const known = new Map<string, string>()

export function useSelectedStreamRes(projectPath: string, worldId?: string): string {
  const live = useWorldStore((s) => {
    const desired = s.worlds[projectPath]?.desired.instances
    return ((worldId ? desired?.[worldId] : undefined) ?? desired?.[primaryWorldId(projectPath)])?.streamRes
  })
  const [stored, setStored] = useState(() => known.get(projectPath))
  useEffect(() => {
    if (!projectPath) return
    if (live) {
      known.set(projectPath, live)
      return
    }
    let alive = true
    void window.api.unity.getStreamRes(projectPath).then(
      (res) => {
        known.set(projectPath, res)
        if (alive) setStored(res)
      },
      () => undefined
    )
    return () => {
      alive = false
    }
  }, [projectPath, live])
  return live ?? known.get(projectPath) ?? stored ?? DEFAULT_STREAM_RES
}
