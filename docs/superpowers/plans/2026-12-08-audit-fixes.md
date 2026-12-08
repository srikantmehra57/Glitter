# Audit fixes — implementation plan

Created 2026-12-08 from the whole-project audit. Principle: make `npm run verify`
green first (correctness), then cheap wins, then structural debt. One fix at a
time, failing test first, full-suite re-run after each cluster.

## Baseline (measured 2026-12-08)

- `tests/harness.test.mjs`: 371 pass / **31 fail** (402 tests) — clusters A/B/C below
- `cargo test --lib`: 242 pass / **1 fail** (`native_shell_captures_and_rewinds_an_approved_delegated_step`, lib.rs:6844)
- Passing already: typecheck, `test:ui` 658/658, versions, a11y, contrast, notices, `build:ui`

## Phase 1 — Fix the delegated-shell regression (clusters A+B+C share a root)

Hypothesis to verify: the 94-file working tree removed `playbooks.ts` registration
and changed `host.ts` turn flow; bash tool calls now fail/no-op, which cascades
into hooks, diagnostics, background shells, grants and MCP tests that all drive
`bash {command:'echo …'}`. Evidence: failing tests create files via `bash`
(e.g. `approved.txt` ENOENT) and hooks never run after a bash call.

- [ ] Reproduce one minimal failing test in isolation with full output
- [ ] Bisect: does the failure exist at HEAD (`git stash` in a worktree) or only
      in the working tree? Record the answer before touching code.
- [ ] Root-cause the bash failure (check `tools.ts` diff, `shells.ts`,
      `permission/policy.ts`, and the playbooks deletion)
- [ ] Minimal fix; re-run the single test, then the full harness suite

## Phase 2 — Remaining harness clusters (if Phase 1 doesn't clear them)

- [ ] Cluster A: post-tool hooks / diagnostics (5 tests)
- [ ] Cluster B: shell timeout/background/Stop/process-group (tests at
      harness.test.mjs ~2400–5200, 8656, 9389)
- [ ] Cluster C: MCP lifecycle — discovery, `tools/list_changed`, revocation,
      per-session generation cleanup (harness.test.mjs ~7900–9900)
- [ ] Native: `lib.rs:6844` delegated-shell marker read

## Phase 3 — Quick wins (low risk, high value)

- [ ] `catalog.rs:550,560`: replace `.expect("read_config returns an object")`
      with a returned `Err`/fallback; add/extend a unit test with malformed JSON
- [ ] Lazy-load `TerminalPane` (xterm 332 kB) like `SettingsModal`:
      `const TerminalPane = lazy(...)` in `ThreadView.tsx`; verify chunk output
- [ ] Clippy: fix the 7 lib warnings (`cargo clippy --fix`), test-only
      `await_holding_lock` warnings left or `#[allow]`-annotated with reason
- [ ] `packages/glitter-harness/package.json`: add `engines` matching root
      (`^22.22.2 || ^24.15.0 || >=26.0.0`)
- [ ] Docs: remove/replace stale `AGENT_GUIDE.md` reference in
      `docs/REMEDIATION_PLAN.md`; note plan status there

## Phase 4 — Tooling gates in `verify`

- [ ] Add a linter: ESLint (flat config) scoped to `apps/desktop/src` +
      `packages/glitter-harness/src`, no `any`/unused-var regressions tolerated;
      wire `npm run lint` into root `verify`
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

- [ ] `npm run verify` end-to-end (note: `npm audit` needs network; run if online)
- [ ] Update this plan's checkboxes + `docs/REMEDIATION_PLAN.md` status note
- [ ] Summarise remaining items (deliberately deferred: bridge runtime
      validation, mock-code-in-bundle, HTTP plugin URLs, 3.2 MB video in repo)
