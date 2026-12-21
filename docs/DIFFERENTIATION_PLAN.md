# Differentiation & Feature Roadmap (`DIFFERENTIATION_PLAN.md`)

**Status: finished (2026-12-21).** Initiatives 1–5 and 7 are implemented and verified (`npm run verify` green on commit `ddd8650`); Initiative 6 (`6.1`) was decided not to build on 2026-12-20.

A forward roadmap for features that turn Glitter's existing primitives—vendor-neutral multi-role orchestration, native per-tool snapshots and worktrees, a shared live Playwright browser, an owned request fitter and usage ledger, and a Rust + Seatbelt trust boundary—into capabilities competing harnesses lack or structurally will not build.

See [REMEDIATION_PLAN.md](REMEDIATION_PLAN.md) for reliability/parity foundations (F0–F3, D1–D6), [ARCHITECTURE.md](ARCHITECTURE.md) for the trust boundary, and [DECISIONS.md](DECISIONS.md) for architectural commitments.

---

## Status & Progress Summary

| # | Initiative | Status | Target Phase | Key Primitives Built Upon |
|---|---|---|---|---|
| 1 | **Context X-Ray & Prompt-Cache Surgeon** | Done (1.1–1.2) | Phase 1 | `harness/context.ts`, `usageLedger.ts`, `Composer.tsx` |
| 2 | **Bidirectional Browser ↔ Code Loop** | Done (2.1–2.2) | Phase 2 | `browser.ts`, `BrowserPane.tsx`, `ReviewDock.tsx` |
| 3 | **Multi-Model Worktree Arena ("Race & Cherry-Pick")** | Done (3.1–3.2) | Phase 3 | `worktrees.rs`, `SplitPane.tsx`, `ReviewDock.tsx` |
| 4 | **Blind Cross-Vendor Verification & Done Contracts** | Done (4.1–4.2) | Phase 4 | `harness/orchestrator/`, `ReviewDock.tsx` |
| 5 | **Execution Flight Recorder** | Done (5.1–5.2) | Phase 5 | `snapshots.rs`, `SessionStore.fork`, `SplitPane.tsx` |
| 6 | **Declarative Task Envelopes** | Not building (2026-12-20) | Phase 6 | `isolation.ts` (Seatbelt), `harness/permission/` |
| 7 | **Personal Eval Flywheel ("Replay Lab" & Correction Ratchet)** | Done (7.1–7.2) | Phase 7 | `evals/`, `LeanLoopCard.tsx`, `harness/memory.ts` |

---

## Progress Log

