import { defineHandle } from './registry'

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function shownTuner(): Element {
  const root = [...document.querySelectorAll('[data-tuner-tab]')].find((r) => r.getBoundingClientRect().width > 0)
  if (!root) throw new Error('No Tuner is shown: open a scene Tuner on the staging scene first.')
  return root
}

function panelOf(root: Element): Element | null {
  return root.querySelector('[data-tuner-staging]')
}

function attr(el: Element, name: string): string {
  return el.getAttribute(name) ?? ''
}

function readReport(root: Element | null): unknown {
  const rep = root?.querySelector('[data-staging-report]')
  if (!rep) return null
  return {
    path: attr(rep, 'data-staging-report'),
    run: Number(attr(rep, 'data-staging-report-run')),
    metrics: [...rep.querySelectorAll('[data-staging-metric]')].map((m) => ({
      name: attr(m, 'data-staging-metric'),
      value: Number(attr(m, 'data-value')),
      ok: attr(m, 'data-ok') === 'yes',
      prev: attr(m, 'data-prev') ? Number(attr(m, 'data-prev')) : null,
      text: (m.textContent ?? '').replace(/\s+/g, ' ').trim()
    })),
    charts: [...rep.querySelectorAll('[data-staging-chart]')].map((c) => ({
      name: attr(c, 'data-staging-chart'),
      points: Number(attr(c, 'data-points')),
      iterations: Number(attr(c, 'data-iterations')),
      checks: Number(attr(c, 'data-checks')),
      width: Math.round(c.getBoundingClientRect().width)
    })),
    steps: [...rep.querySelectorAll('[data-staging-step]')].map((s) => ({ name: attr(s, 'data-staging-step'), t: Number(attr(s, 'data-t')) })),
    stepChecks: [...rep.querySelectorAll('[data-staging-step-check]')].map((s) => attr(s, 'data-staging-step-check')),
    failAt: rep.querySelector('[data-staging-fail-at]')?.getAttribute('data-staging-fail-at') ?? null,
    snapshots: [...rep.querySelectorAll('[data-staging-snapshot]')].map((b) => attr(b, 'data-staging-snapshot'))
  }
}

function readPanel(root: Element): unknown {
  const panel = panelOf(root)
  const toggle = root.querySelector('[data-tuner-staging-toggle]')
  if (!panel) return { open: false, toggle: !!toggle }
  const detail = panel.querySelector('[data-staging-detail]')
  const scroll = detail?.querySelector('[data-staging-scroll]')
  const full = document.querySelector('[data-staging-full]')
  const pathToggle = detail?.querySelector('[data-staging-path-toggle]')
  return {
    open: true,
    playing: panel.getAttribute('data-staging-playing') === 'yes',
    scene: attr(panel, 'data-staging-open-scene'),
    scenes: attr(panel, 'data-staging-scenes').split('\n').filter(Boolean),
    selected: detail?.getAttribute('data-staging-detail') ?? null,
    expanded: panel.getAttribute('data-staging-expanded') === 'yes',
    trails: root.querySelector('[data-staging-trails]')?.getAttribute('data-staging-trails') ?? null,
    detail: detail
      ? {
          text: (detail.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 600),
          source: detail.querySelector('[data-staging-source]')?.getAttribute('data-staging-source') ?? null,
          video: detail.querySelector('[data-staging-video]')?.getAttribute('data-staging-video') ?? null,
          path: pathToggle ? attr(pathToggle, 'data-staging-path-toggle') : null,
          scroll: scroll ? { height: scroll.scrollHeight, client: scroll.clientHeight, top: Math.round(scroll.scrollTop), scrollable: scroll.scrollHeight > scroll.clientHeight + 1 } : null,
          report: readReport(detail)
        }
      : null,
    full: full ? { path: attr(full, 'data-staging-full'), report: readReport(full) } : null,
    items: [...panel.querySelectorAll('[data-staging-item]')].map((item) => ({
      group: item.getAttribute('data-staging-item'),
      scenarios: [...item.querySelectorAll('[data-staging-scenario]')].map((row) => ({
        path: row.getAttribute('data-staging-scenario'),
        status: row.getAttribute('data-staging-status'),
        result: row.getAttribute('data-staging-result') || null,
        loop: row.getAttribute('data-staging-loop') === 'yes',
        mark: (row.querySelector('[data-staging-mark]')?.textContent ?? '').trim(),
        tip: row.querySelector('[data-staging-mark]')?.getAttribute('data-ti-tip') ?? '',
        button: row.querySelector('[data-staging-stop]') ? 'stop' : row.querySelector('[data-staging-run]') ? 'run' : 'none',
        video: row.getAttribute('data-staging-video-file')
      }))
    }))
  }
}

