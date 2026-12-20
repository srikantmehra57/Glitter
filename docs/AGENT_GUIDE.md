# Agent guide

This guide is for AI coding agents and the engineers working with them. Read it
before changing anything. [ARCHITECTURE.md](ARCHITECTURE.md) has the full system
picture, [DEVELOPMENT.md](DEVELOPMENT.md) the commands, and
[DECISIONS.md](DECISIONS.md) the reasoning behind the current design.

## What this is

Glitter is an independent, MIT-licensed desktop app for coding agents. It
began as Muse Code Desktop, a GUI for Meta's `muse` coding-agent CLI. Users
open a workspace folder, chat with the built-in agent in threads, approve or
deny its tool calls, set the model and reasoning effort, and review the changes.

**Naming.** The product is Glitter and its built-in agent is Harness. Builds
before the rename used the bundle id `com.musecode.desktop`; `legacy.rs`
carries their data over (see "The product is called Glitter" in
[DECISIONS.md](DECISIONS.md)).

**Direction.** Harness (`packages/glitter-harness/src/harness`) calls model
providers with the user's own credentials and runs its own tool loop. Glitter no longer
starts Muse or ACP agent CLIs; their existing histories stay in those CLIs'
storage. See "Harness is the only agent runtime" in [DECISIONS.md](DECISIONS.md). The next milestones
are signed releases, live end-to-end coverage, and splitting the two largest
files (see the README's known limitations).

## Where things live

| You need to change… | Look in |
|---|---|
| A UI surface | `apps/desktop/src/components/<Surface>.tsx` (+ `styles.css` / `settings.css`) |
| App state or an action | `apps/desktop/src/lib/store.ts` (one Zustand store, `useAppStore`) |
| A call from the UI to native code or the agent | `apps/desktop/src/lib/bridge.ts` |
| Domain types, default settings | `apps/desktop/src/lib/types.ts` |
| Pure logic (formatting, parsing, diffing, effort tiers) | `apps/desktop/src/lib/*.ts` |
| A command shared by slash, the palette and shortcuts | `apps/desktop/src/lib/commands.ts` (`runBuiltinCommand`, `openPicker`), names in `lib/composerText.ts` |
| Thread-menu support actions | `apps/desktop/src/lib/threadActions.ts`, `lib/store.ts` (unread and trajectory state), `UsageView.tsx`, native `support_paths` / `open_config_file` in `logging.rs` |
| Theme, typography and display preferences | `lib/fonts.ts` (installed faces), `lib/theme.ts` (`resolveTheme`), `applyTheme` in `store.ts`, `lib/zoom.ts` (native scaling), `lib/presence.ts` (`motionReduced`), the token blocks in `styles.css`, native `set_window_appearance` in `lib.rs` and the window in `tauri.conf.json` |
| A keyboard shortcut | an entry in `lib/shortcuts.ts` and its action in `runShortcut` (`App.tsx`); add a native menu item in `lib.rs` only if it needs one |
| Browser-preview mock data | `apps/desktop/src/lib/mock.ts` + `mockBridge` in `bridge.ts` |
| A native command, files, dialogs | `apps/desktop/src-tauri/src/lib.rs`; app and security logs, redaction and diagnostics in `logging.rs`; the settings document's atomic writes and repair in `store.rs`; git commands and the hardened git runner in `git.rs`; workspace grants (mint, persist, verify, revoke, `pick_folder`) in `grants.rs`; the bridge process, its environment and the `bridge_request` path in `bridge.rs` |
| Per-turn file snapshots, retention, Undo and Reapply, and per-tool step rewind | `apps/desktop/src-tauri/src/snapshots.rs` (`capture_step` / `rewind_to_step`, step records finalized with the turn); the private `snapshotBarrier`/`snapshotBarrierAck` handshake carries the tool item id from `harness/host.ts` through bridge `index.ts` to native `bridge.rs`, and `snapshot_window`/the native mutation journal keep capture outside the Git write lock; `rewindSnapshotStep` in `lib/bridge.ts`, `rewindToStep` in `lib/slices/threads.ts` and the "Rewind files to here" action in `AgentTimeline.tsx` |
| Per-thread worktrees and their derived grants | `apps/desktop/src-tauri/src/worktrees.rs`, `git_worktree_*` in `git.rs`, `threadScope` / `activeWorkspace` in `store.ts` |
| The Files view and read-only viewer | `FilesPanel.tsx`, `lib/fileTree.ts`, native `read_workspace_file` in `lib.rs` |
| Branches, commits, push, history and pull requests | `BranchMenu.tsx`, `CommitDialog.tsx`, `GitGraphPanel.tsx`, `ReviewDock.tsx`, native `git_branches` / `git_switch` / `git_commit` / `git_push` / `git_graph` / `git_pull_request` in `git.rs` |
| Diff line comments | `lib/lineComments.ts`, `DiffLines.tsx`, `sendLineComments` in `lib/slices/git.ts` |
| The terminal pane | `TerminalPane.tsx`, native `terminal.rs` and `terminal_*` commands in `lib.rs` |
| Per-thread browser control | `BrowserPane.tsx`, `lib/browser.ts`, `browser-types.ts` (state/frame events carry `sessionId`) and `browser.ts` in the bridge; the Harness `browser` extension builds its tool per turn (`definition(root, sessionId)`) and `BrowserManager` keys pages with `browserViewKey`. `browserOpen` / `browserControl` / `browserClose` in `index.ts`, `dto.rs` (optional session) and `BRIDGE_METHODS`; native authorization requires the session to be bound to the named grant. The app ignores another thread's events, and opening the panel queries state without launching. Decision: "Each thread has its own browser page" in `DECISIONS.md` |
| Review scopes and their grant-scoped reads | `ReviewDock.tsx`, `lib/diff.ts`, native `git_review` in `git.rs` (+ `snapshots.rs` for Last turn) |
| Validation for a bridge method | `apps/desktop/src-tauri/src/dto.rs` + `BRIDGE_METHODS` in `bridge.rs` |
| Executable trust | `apps/desktop/src-tauri/src/exec.rs` |
| Keychain | `apps/desktop/src-tauri/src/credentials.rs` |
| ChatGPT plan sign-in and inference | `packages/glitter-harness/src/harness/chatgpt-auth.ts` handles loopback OAuth, account switching and token renewal. `chatGptNative` in bridge `index.ts` and native `bridge.rs` handles browser opening and Keychain persistence. `chatgpt` is the Responses provider in `harness/providers.ts`, `host.ts` and `wire.ts`. The renderer receives account summaries through `bridge.ts` and `store.ts`, and the account card is in `ChatGptPlan.tsx`. |
| Carrying a Muse Code install over (data, logs, keychain, old worktrees) | `apps/desktop/src-tauri/src/legacy.rs`, `legacy_worktree_store` in `git.rs` |
| Native permissions granted to the webview | `apps/desktop/src-tauri/capabilities/default.json` |
| The built-in harness agent | `packages/glitter-harness/src/harness/` (providers, wire, tools, registry, store, host) |
| Harness request budgets and compaction | `harness/context.ts` (`fitRequest`, the history fitter and the cheap trim: `clipRecency` shortens older output in cache-stable steps, `recoveryHint` names how to re-read a shortened page or saved artifact, and re-derivable results give up bytes before evidence), `streamAuxiliaryChat` / `attemptModelCalls` in `harness/model-caller.ts`, `harness/compaction.ts` (budgeted summary request, the kept categories — approvals, open questions, artifact paths — and `summaryCharLimit`), `compactLive` / `compactSession` in `harness/context-engine.ts` and `runStageLoop` in `host.ts`, the append-only projection and the versioned `compaction` record (`COMPACTION_RECORD_VERSION`) in `harness/store.ts`, `compactThread` in `lib/slices/threads.ts`, and the composer context card / `/compact` |
| Harness web tools: `web_fetch`, keyed `web_search`, untrusted page text | `packages/glitter-harness/src/harness/web.ts` (`webUrl`, `isPrivateOrLocalHost` and `isPrivateOrLocalAddress` refuse loopback, private, link-local and DNS-rebound targets), registered as `webExtension` in `harness/host.ts`; the app side is `SEARCH_PROVIDERS` in `lib/providers.ts` and the Web search card in `ProvidersPanel.tsx`, with `SEARCH_PROVIDER_IDS` in `credentials.rs` fixing each key to its own provider |
| Harness background shells | `packages/glitter-harness/src/harness/shells.ts` (`startShell`, `readShell`, `killShell`, `stopSessionShells`, `stopAllShells`; the watchdog process that kills their process groups if the agent is killed outright; exited shells are pruned), the `bash_output` and `kill_shell` tools in `harness/tools.ts`, and teardown in `harness/host.ts`. The foreground shell tool ends on process exit, not pipe close (`shellTool`), and `terminateTree` in `isolation.ts` also signals descendants outside the process group |
| Persistent shell state | `ShellState` in `harness/tools.ts` (allowlisted `SHELL_ENV`, the `EXIT`-trap marker, and `validCwd`), created per live session by `shellState` in `harness/host.ts` and passed through `executeTool`; `spawnShell` reapplies the directory and `extraEnv`. Foreground calls update it; background shells start from it. Decision: "A thread's shell keeps its directory and toolchain environment" in `DECISIONS.md` |
| Writable package-manager caches (shell and stdio MCP) | `packageCacheRules` in `packages/glitter-harness/src/isolation.ts`: cache subdirectories, exact Cargo lock/bookkeeping files and create-only parent directories; never resolve cache symlinks into new grants. Policy: "Package managers share bounded writable caches" in `DECISIONS.md`; real npm/Cargo/MCP fixtures in `tests/sandbox-integration.test.mjs` |
| File tools and search: read, edit, write, `grep`, `codebase_search`, `list_files` | `harness/tools.ts` (`decodeText`/`loadEditable` refuse binary, non-UTF-8 and over-8 MB files, `matchEndings` for CRLF, `writeConfined` for `O_NOFOLLOW` symlink-safe writes, the `grep` search worker with its deadline), `harness/ignore.ts` (`.gitignore` for the search tools), `harness/semantic.ts` (the local TF-IDF repository map behind `codebase_search`: built fresh from the same walk, nothing persisted, no provider called), and `htmlToText` in `harness/web.ts` (one linear pass; keep it that way) |
| Containing failures: unawaited saves, turn start and end, the end of a turn | `contained`, `saveFailed`, `guardTurn`, `abandonTurn` and the `finally` of `runTurn` in `harness/host.ts`; never leave a promise unhandled, because the agent process is shared by every thread |
| Harness permission rules: persistent `Tool(pattern)` allow and deny lists | `packages/glitter-harness/src/harness/permission/rules.ts` (`parseRule`, `compileRules`), the `rules` guard and merged grants in `harness/host.ts`, the `harnessRules` method in `index.ts` with native validation in `dto.rs`; the app side is `harnessRules` in `lib/types.ts`, `lib/permissionRules.ts` for native limits, serialized `applyHarnessRules` in `store.ts` (on save and before starting or continuing Harness work, reset on bridge exit) and `PermissionRulesCard.tsx` in Settings → Permissions. `workspaceHarnessRules` adds canonical-root lists selected by Rules for; scoped `harnessRules` calls carry a grant id resolved natively, and the native `permissionWorkspaceRoot` on start/resume makes worktree threads inherit their source workspace. `scopedRules` in the host follows the visible parent for delegation, never UI selection; the CLI reads the same lists and app-managed worktree layout, installing workspace rules per canonical root rather than globally. An allow rule is a grant and never lifts a risky ask, a block, Plan mode or Read only; a deny in either scope is a guard rechecked before execution in every mode. A path rule is deny-only and covers built-in edits, not shell commands |
| Permissions: Ask, Auto and Full access | `apps/desktop/src/lib/types.ts` (`APPROVAL_ORDER`) and `packages/glitter-harness/src/harness/permission/` (`classify.ts`, `danger.ts`, `grants.ts`, `policy.ts`, `guards.ts`); the approval keyboard shortcuts (⌘Y, ⇧⌘Y, ⌘⌫) are in `useDesktopShortcuts` in `App.tsx`, guarded by `lib/approvalShortcut.ts` (no key repeat, an allow waits for its card to be in view) |
| Run limits: steps per turn and delegated run, approval expiry, the retry budget | Settings → Permissions (`RunLimitsCard.tsx`), normalization in `lib/harnessLimits.ts`, state moves through `applyHarnessLimits` in `store.ts` next to the rules pipeline, native validation in `dto.rs`, enforced by `setLimits` in `harness/host.ts` (turn cap in `runTurn`, delegated cap at the `task` call site, approval TTL in `approvalTtlMs`); bounds mirrored in `lib/types.ts` and the CLI reads the same file |
| Post-tool user hooks | Settings → Permissions (`HooksCard.tsx`), normalization in `lib/harnessHooks.ts`, state moves through `applyHarnessHooks` in `store.ts` next to the rules pipeline, the `harnessHooks` verb in bridge `index.ts` with native validation in `dto.rs`, enforced by `setHooks` and `runUserHooks` in `harness/workspace-commands.ts` (a sandboxed offline command after a matching tool, reported as a notice, non-fatal); the CLI reads the same hooks. Decision: "User hooks run sandboxed after a tool, and never fail the turn" in `DECISIONS.md` |
| Post-edit diagnostics | Settings → Permissions (`DiagnosticsCard.tsx`), normalization in `lib/harnessDiagnostics.ts`, state moves through `applyHarnessDiagnostics` in `store.ts` next to the hooks pipeline, the `harnessDiagnostics` verb in bridge `index.ts` with native validation in `dto.rs`, enforced by `setDiagnostics` / `runDiagnostics` in `harness/workspace-commands.ts` (offline sandbox commands matched to the edited file's extension, bounded and non-fatal, appended to the tool result as labelled data); the CLI reads the same settings. Decision: "Diagnostics are opt-in commands matched to edited file extensions" in `DECISIONS.md` |
| Protected files: edits ask every time, the shell cannot write them | `harness/permission/protected.ts` (defaults, matcher, seatbelt rules), the ask in `policy.ts`, `buildSeatbeltProfile` in `isolation.ts`, `setPermissionRules` in `harness/host.ts`; the app side is `protectedPaths` in `lib/types.ts`, the mirrored defaults in `lib/permissionRules.ts`, `applyHarnessRules` in `store.ts`, `ProtectedPathsCard` in `PermissionRulesCard.tsx`, native validation in `dto.rs`. `.git` is refused by `gitControlGuard` in `guards.ts` |
| Durable cross-session memory (`memory_search`, `memory_save`, `memory_delete`) | `packages/glitter-harness/src/harness/memory.ts` (`MemoryStore` under `<harnessDir>/memory/` with atomic temp+`.bak` writes, `MAX_ENTRIES_PER_SCOPE = 100`, `MAX_MEMORY_PROMPT_CHARS = 4_000`, secret/credential rejection via `redaction.ts`, and `memoryExtension`); `memoryList`/`memorySave`/`memoryDelete` in `harness/host.ts`, `index.ts`, native `bridge.rs` (resolving `grantId` + `worktree_origin` + trust) & `dto.rs`, `store.ts`, preview mocks in `bridge.ts`, and `MemoryCard.tsx` in Settings → Threads |
| Built-in playbooks: the always-on working practice in every turn's stable prompt | `packages/glitter-harness/src/harness/playbooks.ts` (`PLAYBOOKS_PROMPT`, bounded by `PLAYBOOKS_MAX_CHARS`), registered in the `HarnessHost` constructor after `BUILTIN_EXTENSION` and before skills. Keep it short; depth goes in the bundled store skills. Decision: "Common working practice is built into the prompt, not loaded as skills" in `DECISIONS.md` |
| Harness skills: discovery, the catalog in the prompt, the `skill` tool, `/name` | `packages/glitter-harness/src/harness/skills.ts` (`discoverSkills` takes the workspace's trust: a workspace's own skills are read only when trusted); the app side is `supportsSkills` in `store.ts` and `ExtensionsView.tsx` |
| Workspace trust: whether a repository's own rules and skills reach the model | The decision is the native record in `apps/desktop/src-tauri/src/mcp_consent.rs` (`workspace_trust_set`, `inject`, which also lets a worktree follow its source workspace through `worktree_origin` in `git.rs`), set from the app by `setWorkspaceTrust` in `lib/bridge.ts` (`confirmTrust` and `untrustWorkspace` in `lib/slices/workspaces.ts`, `mirrorWorkspaceTrust` in `store.ts`, `TrustModal.tsx`). It arrives as `workspaceTrusted` on every session verb and is read per turn through `workspaceTrusted(live)` in `harness/host.ts` into `TurnContext`, which gates `AGENTS.md`/`CLAUDE.md` in `systemPrompt`, `nestedRules` (`harness/tool-runner.ts`) and the skills extension. The CLI starts untrusted; `--trust` (`cli/args.ts`, `cli.ts`) sets it |
| Harness MCP: config, transports, OAuth, all-or-nothing sync, deferred tools, resources and prompts, adding and removing servers | `packages/glitter-harness/src/harness/mcp.ts` (`readMcpConfig`, `addMcpServer`, `removeMcpServer`, `refreshServerTools` for stdio and HTTP `tools/list_changed`, `resources/list_changed` and `prompts/list_changed`, `connectLegacySse` for 2024-11-05 HTTP+SSE, `mcpToolResult`, `mcpResourceResult`, `mcpPromptResult`, `mcp_read_resource` and `mcp_get_prompt`) and `harness/mcp-oauth.ts` (`discoverOAuthMetadata`, `McpOAuthManager`, `refreshMcpOAuthToken`); `mcpConfig`, `addMcpServer`, `removeMcpServer`, `startMcpOAuth` and cross-turn `activatedTools` / `restoredActivatedTools` in `harness/host.ts`; native keychain OAuth tokens (`mcp-oauth-tokens`, `mcp_oauth_status`/`mcp_oauth_disconnect`, `mcpOAuthSave`/`mcpOAuthClear` interception) in `credentials.rs`/`bridge.rs` (also read by `cli/config.ts`); the app side is `harnessMcpConfig`, `mcpOAuthStatus` and `addHarnessMcpServer` / `removeHarnessMcpServer` / `startMcpOAuth` / `disconnectMcpOAuth` in `lib/slices/extensions.ts`, `lib/mcpConfig.ts` for parsing what the form collects, and the agent-aware MCP section in `ExtensionsView.tsx`. Native digest-bound startup review uses `reviewMcp` / `consentMcp` in `lib/bridge.ts` and `mcp_consent.rs`; redacted rows remain visible while startup is denied |
| The bundled extension store: curated skills, MCP servers and skill bundles, installed in one click with no CLI or network | `apps/desktop/src-tauri/src/catalog.rs` (the catalog, its writer and ownership markers) with `catalog_list` / `catalog_install` / `catalog_remove` in `extensions.rs`, the skill text in `apps/desktop/src-tauri/catalog/skills/`. Every `npx`/`uvx` launcher names an exact release (`pinned_package`; a test refuses an unpinned one) because MCP approval binds to the configuration text. The app side is `catalogEntries` + `installCatalogEntry` / `removeCatalogEntry` in `lib/slices/extensions.ts` and `ExtensionsStore.tsx` (Discover, which also lists sources' plugins) |
| Harness delegation: the `task` tool, child transcript inspection (`child_session_id`), the parallel read-only `explore` tool, artifact/evidence references, hidden child sessions, stamped depth and policy | `packages/glitter-harness/src/harness/delegation.ts` (`taskTool`, `exploreTool`, `delegate-readonly` profile); `runDelegate`, `childReferences`, `inspectChild`, `delegateParallel` and `readChildSession` in `harness/delegation-runner.ts`, the `delegating` slot registry in `harness/host.ts`; `maxParallelChildren` in `setLimits` (default four, reserved before storage). The parent call stays exclusive; children overlap inside it. `runTurn` keeps the stored profile and delegated cap after resume, and read-only children skip shell hooks and workspace output spills. Stop/close/shutdown drain admission and running children; the app side is `openChild` in `lib/slices/threads.ts` and the read-only branch in `AgentTimeline.tsx` |
| Harness Orchestrator (opt-in): settings, per-turn routing, staged Lead-guided execution, consults, Plan-mode review, route facts and handoff items | `packages/glitter-harness/src/harness/orchestrator/`: closed router assessments and handoffs, pure pre-route/policy functions, route records, capability probes, the bounded neutral transcript, the fixed stage prompts (`prompts.ts`, including the tool-less and read-enabled Lead plan variants), the Builder's `ask_lead` contract (`consult.ts`), the deterministic stuck signals (`stuck.ts`), the Plan-mode review/restore helpers (`plan-mode.ts`), the internal tuning contract (`tuning.ts`), the shared read-only tool set (`read.ts`) and the Scout contract (`scout.ts`); `runReadOnlyStage` (`harness/host.ts`) and `orchestratorReadProbe` (`harness/model-checks.ts`) back the scout/Lead-read stages; `orchestratorProbe` in `harness/model-checks.ts` runs a role's fixed check and caches it, and `resolveTurnRoute` / `runRouterCall` / `ensureRoleProbes` / `executionStage` (`harness/turn-router.ts`) decide each turn's route and role before it runs; `LeadGuidedTurn` (`harness/lead-guided-turn.ts`, one object per turn with a method per stage) runs the Lead plan, Builder build, consult, optional review/repair and takeover, with `runStageLoop` (`harness/host.ts`) for each tool stage and `leadTurn` / `auxiliaryCall` (`harness/lead-sessions.ts`, with the Lead and Builder sessions) for the off-history plan, consult and review calls; request images reach the Lead plan/read/review while the Builder works from the neutral plan and an attachment vision floor blocks text-only roles that would receive them; `store.ts` saves each route with its turn and the Lead and per-plan Builder role sessions; `resumeSession` replays routes and restores both role sessions; deterministic coverage in `tests/orchestrator.test.mjs`, `tests/harness-orchestrator.test.mjs` and `tests/bridge-dispatch.test.mjs`; the app starts a session with `orchestratorStart` (`lib/orchestrator.ts`) in `lib/slices/turns.ts`, keeps each `route` event in the Thread's per-turn map (`lib/bridge.ts`, `lib/types.ts`), and labels the live line, receipts and Usage calls through `lib/orchestrator.ts`; a live thread switches modes through `setOrchestrator` (`harness/host.ts`, with dispatch in `lib/bridge.ts` and native validation in `dto.rs`), which stashes the manual model and effort for the switch back; the composer's `ModelPicker` carries the switch, `GoalPicker.tsx` the goal and per-message shape, and `sendPrompt` forwards that shape as `forcedShape` through the native DTO to `TurnRequest.forcedShape`; settings render in `OrchestratorPanel.tsx` with normalization in `lib/settingsPersistence.ts`; native start validation in `dto.rs`; route metadata in the browser preview's usage fixtures (`lib/mock.ts`); product decision in `docs/DECISIONS.md`; remaining Orchestrator work in `docs/REMEDIATION_PLAN.md` |
| Orchestrator evaluation (opt-in): corpus with tune/holdout splits and vision/long-context fixtures, configs, cost-capped runner, pre-route matrix, report comparison with manual `scores.json` | `evals/orchestrator/README.md`, `corpus.mjs`, `checks.mjs`, `configs.mjs`, `pre-route.mjs`, `run.mjs`; `--validate`, `--list`, `--dry`, `--check-host` and `--pre-route` are free, while live runs need provider keys and `--yes`; deterministic corpus/check/policy coverage in `tests/eval-corpus.test.mjs` and `tests/orchestrator.test.mjs`; not part of `npm run verify` |
| Harness baseline evaluation (opt-in): synthetic coding fixtures, conformance observations and bounded/redacted live runs | `evals/harness/README.md`, `corpus.mjs`, `conformance.mjs`, `budget.mjs`, `core.mjs`, `probes.mjs` and `run.mjs`; `--probes` exercises both wire families with scripted streams and no provider; shared fixture setup and pricing use `evals/orchestrator/checks.mjs` and `configs.mjs`; deterministic coverage is in `tests/harness-eval.test.mjs`. Live runs need explicit model, environment credentials, price bounds and `--yes` |
| The plan review that ends Plan mode | `EXIT_PLAN_TOOL` and `planSettlement` in `harness/questions.ts`; `PlanReviewCard.tsx`, picked in `UserInputCards.tsx` |
| Harness questions (`ask_user`): the tool, the durable pending question, answers | `packages/glitter-harness/src/harness/questions.ts`; `parkQuestion`, `settleQuestion` and `respondUserInput` in `harness/question-desk.ts` (the host keeps `respondUserInput` as a delegate) |
| Permanent thread deletion, including delegated children | `deleteThread` in `lib/slices/threads.ts`, grant-bound `deleteSession` in native `bridge.rs`/`dto.rs` and bridge `index.ts`, `deleteSession` in `harness/host.ts`, and the `deletions.json` pending/complete receipt journal plus tombstones in `harness/store.ts`. The host settles and leases the parent and every descendant, removes leaves first, scrubs the index backup, completes the receipt and emits `threadDeleted`; host start replays complete receipts. Native `deletions.rs` alone forgets turn snapshots and removes an app-created worktree only when no remaining Harness session uses its root; the renderer handles `threadDeleted` by dropping its row/draft/comments and keeping a deleted tombstone. `glitter delete <id> --yes` and `/delete` require typed confirmation and never delete workspace files. Decision: "Thread deletion is a durable Harness contract with native asset cleanup" in `DECISIONS.md` |
| Shared thread title, pin, archive and order | `SessionMeta.customTitle`/`pinned`/`archived`/`order`, `setSessionMetadata` in `harness/host.ts` and bridge `index.ts`, grant-bound native `setSessionMetadata` in `bridge.rs`/`dto.rs`, and `renameThread`/`pinThread`/`archiveThread`/order actions in `lib/slices/threads.ts`. `listSessions` returns the shared fields; `sharedThreadMeta` prefers them and `migrateSharedThreadMeta` fills only absent fields from the old desktop `threadMeta`. CLI `rename`/`pin`/`archive` and interactive `/rename`/`/pin`/`/archive` use the same verb |
| Exporting saved thread messages | `exportThreadMarkdown` / `exportThreadJson` in `lib/threadActions.ts`, the Sidebar thread menu, grant-bound `exportSession` (optional `format: "json"`) in native `bridge.rs`/`dto.rs` and bridge `index.ts`, and `exportSession` in `harness/host.ts`. `harness/export.ts` redacts a bounded message-only Markdown projection or a full-fidelity JSON projection (model history + transcript, signatures stripped, sensitive fields redacted, parent-only); `save_output_text` presents the native save dialog |
| Forking a thread / edit-and-resend / promoting a child | `forkThread` and `editAndResend` in `lib/slices/threads.ts` (Sidebar thread menu Fork; editing/resending a message forks before its turn — `forkedFrom` provenance chip in `ThreadView.tsx`, shares the source worktree), grant-bound `forkSession` (optional `cutTurnId`; `childSessionId` promotes a delegated child through its parent) in native `bridge.rs`/`dto.rs` (authorized like resume/delete/export; the new session binds to the source grant) and bridge `index.ts`, `forkSession` in `harness/host.ts`, and `SessionStore.fork` in `harness/store.ts` (streams canonical records including an Orchestrator thread's Lead/Builder records, cancels in-progress items, strips transient call flags, cuts before a turn's opening checkpoint; the shared `lines()` generator also backs `read()`). `forkChildThread` in `lib/slices/threads.ts` drives the SubagentModal's "Fork to a new thread" action; the clone drops delegation and becomes a visible manual thread. Decisions: "A fork clones the conversation, not the files" and "Edit-and-resend forks before the edited turn" in `DECISIONS.md` |
| Rewinding the conversation | `rewindToMessage` / `rewindLast` in `lib/slices/threads.ts` (the "Rewind to here" message action in `AgentTimeline.tsx` and the `/rewind` command in `lib/commands.ts`), boundary validation in `messageRewindBoundary` (`lib/agent.ts`); forks before the message turn and hands its text back to the composer. Conversation only by default — `/rewind` does not change files. `rewindToMessage({ restoreFiles: true })` backs the "Rewind and restore files" action: it confirms, restores the target turn's ready per-turn snapshot through `restoreSnapshot`/native `restoreTurnSnapshot` before forking, and reports a partial outcome when the native conflict check refuses. Per-tool file checkpoints remain open (D3.3). Decision: "Rewind forks the conversation; file-state checkpoints are separate" in `DECISIONS.md` |
| Side chats | `openSideChat` / `closeSideChat` in `lib/slices/threads.ts` and the `sideChat`/`sideChatOf` thread fields in `lib/types.ts`; the Sidebar thread menu "Side chat" and the ThreadView banner (close). `forkSession` with `sideChat: true` in the bridge/native DTO; `forkSession` in `harness/host.ts` marks the clone `sideChat`, forces Plan mode and hides it from `listSessions`; `setMode` refuses a non-plan mode. Hidden from the sidebar (`createRowSelector`, `workspaceThreads`). Decision: "A side chat is a hidden, read-only fork" in `DECISIONS.md` |
| Thread-log projection, paging and session-index recovery | `SessionStore.read()` streams records in `harness/store.ts`; `historyPage` returns the newest transcript page and walks backwards by item id (`TRANSCRIPT_PAGE_SIZE`/`TRANSCRIPT_PAGE_MAX` in `protocol.ts`), served by `resumeSession`'s optional `historyLimit` and the `sessionHistory` verb (`host.ts`, `index.ts`, native allowlist/DTO). The app carries `historyCursor`/`historyExhausted`/`historyFailed` on the Thread, loads older pages through `loadEarlierHistory` in `lib/slices/threads.ts`, and shows "Load earlier messages" at the top of `AgentTimeline` with scroll anchoring. `load`, `readableIndex` and `changeIndex` restore the index from its atomic backup under the index lock; host-wide storage notices reach the existing persistence banner |
| One writer per session across the app and CLI | `SessionStore.acquire` / `release` in `harness/store.ts` (PID-bound leases, independent of the index lock's lifetime); create/resume/close/delete/delegation and shutdown in `harness/host.ts`. Acquire before projecting a writable session; settle work and drain saves before releasing |
| The usage record, its bounds, the year map and trend, and the per-call Trajectory | `apps/desktop/src/lib/usageLedger.ts` (stored shape, compaction, `MAX_TURN_CALLS`), `lib/usageChart.ts` (year map, streaks, trend), `UsageView.tsx`; Harness calls arrive as `modelCall` events and land in the entry's `calls` |
| A harness tool, prompt section or hook | an `Extension` registered on `ExtensionRegistry` (`harness/registry.ts`); built-in tools are `BUILTIN_TOOLS` in `harness/tools.ts` |
| Provider keys (BYOK) | `credentials.rs` (`provider_key_set`, `provider_keys_get`), Settings → Providers (`ProvidersPanel.tsx`, `lib/providers.ts`) |
| Custom endpoints (named, typed, unlimited) | the keychain mints ids in `credentials.rs` (`custom` is the create sentinel); the bridge resolves them in `harness/providers.ts` (`resolveProvider`); the app lists them from `providerStatus` in `lib/slices/models.ts` via `customProviders` in `lib/providers.ts` |
| Settings pages: names, groups, the line under each title, search words | `lib/settingsNav.ts`, read by `SettingsModal.tsx` (a full-window page) and the command palette |
| The model picker: providers, then models | `ModelPicker.tsx` (and `SourceRail` in `AgentPicker.tsx`); a model from another agent's provider goes through `chooseAgentModel` in `store.ts` |
| The model library and retired hide-switch migration | `ModelsProviders.tsx`, `modelLibraryList` / `readModelCatalog` in `lib/store.ts`, `SettingsPersistence`'s durable `modelLibraryMigration` receipt, shared `packages/glitter-harness/src/model-library-migration.ts`, and the serialized library imports in `harness/model-catalog.ts`. Hide choices constrain migrated entries, not explicit additions; acknowledging the one-time notice never clears the exclusions |
| Model prices and cost estimates | `apps/desktop/src/lib/cost.ts` (rate parsing, `estimateCost`/`estimateCallCost`, formatting), `packages/glitter-harness/src/harness/pricing.ts` (`builtInPrice` family table and `mergeModelCost`), applied by `providerModels`/`withLibrary` in `harness/model-catalog.ts` (user price > live listing > built-in; gateways stay unpriced), and displayed by `ModelPicker.tsx`, `ModelsProviders.tsx`, receipts and `UsageView.tsx`. Decision: "First-party prices are built in, approximate and overridable" in `DECISIONS.md` |
| Thread spend cap | `spendCapUsd` in `lib/types.ts`/`settingsPersistence.ts` (0–1000), the Run limits card (`RunLimitsCard.tsx`, `SettingsModal.tsx`), `usageSpendUsd` in `lib/cost.ts`, and `threadSpendUsd`/`stopForSpendCap` in `lib/store.ts`: a running thread is stopped when cumulative estimated USD reaches the cap, queued turns are drained, and the next send is refused. Decision: "A thread's spend cap is a client-side estimate" in `DECISIONS.md` |
| Fallback model chain | `harnessFallbacks` in `lib/types.ts`/`settingsPersistence.ts` (max 5, 200-char ids), `FallbackModelsCard.tsx` in Settings → Models & providers, `applyHarnessFallbacks` in `store.ts`, the `harnessFallbacks` verb in bridge `index.ts` with native bounds in `dto.rs`, `setFallbacks`/`fallbackRow` and the turn-loop failover in `harness/host.ts`, and the CLI's `AppDefaults.fallbacks`. Manual top-level threads only; transient errors only; the saved model is unchanged. Decision: "A transient model failure may continue on a fallback" in `DECISIONS.md` |
| Testing a model's reply | `testModel` in `harness/model-checks.ts`, the `testModel` bridge verb (`index.ts`, `dto.rs`, `BRIDGE_METHODS`), `testModel` in `lib/slices/models.ts` |
| Plugins and marketplaces from GitHub: fetch, preview, install, enable, update, remove, sources | `apps/desktop/src-tauri/src/plugins.rs` (source parsing, the staged git fetch, Claude Code/Codex/skills detection, ownership markers, records under `~/.glitter/plugins` and `~/.glitter/marketplaces`) with `github_*`, `library_*` and `marketplace_*` in `extensions.rs` (`plugin_git` hardens git); the app side is `githubInspect` and friends in `lib/bridge.ts` (preview answers in `lib/mock.ts`), `library` and its actions in `lib/slices/extensions.ts`, `lib/pluginLibrary.ts` (source reading, Discover rows, featured repositories), `GithubInstallDialog.tsx`, `PluginLibrary.tsx` (Installed and Sources) and the tabs in `ExtensionsView.tsx`; see "Plugins install from GitHub" in DECISIONS.md |
| Extension thumbnails | `lib/extensionArt.ts` (icon and tint per id, name or category) and `ExtensionThumb.tsx` (logo or avatar image, corner badge) |
| Bridge request routing | `packages/glitter-harness/src/index.ts` |
| The `glitter` terminal CLI: arguments, shared credentials and defaults, rendering | `packages/glitter-harness/src/cli.ts` and `src/cli/` (`args.ts`, `config.ts`, `export-file.ts`, `policy.ts`, `render.ts`); `CliRootPolicy` binds `--trust`/`--mcp` and workspace rules to the session's canonical root, never to the process, and reloads settings before resume/send/approval; `glitter fork`/`glitter export` read threads through `forkSession`/`exportSession` before the provider check, and `writeExportFile` writes the 0600 file atomically; interactive `/history` pages `sessionHistory` backward through a 20-entry cursor, `/resume`/`/fork`/`/export` select ids, `/rewind` uses `forkSession(cutTurnId)` to restore a message to the prompt without restoring files, and `glitter delete`/`/delete` plus rename/pin/archive use the shared deletion and metadata contracts; launcher in `scripts/install-cli.mjs`; tests in `tests/cli.test.mjs` |
| ACP editor surface (`glitter acp`) | `packages/glitter-harness/src/acp/server.ts` (stdio JSON-RPC, event → `session/update`, `session/request_permission` mapping); the `acp` command in `cli/args.ts` and the null-renderer host wiring in `cli.ts`; tests in `tests/acp.test.mjs` and the whole-run ACP test in `tests/cli.test.mjs`. Decision: "The built-in agent speaks ACP as a CLI mode" in `DECISIONS.md` |
| Child-process isolation, redaction | `packages/glitter-harness/src/isolation.ts` (`buildSeatbeltProfile`: write roots, protected paths, git control files, `networkOff` for offline commands, `credentialRoots` and `sessionLogRoots` for reads), `redaction.ts`; the real-seatbelt cases are in `tests/sandbox-integration.test.mjs` (`npm run test:sandbox`) |
| Toolchain PATH and inherited environment | `extra_bin_dirs_for` / `nvm_default_bin` in native `lib.rs` (standard and inherited absolute roots; bounded nvm aliases, no shell startup), `BASE_ENV` in native `process.rs` and `BASE_ENV_KEYS` in `isolation.ts` (matching allowlists, checked in `tests/isolation.test.mjs`); setup and limits in `DEVELOPMENT.md` |
| Shared settings-policy normalization (bounds, control characters, invalid/duplicate entries) for permission rules, protected paths, limits, hooks, diagnostics and fallbacks | `packages/glitter-harness/src/settings-policy.ts`; the desktop `lib/permissionRules.ts`, `lib/harnessLimits.ts`, `lib/harnessHooks.ts`, `lib/harnessDiagnostics.ts` and `lib/harnessFallbacks.ts` re-export it, and the host imports its bounds |
| Types shared by the bridge and UI | `packages/glitter-harness/src/protocol.ts` |
| Cross-provider tool history | `safeToolIds` in `packages/glitter-harness/src/harness/wire.ts`, applied by `anthropicMessages`, `openAiMessages` and `responsesInput`: only ids outside `[A-Za-z0-9_-]{1,64}` are rewritten, one map keeps calls and results paired, and safe ids are untouched for cache stability. Decision: "Tool-call ids are normalized at the wire boundary" in `DECISIONS.md` |
| Node or DOM tests | `tests/*.test.mjs`, `apps/desktop/src/components/*.test.tsx` |
| Release and verification scripts | `scripts/`, `packages/glitter-harness/scripts/` |
| Marketing site | `apps/website/` (independent of the app) |
| Harness work in progress | [REMEDIATION_PLAN.md](REMEDIATION_PLAN.md) — the single source of truth for audit fixes and the delivery roadmap |

## Rules to preserve

1. **The agent is the source of truth.** Show what the harness's own session
   log reports. Never
   simulate agent output, invent reasoning, or duplicate session storage.
2. **The renderer is untrusted.** Anything touching the filesystem, processes or
   credentials is authorized in Rust.
   - New bridge verbs need an allowlist entry and a strict DTO.
   - New OS access needs a dedicated command that takes a workspace grant, never
     a raw path.
   - Don't add webview capabilities to `capabilities/default.json` unless the
     renderer really calls that plugin API.
3. **Secrets stay native.** API keys live in the OS keychain. The renderer only
   ever sees a mask. Logs go through the redactors.
4. **External tools stay scoped.** MCP servers require trust and are subject to
   the harness permission pipeline; do not start unreviewed workspace commands.
5. **One implementation per concern.** One store, one IPC module (`bridge.ts`),
   one logger, one redaction policy per process, and one design-token set
   (`styles.css`). Extend these; don't add parallel ones.
6. **The browser preview keeps working.** A new bridge call needs a mock answer,
   so `npm run dev:ui` and the website screenshot script still run.
7. **Versions move together.** Six manifests. Run `npm run check:versions`.
8. **Accessibility is gated.** Icon-only buttons need `aria-label`, dialogs need
   names, and color pairs must pass WCAG AA (`npm run check:a11y`,
   `npm run check:contrast`).

## Preferred style

- Reuse existing primitives before creating new ones: `SelectMenu`,
  `ConfirmDialog` (via `store.confirm`), `ErrorBoundary`, `classifyError` and
  `describeError` (for anything shown to the user), `log`, and the `lib/*`
  helpers.
- Keep pure logic in `lib/` with no React or Tauri imports, so `tests/` can
  bundle and test it.
- Subscribe to the store with `useShallow` selectors. Avoid whole-store
  subscriptions.
- Keep code boring and explicit. Comments explain *why*, not *what*.
- Keep diffs focused. Don't reformat or rename code you aren't changing.
- Strict types: no `any`, `@ts-ignore` or blanket `as` casts to get past an
  error.
- Follow [DESIGN_SYSTEM.md](DESIGN_SYSTEM.md) for tokens, the type scale,
  spacing, copy and terminology. It is the one place design is decided: a change
  to a design decision updates it in the same commit.

## Workflow

**Before you implement:**

1. Read the existing implementation and its tests. Many behaviors are pinned by
   tests that read source as text (`tests/regressions.test.mjs`,
   `tests/ui-copy.test.mjs`). A failure there usually means you broke an
   intended invariant, not that the test is stale.
2. Find the related modules on every layer: component, store, `bridge.ts`, Rust
   command or DTO, bridge host.
3. Decide whether the change crosses the trust boundary. If it does, design the
   native side first.

**Before you create a file:** check whether that responsibility already exists.
The tables above cover most of them.

**Before you add a dependency:** check whether the platform or an existing
dependency already does the job. Shipped dependencies need a
`THIRD_PARTY_NOTICES.md` row.

**Before an architectural change:** read [DECISIONS.md](DECISIONS.md) and the
comments at the site. Most odd-looking code is a security or ordering
constraint. Record new decisions there.

**Validate** with the narrowest checks that cover the change, then
`npm run verify` before you hand off:

- `npm run typecheck`
- `npm run lint`
- `npm test`
- `npm run test:ui`
- `npm run test:native` (after `build:bridge` and `build:ui`)

**Update docs** only when the architecture, commands or conventions change.
User-visible changes go in `CHANGELOG.md` under `[Unreleased]`.

## Never

- Add a duplicate implementation of something that exists.
- Create root-level reports, plans, audit notes or scratch files. Put durable
  knowledge in `docs/` and everything else in the PR description.
- Leave temporary scripts, logs, screenshots or dumps in the repo.
- Commit credentials, tokens, certificates or `.env` files.
- Bypass types, or disable lint, tests or checks, to get a green run.
- Delete code just because static search finds no reference. Check dynamic
  imports, Tauri command names, string-based tests and scripts first.
- Leave commented-out code.
- Introduce a new framework or state library without a recorded decision.
- Redesign unrelated areas during a small task.
- Run `node --test` and `cargo test` at the same time. They starve each other
  and fail spuriously.
