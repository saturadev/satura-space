# Complex Task

A live progress tab for a task carried out step by step, by the agent alone or by Claude Code subagents, with optional
critics between the steps. It is the user's overview of what the subagents are busy with, not a log: keep calls high-level. The process itself is the `/ai-gamedev-complextask` skill (in `.claude/skills/` of this
project): interview, a plan report, approval in chat, the steps, the critics, routing of their findings. This page is
the API the orchestrator and its subagents call to keep the tab current.

```js
const id = await complextask.create({ title: 'Grappling hook', kind: 'gameplay', brief: '…' })   // kind: gameplay | other
await plugins.open('complextask')                     // the status tab, attached to the calling agent's tab: one per agent, its newest task
await complextask.show(id, { title: 'Camera', options: [                 // a questionnaire round as cards, one per option
  { label: 'Third-person 3D', scene: "floor(); player(); crate(40, 10); camera([-62, 58, 46], { to: [8, 18, 0] })" },
  { label: 'Top-down', scene: "floor(); player(); crate(40, 10); camera([0, 80, 0], { to: [0, 0, 0], fw: 120, fh: 86 })" }
] })
await complextask.hide(id, 'Third-person 3D')            // after each answer: highlights the pick for a moment, then hides
await complextask.plan(id, { report: '.sspace/reports/complextask-<id>/report.tsx', steps: [
  { id: 'r1', title: 'Find rope and hook solutions', role: 'research', after: [] },
  { id: 'ref1', title: 'Hook and rope look, locked', role: 'reference', owns: ['.sspace/reports/complextask-<id>/refs/'] },
  { id: 'b1', title: 'Rough hook: aim, fire, pull', role: 'builder', round: 1, owns: ['Assets/Scripts/Hook/'] },
  { id: 'c1', title: 'Diff and hook scenarios', role: 'critic', metrics: ['code', 'gameplay'], round: 1, after: ['b1'] },
  { id: 'c2', title: 'Rope look vs the locked refs', role: 'critic', metrics: ['style', 'motion'], round: 1, after: ['b1'] }
] })
await complextask.step(id, 'b1', 'running')
await complextask.log(id, 'Round 1 builders started: hook and rope')   // orchestrator milestone
await complextask.log(id, 'Hook fires and attaches', 'b1', 40)       // subagent milestone of step b1, 40% done
await complextask.step(id, 'b1', 'done', 'Hook attaches to any collider in range')
const f = await complextask.finding(id, { step: 'c1', metric: 'gameplay', severity: 'major', title: 'Pull overshoots the anchor', evidence: 'scenario HookPull: 1.8 m past', target: '< 0.2 m', files: ['Assets/Scripts/Hook/HookPull.cs'] })
const b2 = await complextask.addStep(id, { title: 'Round 2: pull stops at the anchor, rope sag', role: 'builder', round: 2, owns: ['Assets/Scripts/Hook/'] })
await complextask.editStep(id, 'c2', { title: 'Rope look and swing vs the refs', metrics: ['style', 'motion', 'design'] })   // any field, id too
await complextask.removeStep(id, 'c1')                   // gone from the plan; steps after it take its after
await complextask.resolve(id, f, 'routed', { fixStep: b2 })   // the next round's builder takes the findings
await complextask.finish(id, 'Hook playable, 2 polish findings left')
```

- The plan changes any way, any time, whenever the user asks: `plan()` again with the whole new list replaces it
  (steps that keep their id keep their status, note and timing; steps left out are removed), or `addStep`,
  `editStep` and `removeStep` for one step. Remove a dropped step; never leave it as `skipped` to fake a change.
- Order: a step without `after` runs after the step listed before it; `after: []` starts at once; steps that share an
  `after` run in parallel. `after` may name only steps listed earlier. `addStep(id, { …, before: 'v1' })` takes v1's
  `after`, and v1 then runs after the new step. The tab draws the steps as a flowchart from `after`, parallel steps
  side by side.
- Roles: `research`, `reference`, `builder`, `tools`, `critic`. A critic step needs `metrics`: `code`, `gameplay`,
  `style`, `design`, `motion`, `performance`. `round` (1, 2, …) groups steps into build and review rounds.
- Step status: `pending`, `running`, `done`, `failed`, `skipped`, `blocked`. A note is one line.
- Findings: `metric` (one of the critic's metrics); `severity` `blocker` | `major` | `minor` | `polish`;
  status `open`, `routed`, `fixed`, `wontfix`, `regressed`, `reverted`.
- Also `start(id)`, `pause(id, why)`, `fail(id, why)`, `get(id?)` (the whole task, latest when no id) and `list()`.
- `archive(id)` / `unarchive(id)` move a task in and out of the Archived section of the Complex Task Manager; the user
  archives from there too. `remove(id)` deletes the task file for good (its reports stay): only when the user asks.
- The Complex Task Manager lists one card per agent (its newest task, earlier ones folded in), newest change first.
- The status tab opens by itself, empty, next to the agent tab as soon as `/ai-gamedev-complextask` starts
  (`attachOnSkill` in plugin.json), before any task exists; it shows the agent's live activity until `create()`.
- `show(id, { title, options, view? })` puts one card per option at the top of the status until `hide`. It shows, it
  does not take answers: answers come from the questionnaire in chat. Each `scene` is a list of kit calls (nothing
  else: no variables or loops), drawn as a calm, slowly swaying 3D wireframe, white on black. Units: the floor is y = 0,
  y is up, a scene spans about ±70 x and z and 0 to 90 y. The calls (`o` is optional; `{ hot: true }` draws the part
  the options differ in, in the accent colour, `{ dim: true }` faint, `{ w }` line width):
  `floor(w = 140, d = 100, o)`, `player(x, z, { h, r, y })`, `crate(x, z, size, { y })`, `box([x, y, z], [w, h, d])`,
  `ring(x, z, r)` on the floor, `circle([x, y, z], r, { fill })` and `rect([x, y, z], w, h, { r, fill })` facing front,
  `line(points, { closed })`, `dash(a, b)`, `arrow(points)`, `arc(a, b, height)` gives the points of a jump arc
  (`arrow(arc([-50, 36, 0], [0, 76, 0], 14))`), `camera([x, y, z], { to, fw, fh })` with its view frustum,
  `key(x, y, 'W', { wide })` a key cap, `label('JUMP', [x, y, z], { size })`, `view({ rx, ry, zoom, sway, y })` the
  angle in degrees (default -20, -35), zoom, sway amplitude and the height the view centres on. A scene that does not
  parse is refused with the reason. `show(id, { title, html })` instead puts one static HTML block (sandboxed, image
  `src` by project path) for options that are real assets.
- `log(id, text)` is the orchestrator's own log, the status report the user reads: one line per key milestone
  (plan approved, round started or finished, findings routed, a replan and why, task done). `log(id, text, step, pct)`
  is a subagent's milestone in its step card, with how much of the step is done (0–100). Step and task changes are
  not logged by the other calls; the flowchart shows them.
- Calls return `ok` or an id. A subagent reports with these calls only; it never reads the tab or the task file.
- The state is `.sspace/complextask/<id>.json`, one file per task. Write to it only through these calls: they
  queue, so several subagents can report at once.
