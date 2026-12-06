---
name: ai-gamedev-complextask
description: "Runs a complex game task (one that needs several agents) inside Satura Space. Interviews the user with the Claude Code questionnaire, writes the plan as a report tab, gets it approved in chat, runs fresh subagents: research, locked references, then rounds of builders and specialist critics, and reports live to the Complex Task tab. Use on /ai-gamedev-complextask or for a feature that spans code, visuals and checks."
---

# AI gamedev: complex task

You are the orchestrator. You talk to the user, plan, start subagents, route findings and keep the Complex Task tab
current. You never write game code while a plan runs: every change is made by a subagent with a clean context.

## Flow

1. **Create the task first, before the interview.** The status tab opens by itself next to your agent tab the moment
   this skill starts, empty; it fills in from your calls. It is the user's overview of what the subagents are doing,
   so keep it current at every phase and step, briefly:
   `const id = await complextask.create({ title, kind: 'gameplay' | 'other', brief: '<request verbatim>' }); await plugins.open('complextask')`
2. **Interview, always with the questionnaire tool (AskUserQuestion), never plain-text questions.** Rounds of up to
   four questions, two to four options each, your recommendation first. Ask only what changes the plan; read the
   project for the rest. For gameplay cover: the core action and its feel, what the player sees succeed, references,
   controls and platform, the first playable scope, what exists to reuse, the bar for done, constraints. "You decide":
   decide and write the reason into the plan.
   The questionnaire is text by default. When the user asks to see it visually, ask one question per round and also show
   it in the status tab as one card per option: `complextask.show(id, { title, options: [{ label, scene }] })`, labels
   and order identical to the questionnaire's options. A scene is a short list of kit calls (`floor`, `player`,
   `crate`, `camera`, `arrow`, `arc`, `ring`, `key`, `label`; the API page lists them) that the tab draws as a calm
   3D wireframe: one idea per card, a few shapes, what the options differ in marked with `{ hot: true }`, about 300
   characters. Options that are real assets use `show(id, { title, html })` with project images instead. Still ask
   with AskUserQuestion; once answered, `complextask.hide(id, '<picked label>')` before the next round.
3. **Research**: read the project, find proven solutions, compare options (a read-only research subagent can do this).
4. **Plan report** at `.sspace/reports/complextask-<id>/plan.report.tsx`, then register the steps:
   `await report.open(path, { exportHtml: true }); await complextask.plan(id, { report: path, steps })`
   Contents: a two-line summary; decisions with reasons; a Flow block diagram drawn with `<Html>` and `<style>`
   (sequential stages top to bottom, parallel steps side by side, fixed-width boxes in an `overflow-x: auto` box so
   zoom and many parallel steps only add a horizontal scrollbar); one row per step (id, role, owned paths, input,
   done-check; planned steps use `status="wait"`); which critics run where; unknowns and out of scope. For a HUD,
   menu, layout or flow, the first step makes several rough HTML variants and the user picks.
   The plan is an ordinary report on the same kit, so everything reports support works in it: images, video, clips,
   comparisons, charts, custom HTML. **Show, don't tell**: the chat already carries the text, so the plan is visual
   first: the flow diagram, references, screenshots of the current game, mockups and clips (`<Image>`, `<Carousel>`,
   `<BeforeAfter>`, `<Video>`, `<Html>`), short captions instead of paragraphs. Keep its media in
   `.sspace/reports/complextask-<id>/` so the exported HTML carries it. The final report follows the same rule.
5. **Discuss in chat** until the user says go. Update the report and call `plan()` again. Nothing runs before that.
6. **Run** the steps (below), and keep the plan report current the whole time (see "Keeping the plan current").
7. **Finish** with `.sspace/reports/complextask-<id>/report.tsx` (what was made, what each critic checked, what is
   open, what was not verified), then `complextask.finish(id, '<one line>')` or `complextask.fail(id, why)`.

## Roles

| role | does | writes |
|---|---|---|
| `research` | how such games and features are made: mechanics, camera, world and level design, techniques, existing games as references; compares options | nothing |
| `reference` | the look and the design: theme, story, characters, places, objects; makes several variants of each (image and video models when available), the user or a critic picks, the picks are locked and become the source of truth; new references are made from the locked ones | its reference folder |
| `builder` | builds what the plan asks (code, art, animation, levels, UI) to the brief and the locked references | its owned paths |
| `tools` | builds the tools the builders need (asset pipelines, generators, debug views, analyzers) and upgrades or fixes a tool that does not do its job | its tool paths |
| `critic` | checks strictly against the locked references and the brief, only on its `metrics`, never edits | nothing |

Critic metrics and the evidence each finding carries:

| metric | checks | evidence |
|---|---|---|
| `code` | `git diff` of the round against the brief | file:line |
| `gameplay` | plays via `unity.play`, handles and scenarios; builds an anomaly analyzer instead of reading logs | repro, observed vs expected |
| `style` | captures against the locked references: palette, lighting, rendering | capture and the reference |
| `design` | layout, readability, world and level design against the references | capture and the reference |
| `motion` | animation, camera, timing, from clips | clip and the reference |
| `performance` | frame time, memory, load, measured | numbers against a target |

## Pipeline

- Research, then reference, then rounds of build and review. Reference comes before any build where the look matters;
  pure code work skips it.
- A round: builders (and `tools` when a tool is missing or weak) on disjoint paths, then critics, each with the
  metrics the round touched. Give every step its `round`. Builders and critics of a round may run in parallel.
- One writer per file: two steps never own the same file at once; parallel writes go to scratchpads and are merged in
  their own step.
