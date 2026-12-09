# Audit fixes — implementation plan

Created 2026-12-08 from the whole-project audit. Principle: make `npm run verify`
green first (correctness), then cheap wins, then structural debt. One fix at a
time, failing test first, full-suite re-run after each cluster.

## Baseline (measured 2026-12-08)

- `tests/harness.test.mjs`: 371 pass / **31 fail** (402 tests) — clusters A/B/C below
- `cargo test --lib`: 242 pass / **1 fail** (`native_shell_captures_and_rewinds_an_approved_delegated_step`, lib.rs:6844)
- Passing already: typecheck, `test:ui` 658/658, versions, a11y, contrast, notices, `build:ui`

## Outcome (2026-12-08, implemented)

The failures existed at HEAD too (33 fail at HEAD vs 31 in the working tree) —
the working-tree playbooks removal was a red herring. Three real root causes:

1. **Seatbelt probe (main fix).** `sandboxBackend()` only checked that
   `/usr/bin/sandbox-exec` exists. On this host it exists but refuses to apply
   a profile (`sandbox_apply: Operation not permitted`, exit 71), so *every*
   sandboxed command died instantly — cascading into all 31 harness failures
   (hooks, shells, MCP stdio servers all run sandboxed). Fix: `seatbeltUsable()`
   actually applies a trivial profile and reports the backend as `"none"` when
   refused; commands then run unsandboxed instead of not at all. Covered by a
   new test in `tests/isolation.test.mjs`.
2. **`pgrep` fallback in `descendantsOf`.** `/bin/ps` cannot be spawned at all
   on this host (EPERM), and the synchronous throw escaped the promise,
   hanging `terminateTree`. Fix: fail-soft to an empty family on spawn failure,
   then BFS via `pgrep -P` (which does spawn). The escapee/Stop tests and both
   `terminateTree` isolation tests now pass.
3. **Manual compaction of an over-budget short history.** A thread with a few
   huge user messages could neither compact (`COMPACT_MIN_MESSAGES = 6` guard)
   nor trim (no tool results to shrink), and hard-failed every turn. Fix:
   `compactSession` now also proceeds when `overBudget(live)` — measured with
   the real system prompt + offered tools — says the fitted history still
   exceeds the window. The summary-retry path (`parseContextLimit` learned
   window) now fires for manual compaction too.

Native failure was a stale `packages/glitter-harness/dist/index.js` (built
before the isolation fix); `npm run build:bridge` cleared it.

Result: harness 397/397, isolation 23/23, native 243/243, cli/bridge-dispatch/
bridge-parity/background-shell/mcp-sse suites all green.

## Phase 1 — Fix the delegated-shell regression (clusters A+B+C share a root)

- [x] Reproduce one minimal failing test in isolation with full output
- [x] Bisect: does the failure exist at HEAD or only in the working tree?
      **At HEAD too** (33 vs 31) — not a working-tree regression.
- [x] Root-cause: `sandbox-exec` present but refusing to apply (see Outcome #1)
- [x] Minimal fix; re-run the single test, then the full harness suite

## Phase 2 — Remaining harness clusters (if Phase 1 doesn't clear them)

- [x] Cluster A: post-tool hooks / diagnostics — cleared by root fix #1
- [x] Cluster B: shell timeout/background/Stop/process-group — cleared by
      root fixes #1 + #2 (pgrep fallback)
- [x] Cluster C: MCP lifecycle — cleared by root fix #1
- [x] Native: `lib.rs:6844` delegated-shell marker read — stale bridge bundle;
      rebuilt, passes

## Phase 3 — Quick wins (low risk, high value)

- [x] `catalog.rs:550,560`: `.expect(...)` → returned `Err` (defense in depth;
      `read_config` already guarantees an object)
- [x] Lazy xterm — **already done**: `TerminalPane.tsx:67` dynamic-imports
      `@xterm/xterm`; no change needed
- [ ] Clippy: fix the 7 lib warnings (`cargo clippy --fix`) — **deferred**
      (check was interrupted; re-run `cargo clippy --lib` when convenient)
- [x] `packages/glitter-harness/package.json`: added `engines` matching root
- [x] Docs: status note added to `docs/REMEDIATION_PLAN.md`; its historical
      `AGENT_GUIDE.md` mentions left as history (the file was deleted in the
      working tree; `AGENTS.md` no longer references it)

## Phase 4 — Tooling gates in `verify` (not done — follow-up)

- [ ] Add a linter: ESLint (flat config) scoped to `apps/desktop/src` +
      `packages/glitter-harness/src`; wire `npm run lint` into root `verify`
- [ ] Add `cargo clippy --all-targets -- -D warnings` and `cargo fmt --check`
      to `verify` (script or package.json); CI already runs `verify` on macOS

## Phase 5 — Structural debt (each step independently shippable; do after green)

- [ ] Split `src-tauri/src/lib.rs` (7,829 lines) by responsibility — e.g.
      `grants.rs`, `audit.rs`, `bridge.rs` — keeping the 63-command surface
      unchanged; `cargo test` after each extraction
- [ ] Split `harness/host.ts` (5,155) along existing seams (turn loop, tools,
      MCP) only where a clean boundary already exists; harness suite after each
- [ ] Split `lib/store.ts` (4,961): extract selectors/theme/preview slices;
      `test:ui` after each
- [ ] Split `tests/harness.test.mjs` (10,526) into per-area files sharing the
      existing esbuild-entry preamble via a helper module
- [ ] Single `ErrorBoundary` per pane in `App.tsx` with remount keys

## Phase 6 — Final verification & handoff

- [x] Suites re-run after fixes: harness 397/397, isolation 23/23, native
      243/243, neighbor JS suites green; typecheck clean
- [ ] `npm run verify` end-to-end (note: `npm audit` needs network; run if
      online) — **not run end-to-end in this session**
- [x] Update this plan's checkboxes + `docs/REMEDIATION_PLAN.md` status note
- [x] Summarise remaining items (deliberately deferred: bridge runtime
      validation, mock-code-in-bundle, HTTP plugin URLs, 3.2 MB video in repo,
      clippy warnings, ESLint gate, god-file splits)