async function openPanel(root: Element, open: boolean): Promise<void> {
  if (!!panelOf(root) === open) return
  const toggle = root.querySelector('[data-tuner-staging-toggle]') as HTMLButtonElement | null
  if (!toggle) throw new Error('This Tuner has no Staging button: open a scene Tuner.')
  toggle.click()
  for (let i = 0; i < 40 && !!panelOf(root) !== open; i++) await wait(50)
}

async function selectRow(root: Element, path: string): Promise<boolean> {
  for (let i = 0; i < 60; i++) {
    const row = panelOf(root)?.querySelector(`[data-staging-scenario="${CSS.escape(path)}"]`) as HTMLElement | null
    if (row) {
      if (row.getAttribute('data-staging-selected') !== 'yes') row.click()
      for (let k = 0; k < 20 && !panelOf(root)?.querySelector(`[data-staging-detail="${CSS.escape(path)}"]`); k++) await wait(50)
      return true
    }
    await wait(50)
  }
  return false
}

async function rowButton(path: string, kind: 'run' | 'stop' | 'video'): Promise<HTMLElement> {
  const root = shownTuner()
  await openPanel(root, true)
  const sel = `[data-staging-${kind}="${CSS.escape(path)}"]`
  if (kind === 'video') await selectRow(root, path)
  for (let i = 0; i < 60; i++) {
    const detail = panelOf(root)?.querySelector(`[data-staging-detail="${CSS.escape(path)}"]`)
    const btn = kind === 'video' ? (detail?.querySelector('[data-staging-video]') as HTMLElement | null) : (panelOf(root)?.querySelector(sel) as HTMLElement | null)
    if (btn) return btn
    await wait(50)
  }
  const known = [...(panelOf(root)?.querySelectorAll('[data-staging-scenario]') ?? [])].map((r) => r.getAttribute('data-staging-scenario'))
  throw new Error(`No ${kind} button for ${path} in the Staging panel. Scenarios: ${known.join(', ') || 'none'}`)
}

defineHandle({
  name: 'staging.state',
  side: 'renderer',
  description:
    "Reads the Staging panel of the shown Tuner: whether it is open, Play or Edit Mode, the open scene and every staging scene of the project, each staging prefab with its scenarios (path, status idle/queued/running/done/error/stopped, result pass/fail, the ✓/✗/— mark and its tooltip, loop, which button shows, and the video path), the selected scenario and what its report shows (metric tiles with value, range and delta, charts with points, overlaid iterations and check markers, steps, snapshots, the script line of a failure, the video, scroll size, the path toggle), the full-screen report if open, and the tracked path drawn in the scene view (trails:points:last screen point). Returns { open, playing, scene, scenes, selected, expanded, trails, detail, full, items }.",
  params: {},
  run() {
    return readPanel(shownTuner())
  }
})

defineHandle({
  name: 'staging.open',
  side: 'renderer',
  description: 'Opens or closes the Staging panel of the shown Tuner by clicking its toolbar button, like a user. open: true or false. Returns the panel state.',
  params: { open: true },
  async run(p) {
    const root = shownTuner()
    await openPanel(root, p.open !== false)
    await wait(300)
    return readPanel(root)
  }
})

defineHandle({
  name: 'staging.run',
  side: 'renderer',
  description:
    'Clicks ▶ on a scenario in the Staging panel (opening the panel first). path is the scenario path, like DoorStaging/OpensWhenPlayerWalksIn. In Edit Mode the editor enters Play first. Returns the panel state right after the click; read staging.state again for the result.',
  params: { path: '' },
  async run(p) {
    const btn = await rowButton(String(p.path), 'run')
    btn.click()
    await wait(400)
    return readPanel(shownTuner())
  }
})

