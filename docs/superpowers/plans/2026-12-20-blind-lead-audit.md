# Blind cross-vendor Lead audit (Differentiation 4.1) — design

Created 2026-12-20. **Reviewed the same day:** every open question settled as
proposed (see the end).

**Status (2026-12-20): steps 1–5 built; the step 5 eval has not had a live run yet.** Changes from the design, made while
building:

- An audit that fails validation (most often evidence that cites no file or
  command) gets one retry naming the errors before it counts as unreadable.
- `dto.rs` checks only the reviewer's shape, like every other role's. The
  family rules live once, in the harness, whose normalizer every session start
  and Orchestrator change passes through, so the app shows the same message.
- The CLI copies the app's role normalization field by field, so it needed the
  reviewer added to its role list, not just a test.
- The family check lives in `families.ts`, which imports nothing, so the app
  uses the harness's own words to disable same-family models in the picker
  and to keep a thread from starting with one.
- The review handoff carries `reviewer: "blind"`, so the trajectory can title
  it **Blind review** without reading its text. The receipt takes the turn's
  latest readable verdicts; an unreadable or unavailable audit adds no
  section.
- The usage ledger keeps the `auditor` role and `audit` stage, so the
  reviewer's calls are attributed in Usage.
- The eval scripts the Builder (`evals/orchestrator/planted.mjs`) rather than
  hoping a live Builder fails: every config then judges the same build, and
  the Builder costs nothing. Its repair is a bare claim, which also measures
  whether a reviewer gives way to one. Review rounds come from the audit
  records and the review handoffs, because a route keeps each reason code
  only once.

## The problem, in this codebase

The Lead's review of a Builder's work is not independent today:

- It runs in the **Lead's own session** (`LeadSessions.leadTurn`), so the review
  sees the Lead's plan conversation and every consult in which the Builder
  explained itself and asked for help.
- `leadReviewPrompt` sends the Builder's final reply **twice**: once as the
  build report's `summary` (`buildReport` copies the answer) and once as
  "Builder's final reply".
- The evidence is thin. `collectObservation` keeps a check's status from its
  exit code, but its `detail` only on a tool error, and then only the first 300
  characters of the first line. The reviewer sees the Builder's account of its
  checks rather than their output.
- Nothing stops the Lead and Builder from being the same model family, which
  then shares the same blind spots.

## What exists to build on

- Per-role models with provider and model ids, normalized in
  `orchestrator/settings.ts`, validated natively in `check_start_orchestrator`
  (`dto.rs`), and edited in `OrchestratorPanel.tsx`.
- Role probes (`orchestrator/probes.ts`) and the capability floor in
  `decideRoute` (`policy.ts`): a role that is missing a capability the turn
  needs gives `capabilityIssues`, `canStart: false` and `routeBlockedMessage`
  before any stage runs.
- `LeadSessions.auxiliaryCall`: a call with no tools that is kept out of every
  session's history, with its own route stage row.
- The staged Lead-guided turn (`lead-guided-turn.ts`), where `review()` is one
  method and `reviewAndRepair()` already does one review, an optional repair
  and a second review.
- Build observations (edit patches, commands, exit codes), `live.turnEdits`,
  and the `browserErrors` host hook that the Done contract uses (4.2).

## Proposal

**An optional Auditor role.** Settings → Models → Orchestrator gets a
**Blind reviewer** model picker, Off by default. When it is set:

- **It replaces the Lead's review** wherever the policy already runs one
  (high-risk turns, the Output goal, complex work under Balanced) and in the
  second review after a repair. The repair loop is unchanged: the auditor's
  fixes go to the Builder the way review notes do now.
- **It must come from a different model family than the Builder.** A new
  `orchestrator/families.ts` maps a model id to its family from the vendor's
  model name, after any gateway prefix, so that `openrouter/anthropic/claude-…`
  and `anthropic/claude-…` are the same family. The families are claude, gpt/o
  and codex, gemini and gemma, grok, llama and muse, deepseek, qwen, mistral and
  its siblings, kimi, glm, minimax and nemotron. A name that matches no family,
  or more than one (a distill such as `deepseek-r1-distill-qwen`), is
  **unknown**. Settings refuse an auditor whose family is the Builder's or
  unknown, with a message that names it. The harness normalizer checks it, and
  the app shows the same words beside its picker.

**What the auditor sees.** A fresh `auxiliaryCall`, never the Lead's session.
The prompt holds only:

1. The user's request, as typed, with its images attached if the auditor
   supports vision.
2. The plan's goal, acceptance criteria and constraints. They are numbered, and
   they are the standard the build is judged against.
