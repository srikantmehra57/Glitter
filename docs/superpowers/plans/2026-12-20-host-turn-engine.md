# Host turn engine — design and plan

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