defineHandle({
  name: 'staging.stop',
  side: 'renderer',
  description: 'Clicks the stop button of a running scenario (a loop, or a run still going) in the Staging panel. path is the scenario path. Returns the panel state after the click.',
  params: { path: '' },
  async run(p) {
    const btn = await rowButton(String(p.path), 'stop')
    btn.click()
    await wait(400)
    return readPanel(shownTuner())
  }
})

defineHandle({
  name: 'staging.select',
  side: 'renderer',
  description: 'Clicks a scenario row in the Staging panel, which shows its report on the right: result, time, loop counts, the failed check with its script line, metrics, charts, steps, snapshots and the video of an agent run. path is the scenario path. Returns the panel state.',
  params: { path: '' },
  async run(p) {
    const root = shownTuner()
    await openPanel(root, true)
    if (!(await selectRow(root, String(p.path)))) throw new Error(`No scenario ${p.path} in the Staging panel.`)
    await wait(100)
    return readPanel(root)
  }
})

defineHandle({
  name: 'staging.video',
  side: 'renderer',
  description: "Clicks the video link of a scenario's last run in the Staging panel, which opens the video in the app. path is the scenario path. Returns the video file path.",
  params: { path: '' },
  async run(p) {
    const btn = await rowButton(String(p.path), 'video')
    const file = btn.getAttribute('data-staging-video')
    btn.click()
    return { video: file }
  }
})

async function waitFor<T>(get: () => T | null | undefined, tries = 40): Promise<T | null> {
  for (let i = 0; i < tries; i++) {
    const v = get()
    if (v) return v
    await wait(50)
  }
  return null
}

defineHandle({
  name: 'staging.scene',
  side: 'renderer',
  description:
    "Opens another staging scene from the Staging panel header: clicks the scene name, then the scene in the list. path is the scene asset path, like Assets/Staging/DoorsScene.unity. Unsaved changes ask first, as for any scene switch. Returns the panel state right after the click; read staging.state again once the scene has loaded.",
  params: { path: '' },
  async run(p) {
    const root = shownTuner()
    await openPanel(root, true)
    const want = String(p.path)
    const sw = (await waitFor(() => panelOf(root)?.querySelector('[data-staging-scene-switch]') as HTMLElement | null)) as HTMLElement | null
    if (!sw) throw new Error('The Staging panel shows no scene switch: this project has no other staging scene.')
    if (!document.querySelector('[data-staging-scene-menu]')) sw.click()
    const item = (await waitFor(() => document.querySelector(`[data-staging-scene="${CSS.escape(want)}"]`) as HTMLElement | null)) as HTMLElement | null
    if (!item) {
      const known = [...document.querySelectorAll('[data-staging-scene]')].map((e) => e.getAttribute('data-staging-scene'))
      throw new Error(`No staging scene ${want}. Staging scenes: ${known.join(', ') || 'none'}`)
    }
    item.click()
    await wait(300)
    return readPanel(root)
  }
})

defineHandle({
  name: 'staging.expand',
  side: 'renderer',
  description: "Shows the selected scenario's report full screen (open: true) by clicking its expand button, or closes the full-screen report (open: false) with its close button. Returns the panel state.",
  params: { open: true },
  async run(p) {
    const root = shownTuner()
    const open = p.open !== false
    if (open) {
      const btn = panelOf(root)?.querySelector('[data-staging-expand]') as HTMLElement | null
      if (!btn) throw new Error('No expand button: select a scenario that has a report.')
      btn.click()
      await waitFor(() => document.querySelector('[data-staging-full]'))
    } else {
      const close = document.querySelector('[data-report-overlay="staging"] [data-fs-close]') as HTMLElement | null
      close?.click()
      await waitFor(() => (document.querySelector('[data-staging-full]') ? null : true))
    }
    await wait(150)
    return readPanel(root)
  }
})

defineHandle({
  name: 'staging.path',
  side: 'renderer',
  description: "Shows or hides the tracked path of the selected scenario in the scene view by clicking the Path toggle of its report. show: true or false. Returns the panel state.",
  params: { show: true },
  async run(p) {
    const root = shownTuner()
    const btn = panelOf(root)?.querySelector('[data-staging-path-toggle]') as HTMLElement | null
    if (!btn) throw new Error('No Path toggle: the selected scenario tracks no object (Track).')
    if ((btn.getAttribute('data-staging-path-toggle') === 'on') !== (p.show !== false)) btn.click()
    await wait(200)
    return readPanel(root)
  }
})

