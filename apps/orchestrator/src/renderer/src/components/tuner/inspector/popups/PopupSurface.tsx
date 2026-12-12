import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Box } from './placement'
import { attachFloating } from '../../../../lib/floating'
import { tunerTip } from '../../../../lib/tuner/inspector/tooltip'
import { useMobileBack } from '../../../../lib/mobile/mobile-back'

export type AnchorGetter = () => Box | null

export interface PopupSheet {
  title: string
  onCancel?: () => void
  onDone?: () => void
  doneLabel?: string
}

export const SHEET_ZOOM = 1.4

const DepthContext = createContext(0)
const SheetContext = createContext<{ w: number; h: number } | null>(null)

export function useSheetBox(): { w: number; h: number } | null {
  return useContext(SheetContext)
}

export function rectBox(el: Element | null | undefined): Box | null {
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { left: r.left, top: r.top, width: r.width, height: r.height }
}

function stop(e: React.SyntheticEvent): void {
  e.stopPropagation()
}

function isInsideDeeper(target: EventTarget | null, depth: number, self: HTMLElement | null): boolean {
  const el = target instanceof Element ? target : null
  if (!el) return false
  if (self && self.contains(el)) return true
  const root = el.closest('[data-tuner-popup-depth]') as HTMLElement | null
  if (!root) return false
  return Number(root.dataset.tunerPopupDepth) > depth
}

