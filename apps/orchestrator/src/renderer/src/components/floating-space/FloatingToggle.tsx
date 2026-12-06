import { PictureInPicture2 } from 'lucide-react'
import { FLOATING_TOGGLE_CHORD, FLOATING_WORKSPACE_ID } from '@shared/floating'
import { useAppStore } from '../../store'
import { iconButtonClass } from '../workspace/WorkspaceList'
import { toggleFloating, useFloatingSpace } from '../../lib/floating-space/store'
import { chordLabel } from '../../lib/floating-space/chords'

export function FloatingToggle() {
  const open = useFloatingSpace((s) => s.panel.open)
  const alert = useAppStore((s) => s.workspaceAlertByWorkspace[FLOATING_WORKSPACE_ID])
  const unread = !open && alert
  return (
    <button
      onClick={toggleFloating}
      title={`Floating Space (${chordLabel(FLOATING_TOGGLE_CHORD)})${unread ? (alert === 'attention' ? ': an agent needs you' : ': an agent finished') : ''}`}
      aria-label="Floating Space"
      aria-pressed={open}
      className={`relative ${iconButtonClass} ${open ? 'bg-white/[0.07] text-ink' : ''}`}
      data-floating-toggle
      data-floating-unread={unread || undefined}
    >
      <PictureInPicture2 size={14} strokeWidth={1.5} />
      {unread && (
        <span aria-hidden className={`absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full ring-2 ring-window ${alert === 'attention' ? 'bg-amber-400' : 'bg-emerald-400'}`} />
      )}
    </button>
  )
}
