import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, ChevronLeft, ChevronRight, Ellipsis, Maximize2, Play, Repeat, Route, Square, X } from 'lucide-react'
import { stagingLabel, stagingRunning, type TunerStaging, type TunerStagingItem, type TunerStagingReport, type TunerStagingScenario } from '@shared/tuner-staging'
import type { TunerPoseBoard, TunerPoseBoardRequest } from '@shared/tuner-poseboard'
import { stagingTrails, type StagingTrail } from '../../lib/tuner/staging-report'
import { PoseBoard } from './PoseBoard'
import { Fullscreen } from '../report/Fullscreen'
import '../report/report-kit.css'
import { StagingReport } from './StagingReport'
import { useToolbarMenu } from './useToolbarMenu'
import { zoomOf } from '../../lib/css-zoom'
import { PoseIcon, UnityStagingPrefabIcon } from './unity-icons'
import { FloatingMenu, MenuSeparator, menuItemClass } from '../ui/FloatingMenu'
import { useMobileBack } from '../../lib/mobile/mobile-back'
import { useEdgeBack } from '../../lib/mobile/edge-back'
import { PhoneOpsBar, phoneIcon, phoneText, usePhoneOps, type PhoneOps, type StagingAck } from './phone-ops'


const iconBtn = 'flex h-5 w-5 shrink-0 items-center justify-center rounded text-ink-2 transition-colors hover:bg-white/10 hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent'
const solidBtn = 'flex h-5 w-5 shrink-0 items-center justify-center rounded bg-white/10 text-ink transition-colors hover:bg-white/15'
const stopBtn = 'flex h-5 w-5 shrink-0 items-center justify-center rounded bg-amber-400/15 text-amber-300 transition-colors hover:bg-amber-400/25'
const SOURCE = /((?:Assets|Packages)\/[^\s:()]+\.\w+|(?:\/|[A-Za-z]:[\\/])[^\s:()]+\.\w+):(\d+)/
const REPORT_EVERY_MS = 400
const memory: { showPath: boolean; picked: string | null; sheet: 'report' | 'poses' | null } = { showPath: false, picked: null, sheet: null }
const PANEL_MIN = 180
const POSES = 'poses:'

function poseOpLabel(req: TunerPoseBoardRequest, board: TunerPoseBoard | null): string {
  const title = (id: string | undefined): string => board?.keys.find((k) => k.id === id)?.title ?? id ?? ''
  switch (req.op) {
    case 'key':
      return `Pick “${title(req.key)}”`
    case 'hold':
      return req.key ? `Hold on “${title(req.key)}”` : 'Resume'
    case 'set':
      return 'Set the value'
    case 'variant':
      return 'Switch the situation'
    case 'group':
      return 'Show the handle group'
    case 'check':
      return 'Check every value'
    default:
      return req.op[0].toUpperCase() + req.op.slice(1)
  }
}

function sceneName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1).replace(/\.unity$/i, '')
}

function sceneFolder(path: string): string {
  const i = path.lastIndexOf('/')
  return i > 0 ? path.slice(0, i) : ''
}

function resultTip(sc: TunerStagingScenario): string {
  const r = sc.run
  if (!r) return 'Not run yet'
  if (r.result === 'fail') return r.loop ? `The last iteration failed: ${r.lastError || r.error}` : r.error || 'Failed'
  if (r.result === 'pass') return r.loop ? `The last iteration passed (${r.passed} of ${r.iterations})` : `Passed in ${r.seconds.toFixed(1)} s`
  return r.status === 'stopped' ? 'Stopped before it finished' : 'No result yet'
}

function mark(sc: TunerStagingScenario): string {
  const r = sc.run
  return r?.result === 'pass' ? '✓' : r?.result === 'fail' ? '✗' : '—'
}

function markColor(sc: TunerStagingScenario): string {
  const r = sc.run
  return r?.result === 'pass' ? 'text-emerald-400' : r?.result === 'fail' ? 'text-rose-400' : 'text-ink-3'
}

function dotColor(sc: TunerStagingScenario): string {
  if (sc.queued || stagingRunning(sc)) return 'bg-amber-400 ring-[3px] ring-amber-400/20'
  const r = sc.run
  return r?.result === 'pass' ? 'bg-emerald-400' : r?.result === 'fail' ? 'bg-rose-400' : 'bg-zinc-600'
}

function rowText(sc: TunerStagingScenario): string {
  return sc.queued ? 'starting' : ''
}

function resultWord(sc: TunerStagingScenario): { word: string; color: string } {
  if (sc.queued) return { word: 'starting Play', color: 'text-amber-300' }
  const r = sc.run
  if (!r) return { word: 'not run', color: 'text-ink-3' }
  if (stagingRunning(sc)) return { word: r.loop ? `running, iteration ${r.iterations + 1}` : 'running', color: 'text-amber-300' }
  if (r.result === 'pass') return { word: 'passed', color: 'text-emerald-400' }
  if (r.result === 'fail') return { word: 'failed', color: 'text-rose-400' }
  return { word: r.status === 'stopped' ? 'stopped' : 'no result', color: 'text-ink' }
}

function failure(sc: TunerStagingScenario): { text: string; file: string; line: number } | null {
  const r = sc.run
  if (!r || r.result !== 'fail') return null
  const raw = (r.loop ? r.lastError || r.error : r.error) || ''
  const m = SOURCE.exec(raw)
  return { text: raw.split('\n')[0].trim() || 'Failed', file: m ? m[1] : '', line: m ? Number(m[2]) : 0 }
}