defineHandle({
  name: 'staging.snapshot',
  side: 'renderer',
  description: "Clicks a snapshot in the filmstrip of the selected scenario's report, which opens the image in the app. index counts from 0, in the order shown. Returns the image path.",
  params: { index: 0 },
  async run(p) {
    const root = shownTuner()
    const list = [...(panelOf(root)?.querySelectorAll('[data-staging-snapshot]') ?? [])] as HTMLElement[]
    const btn = list[Number(p.index) || 0]
    if (!btn) throw new Error(`No snapshot ${p.index}: the report shows ${list.length}.`)
    btn.click()
    return { snapshot: btn.getAttribute('data-staging-snapshot') }
  }
})

function readPoses(root: Element): unknown {
  const panel = panelOf(root)
  const rows = [...(panel?.querySelectorAll('[data-staging-poses]') ?? [])].map((r) => ({ item: attr(r, 'data-staging-poses'), selected: r.getAttribute('data-staging-selected') === 'yes' }))
  const b = panel?.querySelector('[data-pose-board]')
  if (!b) return { open: !!panel, rows, board: null }
  const boxes = [...b.querySelectorAll('[data-pose-box]')].map((x) => ({ id: attr(x, 'data-pose-box'), value: Number(attr(x, 'data-value')), text: (x.textContent ?? '').replace(/\s+/g, ' ').trim() }))
  return {
    open: true,
    rows,
    board: {
      name: attr(b, 'data-pose-board'),
      key: attr(b, 'data-pose-key'),
      group: attr(b, 'data-pose-group'),
      hold: attr(b, 'data-pose-hold'),
      heldOn: attr(b, 'data-pose-held'),
      running: attr(b, 'data-pose-running') === 'yes',
      playMode: attr(b, 'data-pose-play-mode') === 'yes',
      dirty: attr(b, 'data-pose-dirty') === 'yes',
      eye: attr(b, 'data-pose-eye'),
      undo: Number(attr(b, 'data-pose-undo')),
      redo: Number(attr(b, 'data-pose-redo')),
      speed: Number(attr(b, 'data-pose-speed')),
      variant: Number(attr(b, 'data-pose-variant')),
      error: attr(b, 'data-pose-error'),
      variants: [...b.querySelectorAll('[data-pose-variant-chip]')].map((x) => (x.textContent ?? '').trim()),
      keys: [...b.querySelectorAll('[data-pose-key-pill]')].map((x) => ({ id: attr(x, 'data-pose-key-pill'), title: (x.textContent ?? '').trim(), state: attr(x, 'data-pose-key-state'), chosen: x.getAttribute('aria-pressed') === 'true' })),
      groups: [...b.querySelectorAll('[data-pose-group-chip]')].map((x) => ({ id: attr(x, 'data-pose-group-chip'), title: (x.textContent ?? '').trim(), chosen: x.getAttribute('aria-pressed') === 'true' })),
      buttons: [...b.querySelectorAll('[data-pose-btn]')].map((x) => ({ name: attr(x, 'data-pose-btn'), enabled: !(x as HTMLButtonElement).disabled, text: (x.textContent ?? '').trim() })),
      boxes,
      sliders: [...b.querySelectorAll('[data-pose-slider-group]')].map((g) => ({
        group: attr(g, 'data-pose-slider-group'),
        color: attr(g, 'data-pose-slider-color'),
        rows: [...g.querySelectorAll('[data-pose-slider]')].map((x) => ({ id: attr(x, 'data-pose-slider'), value: Number(attr(x, 'data-value')), text: (x.textContent ?? '').replace(/\s+/g, ' ').trim() }))
      })),
      crowd: attr(b, 'data-pose-crowd-list') ? attr(b, 'data-pose-crowd-list').split('\n') : [],
      still: [...b.querySelectorAll('[data-pose-still-text] > span')].map((x) => (x.textContent ?? '').trim()),
      stillIds: attr(b, 'data-pose-still-list') ? attr(b, 'data-pose-still-list').split('\n') : [],
      selected: attr(b, 'data-pose-selected-id'),
      drawn: attr(b, 'data-pose-drawn') ? attr(b, 'data-pose-drawn').split('\n') : [],
      dots: Number(attr(b, 'data-pose-dots') || 0),
      check: { state: attr(b, 'data-pose-check'), text: (b.querySelector('[data-pose-check-text]')?.getAttribute('data-pose-check-text') ?? '').trim() },
      status: (b.querySelector('[data-pose-status]')?.textContent ?? '').trim(),
      hint: (b.querySelector('[data-pose-hint]')?.textContent ?? '').trim()
    }
  }
}

