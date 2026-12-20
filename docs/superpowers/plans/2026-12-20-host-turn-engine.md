# Host turn engine — design and plan

**Status (2026-12-20): steps 1–7 and Phase 2 done.** host.ts 5,211 → ~2.5k
lines. The loop every route uses (`runTurn`, `runStageLoop`,
`runReadOnlyStage`) stays in host.ts.

Created 2026-12-20. Finishes the audit plan's "Split `harness/host.ts`" item
after the self-contained areas (`ModelCatalog`, `ModelChecks`,
`WorkspaceCommands`) came out. Principle: no behavior change, the public
`HarnessHost` surface unchanged, the harness suites after every step.

## What is left in host.ts

`HarnessHost` was about 4,700 lines of class body (188 methods) after the first
split. Measured by method span, the areas are:

| Area | Lines | Main entry points |
|---|---|---|
| Session lifecycle | ~520 | `startSession`, `resumeSession`, `restoreSession`, `deleteSession`, `forkSession` |
| Context and compaction | ~400 | `inspectContext`, `setContextPins`, `compactSession`, `compactLive`, `compactSpanLive` |
| Model calls | ~390 | `callModel`, `attemptModelCalls`, `streamAuxiliaryChat` |
| Orchestrator routing | ~260 | `resolveTurnRoute`, `runRouterCall`, `ensureRoleProbes`, `effortFor` |
| Delegation | ~250 | `runDelegate`, `delegate`, `delegateParallel`, `readChildSession` |
| Tool calls | ~190 | `runToolCall`, `nestedRules` |
| Questions | ~140 | `parkQuestion`, `settleQuestion`, `respondUserInput` |
| Turn loops and Lead/Builder sessions | ~1,350 | `runTurn`, `runStageLoop`, `runReadOnlyStage`, `runLeadGuided`, `leadTurn` |
| Queueing, settings, emit helpers, pass-throughs | ~1,200 | `sendTurn`, `beginTurn`, `pump`, setters, `emitItem` |

Every area works on the per-session `Live` record directly, which is why no
mechanical split was clean. Cross-references, counted with a script over the
method bodies, show the seam: each area is entered from only one to eight call
sites, and what it needs back from the rest of the host is a small, repeated
set of services: `emit`, `emitItem`, `itemId`, `requireLive`, the session
store, `limits`, `surface`, the model catalog and credentials, `callModel`.

## Design

1. **Shared declarations move out.** The types and helpers above the class
   (`Live`, `TurnRequest`, `CallResult`, `HostLimits`, route and stage types,
   the activated-tool helpers, step and retry limits) move to
   `host-shared.ts`. `host.ts` re-exports the ones it exported before, so
   importers do not change. Collaborators import from `host-shared.ts`, never
   from `host.ts`, so there is no runtime import cycle.
2. **One kernel, not many dependency bags.** `turn-kernel.ts` declares
   `TurnKernel`: the host services the areas share, typed from the host's own
   members (`HarnessHost["emitItem"]`, which TypeScript allows for private
   members) so a signature change flows through. The host builds it once in its
   constructor, binding methods with arrows and exposing fields as getters. A
   method that has moved to a collaborator stays on the kernel, now pointing at
   the collaborator, so the areas reach each other only through the kernel.
3. **Areas become collaborators that own no session state.** Each area is a
   class (`QuestionDesk`, `DelegationRunner`, `ContextEngine`, `ModelCaller`,
   `ToolRunner`, `TurnRouter`) constructed with the kernel. State stays on
   `Live`, so restore, fork and delete keep working unchanged, and a
   collaborator never holds a `Live` past the call it was given it in.
4. **The public surface stays on `HarnessHost`.** Public methods of a moved area
   remain on the host as one-line delegates with the same name, so the bridge,
   CLI, ACP server, delegation extension and tests call what they called
   before. Tests that reached private methods now name the collaborator.

## Order

Each step is one commit, `npm run typecheck` and the harness suites green
before the next.

1. `host-shared.ts` (declarations only).
2. `QuestionDesk` — smallest area, proves the kernel.
3. `DelegationRunner` — its one callback into the turn loop goes through the kernel.
4. `ContextEngine` — compaction and context inspection.
5. `ModelCaller` — model calls, retries, fallbacks and partial streams.
6. `ToolRunner` — one tool call, guards, approvals and nested rules.
7. `TurnRouter` — Orchestrator routing and the router call.

