import { useEffect, useRef, type RefObject } from 'react'

const EDGE_PX = 28
const BACK_PX = 64

export function useEdgeBack(ref: RefObject<HTMLElement | null>, onBack: (() => void) | null, tag: string): void {
  const backRef = useRef(onBack)
  backRef.current = onBack
  const on = !!onBack
  useEffect(() => {
    const el = ref.current
    if (!el || !on) return
    let start: { id: number; x: number; y: number } | null = null
    const down = (e: PointerEvent): void => {
      if (e.pointerType === 'mouse') return
      const r = el.getBoundingClientRect()
      start = e.clientX - r.left <= EDGE_PX ? { id: e.pointerId, x: e.clientX, y: e.clientY } : null
    }
    const move = (e: PointerEvent): void => {
      const s = start
      if (!s || s.id !== e.pointerId) return
      const dx = e.clientX - s.x
      const dy = Math.abs(e.clientY - s.y)
      if (dy > 40 && dy > dx) {
        start = null
        return
      }
      if (dx < BACK_PX || dx < dy * 1.5) return
      start = null
      console.info(`[edge-back] ${tag}: swipe from the left edge goes back`)
      backRef.current?.()
    }
    const end = (e: PointerEvent): void => {
      if (start?.id === e.pointerId) start = null
    }
    el.addEventListener('pointerdown', down, true)
    el.addEventListener('pointermove', move, true)
    el.addEventListener('pointerup', end, true)
    el.addEventListener('pointercancel', end, true)
    return () => {
      el.removeEventListener('pointerdown', down, true)
      el.removeEventListener('pointermove', move, true)
      el.removeEventListener('pointerup', end, true)
      el.removeEventListener('pointercancel', end, true)
    }
  }, [ref, on, tag])
}