function useStagingReport(sc: TunerStagingScenario | null, fetchReport: (path: string) => Promise<TunerStagingReport | null>): TunerStagingReport | null {
  const [report, setReport] = useState<TunerStagingReport | null>(null)
  const path = sc?.path ?? ''
  const key = sc ? `${sc.path}|${sc.run?.run ?? 0}|${sc.run?.rev ?? 0}|${sc.run?.status ?? ''}` : ''
  const pathRef = useRef(path)
  pathRef.current = path
  const fetchRef = useRef(fetchReport)
  fetchRef.current = fetchReport
  const timerRef = useRef(0)
  const busyRef = useRef(false)
  const lastRef = useRef(0)
  useEffect(() => {
    setReport(null)
    lastRef.current = 0
  }, [path])
  useEffect(() => {
    if (!key || timerRef.current) return
    const pull = (): void => {
      timerRef.current = 0
      if (busyRef.current) {
        timerRef.current = window.setTimeout(pull, 120)
        return
      }
      const want = pathRef.current
      if (!want) return
      busyRef.current = true
      lastRef.current = Date.now()
      void fetchRef.current(want).then(
        (r) => {
          busyRef.current = false
          if (pathRef.current === want) setReport(r && r.path === want ? r : null)
        },
        () => {
          busyRef.current = false
        }
      )
    }
    timerRef.current = window.setTimeout(pull, Math.max(0, REPORT_EVERY_MS - (Date.now() - lastRef.current)))
  }, [key])
  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = 0
    },
    []
  )
  return report
}

function Summary({ sc, children }: { sc: TunerStagingScenario; children?: ReactNode }) {
  const r = sc.run
  const running = stagingRunning(sc)
  const result = resultWord(sc)
  const fail = failure(sc)
  return (
    <>
      {sc.description && <div className="text-ink-3">{sc.description}</div>}
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <span>
          Result <span className={result.color}>{result.word}</span>
        </span>
        {r && !running && r.seconds > 0 && (
          <span>
            Time <span className="tabular-nums text-ink">{r.seconds.toFixed(1)} s</span>
          </span>
        )}
        {r?.loop && r.iterations > 0 && (
          <span>
            Iterations <span className="tabular-nums text-ink">{r.iterations}</span> · <span className="tabular-nums text-emerald-400">{r.passed} ✓</span>{' '}
            <span className="tabular-nums text-rose-400">{r.failed} ✗</span>
          </span>
        )}
        {sc.loop && !running && <span className="text-ink-3">Loops until you stop it. Inspector changes carry into the next pass.</span>}
      </div>
      {fail && (
        <div className="text-rose-300" data-staging-failure>
          {fail.text}
          {fail.file && children}
        </div>
      )}
    </>
  )
}