export function PopupSurface({
  getAnchor,
  placement = 'anchor',
  onOutside,
  children,
  className,
  style,
  minWidth,
  kind,
  role,
  onKeyDown,
  autoFocus = true,
  surfaceRef,
  attrs,
  title,
  sheet
}: {
  getAnchor: AnchorGetter
  placement?: 'anchor' | 'beside'
  onOutside?: () => void
  children: ReactNode
  className?: string
  style?: CSSProperties
  minWidth?: number
  kind?: string
  role?: string
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void
  autoFocus?: boolean
  surfaceRef?: React.MutableRefObject<HTMLDivElement | null>
  attrs?: Record<string, string>
  title?: string
  sheet?: PopupSheet
}) {
  const parentDepth = useContext(DepthContext)
  const depth = parentDepth + 1
  const ref = useRef<HTMLDivElement | null>(null)
  const outsideRef = useRef(onOutside)
  outsideRef.current = onOutside
  const sheetRef = useRef(sheet)
  sheetRef.current = sheet
  const backTo = sheet ? (sheet.onDone ?? sheet.onCancel ?? onOutside) : onOutside
  useMobileBack(
    backTo ? () => (sheetRef.current ? (sheetRef.current.onDone ?? sheetRef.current.onCancel ?? outsideRef.current)?.() : outsideRef.current?.()) : null,
    sheet?.title ?? title ?? kind ?? 'Popup'
  )
  const anchorRef = useRef(getAnchor)
  anchorRef.current = getAnchor
  const headRef = useRef<HTMLDivElement | null>(null)
  const [box, setBox] = useState<{ w: number; h: number } | null>(null)
  const isSheet = !!sheet

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || !isSheet) return
    const measure = (): void => {
      const r = el.getBoundingClientRect()
      const head = headRef.current?.getBoundingClientRect().height ?? 0
      const cs = getComputedStyle(el)
      const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
      const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0)
      const w = Math.floor((r.width - padX) / SHEET_ZOOM)
      const h = Math.floor((r.height - head - padY) / SHEET_ZOOM)
      setBox((b) => (b && b.w === w && b.h === h ? b : { w, h }))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [isSheet])

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || isSheet) return
    let last: Box = { left: -10000, top: -10000, width: 0, height: 0 }
    const reference = {
      getBoundingClientRect: () => {
        last = anchorRef.current() ?? last
        const { left, top, width, height } = last
        return { x: left, y: top, left, top, width, height, right: left + width, bottom: top + height }
      }
    }
    return attachFloating(
      reference,
      el,
      placement === 'beside' ? { placement: 'right-start', gap: -2, crossGap: -4, padding: 6 } : { placement: 'bottom-start', gap: 2, padding: 6 }
    )
  }, [placement, isSheet])

  useEffect(() => {
    if (!onOutside || isSheet) return
    const onDown = (e: PointerEvent): void => {
      if (isInsideDeeper(e.target, depth, ref.current)) return
      outsideRef.current?.()
    }
    window.addEventListener('pointerdown', onDown, true)
    return () => window.removeEventListener('pointerdown', onDown, true)
  }, [depth, !!onOutside, isSheet])

  useEffect(() => tunerTip.hide(), [])

  useEffect(() => {
    const el = ref.current
    if (autoFocus && el && !el.contains(document.activeElement)) el.focus({ preventScroll: true })
  }, [autoFocus])

  const handlers = {
    onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>): void => {
      onKeyDown?.(e)
      e.stopPropagation()
    },
    onKeyUp: stop,
    onPointerDown: stop,
    onPointerUp: stop,
    onPointerMove: stop,
    onMouseDown: stop,
    onClick: stop,
    onDoubleClick: stop,
    onWheel: stop,
    onContextMenu: (e: React.MouseEvent): void => {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  if (sheet)
    return createPortal(
      <DepthContext.Provider value={depth}>
        <div
          ref={(el) => {
            ref.current = el
            if (surfaceRef) surfaceRef.current = el
          }}
          tabIndex={-1}
          role={role}
          aria-label={sheet.title}
          data-tuner-popup-depth={depth}
          data-tuner-popup={kind}
          data-tuner-sheet={kind}
          {...attrs}
          {...handlers}
          className="tuner-sheet fixed inset-0 z-[1150] flex flex-col bg-panel text-xs text-ink-2 outline-none"
        >
          <div ref={headRef} className="flex h-12 shrink-0 items-center gap-1 border-b border-white/[0.08] px-1.5" data-tuner-sheet-head>
            <div className="flex w-[96px] shrink-0 justify-start">
              {sheet.onCancel && (
                <button type="button" data-tuner-sheet-cancel onClick={sheet.onCancel} className="h-11 rounded-lg px-2.5 text-[16px] text-accent active:bg-white/10">
                  Cancel
                </button>
              )}
            </div>
            <span className="min-w-0 flex-1 truncate text-center text-[16px] font-semibold text-ink" data-tuner-sheet-title>
              {sheet.title}
            </span>
            <div className="flex w-[96px] shrink-0 justify-end">
              {sheet.onDone && (
                <button type="button" data-tuner-sheet-done onClick={sheet.onDone} className="h-11 rounded-lg px-2.5 text-[16px] font-semibold text-accent active:bg-white/10">
                  {sheet.doneLabel ?? 'Done'}
                </button>
              )}
            </div>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden overscroll-contain" style={{ zoom: SHEET_ZOOM }} data-tuner-sheet-body>
            <SheetContext.Provider value={box}>{box ? children : null}</SheetContext.Provider>
          </div>
        </div>
      </DepthContext.Provider>,
      document.body
    )

  return createPortal(
    <DepthContext.Provider value={depth}>
      <div
        ref={(el) => {
          ref.current = el
          if (surfaceRef) surfaceRef.current = el
        }}
        tabIndex={-1}
        role={role}
        data-tuner-popup-depth={depth}
        data-tuner-popup={kind}
        {...attrs}
        onKeyDown={(e) => {
          onKeyDown?.(e)
          e.stopPropagation()
        }}
        onKeyUp={stop}
        onPointerDown={stop}
        onPointerUp={stop}
        onPointerMove={stop}
        onMouseDown={stop}
        onClick={stop}
        onDoubleClick={stop}
        onWheel={stop}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
        }}
        className={`fixed z-[70] flex flex-col overflow-hidden rounded-lg border border-white/10 bg-panel text-xs text-ink-2 shadow-2xl outline-none [-webkit-app-region:no-drag] ${placement === 'beside' ? 'animate-submenu-pop-in' : 'animate-menu-pop-in'} ${className ?? ''}`}
        style={{
          left: 0,
          top: 0,
          visibility: 'hidden',
          minWidth,
          ...style
        }}
      >
        {children}
      </div>
    </DepthContext.Provider>,
    document.body
  )
}
