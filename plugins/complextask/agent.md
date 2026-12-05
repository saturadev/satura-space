# Complex Task

A live progress tab for a task that several Claude Code subagents carry out one step after another, with critics
between the steps. It is the user's overview of what the subagents are busy with, not a log: keep calls high-level. The process itself is the `/ai-gamedev-complextask` skill (in `.claude/skills/` of this
project): interview, a plan report, approval in chat, the steps, the critics, routing of their findings. This page is
the API the orchestrator and its subagents call to keep the tab current.

```js
const id = await complextask.create({ title: 'Grappling hook', kind: 'gameplay', brief: '…' })   // kind: gameplay | other
await plugins.open('complextask')                     // the status tab, attached to the calling agent's tab: one per agent, its newest task
await complextask.show(id, { title: 'Pick a rope look', html: '<style>…</style><div>…<img src="Assets/Ref/rope-a.png">…</div>' })   // a temporary visual block in the status, e.g. a questionnaire round
await complextask.hide(id)
await complextask.plan(id, { report: '.sspace/reports/complextask-<id>/report.tsx', steps: [
  { id: 'r1', title: 'Find rope and hook solutions', role: 'research', after: [] },
  { id: 'b1', title: 'Rough hook: aim, fire, pull', role: 'build', owns: ['Assets/Scripts/Hook/'] },
  { id: 'c1', title: 'Review the diff', role: 'critic-diff', after: ['b1'] },
  { id: 'c2', title: 'Play the hook scenarios', role: 'critic-gameplay', after: ['b1'] }
] })
await complextask.step(id, 'b1', 'running')
await complextask.log(id, 'Hook fires and attaches', 'b1')
await complextask.step(id, 'b1', 'done', 'Hook attaches to any collider in range')
const f = await complextask.finding(id, { step: 'c2', area: 'gameplay', severity: 'major', title: 'Pull overshoots the anchor', evidence: 'scenario HookPull: 1.8 m past', target: '< 0.2 m', files: ['Assets/Scripts/Hook/HookPull.cs'] })
const fix = await complextask.addStep(id, { title: 'Fix overshoot', role: 'fix', owns: ['Assets/Scripts/Hook/HookPull.cs'], before: 'v1' })
await complextask.resolve(id, f, 'routed', { fixStep: fix })   // one fix step takes a batch: resolve each finding of the batch to it
await complextask.finish(id, 'Hook playable, 2 polish findings left')
```

- Order: a step without `after` runs after the step listed before it; `after: []` starts at once; steps that share an
  `after` run in parallel. `after` may name only steps listed earlier. `addStep(id, { …, before: 'v1' })` takes v1's
  `after`, and v1 then runs after the new step. The tab draws the steps as a flowchart from `after`, parallel steps
  side by side.
- Roles: `research`, `build`, `logic`, `visual`, `fix`, `critic-diff`, `critic-gameplay`, `critic-visual`.
- Step status: `pending`, `running`, `done`, `failed`, `skipped`, `blocked`. A note is one line.
- Findings: `area` `logic` | `gameplay` | `visual`; `severity` `blocker` | `major` | `minor` | `polish`;
  status `open`, `routed`, `fixed`, `wontfix`, `regressed`.
- Also `start(id)`, `pause(id, why)`, `fail(id, why)`, `get(id?)` (the whole task, latest when no id) and `list()`.
- `archive(id)` / `unarchive(id)` move a task in and out of the Archived section of the Complex Task Manager; the user
  archives from there too. `remove(id)` deletes the task file for good (its reports stay): only when the user asks.
- The Complex Task Manager lists one card per agent (its newest task, earlier ones folded in), newest change first.
- The status tab opens by itself, empty, next to the agent tab as soon as `/ai-gamedev-complextask` starts
  (`attachOnSkill` in plugin.json), before any task exists; it shows the agent's live activity until `create()`.
- `show(id, { title, html })` puts one HTML block (sandboxed, scripts allowed, image `src` by project path) at the top
  of the status until `hide(id)`. It shows, it does not take answers: answers come from the
  questionnaire in chat.
- Calls return `ok` or an id. A subagent reports with these calls only; it never reads the tab or the task file.
- The state is `.sspace/complextask/<id>.json`, one file per task. Write to it only through these calls: they
  queue, so several subagents can report at once.
