---
name: ai-gamedev-complextask
description: "Runs a big game task inside Satura Space with every step validated and its result shown live in the Complex Task tab: interview, a plan report the user approves, then the steps, done alone or by fresh subagents with optional critics. Use on /ai-gamedev-complextask or for a feature that spans code, visuals and checks."
---

# AI gamedev: complex task

The point of a complex task is validation the user can watch: every step has a check, the check runs, and its result
with the evidence shows in the Complex Task tab. You talk to the user, plan, run the steps and keep the tab current.
Subagents and critics are optional: work solo when the task is small enough or the user wants it, use fresh subagents
when parallel work or a clean context helps, and say in the plan which it is. Solo or not, nothing is done until its
check passed and shows in the tab. The API is the complextask page of the agent guide.

## Flow

1. `const id = await complextask.create({ title, kind, brief: '<request verbatim>' }); await plugins.open('complextask')`
2. Interview with AskUserQuestion only: up to four questions a round, your recommendation first, only what changes the
   plan. If the user wants to see the options, also show them as cards with `complextask.show`, and `hide` after the
   answer.
3. Research the project and proven solutions.
4. Write the plan report `.sspace/reports/complextask-<id>/plan.report.tsx`, visual first (flow diagram, references,
   captures), one row per step with its check, then `complextask.plan(id, { report, steps })`.
5. Discuss in chat until the user says go. Nothing runs before that.
6. Run the steps. Keep the plan report and the tab short and current.
7. Finish with `report.tsx` in the same folder (made, checked, open, not verified), then `complextask.finish` or `fail`.

## Steps

Solo: you take each step yourself and also run its checks, reporting them the same way (`complextask.log` with the
result, `complextask.finding` for what fails); skip only the subagent parts.

- Roles: `research`, `reference` (locked look references), `builder`, `tools`, `critic` (checks only, with
  `metrics`; every finding carries its evidence).
- Rounds, when there are critics: builders on disjoint paths, then critics. Findings go into the next round's
  builder briefs (`addStep`, then `resolve(id, f, 'routed', { fixStep })`). A regression is reverted, not patched.
  A finding two rounds didn't close goes back to the user.
- Each step: `complextask.step(id, stepId, 'running')`, the work (yourself, or a fresh `general-purpose` Agent, never a
  fork), run its check (handles, scenarios, captures, measurements), log the result with the evidence, then
  `complextask.step(id, stepId, 'done' | 'failed', '<what the check showed>')`.
- A subagent brief gives the goal, decisions, owned paths, input and the done check. The subagent reports only with
  `complextask.log(taskId, line, stepId, percent)` (critics also `complextask.finding`), ends with a step report
  `<stepId>.report.tsx` anyone can resume from, and replies in at most 15 lines.
- `complextask.log(id, line)` at every check and key milestone, one plain line with the result, so the tab reads as the
  task's validation record.

## Rules

No time estimates. Research before building anything complex. Several variants for anything visual;
the user picks.