const POSE_TARGETS: Record<string, string> = { key: 'data-pose-key-pill', group: 'data-pose-group-chip', variant: 'data-pose-variant-chip', btn: 'data-pose-btn', speed: 'data-pose-speed-chip', row: 'data-staging-poses' }

defineHandle({
  name: 'staging.poses',
  side: 'renderer',
  description:
    'Reads the pose board of the Staging panel in the shown Tuner: the Poses rows (one per staging prefab that declares poses) and, when one is selected, its board: the staging, the chosen key pose and group, the pose it holds on, running and Play Mode, unsaved changes, undo and redo counts, speed, the variants, the key pose pills with their state (held, going, live), the groups, which buttons show and are enabled, the timing boxes with their values, the slider rows by group with the group colour (sliders), the handles that crowd one another in the scene view (crowd), the values the board saw change nothing you can see (still, stillIds), the selected handle or slider (selected), the 3D handles and slider dots the scene view draws now (drawn, dots), the last value check (check), the status and the hint line. Returns { open, rows, board }.',
  params: {},
  run() {
    return readPoses(shownTuner())
  }
})

defineHandle({
  name: 'staging.poseClick',
  side: 'renderer',
  description:
    "Clicks one control of the pose board like a user. target is kind:value: 'row:<staging path>' (the Poses row of a staging prefab), 'key:<id>' (a key pose pill), 'group:<id>', 'variant:<index>', 'speed:<value>' (1, 0.5, 0.25, 0.1, 0) or 'btn:<name>' (play, stop, hold, resume, next, replay, act, undo, redo, save, labels, eye, check). Opens the Staging panel first. Returns the pose board state after the click.",
  params: { target: '' },
  async run(p) {
    const root = shownTuner()
    await openPanel(root, true)
    const raw = String(p.target)
    const cut = raw.indexOf(':')
    const kind = cut < 0 ? raw : raw.slice(0, cut)
    const value = cut < 0 ? '' : raw.slice(cut + 1)
    const name = POSE_TARGETS[kind]
    if (!name) throw new Error(`Unknown target kind '${kind}'. Use row, key, group, variant, speed or btn.`)
    const el = (await waitFor(() => panelOf(root)?.querySelector(`[${name}="${CSS.escape(value)}"]`) as HTMLElement | null)) as HTMLElement | null
    if (!el) {
      const known = [...(panelOf(root)?.querySelectorAll(`[${name}]`) ?? [])].map((e) => e.getAttribute(name))
      throw new Error(`No ${kind} '${value}' on the pose board. There: ${known.join(', ') || 'none'}`)
    }
    if ((el as HTMLButtonElement).disabled) throw new Error(`${raw} is disabled right now.`)
    el.click()
    await wait(500)
    return readPoses(root)
  }
})

defineHandle({
  name: 'staging.poseSet',
  side: 'renderer',
  description:
    'Types a value into a timing box or a slider row of the pose board, the way a double-click (box) or a click on the value (slider) and Enter do. id is a box id (boxes[].id) or a slider id (sliders[].rows[].id) from staging.poses; value is the number as shown (seconds, or the unit of the row). Returns the pose board state after it.',
  params: { id: '', value: 0 },
  async run(p) {
    const root = shownTuner()
    const id = String(p.id)
    const box = (panelOf(root)?.querySelector(`[data-pose-box="${CSS.escape(id)}"]`) ?? panelOf(root)?.querySelector(`[data-pose-slider="${CSS.escape(id)}"]`)) as HTMLElement | null
    if (!box) {
      const known = [...(panelOf(root)?.querySelectorAll('[data-pose-box], [data-pose-slider]') ?? [])].map((e) => e.getAttribute('data-pose-box') ?? e.getAttribute('data-pose-slider'))
      throw new Error(`No box or slider '${id}' on the pose board. There: ${known.join(', ') || 'none'}`)
    }
    const valueBtn = box.querySelector('[data-pose-slider-value]') as HTMLElement | null
    if (valueBtn) valueBtn.click()
    else box.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    const input = (await waitFor(() => box.querySelector('input') as HTMLInputElement | null)) as HTMLInputElement | null
    if (!input) throw new Error('The box did not open for typing.')
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    setter?.call(input, String(p.value))
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await wait(500)
    return readPoses(root)
  }
})