function Detail({
  item,
  sc,
  report,
  expanded,
  showPath,
  onShowPath,
  onExpand,
  onRun,
  onStop,
  onOpen,
  onSource,
  phone = null
}: {
  item: TunerStagingItem
  sc: TunerStagingScenario
  report: TunerStagingReport | null
  expanded: boolean
  showPath: boolean
  onShowPath: (show: boolean) => void
  onExpand: (open: boolean) => void
  onRun: (path: string, item: string) => void
  onStop: (path: string) => void
  onOpen: (file: string) => void
  onSource: (file: string, line: number) => void
  phone?: { onBack: () => void; ops: PhoneOps } | null
}) {
  const sheetRef = useRef<HTMLDivElement>(null)
  useEdgeBack(sheetRef, phone ? phone.onBack : null, 'staging report')
  const r = sc.run
  const running = stagingRunning(sc)
  const blocked = !running && !!item.running && item.running !== sc.name
  const fail = failure(sc)
  const tracked = !!report?.iterations.some((it) => it.tracks.some((t) => t.t.length > 1))
  const source = fail?.file ? (
    <button
      type="button"
      data-staging-source={`${fail.file}:${fail.line}`}
      className={phone ? 'ml-2 inline-flex min-h-7 items-center font-mono text-[12px] text-sky-300 underline underline-offset-2' : 'ml-2 font-mono text-[10px] text-ink-3 hover:text-ink hover:underline'}
      onClick={() => onSource(fail.file, fail.line)}
      data-ti-tip="Open the script at this line"
    >
      {fail.file.slice(fail.file.lastIndexOf('/') + 1)}:{fail.line}
    </button>
  ) : null
  const video = r?.video ? (
    <button type="button" data-staging-video={r.video} className="self-start text-sky-300 hover:underline" onClick={() => onOpen(r.video)} data-ti-tip="Open the video of this run">
      Video of this run
    </button>
  ) : null
  const pathToggle = tracked ? (
    <button
      type="button"
      data-staging-path-toggle={showPath ? 'on' : 'off'}
      aria-pressed={showPath}
      className={phone ? `${phoneText} ${showPath ? 'bg-violet-400/15 text-violet-200' : 'bg-white/[0.06] text-ink-2'}` : `flex h-5 shrink-0 items-center gap-1 rounded px-1.5 transition-colors ${showPath ? 'bg-violet-400/15 text-violet-200' : 'text-ink-2 hover:bg-white/10 hover:text-ink'}`}
      onClick={() => onShowPath(!showPath)}
      data-ti-tip={showPath ? 'Hide the tracked path in the scene view' : 'Draw the tracked path in the scene view'}
    >
      <Route className={phone ? 'h-4 w-4' : 'h-3 w-3'} />
      <span>{phone ? (showPath ? 'Path shown' : 'Show path') : 'Path'}</span>
    </button>
  ) : null
  const body = (big: boolean) => (
    <>
      <Summary sc={sc}>{source}</Summary>
      {report && <StagingReport report={report} big={big} onOpen={onOpen} />}
      {video}
      {!r && !sc.queued && <div className="text-ink-3">Not run yet.</div>}
    </>
  )
  if (phone)
    return (
      <div ref={sheetRef} data-staging-detail={sc.path} data-staging-sheet="report" className="absolute inset-0 z-[60] flex min-h-0 touch-pan-y flex-col bg-panel text-[13px] text-ink-2">
        <div className="flex h-[var(--ph-head)] shrink-0 items-center gap-1 border-b border-hairline pr-2">
          <button type="button" data-staging-back aria-label="Back to the staging list" className={phoneIcon} onClick={phone.onBack}>
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="flex w-3 shrink-0 justify-center" aria-label={resultWord(sc).word}>
            <span className={`h-2 w-2 rounded-full ${dotColor(sc)}`} />
          </span>
          <div className="ml-2 flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[length:var(--ph-text)] font-medium leading-tight text-ink">{sc.label}</span>
            <span className="truncate text-[11px] leading-tight text-ink-3">{item.group}</span>
          </div>
          {running ? (
            <button type="button" data-staging-detail-stop={sc.path} className={`${phoneText} bg-amber-400/15 text-amber-300`} onClick={() => phone.ops.track({ label: `Stop ${sc.label}`, run: () => onStop(sc.path) })}>
              <Square className="h-3.5 w-3.5 fill-current" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="button"
              data-staging-detail-run={sc.path}
              disabled={blocked}
              className={`${phoneText} bg-emerald-400/90 font-medium text-black`}
              onClick={() => phone.ops.track({ label: `Run ${sc.label}`, run: () => onRun(sc.path, item.path) })}
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              <span>Run</span>
            </button>
          )}
        </div>
        <PhoneOpsBar ops={phone.ops} tag="staging-report" />
        {(pathToggle || video || blocked) && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-hairline px-3 py-1.5">
            {pathToggle}
            {video && (
              <button type="button" data-staging-video={r?.video} className={`${phoneText} bg-white/[0.06] text-sky-300`} onClick={() => r?.video && onOpen(r.video)}>
                Video of this run
              </button>
            )}
            {blocked && (
              <span className="text-[12px] text-ink-3" data-staging-blocked>
                {item.group} is running {stagingLabel(item.running)}
              </span>
            )}
          </div>
        )}
        <div data-staging-scroll className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto overscroll-contain px-4 py-3 leading-relaxed">
          <Summary sc={sc}>{source}</Summary>
          {report && <StagingReport report={report} onOpen={onOpen} />}
          {!r && !sc.queued && <div className="text-ink-3">Not run yet.</div>}
        </div>
      </div>
    )
  return (
    <div data-staging-detail={sc.path} className="flex min-h-0 min-w-0 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-hairline px-3">
        <span className={`shrink-0 ${markColor(sc)}`}>{mark(sc)}</span>
        <span className="min-w-0 truncate text-[12px] font-medium text-ink">{sc.label}</span>
        <span className="min-w-0 truncate text-ink-3">{item.group}</span>
        <span className="min-w-0 flex-1" />
        {pathToggle}
        {report && (
          <button type="button" data-staging-expand className={iconBtn} onClick={() => onExpand(true)} data-ti-tip="Show the report full screen">
            <Maximize2 className="h-3 w-3" />
          </button>
        )}
        {running ? (
          <button type="button" data-staging-detail-stop={sc.path} className={stopBtn} onClick={() => onStop(sc.path)} data-ti-tip={sc.loop ? 'Stop the loop' : 'Stop this run'}>
            <Square className="h-2.5 w-2.5 fill-current" />
          </button>
        ) : blocked ? (
          <span className="shrink-0 text-ink-3" data-staging-blocked>
            {item.group} is running {stagingLabel(item.running)}
          </span>
        ) : (
          <button type="button" data-staging-detail-run={sc.path} className={solidBtn} onClick={() => onRun(sc.path, item.path)} data-ti-tip="Run it">
            <Play className="h-3 w-3 fill-current" />
          </button>
        )}
      </div>
      <div data-staging-scroll className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-2">
        {expanded ? (
          <>
            <Summary sc={sc}>{source}</Summary>
            <div className="text-ink-3">The report is open full screen. Press Esc to bring it back here.</div>
          </>
        ) : (
          body(false)
        )}
      </div>
      {expanded && (
        <Fullscreen
          kind="staging"
          title={
            <span className="flex items-center gap-2">
              <span className={markColor(sc)}>{mark(sc)}</span>
              <span className="text-ink">{sc.label}</span>
              <span className="text-ink-3">{item.group}</span>
            </span>
          }
          tools={pathToggle}
          onClose={() => onExpand(false)}
        >
          <div className="rk-ov-scroll" data-staging-full={sc.path}>
            <div className="mx-auto flex max-w-[1100px] flex-col gap-3 px-5 py-4 text-[12px] text-ink-2">{body(true)}</div>
          </div>
        </Fullscreen>
      )}
    </div>
  )
}

