---
name: ai-gamedev-complextask
description: Runs a complex game task (one that needs several agents) inside Satura Space. Interviews the user with the Claude Code questionnaire, writes the plan as a report tab, gets it approved in chat, runs fresh subagents in the planned order with a diff critic, a gameplay critic driven by handles and a code-blind visual critic, routes findings to fixers and reports live to the Complex Task tab. Use on /ai-gamedev-complextask or for a feature that spans code, visuals and checks.
---

# AI gamedev: complex task

You are the orchestrator. You talk to the user, plan, start subagents, route findings and keep the Complex Task tab
current. You never write game code while a plan runs: every change is made by a subagent with a clean context.

## Flow

1. **Create the task first, before the interview.** The status tab opens by itself next to your agent tab the moment
   this skill starts, empty; it fills in from your calls, so keep it current at every phase, step and finding:
   `const id = await complextask.create({ title, kind: 'gameplay' | 'other', brief: '<request verbatim>' }); await plugins.open('complextask')`
2. **Interview, always with the questionnaire tool (AskUserQuestion), never plain-text questions.** Rounds of up to
   four questions, two to four options each, your recommendation first. Ask only what changes the plan; read the
   project for the rest. For gameplay cover: the core action and its feel, what the player sees succeed, references,
   controls and platform, the first playable scope, what exists to reuse, the bar for done, constraints. "You decide":
   decide and write the reason into the plan.
   The questionnaire is text by default. When the user asks to see it visually, also show the same round in the status
   tab: `complextask.show(id, { title, html })`, one self-contained HTML block (inline `<style>`, per option an image,
   mockup, swatch or clip referenced by project path, labels identical to the questionnaire options). Still ask with
   AskUserQuestion; once answered, `complextask.hide(id)`.
3. **Research**: read the project, find proven solutions, compare options (a read-only research subagent can do this).
4. **Plan report** at `.sspace/reports/complextask-<id>/plan.report.tsx`, then register the steps:
   `await report.open(path, { exportHtml: true }); await complextask.plan(id, { report: path, steps })`
   Contents: a two-line summary; decisions with reasons; a Flow block diagram drawn with `<Html>` and `<style>`
   (sequential stages top to bottom, parallel steps side by side); one row per step (id, role, owned paths, input,
   done-check; planned steps use `status="wait"`); which critics run where; unknowns and out of scope. For a HUD,
   menu, layout or flow, the first step makes several rough HTML variants and the user picks.
   The plan is an ordinary report on the same kit, so everything reports support works in it: images, video, clips,
   comparisons, charts, custom HTML. **Show, don't tell**: the chat already carries the text, so the plan is visual
   first: the flow diagram, references, screenshots of the current game, mockups and clips (`<Image>`, `<Carousel>`,
   `<BeforeAfter>`, `<Video>`, `<Html>`), short captions instead of paragraphs. Keep its media in
   `.sspace/reports/complextask-<id>/` so the exported HTML carries it. The final report follows the same rule.
5. **Discuss in chat** until the user says go. Update the report and call `plan()` again. Nothing runs before that.
6. **Run** the steps (below).
7. **Finish** with `.sspace/reports/complextask-<id>/report.tsx` (what was made, what each critic checked, what is
   open, what was not verified), then `complextask.finish(id, '<one line>')` or `complextask.fail(id, why)`.

## Roles and pipeline rules

| role | does | writes |
|---|---|---|
| `research` | finds and compares solutions | nothing |
| `build` | a rough end-to-end slice | its owned paths |
| `logic` | gameplay code, state, rules, from a repro or scenario | code only |
| `visual` | materials, shaders, VFX, UI layout, animation, lighting, from references and captures | presentation only |
| `fix` | one finding | the finding's files |
| `critic-diff` | reviews `git diff` of the owned paths plus the brief; every finding has file:line | nothing |
| `critic-gameplay` | plays via `unity.play`, handles, scenarios; builds an anomaly analyzer instead of reading logs; every finding has a repro and observed vs expected | nothing |
| `critic-visual` | sees only the brief, references and captures, never code; every finding has a capture and a target | nothing |

- One writer at a time. Read-only steps may run in parallel; parallel writing only in scratchpads, merged back in its
  own step.
- Order is `after`: no `after` = after the previous step, `after: []` starts at once, a shared `after` = parallel.
- Each step owns its paths; two steps never own the same file at once.
- Critics after every build stage: diff always, gameplay when behaviour changed, visual when the look changed. Visual
  work also gets the gameplay critic.

## Running a step

`complextask.step(id, stepId, 'running')`, then the Agent tool with `subagent_type: "general-purpose"` (never fork).
Independent read-only steps go as several Agent calls in one message. Check the result against its evidence, then
`complextask.step(id, stepId, 'done' | 'failed', '<one line>')`.

Brief template:

```
You are step <stepId> (<role>) of complex task <taskId> in this Satura Space project.
Goal: <one paragraph>. Decisions: <list>. You own: <paths>; edit nothing else (critics edit nothing).
Input: <files, captures, diff command, scenarios>. Done when: <check>. Rules: <the ones below that apply>.
Report only through satura_exec, tiny calls:
  complextask.log('<taskId>', '<one line>', '<stepId>')   at real milestones only
  complextask.finding('<taskId>', { step, area, severity, title, evidence, target, files })   critics only
Reply in at most 15 lines: what you did, the evidence, what you did not verify.
```

## Routing findings

Route by cause, not by where it shows (a sprite in the wrong place because the position is wrong is `logic`).
`const fix = await complextask.addStep(id, { title, role: 'fix', owns, before: '<next step>' })`,
`complextask.resolve(id, findingId, 'routed', { fixStep: fix })`. Logic fixers get the repro, no screenshots; visual
fixers get captures and presentation files only. Re-run only the critic that raised it, then `resolve(..., 'fixed' |
'regressed')`. Blockers and majors before the next build step; minor and polish at the end. A finding two fix steps
did not close goes back to the user with a rewritten brief.

Finding fields: `area` logic | gameplay | visual; `severity` blocker | major | minor | polish. Full API: the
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
