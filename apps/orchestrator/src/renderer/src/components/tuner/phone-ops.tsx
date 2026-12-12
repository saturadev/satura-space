import { useCallback, useRef, useState } from 'react'

export type StagingAck = Promise<{ ok: boolean; error?: string } | null | void> | void

export interface PhoneOp {
  label: string
  run: () => StagingAck
}

export interface PhoneOps {
  pending: string | null
  failed: { op: PhoneOp; error: string } | null
  track: (op: PhoneOp) => void
}

const OP_TIMEOUT_MS = 15_000
export const phoneIcon = 'flex h-[var(--ph-ctl)] w-[var(--ph-ctl)] shrink-0 items-center justify-center rounded-lg text-ink-2 transition-colors active:bg-white/15 disabled:opacity-35'
export const phoneText = 'flex h-7 min-w-[var(--ph-ctl)] shrink-0 items-center justify-center gap-1.5 rounded-lg px-3 text-[13px] transition-colors active:brightness-125 disabled:opacity-40'

export function usePhoneOps(tag: string): PhoneOps {
  const [pending, setPending] = useState<string | null>(null)
  const [failed, setFailed] = useState<{ op: PhoneOp; error: string } | null>(null)
  const seq = useRef(0)
  const track = useCallback(
    (op: PhoneOp): void => {
      const id = ++seq.current
      setFailed(null)
      setPending(op.label)
      const fail = (error: string): void => {
        if (seq.current !== id) return
        console.warn(`[staging] phone ${tag}: ${op.label} failed: ${error}`)
        setFailed({ op, error })
      }
      const timer = window.setTimeout(() => fail("The editor didn't answer."), OP_TIMEOUT_MS)
      console.info(`[staging] phone ${tag}: ${op.label}`)
      void Promise.resolve()
        .then(op.run)
        .then(
          (r) => {
            if (r && r.ok === false) fail(r.error || 'The editor refused it.')
            else if (seq.current === id) setFailed(null)
          },
          (e: unknown) => fail(e instanceof Error ? e.message : String(e))
        )
        .finally(() => {
          clearTimeout(timer)
          if (seq.current === id) setPending(null)
        })
    },
    [tag]
  )
  return { pending, failed, track }
}

export function PhoneOpsBar({ ops, tag }: { ops: PhoneOps; tag: string }) {
  const failed = ops.failed
  return (
    <>
      {ops.pending && (
        <div className="ws-bar pointer-events-none absolute inset-x-0 top-0 z-10 h-[3px] !rounded-none" data-indeterminate="" data-phone-pending={tag} aria-label={ops.pending} role="status">
          <i />
        </div>
      )}
      {failed && (
        <div data-phone-op-error={tag} className="flex shrink-0 items-center gap-2 border-b border-rose-400/20 bg-rose-500/10 py-1 pl-3 pr-1 text-[12px] leading-snug text-rose-200">
          <span className="min-w-0 flex-1">
            {failed.op.label}: {failed.error}
          </span>
          <button type="button" data-phone-op-retry={tag} className={`${phoneText} bg-white/10 text-ink`} onClick={() => ops.track(failed.op)}>
            Try again
          </button>
        </div>
      )}
    </>
  )
}
