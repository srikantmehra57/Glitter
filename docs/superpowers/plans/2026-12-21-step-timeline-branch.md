# Scrubbable Step Timeline & Branch-from-Step (Differentiation 5.1) — design

Created 2026-12-21.

## What exists to build on

- `Snapshots` (`apps/desktop/src-tauri/src/snapshots.rs`): captures a per-tool
  `StepSnapshot` (`item_id`, `state`, `created_at`) before each mutating tool
  call finishes its turn, storing pinned trees in the private bare git store:
  - `turn.before` is the start-of-turn tree for files changed in the turn.
  - `step.before` is the state of those files right at step `k` (overlaid onto
    `turn.before`, with `deleted_before` applied).
  - `step.after` is the turn's end-of-turn tree.
- `SessionStore.fork` (`packages/glitter-harness/src/harness/store.ts`): clones
  canonical JSONL records into a new session, optionally cutting before a turn
  (`cutTurnId`), without touching the source log.
- `worktrees::create` and `git_worktree_create_inner` (`worktrees.rs`,
  `git.rs`): creates a linked git worktree on a new `glitter/<name>` branch and
  mints a derived native grant for its root.
- `SplitPane.tsx` and `openBeside(sessionId)`: renders a second live thread
  alongside the focused thread.
- `DiffLines.tsx`, `parseDiff`, `ContextXRayDialog.tsx`: shared diff view and
  dismissible modal pattern.

## Design

### 1. Native step diff and branch worktree

- **`Snapshots::step_review(grant, root, session, snapshot_id, item_id, scope)`**
  (command `turn_snapshot_step_review`):
  - Enforces the same grant/root/session/retention checks as `Snapshots::review`.
  - Orders the turn's steps by `(created_at, item_id)`.
  - `scope == "step"` diffs the previous step's `before` tree (or `turn.before`
    for step 0) against `step.before` — showing exactly what step `k` changed.
  - `scope == "turn"` diffs `turn.before` against `step.before` — showing the
    cumulative turn change through step `k`.
  - Never scans or modifies the workspace.
- **`Snapshots::step_patch(grant, root, session, snapshot_id, item_id)`**
  (internal `pub(crate)`):
  - Returns the raw binary diff from `step.after` → `step.before` for a `ready`
    step.
- **`worktrees::dirty_patch(dir)`**:
  - Exposes `build_worktree_patch(dir, "HEAD", None)` so uncommitted + untracked
    changes can be carried into a new worktree via a throwaway index without
    touching the source workspace or its index.
- **`git_worktree_branch_step(grant_id, session_id, snapshot_id, item_id)`**:
  - Validates `snapshot_owner(&state, &grant_id, &session_id)`.
  - Resolves the owning repository root (using `worktree_origin` if the source
    thread already runs in a derived worktree).
  - Under `git_write_lock()`: reads `step_patch`, `source_dirty` patch, and
    `source_head` (`HEAD^{commit}`); creates a linked worktree at `source_head`;
    applies `source_dirty` (if non-empty); checks and applies `step_patch` (if
    non-empty) inside the **new** worktree only.
  - On any failure after creating the worktree, removes the worktree and
    force-deletes its newly created `glitter/` branch before returning an error.
  - Mints a derived grant and returns `WorktreeGrant`. The source worktree,
    index, and HEAD stay byte-identical.

### 2. Cross-worktree fork cut at step `k`

- **`SessionStore.fork(..., options)`** accepts `{ cutTurnId?: string; cutAfterItemId?: string }`
  (keeping the existing `cutTurnId?: string` string form compatible).
  - With `cutAfterItemId`, keeps canonical records through the tool `item`
    matching `cutAfterItemId` and the `role: "tool"` result message carrying its
    `callId`.
  - If the last assistant message issued sibling tool calls in parallel after
    the cut call, tool pairing stays valid by marking any later sibling's
    result as skipped (`isError: true`) and omitting later sibling items.
- **`bridge.rs` + `dto.rs` (`forkSession`)**:
  - Adds optional `cutAfterItemId` and `targetGrantId` to `ForkSessionParams`.
  - `targetGrantId` must be a derived worktree grant belonging to the same
    owning repository as the source session's grant (`is_same_repo_worktree`).
  - Only `bridge.rs` sets `targetWorkspaceRoot` (from the verified
    `targetGrantId` root) — the renderer cannot supply a path.
  - `bridge.rs` binds the newly returned session id to `targetGrantId`.

### 3. Desktop UI (`StepTimelineDialog.tsx`)

- Pure helpers in `apps/desktop/src/lib/flightRecorder.ts`:
  - Joins `TurnSnapshot.steps` with transcript items (tool, path/command, exit
    code, output, duration).
  - Surfaces `stuck:<code>` signals from the turn's `RouteRecord.reasonCodes`.
  - Summarizes turn-level token/cost usage honestly without fabricating fake
    per-tool splits.
- Quiet **Timeline** button in the completed turn receipt (`AgentTimeline.tsx`)
  whenever a turn has at least one ready/undone step checkpoint.
- Dismissible `<dialog>` (`StepTimelineDialog.tsx`, reusing `useModalDialog`,
  `DiffLines`, and `parseDiff`):
  - Range slider + Previous/Next + clickable step chips (`1..N`).
  - Scope toggle: **This step** vs **Through this step**.
  - Metadata strip (tool, path/command, exit code, duration, stuck signals, turn
    usage).
  - File diff list + `DiffLines` preview loaded via `turn_snapshot_step_review`.
  - Tool/command output well when present.
  - **Rewind files to here** (existing `rewindToStep`).
  - **Branch from here** (calls `gitWorktreeBranchStep`, forks with
    `cutAfterItemId` + `targetGrantId`, adds the new worktree thread, and opens
    it alongside in `SplitPane.tsx` via `openBeside`).
- Update `docs/DESIGN_SYSTEM.md` in the same commit.

## Out of scope

- Branching from a step in a non-Git folder (requires a Git repository for the
  isolated worktree). The Timeline inspector and file diff still work there.
- Re-running model calls during scrubbing (strictly read-only inspection over
  saved native trees and transcript items).
