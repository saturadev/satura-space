import { projectPluginOfKey } from '@shared/project-plugins'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useAppStore } from '../store'
import { pluginPanel } from '.'
import { ProjectPluginPanel } from './project'

export function PluginTab({ tabId, projectPath, plugin, focused }: { tabId: string; projectPath: string; plugin: string | null; focused: boolean }) {
  const zoom = useAppStore((s) => s.settings?.reportZoom ?? 1)
  const own = projectPluginOfKey(plugin)
  if (own) return <ProjectPluginPanel key={own} tabId={tabId} projectPath={projectPath} name={own} />
  const found = pluginPanel(plugin)
  const Panel = found?.component
  if (!found || !Panel) return <div className="flex h-full items-center justify-center text-sm text-zinc-500">This panel's plugin is not in this build.</div>
  return (
    <div className="relative h-full w-full" data-plugin-panel={found.plugin} data-plugin-title={found.title} data-plugin-settled="">
      <Zoomed zoom={zoom}>
        <Panel projectPath={projectPath} tabId={tabId} focused={focused} />
      </Zoomed>
    </div>
  )
}

function Zoomed({ zoom, children }: { zoom: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  useEffect(() => {
    const host = ref.current
    if (!host) return
    const ro = new ResizeObserver(() => setSize({ w: host.clientWidth, h: host.clientHeight }))
    ro.observe(host)
    return () => ro.disconnect()
  }, [])
  const style = zoom !== 1 && size ? { zoom, width: size.w / zoom, height: size.h / zoom } : { width: '100%', height: '100%' }
  return (
    <div ref={ref} className="absolute inset-0 overflow-hidden">
      <div style={style} data-plugin-zoom>
        {children}
      </div>
    </div>
  )
}
