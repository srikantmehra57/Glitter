# Done contracts and proof-of-work receipts (Differentiation 4.2) — design

Created 2026-12-20. **Reviewed the same day:** per workspace, and retry up to
two extra rounds before Not done, both as proposed.

**Status (2026-12-20): steps 1–3 done; step 4 (browser errors) open.** One
change from the design, made while building: the terminal stays `completed` and
the outcome carries `done: { ok, rounds }`, because the app, CLI, ACP and evals
all branch on terminals (see DECISIONS.md). A Lead-guided turn is checked once
after its review, without extra rounds.

## What exists to build on

- `WorkspaceCommands.runVerifyCommand` (Arena, 3.1): one single-line command,
  offline, inside the workspace Seatbelt sandbox, with a timeout, captured and
  redacted output, and an exit code.
- The Settings → Agent pipeline that post-edit diagnostics use: a shared
  normalizer in `settings-policy.ts` (app and CLI), desktop persistence, a store
  action, a bridge verb the native side validates (`dto.rs`, `BRIDGE_METHODS`),
  and a harness setter.
- Protected paths and the per-step snapshots: an edit to a protected file
  already asks every time, and the shell cannot write one.
- Tool observations (`ToolObservation`: path, old and new text, command, exit
  code), which the Builder's build report already turns into patches.

## Proposal

**Where gates live.** A **Done contract** card in Settings → Agent, per
workspace (keyed by the workspace's root, like workspace trust), off by
default. A contract holds:

- **Checks:** up to 5 commands that must exit 0 (`npm test`, `cargo test`).
  They use the same rules as Arena verification: single-line, offline, in the
  sandbox, with a timeout.
- **Most files changed:** an optional limit on the files the turn changed.
- **Protected files untouched:** on by default; it fails if the turn edited one
  after approval.
- **No new browser errors:** fails if the thread's browser logged new console
  or network errors during the turn. This is step 2, because the browser lives
  outside the host and needs a small hook like the existing `postEditFeedback`.

**When it runs.** Only on Build-mode turns that changed files, when the model
ends its turn. For Lead-guided turns it runs after the review and repair,
before the answer is appended. Plan mode, questions, cancelled turns and turns
that only read are left alone.

**What "blocks Done" means.** On a failure, the model gets the failing gates'
results (exit code and an output tail, marked as data) and keeps working, for at
most **2 extra rounds** inside the same step limit. If the gates still fail, the
turn ends as **Not done**: a distinct terminal state, not `completed`. The
thread shows it, and the step limit is never exceeded.

**The receipt.** Each gated turn emits a `doneReceipt` item. It shows each
gate's pass or fail with the command, exit code, duration and output tail, and
the files changed with their added and removed lines from the turn's tool
observations. **Copy as Markdown** gives a proof-of-work summary for a PR: the
request, each gate and its proof, and the changed files. Mapping individual
requirements to hunks needs the model's judgment, so it stays out of v1.

**The CLI** reads the same contract through `settings-policy.ts`, so a gated
turn behaves the same headless.

## Steps

1. Harness: the contract type and normalizer, the gate runner over
   `runVerifyCommand`, the extra rounds, the `notDone` outcome and the receipt
   item. Tested with stub providers.
2. Bridge and native: the `harnessDoneContract` verb, DTO validation and the
   parity test.
3. App: persistence, the store action, the Settings card (design system, a
   dismissible dialog where needed) and the receipt card with Copy as
   Markdown; DESIGN_SYSTEM.md updated in the same commit.
4. The browser-errors gate through a host hook.

## Open questions for review

- Per workspace (proposed) or one global contract?
- Two extra rounds before Not done (proposed), or none, so failures only show
  on the receipt?
- Should a failing contract ever block a commit or push from the app? Not
  proposed for v1.