- **2026-12-15:** Created `docs/DIFFERENTIATION_PLAN.md` and started Phase 1.1 (**Context X-Ray, Cache-Prefix Diagnostics & Surgical Tool Eviction**).
- **2026-12-15:** Completed and verified Phase 1.1 (**Context X-Ray, Cache-Prefix Diagnostics & Surgical Tool Eviction**) across `@glitter/harness`, Rust DTO validation (`src-tauri`), React desktop UI (`ContextXRayDialog.tsx`, Composer **Inspect** trigger, `/context` slash command, `CommandPalette`), `docs/DESIGN_SYSTEM.md`, and `CHANGELOG.md`. Full `npm run verify` passed: Node suite `1279` passed (`1` skipped pre-existing Chromium standalone test), Vitest `756/756` across `72` files (`ContextXRayDialog.test.tsx` 4/4), a11y (`137` components), contrast (`760/760` AA), `npm audit` (`0` high+), `check:notices` (`242` npm / `541` Rust), `check-chunks`, bridge/UI/website builds, and Cargo `test:native` (`261/261`).
- **2026-12-15:** Completed and verified Phase 1.2 (**Context Pins Across Compaction & Targeted Span Compaction**) across `@glitter/harness` (`context.ts`, `compaction.ts`, `store.ts`, `host.ts`, `index.ts`), Rust DTO validation (`lib.rs`, `dto.rs`), desktop store/UI (`types.ts`, `mock.ts`, `bridge.ts`, `store.ts`, `ContextXRayDialog.tsx`, `styles.css`), `docs/DESIGN_SYSTEM.md`, and `CHANGELOG.md`. Full `npm run verify` passed: `check:versions` (12 entries on `0.1.0`), `typecheck`, Node suite (`1283` passed, `0` failed, `1` skipped pre-existing Chromium standalone test), Vitest (`758/758` across `72` files; `ContextXRayDialog.test.tsx` `6/6`), `check:a11y` (`137` components), `check:contrast` (`760/760` WCAG AA), `npm audit` (`0` high+), `check:notices` (`242` npm / `541` Rust), `check-chunks`, bridge/UI/website builds, and Cargo `test:native` (`261/261`). Initiative 1 (**Context X-Ray & Prompt-Cache Surgeon**) is complete.
- **2026-12-15:** Completed and verified Phase 2.1 (**Click-to-Code (`@element` Inspector)**) across `@glitter/harness` (`browser-types.ts`, `browser-inspect.ts`, `browser-tool.ts`, `browser.ts`), Rust DTO validation (`dto.rs`), desktop UI/store (`types.ts`, `browser.ts`, `format.ts`, `promptCraft.ts`, `store.ts`, `BrowserPane.tsx`, `Composer.tsx`, `ThreadMessage.tsx`, `OverviewPanel.tsx`, `styles.css`), `docs/DESIGN_SYSTEM.md`, and `CHANGELOG.md`. Full `npm run verify` passed: `check:versions` (12 entries on `0.1.0`), `typecheck`, Node suite (`1284` passed, `0` failed, `1` skipped pre-existing Chromium standalone test), Vitest (`761/761` across `72` files; `BrowserPane.test.tsx` `10/10`, `Composer.test.tsx` `47/47`), `check:a11y` (`137` components), `check:contrast` (`760/760` WCAG AA), `npm audit` (`0` high+), `check:notices` (`242` npm / `541` Rust), `check-chunks`, bridge/UI/website builds, and Cargo `test:native` (`261/261`).
- **2026-12-16:** Completed and verified Phase 3.1 (**Parallel Worktree Race & Verifiable Scorecard**) across native Rust worktree/lease/DTO enforcement (`worktrees.rs`, `lib.rs`, `dto.rs`), `@glitter/harness` sandboxed `verifyWorkspace` execution (`host.ts`, `index.ts`), pure Arena helpers & UI (`types.ts`, `arena.ts`, `bridge.ts`, `composerText.ts`, `commands.ts`, `store.ts`, `ArenaDialog.tsx`, `Composer.tsx`, `PlanReviewCard.tsx`, `CommandPalette.tsx`, `App.tsx`, `styles.css`), tests (`arena.test.mjs`, `ArenaDialog.test.tsx`, `PlanReviewCard.test.tsx`, `bridge-dispatch.test.mjs`, `harness.test.mjs`, and Rust worktree/lease/DTO unit tests), `docs/DESIGN_SYSTEM.md`, and `CHANGELOG.md`. Full `npm run verify` passed: `check:versions` (12 entries on `0.1.0`), `typecheck`, Node suite (`1295` passed, `0` failed, `1` skipped pre-existing Chromium standalone test), Vitest (`768/768` across `73` files), `check:a11y` (`140` components), `check:contrast` (`760/760` WCAG AA), `npm audit` (`0` high+), `check:notices` (`242` npm / `541` Rust), `check-chunks`, bridge/UI/website builds, and Cargo `test:native` (`264/264`).
- **2026-12-16:** Completed and verified Phase 3.2 (**Cross-Candidate Hunk Cherry-Pick & Merge**) across native Rust hardened git cherry-pick & destination confinement (`worktrees.rs`, `lib.rs`), desktop bridge/store/helpers (`types.ts`, `arena.ts`, `bridge.ts`, `store.ts`), UI (`ReviewDock.tsx` inline **Arena candidates** switcher & per-hunk/file cherry-pick buttons, `ArenaDialog.tsx` **Cherry-pick** action, `styles.css`), tests (`lib.rs` Rust cherry-pick/conflict/hardened-git tests, `arena.test.mjs`, `ReviewDock.test.tsx`, `ArenaDialog.test.tsx`, and test bridge stubs), `docs/DESIGN_SYSTEM.md`, and `CHANGELOG.md`. Full `npm run verify` passed: `check:versions` (12 entries on `0.1.0`), `typecheck`, Node suite (`1296` passed, `0` failed, `1` skipped pre-existing Chromium standalone test), Vitest (`769/769` across `73` files), `check:a11y` (`140` components), `check:contrast` (`760/760` WCAG AA), `npm audit` (`0` high+), `check:notices` (`242` npm / `541` Rust), `check-chunks` (`832 kB` startup chunk), bridge/UI/website builds, and Cargo `test:native` (`267/267`). Initiative 3 (**Multi-Model Worktree Arena ("Race & Cherry-Pick")**) is complete.
- **2026-12-21:** Completed Phase 7.1 (**Save Turn as Benchmark & In-App Replay Lab**) in the desktop app (`lib/repoEvals.ts`, `lib/slices/replayLab.ts`, `sessionMemory.ts`, `ReplayLabDialog.tsx`, **Save as eval** on `AgentTimeline.tsx`, `/replay` in `commands.ts` / `composerText.ts`, `CommandPalette.tsx`, `store.ts`, `App.tsx`, `styles.css`, `docs/DESIGN_SYSTEM.md`, `CHANGELOG.md`, and tests). Runs saved per-workspace benchmarks sequentially across models, Output Styles, Orchestrator goals, and optional base/`AGENTS.md` refs inside disposable Git worktrees under an explicit USD spend cap. Initiative 7 is complete.
- **2026-12-21:** Completed Phase 5.1 (**Scrubbable Step Timeline & Branch-from-Step**) across native Rust (`snapshots.rs` `step_review`/`step_patch`, `worktrees.rs` `dirty_patch`, `git.rs` `git_worktree_branch_step` and `is_same_repo_worktree`, `dto.rs`/`bridge.rs` validated `cutAfterItemId` + `targetGrantId`, `lib.rs`), `@glitter/harness` (`store.ts` `fork` with `cutAfterItemId` preserving parallel tool pairing, `host.ts`/`index.ts` `targetWorkspaceRoot`), and desktop UI (`flightRecorder.ts`, `StepTimelineDialog.tsx`, `AgentTimeline.tsx` **Timeline** button, `threads.ts` `branchFromStep` opening alongside in `SplitPane.tsx`, `bridge.ts`, `types.ts`, `store.ts`, `App.tsx`, `styles.css`, `docs/DESIGN_SYSTEM.md`, `CHANGELOG.md`). Initiative 5 (**Execution Flight Recorder**) is complete.
- **2026-12-20:** Completed and verified Phase 4.1 (**Blind Cross-Vendor Lead Audit**), per the reviewed design in `docs/superpowers/plans/2026-12-20-blind-lead-audit.md`, in five commits. In `@glitter/harness`: model families (`orchestrator/families.ts`), the `auditor` role and its probe, `audit-notes` handoffs, the policy floor that blocks a turn whose reviewer is unchecked or shares the Builder's family, and the audit itself (`orchestrator/audit.ts`), which replaces the Lead's review with a fresh tool-less call on the recorded evidence only and records each audit in `RouteRecord.audits`. Native and CLI: the reviewer in `dto.rs` and the CLI's role list. In the app: the **Blind reviewer** picker with its check, the **Blind review** trajectory title and route fact, the receipt's **Acceptance criteria** section, and usage attribution. Tests: `tests/harness-audit.test.mjs`, orchestrator, DTO, CLI and UI tests, and `tests/eval-planted.test.mjs` for the planted-build eval (`evals/orchestrator/planted.mjs`, `--planted`), which has not had a live run yet. Initiative 4 is complete. Full `npm run verify` passed.
- **2026-12-20:** Completed and verified Phase 5.2 (**Manual-Edit Delta Sync**) in `@glitter/harness` (`edit-delta.ts`; `ToolRunner` notes each successful read or edit, `runTurn` snapshots those files as a turn ends, `beginTurn` reports changes since then as bounded diffs beside the native restore notices; `.git`, protected and read-denied paths excluded), with four tests in `tests/harness-context.test.mjs` (a user edit reported once, the model's own write not reported, a deletion named, a read-denied file never shown, a large change shortened). Full `npm run verify` passed.
- **2026-12-20:** Completed and verified Phase 4.2 (**Deterministic Done Contracts & Proof-of-Work Receipts**), per the reviewed design in `docs/superpowers/plans/2026-12-20-done-contracts.md`. In `@glitter/harness`: `done-contract.ts`, the per-workspace `setDoneContract`, gating in `runTurn` (two extra rounds on a manual turn, once after review on a Lead-guided one), `doneReceipt` items and `done` outcomes, and the shared normalizer in `settings-policy.ts`, which the CLI also reads. The native `harnessDoneContract` verb resolves the grant (`dto.rs`, `bridge.rs`). In the app: persistence, `applyDoneContracts`, the Settings → Agent card, the receipt card and the **Not done** completion line. Tests: six harness tests (`tests/harness-done.test.mjs`), DTO and dispatch tests, and UI tests for the card, the receipt and the timeline. The browser console-error gate followed the same day through a `browserErrors` host hook. Full `npm run verify` passed.
- **2026-12-20:** Completed and verified Phase 7.2 (**Correction-to-Rule Ratchet**), per the reviewed design in `docs/superpowers/plans/2026-12-20-correction-ratchet.md`. In the app: `lib/lessons.ts` (drafts from the user's words, rule and extension drafts, the bounded ledger and trend), the `lessons` store slice, offers from `sendLineComments`, `editAndResend` and Orchestrator turns whose stuck loop an automatic consult resolved (from the route's existing `stuck:` codes, with no harness change), `LessonOffer.tsx` (the line and the Save a lesson dialog), one-time Settings drafts for rules and diagnostics, and the Memory page's trend line. Tests: lesson helpers, the offer and dialog, each source, the drafts and the timeline placement. Full `npm run verify` passed.
- **2026-12-20:** Decided not to build Phase 6.1 (**Per-Turn Blast-Radius Presets**) after its design review; see the item for the reasons. The design is kept for a possible unattended-run variant.

---

## Initiative 1 — Context X-Ray & Prompt-Cache Surgeon

Every competing harness hides the prompt behind a single `% full` indicator, leaving developers blind to silent prompt-cache invalidations and context rot. Because Glitter owns the request fitter (`harness/context.ts`), per-call cache telemetry (`cacheRead`/`cacheWrite`), and extension prompt registry (`harness/registry.ts`), it can expose and edit the model's exact request view without touching the durable transcript.

- [x] **1.1 Context X-Ray, Cache-Prefix Diagnostics & Surgical Tool Eviction**
  - **Scope:**
    - Attribute exact token usage across request categories (`system_core`, `memory`, `skills`, `mcp_catalog`, `tools_builtin`, `tools_mcp`, `system_volatile`, `conversation`, `tool_outputs`, `images`) via `ExtensionRegistry.snapshot()` section attribution and `inspectContextRequest()`.
    - Track per-turn request prefix hashes (`stableSystemHash`, `toolsHash`, per-message hashes, recency clip boundary) on top-level calls to diagnose why prompt caching was `warm`, `cold`, or `shifted`—and warn (`projectedShift`) when an action will trigger a one-time prefix rewrite.
    - Persist non-destructive surgical tool-output evictions (`contextEviction` JSONL record, preserved on fork, cleared on compaction) via `inspectContext` and `setContextEvictions` through the Rust DTO boundary (`lib.rs`, `dto.rs`).
    - Surface `ContextXRayDialog.tsx` from the Composer context card (**Inspect**), `/context`, and the Command Palette (`⌘K`), letting users evict or restore individual heavy tool outputs or bulk-evict recoverable items.
  - **Acceptance:**
    - Evicting a tool output collapses its view to `lowestRung` (preserving artifact/recovery hints) without modifying the saved transcript.
    - Prefix shifts accurately report model switches, stable prompt edits, MCP tool activations, recency-clip shifts, earlier-message mutations, and >5 min cache idle gaps.
    - All bridge parity, contrast, a11y, Node, UI, and Rust DTO tests pass.

- [x] **1.2 Context Pins Across Compaction & Targeted Span Compaction**
  - **Scope:**
    - Let users pin specific tool results, file reads, or assistant turns (`contextPin` record) so automatic trimming and compaction preserve them verbatim (within bounded safety caps).
    - Allow compacting a selected historical message span into an inline summary without compacting newer working context.
  - **Acceptance:**
    - Pinned entries survive `compactLive` and `fitRequest` until unpinned or explicitly overridden on overflow.

---

## Initiative 2 — Bidirectional Browser ↔ Code Loop

Terminal-only harnesses only see UI state via ad-hoc screenshots, while IDEs rarely own the live browser session. Glitter already shares an isolated per-thread Chromium context between the agent and the user (`browser.ts`, `BrowserPane.tsx`).

- [x] **2.1 Click-to-Code (`@element` Inspector)**
  - **Scope:**
    - Add an element-picker overlay inside `BrowserPane.tsx` using Playwright's DOM inspection bridge.
    - Clicking an element attaches its selector, sanitized DOM subtree, computed CSS box/styles, React/source-map component hint (when present), recent console/network errors, and an annotated viewport crop as a structured composer attachment.
  - **Acceptance:**
    - Works in Plan and Build modes without widening origin grants; sensitive input values (`type="password"`, payment fields) are masked.

- [x] **2.2 Automatic Before/After Visual Regression Diffs**
  - **Scope:**
    - Capture baseline viewport screenshots (and console error counts) before UI-touching turns and compute pixel/layout diffs plus new console/runtime errors after edits.
    - Feed regressions back to the agent turn or surface side-by-side slider comparison in the Review dock.
  - **Acceptance:**
    - Zero external service required; image attachments follow existing `browser.ts` byte/dimension caps.

---

## Initiative 3 — Multi-Model Worktree Arena ("Race & Cherry-Pick")

Single-vendor harnesses have structural incentives never to race competing model families side by side. Glitter already supports 14+ providers + local models, isolated git worktrees (`worktrees.rs`), and side-by-side panes (`SplitPane.tsx`).

- [x] **3.1 Parallel Worktree Race & Verifiable Scorecard**
  - **Scope:**
    - From the composer or after an approved Plan, launch 2–3 chosen models (or competing plans) against identical prompt + base commit in separate derived worktrees under a shared spend cap and common verification command.
    - Render a scorecard comparing verification pass/fail, diff size, duration, estimated USD spend, and optional browser screenshot.
  - **Acceptance:**
    - Each candidate runs with its own derived native worktree grant and writer lease; losing worktrees clean up cleanly when discarded.

- [x] **3.2 Cross-Candidate Hunk Cherry-Pick & Merge**
  - **Scope:**
    - Let users adopt a winning candidate whole or cherry-pick individual diff hunks across candidates into the active workspace in `ReviewDock.tsx`.
  - **Acceptance:**
    - Uses `lib.rs` hardened git execution (`core.hooksPath=/dev/null`, repository filter neutralization) and conflict checks.

---

## Initiative 4 — Blind Cross-Vendor Verification & Done Contracts

Models frequently self-justify broken changes when reviewing their own reasoning trace. Glitter's multi-role Orchestrator (`harness/orchestrator/`) can enforce adversarial, cross-vendor verification.

- [x] **4.1 Blind Cross-Vendor Lead Audit** — design reviewed 2026-12-20: `docs/superpowers/plans/2026-12-20-blind-lead-audit.md`.
  - **Scope:**
    - Add an option to run the Orchestrator's Lead review on a *different* model provider/family from the Builder, receiving only the user's request, acceptance criteria, git diff, and raw command/browser output (stripped of Builder persuasion).
  - **Acceptance:**
    - Enforces capability floor checks before routing and records reviewer verdicts in `OrchestratorRoute`.

- [x] **4.2 Deterministic Done Contracts & Proof-of-Work Receipts**
  - **Scope:**
    - Define per-workspace or per-turn completion gates (e.g., required check commands exit 0, zero new browser console errors, protected files untouched, max changed files).
    - Block marking a turn `Done` until gates pass (or cap is reached), and generate a copyable Proof-of-Work PR summary mapping requirements to diff hunks and command exit proofs.
  - **Acceptance:**
    - Gates execute inside the workspace Seatbelt sandbox; failing gates remain visible in the turn trajectory.

---

## Initiative 5 — Execution Flight Recorder

`snapshots.rs` already captures bare-git tree checkpoints on every mutating tool call, and `SessionStore.fork` clones conversation history cleanly. Today they operate only as single-point rewind actions.

- [x] **5.1 Scrubbable Step Timeline & Branch-from-Step** — design: `docs/superpowers/plans/2026-12-21-step-timeline-branch.md`.
  - **Scope:**
    - Present a scrubbable step inspector over a turn's `StepSnapshot`s showing exact file diffs, command output, stuck-detector signals, and token/cost delta at step *k*.
    - Add **Branch from here** on any step to create a new worktree checked out at step *k*'s tree + a forked thread cut at that exact point, opened alongside in `SplitPane.tsx`.
  - **Acceptance:**
    - Source worktree and thread remain byte-identical; native snapshot grants validate every step restore.

- [x] **5.2 Manual-Edit Delta Sync**
  - **Scope:**
    - Detect out-of-band user edits or step rewinds since the agent's last turn and inject a concise unified diff notice (building on `workspaceRestores`) so the model never acts on stale mental state.
  - **Acceptance:**
    - Only changed tracked/recent files within bounded size enter the notice; protected paths and `.git` stay excluded.

---

## Initiative 6 — Declarative Task Envelopes

OS-level Seatbelt enforcement (`isolation.ts`) lets Glitter offer fine-grained, enforceable autonomy envelopes rather than binary Ask vs. Full-Access modes.

- [ ] **6.1 Per-Turn Blast-Radius Presets & Host-Enforced Ceilings** — **not building (decided 2026-12-20).** Per-turn write envelopes overlap approval modes, deny rules, protected paths, worktrees, per-step Undo and the Done contract's changed-files limit; generic presets do not fit real repository layouts; and changing the Seatbelt profile carries real risk with no evidence of need. Revisit for unattended runs (Arena candidates, delegated children, background work), where nobody watches the approval cards. The design and its analysis are kept in `docs/superpowers/plans/2026-12-20-task-envelopes.md`. The spend cap is still enforced only by the app; moving it into the host is a separate, smaller item if wanted.
  - **Scope:**
    - Add composer envelope presets (e.g. *Frontend only*, *Tests only*, *Docs & copy*, *Offline refactor*) defining Seatbelt write-path globs, network mode (`off`, `localhost`, or domain allowlist), max files touched, and a **host-enforced** spend ceiling (moved from client-side UI into `HarnessHost`).
  - **Acceptance:**
    - Seatbelt and `writeConfined` both reject writes outside the envelope glob even in Auto/Turbo modes; CLI reads the same envelope limits.

---

## Initiative 7 — Personal Eval Flywheel ("Replay Lab" & Correction Ratchet)

Glitter already measures per-turn `LeanLoopCard.tsx` impact and ships a cost-capped eval runner (`evals/harness/`, `evals/orchestrator/`).

- [x] **7.1 Save Turn as Benchmark & In-App Replay Lab** — design: `docs/superpowers/plans/2026-12-21-replay-lab.md`.
  - **Scope:**
    - One-click **Save as repo eval** from any completed turn (capturing pre-turn commit/snapshot, prompt, and verification command into a local suite).
    - Run saved repo evals across candidate models, `AGENTS.md` revisions, Output Styles, or Orchestrator presets in disposable worktrees to produce an empirical pass-rate / cost / latency matrix.
  - **Acceptance:**
    - Runs strictly inside isolated worktrees under explicit budget caps; never mutates the active workspace.

- [x] **7.2 Correction-to-Rule Ratchet**
  - **Scope:**
    - When a user sends a diff line comment, edits-and-resends after a mistake, or resolves a `stuck.ts` loop, offer one-click promotion into a scoped project memory, permission rule, or post-edit diagnostic—and track whether repeat stuck signals decline over time.
  - **Acceptance:**
    - Never writes repository instruction files or rules automatically without explicit user confirmation.