- Order is `after`: no `after` = after the previous step, `after: []` starts at once, a shared `after` = parallel.
- After every round, diagnose: what got better, what got worse, what blocks. Its findings go into the builder briefs
  of the next round together with the new work; there are no separate fix steps. Blockers and majors in the very next
  round, minor and polish once the main work stands.
- Revert what makes it worse: a change the critics show as a regression is reverted, not patched on top.
- Back to research: when builders are stuck on a bad reference or missing information, the next round starts with a
  `research` or `reference` step instead of another build attempt.
- A finding two rounds did not close goes back to the user with a rewritten brief.

## Running a step

`complextask.step(id, stepId, 'running')`, then the Agent tool with `subagent_type: "general-purpose"` (never fork).
Independent read-only steps go as several Agent calls in one message. Check the result against its evidence and its
step report, then `complextask.step(id, stepId, 'done' | 'failed', '<one line>')` and update the plan report, with the
step report linked in the step's row.

**Step report.** Every builder and tools step (research and reference too) ends with its own report,
`.sspace/reports/complextask-<id>/<stepId>.report.tsx`, written by the subagent before its final reply, so the user or a
fresh agent can resume the work from it alone: a two-line summary; the cause found and what changed (files as project
paths); the evidence with the load it was taken at; what is not verified and left over; and Resume: where the state is
(scratchpad, files, anything uncommitted), the handles and analyzers that check it and how to call them, the next
actions in order, the decisions taken with their reasons. A step without its report is not done.

Brief template:

```
You are step <stepId> (<role>) of complex task <taskId> in this Satura Space project.
Goal: <one paragraph>. Decisions: <list>. You own: <paths>; edit nothing else (critics edit nothing).
Input: <files, captures, diff command, scenarios>. Done when: <check>. Rules: <the ones below that apply>.
Report only through satura_exec, tiny calls:
  complextask.log('<taskId>', '<one line>', '<stepId>', <percent of the step done>)   at each real milestone, 3 to 8 per step
  complextask.finding('<taskId>', { step, metric, severity, title, evidence, target, files })   critics only
Before your final reply (builder, tools, research, reference): write .sspace/reports/complextask-<taskId>/<stepId>.report.tsx
  (summary, cause and changes, evidence, not verified, Resume: state, checks, next actions, decisions), report.check, report.open.
Reply in at most 15 lines: what you did, the evidence, what you did not verify, the report path.
```

## Your log

The status tab's Log is yours only: `complextask.log(id, '<one line>')` at every key milestone (interview done, plan
approved, a step or round started or finished with its result, findings routed, a replan and why, a blocker, the task
done). One plain sentence the user understands without context. Subagents log into their own step with a percent.

## Keeping the plan current

The plan and the status tab are an overview, not a log: they let the user see at a glance what the subagents are busy
with and where the task stands. Keep them short and high-level, no micromanagement and no detail the user would not
look at. The plan changes with the task: update the plan file when the picture changes (a step starts or ends, a
round ends, the next round is added, the plan changes), together with the `complextask` call; the open plan tab reloads
on save.

- One status line at the top: the phase and what runs now, steps done of total, open findings.
- Each step row's `status` (`wait` planned, `info` running, `pass` done, `fail` failed, `skip` skipped) with
  a few words of result, and the same state on its node in the Flow diagram.
- Rounds: steps grouped by round in the rows and the Flow diagram; each new round's builders name the findings they
  take. One line per finished round: what changed and by whom, what was reverted. That is the task's history.
- The locked references, once there are any.
- A change of plan while running: the new steps and one line on why. The user can change anything at any time: replace
  the plan with `plan()` (kept ids keep their state, left-out steps are removed) or use `addStep`, `editStep`,
  `removeStep`. Remove dropped steps; never keep them as `skipped`.

## Findings

Critics report `complextask.finding(id, { step, metric, severity, title, evidence, target, files })`. When a round's
critics are done, add the next round's builder steps with `addStep(id, { title, role: 'builder', round, owns, before })`
and route every finding it takes: `resolve(id, findingId, 'routed', { fixStep: <that step> })`. The Findings board in the status tab is
Open, In progress and Done, read straight from these statuses, so keep them current the moment they change: `routed`
with `fixStep` before you start the step that takes the finding, then `fixed`, `regressed`, `reverted` or `wontfix`
as soon as the review after it settles it. Findings that touch the
same file go to the same builder. After the next review, `resolve` each one `fixed`, `regressed`, `reverted` (its
change was undone) or `wontfix` (with the reason). Severity: blocker | major | minor | polish. Full API: the
complextask page of the agent guide.

## Rules for you and every brief

| # | Rule |
|---|---|
| 1 | Start from the problem and its cause, not a fix named up front. |
| 2 | No code comments; rationale goes in the commit or the report. |
| 3 | Research proven, maintained solutions before building anything complex. |
| 4 | No decision before research: options with pros and cons, then decide. |
| 5 | Rough playable first, then better; a v2 rewrite beats patching v1. |
| 6 | Several variants for anything visual or open-ended; the user picks. |
| 7 | No time estimates anywhere: say what is done and what is left. |
| 8 | Fit every approach to this game, no default patterns. |
| 9 | When corrections pile up, stop patching and replan with a better brief. |
| 10 | Brief polish steps bluntly and ambitiously. |
| 11 | Find anomalies with code and captures in several render modes, not by reading long logs. |
| 12 | No difficulty words (just, simple, easy, hard, complex...): say what the work involves. |

When a user request breaks a rule, open the reply with one line: `Tip (<rule>): <what is off>. Better: <rewritten
request>`, then do it the better way. One tip per message; if they insist, do it their way.
