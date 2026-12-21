# Save Turn as Benchmark & In-App Replay Lab (Differentiation 7.1) — design

Created 2026-12-21.

## What exists to build on

- `gitWorktreeCreate(grantId, base)` and
  `gitWorktreeRemove(grantId, { deleteBranch: true })`: isolated disposable Git
  worktrees on `glitter/` branches with derived native grants and cleanup.
- `verifyWorkspace` (`bridge.ts`): offline single-line verification command
  executed inside the workspace Seatbelt sandbox with redacted output and exit
  code.
- `computeArenaTotalSpend` and `shouldTripSpendCap` (`lib/arena.ts`): USD spend
  ceiling enforcement.
- `SessionMemory` (`lib/sessionMemory.ts`): atomic local persistence in
  `glitter.json` (already stores `lessonLedger` from 7.2).
- `setSessionOption` (`option: "outputStyle"`) and `startSession`
  (`orchestrator`, `modelId`): per-session Output Style and Orchestrator
  assignment with no native or bridge changes needed.

## Design

### 1. Local eval suite (`apps/desktop/src/lib/repoEvals.ts`)

- `RepoEvalCase`: bounded local benchmark record per workspace:
  - `id`, `workspacePath`, `title` (≤ 120 chars), `prompt` (≤ 8,000 chars),
    `baseCommit` (≤ 128 chars; defaults to current branch/HEAD),
    `verifyCommand` (≤ 512 chars, single-line offline command), optional
    `sourceSessionId` / `sourceTurnId`, `createdAt`.
  - Stored in `SessionMemory.repoEvals` (capped at 50 cases total, normalized
    strictly on hydrate and save).
- `RepoEvalVariant`: 1–4 comparison configurations:
  - `label`, `modelId`, optional `providerId`, optional `outputStyleId`,
    optional `orchestratorGoal` (`"off" | "cost" | "balanced" | "output"`), and
    optional `baseRef` (so variants can compare different commits/branches,
    including `AGENTS.md` revisions, without any extra file-write bridge).
- `draftEvalFromTurn(...)`: seeds a case from a completed turn's user prompt,
  the workspace's current branch/commit, and the first Done contract check (or
  the last shell command run in the turn).
- `summarizeVariantMatrix(run)`: aggregates pass rate, average latency, and
  total USD spend (marking `partial` when any cell is unpriced).

### 2. Sequential isolated execution (`apps/desktop/src/lib/slices/replayLab.ts`)

- Runs `(case × variant)` cells sequentially inside disposable derived Git
  worktrees under an explicit USD spend cap (checked **before** launching each
  cell and on settlement).
- For each cell:
  1. Checks `shouldTripSpendCap`; if tripped, marks remaining cells `skipped`.
  2. Creates a disposable worktree at `variant.baseRef || evalCase.baseCommit`
     via `gitWorktreeCreate`.
  3. Starts an isolated Harness session in that worktree (`startSession`),
     applies `outputStyleId` if set (`setSessionOption`), and sends
     `evalCase.prompt`.
  4. When the turn settles, runs `verifyWorkspace` offline in the sandbox,
     records pass/fail, exit code, redacted output, duration, and spend, then
     deletes the temporary session and removes the disposable worktree and its
     `glitter/` branch.
- The active workspace is never mutated.

### 3. UI (`ReplayLabDialog.tsx`)

- Dismissible modal (`ReplayLabDialog`, 820px, `.replay-lab-dialog`) opened
  from:
  - **Save as eval** on a completed turn receipt (`AgentTimeline.tsx`),
  - `/replay` slash command (`commands.ts`),
  - **Replay Lab** in `CommandPalette.tsx`.
- Two tabs:
  - **Suite:** add/edit/delete saved repo eval cases for the open workspace and
    select which cases to run.
  - **Matrix:** configure 1–4 variants (model, Output Style, Orchestrator goal,
    optional branch/`AGENTS.md` revision ref), set an explicit USD spend cap,
    launch or stop the suite, and inspect the aggregated pass-rate / latency /
    cost summary and per-cell redacted verification output.
- Updates `docs/DESIGN_SYSTEM.md` in the same commit.
