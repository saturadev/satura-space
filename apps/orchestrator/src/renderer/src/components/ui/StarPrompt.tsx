import { useEffect, useRef, useState } from 'react'
import { Star } from 'lucide-react'
import type { StarPromptInfo } from '@shared/api'

type Phase = 'ask' | 'starring' | 'thanks'

export function StarPrompt() {
  const [info, setInfo] = useState<StarPromptInfo | null>(null)
  const [phase, setPhase] = useState<Phase>('ask')
  const starRef = useRef<HTMLButtonElement>(null)

  useEffect(() => window.api.star.onShow((next) => {
    setPhase('ask')
    setInfo(next)
  }), [])

  const later = (): void => {
    if (phase !== 'ask') return
    setInfo(null)
    void window.api.star.later()
  }

  const star = async (): Promise<void> => {
    if (phase !== 'ask') return
    setPhase('starring')
    const r = await window.api.star.star().catch(() => null)
    if (r?.via === 'gh') {
      setPhase('thanks')
      setTimeout(() => setInfo(null), 1600)
    } else {
      setInfo(null)
    }
  }

  useEffect(() => {
    if (!info) return
    starRef.current?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        later()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [info, phase])

  if (!info) return null

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 [-webkit-app-region:no-drag]"
      onMouseDown={later}
    >
      <div
        role="dialog"
        aria-label="Star Satura Space on GitHub"
        data-star-prompt={phase}
        className="animate-menu-pop-in surface-overlay w-[400px] max-w-[90vw] overflow-hidden rounded-xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex gap-3 px-4 pt-4 pb-3">
          <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-amber-400/15 text-amber-300">
            <Star size={18} fill={phase === 'thanks' ? 'currentColor' : 'none'} />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-zinc-100">{phase === 'thanks' ? 'Thanks for the star!' : 'Enjoying Satura Space?'}</h2>
            {phase !== 'thanks' && (
              <>
                <p className="mt-1.5 text-sm leading-relaxed text-zinc-400">
                  It's free and open source. A star on GitHub helps other game developers find it.
                </p>
                <p data-star-how className="mt-1.5 text-xs leading-relaxed text-zinc-500">
                  {info.gh ? 'Stars it with your GitHub CLI (gh) login.' : 'Opens the repository on GitHub, where you can star it.'}
                </p>
              </>
            )}
          </div>
        </div>
        {phase !== 'thanks' && (
          <div className="flex justify-end gap-2 px-4 pb-4 pt-1">
            <button
              data-star-action="later"
              disabled={phase !== 'ask'}
              onClick={later}
              className="rounded px-3 py-1.5 text-sm font-medium text-zinc-300 hover:bg-white/10 hover:text-white disabled:opacity-50"
            >
              Later
            </button>
            <button
              ref={starRef}
              data-star-action="star"
              disabled={phase !== 'ask'}
              onClick={() => void star()}
              className="flex items-center gap-1.5 rounded bg-sky-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-500 focus:outline-none disabled:opacity-70"
            >
              <Star size={14} />
              {phase === 'starring' ? 'Starring…' : info.gh ? 'Star on GitHub' : 'Open GitHub'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
