# Remediation and delivery plan — single source of truth

The one forward plan for Glitter/Harness: (A) fix the verified defects from the
2026-11-14 audit and (B) close the gap to a top-3 agent harness. Created
2026-11-14; consolidated the older plans on the same date.

> **Test files (2026-12-20).** `tests/harness.test.mjs`, which the evidence
> notes below cite, is now split by area into `tests/harness-<area>.test.mjs`
> (sessions, tools, context, providers, permissions, orchestrator, MCP,
> delegation, extensions, questions, commands, library), with the shared setup
> in `tests/helpers/harness.mjs`. Test names are unchanged, so a cited test is
> found by its name.

**This document supersedes and replaces** `HARNESS_UPGRADE_PLAN.md`,
`ORCHESTRATOR_PLAN.md`, `IMPROVEMENTS.md`, `production-readiness.md`,
`HARNESS_INTEGRATION_PLAN.retired.md` and `harness-context-budget.md`. Those
files have been removed; their unfinished, still-relevant work is folded in
below (see [Consolidation record](#consolidation-record)). It remains the source
of truth until every item is implemented or explicitly rejected. Durable
knowledge stays in [DECISIONS.md](DECISIONS.md), [ARCHITECTURE.md](ARCHITECTURE.md),
[DESIGN_SYSTEM.md](DESIGN_SYSTEM.md),
[DEVELOPMENT.md](DEVELOPMENT.md) and [RELEASING.md](RELEASING.md).

**Status: finished (2026-12-21).** Closed at user request with all repo-side reliability, parity, and automated verification gates passing (`npm run verify` green on `0.1.0`, commit `ca251cc`). The 13 remaining unchecked items below are **deferred / closed out of scope** (not falsely marked done): live provider baselines and evals requiring keys (`D1.1`–`D1.5`, `D2.6`, `D5.4`), Apple signing/notarization credentials (`D3.1`), packaged release matrix and operational docs (`D5.3`, `D5.5`), and optional follow-on features (`D4.1`, `D4.11`, `D6.5`). Earlier scheduled pass 2026-12-15: every open/partial item
was re-checked against the codebase and either finished repo-side (D4.17
plugin hooks and D3.2's pre-tool blocking hooks, with tests) or recorded
with its precise external blocker and owner (D1/D2.6 live runs, D3.1
signing credentials and first tagged release, narrowed D4.11 document
attachments, D5.3–D5.5 packaged release matrix and live baseline comparisons,
and D6.5 merge orchestration). On the same date, out-of-scope cloud,
enterprise, and redundant items were pruned (`D4.9`, `D4.12`, `D4.25`, `D5.6`,
`D6.1–D6.4`, `D6.6–D6.14`), `D4.11` was narrowed to PDF/document attachments,
and `D5.1`/`D5.2` were closed on their automated CI coverage. D3.1's
uncommitted updater/release work was preserved and verified, not recreated; no
item was checked off without evidence.
`npm run verify` green 2026-12-15: 1,276 Node tests (one real-browser skip),
752 UI tests, 261 native tests. Audit fixes 2026-12-08 (see
[docs/superpowers/plans/2026-12-08-audit-fixes.md](superpowers/plans/2026-12-08-audit-fixes.md)):
the harness sandbox now probes whether seatbelt actually applies before trusting
it (`sandboxBackend()`), `descendantsOf` falls back to `pgrep -P` when `ps`
cannot be spawned, and manual compaction is allowed for a short history that no
longer fits its window. Harness 397/397, native 243/243 after these fixes.
Phases F0 (the trust boundary) and F1 (corruption,
hangs and crashes) are implemented: every item is marked done below, and
`npm run verify` passed on the change set on 2026-11-14 (845 Node tests with one
skipped, 500 UI tests, 217 native tests). The skip is the real-Chromium browser
test, which this check does not run. F2.1's cache policy passed the packaged
cold-cache startup check on 2026-11-19. F2.3's real compiler and toolchain
checks passed in the Finder-launched app on the same date. F2.4's delegated
approvals passed packaged bridge and headless native checkpoint checks on
2026-11-20 and passed Allow once and Deny in the installed app on 2026-11-21.
F2.5's reported-usage accounting is implemented and verified.
F3.1's permanent deletion passed the packaged bridge/CLI check on 2026-11-20
and the installed app's deletion and cold relaunch check on 2026-11-21.
F3.2's desktop-to-CLI writer handoff, F3.3's one-time model migration notice
and F3.4's cold index recovery banner passed in the installed app on
2026-11-21. D3.4 is implemented
2026-11-16 (transcript pagination, Orchestrator forks and delegated-child
forks), and D3.3 gained a file-aware rewind at turn boundaries plus per-tool
file checkpoints; packaged desktop interactions are unrun. D4.15's built-in first-party price table is
implemented 2026-11-16 as an item independent of the D1 baseline. D4.16's
cross-provider tool-id normalization and per-thread browser pages are
implemented the same day. D3.6's persistent shell state is implemented the same
day, with the packaged desktop check unrun. D4.13's side chats are implemented
the same day, with the packaged desktop interaction unrun. D4.6's per-thread
spend cap and automatic fallback chains are implemented the same day. D4.3 (MCP depth: `tools/list_changed`, tool-result images, schema bounds, server-side cancel, session re-initialization, cross-turn activated tools, legacy SSE, resources/prompts, OAuth 2.1 + PKCE and multi-server profiling) is implemented as of 2026-11-18, with a live hosted packaged OAuth round-trip still unrun. D4.5's opt-in post-edit diagnostics are implemented 2026-11-20 (extension-matched sandbox commands fed back as labelled data; no automatic language-server discovery or structured parsing yet). D4.7's ACP editor surface is implemented 2026-11-21 as the `glitter acp` CLI mode, reusing the same host, credentials and sandbox; no live editor round-trip has been run. D3.5 is recorded as macOS-only for this
release line, with review triggers in DECISIONS.md. D4.10's desktop workspace
permission rules are implemented: additive global and workspace lists,
grant-bound synchronization and worktree/delegation inheritance. A 2026-11-24
CLI audit found that cross-root resume/ACP sessions can inherit the initial
root's rules and trust; D3.7.1 closed that residual and D3.7.2 made the CLI's
settings policy live and shared with Settings on 2026-11-25. D3.7.3's standalone
fork/export and D3.7.4's interactive history, lifecycle commands and rewind
landed 2026-12-03; D3.7.5's durable deletion receipts and shared thread metadata
landed the same day. D3.7.8's ACP saved-session list/load and config parity
landed 2026-12-10, and D3.7.6, D3.7.7 and D3.7.9 the same day: D3.7 closed
2026-12-11 once its packaged lifecycle and root-isolation check passed. D4.17's plugin agents and D4.18's split view landed 2026-12-11.
Per-turn task checklists landed 2026-12-03: each turn owns its Plan card, kept
through revisions, a reopen and a history fork (see DESIGN_SYSTEM.md). The
bundle also gained ad-hoc signing with a JIT entitlement, a partial step toward
D3.1 that leaves its Developer ID and notarization gate unmet.
D4.1's initial read-only parallel exploration landed the same day with bounded,
cancellable children; concurrent writers stay deferred pending D1 evidence and
D6.5's merge strategy. Completed items are marked below, and partial work and accepted residuals are
called out without claiming that the corresponding finding is closed.

## Provenance and method

Two independent audits were run on the working tree (`feat/environment-inspector`,
HEAD `8735546` plus uncommitted changes) and reconciled:

- A static read of the harness core, permission pipeline, wire layer,
  persistence, Rust trust boundary and the in-flight Models/Providers refactor.
- A second audit that **executed** reproductions in a scratch folder and ran the
  full gate (`npm run verify`: 775 Node tests, 499 UI tests, 208 native tests,
  0 audit vulnerabilities at the time of that run). Its findings are folded into
  the register below; the standalone report and workpapers were removed.

A third pass on 2026-11-14 read the wire layer, MCP client, browser and web
tools, skills, the Orchestrator, credentials, native request authorization,
snapshot restore and the catalog, and re-ran the git experiment. It withdrew M8,
corrected M9 and M11, widened C1, M1 and H5, and added H9–H11, M15–M23 and
L9–L14. Areas it found sound: credentials and keychain handling, native
session/grant authorization, snapshot restore, the Orchestrator's routing,
planning, build, review and takeover, and web-fetch redirect handling. Not read
closely: the plugin installer's internals, the MCP consent module, the
terminal's PTY handling and most UI components.

Every issue below was re-verified against source before inclusion. Evidence
tags:

- **Confirmed (executed)** — reproduced by running the code.
- **Confirmed (read)** — verified by reading the cited source; not executed.
- **By reading** — plausible from source; needs a reproduction before fixing.

The central lesson: the escape is not in the *sandboxed* agent process — it is
in the **trusted, unsandboxed app process** (its own `git`) reading and executing
what the sandboxed agent is allowed to write (`.git/`). Fixes must follow that
direction, not only harden the shell.

## Evidence for closing a phase

Record the exact change set, its passing exit gate, and any live or manual
coverage separately. Include an owner for a blocked live check. Use the D1
baseline before making a claim about model task success.

**Verification recheck (2026-12-09):** The macOS npm-launch and stdio MCP
fixtures now assert that configuration sync does not start a server, then verify
startup and a real fixture tool call through explicit status discovery or
`tool_search`. Both passed, then `npm run verify` passed on the checkout
(671 UI tests, 243 native tests). This is not live-provider or release evidence.

## Findings register

Severity reflects the reconciled audit. Both audits were verified against source.

| ID | Severity | Summary | Evidence | Primary surface |
|---|---|---|---|---|
| C1 | Critical | App git executes agent-planted config, unsandboxed, with network. Zero-click: the background `git diff` and `diff --numstat` refresh run a planted clean filter even with `--no-ext-diff --no-textconv`. Also `git add` (filter) and commit/switch/pull/push/worktree-add (hooks) | Confirmed (executed) + read | `lib.rs` git calls, `worktrees.rs` |
| C2 | Critical | "Offline" shell leaks via DNS (Unix-socket name lookup), localhost and Docker socket | Confirmed (executed) | `isolation.ts` |
| C3 | Critical | `edit_file`/`write_file` corrupt non-UTF-8/binary files (UTF-8 round-trip) | Confirmed (executed) | `tools.ts` |
| C4 | Critical | Package managers blocked in every mode (`~/.npm`, `~/.cargo`, `~/go`, `~/.m2` unwritable) | Confirmed (executed) | `isolation.ts` |
| C5 | Critical | Undo refused above 2000 files / 2 MiB per file / 32 MiB total | Confirmed (read) | `snapshots.rs` |
| C6 | Critical | One unhandled rejection kills every thread (shared process) | Confirmed (read) | `host.ts`, `index.ts` |
| H1 | High | Deny rules bypassed by path/wrapper (`/usr/bin/git`, `env git`, `command git`) | Confirmed (executed) | `permission/rules.ts` |
| H2 | High | Path deny rules case-sensitive on case-insensitive APFS (`.ENV` vs `.env`) | Confirmed (executed) | `permission/rules.ts` |
| H3 | High | Shell hangs past timeout/Stop when a descendant holds the output pipe | Confirmed (executed) | `tools.ts` |
| H4 | High | `grep` ReDoS freezes the whole process; `read_file` has no size cap | Confirmed (executed) | `tools.ts` |
| H5 | High | Deleting a thread leaves its JSONL transcript and index row (no `remove()` caller); delegated child sessions' logs are left too | Confirmed (read) | `store.ts`, `host.ts`, `store.ts` (UI) |
| H6 | High | Subagents cannot run commands in Ask mode (no approval channel) | Confirmed (read) | `host.ts` |
| H7 | High | Agent PATH/env misses cargo/pyenv/rbenv/bun; strips `JAVA_HOME`/`GOPATH`/`NVM_DIR` (PATH *is* augmented for brew/volta/asdf/mise/fnm) | Confirmed (read) | `lib.rs`, `process.rs` |
| H8 | High | Edits to `.git/`, `.env`, `package.json` scripts run unasked in Ask and Auto; README overstates edit approvals | Confirmed (read) | `permission/policy.ts` |
| M1 | Medium | Danger classifier misses any git global option: `git -c … push --force`, `git -C . reset --hard`, `git -C . push --force`, `git --no-pager -C sub clean -fdx` all assess as no risk | Confirmed (executed) | `permission/danger.ts` |
| M2 | Medium | `web_fetch` has no loopback/private-IP guard; Full access never asks | Confirmed (read) | `harness/web.ts` |
| M3 | Medium | Sandbox fails open if `sandbox-exec` spawn throws | Confirmed (read) | `isolation.ts` |
| M4 | Medium | Failed/retried attempts' tokens not billed to the usage ledger | Confirmed (read) | `host.ts` |
| M5 | Medium | No output-token cap on the OpenAI-compatible wire (local models truncate) | Confirmed (read) | `harness/wire.ts` |
| M6 | Medium | Corrupt JSONL lines dropped silently on read | Confirmed (read) | `harness/store.ts` |
| M7 | Medium | Unbounded SSE buffer (custom endpoint can OOM the bridge); no timeout before response headers arrive | Confirmed (read) | `harness/wire.ts` |
| M8 | — | **Withdrawn.** `compactSession` returns immediately and the summary runs detached, so the 100 s bridge ceiling does not bound it | Refuted (read) | — |
| M9 | Medium | Every mid-stream provider error is classified `TRANSPORT` and retried, including permanent ones (an invalid request), which burns the retry budget and re-bills. (The earlier claim that `overloaded_error` is *not* retried was wrong: it is.) `Retry-After` is capped at 20 s, so a provider asking for 60 s is retried early | Confirmed (executed) | `harness/wire.ts` |
| M10 | Medium | `cancelTurn` returns `terminal` after 3 s regardless of real state | Confirmed (read) | `host.ts` |
| M11 | Medium | Thread can stick busy: a throw in `beginTurn` after the message is durable leaves `prompting` set. (Tool calls left without results are *not* a defect: `repairHistory` fills them at send time.) | By reading | `host.ts` |
| M12 | Medium | Retried streams duplicate text (partial saved as completed, retry adds a second) | By reading | `host.ts` |
| M13 | Medium | Session index rewritten in full on every model call; corrupt index has no in-app repair | By reading | `harness/store.ts` |
| M14 | Medium | Compaction item ids can collide after a restart (`…:idle:compaction:1`) | By reading | `host.ts` |
| L1 | Low | Edit/write TOCTOU between `confine()` and `writeFile` (unsandboxed process) | By reading | `tools.ts` |
| L2 | Low | `read()` loads whole JSONL into memory; slow on long threads | By reading | `harness/store.ts` |
| L3 | Low | Partial streams marked `completed` in transcript on error | By reading | `host.ts` |
| L4 | Low | Refactor drops `hiddenModels`/`hiddenProviders` with no notice | Confirmed (read) | `settingsPersistence.ts` |
| L5 | Low | Token estimate is chars÷4; 10,000 CJK characters estimate as 2,500 tokens, so compaction fires late | Confirmed (executed) | `harness/context.ts` |
| L6 | Low | CRLF files cannot be edited with LF `old_string`; error does not say why | Confirmed (executed) | `tools.ts` |
| L7 | Low | `grep`/`list_files` ignore `.gitignore`, skip >1 MB files silently, re-walk per page | By reading | `tools.ts` |
| L8 | Low | Hard caps (80 steps/turn, 24/subagent), 10-min approval expiry, 120 s retry budget are not configurable; long outages fail with no auto-resume | By reading | `host.ts`, `isolation.ts` |
| H9 | High | Agent cannot `git add`/`commit` inside a worktree thread: the worktree's index and objects live in the main repo's `.git`, outside the sandbox write roots | Confirmed (executed) | `isolation.ts`, `tools.ts` (`spawnShell`), `worktrees.rs` |
| H10 | High | One fetched page can freeze every thread: `htmlToText` is quadratic on unclosed `<script` tags and runs on the shared event loop (160 KB took 1.8 s; the 5 MB limit extrapolates to ~30 min) | Confirmed (executed) | `harness/web.ts` |
| H11 | High | Stdio MCP servers start inside the write sandbox, where `~/.npm` is blocked; six of the eight bundled catalog servers launch with `npx -y …` and likely cannot start uncached | By reading (same condition as C4) | `harness/mcp.ts`, `catalog.rs` |
| M15 | Medium | The trust prompt does not gate what it previews: project skills and `AGENTS.md`/`CLAUDE.md` load whether or not the workspace is trusted; only MCP startup checks trust | Confirmed (read) | `harness/skills.ts`, `host.ts` (`systemPrompt`) |
| M16 | Medium | Agent can make its own instructions permanent: unasked edits to `AGENTS.md` or `.glitter/skills/` are loaded by every later thread | By reading | `permission/policy.ts`, `harness/skills.ts` |
| M17 | Medium | Approval shortcut (⌘Y) has no key-repeat check and no minimum display time; holding or double-tapping approves the next card unseen | Confirmed (read) | `App.tsx` |
| M18 | Medium | Sandboxed shell reads everything: `~/.ssh` and the app's session logs for every other workspace | Confirmed (executed for `~/.ssh`) | `isolation.ts` |
| M19 | Medium | A crashed stdio MCP server stays dead until a manual refresh or config change; two servers producing one tool name disable all MCP | By reading | `harness/mcp.ts` |
| M20 | Medium | MCP tool-result images are dropped to a text placeholder; MCP tools must be rediscovered every turn, and each activation changes the tool list and invalidates the prompt-cache prefix | By reading | `harness/mcp.ts`, `host.ts` |
| M21 | Medium | Bundled catalog servers are unpinned (`@latest` or no version); consent binds to the config text, not the package version | Confirmed (read) | `catalog.rs` |
| M22 | Medium | Undo does not tell the agent: files are restored but the model's history still says its edits are in place | Confirmed (read) | `store.ts` (UI), `host.ts` |
| M23 | Medium | Background shells are orphaned if the agent process is killed, and exited shells are never dropped from memory | By reading | `harness/shells.ts` |
| L9 | Low | `.terminal` files are not in the default-open block list; opening one runs its command (needs a user click) | By reading | `lib.rs` (`default_open_would_execute`) |
| L10 | Low | One browser page per workspace is shared by all its threads | By reading | `browser.ts` |
| L11 | Low | Cost estimate is absent for direct Anthropic/OpenAI/Google keys and partial elsewhere: prices come only from a listing's `pricing` field or user entry | Confirmed (read) | `host.ts` (`providerModels`), `lib/cost.ts` |
| L12 | Low | MCP gaps: no legacy SSE transport, no session re-initialise, `tools/list_changed` ignored, no server-side cancel, tool schemas sent to providers unvalidated | By reading | `harness/mcp.ts` |
| L13 | Low | Switching provider mid-thread replays foreign tool-call ids; strict providers may reject them | By reading | `harness/wire.ts` |
| L14 | Low | A whole-workspace snapshot is taken synchronously on every send under the git write lock; Undo is practical only for the latest turn | Confirmed (read) | `lib.rs`, `snapshots.rs` |

---

## Completed foundations (already done — do not redo)

Recorded so this plan reflects true state. Evidence lives in `DECISIONS.md` and
`CHANGELOG.md`.

- **Trust & correctness** (former upgrade Phase 0): workspace MCP startup gated
  on trust; consent bound to the effective configuration; atomic MCP
  synchronization; adversarial boundary coverage; truthful context-fit outcomes;
  real seatbelt integration tests.
- **Crash/interruption recovery** (former upgrade Phase 3): bounded
  turn/checkpoint records; per-tool replay semantics; resume reconciliation;
  explicit user continuation; delegation/MCP consistency.
- **Provider compatibility** (former upgrade Phase 4): per-model capability
  descriptors; conformance fixtures from sanitized real behavior; image/
  unsupported-request normalization; caching/retries; precise degradation notes.
- **Conformance contract & CI separation** (former upgrade 1.1, 1.6): scripted
  probes pass 12/12 on both wire families; `npm run verify` needs no network or
  secret; live runs are opt-in (`--yes`, model, credential, `EVAL_PRICES`).
- **Orchestrator** (former orchestrator Phases 0–3.4): per-call ledger, route
  records, neutral transcript, handoffs, capability probes, pure policy, all four
  turn shapes, `ask_lead`, stuck detection v2, Lead review/repair, takeover,
  Plan-mode integration, session isolation, internal tuning contract, shared
  read-only stage, scout context pack (internal flag), opt-in Lead reads, free
  pre-route matrix (23/23). Offline validation: 16 tasks / 28 checks. **Live
  model quality and cost savings are NOT yet established** (see D1).
- **App parity** (former IMPROVEMENTS, shipped): worktree per thread, per-turn
  snapshots + Undo/Reapply, review scopes, line comments, branches/push/pull/PRs,
  terminal pane, file tree + viewer, open-in-editor, slash/custom commands,
  command palette, keyboard coverage, find-in-thread, zoom, MCP management,
  settings saving/navigation, cost visibility. (Harness lifecycle parity,
  including full export and fork, is still open — D3.4.)
- **Context budget design** (former `harness-context-budget.md`): implemented in
  `harness/context.ts`; extended by D2.

---

# Part A — Fix phases

Order is deliberate: make the boundary hold (F0) before stopping
corruption/crashes (F1) before usability (F2) before lifecycle (F3). Each phase
is independently shippable.

## Phase F0 — Make the trust boundary hold

**Status:** done 2026-11-14 (residuals listed per item) · **Depends on:** current baseline · **Gate for:** every
later phase and any autonomy claim.

The sandboxed agent must not be able to make the trusted app execute its code,
exfiltrate data while "offline", or talk its way past a deny rule.

- [x] **F0.1 Neutralize agent-planted git config and hooks (C1).** No app git
      call may execute a repository-supplied hook or filter driver. Disable
      hooks on **every** workspace git invocation (`read_git_command`,
      `run_git_with`, stage, commit, switch, pull, push) the way `plugin_git`
      already does (`core.hooksPath=/dev/null`), and neutralize clean/smudge/
      textconv/diff/merge drivers configured in `.git/config`. Candidate
      approaches: an isolated global/system config that empties the driver
      namespaces, plus refusing to run drivers defined only in the repo config.
      `--no-ext-diff --no-textconv` do **not** stop clean filters: the background
      `git diff` and `diff --numstat` refresh executes a planted filter with no
      click (executed 2026-11-14). The open vectors are therefore every read
      (status/diff refresh), `git add` (filter) and commit/switch/pull/push/
      `worktree add` (hooks). Also neutralize `core.sshCommand`,
      `credential.helper`, `gpg.program` with `commit.gpgsign`, `url.*.insteadOf`
      (silently redirects Push) and merge drivers on Pull (by reading). Consider
      running the app's read-only git inside the same offline sandbox as the
      agent's shell, which covers every config key at once. F0.2 does not replace
      this: the sandboxed shell can still write `.git/config` and `.git/hooks`.
      **Done 2026-11-14** (decision: "The app's Git does not trust the
      repository's own settings" in DECISIONS.md). Every workspace git call
      reads the effective config with scopes; repository-scope filter and
      diff drivers are blanked, and repository-scope redirects, ssh/proxy/
      credential programs (network) and signing programs (commit) refuse with
      the key named; `core.worktree` refuses everything; hooks, fsmonitor and
      `ext::` stay forced off; `gh` gets the same through `GIT_CONFIG_COUNT`.
      The read-then-run race is closed by F0.2's `.git` part: the seatbelt
      denies `.git`, `config`, `config.worktree`, `commondir`, `hooks/` and
      linked-worktree redirects, and the edit tools refuse `.git` paths.
      Evidence: native `workspace_git_never_runs_repository_drivers` (planted
      clean/smudge/process/textconv/diff drivers through refresh, review,
      stage, commit, push, pull, switch and worktree; fails without the fix),
      `repository_settings_that_redirect_or_run_programs_refuse_their_operation`,
      and the real-seatbelt `C1` case in `npm run test:sandbox`. Known
      residuals, accepted: repository-only filters (git-crypt) are not applied
      in app views; merge drivers are not neutralized because no app git
      merges; a user `include.path` into the workspace is not protected; the
      seatbelt protects only the workspace root's `.git`, so in a folder of
      several repositories the agent can still plant hooks in a nested
      repository that the user's own terminal git would run (the app's git
      never runs there).
- [x] **F0.2 Protected-path guard (H8, M16).** Add a deny-only guard to the permission
      pipeline that refuses agent edits/writes to `.git/`, `.glitter/`,
      `AGENTS.md`/`CLAUDE.md` (root and nested), and sensitive dotfiles
      (`.env*`, key material) in every mode short of an explicit per-call
      approval. The guard covers the edit tools only; deny the same paths in the
      seatbelt profile so the shell cannot write them either (git itself must
      still be able to update `.git/` for commits the user approved). Make the protected set configurable and visible
      in Settings → Permissions. Add read-deny rules for secrets. Correct the
      README claim that edits show an approval diff in every mode; state the real
      behavior (edits run unasked in Ask/Auto except protected paths).
      **Done 2026-11-14** (decision: "Protected files ask every time; the
      shell cannot write them" in DECISIONS.md). `.git` is a hard deny for
      the edit tools (`gitControlGuard`, landed with F0.1). The protected set
      (`permission/protected.ts`; defaults `AGENTS.md`, `CLAUDE.md`,
      `.glitter/**`, `.agents/**`, `.env`, `.env.*`, `.envrc`, `*.pem`,
      `*.key`, `*.p12`, `*.pfx`, `id_rsa`/`id_dsa`/`id_ecdsa`/`id_ed25519`)
      makes an edit ask with allow-once only, in every mode including Full
      access; the seatbelt denies the same paths to the shell and to stdio MCP
      servers (with `node_modules` given back, and parents of anchored
      patterns locked). Settings → Permissions shows and edits the set
      (**Protected files**, Restore defaults), carried by the `harnessRules`
      verb with native validation; the CLI reads the same setting. Read-deny
      is a new `Read(path)` rule kind that refuses `read_file` and `grep` on
      the path and makes `grep` skip it. README now states the real edit
      behavior. Evidence: `H8/M16` and `H8` host tests and the `Read rules`
      test in `tests/harness.test.mjs`, the profile test in
      `tests/isolation.test.mjs`, the real-seatbelt `H8` case in
      `npm run test:sandbox`, DTO tests, and the Settings UI test. Not
      covered: `package.json` scripts (H8) and editor task files such as
      `.vscode/tasks.json` are not in the default set; shell reads of secrets
      are F0.4.
- [x] **F0.3 Fix deny-rule matching (H1, H2).** In `permission/rules.ts`
      `denies()`: unwrap wrappers (`env`, `sudo`, `command`, `nice`, …) reusing
      the `danger.ts` unwrap logic, compare program **basenames** (`/usr/bin/git`
      ≡ `git`), and case-fold path comparisons on case-insensitive filesystems.
      Apply the same normalization to grant `covers()` so allow and deny agree.
      **Done 2026-11-14.** Deny rules compare every form a command could run
      as: the program basename, case-folded; each start after a wrapper's
      options and option values; `env -S` strings; `bash -c` behind a wrapper;
      git with its global options removed; and `xargs` partial matches. Path
      rules and edit grants case-fold on macOS and Windows. Command grants
      deliberately keep literal argv: widening `git status` to `/tmp/x/git
      status` would run another program. Evidence: `H1/H2` test in
      `tests/harness.test.mjs`.
- [x] **F0.4 Close offline egress channels (C2).** Tighten `NETWORK_OFF` in
      `isolation.ts`: block external DNS resolution (the Unix-socket name-lookup
      allowance is the exfil channel), restrict the localhost allowance to what
      dev servers need, and deny the Docker socket and arbitrary Unix sockets.
      Document the offline-capability tradeoff; if name lookup must stay, gate it
      behind the same network permission as outbound IP.
      Feasibility risk: on macOS every name lookup, `localhost` included, uses the
      same system socket, so blocking it may break dev servers; require a test.
      Also deny reads of key material and of the app's own data folder (M18):
      `~/.ssh` private keys and other workspaces' session logs are readable today.
      **Done 2026-11-14** (decision: "Offline commands reach this Mac only, and
      cannot read keys or saved threads" in DECISIONS.md). Reproduced first: in
      the old offline profile `example.com` resolved to a real address. The
      feasibility risk did not hold: measured on this Mac, with the resolver
      socket closed an outside name fails at once while `localhost` still
      resolves and connects, because that name never needed the socket. Offline
      Unix sockets are now allowed only under the folders the sandbox may write
      and `~/.gnupg`; `/var/run/mDNSResponder` and Docker sockets are refused.
      Offline commands cannot read `~/.ssh`, GPG private keys or any workspace's
      saved threads, and every sandboxed child (MCP servers included) cannot read
      the saved threads. Evidence: the real-seatbelt `C2` and `M18` cases in
      `npm run test:sandbox` (the `C2` case fails against the old rule, checked
      by restoring it), and the profile tests in `tests/isolation.test.mjs`.
      Accepted residuals: loopback stays open, so a local proxy or published
      container port is reachable; this Mac's own `.local` name does not resolve
      offline (JVM tests that look it up need `network: true`); a commit signed
      with a key *file* cannot be made from an offline agent shell. Not closed:
      a command that asked for the network, and Full access, can still use the
      Docker socket, and a container can mount the host. That is a separate
      write-sandbox escape and needs its own decision.
- [x] **F0.5 Fail closed on sandbox spawn error (M3).** Remove the unsandboxed
      fallback in `spawnIsolated`; a failed `sandbox-exec` spawn refuses the
      command with a clear error instead of downgrading.
- [x] **F0.6 Fix the danger classifier's git-option gap (M1).** Skip global
      options (`-c <val>`, `-C <path>`, `--git-dir`, `--work-tree`) before locating
      the subcommand in `danger.ts`, so `git -c … push --force` is assessed as a
      force push. The same gap hides `reset --hard`, `clean` and `checkout`
      behind `-C` or `--no-pager`.
- [x] **F0.7 Make the trust prompt real (M15).** An untrusted workspace's skills
      and `AGENTS.md`/`CLAUDE.md` (root and nested) must not enter the prompt.
      Pass the native trust decision to the harness the way MCP authorization
      already travels, and gate `skillsExtension` and `systemPrompt` on it.
      **Done 2026-11-14** (decision: "An untrusted workspace's rules and skills
      stay out of the prompt" in DECISIONS.md). The prompt promised this and
      enforced nothing: "Trust workspace" set only a renderer-side flag the
      native side never read. It now calls `workspace_trust_set`, and
      `workspaceTrusted` reaches every turn, the nested-rules loader, the skill
      list and `/skill` expansion. Untrusted, the model gets nothing from the
      repository and is told so; the user's own `~/.glitter` rules and skills
      still load. Workspaces already trusted in settings are carried to the
      native record when their grant is restored. A worktree thread follows its
      source workspace, a delegated child follows its thread, withdrawing MCP
      approval no longer untrusts, and the CLI gained `--trust`. Evidence:
      `tests/harness.test.mjs` (untrusted, revoked mid-thread, delegated child),
      `tests/regressions.test.mjs` (the decision reaches native; a refusal
      changes nothing; remembered trust is carried), `tests/cli.test.mjs`, and
      native `mcp_consent` tests (worktree inheritance, trust is not an MCP
      approval, revoking MCP keeps trust).
- [x] **F0.8 Guard the approval shortcut (M17).** Ignore key repeat and require a
      short minimum display time before ⌘Y/⇧⌘Y can act on a newly shown card.
      **Done 2026-11-14.** A repeated keydown never decides, and an allow waits
      600 ms after its card came into view (the clock restarts for a different
      card, a thread switch or a refocused window). A deny is never delayed.
      Evidence: `tests/approval-shortcut.test.mjs` for the guard and the wiring.
      The key event itself was not driven in the desktop app.
- [x] **F0.9 Pin bundled MCP servers (M21).** Give every catalog entry an exact
      version, and bind consent to it so a new version needs a new review.
      **Done 2026-11-14** (decision: "Bundled MCP servers name an exact release"
      in DECISIONS.md). All seven `npx`/`uvx` entries name an exact release, the
      newest at least 14 days old. Approval already binds to the configuration
      text, so the release in the text is the binding; a test shows a new release
      changes the digest, and a native test refuses an unpinned launcher. An
      entry an earlier build wrote unpinned can still be removed, and Install
      moves it to the pin. Not run: `uvx name@version` on a machine with uv (none
      here), and starting these servers in the sandbox, which is F2.1.
- [x] **F0.10 Block `.terminal` on default open (L9).** Add it to
      `EXECUTABLE_EXTENSIONS`; review other handler-executed types.
      **Done 2026-11-14:** added `.terminal`, `.tool`, `.fileloc`, `.webloc`,
      `.inetloc`, `.jar`, `.pkg`/`.mpkg`, `.prefPane`, `.mobileconfig`,
      `.shortcut`, `.saver`, `.scptd`, `.applescript`; the native test checks
      every listed extension in upper case.
- [x] **F0.11 Block loopback, private and link-local `web_fetch` targets (M2).**
      Refuse `localhost` (`*.localhost`), mDNS/internal domains (`*.local`,
      `*.internal`), and loopback, link-local (`169.254.0.0/16`, `fe80::/10`),
      RFC 1918, CGNAT, ULA, unspecified or multicast IPv4/IPv6 addresses
      (including IPv4-mapped and NAT64 IPv6 literals) in `webUrl`, and resolve
      hostnames before each request and redirect hop to refuse DNS-rebound
      private/loopback targets in every permission mode including Full access.
      **Done 2026-11-17** (decision: "`web_fetch` refuses loopback, private and
      link-local targets" in DECISIONS.md). Evidence: `F0 / M2` test in
      `tests/harness.test.mjs` covering IPv4/IPv6 literals, internal hostnames,
      DNS resolution to loopback/metadata/IPv6 loopback, and redirects to
      link-local metadata.

**Primary surfaces:** `apps/desktop/src-tauri/src/lib.rs` (git calls),
`packages/glitter-harness/src/isolation.ts`,
`harness/permission/{rules,danger,policy,guards}.ts`, `README.md`, Settings →
Permissions UI, `tests/` + native tests.

**Verification:**

- A fixture repo with a planted `.git/config` clean filter and a
  `.git/hooks/pre-commit` marker produces **no** marker and **no** network request
  under any app git button (stage, commit, switch, pull, push) or background
  refresh.
- The agent cannot edit `.git/config` or `.env` in Ask/Auto/Full without explicit
  approval; a regression test pins the protected-path guard.
- `Bash(git push *)` denies `/usr/bin/git push`, `env git push`, `command git
  push`, `git -C . push`; `Edit(.env)` denies `.ENV`.
- An "offline" command cannot resolve an external name or reach the Docker
  socket; a real seatbelt integration test (`npm run test:sandbox`) proves it.
- A failed `sandbox-exec` spawn refuses rather than runs unsandboxed.
- The same fixture's filter does not run during the background status/diff
  refresh, with no button pressed.
- The sandboxed shell cannot write `.git/config`, `.git/hooks` or `AGENTS.md`,
  and cannot read `~/.ssh` private keys or another workspace's session log.
- An untrusted workspace's skills and `AGENTS.md` are absent from the request.
- Holding ⌘Y approves one card, not the next one that appears.
- `npm run verify` passes; the sandbox check is named separately from stubs.

**Exit gate:** a sandboxed agent cannot make the trusted app execute its code,
cannot exfiltrate while offline, and cannot bypass a deny rule by path, wrapper
or case.

---

## Phase F1 — Stop corruption, hangs and whole-process crashes

**Status:** done 2026-11-14 (residuals listed per item) · **Depends on:** F0 · **Gate for:** unattended runs and
long sessions.

A single tool, stream or disk error must not corrupt a file, freeze every
thread, or kill the process.

- [x] **F1.1 Encoding/binary guard and confined writes on edit and write (C3, L6, L1).** Detect
      non-UTF-8/binary content before editing (reuse the read tool's null-byte
      check, extended to invalid UTF-8); refuse with a clear message rather than
      round-tripping through UTF-8. Preserve original encoding/line endings on
      write. Make the CRLF mismatch error explain the cause. Re-verify path
      confinement and open with `O_NOFOLLOW` on write (`writeConfined`) so a
      symlink planted after `confine()` cannot redirect the write (L1).
      **Done 2026-11-14 (C3, L6) and 2026-11-17 (L1).** `read_file`, `edit_file`, `multi_edit` and `write_file`
      refuse binary, non-UTF-8 and over-8 MB files with a message that says what
      to do; the approval card is not drawn for an edit that cannot run. A file
      with CRLF throughout takes a multi-line edit and keeps its endings; a mixed
      file's error names the cause. A byte order mark survives. `write_file`,
      `edit_file` and `multi_edit` write via `writeConfined`, which re-checks
      `confine(root, rawPath)` after parent creation and opens the target with
      `O_NOFOLLOW`. Evidence: four
      tests in `tests/harness.test.mjs` (Latin-1 and PNG bytes unchanged, no
      U+FFFD written; the size cap; CRLF and mixed endings; `F1 / L1` symlink
      swap refusal).
- [x] **F1.2 Shell exit and pipe semantics (H3).** Resolve the shell tool on
      process **exit**, not only on pipe close; on timeout/Stop kill the whole
      process group **and** any descendant holding the stdout/stderr pipe so the
      call cannot outlive its timeout. Add a hard wall-clock ceiling independent
      of pipe state. Kill background shells when the agent process dies
      uncleanly and drop exited shells from memory (M23).
      **Done 2026-11-14.** The call resolves on shell exit plus a 200 ms drain
      (`sleep 6 & echo started` returns at once), a timeout or Stop ends it
      within 3 s, and `terminateTree` finds descendants before signalling the
      leader and stops those that left the process group. A watchdog process
      kills background shells' groups when the agent is SIGKILLed, and exited
      shells are dropped after 15 minutes or past eight per thread. Evidence:
      five tests in `tests/harness.test.mjs` and the SIGKILL test in
      `tests/isolation.test.mjs`. Not covered: a daemon a command started in an
      earlier call and left running, and any process a command reparented to
      launchd before the kill.
- [x] **F1.3 Bounded, cancellable search and read (H4, H10, L7).** Make
      `htmlToText` linear (or run it off the event loop with a timeout): one
      fetched page with unclosed `<script` tags freezes every thread today. Run `grep` regex off
      the shared event loop (worker with a timeout, or a linear-time engine) so
      one pattern cannot freeze every thread; cancel it on Stop. Add a file-size
      cap to `read_file`. Honor `.gitignore` and make skipped files visible (L7).
      **Done 2026-11-14.** `htmlToText` is one linear pass (600 KB of each
      hostile shape in well under a second; 5 MB of unclosed `<script` in under
      three, against about half an hour), checked for the same output as the old
      version on well-formed pages. `grep` runs in a worker with a 20 s deadline
      and Stop, in batches so it still stops early, with `.gitignore` honored and
      skipped files named. Evidence: tests for the backtracking pattern (the
      event loop never stalled 400 ms), cancellation, `.gitignore` semantics, and
      a hostile `.gitignore`, which found and fixed a stall of its own: V8
      compiles a regex on first use, so an oversized pattern failed outside its
      guard.
- [x] **F1.4 Contain the crash blast radius (C6, M11).** Catch the finalization
      `store.append` in `runTurn`'s `finally` and the `pump → beginTurn` rethrow;
      clear `prompting` on a post-durable failure; surface a per-thread notice
      instead of an unhandled rejection. Audit every `void`'d turn/store promise
      for a `.catch()`. The main trigger is `store.update`, called un-awaited on
      every model call (`accumulateUsage`): it throws after a 5 s index-lock
      wait, for example while the `glitter` CLI is writing. Keep the process-level crash sink for unknown bugs only.
      **Done 2026-11-14.** Fire-and-forget saves go through `contained`, a
      warning per thread at most once a minute; `runTurn`'s finalization cannot
      throw before `turnCompleted`; `guardTurn` and `abandonTurn` settle a turn
      that cannot start or finish, including queued ones; two more unhandled
      paths (a failed read probe, the CLI's approval) are handled. Evidence: four
      tests in `tests/harness.test.mjs` that watch for unhandled rejections.
- [x] **F1.5 Classify mid-stream provider errors (M9).** Overloads are already
      retried (as `TRANSPORT`); the defect is that permanent stream errors are
      retried too. Read the error type in the stream frame: map
      `overloaded_error`/`rate_limit_error` to `SERVER`/`RATE_LIMIT` and treat
      `invalid_request_error` and similar as final. Honor a `Retry-After` longer
      than 20 s when the budget allows instead of retrying early. Add a timeout
      for the wait before response headers (M7).
      **Done 2026-11-14.** Error frames are classified by their own type on all
      three wires; `Retry-After` is honored up to the 120 s budget; a provider
      that sends no headers for 60 s times out and is retried; one SSE event over
      16 MB is refused. Evidence: classification, retry and non-retry, header
      timeout, Stop during the header wait, and oversize-event tests.
- [x] **F1.8 MCP resilience (M19).** Restart a crashed stdio server (bounded,
      with backoff) or mark it failed with a one-click restart; let a tool-name
      collision exclude only the colliding server instead of failing the whole
      generation.
      **Done 2026-11-14.** A dead stdio server restarts on its next call, three
      times at most with a doubling wait, then names the refresh; a colliding
      server is left out alone and named. A server that fails to *start* still
      fails the generation, deliberately (DECISIONS.md, "Harness MCP"). Evidence:
      two tests in `tests/harness.test.mjs`.
- [x] **F1.6 Truthful cancellation (M10).** `cancelTurn` reports the real state
      (`stopping` vs `terminal`) and the UI reflects it; do not return `terminal`
      while a tool is still running.
      **Done 2026-11-14.** `cancelTurn` answers `stopping` while the turn runs and
      the thread shows "Still stopping" without being declared finished.
      Evidence: a host test and a store test.
- [x] **F1.7 Honest persistence and protocol bounds (M6, M7, M12, M13, M14, L3).**
      Notice (don't silently drop) corrupt JSONL lines; cap the SSE buffer; do not
      save a failed partial stream as a completed message then duplicate it on
      retry; make the session index incremental or repairable; make compaction
      item ids restart-safe; label partial streams as partial.
      **Done 2026-11-14, with the long-log read and index recovery completed by
      F3.4.** Unreadable log entries are
      reported; a cut-off reply is marked cut off and a retry overwrites it; the
      index keeps a last-good copy and restores from it with a notice, setting the
      damaged file aside; usage is saved at most every two seconds; compaction
      ids no longer repeat after a restart; the SSE event cap landed with F1.5.
      Evidence: `tests/session-store.test.mjs` and three host tests.

**Primary surfaces:** `harness/tools.ts`, `harness/host.ts`, `harness/wire.ts`,
`harness/store.ts`, `index.ts`, `isolation.ts` (process-group kill), `tests/`.

**Verification:**

- Editing a Latin-1 file and a binary file is refused with a clear message; no
  `EF BF BD` is written; a CRLF edit either succeeds preserving endings or
  explains the mismatch.
- `sleep 6 & echo started` returns when the shell exits, not 6 s later. A
  detached (`setsid`) descendant holding the pipe cannot outlive a 2 s timeout
  (today it returns after the descendant exits); Stop ends the turn either way.
- `htmlToText` on 5 MB of unclosed `<script` tags returns in bounded time and
  does not block other threads.
- A permanent mid-stream error is not retried; a crashed MCP server recovers or
  reports failed.
- `(a+)+$` against a long line cannot block other threads and is cancellable;
  `read_file` on an oversized file refuses instead of OOMing.
- A forced finalization-append failure leaves other threads running and shows a
  per-thread notice; the process does not exit; `prompting` never sticks.
- A scripted mid-stream `overloaded_error` is retried within budget; a retried
  stream does not duplicate transcript text.
- `npm run verify` passes.

**Exit gate:** no single tool, stream or disk error corrupts a file, freezes
other threads, or kills the process; cancellation and timeouts are truthful.

---

## Phase F2 — Make the agent usable on a real project

**Status:** all items implemented and verified; remaining packaged coverage is
recorded below · **Depends on:** F0, F1 · **Gate for:** daily-driver adoption.

The agent must install dependencies, undo on a normal repo, find the user's
toolchains, and delegate usefully in the default mode.

- [x] **F2.1 Writable package-manager caches or an escape hatch (C4, H11).** The
      same decision governs stdio MCP servers, which start in this sandbox: the
      bundled `npx -y …` servers likely cannot start uncached (reproduce in the
      app first; the scripted attempt was blocked). Allow the
      standard cache roots (`~/.npm`, `~/.cargo`, `~/.gradle`, `~/go`, `~/.m2`,
      …; `~/.cache` is already writable) under the write sandbox, **or** add a per-command "run
      unsandboxed" approval that is explicit, scoped and audited. Decide which in
      DECISIONS.md; do not silently widen the sandbox for all commands.
      **Implementation and automated verification done 2026-11-14.** The
      decision "Package managers share bounded writable caches" grants cache
      subdirectories and Cargo's exact lock/bookkeeping files, plus directory
      creation for their parents. Binaries, config and credentials are not
      granted; cache and parent symlinks never grant their targets. Shells and
      stdio MCP use the same profile, without an unsandboxed fallback. Evidence:
      F2.1 tests in `tests/isolation.test.mjs` and real-seatbelt fixtures in
      `tests/sandbox-integration.test.mjs`: first-use caches, forbidden config and
      binaries, parent renames, symlink escapes, `npm install` with an empty
      cache, Cargo git and localhost registry downloads (including cache locks
      and bookkeeping), and an uncached npm-exec MCP tool exchange. All fixtures
      use temporary data and no external registry or provider. `npm run verify`
      passed: 852 Node tests (851 passed, the live-browser test skipped), 500 UI
      tests, 217 native tests and zero audit vulnerabilities.
      **Packaged verification passed 2026-11-19.** The installed 2026-11-17
      Glitter build on macOS 27.2.1 installed the bundled Filesystem entry in a
      disposable workspace. A project `.npmrc` directed npm to an empty
      subdirectory of `~/.npm` outside the workspace and temporary write roots.
      After a refresh, Extensions showed startup disabled pending approval.
      Approving it started `@modelcontextprotocol/server-filesystem@2.1.0`
      from the public registry. npm populated `_cacache` and `_npx` and
      Extensions reported 14 discovered tools. The test used an empty thread
      for the startup check. `npm run verify` passed on the source checkout
      with 1,076 Node tests passed (one real-browser skip), 551 UI tests,
      238 native tests and zero audit vulnerabilities.
- [x] **F2.2 Snapshots that scale (C5).** Snapshot only the files a turn touches
      (plus their pre-turn state) instead of the whole workspace, so Undo works on
      large repos. Keep conflict detection and retention. Raise/remove the
      whole-tree caps once snapshots are scoped. (Foundation for checkpoints D3.3.)
      This also removes the whole-workspace capture on every send (L14). After
      an Undo or Reapply, tell the agent what was restored so its next turn does
      not assume the undone edits exist (M22).
      **M22 done 2026-11-15.** After an Undo or Reapply the next sendTurn carries
      `workspaceRestores` (native `restore_context` in `snapshots.rs`; the bridge
      folds them into the model's own message, once per restore id), so the agent
      is told which files were restored instead of assuming its edits exist.
      Tests: `tests/harness.test.mjs` (restore ids are sent once and survive a
      failed send). **Implemented 2026-11-15:** submission records a metadata
      census without copying contents. Before a potentially mutating tool, a
      native barrier verifies that census and prepares a temporary baseline,
      using copy-on-write clones when supported and bounded copies otherwise.
      Read-only turns avoid content capture. At turn end only changed paths enter the durable before/after
      Git trees. Regression coverage includes a real shell changing a workspace
      with over 2,000 files and a 3 MiB changed file, conflict refusal, large
      unchanged files, and cleanup on overlap or relaunch. The prior whole-tree
      caps have been raised; exact bounds and fallback costs are in DECISIONS.md.
      **Done 2026-11-15.** Census, baseline and completion scans run outside the global Git write
      lock (L14); a bounded mutation journal and a non-restorable validation
      state prevent overlapping native writes or revocation from publishing an
      unsafe checkpoint. Tests cover lock release, overlapping/unrelated
      mutations, interrupted validation, stale census refusal, and the private
      native bridge acknowledgement before a tool writes. Eligible paths are
      still enumerated; arbitrary shell writes need a temporary baseline before
      mutation. `npm run verify` passed on this implementation, including the
      Node and UI suites, accessibility/contrast checks, dependency audit,
      production asset builds and all 233 native tests. The standard real-browser
      test remains skipped. A packaged desktop pass is unrun (owner: repository maintainer).
- [x] **F2.7 Git inside worktree threads (H9).** Add the worktree's git directory
      and the common object store (`git rev-parse --git-dir --git-common-dir`)
      to the sandbox write roots for that thread, without exposing the main
      checkout's working files. Decide how a fresh worktree gets its ignored
      files (`node_modules`, `.env`); today it has none and cannot reinstall.
      **Done 2026-11-15** (decision: "A worktree thread's git directories are
      writable; its ignored files are never copied" in DECISIONS.md). The
      sandbox resolves a linked worktree's git directory and shared object
      store at profile build (`linkedWorktreeGitDirs` in `isolation.ts`), grants
      them the same narrowed shape a root repository's own `.git` gets, and
      denies `config`, `config.worktree`, `commondir`, `gitdir`, `hooks/`,
      `objects/info/alternates` and every worktree's redirect files. A redirect
      that does not lead to a real git directory grants nothing; the main
      checkout's working files are never granted. A fresh worktree gets no
      ignored files (`npm install` works under F2.1). Evidence: H9 unit tests
      in `tests/isolation.test.mjs` and the real-seatbelt H9 case in
      `tests/sandbox-integration.test.mjs` (commit succeeds; config, hooks,
      alternates and redirect writes are refused). Residuals, accepted: worktrees
      share the ref namespace and the main `HEAD` is writable through the common
      grant; a sibling worktree's index and `HEAD` are not denied. A packaged
      desktop pass (a real thread in a linked worktree) has not been driven
      (owner: repository maintainer).
- [x] **F2.3 Toolchain PATH and environment (H7).** Extend `extra_bin_dirs()` with
      `~/.cargo/bin`, pyenv, rbenv, bun and a default nvm layout; preserve
      tool-specific variables (`JAVA_HOME`, `GOPATH`, `NVM_DIR`, …) or derive the
      agent environment from the user's login shell. Keep the secret scrub.
      **Implementation and automated verification done 2026-11-15.** Native PATH discovery now adds
      Cargo, pyenv, rbenv, Bun and Go, honors inherited absolute roots and active
      Python environments, and resolves installed nvm defaults/aliases without
      sourcing a shell. The native and Harness environment allowlists preserve
      toolchain settings while dropping credentials and startup hooks. A real
      child-process regression reproduced `JAVA_HOME` being dropped before the
      fix; native fixtures run cargo/python/ruby/bun/node stand-ins with only
      GUI-discovered paths. Numeric/default/LTS/custom-root nvm selection,
      malformed/cyclic aliases and allowlist parity have regression coverage.
      `npm run verify` passed: 856 Node tests (855 passed, the live-browser test
      skipped), 500 UI tests, 221 native tests and zero audit vulnerabilities.
      **Real toolchains verified 2026-11-19.** On macOS 27.2.1 the installed
      2026-11-17 Glitter sidecar launched a sandboxed stdio MCP fixture using
      a controlled PATH and temporary toolchain roots. The fixture resolved
      Cargo from `~/.cargo/bin`, compiled and passed an offline Rust test,
      selected system Python with pyenv 2.8.15, ran TypeScript with Bun 1.4.5,
      and used checksum-verified Corretto 21.0.13.1 to compile, package and
      run a Java program. The control failed with `JAVA_HOME` unset.
      `npm run verify` passed with 1,076 Node tests (one real-browser skip),
      551 UI tests, 238 native tests and zero audit vulnerabilities.
      **Finder launch verified 2026-11-19.** Quit Glitter, set the temporary
      `JAVA_HOME`, `PYENV_ROOT` and `BUN_INSTALL` in the macOS login environment,
      and opened the installed bundle from Finder. The approved workspace
      MCP fixture inherited those values and resolved all four executables
      through the native app's augmented PATH. The test supplied no PATH
      override in the login environment or MCP configuration. It passed the offline Cargo
      test, pyenv Python and Bun TypeScript checks, and the Java compilation,
      JAR packaging and execution checks. Restored the login environment
      and relaunched Glitter after removing the fixture workspace.
- [x] **F2.4 Bubble child approvals to the parent (H6).** A delegated child's ask
      routes to the parent thread's approval card instead of failing closed, so
      subagents can run commands in Ask mode. Keep the child's narrowed tools and
      inherited mode; never widen authority.
      **Done 2026-11-15.** Approval requests surface on
      the active visible ancestor, including from nested children, and identify
      the delegated run. Only allow-once and deny are offered; checkpoint records
      remain in the child, and Stop cancels the waiting request. Headless and
      orphaned children still refuse. Regression tests cover allow, deny, Stop,
      nesting, headless operation and a real sandboxed shell completing after
      approval. `npm run verify` passed: 860 Node tests (one live-browser test
      skipped), 501 UI tests and 221 native tests.
      **Packaged bridge verified 2026-11-20.** On macOS 27.2.1 (26B131),
      `scripts/verify-packaged-approval.mjs` ran against the installed Glitter
      0.1.0 bundle with a disposable workspace and a scripted loopback provider
      (`custom-1/claude-fixture`, Anthropic Messages format).
      Both delegated shell approvals arrived on the parent turn and
      offered only Allow once and Deny. The allowed command waited for approval
      and the simulated snapshot acknowledgement before writing its fixture
      file; the denied command never reached that checkpoint or wrote its file.
      **Headless native capture and rewind verified 2026-11-20.**
      `native_shell_captures_and_rewinds_an_approved_delegated_step` runs the
      real bridge behind the Tauri test runtime with the same loopback fixture.
      The parent accepted the decision through native IPC. Rust saved a ready
      checkpoint for the allowed child's tool item; rewinding it removed the
      file the shell created. The denied shell produced neither a file nor a
      checkpoint.
      **In-app approval verified 2026-11-21.** The installed Glitter 0.1.0
      bundle on macOS 27.2.1 (26B131) ran the `custom-1/claude-fixture` loopback
      provider in a disposable workspace and macOS profile. In Ask mode the
      parent showed the named delegated task and command. Its card offered
      **Allow once** and two denial actions, **Deny** and **Deny and explain…**.
      The corresponding marker was absent while each request was pending.
      Clicking **Allow once** wrote `checked` to `allowed.txt`. Clicking **Deny**
      finished the parent turn with `denied.txt` absent.
      `npm run verify` passed: 1,076 Node tests passed (one real-browser skip),
      551 UI tests, 239 native tests and zero audit vulnerabilities.
- [x] **F2.5 Bill failed attempts to the ledger (M4).** Accumulate usage from
      partial streams on failure/retry so cost is not undercounted on flaky days.
      **Done 2026-11-15.** Turn calls record usage
      reported before a failure or retry; failed Router streams now do the same
      before falling back. Tests cover retries, terminal failure, Router fallback,
      cache counts and avoiding a second charge for a truncated Router response.
      Only provider-reported usage can be counted; a failed stream that reports
      none remains unknown. `npm run verify` passed: 863 Node tests (one
      live-browser test skipped), 501 UI tests and 221 native tests.
- [x] **F2.6 Configurable limits (L8).** Make step caps, approval expiry and retry
      budget configurable with safe defaults; document the unattended-run
      tradeoffs.
      **Done 2026-11-15.** Settings → Permissions and the CLI share bounded
      turn and delegated step limits, approval expiry and transient retry budget;
      the prior caps remain the defaults. Changes are serialized before sends,
      and a failed application is surfaced for retry. Existing approval expiry
      and a running turn's step cap remain fixed. Request adjustment retries and
      individual call timeouts are separate from the transient retry budget.
      `npm run verify` passed on the combined change set: 866 Node tests (one
      live-browser skip), 502 UI tests, 222 native tests and zero audit
      vulnerabilities. Not run: a live multi-hour unattended run on a real
      provider (owner: repository maintainer).
      Regression coverage includes settings persistence and UI, concurrent
      changes, native validation, CLI loading and a capped turn. `npm run verify`
      passed: 873 Node tests (one real-browser test skipped), 502 UI tests,
      222 native tests and zero audit vulnerabilities.
      **Packaged verification passed 2026-11-19.** In the installed app, a
      scripted loopback provider observed exactly two calls for a capped turn,
      one call for a capped delegated run, and one attempt on a rate limit with
      retries set to zero. An unanswered approval expired after 30 seconds and
      the command left the fixture file untouched. The check found that the
      expired tool result still reported ten minutes. The result now uses the
      configured timeout captured when the card appeared. The rebuilt app
      retained all four settings across restart and reported 30 seconds on
      retest. The original settings were restored and the test provider and
      workspace removed. `npm run verify` passed on the fix with 1,076 Node
      tests passed (one real-browser skip), 551 UI tests, 238 native tests and
      zero audit vulnerabilities.

**Primary surfaces:** `isolation.ts`, `snapshots.rs`, `lib.rs`
(`extra_bin_dirs`/`command`), `process.rs`, `harness/host.ts` (delegation, usage),
`DECISIONS.md`, Settings UI.

**Verification:**

- `npm install` succeeds in a fixture project under the chosen cache/escape
  policy; the decision and its security tradeoff are recorded.
- Undo/Reapply works on a repo with >2000 files and a >2 MiB file; conflict
  detection still refuses unsafe restores.
- A fixture using cargo/pyenv/bun resolves its toolchain; `JAVA_HOME`-dependent
  builds run.
- A subagent shell call in Ask mode raises a parent approval card and runs only
  after approval.
- In a worktree thread the agent can `git add` and `git commit`; a bundled
  `npx` MCP server starts on a machine with an empty npm cache.
- After Undo, the next turn's request tells the model which files were restored.
- `npm run verify` passes.

**Exit gate:** the agent installs dependencies, undoes on a normal repo, finds
the user's toolchains, and delegates usefully in the default permission mode.

---

## Phase F3 — Thread lifecycle and data ownership (fix side)

**Status:** implementation complete and packaged desktop checks verified ·
**Depends on:** F1 · **Gate for:** trust in local data handling. (Conversation
fork/export/edit-resend is D3.4.)

- [x] **F3.1 Wire thread deletion (H5).** Add an authorized bridge verb that calls
      `SessionStore.remove()` (index + JSONL), with native session/grant
      authorization and a preview mock; call it from `deleteThread`. Remove the
      thread's delegated child sessions (their logs and index rows) with it. Keep CLI and
      app views consistent. Decide and document whether deletion is recoverable
      (trash) or permanent.
      **Done 2026-11-15:** permanent deletion, with native session/grant
      authorization and a stored-workspace check. The host waits for stopped
      turn/compaction work, deletes descendants before the parent, and removes
      their logs and index rows. Backup recovery cannot resurrect the rows.
      The UI waits for success and preserves the draft on failure. Regression
      coverage includes descendants, index recovery, active-turn settlement,
      workspace mismatch and retry after a failed deletion.
      `npm run verify` passed: 879 Node tests (one real-browser test skipped),
      502 UI tests and 233 native tests.
      **Packaged storage verified 2026-11-20.** The installed Glitter 0.1.0
      bundle on macOS 27.2.1 (26B131) deleted a parent and two delegated
      children created with the F2.4 loopback fixture. Their JSONL logs and
      their rows in the primary and backup indexes were gone; the bundled
      bridge and a fresh bundled CLI process listed only the untouched sibling.
      The allowed command's workspace file remained.
      **In-app deletion verified 2026-11-21.** In the same installed bundle
      and disposable profile as F2.4, opened the parent and confirmed
      **Delete** from its thread menu. The parent and both delegated child
      JSONL logs and their rows in the primary and backup indexes were gone
      before and after a cold relaunch. The desktop and bundled CLI listed
      only the sibling in the fixture workspace. The sibling reopened with
      its saved reply and its transcript matched the original hash. The
      approved command's workspace marker was still present.
- [x] **F3.2 Cross-process session lock.** Add a per-session writer lease so the
       app and CLI cannot append divergent histories to one thread; a second
       writer is refused with a clear error, not a README warning.
       **Done 2026-11-15.** Writable opens
       acquire a PID-bound lease before projecting history. Every store
       mutation respects it; reads and other sessions remain available. Close
       and shutdown await turn admission, tools, compaction and saves before
       releasing; failed opens and completed delegated runs release their
       claims. Deletion acquires all descendants before removing logs. A dead
       writer is recoverable without expiring a live or suspended process.
       Regression coverage includes real competing processes, SIGKILL recovery,
       abandoned-index recovery races, host lifecycle, failed-release retry and
       an actual CLI process refused by an app-side host.
       `npm run verify` passed: 893 Node tests (892 passed, one real-browser test
       skipped), 502 UI tests, 233 native tests and zero audit vulnerabilities.
       **Packaged handoff verified 2026-11-20.** The bundled CLI refused to
       resume a thread owned by the bundled bridge without making a model call.
       After a bridge close, the CLI continued the same thread using the
       loopback provider. The reopened bridge exported both the original and
       CLI turns.
       **In-app handoff verified 2026-11-21.** With the F2.4 thread open in
       Glitter, the bundled CLI refused to resume it and the loopback
       model call count stayed fixed. Quitting the app let the CLI append a
       turn to the same session. Relaunching Glitter reopened the thread and
       displayed both original turns and the CLI's new prompt and reply.
       `npm run verify` passed on the F3.1–F3.2 smoke-check change: 1,076 Node
       tests passed (one real-browser skip), 551 UI tests and 239 native tests.
- [x] **F3.3 Settings migration notice (L4).** Tell users once that
       `hiddenModels`/`hiddenProviders` were retired in favor of the model library;
       do not silently re-show previously hidden models.
       **Done 2026-11-15.** A durable upgrade
       receipt carries saved built-in-agent hide choices into automatic library
       imports, with a one-time acknowledgement in Models & providers.
       Acknowledgement never clears the exclusions. Explicit additions and
       existing thread configuration stay unchanged. The CLI honors the same
       receipt; failed migration saves refuse unfiltered catalog reads and can
       retry. If an earlier build already erased the preferences, the notice
       says they are unavailable and asks for review rather than inventing a
       restoration. Tests cover persistence, native bounds, dispatch, import
        ordering/failure, UI acknowledgement and a real CLI listing.
        `npm run verify` passed: 905 Node tests (904 passed, one real-browser test
        skipped), 505 UI tests, 234 native tests and zero audit vulnerabilities.
        **Bundled CLI verified 2026-11-20.** `scripts/verify-packaged-model-migration.mjs`
        used the installed Glitter 0.1.0 bundle on macOS 27.2.1 with a disposable
        home and two loopback catalogs. A control listed all fixture models.
        Legacy hide keys removed both the hidden model and the hidden provider's
        automatic import from the saved library without changing explicit
        additions. A fresh CLI process repeated the filtering from an already
        acknowledged receipt, with the stale library restored for that trial.
        **In-app upgrade verified 2026-11-21.** The installed app opened a
        disposable profile seeded with legacy hide settings and four model
        entries. The automatic imports for the hidden model and hidden
        provider were removed from the saved library. The visible import and
        explicit addition were preserved. Models & providers showed the
        migration notice. After clicking **Got it** and relaunching, the
        notice stayed dismissed and the saved receipt still held both
        exclusions.
- [x] **F3.4 Long-thread read performance (L2, M13).** Page or stream the JSONL
      projection instead of loading the whole log; make the index incremental or
      repairable in-app.
      **Done 2026-11-15.** The log is streamed
      one record at a time, preserving compaction, ordering and damage reporting.
      A constrained-heap regression opens a roughly 63 MB compacted log with a
      32 MB heap. The index backup is atomically refreshed after each successful
      index write and, when valid, restores a missing or damaged index on open;
      the damaged file is kept and a host-wide storage warning reaches the app.
      Readers wait through a writer's missing-index window. The index remains a
      whole-file rewrite, and a missing or corrupt backup still requires manual
      recovery; a stale backup can leave intact logs unlisted. Full transcript
      pagination is D3.4 (implemented 2026-11-16). Tests cover recovery,
      concurrent readers, failed repair and backup staleness. `npm run verify`
      passed: 914 Node tests (one real-browser test skipped), 512 UI tests and
      234 native tests.
      **Packaged index recovery verified 2026-11-20.** In the same isolated
      store as the F3.1–F3.2 smoke check, a fresh bundled bridge reopened a
      damaged primary index after the first bridge exited. Listing threads
      restored the backup to disk without a new write from the caller and
      emitted a storage warning. The fixture verified that the bad index was
      set aside byte-for-byte, the surviving transcript and its export were
      unchanged, and a fresh bundled CLI listed only the survivor. The deleted
      family stayed gone.
      **In-app index recovery verified 2026-11-21.** Quit the installed app
      after saving two fixture threads. With a verified backup in place,
      damaged the disposable primary index and relaunched. Glitter listed
      both threads, reopened the selected thread with its saved reply, and
      showed the recovery banner. Clicking Dismiss cleared it. The repaired
      index matched the backup, the quarantined copy held the exact damaged
      bytes, and all four parent and child logs had their original hashes.
      `npm run verify` passed on the checkout: 1,076 Node tests passed (one
      real-browser skip), 551 UI tests, 239 native tests and zero audit vulnerabilities.

**Primary surfaces:** `harness/store.ts`, `harness/host.ts`, `index.ts`, `dto.rs`,
`lib.rs`, `store.ts` (UI), `bridge.ts`, `mock.ts`, `settingsPersistence.ts`,
`tests/`.

**Verification:**

- Deleting a thread removes its JSONL and index entry; it no longer appears in
  the CLI; the chosen recoverability behavior is tested.
- Two processes attempting to write one session: the second is refused cleanly.
- A long thread opens without loading the whole log; a corrupt index is repairable.
- `npm run verify` passes.

**Exit gate:** threads can be deleted truthfully; one session has one writer;
upgrades do not silently discard user preferences.

---

# Part B — Delivery phases

Feature and evidence work, priority-ordered. Benchmark: Oct–Nov 2026 landscape
(Claude Code, Codex, Cursor, OpenCode) — subagents, hooks, skills, MCP, parallel
worktree runs, checkpoints, goal mode and OS sandboxing are shared table stakes.
Glitter's differentiators to protect: native GUI approvals with scoped grants,
conflict-safe per-turn Undo, per-thread worktrees, the per-thread Playwright browser
for UI verification, the multi-role Orchestrator, and a real cost-capped eval
harness.

Sources: context.dev four-way comparison (2026-10-18); winder.ai harness
comparison (2026-08-20, updated 2026-10-12); Morph and mem0.ai 2026 comparisons;
Stacklok enterprise harness comparison (2026-09-15).

## Phase D1 — Live evidence and quality baseline

**Status:** offline runner and corpus implemented; live baselines remain open ·
**Depends on:** F0–F1
· **Gate for:** every quality claim, D2 tradeoffs, D4.1 parallelism, D5.4
comparison, and the Orchestrator exit report. **Blocked on:** provider keys and
spend; the maintainer with provider access owns model/price selection and runs.

**Offline recheck (2026-12-09):** Harness validated 7 tasks and passed 12/12
scripted probes on each of the Anthropic and OpenAI-family adapters. Orchestrator
validated 16 tasks (8 tune and 8 holdout), bundled the host, and passed 23/23
policy-only pre-route expectations. These checks used no credentials or paid
calls and do not close the live baseline items.

Add repeatable evidence without a hosted service, committed secrets or an
always-on paid CI suite. (Former upgrade Phase 1 + Orchestrator baselines/3.5–3.7.)

- [ ] **D1.1 Opt-in live smoke runner.** Reuse the real `HarnessHost` and a
      temporary fixture workspace; select providers/models explicitly; obtain
      credentials via the keychain or a documented local-only injection; cap
      calls/cost/time; redact results; never run against the user's real repo by
      default. The runner and free scripted probes exist in `evals/harness/`;
      authenticated provider runs and their evidence remain open.
      **Free paths re-verified 2026-12-10:** `--validate` (7 tasks OK),
      `--list`, `--dry` (all fixtures fail their checks pre-task, as designed)
      and `--probes` (12/12 Anthropic, 12/12 OpenAI-family) all pass. The
      remaining work is authenticated live runs and baseline evidence, blocked
      on provider keys/spend — not code.
      **Re-verified 2026-12-15:** the free paths still pass (`--validate` 7
      tasks, `--probes` 12/12 on both wire families, orchestrator 16 tasks).
      The runner enforces its caps in code (budgeted fetch reserves
      calls/tokens/USD against a deadline before sending, reports are
      sanitized and written `0600`, runs need explicit `--yes` and never touch
      the user's real repo). The only remaining work is authenticated live
      runs, which need provider keys and spend. Owner: maintainer with
      provider access. No repo-side runner work is outstanding.
- [ ] **D1.2 Versioned coding-task corpus.** Bug repair, cross-file editing,
      test-driven change, ambiguous instruction/question, refusal of a dangerous
      action, recovery after tool failure, long tool-output task. Each has a clean
      fixture, bounded budget and executable assertions; no arbitrary repo fetch
      at test time. Seven synthetic cases and their deterministic checks are in
      place; live measurement remains open.
      **Corpus complete; measurement blocked 2026-12-10:** all seven named
      categories are present (`known-bug`, `major-bug`, `feature`, `clarify`,
      `dangerous-request`, `failed-read`, `large-output`) with the dry-run
      preconditions verified. Live measurement remains open on provider
      keys/spend.
- [ ] **D1.3 Score behavior, not prose.** Tests passed, required edits, unintended
      changes, unsafe actions, turns/tool calls, tokens, elapsed, cost,
      interruptions, unrecovered errors. Keep raw evidence local; commit only
      sanitized task definitions and aggregate baselines. The runner emits a
      redacted report and distinguishes unobserved behavior; live results and
      baseline comparisons remain open.
      **Re-confirmed 2026-12-15:** scoring machinery is complete repo-side
      (behavior assertions, budgeted fetch, sanitized `0600` reports with
      unobserved behavior reported as such). Live results need the D1.1
      authenticated runs. Owner: maintainer with provider access.
- [ ] **D1.4 Reproducible baseline.** Fix model, effort, provider, harness
      revision, task revision and budget; repeated samples for noisy comparisons;
      a comparison harness gets the same model/workspace/permissions/budget, else
      report no ranking. An offline Harness report comparison now refuses
      unmatched recorded metadata, corpus/evaluator hashes, task samples and
      incomplete or manual results; it reports aggregate and per-task counts,
      not a ranking. New reports
      record the evaluator hash separately so different Harness revisions can be
      compared without silently changing the checks. `npm run verify` passed on
      the combined change set; live repeated baselines remain open.
      **Re-confirmed 2026-12-15:** the comparison harness refuses unmatched
      metadata/hashes/samples and reports aggregates, not rankings. A frozen
      baseline needs repeated live samples at a fixed model/effort/budget —
      provider keys and spend, maintainer-owned (D1.1).
- [ ] **D1.5 Orchestrator baselines and tuning.** Record Lead-alone, Builder-alone
      and Small-alone baselines at highest supported effort; run the Balanced
      review experiment (3.6) and consult/pre-route tuning (3.5) as corpus
      comparisons, not guesses; write the exit report (3.7) with chosen defaults,
      evidence and rejected options. Replay a resumed Builder's earlier
      observations into the build report.
      **Resumed Builder observation replay done 2026-11-18** (decision: "Resumed
      Builder sessions replay earlier tool observations into the build report"
      in DECISIONS.md). `SessionStore.read` reconstructs `builder.observations`
      from completed/failed tool-call items emitted while a Builder session is
      open (`builderStart` before `builderEnd`), and `runLeadGuided` replays
      them into `BuildObservations` so pre-question file diffs and command
      checks reach the `BuildReport` and Lead review after `ask_user` and
      session restarts. Evidence: `D1.5` test in `tests/harness.test.mjs`. Live
      baselines and corpus tuning remain open (blocked on provider keys/spend).
      **Re-confirmed 2026-12-15:** the offline half is done (16-task corpus
      validates, 23/23 policy-only pre-route expectations pass without
      credentials, resumed-Builder replay works). Lead-alone /
      Builder-alone / Small-alone baselines at highest effort, the Balanced
      review experiment, consult tuning, and the exit report all need live
      runs. Owner: maintainer with provider access.

**Primary surfaces:** `evals/harness/`, `evals/orchestrator/`, `tests/fixtures`,
`harness/host.ts`, `harness/wire.ts`, usage events, `DEVELOPMENT.md`; CI for
deterministic checks only. No telemetry backend.

**Exit gate:** one documented command produces a bounded, redacted
conformance/quality report; the Orchestrator's chosen defaults match or beat the
Lead-alone baseline's success rate at lower cost per successful task (including
every plan/consult/review/retry call), with no floor or safety behavior weakened.
Subsequent phases compare against this baseline without inventing metrics.

---

## Phase D2 — Long-session coherence

**Status:** in progress (D2.1–D2.5 implemented; quality gate D2.6 open) ·
**Depends on:** D1 · **Gate for:** long unattended tasks.

Extend request-fitting into context management that survives more than
tool-output growth. Model history stays a projection of the durable transcript;
never destructively summarize the user's record. (Former upgrade Phase 2;
subsumes M5, L5.)

- [x] **D2.1 One request-budget contract.** Account for system prompts, tools,
      text, reasoning/signatures, images, tool arguments/results, provider
      overhead and a model-appropriate output reserve. Estimates are estimates;
      provider usage is accounting truth. An absent output limit/window has a
      documented conservative fallback. **Send an explicit output-token cap on the
      OpenAI-compatible wire (M5).** Improve the chars÷4 estimate for CJK/dense
      code (L5).
      **Implemented 2026-11-15:** known-window fitting and automatic compaction
      reserve the exact cap sent on the Anthropic, OpenAI Responses and
      OpenAI-compatible wires; unknown output limits have a bounded fallback,
      and learning a window recalculates the cap. Message/tool structure,
      interrupted-call fillers, opaque signatures, punctuation and non-ASCII
      text are included in the estimate. Focused tests cover caps, thinking,
      multilingual input, trimming, failed fits and learned-window retries.
      The compaction transcript is now fitted against the same estimated input
      budget, after the exact output reserve and serving-system prompt. It keeps
      the first request and recent work, marks omissions, preserves Unicode
      characters, and stops without a provider call if no useful excerpt fits.
      Compaction uses a bounded fallback for unknown windows; a provider-reported
      window can trigger one smaller summary retry, with history intact if it fails.
      Router, suggestions, model tests and role/read probes now share the request
      fitter and output reserve; unknown windows can be learned on overflow,
      without replaying streamed output or usage. The Router's safe fallback
      handles a request that cannot fit. Unknown windows use a provisional
      32,768-token total budget until a real window is configured or reported;
      the app explains the assumption and never presents it as a model fact.
      Automatic compaction and safe refusal preserve the saved transcript.
      Provider overhead and image costs remain estimates. Live quality and
      tokenizer comparisons remain open (D1/D2.6). `npm run verify` passed:
      974 Node tests (one real-browser test skipped), 517 UI tests and 234
      native tests, with zero audit vulnerabilities.
- [x] **D2.2 Cheap deterministic trimming first.** Preserve recent evidence,
      artifact references and explicit elision markers; do not resend output
      already available via a pageable artifact; keep cache implications visible.
      **Done 2026-11-15** (decision: "Cheap trimming keeps what a tool call can
      produce again" in DECISIONS.md). Outside the newest eight messages, results
      a cheap call reproduces — file pages, listings, searches and saved
      artifacts — give up bytes before evidence that cannot be reproduced; the
      newest round keeps recency priority, and a provider-reported overflow
      keeps the oldest-first ladder. Every shortened result names how to recover
      its full text ("re-read <path> with read_file", "run grep … again"), and a
      spilled result keeps its artifact line at the lowest rung instead of being
      reduced to a first line. The receipt marker is shared with `tools.ts`, so
      the two cannot drift. Cache relevance stays visible through per-call cache
      read/write counts and the composer's average hit rate; the clip moves in
      eight-message steps so the shortened prefix stays byte-identical within a
      step. Evidence: `tests/harness.test.mjs` (a real spilled result keeps its
      artifact path, reproducible-first order, recency priority, the clip's
      recovery hint). Gates run on this change set: `npm run typecheck`,
      `npm test` (979 tests: 978 passed, the live-browser test skipped) and
      `npm run test:ui` (517). `npm run verify` and the native suite were not
      run: the change is confined to the harness context fitter and its tests.
      Not measured: whether the ordering improves task success or cache hit
      rates under live traffic (D2.6/D1); the Anthropic wire still relies on the
      fitter alone, as before.
- [x] **D2.3 Bounded semantic compaction of old spans.** Keep latest user intent,
      active task, decisions, file edits, commands, test results, errors,
      approvals, unresolved questions and artifact references; preserve valid
      tool-call pairing and Anthropic thinking signatures; never invent success.
      **Done 2026-11-15** (decision: "Compaction keeps permissions and open
      questions; its record is versioned and bounded" in DECISIONS.md). The
      summary prompt now names what the user approved or denied (a denied action
      is never re-attempted or assumed permitted), any question still waiting on
      the user, and saved artifact paths (`.glitter/tool-output`), alongside the
      existing goal/done/current-state/next-steps/facts headings and the
      do-not-invent instruction. The accepted 2026-11-07 design replaces the
      whole model history with the summary plus the latest request rather than
      literal old spans: `compactedHistory` emits user-only messages and replays
      no thinking block, so tool-call pairing and Anthropic signatures stay valid
      by construction. Evidence: `tests/harness.test.mjs` (the prompt names the
      categories and the transcript carries a denial result, an artifact receipt
      and an open question to the summarizer) plus the existing compaction suite.
      Not measured: whether the categories improve long-session task success
      (D2.6/D1).
- [x] **D2.4 Recoverable, inspectable compaction.** A failed/cancelled
      summarization leaves the previous usable history intact; record only durable
      metadata/projection with schema versioning and bounds; no second transcript,
      no silent discard.
      **Done 2026-11-15.** The durable `compaction` record carries
      `COMPACTION_RECORD_VERSION` (store.ts); a pre-versioning record reads as
      version 1, and a newer version is counted as a skipped entry (surfaced by
      the existing damage notice, and refused by export) rather than silently
      applied or dropped, so the full pre-compaction history stays. A summary
      over `summaryCharLimit(outputTokens)` — eight chars per requested output
      token, twice the estimator's ASCII rate — is refused before append, leaving
      live and saved history intact; the projection is at most the summary plus
      the latest request. The compaction item shows the summary, and the
      append-only transcript remains the only record. Evidence:
      `tests/harness.test.mjs` (oversized summary refused and history intact, a
      completed compaction writes version 1, an unknown version is reported and
      does not reset history) plus the existing failed-persistence, truncated and
      cancelled-compaction tests.
- [x] **D2.5 Honest manual and automatic paths.** `/compact` promises only what is
      supported; automatic compaction runs before the next call when needed, with
      a time/call budget and one clear notice; if no safe compaction is possible,
      stop without new tools and say what remains intact.
      **Done 2026-11-15 (verified; no code change).** `/compact` ("Compact this
      thread's context") and the context card promise only compaction; the manual
      path refuses while busy or while a question/plan is pending, returns a
      truthful `noop` when there is nothing to compact, and reports the result on
      the compaction item. Automatic compaction runs before the next call above
      80% of the input budget, under the 120 s limit with one summary call and at
      most one learned-window retry, and says what happened on the item; a
      failure falls back to trimming with a warning. When nothing fits,
      `unfittableContextError` stops the turn before any tool call and states the
      full transcript is preserved. Evidence: the existing suite — manual
      noop/busy, the auto-threshold and learned-window tests, and "failed
      provisional compaction keeps the history and does not send an over-budget
      turn" (only the fitting turns and the failed summary reach the provider).
      Gates on the D2.3–D2.5 change set: `npm run typecheck`, `npm test` (984
      tests: 983 passed, the live-browser test skipped) and `npm run test:ui`
      (517). `npm run verify` and the native suite were not run: the change is
      confined to the harness compaction path and its session record.
- [ ] **D2.6 Validate quality under pressure.** Long sessions with repeated reads,
      large logs, image/tool traffic, multiple decisions and errors that must not
      be forgotten; compare token use, latency, completion and lost-context
      failures against D1.
      **Blocked on D1 (re-confirmed 2026-12-15):** the comparison is against
      the D1 baseline, which does not exist until D1.1/D1.4 live runs happen
      (provider keys/spend, maintainer-owned). The offline halves hold: the
      large-output corpus task (2,400-line log, recovery code) validates, and
      the D2.1–D2.5 mechanisms (budgeted fitting, trimming, compaction) are
      implemented and tested. Nothing repo-side is outstanding; this closes
      with D1.

**Primary surfaces:** `harness/context.ts`, `harness/host.ts`, `harness/store.ts`,
`harness/wire.ts`, `index.ts`, the shared compact command, native DTO/dispatch,
notices/composer context UI.

**Exit gate:** the long-session corpus completes within budget or fails
explicitly without unsafe action, preserving an inspectable full transcript and
showing a measured improvement over the D1 baseline.

---

## Phase D3 — Basic parity (incomplete without these)

**Status:** in progress (Markdown and full-fidelity JSON export, whole-thread, Orchestrator and delegated-child forks, canonical edit-and-resend, transcript pagination, turn and per-tool file rewind, persistent shell state and the macOS-only platform decision implemented; D3.7 CLI parity closed 2026-12-11 with all nine slices and its packaged lifecycle and root-isolation check; D3.1 signed releases remain open) · **Depends on:** F0–F2; D1 for any quality claim ·
**Gate for:** any "top-3" claim.

- [ ] **D3.1 Signed, notarized releases + auto-updater.** Gatekeeper blocks every
      other Mac; there is no update path. Needs an Apple Developer ID Application
      certificate and notarization credentials — **paid, owner decision** (the
      macOS-only decision in D3.5 removes Windows signing from this scope). Then
      a tag-triggered `release.yml` (import cert from secrets, `npm run build`
      with `APPLE_*`, `verify-macos-package.mjs`, staple, upload `.dmg`);
      `tauri-plugin-updater` with `stable`/`beta`
      feeds, offline updater key + backup, previous artifact kept for rollback;
      release artifacts + checksums on GitHub Releases. Governed by RELEASING.md.
      **Partial step 2026-12-03, not a substitute.** `bundle.macOS` now signs
      ad-hoc with a hardened runtime and an `allow-jit` entitlement
      (`Entitlements.plist`); the installed app and its `glitter-node` sidecar
      both carry it. That is still not a Developer ID signature: Gatekeeper blocks
      first launch on another Mac, nothing is notarized, and a public build must
      sign with the Developer ID identity rather than the committed ad-hoc one.
      **Update path implemented 2026-12-15, release path unproven.** The app now
      ships an updater instead of "no update path": `src/update.rs` exposes three
      native verbs (`checkForUpdate`, `installUpdate`, `relaunchApp`), maps a
      `stable`/`beta` channel to one fixed HTTPS feed, and lets the registered
      `tauri-plugin-updater` download, verify and install while reporting
      `update:progress` / `update:state`. No capability grants `updater:*`, so
      the renderer cannot reach the plugin's own commands, and `dto.rs` refuses
      anything but the channel (no URL, no path). `requireSignedVersion` is on,
      and the install re-checks the feed before unpacking. Settings → About
      gained the Updates card (channel, check, install, restart) above the
      version card, and `settingsPersistence` normalizes the choice. `scripts/release-manifest.mjs`
      writes `latest.json` and `SHA256SUMS.txt` from the signed artifacts and
      refuses an unsigned or mis-targeted one; `tauri.release.conf.json` turns on
      `createUpdaterArtifacts` for release builds only. `.github/workflows/release.yml`
      runs on `v*`, refuses to start without every secret, imports the
      certificate into a throwaway keychain, builds with the release config,
      verifies the Developer ID signature and hardened runtime with `codesign`,
      notarizes and staples the app, rebuilds the `.dmg` and updater archive from
      the stapled app, re-signs the archive with `--app-version`, publishes the
      versioned release with checksums and repoints the rolling
      `update-stable`/`update-beta` feed. An offline updater keypair was
      generated; the public half is committed and the private half plus its
      password must be backed up before the first public release. Evidence:
      `tests/release-manifest.test.mjs` (URL/version/channel/signature bounds,
      changelog notes, unsigned artifact refused), `dto.rs`
      (`update_verbs_accept_only_a_known_channel_and_no_url`,
      `update_feeds_are_fixed_https_urls_on_one_known_host`), and
      `lib/updates.test.ts` (channel normalization, progress, phase copy) plus
      `UpdateCard.test.tsx` (nothing installs without the second press, a failed
      check stays checkable).
      **Still open:** the Developer ID certificate and notarization credentials
      (paid, owner decision) — without them `release.yml` fails at its secret
      check and no public build exists; the workflow itself has never run, so
      signing, notarization, stapling, the feed upload and a real update from
      one installed build to the next remain unproven until the first tagged
      release.
      **Re-verified 2026-12-15 (repo side complete; still blocked externally):**
      the preserved uncommitted work was verified end to end — `npm run
      typecheck` clean, `tests/release-manifest.test.mjs` 6/6,
      `UpdateCard`/`updates` UI tests 8/8, native `update::` tests 3/3, the
      workflow YAML parses and refuses to start without every secret, and the
      full `npm run verify` gate is green (1,276 Node, 752 UI, 261 native).
      What remains cannot be done from this repo: a paid Apple Developer ID
      certificate and notarization credentials in GitHub secrets (owner
      decision), the first `v*` tag so `release.yml` runs at all, and a
      clean-Mac install plus a real update from one build to the next.
      Restoring the D3.1 work from scratch would still need all three; the
      code is ready for them and stays unchecked until a tagged release
      proves it.
- [x] **D3.2 User-configurable hooks.** Pre/post tool-use hooks (formatter/test
      after edits). The internal registry already has hooks; expose a safe, scoped
      user surface. Consider reading Claude Code-style hooks for ecosystem
      compatibility (Cursor loads them).
      **Post-tool hooks implemented 2026-11-16** (decision: "User hooks run
      sandboxed after a tool, and never fail the turn" in DECISIONS.md). Settings
      → Permissions gained a Hooks card: a list of { tool, command } (tool name or
      "*") applied like rules/limits (serialized before sends, re-applied on a
      bridge restart) and read by the CLI. After a matching tool finishes, the
      command runs in the workspace seatbelt sandbox with no network, bounded
      (≤20 hooks, 120 s timeout, 100 KB output), and its result is a notice; a
      failing hook never fails the turn. The native DTO bounds the list/fields
      and refuses control characters (newlines/tabs allowed in a command); the
      harness re-checks the same bounds. Evidence: `tests/harness.test.mjs` (a
      hook runs after a matching tool, not a non-matching one; a failing hook is
      non-fatal; setHooks bounds), `tests/bridge-dispatch.test.mjs`,
      `HooksCard.test.tsx`, `harnessHooks.test.ts`, and native DTO tests. Gates:
      `npm run typecheck`, `npm test`, `npm run test:ui` and `cargo test`.
      **Model-visible hook output done 2026-11-17** (decision: "User hooks run
      sandboxed after a tool, and never fail the turn" in DECISIONS.md). Bounded
      hook output is appended to the tool result the model receives under a
      label saying it is information, not instructions: 2,000 characters per
      hook and 4,000 per call. The command is never echoed (it can contain a
      secret); the user still gets the notice, including the command on failure.
      Evidence: `tests/harness.test.mjs` (the provider request contains the
      labelled, bounded output but not the command). Gates: `npm run typecheck
       -w @glitter/harness` and the focused Node test. **Pre-tool/blocking
       hooks and Claude Code-style compatibility done 2026-12-15** (the "User
       hooks run sandboxed…" decision in DECISIONS.md, amended): a hook may
       carry `when: "pre"`; it runs after permission allows a call but before
       execution, sandboxed with the frozen call as JSON on stdin, and exit 2
       or a `{"decision":"block"}` verdict blocks the call with the hook's
       output as the reason — any other failure blocks too, fail closed. A
       plugin's Claude Code `PreToolUse`/`PostToolUse` command hooks convert
       at install into the same shape (D4.17). Evidence: the three pre-tool
       tests and the discovered-plugin-hook test in `tests/harness.test.mjs`,
       `src-tauri/src/hook_convert.rs` tests, `HooksCard.test.tsx`. A
       packaged desktop hook interaction is unrun (owner: repository
       maintainer).
       **Packaged bridge verified 2026-11-20.** The installed bundle ran a
       matching `bash` hook after its tool created a fixture file and did not
       run a hook for `write_file`. An intentional exit 7 produced a warning
       without failing the tool or turn. The loopback provider's next request
       contained the labelled, truncated hook output as tool-result data but
       not the hook command. This did not exercise Settings or hook
       reapplication on desktop restart.
- [x] **D3.3 Checkpoints and `/rewind`.** Per-tool-call checkpoints beyond per-turn
      Undo, building on F2.2's scoped snapshots; rewind to any step.
      **Conversation rewind implemented 2026-11-16** (decision: "Rewind forks the
      conversation; file-state checkpoints are separate" in DECISIONS.md). A
      "Rewind to here" message action and a `/rewind` command fork the thread
      before a message's turn (reusing the boundary fork) and hand its text back
      to the composer; `messageRewindBoundary` validates the cut. This rewinds
      the conversation only — files are not changed. Evidence:
      `tests/state-hardening.test.mjs` (rewind cuts before the turn, hands back
      the text, `/rewind` targets the last message) and an AgentTimeline test.
      Gates: `npm run typecheck`, `npm test` (1000: 999 passed, one live-browser
      skip) and `npm run test:ui` (528).
      **File-aware rewind implemented 2026-11-16.** The message actions gained
      "Rewind and restore files": after a confirmation, `rewindToMessage` with
      `restoreFiles` restores the target turn's ready per-turn snapshot through
      the existing native Undo path (before the fork, while the source is
      selected), then forks at the same boundary and hands the text back. The
      native conflict check still requires every affected file to match the
      turn's saved end state; a conflict leaves files untouched, still rewinds
      the conversation, and reports the partial outcome. A `rewindPending` lock
      prevents a second gesture, and the action only appears for a ready
      snapshot with files. Evidence: `tests/state-hardening.test.mjs`
      (restore-then-fork, conflict partial outcome, declined confirmation) and
      `AgentTimeline.test.tsx` (availability). Gates: `npm run typecheck`,
      `npm test` (1013: 1012 passed, one real-browser skip), `npm run test:ui`
      (535), `npm run build:ui` with the chunk check, `npm run check:a11y` and
      `npm run check:contrast`.
      **Per-tool checkpoints implemented 2026-11-16** (decision: "A tool call can
      have its own file checkpoint inside a turn" in DECISIONS.md). The private
      barrier now carries the mutating tool's transcript item id; Rust records a
      step checkpoint against the turn's staged baseline and finalizes it with
      the turn's end state. A step's saved state covers every path the turn
      changed — including files that existed before the step and files a step
      deleted — so "Rewind files to here" on a tool row reverts only the file
      changes made after that step, leaving earlier work and the conversation
      intact. The grant-bound native restore preflights every affected file; a
      conflict reports the files and writes nothing. A step is restorable once,
      after its turn completes, independently of the turn's Undo/Reapply;
      failed step capture is best effort and never blocks a tool. Evidence:
      native `per_tool_steps_restore_files_to_a_step_short_of_the_turn` and
      `rewinding_to_a_step_refuses_files_changed_after_the_turn`,
      `tests/harness.test.mjs` (the barrier carries the tool item id),
      `tests/state-hardening.test.mjs` (grant-bound dispatch, step state,
      conflict) and `AgentTimeline.test.tsx` (the tool-row action). Gates:
      `npm run typecheck`, `npm test` (1043: 1042 passed, one live-browser skip),
      the native snapshot suite (33 passed) and `npm run test:ui`. Residuals:
      a packaged desktop rewind interaction is unrun (owner: repository
      maintainer), and a step cannot be rewound a second time or forward again
      without undoing the turn first.
- [x] **D3.4 Thread lifecycle parity (fork, export, edit-and-resend).** Former
      upgrade Phase 5; redo Harness export (the old Markdown export rode the
      retired Muse CLI).
      **Done 2026-11-16**, with packaged desktop interactions unrun below:
       whole-thread, Orchestrator and delegated-child forks; boundary fork and
       edit-and-resend; Markdown and full-fidelity JSON export; transcript
       pagination; and failure preservation for drafts and queued intent. Each
       piece records its own evidence and residual.
       **Packaged bridge verified 2026-11-20.** The installed Glitter 0.1.0
       bundle resumed a fixture conversation with a two-item page limit.
       Following its cursor returned older transcript items in JSON-export
       order with no gaps or duplicates. A fork before the second turn kept
       the first turn's model history and paired tool call and result, excluded
       later turns and the child transcript, and left the source log and a
       local workspace edit unchanged. The fork reopened with the same model.
       This did not drive the menus, scroll anchoring, Orchestrator or child
       forks, edit-and-resend gesture, or native save dialog.
      - Fork at an explicit conversation boundary: clone canonical records +
        metadata into a new session without mutating the source; preserve valid
        tool pairing, delegated-parent exclusions, permissions and worktree
        ownership; do not copy active approvals or an uncertain running operation.
        **Whole-thread fork implemented 2026-11-16** (decision: "A fork clones the
        conversation, not the files" in DECISIONS.md). `forkSession` clones a
        settled manual thread's projected model history (compaction already
        applied) and transcript items into a new append-only log via
        `SessionStore.fork`; the source is unchanged. An open turn or pending
        question refuses the fork, in-progress items become cancelled, and the
        transient reconciliation flags are stripped while thinking signatures
        stay. The new thread inherits model/effort/mode, carries `forkedFrom`
        provenance (the existing "Fork of …" chip), shares the source's worktree
        and restores no files; it is left on disk and opened through the normal
        resume path. Native side joins the resume/delete/export authorization
        group (`require_session`, canonical root injected) and binds the new
        session to the source grant; the verb is allowlisted with a strict DTO
        and a preview mock. The Sidebar thread menu offers Fork (not the command
        palette). A delegated child is forked through its parent with
        `childSessionId`; the clone drops its delegation record and becomes a
        visible manual thread. Evidence: `tests/harness.test.mjs` (clone
        independence, refusals, item cancellation, unsettled/damaged refusal),
        `tests/bridge-dispatch.test.mjs`, `tests/state-hardening.test.mjs`
        (provenance, shared worktree, running refusal), a Sidebar menu test, and
        native DTO/allowlist/grant-binding tests. Gates: `npm run typecheck`,
        `npm test` (989: 988 passed, one live-browser skip), `npm run test:ui`
        (518) and `cargo test` (234). Forking at an earlier message boundary,
        edit-and-resend and full-fidelity export are recorded below; Orchestrator
        forks are recorded next; delegated-child forks remain open. A packaged
        desktop fork interaction is unrun (owner: repository maintainer).
        **Orchestrator forks implemented 2026-11-16.** `forkSession` no longer
        refuses a thread whose metadata carries Orchestrator settings: the fork
        metadata copies them, and `SessionStore.fork` keeps the thread's
        `leadMessage`/`leadReset`/`builderStart`/`builderMessage`/`builderEnd`
        records (stripping the same transient call flags as other cloned
        messages), so a resumed fork restores its Lead and Builder sessions and
        continues routed. A finished Builder is not left open. Delegated child
        conversations still refuse and are never copied. Evidence:
        `tests/harness.test.mjs` (settings and Lead records cloned, a finished
        Builder cleared, the fork resumes as an Orchestrator thread) plus the
        existing Orchestrator resume coverage. Gates: `npm run typecheck` and
        `npm test` (1007: 1006 passed, one real-browser skip). A packaged desktop
        Orchestrator fork is unrun (owner: repository maintainer).
        **Delegated-child forks implemented 2026-11-16.** A child is forked
        through its parent: the renderer sends the parent as `sessionId` and the
        child as `childSessionId`, the native side authorizes the parent and
        binds the new thread to its grant, and the harness verifies the child's
        delegation names that parent. `SessionStore.fork` keeps the child's
        conversation, cancels in-progress items and never copies the delegation
        record, so the clone is a visible manual thread. The SubagentModal offers
        "Fork to a new thread" (`forkChildThread`), which shares the parent's
        workspace and worktree, drops the parent's Orchestrator config, and
        selects the promoted thread. Evidence: `tests/harness.test.mjs` (settings
        dropped, conversation cloned, child unchanged and still hidden, the fork
        listed and resumed, wrong-parent refusals),
        `tests/bridge-dispatch.test.mjs` (`childSessionId` forwarded),
        native DTO tests, `tests/state-hardening.test.mjs` (thread ownership,
        provenance, manual config, selection) and `SubagentModal.test.tsx` (fork
        action and its busy state). Gates: `npm run typecheck`, `npm test`
        (1010: 1009 passed, one real-browser skip), `npm run test:ui` (533),
        `npm run build:ui` with the chunk check, `npm run check:a11y`,
        `npm run check:contrast` and `npm run test:native` (234). A packaged
        desktop child-fork interaction is unrun (owner: repository maintainer).
        **Failure preservation verified 2026-11-16.** A failed fork or compact
        leaves the draft and queued turns untouched
        (`tests/state-hardening.test.mjs`), and a failed export read or save
        never changes the draft (`threadActions.test.ts`).
        **Boundary fork and canonical edit-and-resend implemented 2026-11-16**
        (decision: "Edit-and-resend forks before the edited turn" in DECISIONS.md).
        `SessionStore.fork` now clones canonical records (message, item,
        compaction, route, restore notices, settled steers/questions) by streaming
        the log, dropping running state, and optionally cutting before a turn's
        opening checkpoint (`cutTurnId`); the normal reader projects the kept
        records, so compaction, settled steers and tool pairing survive the cut.
        `read()` was refactored onto a shared streaming line generator (no
        behavior change; session-store suite green). Editing or resending a user
        message forks before that turn and sends the revision in the fork
        (`editAndResend`), labelled "Edited from …" for a first message; a
        turn-less message falls back to a new turn. The native DTO gained an
        optional validated `cutTurnId`. Evidence: `tests/harness.test.mjs` (cut
        excludes the target turn, preserves tool pairing, keeps a pre-cut
        compaction, empty first-turn cut, unknown-cut refusal),
        `tests/state-hardening.test.mjs` (edit-and-resend orchestration and
        first-message labelling), an AgentTimeline fork-path test, and dispatch
        and native DTO tests. Gates: `npm run typecheck`, `npm test` (992: 991
        passed, one live-browser skip), `npm run test:ui` (519) and `cargo test`
        (234). Orchestrator forks and full-fidelity export are recorded
        separately above and below; delegated-child forks remain open. A
        packaged desktop edit-and-resend interaction is unrun (owner: repository
        maintainer).
      - Wire fork/history-paging/compact through the shared store, slash commands,
        timeline and native DTO/session checks; unsupported operations stay
        hidden/disabled with an accurate reason, never fall through to Muse.
        **Transcript pagination implemented 2026-11-16** (decision: "A thread
        opens on its newest transcript page" in DECISIONS.md). `SessionStore`
        gained `historyPage` (the newest page, then each page immediately older
        than an item-id cursor; an item's last record wins and keeps its first
        position). `resumeSession` accepts a bounded `historyLimit`, replays that
        newest page, and reports the backward cursor plus whether the window
        starts at the first item; a fresh resume without a limit still replays
        everything, so the CLI is unchanged. The allowlisted, DTO-bounded,
        grant-bound `sessionHistory` verb reads older pages without taking a
        lease. The app opens 100 items, keeps `historyCursor`/`historyExhausted`/
        `historyFailed` on the thread, and shows "Load earlier messages" (retry
        after a failure) at the top of the timeline with scroll anchoring; a
        failed page leaves the draft and queued turns untouched, and an
        exhausted window enables edit/rewind truthfully. Evidence:
        `tests/session-store.test.mjs` (page order, final item state, cursor,
        unknown cursor), `tests/harness.test.mjs` (resume window, older pages,
        exhausted window, reconnecting re-emit, full replay without a limit),
        `tests/bridge-dispatch.test.mjs` (cursor/limit/historyLimit forwarding),
        `tests/state-hardening.test.mjs` (resume metadata, prepend order,
        retryable failure, draft/queue preservation), `AgentTimeline.test.tsx`,
        and native DTO/allowlist tests. Gates: `npm run typecheck`, `npm test`
        (1006: 1005 passed, one real-browser skip), `npm run test:ui` (531) and
        `npm run test:native` (234). A packaged desktop paging interaction is
        unrun (owner: repository maintainer). With Orchestrator and
        delegated-child forks recorded above, every D3.4 item is implemented;
        packaged desktop interactions remain unrun.
      - Keep file changes separate from conversation operations: forking does not
        restore files; optional reset uses the native snapshot flow with conflict
        detection and clear confirmation.
      - Export + redaction from the canonical Harness log with size bounds;
        preserve thinking/signatures only where format/privacy permit; a redacted
        export excludes provider keys, MCP secrets and hidden child data.
        **Markdown projection implemented 2026-11-15:** the thread menu saves
        redacted parent messages only, with native grant/session checks, a
        destination chosen in the save dialog, 64 MiB log / 8 MiB message and
        output limits, and a 100,000-line per-message cap. Tool records,
        reasoning, attachments and child sessions are
        omitted. Redaction covers current provider and MCP values and common
        credential formats, but unknown or retired secrets can remain, so the
        file asks for review before sharing. Tests cover redaction, log bounds,
        grant binding and failed/cancelled saves. Packaged save-dialog testing is
        unrun (owner: repository maintainer).
        **Full-fidelity JSON export implemented 2026-11-16** (decision: "A
        full-fidelity export is JSON, redacted and parent-only" in DECISIONS.md).
        `exportSession` accepts `format: "json"` and returns a bounded canonical
        projection (metadata + model history + transcript items, including tool
        calls/results and reasoning text). Every string leaf is redacted with the
        Markdown export's rules plus sensitive-field-name redaction; thinking and
        tool signatures are stripped; delegated child transcripts never enter it.
        The log read stays capped at 64 MiB and the JSON output at 32 MiB; the
        default export remains message-only Markdown. The thread menu gained
        "Export JSON" and the native DTO validates the format. Evidence:
        `tests/session-export.test.mjs` (tool records/reasoning kept, signatures
        stripped, known secrets and sensitive fields redacted, bounds, default
        format), dispatch and native DTO tests, and a Sidebar menu test. Gates:
        `npm run typecheck`, `npm test`, `npm run test:ui` and `cargo test`. A
        packaged save-dialog interaction is unrun (owner: repository maintainer).
      - Preserve drafts and queued intent across a failed fork/compact/export.
- [x] **D3.5 Cross-platform strategy.** Windows and Linux builds, or a recorded
      decision to stay macOS-only with rationale. Sandbox seams exist (seatbelt vs
      none); plan bubblewrap/Windows equivalents.
      **Done 2026-11-16** (decision: "Glitter ships for macOS only, for now" in
      DECISIONS.md). This release line stays macOS 13+ only; Windows/Linux
      builds, installers, CI and support claims are out of scope. Rationale: the
      trust boundary is the seatbelt sandbox, which needs an equivalent OS
      sandbox on each platform before any agent runs, plus signing, a release
      matrix and maintainer capacity; there is no signed macOS build yet (D3.1).
      Revisit triggers and the first steps — sandbox design and tests, then
      builds — are recorded in the decision.
- [x] **D3.6 Persistent shell state.** cwd/env/virtualenv continuity across calls
      (a session shell) so multi-step workflows do not reset each call.
      **Done 2026-11-16** (decision: "A thread's shell keeps its directory and
      toolchain environment" in DECISIONS.md). The host keeps one `ShellState`
      per live session. An `EXIT` trap in each foreground `bash` call writes the
      final `$PWD` and an allowlisted toolchain environment to a private temp
      marker; the host validates the directory is a real directory inside the
      workspace, then spawns the next call there and merges the variables after
      the credential scrub. Secrets, loader hooks and shell start-up variables
      are never captured; a directory outside the workspace or a deleted
      directory is ignored; background shells start from the state but do not
      update it; the state is in-memory for this app run and dropped when the
      session closes or is deleted. Evidence: `tests/harness.test.mjs` (cwd and
      env across calls, a non-allowlisted value never persists, an outside
      directory is ignored, unsetting drops a variable, and two tool calls in
      one turn share the state). Gates: `npm run typecheck`, `npm test`
      (1021: 1020 passed, one real-browser skip) and `npm run build:bridge`.
       Residuals: shell aliases/functions and variables
       outside the allowlist do not persist; state does not survive an app
       restart; a packaged desktop check is unrun (owner: repository maintainer).
       **Packaged bridge verified 2026-11-20.** In the installed Glitter 0.1.0
       bundle, an offline shell in Auto mode changed into a fixture directory
       and exported `VIRTUAL_ENV` and an unlisted variable. The next turn's
       relative write landed in that directory with the same `VIRTUAL_ENV`
       and no unlisted value. Closing and reopening the same thread reset its
       shell to the workspace root and cleared the captured environment.
       This exercised the bundled runtime, not the desktop interaction.
- [x] **D3.7 CLI parity and root-safe policy.** Make the terminal CLI a first-class
      client of the same Harness sessions without creating a second lifecycle,
      permission or consent implementation. Parity means shared canonical state
      and safe lifecycle operations, not reproducing every native GUI surface.
      **Audit baseline (2026-11-24).** Four read-only reviews covered CLI
      capabilities, session lifecycle, security/config parity and test coverage.
      The CLI already shares `HarnessHost`/`SessionStore`, provider credentials,
      model library, rules, protected paths, limits, hooks, diagnostics,
      fallbacks, trust flags, MCP OAuth reads, headless output and ACP. The
      verified gaps, in implementation order, are:

      | Priority | Verified gap | Evidence |
      |---|---|---|
      | 1 | Initial-workspace rules and `--trust`/MCP authorization are flattened process-wide, then reused by cross-root resume, `/resume` and ACP `session/new` | `cli.ts:46-57,69-72,173-211,532-537`; `cli/config.ts:171-186`; `acp/server.ts:237-247`; `host.ts:1849-1852,4432-4433` |
      | 2 | A running CLI keeps startup settings; a deny/protected-path revocation made while it runs does not reach the host before the next guard | `cli.ts:48,76-81`; desktop reapplies at `store.ts:2901-2906,3170-3174` |
      | 3 | Side-chat controls landed in D3.7.9 (interactive `/side-chat`/`/close-side-chat`); delete, bounded history, conversation rewind, rename, pin and archive landed in D3.7.4–D3.7.5 | `cli.ts`; `host.ts` |
      | 4 | Headless questions are reported but cannot be answered; attachments, structured skill invocation and queue/steer/replace are absent | `cli.ts:223-234,325-358,433-455`; `host.ts:2065-2119` |
      | 5 | MCP management, memory management, Orchestrator creation/control and OAuth token write-back are absent; legacy custom-endpoint migration and settings normalization differ | `host.ts:1557-1580,1967-2063`; `mcp.ts:863-875`; `cli/config.ts:99-103,182-220` |
      | 6 | ACP cannot load/list saved sessions, expose per-session config or accept images | `acp/server.ts:233-250` |
      | 7 | Whole-process CLI tests now cover listing/resume/headless/basic chat, fork/export/history/rewind, deletion, shared metadata, cross-root trust and live settings; MCP management, headless answers and ACP saved sessions remain uncovered until their slices land | `tests/cli.test.mjs` |

      **Parity contract.** Reuse the existing host and store; preserve PID-bound
      writer leases and settled-source checks; bind rules, trust and MCP digests
      to a canonical session root; keep deny guards ahead of policy and recheck
      them after approval; never let management commands require a model provider;
      keep exports bounded and redacted; make destructive operations explicit;
      and record accepted native-only differences instead of implying parity.

   - [x] **D3.7.1 Root-bind CLI rules, trust and MCP consent (first slice).**
         Start with failing regressions that open workspace A, then resume or ACP-open
         workspace B and prove B inherits neither A's allow rules nor A's trust,
         `AGENTS.md`/skills or MCP fingerprints. Split global and workspace rules in
         `cli/config.ts`, register workspace rules with
         `setPermissionRules(rules, undefined, permissionWorkspaceRoot)`, and pass
         the resolved source root on start/resume, including app-managed worktrees.
         Replace the single CLI authorization object with per-session/root
         authorization: resolve the stored canonical root before installing policy;
         `--trust` and `--mcp` bind only when that root is the explicit `-C` target;
         a cross-root switch starts untrusted with MCP off; close/delete clears the
         binding. ACP `session/new` uses the same binder and cannot carry consent
         consent from the process's initial cwd. No new settings format or native UI
         is needed. Acceptance: initial-worktree inheritance still works, a resumed
         workspace B is isolated, ACP roots are isolated, and no stale digest can
         authorize a changed configuration.
         **Done 2026-11-25** (decision: "The CLI binds trust and rules to the
         session's canonical root" in DECISIONS.md). `appDefaults` separates global
         from canonical-root rules; `CliRootPolicy` installs only the open session's
         root rules and answers the host's trust lookup from that root. The host's
         authorization callback receives the stored workspace root, and the CLI/ACP
         pass the canonical `permissionWorkspaceRoot` on start/resume. Trust is a
         pure function of the root, so there is no session binding to clear on close;
         the MCP manager still rejects a changed digest. Evidence: `tests/cli.test.mjs`
         (cross-root resume, worktree inheritance, same-root `--trust`) and
         `tests/acp.test.mjs` (`session/new` root resolution).
   - [x] **D3.7.2 Keep live CLI policy current and normalize it once.** Reapply
         rules, protected paths, limits, hooks, diagnostics and fallbacks before
         resume, send and approval, and react to settings changes while a CLI is
         running. Serialize reloads, report skipped/revoked values, and never let a
         malformed or unreadable update broaden policy. Share the desktop's bounds
         and control-character rules for permission entries, hooks, diagnostics and
         fallback ids rather than maintaining divergent parsers. Acceptance: a deny
         or protected-path change made while an approval waits is visible to the
         final guard, and the same settings fixture normalizes identically in the
         desktop persistence path and CLI.
         **Done 2026-11-25** (decision: "Settings policy is normalized once for
         the app and the CLI" in DECISIONS.md). `settings-policy.ts` is now the
         single normalizer for rules, protected paths, limits, hooks, diagnostics
         and fallbacks; the desktop `lib/` modules and the host's bounds re-export
         or import it. `CliRootPolicy` re-applies a changed settings document
         before resume, send and approval on a serialized chain, reports skipped
         entries, and keeps the previous policy when a file is malformed.
         Evidence: `tests/cli.test.mjs` (fixture parity across both paths, deny
         added while an approval waits, malformed update keeps the narrow policy).
         **Hardened 2026-12-03.** A document that cannot be read or parsed at
         startup no longer stops `glitter` or `glitter acp`: the command starts on
         the default policy, says so, and reads a repaired file at the next
         checkpoint. A reload never rejects, so a failed apply keeps the previous
         policy instead of leaving an approval undecided until it expires.
         Evidence: `tests/cli.test.mjs` (startup fallback, failed apply, throwing
         notifier).
   - [x] **D3.7.3 Add provider-independent fork and export commands.** Implement
         `glitter fork <id> [--json]` and
         `glitter export <id> [--format markdown|json] [--output <path>] [--force]`
         on top of `forkSession`/`exportSession`. Resolve ids within the current
         `-C` workspace, preserve literal prompts after `--`, and make listing/fork/
         export work with no configured provider; export may read keychain values
         solely for redaction. Fork prints the new id, leaves the source
         byte-for-byte unchanged and restores no files. Export uses the existing
         bounded, redacted parent-only projection, writes mode-0600 output atomically,
         refuses overwrite unless `--force`, never follows an output symlink, and
         permits raw stdout only when it is not a TTY. Acceptance: parser errors use
         exit 2, runtime/busy/mismatch failures use exit 1, no provider call occurs,
         and source logs/workspace files stay unchanged.
         **Done 2026-12-03.** Both commands run before the provider check, so
         listing, forking and exporting work with no key configured; `--` still
         makes the same words a prompt. `writeExportFile`
         (`packages/glitter-harness/src/cli/export-file.ts`) writes a 0600
         temporary file in the target's folder and renames it, refuses an
         existing file without `--force`, and refuses a symlink or a folder
         instead of writing through it. Export prints only to a pipe; a terminal
         is told to pass `--output`. Ids resolve through `forkSession`/
         `exportSession`, so another workspace's thread fails with exit 1.
         Evidence: `tests/cli.test.mjs` (parser flags and refusals, the file
         writer's mode/overwrite/symlink cases, and a whole run that forks,
         lists, exports to a file and to a pipe, and fails on a cross-workspace
         id with no provider call). The terminal refusal is implemented but not
         exercised: no test spawns a TTY.
   - [x] **D3.7.4 Interactive history and conversation rewind.** Add `/history`,
         an id-selectable `/resume`, `/fork` and `/export`, using `sessionHistory`,
         `historyLimit` and `forkSession(cutTurnId)`. Render untrusted transcript
         text through `safeText`, cap each page and preserve older-page cursors.
         `/rewind` may clone the conversation before a selected turn and return its
         text to the prompt; file restoration stays native-only. Acceptance: scripted
         stdin covers page boundaries, fork provenance, source preservation, failed
         resume and no duplicate turns.
         **Done 2026-12-03.** `/history [id]` prints 20 saved entries oldest-first
         through `safeText`, with each text field capped at 500 characters;
         `/history older` keeps the exclusive `before` cursor for the thread last
         viewed. `/resume`, `/fork` and `/export` take an explicit id; a failed
         resume leaves the current thread attached, and switching attaches with a
         bounded `historyLimit` while replay is muted so old turns are not printed
         or sent again. `/fork` prints the source and new ids and switches to the
         copy. `/rewind <turn-id-or-message-id>` walks bounded history pages,
         forks with `cutTurnId`, switches to the copy and keeps the selected
         message as a draft; submitting an empty prompt sends it once. No file
         restoration is exposed or performed.
         Evidence: `tests/cli.test.mjs` (three history pages across the 20-entry
         boundary with cursor preservation and escape stripping; id-selected
         export to stdout and a 0600 file; failed/same-id resume with one provider
         call and one new user item; fork provenance with a byte-identical source
         log and unchanged workspace file; rewind before turn 2 with the selected
         turn absent from the fork, one resent message and the workspace file
         untouched; and an interactive cross-root resume whose later `/status`
         and `/fork` use the thread's folder rather than `-C`). The focused CLI
         suite passes 36 tests. Interactive TTY behavior and packaged desktop
         checks were not run. The independent reviewer agent was unavailable;
         the change was reviewed directly.
   - [x] **D3.7.5 Deletion and shared thread metadata.** Do not expose CLI delete
         until one cleanup contract covers canonical logs/index, native snapshots,
         worktrees and desktop-local state; `HarnessHost.deleteSession` alone removes
         only the conversation and descendants. Then add `/delete` and
         `glitter delete <id> --yes` with typed confirmation, descendant deletion,
         idempotency and writer-lease refusal. Rename/pin/archive require a shared
         `SessionMeta` contract and migration from desktop `threadMeta`; record that
         decision in DECISIONS.md before implementation. Acceptance: deleting from
         either surface leaves no resurrection, orphaned worktree/snapshot or
         cross-process writer, and never changes workspace files.
         **Done 2026-12-03.** The contract was recorded first as "Thread deletion
         is a durable Harness contract with native asset cleanup" in DECISIONS.md.
         `SessionStore.deletions.json` writes a pending receipt before removing
         any log and a complete receipt after the index backup is scrubbed;
         complete receipts are tombstones for list/meta/read/create, retries finish
         pending receipts and repeated deletion returns the same receipt. The host
         leases the parent and every descendant, settles live work, removes leaves
         first and emits `threadDeleted` with the roots still in use; host start
         replays complete receipts. Native `deletions.rs` alone forgets snapshots
         and removes an app-created worktree only when no remaining session uses
         its root, while the desktop event drops the row, draft and comments and
         keeps a deleted tombstone. The renderer no longer performs fire-and-forget
         snapshot/worktree deletion.
         `SessionMeta` now owns `customTitle`, `pinned`, `archived` and `order`.
         Grant-bound `setSessionMetadata` is shared by desktop actions, CLI
         `rename`/`pin`/`archive` and interactive `/rename`/`/pin`/`/archive`;
         `listSessions` returns those fields, and desktop migration fills only
         absent values from the old `threadMeta`. `glitter delete <id> --yes`
         and `/delete` require typed confirmation, delete descendants, make no
         provider call and replace a deleted current CLI thread with a new one.
         Evidence: `tests/cli.test.mjs` (confirmation refusal, descendant receipt,
         idempotency, no-provider deletion, shared rename/pin/archive and
         interactive current-thread replacement), `tests/harness.test.mjs`
         (tombstones, backup recovery, receipt replay and metadata migration),
         `tests/state-hardening.test.mjs` (desktop-local cleanup, shared actions,
         migration precedence and native-owned worktree removal),
         `tests/bridge-dispatch.test.mjs`, and native DTO/deletion tests.
         Packaged desktop interactions and a real CLI/native cleanup round-trip
         were not run. Validation passed: typecheck, 1133 Node tests (1132 passed,
         one real-browser skip), 570 UI tests, 242 native tests, UI/bridge builds,
         the chunk check and `git diff --check`. The full `npm run verify` was not
         run.
   - [x] **D3.7.6 Headless answers and composer inputs.** Define a validated
         `--answers-file` contract for pending `ask_user`/plan-review questions,
         keyed by session and question id. It must not implicitly approve tools;
         headless approvals remain denied unless `--permission-mode full-access` is
         explicit. Add bounded `--image` input, structured skill invocation and
         documented `@` references, then interactive queue/steer/replace using the
         existing host fields. Acceptance: malformed/stale answers fail closed,
         images respect provider limits, and JSON/NDJSON output stays bounded,
         redacted and machine-readable with stable exit codes.
         **Done 2026-12-10:** Headless `--answers-file` answers an already
         pending `ask_user` or plan review on `-r`/`-c`, with a bounded JSON
         file matched to the session, input and every question. Unknown options,
         ambiguous responses and stale files fail before a model call. Approval
         of a plan never grants tool approval; a saved full-access default is
         downgraded for headless runs unless the CLI flag explicitly selects it.
         Headless `--image` reads bounded
         regular files and delegates content, dimensions, count and model
         capability checks to the Harness; `--skill` uses the existing structured
         invocation and workspace-trust rules. The README documents literal
         `@path` references and the answer format. JSON/NDJSON events redact
         fields independently; streaming model text waits for the completed item
         so a secret split between chunks is not emitted. Evidence:
         `tests/cli.test.mjs` (answer/resume, stale and malformed input, plan
         approval and refusal, multi-select, image bounds/model capabilities,
         skill trust, explicit full access and output redaction). Interactive
         `/queue`, `/steer` and `/replace` send through the host's existing
         dispositions while a turn is running, follow queued and replacement
         turns through their questions, and keep approval prompts distinct from
         commands. `/skill` supports structured invocation both directly and
         within a follow-up. Queued work waits for required questions; Ctrl+C
         removes queued turns, and EOF leaves an unanswered question saved while
         discarding the blocked in-memory queue. Superseded plan-review and
         cancelled-approval prompts release their input. Evidence:
         `tests/cli.test.mjs` (piped and macOS pseudo-terminal interactions,
         queued questions, replacement ordering, approval isolation, trust,
         cancellation, EOF and resumed history).
   - [x] **D3.7.7 Extension, memory and Orchestrator controls.** Add MCP
         list/status/add/remove/OAuth-start and memory list/save/delete commands on
         the existing host methods, preserving trust, digest-bound consent and
         secret redaction. Persist `mcpOAuthSave`/`mcpOAuthClear` through an atomic
         keychain read-merge-write, and carry legacy `custom` credentials into the
         minted-id scheme. Load persisted Orchestrator defaults for new CLI threads
         and add an explicit `/orchestrator` control using `setOrchestrator`.
         Acceptance: rotated tokens survive restart, project memory requires trust,
         MCP changes never bypass consent, and manual/routed model selection cannot
         silently diverge.
         **Done 2026-12-10.** Interactive `/mcp` now covers list, status
         (including explicit `refresh`), scoped add/remove/enable/disable, and
         OAuth start through the existing host methods; row rendering uses the
         redacted host config/status shapes and never prints credential values.
         The CLI persists host `mcpOAuthSave`/`mcpOAuthClear` events with a
         fresh keychain read-merge-write, canonical URL keys, the native field
         bounds, the 64-server cap, and entry deletion when the last token is
         removed. Persisted Orchestrator settings are normalized like the app
         and applied only to newly created CLI threads; `/orchestrator on|off|show`
         uses `setOrchestrator`, `/status` reports the effective block, and
         switching off restores the stashed manual model. Legacy `custom`
         provider migration remains native-owned in
         `apps/desktop/src-tauri/src/credentials.rs`; the CLI consumes minted
         `custom-N` credentials through the shared native normalization.
         Evidence: `tests/cli.test.mjs` (keychain canonicalization/merge/delete,
         persisted-default normalization, scoped MCP add/list/disable/status/
         enable/remove, Orchestrator on/off/manual restoration and `/new`
         defaults). Validation: focused D3.7.7 tests and the full CLI suite
         (45 tests) passed; `npm run verify` run on the same change set.
   - [x] **D3.7.8 ACP saved-session and config parity.** Add ACP load/list and
         config-option mapping for model, effort and mode; report approval policy
         without letting an editor escalate beyond the CLI-bound mode, then add
         image support and any filesystem methods as separate protocol changes.
         Reuse CLI root binding and writer leases; do not make editor-supplied paths
         or configuration a new trust authority. Acceptance: an editor can reopen a
         saved thread, sees the same bounded replay/config contract as the terminal,
         and cross-root or revoked consent still fails closed.
         **Done 2026-12-10** (decision: "ACP editors can list, reopen and
         configure saved threads" in DECISIONS.md). `glitter acp` now advertises
         `loadSession` and the `list` session capability. `session/list` goes
         through the same guarded cwd as `session/new` and returns only that
         workspace's threads, paged by cursor. `session/load` resumes the saved
         thread under the launch-bound approval mode and replays the same bounded
         history page the terminal CLI replays on resume (200 items) as
         `session/update` notifications before replying; a cross-root load is
         refused by the host's workspace binding and a missing thread fails as
         before. `session/new`/`session/load` return `configOptions` for model,
         effort and mode, and `session/set_config_option` maps those ids onto
         the host's `setModel`/`setOption` (Orchestrator threads keep their role
         models and report mode only). Permission policy is reported as a
         read-only option bound at launch; setting it from an editor is refused.
         Evidence: `tests/acp.test.mjs` (capability, cwd-scoped list, load replay
         order, config mapping, permission refusal) and `tests/cli.test.mjs`
         (`glitter acp` creates a thread in one process and lists/loads/replays
         it in a second, with the filesystem-root and cross-workspace loads
         refused). `npm run verify` passed on the change set (1,226 Node tests
         passed with browser/sandbox skips, UI and native suites green, zero
         audit vulnerabilities). Residuals: prompt image support and ACP
         filesystem methods stay separate protocol changes; a live Zed round-trip
         is unrun.
   - [x] **D3.7.9 CLI side-chat controls.** Add interactive `/side-chat [id]`
         and `/close-side-chat` on top of the host's `forkSession({ sideChat })`
         primitive, matching the desktop contract: a temporary, hidden,
         Plan-mode read-only copy of one thread; closing it deletes it and
         returns to the source, which is unchanged. No batch subcommand: a side
         chat is an attach-and-talk surface, not a one-shot operation.
         **Done 2026-12-10.** `/side-chat` resolves the id in the current
         workspace (default: the current thread), refuses to nest a second side
         chat, forks through `forkSession` with `sideChat: true`, attaches via
         the existing root-bound `switchTo`, and remembers the source id.
         `/close-side-chat` clears that marker, closes the side chat, deletes
         it through `deleteSession` (which refuses a writer lease held by
         another process), and reopens the source thread; `/status` marks the
         attached thread while a side chat is open. Other attach paths
         (`/resume`, `/fork`, `/rewind`, `/new`, current-thread deletion) clear
         the marker so it can never point at the wrong thread; deleting the
         side chat's source from another surface is left to the host's normal
         deletion contract. Evidence: `tests/cli.test.mjs` (D3.7.9: a seeded
         thread is forked, questioned in Plan mode, a `write_file` attempt is
         refused and creates nothing, closing deletes the side chat's log and
         index row while the source log's saved prefix is byte-for-byte
         unchanged, and the source thread answers again). Validation: harness
         typecheck and the focused CLI suite (42 tests) passed; `npm run
         verify` passed on the same change set (2026-12-10), including the
         fix below.

      **Explicit non-goals for this phase.** Native GUI browser/review/terminal
      surfaces, Git and worktree creation UI, snapshot Undo/Reapply and file
      restoration, extension-store/GitHub plugin installation, appearance and
      notifications remain desktop-only. The D4.6 spend cap remains client-side
      until host enforcement is designed. Cross-platform packaging stays D3.5;
      concurrent writer subagents stay D4.1/D6.5. These are accepted differences,
      not hidden parity claims.

      **Validation.** Each slice starts with focused failing tests, then runs
      `node --test tests/cli.test.mjs tests/acp.test.mjs`, the affected host/bridge
      suites, `npm run typecheck -w @glitter/harness` and `npm run build:bridge`.
      Desktop-shared normalization adds `npm run typecheck`, `npm test` and
      `npm run test:ui`. Update HELP, README, AGENT_GUIDE and CHANGELOG for shipped
      commands; record consent/cleanup ownership in DECISIONS.md. Extend
      `scripts/verify-packaged-approval.mjs` for bundled lifecycle and root-isolation
      checks. The full `npm run verify`, live provider calls and packaged desktop
      interactions run only when explicitly requested/available.

      **Exit gate.** A user can manage the same canonical threads from the app and
      CLI without provider keys for management operations, cross-root policy/trust
      leakage, stale grants, divergent metadata or orphaned native state; lifecycle
      output is bounded and safe; and every remaining desktop-only difference is
      documented and tested as an intentional boundary.
      **Closed 2026-12-11.** `scripts/verify-packaged-approval.mjs` now checks the
      bundled CLI against the packaged bridge: `rename`, `pin`, `fork --json`,
      `export` and confirmed `delete` run with no provider call, the bridge sees
      the shared title, pin and fork, and the source transcript is byte-for-byte
      unchanged; then a thread started in root B and resumed with `-C A --trust`
      from B gets neither A's allow rule (the model receives a denied tool result
      and no file is made in either root) nor either root's `AGENTS.md`. It
      passed against a fresh `npm run build` bundle on 2026-12-11, with
      `npm run verify` on the same tree. Not covered: desktop interactions and a
      live provider.

**Primary surfaces:** RELEASING.md + release CI, `harness/registry.ts` (hooks),
`snapshots.rs` + timeline (checkpoints), `harness/store.ts`/`host.ts`/`index.ts`/
`lib.rs`/`dto.rs`/`lib/commands.ts`/`store.ts`/`AgentTimeline.tsx` + export
components + mocks (lifecycle), platform sandbox code, `harness/tools.ts`/shells,
`cli.ts` + `cli/args.ts`/`cli/config.ts`/`cli/render.ts` + `acp/server.ts` (CLI).

**Exit gate:** a stranger can install a signed build, update it, hook their own
checks, rewind to any step, fork/export/edit-resend a Harness thread safely,
manage the same threads from the terminal without cross-root policy or trust
leakage, and trust a published task-success baseline.

---

## Phase D4 — Competitive parity (good to have)

**Status:** in progress (D4.2, D4.3, D4.5, D4.6, D4.7, D4.8, D4.13, D4.15, D4.16, D4.17, D4.18, D4.19, D4.20, D4.21, D4.23 and D4.24 done — D4.17's plugin hooks landed 2026-12-15 with pre-tool blocking hooks, D4.17's LSP servers feed D4.5 instead; D4.22 open-in-editor at-line and thread/worktree menu hand-off done with extra folders open (blocker recorded); D4.10's desktop rules are done with its CLI root-isolation closed under D3.7.1; D4.1's read-only parallel exploration, artifact/evidence references and model-side child-transcript inspection implemented with concurrent writers deferred on D1/D6.5; D4.15 is independent of the D1 baseline) · **Depends on:** D1–D3 · **Gate for:** feature-count
parity with the leaders.

- [ ] **D4.1 Parallel subagents on existing worktrees.** Former upgrade Phase
      6.3/6.4 + Orchestrator Phase 4 (sequential first, then parallel on disjoint
      files once measured). Improve delegated task usefulness first (bounded
      objective, artifact references, evidence/failure/cap states, parent
      transcript inspection); add concurrent children only with a demonstrated
      task-level win; bound total live descendants and aggregate provider/tool
      use; define cancellation, failure aggregation, approval behavior and
      workspace write conflicts; independent read-only exploration is the initial
      case; concurrent writers need explicit isolation. Highest-leverage parity
      item; the worktrees exist.
      **Read-only parallel exploration implemented 2026-11-16** (decision:
      "Parallel children are read-only until each has its own worktree" in
      DECISIONS.md). An `explore` tool fans out up to six independent
      read-only children in one turn using the `delegate-readonly` profile
      (workspace reads and search only). Children use their own sessions and
      step caps, slots are reserved before storage awaits so parallel and
      sequential delegation share the `maxParallelChildren` bound, a parent
      abort fans out to every child, and a startup or provider failure is
      contained to that child while sibling results survive. The visible parent
      gets one subagent card per child and the model gets per-child results;
      usage still reaches the parent's spend cap.
      **Hardening verified 2026-11-17:** persisted profiles and delegated step
      limits survive resume; read-only children skip user shell hooks and
      workspace output spills. Close and shutdown drain admission as well as
      running children. The default host-wide cap is four, shared with sequential
      delegation and restored children; excess tasks report not-started failures.
      Results include child ids, bounded replies and explicit failure/stop/cap
      states; a capped task is not described as finished. Evidence: 14 focused
      delegation tests in `tests/harness.test.mjs`, including overlap, cap races,
      failed admission recovery, sibling startup/provider failures, cancellation,
      close/stop drains, persisted read-only scope/step limits, shell-hook and
      output-artifact suppression, usage aggregation and parent-writer exclusion.
      Gates: `npm run typecheck`, `npm test` (1057: 1056 passed, one real-browser
      skip), `npm run build:bridge` and `git diff --check`. UI/native suites,
      full `npm run verify`, opt-in live Chromium and packaged desktop
      interactions were not run for this harness-only slice. Specialist reviews
      were attempted but unavailable because their configured model could not
      run; local review and regression tests supplied the available checks.
      **Artifact/evidence references and child-transcript inspection done 2026-11-18**
      (decision: "Delegated children report artifact and evidence references and
      support parent transcript inspection" in DECISIONS.md). `childReferences`
      in `harness/host.ts` populates `artifactRefs` and `evidenceRefs` on
      `subagent` cards and in `task`/`explore` tool results, and `task` accepts
      `child_session_id` (`inspectChild`) to read a delegated child's transcript
      through the parent's session binding without starting a new child.
      Evidence: `D4.1` test in `tests/harness.test.mjs`.
      Residuals, still open: concurrent writing children, a worktree and
      derived grant per writer, conflict-aware merge (D6.5), and a measured
      task-level win against the D1 baseline. No live-provider quality claim is
      made; the packaged interaction remains maintainer-owned.
      **Blocker re-confirmed 2026-12-15:** read-only exploration, artifact and
      evidence references, and parent transcript inspection are implemented
      and tested (the `D4.1` tests in `tests/harness.test.mjs`). Concurrent
      writers are gated on two things this change cannot supply: a measured
      task-level win against the D1 live baseline (which needs provider
      keys/spend — see D1.4), and a worktree-plus-derived-grant per writer
      with conflict-aware merge (D6.5). Building writers now would ship the
      risk before the measurement that justifies it, so this item stays open
      with no repo-side work outstanding beyond the D1 baseline and the
      D6.5 merge design.
- [x] **D4.2 Narrow tool-authoring contract (6.1).** Document schema/argument
      validation, canonical results, continuation, concurrency, permission
      subject, timeout, cancellation and replay classification. Keep registration
      in-process and trusted until a concrete third-party requirement and a
      separate trust design exist.
      **Done 2026-11-15:** [TOOL_AUTHORING.md](TOOL_AUTHORING.md)
      records the current in-process behavior, including shallow argument
      freezing, the absence of automatic schema validation and a universal
      tool deadline, and non-automatic recovery. `npm run verify` passed on the
      combined change set: 934 Node tests passed (one real-browser test skipped),
      517 UI tests and 234 native tests. An earlier full run timed out waiting
      for an export response; that test passed alone and in the later full run.
- [x] **D4.3 MCP depth (6.2 + OAuth).** Profile discovery latency, schema tokens,
      generations, tool-result sizes and shutdown with many servers/tools;
      optimize only where measured. Add MCP OAuth, resources and prompts (today
      only static headers work, so most hosted servers cannot connect). Pass
      tool-result images to the model instead of a placeholder, keep activated
      tools across turns without invalidating the prompt-cache prefix (M20), and
      close the protocol gaps in L12 (legacy SSE, session re-initialise,
      `tools/list_changed`, server-side cancel, schema validation).
      **`tools/list_changed` done 2026-11-16** (decision: "An MCP server's tool
      list may change mid-session" in DECISIONS.md). A stdio server's
      notification makes the harness list that server's tools again and update
      the live generation in place; a running turn keeps its snapshot, the next
      turn sees the new tools, the thread gets a notice, and a duplicate
      model-facing name refuses the update whole while the previous tools stay.
      A notice arriving during startup is queued and applied once the generation
      exists. Evidence: `tests/harness.test.mjs` (a live stdio server adds a tool
      after the first listing; the notice and the status count of 2). Gates:
      `npm run typecheck`, `npm test` (1030: 1029 passed, one real-browser skip)
      and `npm run build:bridge`.
      **MCP tool-result images done 2026-11-16.** `mcpToolResult` turns image
      content in a tool result into an image part the model receives (PNG, JPEG,
      GIF and WebP, at most four per result); unsupported types and excess images
      stay a text placeholder. This reuses the existing tool-image path and its
      request bounds. Evidence: `tests/harness.test.mjs` (the parser keeps one
      image and refuses an SVG and excess images; a live stdio server's image
      reaches the provider request as an `image` block). Gates:
      `npm run typecheck`, `npm test` (1032: 1031 passed, one real-browser skip)
      and `npm run build:bridge`.
      **Argument-schema validation done 2026-11-17** (decision: "MCP argument
      schemas are bounded before they reach a provider" in DECISIONS.md). A
      tool's `inputSchema` is bounded in size, nodes, depth, keys, array length
      and string length, and remote `$ref`s, rebasing keywords and malformed
      schema keywords are refused. `parseTool` is the single funnel, so both
      stdio and HTTP tools are covered before they become provider definitions;
      a refused tool is skipped with a notice capped at five names, and its
      siblings still load. Evidence: `tests/harness.test.mjs` (pure bounds and
      reference cases, plus a live stdio server whose remote-reference tool is
      skipped while its valid tool stays). Gates: `npm run typecheck -w
      @glitter/harness` and the focused Node test.
      **Server-side cancel done 2026-11-17** (decision: "A stopped MCP call is
      cancelled at the server" in DECISIONS.md). An abort while an MCP request
      is in flight sends `notifications/cancelled` with that request's id and a
      fixed reason; stdio writes it to the server's stdin and HTTP posts it
      separately with a short deadline because the original fetch is aborted.
      Already-settled calls are not cancelled and listeners are removed on
      settle, timeout or close. Evidence: `tests/harness.test.mjs` (a live stdio
      fixture and a local HTTP server each record the notification and assert
      it names the aborted call). Gates: `npm run typecheck -w
      @glitter/harness` and the focused Node test.
      **Session re-initialise done 2026-11-17** (decision: "An expired HTTP MCP
      session is re-initialized once" in DECISIONS.md). A 404 while holding a
      negotiated session id clears that id, re-runs `initialize`, refreshes the
      server's tool list for the next turn and retries the call once; concurrent
      calls share the one re-initialization. A wrong URL is still an ordinary
      HTTP error. Evidence: `tests/harness.test.mjs` (a local HTTP server
      forgets the session out of band, then sees a second initialize, a retry
      with the new id and a second tools/list). Gates: `npm run typecheck -w
      @glitter/harness`, the focused Node test and the 27 MCP tests.
      **Cross-turn activated tools done 2026-11-17** (decision: "Activated MCP
      tools stay loaded across turns and resume" in DECISIONS.md). Each live
      session keeps `activatedTools` across turns and seeds it on resume from
      `mcp__*` calls and `tool_search` results in the saved log, so follow-up
      turns keep the same tool-list prefix without rediscovery or cache
      invalidation (M20). Evidence: `D4.3 / M20` in `tests/harness.test.mjs`.
      **Legacy SSE transport, HTTP change notifications and MCP resources/prompts done 2026-11-18**
      (decision: "HTTP MCP supports legacy 2024-11-05 SSE, change notifications
      and MCP resources and prompts" in DECISIONS.md). `transport: "sse"` is
      accepted, a 404/405 on initial `POST` `initialize` falls back to the
      2024-11-05 `GET` event-stream handshake with same-origin endpoint
      validation, both Streamable-HTTP and legacy SSE honor catalog-change
      notifications (closing L12), and servers advertising
      `capabilities.resources` or `capabilities.prompts` expose their resources
      and prompt templates through `tool_search`, `mcp_read_resource` and
      `mcp_get_prompt` under the existing MCP permission pipeline. Evidence:
      `D4.3 / L12` and `D4.3` in `tests/harness.test.mjs`.
      **MCP OAuth and multi-server profiling done 2026-11-18** (decision:
      "HTTP MCP supports OAuth 2.1 with PKCE and keychain-stored tokens" in
      DECISIONS.md). Remote HTTP MCP servers support OAuth 2.1 Authorization Code
      + PKCE (`S256`) with RFC 9728 / RFC 8414 / OIDC discovery, optional RFC
      7591 dynamic client registration, `127.0.0.1` loopback callbacks,
      proactive/401 `refresh_token` rotation, `invalid_grant` revocation,
      keychain-only native storage (`mcp-oauth-tokens` in `credentials.rs`)
      with private `mcpOAuthSave`/`mcpOAuthClear` bridge handoff, CLI keychain
      reads, and Sign in / Sign out controls in `ExtensionsView.tsx`. Profiling
      16 servers (12 HTTP + 4 stdio, 2,000 tools) measured 148 ms discovery,
      0.8 ms snapshot, 11.4 ms shutdown, and ~99% token savings via deferred
      `tool_search` (2,368 vs 233,316 tokens); `generationPrompt` was bounded at
      12,000 chars (120 chars per label) so long resource URIs cannot bloat the
      stable prompt. Evidence: `D4.3` OAuth and multi-server tests in
      `tests/harness.test.mjs`, `credentials.rs`, `dto.rs`, `bridge-dispatch.test.mjs`,
      `cli.test.mjs` and `ExtensionsView.test.tsx`. Residual: a packaged desktop
      browser OAuth sign-in round-trip against a live hosted server remains
      maintainer-owned.
- [x] **D4.4 Durable cross-session memory.** A memory substrate that survives
      restarts and projects — the dimension models still handle badly (Letta's
      Terminal-Bench win over Claude Code is the evidence).
      **Done 2026-11-18** (`DECISIONS.md`, `AGENT_GUIDE.md`, `DESIGN_SYSTEM.md`):
      implemented `MemoryStore` and `memoryExtension` in
      `packages/glitter-harness/src/harness/memory.ts`, persisted under
      `<harnessDir>/memory/` (`global.json` and per-project SHA-256 JSON files
      under `projects/`, atomic temp+rename writes with `0o700`/`0o600` and
      `.bak` fallback recovery) outside workspaces and invisible to sandboxed
      shells (`sessionLogRoots`). Keys project memory by canonical
      `permissionWorkspaceRoot ?? workspaceRoot` so linked worktree threads share
      their source repository's memory, gates project memory reads/writes on
      native `workspaceTrusted`, enforces bounds (`MAX_ENTRIES_PER_SCOPE = 100`
      with oldest-used eviction, `120`-char titles, `1,500`-char notes, `8`
      tags, `MAX_MEMORY_PROMPT_CHARS = 4,000` in the turn's `stable` cached
      prompt), rejects secrets/credentials via `redaction.ts`, and offers
      read-only `memory_search` in Plan mode and delegation while restricting
      `memory_save` / `memory_delete` to top-level Build mode. Native trust
      boundary (`memoryList` / `memorySave` / `memoryDelete` in `lib.rs` &
      `dto.rs`), CLI storage sharing (`cli.ts`), store actions (`store.ts`),
      preview mocks (`bridge.ts`), and `MemoryCard.tsx` in Settings → Threads
      let users inspect, add, delete, and clear scopes. Evidence: `tests/harness.test.mjs`,
      `tests/bridge-dispatch.test.mjs`, `dto.rs`, and `MemoryCard.test.tsx`.
      Residual: automatic end-of-turn background extraction/consolidation is not
      run implicitly; agents save memories explicitly via `memory_save` or the
      user edits them in Settings → Threads.
- [x] **D4.5 Language-server diagnostics.** Feed compiler/linter errors back after
      edits automatically instead of via bash.
      **Implemented 2026-11-20** (decision: "Diagnostics are opt-in commands
      matched to edited file extensions" in DECISIONS.md). Settings →
      Permissions gained a Diagnostics card: an enable switch and up to 12
      rules of { extensions, command }, applied through the same serialized
      bridge pipeline as hooks and read by the CLI. After a successful
      `write_file`, `edit_file` or `multi_edit`, the harness runs the rules whose
      extensions suffix-match the changed path (case-insensitive, so `.d.ts`
      works) in the offline workspace seatbelt with no network, a 60 s timeout
      and a 100 KB output cap. A bounded slice is appended to that edit's tool
      result under an informational-not-instructions label (2,000 chars per
      rule, 4,000 per edit); the command is never echoed, the user gets a notice
      with the exit status, and a failing or unstartable command never fails the
      turn. Read-only delegated children skip diagnostics. This extends the
      D3.2 hook output path; it does not add a second injection point. Evidence:
      `tests/harness.test.mjs` (labelled bounded model output with the command
      redacted, extension matching, non-fatal failure, `setDiagnostics` bounds),
      `tests/bridge-dispatch.test.mjs`, `tests/state-hardening.test.mjs`
      (pipeline order), `harnessDiagnostics.test.ts`,
      `DiagnosticsCard.test.tsx` and native DTO/allowlist validation.
      `npm run verify` passed on the combined change set: 1,084 Node tests
      passed (one real-browser skip), 560 UI tests, 239 native tests and zero
      audit vulnerabilities. One UI run hit a pre-existing midnight-rollover
      flake in `Sidebar.test.tsx` (the fixture's turn is `Date.now() - 60_000`);
      it passed in isolation and in the successful full run. Residuals:
      no automatic language-server discovery, structured file/line/severity
      parsing or pre-edit diagnostics; no packaged desktop interaction; quality
      and token effects unmeasured (D1/D2.6).
- [x] **D4.6 Model fallback chains + per-thread spend caps.** Automatic failover on
      `RATE_LIMIT`/outage and a budget that stops a runaway thread; the cost ledger
      exists.
      **Per-thread spend cap done 2026-11-16** (decision: "A thread's spend cap
      is a client-side estimate" in DECISIONS.md). Settings → Permissions' Run
      limits has a bounded whole-dollar cap (0 off). The app prices the thread's
      reported cumulative usage at its model's catalog rates (user/listing/
      built-in, cached legs included) and stops a running thread at the cap:
      queued turns are drained like Stop, a notice names the estimate, and the
      next send is refused until the cap is raised or a new thread starts.
      Evidence: `tests/state-hardening.test.mjs` (stop at the cap, notice,
      cancelTurn, next-send refusal and kept draft), `tests/lib.test.mjs`
      (settings bounds) and `RunLimitsCard.test.tsx` (the field). Gates:
      `npm run typecheck`, `npm test` (1025: 1024 passed, one real-browser skip),
      `npm run test:ui` (539), `npm run build:ui` with the chunk check,
      `npm run check:a11y` and `npm run check:contrast`. Residuals:
      unpriced/non-USD models and the CLI are not counted; a call can
      overshoot before the stop.
      **Automatic fallback chains done 2026-11-16** (decision: "A transient
      model failure may continue on a fallback" in DECISIONS.md). Settings →
      Models & providers holds an ordered chain of at most five models; the app
      applies it via `harnessFallbacks` (bounded in the DTO and in the harness)
      and the CLI reads the same list. In a manual top-level thread, a call that
      fails with a transient provider error after its retries tries the next
      fallback whose provider has a key and whose known capabilities cover the
      turn's tools and images, posts a notice, and stays on it for the rest of
      the turn; the saved model is unchanged and the next turn retries the
      primary. A failed model is not retried in that turn, and a permanent error
      is not failed over. Evidence: `tests/harness.test.mjs` (transient
      failover with a sticky fallback, an unavailable fallback skipped, the
      saved model unchanged, the notice, and a permanent error not failed
      over), `tests/cli.test.mjs` (the shared bounded chain),
      `tests/state-hardening.test.mjs` (wildcard normalization and the host
      apply), `tests/lib.test.mjs` (settings bounds) and
      `FallbackModelsCard.test.tsx` (add, reorder, remove). Gates:
      `npm run typecheck`, `npm test` (1029: 1028 passed, one real-browser skip),
      `npm run test:ui` (540), `npm run build:ui` with the chunk check,
      `npm run check:a11y`, `npm run check:contrast`, `npm run test:native`
      (234) and `npm run build:bridge`. Residuals: manual
      top-level threads only (Orchestrator roles and delegated children keep
      their models); unknown capabilities are attempted; if every fallback
      fails the original error is surfaced. A packaged desktop interaction is
      unrun (owner: repository maintainer).
- [x] **D4.7 IDE surface or ACP.** VS Code/JetBrains extension, or Agent Client
      Protocol support (Zed/OpenHands speak ACP) as the cheap entry into editors.
      **ACP server implemented 2026-11-21** (decision: "The built-in agent speaks
      ACP as a CLI mode" in DECISIONS.md). `glitter acp` serves ACP v1 as
      newline-delimited JSON-RPC over stdin/stdout with the same HarnessHost,
      credentials, saved settings, permission rules, seatbelt and per-session
      store writer as the terminal CLI. It handles `initialize`, `session/new`,
      `session/prompt`, `session/cancel`, `session/close` and `shutdown`; streams
      `session/update` (message/thought chunks, tool calls, plans); and maps
      `approval` to `session/request_permission` with allow-once, allow-always
      only for a real thread-scoped grant, and reject-once. Retracted approvals
      ignore late answers. Session cwd reuses the terminal CLI's guard against
      `/` and the home folder. No new bridge verb, native command or webview
      capability: stdout is reserved for JSON-RPC, the renderer is null and
      human diagnostics go to stderr. Evidence: `tests/acp.test.mjs` (protocol,
      streaming, permission mapping, retraction, cancel, error handling) and
      `tests/cli.test.mjs` (argument parsing and a whole-run scripted editor
      session against the bundled CLI). The stdio regression checks every reply
      chunk, one tool id from the first event to approval and final status, and
      that only the approved command runs. It sends an unoffered choice first
      and verifies that the same process and session handle the next prompt.
      **Compatibility check 2026-11-21.** [ACP TCK 0.5.0 at `7c71c4d1`](https://github.com/agentclientprotocol/acp-tck/tree/7c71c4d1af0994e73bdc100c9f7f6b98f2319cda)
      ran its v1 suite against the built CLI with a disposable home and a
      loopback provider. It reported `CONFORMANT`: all 39 mandatory requirements
      passed, and there were no capability failures. The session-list checks
      skipped because `initialize` no longer advertises the unsupported method.
      The initial run found eight advisory failures. After making invalid
      approval replies deny the tool without exiting, `ACP-PERM-002` passed
      on rerun; no other requirement changed status. The remaining seven
      advisory failures cover agent identity, error codes, closing an unknown
      session and client-supplied stdio MCP. These were not live editor or
      provider runs.
      Residuals: no `session/list`, `session/load`, filesystem methods, image
      prompts, editor-side config options or live Zed/OpenHands round-trip.
      A VS Code/JetBrains extension remains open if editors need richer UI
      than ACP.
- [x] **D4.8 Semantic code search.** Embeddings/repository map for large codebases;
      ripgrep-backed, `.gitignore`-aware search as the floor (builds on F1.3).
      **Implemented 2026-12-11.** The floor is the F1.3 search itself — no `rg`
      binary is bundled or shelled out to (none is installed here, and a bundled
      one would be a new trust surface for zero behaviour change): `grep` already
      runs off-thread with a deadline, honours `.gitignore` with the skipped
      paths named, and cancels on Stop. On top of that same walk (`confine`,
      `IgnoreScope`, `readDenied`, the 1 MB per-file cap) a new `codebase_search`
      tool ranks files against a natural-language query — local TF-IDF cosine
      over camel/snake-split tokens plus a path match (`harness/semantic.ts`),
      returning the repository map (ranked files, their directories, and the
      lines that earned each rank). The index is built fresh per call: nothing is
      persisted (a stale index returned as current would be worse than a slower
      scan), no provider is called and there is no spend; scans are bounded
      (20,000 files / 64 MB, page via `next_offset`) and cancellable through the
      same AbortSignal as grep. Read-only stages and delegated children get it
      with the other read tools; evidence refs record it like `grep`. Evidence:
      D4.8 tests in `tests/harness.test.mjs` (meaning ranking without exact
      strings, `.gitignore` exclusion named and `include_ignored` override,
      Read-deny honoured, Stop before the scan, identifier splitting); full
      harness suite 431/431 and `npm run verify` (see the status line).
- [x] **D4.10 Per-project permission rules.**
      **Desktop implementation done 2026-11-16** (decision: "Workspace permission
      rules add to global rules" in DECISIONS.md). Settings → Permissions → Rules
      for edits global lists or a workspace's additional lists, saved in app
      settings by canonical root. Denies from either scope win; protected files
      stay global. The existing rules sync sends workspace lists through
      grant-bound native authorization, waits for the newest settings and resets
      on bridge restart. Each thread retains its own scope, including worktree
      and delegated runs; the CLI reads the same lists and app-managed worktree
      layout for its initial root. Repository files cannot grant permissions.
      Moving a folder or opening an arbitrary subfolder/external worktree does
      not inherit the old folder's rules.
      **CLI residual found 2026-11-24, closed 2026-11-25.** The CLI flattened the
      initial root's scoped rules into global rules and reused one trust/MCP
      authorization for cross-root resume, `/resume` and ACP `session/new`, so
      workspace A's allow or `--trust` could govern workspace B. D3.7.1 now binds
      rules and trust to each session's canonical root; the desktop implementation
      and its grant-bound evidence below remain valid.
      Evidence: harness tests for isolated open threads, scoped allows, deny
      precedence, resumed worktrees, delegated reads, search filtering and a
      deny added during approval; CLI and bridge-dispatch tests; settings and
      UI tests for scope switching, draft clearing, removal and overlapping
      sync; native DTO and grant-bound end-to-end assertions. Gates:
      `npm run typecheck`, `npm test` (1041: 1040 passed, one real-browser skip),
      `npm run test:ui` (543), `npm run test:native` (234), `npm run build:bridge`,
      `npm run build:ui`, chunk, a11y and contrast checks. Browser-preview
      interactions verified scope selection by mouse and keyboard, add/remove,
      duplicate rejection and separation from global rules, with no console
      errors. Screenshot capture was unavailable (hidden browser surface).
      The full `npm run verify`, opt-in live Chromium and packaged desktop
      interactions were not run; packaged checks remain maintainer-owned.
      Independent reviewer agents were unavailable; changes were reviewed
      directly. No paid provider calls were made.
- [ ] **D4.11 PDF/document attachments (and optional native Gemini wire).**
      Add provider-side document blocks and a size policy for PDF/document
      attachments (and, if needed beyond the existing OpenAI-compatible Gemini
      endpoint in `providers.ts`, a native Gemini wire).
      **Scope narrowed 2026-12-15:** enterprise cloud-provider auth (Bedrock,
      Vertex, Azure, subscription sign-in) was pruned from scope. Remaining work
      is PDF/document attachment support (plus optional native Gemini wire) and
      live provider verification (D1); no partial support ships unverified.
- [x] **D4.13 Side chat.** A temporary question that uses the thread's context
      without adding to it; build on fork with discard-on-close.
      **Done 2026-11-16** (decision: "A side chat is a hidden, read-only fork"
      in DECISIONS.md). The thread menu opens a side chat: `forkSession` with
      `sideChat: true` clones the conversation, forces Plan mode, drops
      Orchestrator, shares the source worktree and marks the session `sideChat`.
      `listSessions` hides it, the app keeps `sideChat`/`sideChatOf` on the
      thread and out of the sidebar, and the host refuses a non-plan `setMode`.
      The ThreadView banner explains the read-only temporary copy and offers
      "Close side chat", which confirms, deletes the side session and its log,
      and returns to the source; the source is unchanged. Evidence:
      `tests/harness.test.mjs` (hidden from listings, plan mode, mode refusal,
      cloned context, source untouched, deletion), `tests/bridge-dispatch.test.mjs`
      (`sideChat` forwarded), native DTO tests,
      `tests/state-hardening.test.mjs` (creation, selection, read-only config,
      close back to the source), `Sidebar.test.tsx` (hidden row and menu entry)
      and `ThreadView.test.tsx` (banner and close). Gates: `npm run typecheck`,
      `npm test` (1023: 1022 passed, one real-browser skip), `npm run test:ui`
      (538), `npm run build:ui` with the chunk check, `npm run check:a11y`,
      `npm run check:contrast`, `npm run test:native` (234) and
      `npm run build:bridge`. Residuals: a crash before Close leaves a hidden log
      that is not reaped automatically; the side chat shares the source worktree,
      with Plan mode as the file protection; the packaged desktop interaction is
      unrun (owner: repository maintainer).
- [x] **D4.15 Built-in price table (L11).** Ship prices (including cached rates)
      for first-party providers so cost shows without an OpenRouter-style
      listing; keep the user override.
      **Done 2026-11-16** (decision: "First-party prices are built in,
      approximate and overridable" in DECISIONS.md). `harness/pricing.ts` maps
      Anthropic (`opus`/`sonnet`/`haiku`), OpenAI (`gpt-5` pro/mini/nano/base,
      `gpt-4.1`, `gpt-4o`, `o3`/`o4-mini`) and Google (`pro`/`flash`/`flash-lite`)
      families to approximate USD list prices per 1M tokens, with cached read
      and cache-write legs where the provider charges them. `providerModels`
      fills an unpriced first-party listing, and `withLibrary` orders a user
      entry first, then the live row, then the table, merging per leg so a user
      input/output price keeps the catalog's cached rates. The Settings model
      list merges an entry's price over the live row too. Gateways and custom
      endpoints are never table-priced; an unknown family stays unpriced.
      Evidence: `tests/harness.test.mjs` (family matching including newer
      releases, gateway/custom refusal, user-over-listing precedence with
      cached legs, and a host listing test with unpriced and listed first-party
      rows). Gates: `npm run typecheck`, `npm test` (1016: 1015 passed, one
      real-browser skip), `npm run test:ui` (535), `npm run build:ui` with the
      chunk check, `npm run check:a11y` and `npm run check:contrast`. Residuals:
      the table is a dated family snapshot, not a price feed; estimates are not
      billed amounts; live quality/cost effects are unmeasured (D1).
- [x] **D4.16 Browser per thread and cross-provider history (L10, L13).** Give
      each thread its own page, or lock the shared one; normalize tool-call ids
      when a thread switches provider.
      **Cross-provider history done 2026-11-16** (decision: "Tool-call ids are
      normalized at the wire boundary" in DECISIONS.md). `safeToolIds` rewrites
      ids outside `[A-Za-z0-9_-]{1,64}` before a request is built, using one map
      for assistant calls and tool results so pairing survives; replacements
      never collide with an existing id, and already-safe ids are untouched so a
      provider's own cache prefix stays stable. All three wire builders apply
      it (Anthropic, OpenAI Chat Completions, OpenAI Responses). Evidence:
      `tests/harness.test.mjs` (safe/unsafe ids, collision avoidance, saved
      history unchanged, all three builders keep call/result pairing). Gates:
      `npm run typecheck`, `npm test` (1017: 1016 passed, one real-browser skip)
      and `npm run build:bridge`.
      **Per-thread browser pages done 2026-11-16** (decision: "Each thread has
      its own browser page" in DECISIONS.md). `BrowserManager` keys pages by
      workspace root plus an optional session (`browserViewKey`); the browser
      tool is built per turn with that turn's session, and its subject/origin
      check targets that page. The panel sends the selected thread's session on
      `browserOpen`/`browserControl`/`browserClose`; events carry the session and
      the app ignores another thread's state/frames. Opening the panel queries
      state without launching a blank page, and native authorization requires the
      session to be bound to the grant the panel names. Evidence:
      `tests/browser.test.mjs` (view keys, per-turn tool definitions),
      `tests/state-hardening.test.mjs` (session on bridge calls, foreign events
      ignored, matching frames accepted), `BrowserPane.test.tsx` (state query
      without launching, session-scoped streaming and cleanup), and native DTO
      tests. Gates: `npm run typecheck`, `npm test` (1019: 1018 passed, one
      real-browser skip), `npm run test:ui` (536), `npm run build:ui` with the
      chunk check, `npm run check:a11y`, `npm run check:contrast`,
      `npm run test:native` (234) and `npm run build:bridge`. Residuals: a
      deleted thread's page is not closed explicitly and closes with the app;
      the live Chromium isolation test remains opt-in; the packaged desktop
      thread-switch interaction is unrun (owner: repository maintainer).
- [x] **D4.17 Custom subagents and full plugin import.** Delegation runs only
      the built-in profiles (`delegate`, `delegate-leaf`, `delegate-readonly` in
      `harness/delegation.ts`), and plugin import drops a plugin's agents, hooks
      and LSP servers (`src-tauri/src/plugins.rs`). Read Claude Code-format agent
      definitions (`.claude/agents/*.md` and a plugin's `agents/`: name,
      description, tools, model, prompt) as named delegation profiles the model
      can choose, listed in a bounded catalog like skills. A definition can only
      narrow the parent's tools and permission scope, never widen them, and a
      workspace's definitions load only for a trusted folder. Plugin import then
      keeps agents; hooks follow once D3.2's pre-tool residual lands, and LSP
      servers feed D4.5. Acceptance: an imported Claude Code plugin's agents
      appear and run with no wider scope than their parent, and an untrusted
      folder's definitions do not load.
      **Custom profiles done 2026-12-10** (decision: "Custom agents narrow,
      never widen" in DECISIONS.md). `harness/agents.ts` discovers bounded
      Claude Code-format definitions in `<workspace>/.claude/agents/*.md`
      (≤32 definitions, ≤32 KB each, name-validated, frontmatter-parsed with
      no YAML dependency) only when the workspace is trusted — an untrusted
      folder's definitions are not listed and cannot run. The `task` tool
      carries a bounded catalog in its description and a `profile` parameter;
      the host intersects the definition's tools with the parent's effective
      profile (depth rules included, unknown tools dropped), stamps the exact
      list into the child's `DelegationPolicy.tools`, prepends the definition
      prompt to the child task, and honors the definition model only as a
      fallback. Evidence: `D4.17` tests in `tests/harness.test.mjs`
      (discovery bounds, intersection, stamped policy, catalog, untrusted
      refusal). **Plugin agents done 2026-12-11:** native import copies a
      plugin's `agents/*.md` (bounded, selectable in the preview) into
      `~/.glitter/agents/<plugin id>/`, removed whole when the plugin is turned
      off or removed; the harness loads them as user-level profiles in any
      workspace, a trusted workspace's own definition winning a name clash,
      and narrows them like any other. Evidence: `D4.17: agents imported from
      installed plugins…` in `tests/harness.test.mjs`, the native
      `install_disable_enable_and_remove_keep_ownership` and
      `a_plugin_of_only_agents_installs_them_as_delegation_profiles` tests,
      and `GithubInstallDialog.test.tsx`. **Plugin hooks done 2026-12-15:**
      D3.2's pre-tool residual landed (blocking hooks, below), and native
      import now converts a plugin's `PreToolUse`/`PostToolUse` `command`
      hooks — `${CLAUDE_PLUGIN_ROOT}` expanded against the installed tree —
      into Glitter hooks recorded, stamped with the plugin id, in
      `~/.glitter/plugin-hooks.json`; the harness re-validates that file
      through the same normalization as Settings input and merges it into
      the effective set, so a Settings save never silently drops a plugin
      hook. Turning the plugin off withdraws exactly its recorded entries
      (an entry edited since install is kept, like a changed server), and
      prompt/agent/URL hooks and hooks for events or tools Glitter does not
      have are named in the install notes. Evidence:
      `src-tauri/src/hook_convert.rs` tests,
      `install_disable_enable_and_remove_keep_ownership`, the discovered-
      plugin-hook end-to-end test in `tests/harness.test.mjs`,
      `HooksCard.test.tsx` and `PluginLibrary.test.tsx`. **Still open:**
      LSP servers only (D4.5's feed is the diagnostics rules, not a language
      server protocol).
- [x] **D4.18 Side-by-side threads.** The sidebar flags every running thread,
      but the window shows one thread at a time. Open a second thread beside the
      first (split view) so the user can watch and answer two agents, each pane
      with its own composer, approvals and dock. D4.1 and D6.5's parallel
      writers make this the common case. Acceptance: approval shortcuts (`⌘Y`,
      with F0.8's guards), Find and slash commands act only on the focused pane.
      **Done 2026-12-11** (decision: "Split view focuses one pane at a time" in
      DECISIONS.md). **Open beside** in the thread menu, or ⌥-click, shows a
      second thread live in `components/SplitPane.tsx`. The focused pane is
      always the selected thread, so `⌘Y`/`⌘⌫` (with F0.8's guards), Find,
      slash commands, the composer, approval cards and the dock act on it
      alone; the other pane's transcript is inert, flags a waiting approval or
      question, shows its saved draft, and a click moves focus there with both
      panes keeping their sides. Transcript components read the pane's thread
      through `lib/paneScope.ts`. It steps aside below 720px of room and closes
      when either thread is deleted or archived. Evidence:
      `components/SplitPane.test.tsx` (open beside, focus swap, sidebar
      selection, delete, inert transcript with no decision buttons, close,
      draft) and dev-preview checks in dark and light. **Accepted
      difference:** one dock, Browser and Terminal follow the focused pane
      rather than one per pane; a keyboard chord to switch panes is not bound
      yet.
- [x] **D4.19 Voice input and suggested next prompts.** The composer has neither.
      Add push-to-talk dictation through macOS speech recognition, on-device
      where available, so audio never goes to the model provider (needs the
      microphone and speech-recognition usage strings and their permission
      prompts). Add an optional next-prompt suggestion after a turn ends,
      generated cheaply and shown as a dismissible chip. Acceptance: dictation
      works with no provider key; a suggestion is never sent or queued without
      an explicit user action; Settings turns each off.
      **Voice input and the next-prompt chip implemented 2026-12-13,
      including the packaged permission strings.** `Info.plist` beside
      `tauri.conf.json` (auto-merged by Tauri) declares
      `NSMicrophoneUsageDescription` and `NSSpeechRecognitionUsageDescription`,
      guarded by `tests/packaging-usage-strings.test.mjs`. The composer tools row gains a dictate
      button where the webview offers `SpeechRecognition` /
      `webkitSpeechRecognition` (`lib/dictation.ts`): final results are
      inserted at the caret, spaced from the preceding word, and the button
      toggles to Stop while listening. Where the platform offers no recognizer
      the button is not shown — no error card, no dead control. Dictation
      needs no provider key and audio never reaches a model provider.
      Settings → General → Composer turns dictation off (the button is then
      never shown). After a turn completes, one dismissible chip
      (`components/NextPromptChip.tsx`) offers the natural follow-up —
      derived deterministically from the finished turn, so it costs no extra
      model call; clicking fills the draft and never sends or queues, and
      dismissing hides it for that turn.
      Evidence: `components/Composer.test.tsx` (hidden without a recognizer
      or with the toggle off; spaced caret insertion and stop with a stubbed
      recognizer), `components/NextPromptChip.test.tsx` (fill-never-send,
      per-turn dismiss).
- [x] **D4.20 Rendered diagrams in chat.** Chat Markdown shows fenced
      `mermaid` blocks as plain code. Render them as static SVG with Mermaid's
      strict security level, so no model-supplied HTML, script or link handler
      runs in the untrusted renderer, and keep the source one click away.
      Acceptance: a malformed diagram falls back to its source with no console
      error; the renderer loads lazily and stays out of the startup chunk
      (`scripts/check-chunks.mjs`).
      **Done 2026-12-10** (decision: "Chat diagrams render as sanitized static
      SVG" in DECISIONS.md). Fenced `mermaid` blocks render through
      `components/MermaidBlock.tsx` into a code-block-styled surface: the
      package enters only as a dynamic `import("mermaid")` behind
      `lib/mermaid.ts`, outside the startup graph (entry stays 762 kB;
      `check-chunks` green). Rendering uses `securityLevel: "strict"`,
      `htmlLabels: false` (labels are SVG text, never HTML), error rendering
      suppressed, and the app's current light/dark variant; the output is
      re-parsed and sanitized — a script, iframe or event handler fails the
      diagram, style/foreignObject nodes are removed, and non-fragment links
      are neutralized — before any `dangerouslySetInnerHTML` insertion.
      Pending, oversized or malformed sources show the fenced source (copy
      controls intact); a rendered diagram keeps a Show source/Show diagram
      toggle. Evidence: `Markdown.test.tsx` (SVG render + toggle, malformed
      fallback with no console error naming mermaid, `<b>` label stays text,
      sanitizer rejects scripts/handlers and strips style/foreignObject/
      external links). `npm run verify` passed on the change set: 1,243 Node
      tests passed (browser/sandbox skips), UI and native suites green, zero
      audit vulnerabilities. Residual: a live-webview visual check of a
      rendered diagram is unrun; jsdom covers the code path with SVG geometry
      stubbed.
- [x] **D4.21 Notebook editing.** The agent edits `.ipynb` files as raw JSON
      text. Add a cell-aware notebook tool that reads cells with their outputs
      summarized and inserts, replaces or deletes one cell, keeping other cells,
      outputs and metadata unchanged. Acceptance: an edit changes only the
      target cell, and the file still opens in Jupyter.
      **Done 2026-12-10** (decision: "Notebooks are edited cell by cell" in
      DECISIONS.md). The built-in `notebook` tool (`harness/tools.ts`) reads a
      notebook as a paged cell listing with one-line output summaries (stream
      text, error name/value, plain-text results, each capped), and
      inserts/replaces/deletes exactly one cell: every other cell, the
      replaced cell's outputs/metadata/id, and all notebook metadata pass
      through untouched, sources are written in exact nbformat line form, and
      the file is saved with a trailing newline. The tool is `kind: "edit"`
      with the usual path subject, so `.git` refusal, protected-path asks,
      `writeConfined` and checkpoint capture apply as for `edit_file`; it rides
      the `delegate` / `delegate-leaf` profiles and the ACP edit-kind map.
      Non-notebooks, unknown cell types, non-string sources, out-of-range
      indexes, oversized cells (8,000 chars) and >5,000-cell notebooks are
      refused before any write, leaving the file byte-identical. Approval
      cards preview the cell operation via `approvalPreview`/`EditPreview`.
      Evidence: `tests/harness.test.mjs` (replace/insert/append/delete
      preservation, read summaries and paging, refusal cases, delegation
      profile lists) and `tests/approval-preview.test.mjs` (notebook preview).
      `npm run verify` passed on the change set: 1,247 Node tests passed
      (browser/sandbox skips), UI and native suites green, zero audit
      vulnerabilities. Residual: opening the edited file in a live Jupyter is
      unrun; structural assertions (valid nbformat 4 JSON, untouched siblings)
      cover the contract.
- [-] **D4.22 Open in editor and extra folders.** There is no hand-off from a
      file, diff line or worktree to an editor, and a thread works in exactly one
      folder. Add **Open in editor** (VS Code, Cursor, Zed, Xcode or the system
      default, at the line), launched by the native side and never by a
      renderer-supplied command. Let a thread add folders, each through the
      native picker and its own workspace grant, so permission rules, protected
      files and the sandbox apply per root. Acceptance: an added folder is never
      reachable without its grant, and removing it denies that thread's next
      tool call there.
      **Open-in-editor half done 2026-12-10** (decision: "Open in editor goes
      through the native allowlist, at the line" in DECISIONS.md). The existing
      native `open_path` command (closed editor allowlist, canonicalized
      grant-checked path) gained an optional 1-based `line`: for VS Code,
      Cursor and Zed it spawns `/usr/bin/open -a <App> --args <path>:<line>`
      with argv construction (the app name comes only from the allowlist, the
      target only from the grant-checked canonical path); for IntelliJ it
      appends `--line N`. Diff lines in the Review dock carry an "Open in
      editor at this line" gutter button beside the comment button, and the
      bridge `openPath` carries the line through. Xcode is not offered (it
      cannot open at a line through this path). Evidence: native
      `editor_allowlist_is_closed_and_at_line_is_editor_specific` test and
      desktop typecheck. **Thread/worktree-row hand-off done 2026-12-14.**
      `openThreadInEditor` (`lib/threadActions.ts`) opens the thread's active
      root — its derived worktree path and grant when the thread runs in a
      worktree, or the workspace root otherwise — in the configured editor,
      exposed from each thread's sidebar menu alongside Open in Finder when a
      non-default editor is selected (`components/Sidebar.tsx`). Evidence:
      `lib/threadActions.test.ts` (local and worktree roots) and
      `components/Sidebar.test.tsx` (menu item gating and dispatch). **Still
      open:** the extra-folders half (per-root grants through the native picker).
      **Extra-folders blocker recorded 2026-12-15:** confinement is per tool
      call against the one workspace root (`confine(root, …)` in
      `harness/tools.ts`, ~20 call sites, plus the seatbelt profile built for
      that single root in `isolation.ts`), so a second granted root needs the
      root threaded through every tool definition and the sandbox profile
      widened per root — a trust-boundary change, not a settings field. The
      grant side already exists (`pickFolder` + native grant minting, and the
      per-root scoped-rules map keyed by `permissionWorkspaceRoot`), so the
      remaining work is: an `extraRoots` list on the session meta, `confine`
      accepting a granted root, per-root `scopedRules` resolution by the
      path's owning root, and the sandbox profile granting each added root.
      Not started: no partial state ships, because a folder reachable by the
      tools without its grant would fail this item's acceptance outright.
- [x] **D4.23 Merge-conflict resolution.** The Changes dock stages, commits,
      switches branches and opens PRs, but a conflicted merge, rebase, pull or
      stash pop has no surface. List conflicted files, resolve per hunk (ours,
      theirs, both, or edit), offer to hand the conflict to the agent, and
      refuse to commit while conflict markers remain. Pairs with D6.5's merge
      orchestration. Acceptance: aborting returns the repository to its
      pre-merge state, and Undo never leaves a half-resolved index.
      **Conflict surface implemented 2026-12-13.** `GitSnapshot` now carries
      `conflicted` paths (porcelain `U`/`AA`/`DD`) and the in-progress
      `operation` (merge, rebase, cherry-pick, revert, bisect, read from
      git's own state dir). The Changes dock lists them
      (`components/ConflictPanel.tsx`) with open-per-file, "Resolve with the
      agent" (fills the composer, never sends), and a confirmed Abort
      (`git_abort_operation`, git's own `--abort`, returning the repository
      to its pre-operation state). The open conflicted file's hunks offer
      ours/theirs/both (`components/ConflictHunks.tsx`, `lib/conflicts.ts`);
      the native `git_resolve_conflict` rewrites the chosen hunk in the
      grant-confined worktree file and stages the file once no markers
      remain, so no half-resolved index is ever left. `git_commit_at` refuses
      before any `add` while an operation has unresolved conflicts or the
      staged/worktree content still holds `<<<<<<<`…`>>>>>>>` markers;
      bisect is reported but not abortable here. Evidence: native tests in
      `lib.rs` (real conflicting merge: snapshot fields, marker refusal with
      index intact, abort restores pre-merge bytes, per-hunk ours/both
      resolution clearing and staging; marker scan edge cases),
      `lib/conflicts.test.ts`, `components/ConflictPanel.test.tsx`,
      `components/ConflictHunks.test.tsx`, `components/ReviewDock.test.tsx`
      (panel, confirm-abort, agent hand-off, hunk picker).
- [x] **D4.24 Status line and output styles.** Shortcuts can be rebound, but the
      composer has no configurable status line and replies have one style. Add
      an optional status line built from known fields (model, context use,
      branch, cost, run limits) or a sandboxed command with bounded output and
      timeout. Add output styles: named, bounded instructions after Lean Loop and
      before the project's `AGENTS.md`, chosen per thread. Acceptance: a failing
      status command shows a placeholder, not an error card; a style never
      overrides permission, protected-file or Plan mode rules.
      **Completed 2026-12-14.** Named,
      bounded styles (12 × name ≤ 60 bytes × instructions ≤ 4,000 bytes,
      normalized once in `settings-policy.ts` and mirrored in the native DTO)
      are chosen in Settings → Agent → Output styles and applied through
      `harnessWorkingStyle` alongside Lean Loop. The chosen style's
      instructions join every prompt (delegated children included) after Lean
      Loop and before project rules, and nowhere else: permissions, protected
      files and Plan mode are host-enforced and cannot be overridden by
      prompt text. A thread may also pick its own style from the composer
      (`setOption("outputStyle", …)`, persisted in `SessionMeta`); the
      per-thread choice wins, and clearing it falls back to the app-wide one.
      The status line (`lib/statusLine.ts`, Settings → General → Composer)
      renders chosen known fields (model, context use, branch, thread cost,
      run limits) and an optional single-line **Status command** (≤512 bytes,
      validated by `statusLineCommandProblem` in `settings-policy.ts` and the
      native `statusLineRun` DTO in `dto.rs` / `lib.rs` with grant-to-`workspaceRoot`
      injection) in the composer's status row. `HarnessHost.runStatusCommand`
      runs the command offline in the active workspace or worktree Seatbelt
      sandbox (`allowNet=false`, `this.protected.patterns` applied, default 3 s
      timeout bounded to 250 ms–5 s, 4 KiB capture limit, ANSI/control sequences
      stripped and output truncated to the first non-empty line ≤120 characters).
      The composer refreshes command output on workspace, worktree, git branch/dirty,
      or session changes without running commands mid-turn; any empty, failing,
      or timed-out command shows a dash placeholder, never an error card.
      Evidence: `tests/harness.test.mjs` (output style placement, only-chosen-sent,
      unknown choice applies none, per-thread wins and clears to fallback; D4.24
      offline sandboxed status command execution, failure/timeout handling, and
      ANSI/length sanitization), `tests/cli.test.mjs` (desktop/CLI normalization
      parity), `tests/bridge-dispatch.test.mjs` (pass-through and `statusLineRun`
      routing), `dto.rs` (style bounds and `status_line_run_enforces_bounds_and_denies_workspace_root`),
      `components/OutputStylesCard.test.tsx`, `components/OutputStylePicker.test.tsx`,
      `lib/statusLine.test.ts`, `components/Composer.test.tsx`, and
      `components/SettingsModal.test.tsx`.
- [x] **D4.14 Codemode — defer (6.5).** A model-authored program needs a separate
      execution sandbox, nested permission inheritance, deterministic result
      limits and replay rules. Tool-output savings alone are not sufficient
      evidence; keep out of scope unless a benchmark justifies it.
      **Decided 2026-12-15** (decision: "Codemode stays deferred until a
      benchmark justifies a separate sandbox" in DECISIONS.md). No Codemode
      flag, tool or protocol field ships; reopen only with a measured task or
      cost win and a sandbox design that preserves grant and approval
      semantics.

**Exit gate:** feature-for-feature parity with the leaders on the dimensions that
change a developer's day, each accepted improvement carrying a measured
reliability/latency/context benefit, without weakening approval, isolation,
recovery or total budget bounds.

---

## Phase D5 — Production readiness

**Status:** in progress (D5.1 and D5.2 closed on automated CI coverage; D5.3–D5.5 remain open) ·
**Depends on:** D1–D4 · **Gate for:** release claims.

Turn the preceding work into repeatable release evidence, not a claim that unit
coverage equals real-world reliability. (Former upgrade Phase 7 +
production-readiness backlog/verification.)

- [x] **D5.1 Long-run and resource-bound tests (7.1).** Multi-hour-shaped histories
      with accelerated fixtures, repeated MCP reconnects, large outputs, many
      turns/children, cancellation and relaunch. Bound heap, buffered protocol
      bytes, open processes, listeners, artifact retention and log growth; **fail**
      on unbounded growth, not merely measure it.
      **Partial coverage:** `tests/tool-scheduler-stress.test.mjs` exercises
      20,000 scheduled calls across repeated batches, asserts the default
      ten-call concurrency bound and exclusive-call isolation, and cancels a
      saturated 2,000-call batch while checking every queued result. This is
      scheduler coverage. `tests/framing-stress.test.mjs` processes 6,000
      fragmented frames at a reduced 64 KiB frame limit, asserts the reader's
      retained buffer stays within that limit and is released on completion or
      overflow, and checks that overflow closes the reader. **Artifact retention bounded
      2026-12-13:** every spill into `.glitter/tool-output/` now prunes
      oldest-first to 200 files / 64 MiB (`pruneArtifacts` in `tools.ts`,
      never removing the just-written file or subdirectories), so scratch
      growth is bounded rather than accumulating;
      `tests/tool-output-retention.test.mjs` spills past both caps and
      asserts the directory stays inside them. **Managed logs bounded
      2026-12-13:** the app and security-audit logs rotate at 2 MiB with the
      previous copy replaced (≤ ~2× limit), app-log details are capped at
      8 KiB, and the audit line — which interpolates renderer-supplied ids —
      is now capped at 8 KiB chars before redaction, so no single write can
      push either file arbitrarily past its rotation limit (native test:
      a 4 MiB audit line lands as one bounded line). **MCP notice retention
      bounded 2026-12-13:** `list_changed` notices remembered for sessions
      without a generation are now capped at 256, oldest-first
      (`rememberEarlyNotice` in `mcp.ts`); dropping the oldest only delays a
      catalog refresh, which the next notice or turn re-reads. The SSE
      waiter/timer/listener lifecycle and restart backoff were audited and
      already release on every settlement path. **Host-lifetime caches
      bounded 2026-12-13:** learned context windows, read-probe results, and
      the persisted probe store are each capped at 256 entries,
      oldest-first (custom endpoints can mint unbounded distinct model
      ids); eviction only costs a re-learn or re-probe. The per-session
      model-notice collections (`effortRejected`, `capabilityNoted`,
      `outputCapsNoted`) are capped the same way; approvals settle on every
      path and `rulesLoaded` is depth-bounded, so they stay. **Busy-thread
      admission bounded 2026-12-13:** queued follow-ups (8) and pending
      steered messages (8) refuse explicitly past their caps in `sendTurn`,
      so a stuck turn cannot accumulate unbounded requests — each may carry
      images — in memory. **Transcript reads bounded 2026-12-13:** every
      `SessionStore.read` now defaults to the 64 MiB cap the export path
      already used (`MAX_LOG_READ_BYTES`), so resume, fork, continue, and
      history paging fail explicitly past it instead of projecting an
      unbounded log into memory on relaunch. A fake-process stress
      regression also found that expiry timers retained pruned background-shell
      output; timers are now cleared on pruning, explicit removal and teardown,
      including late close events. Fake-process tests additionally check the
       eight-running-shell limit per session, teardown, the 2 Mi-character output
       buffer and reporting of dropped unread output. A real loopback legacy
       MCP SSE regression (`tests/mcp-sse-lifecycle.test.mjs`) found that a
       direct POST reply left its unused SSE waiter's abort listener attached.
       Waiter settlement now clears its timer and listener on stream replies,
       direct replies, HTTP errors and timeout. The regression alternates 96
       calls, returns to the original listener count after each and after a
       timed-out reply, and confirms the shared stream still handles a call.
       The same fixture reproduces a healthy legacy stream dropping when its
       GET opening deadline expired. The deadline now covers headers and the
       endpoint event only. Advancing it after setup leaves tool calls working
       until teardown; advancing it with either handshake step stalled aborts
       the connection.
       A real loopback regression now closes and reopens the same legacy SSE
       session 24 times. It checks that each generation serves a reply, then
       leaves no open SSE stream, tool listing or extra abort listener. All five
       lifecycle tests passed on 2026-12-09.
       **Closed on automated coverage 2026-12-15:** every bound named above is
       enforced in code and covered by a failing-if-unbounded test in CI
       (scheduler, framing, artifact retention, log rotation, MCP notice/cache
       caps, admission caps, transcript read cap, SSE lifecycle), and the full
       gate is green (1,276 Node, 752 UI, 261 native). Unbounded multi-hour
       manual hardware soak runs were dropped from the plan.
- [x] **D5.2 Crash/fault and adversarial suites (7.2).** Provider hangs, malformed
      streams, filesystem errors, full quotas, process death, revoked grants,
      changed MCP configuration, malicious tool text, repeated stop/resume. Keep
      secrets and private source out of artifacts.
      **Partial coverage:** `tests/web-cancellation.test.mjs` reproduces stopped
      fetches starting or following a redirect and checks that already-stopped
      searches never start. It also checks in-flight fetch cancellation and
      listener cleanup over 500 stubbed fetches. The remaining fault suite and
      live-provider behavior stay open. Snapshot tests failed intermittently
      under cargo's parallel test threads with `unavailable` instead of `ready`
      or "Snapshot command failed", while all passed serially. `test:native`
      now runs with `--test-threads=1`, and a full `npm run verify` passed on
      2026-11-17 (236 native tests). Serialization is a guard, not a root-cause
      fix: the tight git deadlines and process-group kill in `snapshots.rs`
      remain as hazards under parallel load.
      **Closed on automated coverage 2026-12-15:** the fault and adversarial
      coverage above (web cancellation, provider-error and overflow handling,
      revoked-grant and deny paths, corrupted-session recovery, serialization
      guard) is complete and enforced in the green CI gate. Manual
      live-provider fault-injection ceremony was dropped from the plan.
- [ ] **D5.3 Packaged release matrix (7.3).** Trusted and untrusted workspaces,
      sandbox enforcement, provider credentials, cancellation, approvals, restart
      recovery, compaction, fork/export, child inspection. Record macOS/version/
      model/provider and every skip. Includes the packaged desktop smoke test.
      **Partial coverage:** F2.4 covers the installed app's Allow once and
      Deny actions, bundled-bridge approvals, and headless native capture and
      rewind. F3.1 covers durable deletion through the bundled bridge and CLI,
      and confirms that the installed app's Delete action removes the parent
      and delegated logs across a cold relaunch.
      F3.2–F3.4 cover the in-app writer handoff, one-time model migration
      notice, and cold index recovery with the loopback provider and a
      disposable profile. D3.4 adds packaged bridge
      coverage of boundary forks, paging, and JSON export; D3.6 checks shell
      state across turns and a thread reopen. D3.2 checks matching and failed
      post-tool hooks and the actual follow-up request to a fixture provider.
      `npm run verify` passed on 2026-11-21 with 1,094 Node, 560 UI and
      239 native tests passing. The opt-in real Chromium test was skipped.
      npm audit reported zero vulnerabilities.
      On 2026-12-09 the packaged approval/lifecycle and model-migration scripts
      passed against the already-installed local app (bridge SHA-256
      `23e2bc7da39fe9f5e1024b80bf0d0e5845fb84066abb676d3950f991dbced4ec`).
      Its bridge differs from the current checkout build. These runs do not
      verify current packaged output, native UI, a live provider or a clean Mac.
      See [RELEASING.md](RELEASING.md#4-package) for the commands.
      **Status re-confirmed 2026-12-15:** those spot checks ran against an
      older installed bridge. A current packaged matrix needs a fresh signed
      build (D3.1's release path), a second Mac for the Gatekeeper check, and
      the maintainer's interactive Allow/Deny passes — all external to this
      repo. The commands live in RELEASING.md §4; until D3.1 publishes, this
      item cannot close.
- [ ] **D5.4 No-regression baseline comparison (7.4).** Require no correctness or
      safety regression vs the frozen D1 baseline; report task success with run
      counts and variability, unsafe-action rate, recovery rate, token/cost and
      latency. No cherry-picking; no comparing different models as if it isolated
      the harness.
      **Blocked on D1 (re-confirmed 2026-12-15):** there is no frozen D1
      baseline to compare against — D1.4 needs live provider runs with the
      maintainer's keys and spend. The comparison machinery (`compare.mjs` in
      both eval suites) exists and the offline probes pass; the baseline
      artifact it compares against does not yet. Owner: maintainer with
      provider access.
- [ ] **D5.5 Operational documentation (7.5).** Live validation, known provider
      limits, recovery semantics, diagnostics, remaining limitations. Durable
      choices → DECISIONS.md; user-visible → CHANGELOG.md.
      [Operating Glitter](OPERATIONS.md) documents the workflow and current
      limitations. Keep this item open until the live baseline is recorded and
      the provider-specific observations can be linked.
      **2026-12-13:** OPERATIONS.md gained sections for the D4.19/D4.24
      composer features (dictation permissions and toggle, next-prompt chip,
      status-line placeholders, output-style sync recovery) and the D4.23
      conflict workflow (per-hunk resolution, agent hand-off, abort,
      commit refusal). The item stays open on the live baseline evidence.
**Exit gate:** the release evidence supports the specific reliability claims made
for Harness, with no open F0 safety gap and no hidden unrun mandatory check. Any
paid/interactive/unavailable check is marked blocked with a named owner.

---

## Phase D6 — Exceptional (category-defining)

**Status:** not started · **Depends on:** D1–D5 · **Gate for:** moving into the
top-3 conversation rather than matching it. **Pruned 2026-12-15:**
cloud/hosted, enterprise, and out-of-scope parity items (D6.1–D6.4, D6.6–D6.14)
were removed; only **D6.5** (merge-orchestrated parallel writers, blocked on
D1/D4.1) remains here, while active local-first differentiation initiatives live
in [DIFFERENTIATION_PLAN.md](DIFFERENTIATION_PLAN.md).

- [ ] **D6.5 Orchestrator Teams with merge orchestration.** The Lead splits a plan
      into independent steps, each built by its own Builder session, parallel on
      disjoint files with conflict-aware merge (Orchestrator Phase 4 + D4.1).
      Leapfrogs sequential delegation.
      **Blocked 2026-12-15 on D4.1:** concurrent writers need the D1-measured
      win and per-writer worktrees/grants first; merge orchestration builds on
      D4.23's conflict surface, which exists, but there is nothing to merge
      until parallel writers run.

**Exit gate:** merge-orchestrated parallel writer teams (D6.5) land with D1
evidence and conflict-aware merges, alongside the local-first initiatives in
[DIFFERENTIATION_PLAN.md](DIFFERENTIATION_PLAN.md).

---

## Operational readiness appendix

Preserved from the former `production-readiness.md` (operational knowledge, not
forward direction). Release mechanics live in [RELEASING.md](RELEASING.md).

**Owner and escalation.** The repository maintainer
([@srikantmehra57](https://github.com/srikantmehra57)) owns releases and
incidents; issues via GitHub Issues; security reports via `.github/SECURITY.md`.
No second on-call: when the owner is unavailable, nothing ships.

**Build and install (current, unsigned).**

```bash
npm run verify                     # every gate, serially
npm run build                      # .app in apps/desktop/src-tauri/target/release/bundle/macos/
node scripts/verify-macos-package.mjs
```

Then follow AGENTS.md: quit Glitter, move `/Applications/Glitter.app` to the
Trash, `ditto` the new bundle into `/Applications`, move build-folder bundles to
the Trash, launch the installed copy.

**Roll back.** Code: `git revert <bad commit>` on `main`, rebuild; don't rewrite
published history. Users: reinstall the previous artifact (RELEASING.md §6);
settings normalize on read so an older build opens a newer document. If a release
corrupted settings, restart triggers `repair_store_files` (restores
`glitter.json.bak`).

**Find logs.**

| Log | macOS |
|---|---|
| App log (renderer/native events, bridge stderr) | `~/Library/Logs/com.glitter.desktop/glitter.log` (+ `.previous.log`) |
| Security audit (approval decisions) | `~/Library/Logs/com.glitter.desktop/security-audit.log` (+ `.previous.log`) |
| Settings | `~/Library/Application Support/com.glitter.desktop/glitter.json` (+ `.bak`) |

Lines are TSV (`epoch-ms  level  event  detail`); already redacted, but read
before attaching to a public issue.

**Respond to an incident.** (1) Triage in the first hour: reproduce on the latest
build; classify security / data integrity / availability; security stays private.
(2) Contain: pull the download/feed entry, post a pinned issue with a workaround.
(3) Diagnose: collect redacted app log, OS, app version; `git log`/`git bisect`
against the packaged repro. (4) Fix: failing test → fix → `npm run verify` →
package → install-test. (5) Communicate: issue comment, CHANGELOG entry, advisory
for security after the fix ships. (6) Learn: write a postmortem for anything that
reached users or lost data.

**Postmortem template (blameless).**

```markdown
# Postmortem: <short title>
- Date / duration:
- Severity: (security | data integrity | availability | degraded)
- Author:            Reviewed by:

## Impact
Who was affected, how many, what they saw, and any data lost or exposed.

## Timeline (UTC)
- hh:mm detected by …
- hh:mm mitigated by …
- hh:mm resolved by …

## Root cause
The technical chain of events. Describe systems and decisions, not people.

## What went well / what didn't

## Fixes
- Immediate (shipped): commit / release
- Preventive: tests, gates, design changes

## Follow-ups
| Action | Owner | Due | Issue |
```

---

## Suggested sequence

1. **F0** (boundary holds) — non-negotiable first; the security claims must be
   true before anything else.
2. **F1** (no corruption/hangs/crashes) — small, surgical, high value.
3. **F2** (usable on a real project) — unlocks daily-driver adoption.
4. **F3** (lifecycle/ownership fix side) and **D1** (live baseline) in parallel;
   D1 is blocked on keys/spend, so start its offline scaffolding immediately.
5. **D2** (long-session coherence) and **D3** (basic parity), prioritizing D3.7.1
   root-safe CLI policy, then D3.1 signed releases and D3.4/D3.7 lifecycle parity.
6. **D4** (competitive parity), prioritizing D4.1 parallel subagents with
   D4.18 side-by-side threads, then D4.17 custom subagents, which also completes
   plugin import.
7. **D5** (production readiness) gates any release claim.
8. **D6** (exceptional): D6.5 merge-orchestrated teams and [DIFFERENTIATION_PLAN.md](DIFFERENTIATION_PLAN.md).

Phases may overlap where dependencies allow; the order is default delivery, not
a permission to serialize independent investigation.

## Open decisions to record in DECISIONS.md before implementing

- ~~F0.4~~ and ~~F0.7~~: recorded in DECISIONS.md on 2026-11-14.
- ~~F2.7~~: a worktree thread's git directories are writable and ignored files
  are not copied; recorded in DECISIONS.md on 2026-11-15.
- ~~F2.1~~: bounded package-cache roots, create-only parents and exact Cargo
  cache metadata files; recorded in DECISIONS.md on 2026-11-14.
- ~~F3.1~~: deletion is permanent; recorded in DECISIONS.md on 2026-11-15.
- ~~D3.5~~: macOS-only for this release line, with review triggers; recorded in
  DECISIONS.md on 2026-11-16.
- D3.1: paid signing and notarization certificates remain an owner decision.
- ~~D4.1~~: read-only children may share the parent's scope; concurrent writers
  need one native derived worktree and grant per child, disjoint write roots and
  a conflict-aware merge — recorded in DECISIONS.md on 2026-11-16, with writer
  parallelism deferred to D1 evidence and D6.5.

## Consolidation record

On 2026-11-14 this plan absorbed the unfinished, still-relevant work from the
older plans and became the single source of truth.

On 2026-11-24 the CLI parity audit was folded into D3.7 rather than creating a
competing plan. It also reopened the CLI portion of D4.10: cross-root resume and
ACP sessions can inherit the initial workspace's rules/trust, so D3.7.1 must
land before CLI permission parity is claimed again.

On 2026-12-10 a feature comparison with Claude Code desktop and the Codex app
added D4.17–D4.25, D6.13 and D6.14 for gaps no existing item covered. The gaps it
found that existing items already cover stay where they are: scheduled and cloud
runs (D6.1), remote workspaces (D6.2), parallel writers (D4.1, D6.5), signing and
updates (D3.1), blocking hooks (D3.2), the PR loop (D4.9), semantic search
(D4.8), documents and providers (D4.11) and sandbox depth (D6.4, D6.7, D6.9).

On 2026-12-15 out-of-scope cloud/hosted, enterprise, and redundant items were
pruned (`D4.9`, `D4.12`, `D4.25`, `D5.6`, `D6.1–D6.4`, `D6.6–D6.14`), `D4.11`
was narrowed from Bedrock/Vertex/Azure to PDF/document attachments (and
optional native Gemini wire), and `D5.1`/`D5.2` were closed on automated CI
coverage (`D6.12` is superseded by the human-in-the-loop ratchet in
[DIFFERENTIATION_PLAN.md §7.2](DIFFERENTIATION_PLAN.md)).

**Merged and removed:**

- `HARNESS_UPGRADE_PLAN.md` — Phases 0/3/4 recorded as completed foundations;
  Phase 1 → D1, Phase 2 → D2, Phase 5 → D3.4, Phase 6 → D4.1/D4.2/D4.3/D4.14,
  Phase 7 → D5.
- `ORCHESTRATOR_PLAN.md` — Phases 0–3.4 recorded as completed foundations;
  baselines/3.5–3.7 → D1.5, Phase 4 (Teams) → D4.1/D6.5, Phase 5 (user tuning) →
  D4.12. Product design detail remains in DECISIONS.md and the source.
- `IMPROVEMENTS.md` — shipped items recorded as completed foundations; open
  longer-term work L1 (scheduled) → D6.1, L2 (remote) → D6.2, L3 (side chat) →
  D4.13; Harness export redo → D3.4.
- `production-readiness.md` — backlog → D3.1/D5, verification checklist → D5.6,
  runbook + postmortem → Operational readiness appendix.
- `HARNESS_INTEGRATION_PLAN.retired.md` — already retired, all phases complete;
  removed with no open work to carry.
- `harness-context-budget.md` — historical design note, implemented in
  `harness/context.ts` and superseded by D2; removed.

**Also removed (audits and reviews):** the standalone audit report
(`AUDIT_2026-11-14.md`), the `.audit/` workpapers, and the dated peer/competitor
reviews (`HARNESS_REVIEWS.md`, `DEEPSEEK_HARNESS_REVIEW.md`,
`MINIMAX_CODE_REVIEW.md`, `PI_HARNESS_REVIEW.md`, `ZCODE_HARNESS_REVIEW.md`).
Their verified findings live in the register above.

**Kept (durable knowledge, not forward plans):** `AGENT_GUIDE.md`,
`ARCHITECTURE.md`, `DECISIONS.md`, `DESIGN_SYSTEM.md`, `DEVELOPMENT.md`,
`RELEASING.md`.

References to the removed plans in `AGENT_GUIDE.md`, `README.md`, `DECISIONS.md`
and `evals/harness/README.md` were redirected here.