defineHandle({
  name: 'staging.poseCheck',
  side: 'renderer',
  description:
    'Presses the check button of the shown pose board and waits for it: every value of every key pose is changed for a moment while the subject holds on its key, and the board measures how far the pose moved. Returns { text, still, stillIds, board } where still lists the values that change nothing you can see; the per-value millimetres are in the editor log line "[poses] <staging> check:". wait is the most it waits, in seconds.',
  params: { wait: 120 },
  async run(p) {
    const root = shownTuner()
    await openPanel(root, true)
    const board = () => panelOf(root)?.querySelector('[data-pose-board]') ?? null
    const btn = (await waitFor(() => board()?.querySelector('[data-pose-btn="check"]') as HTMLButtonElement | null)) as HTMLButtonElement | null
    if (!btn) throw new Error('The pose board shows no check button: pick a staging with poses first.')
    if (btn.disabled) throw new Error('A check is already running.')
    btn.click()
    const until = Date.now() + Math.max(5, Number(p.wait) || 120) * 1000
    for (let i = 0; i < 30 && board()?.getAttribute('data-pose-check') !== 'running'; i++) await wait(100)
    while (Date.now() < until && board()?.getAttribute('data-pose-check') === 'running') await wait(250)
    const out = readPoses(root) as { board?: { still?: string[]; stillIds?: string[]; check?: { text: string } } }
    return { text: out.board?.check?.text ?? '', still: out.board?.still ?? [], stillIds: out.board?.stillIds ?? [], board: out.board ?? null }
  }
})

defineHandle({
  name: 'staging.poseDrag',
  side: 'renderer',
  description:
    'Drags a slider row of the pose board with the pointer like a user, from where it is to value (the raw value, as data-value and sliders[].rows[].value show it), in steps moves, waiting pause ms between moves, then lets go. Returns the values the row showed after each move (shown) and the pose board state after it.',
  params: { id: '', value: 0, steps: 8, pause: 80 },
  async run(p) {
    const root = shownTuner()
    const id = String(p.id)
    const row = panelOf(root)?.querySelector(`[data-pose-slider="${CSS.escape(id)}"]`) as HTMLElement | null
    if (!row) throw new Error(`No slider '${id}' on the pose board.`)
    const track = row.querySelector('[data-pose-slider-track]') as HTMLElement | null
    if (!track) throw new Error(`The slider '${id}' is a switch: use staging.poseSet.`)
    const r = track.getBoundingClientRect()
    const shownText = (): string => (row.querySelector('[data-pose-slider-value]')?.textContent ?? '').trim()
    const from = Number(row.getAttribute('data-value'))
    const to = Number(p.value)
    const share = (v: number): number => {
      const lo = Number(row.getAttribute('data-min'))
      const hi = Number(row.getAttribute('data-max'))
      return hi > lo ? Math.min(1, Math.max(0, (v - lo) / (hi - lo))) : 0
    }
    const x0 = r.left + share(from) * r.width
    const x1 = r.left + share(to) * r.width
    const y = r.top + r.height / 2
    const opts = (x: number): PointerEventInit => ({ bubbles: true, pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: x, clientY: y, isPrimary: true })
    track.dispatchEvent(new PointerEvent('pointerdown', opts(x0)))
    const shown: string[] = []
    const steps = Math.max(1, Math.min(60, Number(p.steps) || 8))
    for (let i = 1; i <= steps; i++) {
      track.dispatchEvent(new PointerEvent('pointermove', opts(x0 + ((x1 - x0) * i) / steps)))
      await wait(Math.max(0, Number(p.pause) || 0))
      shown.push(shownText())
    }
    track.dispatchEvent(new PointerEvent('pointerup', { ...opts(x1), buttons: 0 }))
    await wait(500)
    return { shown, board: readPoses(root) }
  }
})