**Not in this plan: the turn loops.** `runTurn`, `runStageLoop`,
`runReadOnlyStage`, `runLeadGuided` (536 lines on its own) and the Lead/Builder
session helpers are the coordinator that every area above serves. With the
areas out they read as one sequence over the kernel; splitting them further
means first cutting `runLeadGuided` into its stages (scout, plan, build, review,
repair) as functions, which changes control flow and needs its own review. Leave
them in `host.ts` until that is designed.

## Phase 2 — cutting `runLeadGuided` into stages (design, for review)

**Done 2026-12-20**, in three commits: a test for the Builder spending the
step budget (the one uncovered exit), `LeadSessions` (`lead-sessions.ts`)
by the extractor, then `LeadGuidedTurn` (`lead-guided-turn.ts`) by hand, its
stage bodies kept verbatim and compared with the moved function by an
independent review.

### Today

`runLeadGuided` (host.ts, ~536 lines) is one function over closures. In order:

| Lines | Stage | Exits early when |
|---|---|---|
| ~25 | setup: objective, brief, images, Lead/Builder sessions | — |
| ~8 | question shortcut | the router called it a question (Lead answers, `lead-only`) |
| ~55 | scout (optional context pack) | — |
| ~100 | plan: resumed, approved, or fresh with Lead reads and one retry | the plan is invalid twice (Lead does the work, `plan-invalid`) |
| ~15 | Plan-mode stop | Plan mode: park the plan review card |
| ~110 | consult (`askLead`) and `afterTools` (stuck signals, consult budget) | — |
| ~45 | Builder session, prior observations, `takeOver` | — |
| ~30 | build | cancelled, asked a question, capped, or failed (takeover or rethrow) |
| ~75 | review, one repair, second review | repair cancelled, asked, or failed |
| ~5 | finish: append the answer, close the Builder | — |

Shared mutable state across those stages: `remaining` and `capped` (the
step budget, decremented by every `stage()` call), `text`, `consultsLeft`,
`builderTouched` / `builderOpen` (whether `closeBuilder` ends the session),
`observations`, `stuckState` and the route `record`.

### Proposal

- **One object per Lead-guided turn.** `LeadGuidedTurn` in
  `lead-guided-turn.ts`, constructed with the kernel and the same `input`.
  The shared state above becomes its fields; the closures (`stage`,
  `askLead`, `afterTools`, `closeBuilder`, `takeOver`, `review`) become
  methods. Behavior is unchanged because each closure already reads and writes
  exactly that state.
- **Stages as methods with one return convention.** `scout()`, `plan()`,
  `build()`, `reviewAndRepair()` each return either a value for the next stage
  or a `{ done: TurnOutcome }` exit. `run()` is the readable sequence:

  ```ts
  if (question) return this.answerDirectly();
  const pack = await this.scout();
  const plan = await this.plan(pack);
  if ("done" in plan) return plan.done;          // invalid plan → Lead does it
  if (this.planModeStop(plan)) return this.parked;
  const built = await this.build(plan);
  if ("done" in built) return built.done;        // cancelled / asked / capped / takeover
  const reviewed = await this.reviewAndRepair(plan, built);
  if ("done" in reviewed) return reviewed.done;
  return this.finish();
  ```
- **Lead/Builder session helpers move with it.** `ensureRoleSessions`,
  `appendLeadMessage`, `trimLeadSession`, `resetLeadSession`,
  `start/endBuilderSession`, `appendBuilderMessage`, `appendThreadAnswer`,
  `leadTurn`, `stageSystem`, `emitHandoff`, the summaries, `buildReport` and
  `collectObservation` (~330 lines) go to `lead-sessions.ts` as a kernel
  collaborator, because `QuestionDesk` and `runStageLoop` call them too.
- **`runTurn`, `runStageLoop` and `runReadOnlyStage` stay in host.ts.** They are
  the loop every route uses; with the Lead-guided flow out, host.ts is about
  2.4k lines of lifecycle, queueing and that loop.

### Risks and how the cut stays safe

- The exits are the risk: eight early returns, three of which also close or
  keep open the Builder session. Each becomes an explicit `done` branch, and the
  orchestrator tests (`tests/harness-orchestrator.test.mjs`) cover the
  question shortcut, scout, invalid plan, Plan-mode stop, cancel, Builder
  questions, takeover and repair. None covers the Builder hitting the step
  limit mid-build; that test comes first.
- `remaining` must stay one budget across stages; it is a field decremented
  only in `stage()`, as today.
- Two commits: first the session helpers (mechanical, same extractor), then
  `LeadGuidedTurn` (hand-written, reviewed against the old function side by
  side).
