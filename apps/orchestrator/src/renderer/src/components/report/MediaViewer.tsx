import { useState, type ReactElement } from 'react'
import { FramePlayer } from './FramePlayer'
import { Fullscreen } from './Fullscreen'
import { ReportOverlay } from './ReportOverlay'

export type MediaKind = 'image' | 'video'

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp', 'ico'])
const PLAYABLE_EXT = new Set(['mp4', 'mov', 'webm', 'm4v', 'mp3', 'wav', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'opus'])

export function mediaKindOf(path: string): MediaKind | null {
  const name = path.split(/[?#]/)[0]
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
  return IMAGE_EXT.has(ext) ? 'image' : PLAYABLE_EXT.has(ext) ? 'video' : null
}

function nameOf(src: string): string {
  if (/^(blob|data):/i.test(src)) return 'Media'
  const last = src.split(/[?#]/)[0].split('/').pop() ?? ''
  try {
    return decodeURIComponent(last) || 'Media'
  } catch {
    return last || 'Media'
  }
}

const keep = (): void => {}

export function MediaViewer({ src, kind, name, onClose }: { src: string; kind: MediaKind; name?: string; onClose: () => void }): ReactElement {
  const [body, setBody] = useState<HTMLDivElement | null>(null)
  const title = name || nameOf(src)
  if (kind === 'image') return <ReportOverlay overlay={{ kind: 'image', url: src, alt: title }} file="" root="" onClose={onClose} onChange={keep} />
  return (
    <Fullscreen kind="video" title={<span title={title}>{title}</span>} bodyRef={setBody} onClose={onClose}>
      <FramePlayer src={src} fullscreen={body} onExpand={onClose} />
    </Fullscreen>
  )
}