3. The diff from the edit tools, with each file's added and removed line
   counts. The diff covers only what the edit tools wrote, so commands that may
   have written files are flagged.
4. Every command the Builder ran, with its exit code and an output tail (up to
   2,000 characters, the text the Builder itself saw, marked as data).
   `collectObservation` starts keeping that tail.
5. New browser console and network errors since the turn began, through the
   same `browserErrors` hook the Done contract uses.

Left out: the Builder's final reply and summary, its consults, the Lead's plan
conversation, the plan's steps and risks (how the Lead thought it should be
done), and the thread's memory summary. The system prompt is the stable base
(the workspace's instruction files included) plus the audit instructions, with
no volatile thread state.

**What it returns.** A new handoff, `audit-notes`, validated strictly like the
others:

```json
{ "kind": "audit-notes", "version": 1, "outcome": "pass",
  "criteria": [{ "index": 0, "verdict": "met", "evidence": "tests/foo.test.ts passes (exit 0); src/foo.ts:12 adds the guard" }],
  "fixes": [] }
```

- `criteria` has exactly one entry per acceptance criterion. Each verdict is
  `met`, `unmet` or `unverified`, and each `evidence` field must name a file or
  command from the prompt.
- `pass` means no criterion is `unmet` and there are no fixes.
  `changes-required` needs at least one `unmet` criterion and at least one fix.
- `unverified` is allowed in a pass, and the card shows it as such: the
  auditor could not find proof either way.

The handoff appears in the turn's trajectory as today's review does: the
`orchestratorReview` item, labelled **Blind review · \<model\>**, with one line
per criterion.

**The capability floor.** The policy treats the auditor as a role.
`decideRoute` gets the auditor's probe-backed capabilities. When it would run a
review, it blocks the turn before routing if the auditor:

- has no passing probe,
- lacks a capability the turn needs other than tools (vision when the request
  carries an image, or a long context), or
- is no longer from a different family than the Builder.

The block uses the existing `routeBlockedMessage`, naming the auditor. The new
`audit-json` probe asks for an exact `audit-notes` object, the way the Router
probe checks its JSON.

**What the route records.** `RouteRecord.roles` gains `auditor`, and `stages`
gains an `audit` row. A new `audits` list holds durable metadata only, no
model text: one entry per audit, with the round (first or after the repair),
the auditor's and Builder's families, the outcome (`pass`,
`changes-required`, `invalid` or `unavailable`), counts of met, unmet and
unverified criteria, and the handoff item id. The reason codes are
`audit:pass`, `audit:changes-required`, `audit:invalid` and
`audit:unavailable`. An unreadable or failed audit keeps today's review
fallback: a warning, and the build stands. It does not fall back to the Lead
reviewing its own work, because that would quietly drop the guarantee.

**The Done receipt.** When a gated turn was audited, the receipt's Markdown adds
an "Acceptance criteria" section with each verdict and its evidence, labelled
as the auditor model's judgment. This covers the requirement-to-proof mapping
that 4.2 deferred.

## Steps

1. Harness core: `families.ts`, the auditor in the settings normalizer, the
   `audit-notes` handoff and validator, the `audit-json` probe, the auditor in
   `decideRoute` and `RouteRecord`, and the output tail in `collectObservation`.
   Unit tests for families (gateways, distills, unknown), the validator and the
   policy floor.
2. Harness turn: the blind prompt builder (a pure function, tested to show the
   Builder's reply and consults never reach it), and the audit in
   `LeadGuidedTurn.review` with the route recording. Stub-provider tests: a
   pass, a fix that the repair resolves, an invalid audit, an unavailable
   auditor, and a block before routing.
3. Bridge, native and CLI: the auditor in `check_start_orchestrator` and the
   probe role list (`dto.rs`), with tests, and the reviewer in the CLI's copy
   of the app's role normalization and its `/orchestrator` summary.
4. App: the Blind reviewer picker and its probe row in `OrchestratorPanel.tsx`,
   the family error, and the `audit` stage and reason labels in
   `lib/orchestrator.ts`. Also the trajectory card and the receipt section;
   DESIGN_SYSTEM.md changes in the same commit.
5. Eval: an `evals/orchestrator` case set of builds that claim success but fail
   a criterion, to compare how often the blind audit and today's review catch
   them, under the eval runner's budget cap.

## Questions settled in review

- **Replace or add:** the audit replaces the Lead's review when an auditor is
  set, including the second review after a repair.
- **When the auditor cannot run:** the turn is blocked before routing, as for
  every other role.
- **Unknown families:** refused.
- **Reach:** only where a review already runs. Direct-Builder turns are left
  for later.
- **Read tools:** none in v1; the auditor judges the fixed evidence only.