function SceneSwitch({ staging, onScene, phone = false }: { staging: TunerStaging; onScene: (path: string) => void; phone?: boolean }) {
  const { open, setOpen, rootRef, menuRef } = useToolbarMenu()
  const scenes = staging.scenes
  const others = scenes.filter((p) => p !== staging.scenePath)
  if (others.length === 0) return staging.scene ? <span className={`min-w-0 truncate text-ink-3 ${phone ? 'px-1.5' : ''}`}>{phone ? staging.scene : `· ${staging.scene}`}</span> : null
  return (
    <div ref={rootRef} className="min-w-0">
      <button
        type="button"
        data-staging-scene-switch={staging.scenePath}
        className={phone ? 'flex h-[var(--ph-ctl)] min-w-0 max-w-full items-center gap-1 rounded px-1.5 text-ink-2' : 'flex h-5 min-w-0 items-center gap-1 rounded px-1 text-ink-2 hover:bg-white/10 hover:text-ink'}
        onClick={() => setOpen(!open)}
        data-ti-tip="Open another staging scene"
      >
        <span className="min-w-0 truncate">{phone ? staging.scene || 'No scene' : `· ${staging.scene || 'no scene'}`}</span>
        <ChevronDown className="h-3 w-3 shrink-0" />
      </button>
      {open && (
        <div ref={menuRef} data-staging-scene-menu data-menu-layer={phone ? '' : undefined} className={`surface-overlay fixed left-0 top-0 z-30 max-h-[50vh] min-w-[220px] overflow-y-auto rounded-lg py-1 ${phone ? 'text-[13px]' : 'text-[11px]'}`}>
          <div className="px-2.5 pb-1 pt-0.5 text-[10px] text-ink-3">Staging scenes</div>
          {scenes.map((p) => {
            const on = p === staging.scenePath
            return (
              <button
                key={p}
                type="button"
                data-staging-scene={p}
                className={`flex w-full items-center gap-2 px-2.5 ${phone ? 'min-h-[var(--ph-row)] py-1' : 'py-1'} text-left ${on ? 'bg-sky-500/10 text-sky-200' : 'text-ink-2 hover:bg-white/5 hover:text-ink'}`}
                onClick={() => {
                  setOpen(false)
                  if (!on) onScene(p)
                }}
              >
                <span className="flex w-3 shrink-0 justify-center">{on && <Check className="h-3 w-3" />}</span>
                <span className="shrink-0">{sceneName(p)}</span>
                <span className="min-w-0 truncate text-ink-3">{sceneFolder(p)}</span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function StagingPanel({
  staging,
  board = null,
  onBoard,
  onFocusItem,
  onSelection,
  onRun,
  onStop,
  onOpen,
  onSource,
  onItem,
  onScene,
  onTrails,
  fetchReport,
  onClose,
  height = 0,
  onHeight,
  onSheet,
  phone = false
}: {
  staging: TunerStaging | null
  board?: TunerPoseBoard | null
  onBoard?: (req: TunerPoseBoardRequest) => StagingAck
  onFocusItem?: (path: string) => void
  onSelection?: (path: string | null) => void
  onRun: (path: string, item: string) => StagingAck
  onStop: (path: string) => StagingAck
  onOpen: (file: string) => void
  onSource: (file: string, line: number) => void
  onItem?: (path: string, scene: string) => void
  onScene: (path: string) => void
  onTrails: (trails: StagingTrail[] | null) => void
  fetchReport: (path: string) => Promise<TunerStagingReport | null>
  onClose: () => void
  height?: number
  onHeight?: (px: number, final: boolean) => void
  onSheet?: (sheet: 'report' | 'poses' | null) => void
  phone?: boolean
}) {
  const [picked, setPickedState] = useState<string | null>(memory.picked)
  const [sheet, setSheetState] = useState<'report' | 'poses' | null>(phone ? memory.sheet : null)
  const onSheetRef = useRef(onSheet)
  onSheetRef.current = onSheet
  useEffect(() => {
    onSheetRef.current?.(sheet)
  }, [sheet])
  const setSheet = useCallback((next: 'report' | 'poses' | null) => {
    memory.sheet = next
    setSheetState(next)
  }, [])
  const ops = usePhoneOps('staging')
  const listRef = useRef<HTMLDivElement>(null)
  const back = useCallback(() => {
    console.info('[staging] phone back to the staging list')
    setSheet(null)
  }, [setSheet])
  useMobileBack(phone && sheet ? back : null, 'Staging')
  useEdgeBack(listRef, phone && sheet === 'poses' ? back : null, 'pose board')
  const setPicked = useCallback((path: string) => {
    memory.picked = path
    setPickedState(path)
  }, [])
  const [expanded, setExpanded] = useState(false)
  const [resizing, setResizing] = useState(false)
  const panelRef = useRef<HTMLDivElement>(null)
  const onResizeDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || !panelRef.current) return
    e.preventDefault()
    e.stopPropagation()
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    const panel = panelRef.current
    const y0 = e.clientY
    const zk = zoomOf(handle)
    const h0 = panel.getBoundingClientRect().height / zk
    const most = Math.max(PANEL_MIN, (panel.parentElement?.clientHeight ?? h0) - 48)
    let last = Math.round(h0)
    setResizing(true)
    const move = (m: PointerEvent): void => {
      last = Math.round(Math.max(PANEL_MIN, Math.min(most, h0 + (y0 - m.clientY) / zk)))
      onHeight?.(last, false)
    }
    const up = (): void => {
      handle.removeEventListener('pointermove', move)
      handle.removeEventListener('pointerup', up)
      handle.removeEventListener('pointercancel', up)
      setResizing(false)
      onHeight?.(last, true)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up)
    handle.addEventListener('pointercancel', up)
  }
  const [showPath, setShowPathState] = useState(memory.showPath)
  const items = staging?.items ?? []
  const all = items.flatMap((item) => item.scenarios.map((sc) => ({ item, sc })))
  const posed = onBoard && board ? items.filter((item) => board.boards.some((b) => b.path === item.path)) : []
  const poseItem = posed.length === 0 ? null : picked?.startsWith(POSES) ? (posed.find((item) => POSES + item.path === picked) ?? null) : picked && all.some((x) => x.sc.path === picked) ? null : (posed.find((item) => item.name === board?.name) ?? posed[0])
  const current = poseItem ? null : (all.find((x) => x.sc.path === picked) ?? all[0] ?? null)
  const report = useStagingReport(current?.sc ?? null, fetchReport)
  const selectedPath = poseItem?.path ?? current?.item.path ?? null
  const onSelectionRef = useRef(onSelection)
  onSelectionRef.current = onSelection
  useEffect(() => {
    onSelectionRef.current?.(selectedPath)
  }, [selectedPath])
  useEffect(() => () => onSelectionRef.current?.(null), [])
  const [menu, setMenu] = useState<{ x: number; y: number; item: TunerStagingItem; scenario: string } | null>(null)
  const openMenu = (e: React.MouseEvent, item: TunerStagingItem, scenario = ''): void => {
    e.preventDefault()
    e.stopPropagation()
    setMenu({ x: e.clientX, y: e.clientY, item, scenario })
  }
  const copy = (text: string) => (): void => {
    setMenu(null)
    void navigator.clipboard.writeText(text).catch(() => {})
  }
  const onBoardRef = useRef(onBoard)
  onBoardRef.current = onBoard
  const posePath = phone ? (sheet === 'poses' && picked?.startsWith(POSES) ? picked.slice(POSES.length) : '') : (poseItem?.path ?? '')
  const boardShownRef = useRef(false)
  boardShownRef.current = !!board?.shown
  useEffect(() => {
    if (!posePath) return
    const was = phone && boardShownRef.current
    if (!was) void onBoardRef.current?.({ op: 'show', flag: true })
    return () => {
      if (!was) void onBoardRef.current?.({ op: 'show', flag: false })
    }
  }, [posePath, phone])
  useEffect(() => {
    const panel = panelRef.current
    const area = panel?.closest('[data-tuner-viewport-area]')
    const view = area?.querySelector('[data-scene-viewport]') ?? area
    if (phone || !panel || !view || typeof ResizeObserver === 'undefined') return
    let sent = -1
    const measure = (): void => {
      const v = view.getBoundingClientRect()
      if (v.height <= 0) return
      const clear = Math.round(Math.min(1, Math.max(0.15, (panel.getBoundingClientRect().top - v.top) / v.height)) * 200) / 200
      if (clear === sent) return
      sent = clear
      void onBoardRef.current?.({ op: 'clear', value: clear })
    }
    const ro = new ResizeObserver(measure)
    ro.observe(panel)
    ro.observe(view)
    measure()
    return () => {
      ro.disconnect()
      void onBoardRef.current?.({ op: 'clear', value: 1 })
    }
  }, [phone])
  const setShowPath = useCallback((show: boolean) => {
    memory.showPath = show
    setShowPathState(show)
  }, [])
  const onTrailsRef = useRef(onTrails)
  onTrailsRef.current = onTrails
  useEffect(() => {
    onTrailsRef.current(showPath && report ? stagingTrails(report) : null)
  }, [report, showPath])
  useEffect(() => () => onTrailsRef.current(null), [])
  useEffect(() => {
    if (!current) setExpanded(false)
  }, [current])
  if (phone) {
    const host = panelRef.current?.closest<HTMLElement>('[data-tuner-pane]') ?? null
    const sheetItem = picked?.startsWith(POSES) ? (items.find((item) => POSES + item.path === picked) ?? null) : null
    const openPoses = (item: TunerStagingItem): void => {
      setPicked(POSES + item.path)
      if (board && board.name !== item.name) ops.track({ label: `Open the poses of ${item.group}`, run: () => onBoard?.({ op: 'board', name: item.name }) })
      onFocusItem?.(item.path)
      setSheet('poses')
      console.info(`[staging] phone opens the poses of ${item.path}`)
    }
    const openReport = (item: TunerStagingItem, sc: TunerStagingScenario): void => {
      setPicked(sc.path)
      onFocusItem?.(item.path)
      setSheet('report')
      console.info(`[staging] phone opens the report of ${sc.path}`)
    }
    const boardSend = (req: TunerPoseBoardRequest): StagingAck => {
      if (!onBoard) return
      if ((req.op === 'set' && !req.flag) || req.op === 'select') return onBoard(req)
      ops.track({ label: poseOpLabel(req, board), run: () => onBoard(req) })
    }
    return (
      <div
        data-tuner-staging
        data-staging-phone={sheet ?? 'list'}
        data-staging-playing={staging?.playing ? 'yes' : 'no'}
        data-staging-count={items.length}
        data-staging-open-scene={staging?.scenePath ?? ''}
        data-staging-scenes={staging?.scenes.join('\n') ?? ''}
        data-staging-expanded="no"
        ref={panelRef}
        className="pointer-events-auto relative flex h-full min-h-0 flex-col bg-panel text-[13px] text-ink-2"
      >
        {sheet === 'poses' && sheetItem ? (
          <div ref={listRef} className="relative flex min-h-0 flex-1 touch-pan-y flex-col">
            {board && onBoard && board.name === sheetItem.name ? (
              <PoseBoard board={board} send={boardSend} onFrame={onFocusItem ? () => onFocusItem(sheetItem.path) : undefined} phone={{ onBack: back, ops, group: sheetItem.group }} />
            ) : (
              <>
                <div className="flex h-[var(--ph-head)] shrink-0 items-center gap-1 border-b border-hairline pr-2">
                  <button type="button" data-staging-back aria-label="Back to the staging list" className={phoneIcon} onClick={back}>
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <span className="truncate text-[length:var(--ph-text)] font-medium text-ink">Poses · {sheetItem.group}</span>
                </div>
                <PhoneOpsBar ops={ops} tag="poses" />
                <div className="ws-bar mx-4 mt-4 h-[3px]" data-indeterminate="">
                  <i />
                </div>
                <div className="px-4 py-3 text-ink-3">Reading the poses of {sheetItem.group}…</div>
              </>
            )}
          </div>
        ) : (
          <>
            <div className="flex h-[var(--ph-ctl)] shrink-0 items-center gap-1 border-b border-hairline pl-1.5">
              {staging && (
                <div className="flex min-w-0 shrink items-center overflow-hidden">
                  <SceneSwitch staging={staging} onScene={onScene} phone />
                </div>
              )}
              <span className="min-w-0 flex-1" />
              {staging && !staging.playing && items.length > 0 && <span className="min-w-0 shrink truncate text-[12px] text-ink-3">▶ starts Play Mode</span>}
              <button type="button" data-staging-close aria-label="Close the staging panel" className={phoneIcon} onClick={onClose}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <PhoneOpsBar ops={ops} tag="staging" />
            {!staging && <div className="px-3 py-2 text-ink-3">Reading the scene…</div>}
            {staging?.error && <div className="px-3 py-2 text-rose-300">{staging.error}</div>}
            {staging && !staging.error && items.length === 0 && (
              <div className="px-3 py-2 text-ink-3">
                {staging.scenes.length > 0 ? 'No staging prefabs in this scene. Pick a staging scene above.' : 'No staging prefabs in this scene. A staging prefab has a script that derives from SaturaStaging.'}
              </div>
            )}
            {items.length > 0 && (
              <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2" data-staging-list>
                {items.map((item) => (
                  <div key={item.path} data-staging-item={item.group}>
                    <div className="flex h-[var(--ph-row)] items-center gap-2 pl-3 pr-1 text-ink-2">
                      <UnityStagingPrefabIcon size={16} className="shrink-0 text-violet-300" />
                      {onItem ? (
                        <button
                          type="button"
                          data-staging-item-open
                          onClick={() => {
                            onItem(item.path, item.scene)
                            onFocusItem?.(item.path)
                          }}
                          className="flex h-[var(--ph-row)] min-w-0 items-center truncate text-left text-[length:var(--ph-text)] font-medium text-ink-2"
                        >
                          {item.group}
                        </button>
                      ) : (
                        <span className="min-w-0 truncate text-[13px] font-medium text-ink-2">{item.group}</span>
                      )}
                      <span className="min-w-0 flex-1" />
                      {item.scenarios.length === 0 && !posed.includes(item) && <span className="shrink-0 text-ink-3">no scenarios</span>}
                      <button type="button" data-staging-item-menu={item.path} aria-label={`More for ${item.group}`} className={phoneIcon} onClick={(e) => openMenu(e, item)}>
                        <Ellipsis className="h-4 w-4" />
                      </button>
                    </div>
                    {posed.includes(item) && (
                      <button
                        type="button"
                        data-staging-poses={item.path}
                        data-staging-selected={poseItem === item ? 'yes' : undefined}
                        className="flex h-[var(--ph-row)] w-full items-center gap-2.5 pl-3 pr-3 text-left active:bg-white/10"
                        onClick={() => openPoses(item)}
                      >
                        <PoseIcon size={16} className="shrink-0 text-violet-300" />
                        <span className="min-w-0 flex-1 truncate text-[length:var(--ph-text)] text-ink">Poses</span>
                        {board && board.name === item.name && board.dirty && <span className="shrink-0 text-[12px] text-amber-300">unsaved</span>}
                        <ChevronRight className="h-4 w-4 shrink-0 text-ink-3" />
                      </button>
                    )}
                    {item.scenarios.map((sc) => {
                      const running = stagingRunning(sc)
                      const r = sc.run
                      const blocked = !running && !!item.running && item.running !== sc.name
                      const text = rowText(sc)
                      const result = resultWord(sc)
                      return (
                        <div
                          key={sc.path}
                          data-staging-scenario={sc.path}
                          data-staging-status={sc.queued ? 'queued' : r ? r.status : 'idle'}
                          data-staging-result={r?.result ?? ''}
                          data-staging-loop={sc.loop ? 'yes' : 'no'}
                          data-staging-video-file={r?.video || undefined}
                          data-staging-selected={current?.sc.path === sc.path ? 'yes' : undefined}
                          className="flex h-10 items-center"
                        >
                          <button type="button" data-staging-open={sc.path} className="flex h-10 min-w-0 flex-1 items-center gap-2.5 pl-3 text-left active:bg-white/10" onClick={() => openReport(item, sc)}>
                            <span data-staging-mark className="flex w-2.5 shrink-0 justify-center">
                              <span className={`h-2 w-2 rounded-full ${dotColor(sc)}`} />
                              <span className="sr-only">{mark(sc)}</span>
                            </span>
                            <span className="flex min-w-0 flex-1 flex-col">
                              <span className="truncate text-[length:var(--ph-text)] leading-tight text-ink">{sc.label}</span>
                              <span className={`truncate text-[11px] leading-tight ${result.color}`}>
                                {text || result.word}
                                {sc.loop && !stagingRunning(sc) ? ' · loops' : ''}
                              </span>
                            </span>
                            {sc.loop && <Repeat className="h-3.5 w-3.5 shrink-0 text-ink-3" aria-label="loops" />}
                          </button>
                          {running ? (
                            <button type="button" data-staging-stop={sc.path} aria-label={`Stop ${sc.label}`} className={`${phoneIcon} text-amber-300`} onClick={() => ops.track({ label: `Stop ${sc.label}`, run: () => onStop(sc.path) })}>
                              <Square className="h-3.5 w-3.5 fill-current" />
                            </button>
                          ) : blocked ? (
                            <span className="h-[var(--ph-ctl)] w-[var(--ph-ctl)] shrink-0" />
                          ) : (
                            <button
                              type="button"
                              data-staging-run={sc.path}
                              aria-label={`Run ${sc.label}`}
                              className={phoneIcon}
                              onClick={() => ops.track({ label: `Run ${sc.label}`, run: () => onRun(sc.path, item.path) })}
                            >
                              <Play className="h-4 w-4 fill-current" />
                            </button>
                          )}
                          <ChevronRight className="mr-2 h-4 w-4 shrink-0 text-ink-3" aria-hidden />
                        </div>
                      )
                    })}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
        {menu && (
          <FloatingMenu x={menu.x} y={menu.y} onDismiss={() => setMenu(null)} layer>
            {menu.item.prefab && (
              <button className={`${menuItemClass} min-h-[var(--ph-row)]`} data-staging-copy="prefab" onClick={copy(menu.item.prefab)}>
                Copy Prefab Path
              </button>
            )}
            <button className={`${menuItemClass} min-h-[var(--ph-row)]`} data-staging-copy="path" onClick={copy(menu.item.path)}>
              Copy Hierarchy Path
            </button>
            {onFocusItem && (
              <button
                className={`${menuItemClass} min-h-[var(--ph-row)]`}
                data-staging-frame
                onClick={() => {
                  const path = menu.item.path
                  setMenu(null)
                  onFocusItem(path)
                }}
              >
                Frame in Scene View
              </button>
            )}
          </FloatingMenu>
        )}
        {sheet === 'report' && current && host &&
          createPortal(
            <Detail
              item={current.item}
              sc={current.sc}
              report={report}
              expanded={false}
              showPath={showPath}
              onShowPath={setShowPath}
              onExpand={() => {}}
              onRun={onRun}
              onStop={onStop}
              onOpen={onOpen}
              onSource={onSource}
              phone={{ onBack: back, ops }}
            />,
            host
          )}
      </div>
    )
  }
  return (
    <div
      data-tuner-staging
      data-staging-playing={staging?.playing ? 'yes' : 'no'}
      data-staging-count={items.length}
      data-staging-open-scene={staging?.scenePath ?? ''}
      data-staging-scenes={staging?.scenes.join('\n') ?? ''}
      data-staging-expanded={expanded ? 'yes' : 'no'}
      data-staging-height={items.length > 0 && height > 0 ? height : ''}
      ref={panelRef}
      className={`surface-overlay pointer-events-auto relative mx-2 mb-2 mt-1.5 flex shrink-0 flex-col rounded-lg text-[11px] text-ink-2 ${items.length > 0 ? (height > 0 ? 'max-h-[calc(100%-48px)] min-h-[180px]' : 'h-[45%] min-h-[180px]') : 'max-h-[45%]'}`}
      style={items.length > 0 && height > 0 ? { height } : undefined}
    >
      {items.length > 0 && onHeight && (
        <div
          role="separator"
          aria-orientation="horizontal"
          data-staging-resize
          data-ti-tip="Drag to resize the staging panel. Double-click to reset."
          onPointerDown={onResizeDown}
          onDoubleClick={() => onHeight(0, true)}
          className="group absolute -top-1 left-3 right-3 z-20 h-2 cursor-row-resize"
        >
          <div className={`mx-auto mt-[3px] h-[3px] w-10 rounded-full transition-colors ${resizing ? 'bg-accent' : 'bg-ink-3/40 group-hover:bg-accent'}`} />
        </div>
      )}
      <div className="flex h-[30px] shrink-0 items-center gap-1 border-b border-hairline px-1.5">
        <span className="shrink-0 font-medium text-ink">Staging</span>
        {staging && <SceneSwitch staging={staging} onScene={onScene} />}
        <span className="min-w-0 flex-1" />
        {staging && !staging.playing && items.length > 0 && <span className="shrink-0 text-ink-3">▶ starts Play first</span>}
        <button type="button" data-staging-close className={iconBtn} onClick={onClose} data-ti-tip="Close the staging panel">
          <X className="h-3 w-3" />
        </button>
      </div>
      {menu && (
        <FloatingMenu x={menu.x} y={menu.y} onDismiss={() => setMenu(null)}>
          {menu.item.prefab && (
            <button className={menuItemClass} data-staging-copy="prefab" onClick={copy(menu.item.prefab)}>
              Copy Prefab Path
            </button>
          )}
          <button className={menuItemClass} data-staging-copy="path" onClick={copy(menu.item.path)}>
            Copy Hierarchy Path
          </button>
          {menu.scenario && (
            <button className={menuItemClass} data-staging-copy="scenario" onClick={copy(menu.scenario)}>
              Copy Scenario Path
            </button>
          )}
          {onFocusItem && (
            <>
              <MenuSeparator />
              <button
                className={menuItemClass}
                data-staging-frame
                onClick={() => {
                  const path = menu.item.path
                  setMenu(null)
                  onFocusItem(path)
                }}
              >
                Frame in Scene View
              </button>
            </>
          )}
        </FloatingMenu>
      )}
      {!staging && <div className="px-2 py-1.5 text-ink-3">Reading the scene…</div>}
      {staging?.error && <div className="px-2 py-1.5 text-rose-300">{staging.error}</div>}
      {staging && !staging.error && items.length === 0 && (
        <div className="px-2 py-1.5 text-ink-3">
          {staging.scenes.length > 0
            ? 'No staging prefabs in this scene. Pick a staging scene above.'
            : 'No staging prefabs in this scene. A staging prefab has a script that derives from SaturaStaging.'}
        </div>
      )}
      {items.length > 0 && (
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(200px,300px)_1fr] grid-rows-[minmax(0,1fr)] overflow-hidden">
          <div className="min-h-0 overflow-y-auto border-r border-hairline py-1" data-staging-list>
            {items.map((item) => (
              <div key={item.path} data-staging-item={item.group}>
                <div className="flex h-6 items-center gap-1.5 px-2 text-ink-2" data-ti-tip={item.prefab || item.path} onContextMenu={(e) => openMenu(e, item)}>
                  <UnityStagingPrefabIcon size={14} className="shrink-0 text-violet-300" />
                  {onItem ? (
                    <button
                      type="button"
                      data-staging-item-open
                      onClick={() => {
                        onItem(item.path, item.scene)
                        onFocusItem?.(item.path)
                      }}
                      className="min-w-0 cursor-pointer truncate text-left underline decoration-white/20 underline-offset-2 hover:text-ink hover:decoration-white/60"
                    >
                      {item.group}
                    </button>
                  ) : (
                    <span className="min-w-0 truncate">{item.group}</span>
                  )}
                  {item.scenarios.length === 0 && !posed.includes(item) && <span className="shrink-0 text-ink-3">no scenarios</span>}
                </div>
                {posed.includes(item) && (
                  <div
                    data-staging-poses={item.path}
                    data-staging-selected={poseItem === item ? 'yes' : undefined}
                    className={`flex h-6 cursor-default items-center gap-2 pl-[26px] pr-1.5 ${poseItem === item ? 'bg-sky-500/20' : 'hover:bg-white/5'}`}
                    onClick={() => {
                      setPicked(POSES + item.path)
                      if (board && board.name !== item.name) onBoard?.({ op: 'board', name: item.name })
                      onFocusItem?.(item.path)
                    }}
                    onContextMenu={(e) => openMenu(e, item)}
                    data-ti-tip="Key poses of this staging: pick a pose, drag its handles in the scene view, set the timings"
                  >
                    <PoseIcon size={13} className="shrink-0 text-violet-300" />
                    <span className="min-w-0 flex-1 truncate text-ink">Poses</span>
                    {board && board.name === item.name && board.dirty && <span className="h-[6px] w-[6px] shrink-0 rounded-full bg-amber-400" data-ti-tip="Unsaved pose changes" />}
                  </div>
                )}
                {item.scenarios.map((sc) => {
                  const running = stagingRunning(sc)
                  const r = sc.run
                  const blocked = !running && !!item.running && item.running !== sc.name
                  const selected = current?.sc.path === sc.path
                  const text = rowText(sc)
                  return (
                    <div
                      key={sc.path}
                      data-staging-scenario={sc.path}
                      data-staging-status={sc.queued ? 'queued' : r ? r.status : 'idle'}
                      data-staging-result={r?.result ?? ''}
                      data-staging-loop={sc.loop ? 'yes' : 'no'}
                      data-staging-video-file={r?.video || undefined}
                      data-staging-selected={selected ? 'yes' : undefined}
                      className={`flex h-6 items-center gap-2 pl-[26px] pr-1.5 ${selected ? 'bg-sky-500/20' : 'hover:bg-white/5'}`}
                      onClick={() => {
                        setPicked(sc.path)
                        onFocusItem?.(item.path)
                      }}
                      onContextMenu={(e) => openMenu(e, item, sc.path)}
                    >
                      <span data-staging-mark className="flex w-2 shrink-0 justify-center" data-ti-tip={resultTip(sc)}>
                        <span className={`h-[7px] w-[7px] rounded-full ${dotColor(sc)}`} />
                        <span className="sr-only">{mark(sc)}</span>
                      </span>
                      <span className="min-w-0 flex-1 truncate text-ink" data-ti-tip={sc.description || sc.name}>
                        {sc.label}
                      </span>
                      {sc.loop && <Repeat className="h-3 w-3 shrink-0 text-ink-3" aria-label="loops" />}
                      {text && <span className="shrink-0 tabular-nums text-amber-300">{text}</span>}
                      {running ? (
                        <button type="button" data-staging-stop={sc.path} className={iconBtn} onClick={() => onStop(sc.path)} data-ti-tip={sc.loop ? 'Stop the loop' : 'Stop this run'}>
                          <Square className="h-2.5 w-2.5 fill-current" />
                        </button>
                      ) : blocked ? (
                        <span className="h-5 w-5 shrink-0" data-ti-tip={`${item.group} runs one scenario at a time: ${stagingLabel(item.running)} is running`} />
                      ) : (
                        <button
                          type="button"
                          data-staging-run={sc.path}
                          className={iconBtn}
                          onClick={() => onRun(sc.path, item.path)}
                          data-ti-tip={sc.loop ? 'Run it. It loops until you stop it, and your inspector changes carry into the next pass.' : 'Run it on a fresh copy of this staging prefab'}
                        >
                          <Play className="h-3 w-3 fill-current" />
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
          {poseItem && board && onBoard ? (
            board.name === poseItem.name ? (
              <PoseBoard board={board} send={onBoard} onFrame={onFocusItem ? () => onFocusItem(poseItem.path) : undefined} />
            ) : (
              <div className="px-3 py-2 text-ink-3">Opening the poses of {poseItem.group}…</div>
            )
          ) : current ? (
            <Detail
              item={current.item}
              sc={current.sc}
              report={report}
              expanded={expanded}
              showPath={showPath}
              onShowPath={setShowPath}
              onExpand={setExpanded}
              onRun={onRun}
              onStop={onStop}
              onOpen={onOpen}
              onSource={onSource}
            />
          ) : (
            <div className="px-3 py-2 text-ink-3">No scenarios yet. Mark a coroutine on the staging script with [SaturaScenario].</div>
          )}
        </div>
      )}
    </div>
  )
}
