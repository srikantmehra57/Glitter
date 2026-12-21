// The store's Replay Lab (Differentiation 7.1): saving completed turns as local
// repo eval benchmarks and running candidate variants sequentially in disposable
// Git worktrees under an explicit USD spend cap.
import type { StoreApi } from "zustand";
import { bridge, gitWorktreeCreate, gitWorktreeRemove } from "../bridge";
import { estimateCallCost } from "../cost";
import { describeError } from "../errors";
import { uid } from "../format";
import {
  REPO_EVAL_MAX_CASES,
  normalizeRepoEvals,
  shouldTripReplaySpendCap,
  validateReplayLaunch,
  validateRepoEvalCase,
  type RepoEvalCase,
  type RepoEvalCell,
  type RepoEvalRun,
} from "../repoEvals";
import {
  type AppStore,
  UNGRANTED_ERROR,
  activeWorkspace,
  scheduleMemory,
} from "../store";
import {
  approvalModeForAgent,
  type ModelCall,
  type VerifyWorkspaceResult,
} from "../types";

export type ReplayLabTab = "suite" | "matrix";

type ReplayLabKeys =
  | "repoEvals"
  | "replayLabOpen"
  | "replayLabTab"
  | "replayDraft"
  | "replayRun"
  | "replayBusy"
  | "replayError"
  | "openReplayLab"
  | "closeReplayLab"
  | "setReplayLabTab"
  | "saveRepoEval"
  | "deleteRepoEval"
  | "startReplayRun"
  | "stopReplayRun";

const replayCallSpend = new Map<string, { usd: number; partial: boolean; modelId: string }>();
let storeRef: { get: StoreApi<AppStore>["getState"]; set: StoreApi<AppStore>["setState"] } | null = null;
let finishingCells = new Set<string>();

function cellKey(runId: string, caseId: string, variantId: string) {
  return `${runId}:${caseId}:${variantId}`;
}

export function recordReplayCall(sessionId: string, call: ModelCall) {
  const entry = replayCallSpend.get(sessionId);
  if (!entry || !storeRef) return;
  const model = storeRef.get().models.find((item) => item.modelId === entry.modelId);
  const est = estimateCallCost(call, model?.cost);
  if (est && est.currency === "USD") {
    entry.usd = Number((entry.usd + est.amount).toFixed(6));
    if (est.partial) entry.partial = true;
  } else {
    entry.partial = true;
  }
}

async function cleanupCell(sessionId?: string, worktreeGrantId?: string, preview?: boolean) {
  if (preview) return;
  if (sessionId) await bridge("deleteSession", { sessionId }).catch(() => {});
  if (worktreeGrantId) await gitWorktreeRemove(worktreeGrantId, { deleteBranch: true }).catch(() => {});
}

function updateCell(
  set: StoreApi<AppStore>["setState"],
  get: StoreApi<AppStore>["getState"],
  runId: string,
  caseId: string,
  variantId: string,
  patch: Partial<RepoEvalCell>,
) {
  const live = get().replayRun;
  if (!live || live.id !== runId) return null;
  const next: RepoEvalRun = {
    ...live,
    cells: live.cells.map((cell) => cell.caseId === caseId && cell.variantId === variantId ? { ...cell, ...patch } : cell),
  };
  set({ replayRun: next });
  return next;
}

async function finishRunOrLaunchNext(
  set: StoreApi<AppStore>["setState"],
  get: StoreApi<AppStore>["getState"],
  runId: string,
) {
  const live = get().replayRun;
  if (!live || live.id !== runId || live.status !== "running") return;
  if (shouldTripReplaySpendCap(live)) {
    set({
      replayRun: {
        ...live,
        spendCapTripped: true,
        status: "stopped",
        cells: live.cells.map((cell) => cell.status === "pending"
          ? { ...cell, status: "skipped", error: "Skipped at spend cap." }
          : cell),
      },
    });
    return;
  }
  const nextCell = live.cells.find((cell) => cell.status === "pending");
  if (!nextCell) {
    set({ replayRun: { ...live, status: "completed" } });
    return;
  }
  const evalCase = live.cases.find((item) => item.id === nextCell.caseId);
  const variant = live.variants.find((item) => item.id === nextCell.variantId);
  if (!evalCase || !variant) {
    updateCell(set, get, runId, nextCell.caseId, nextCell.variantId, { status: "error", error: "Case or variant missing." });
    await finishRunOrLaunchNext(set, get, runId);
    return;
  }
  const startedAt = Date.now();
  const preview = get().preview;
  updateCell(set, get, runId, evalCase.id, variant.id, { status: "running", startedAt });

  if (preview) {
    await new Promise((resolve) => window.setTimeout(resolve, 20));
    const afterWait = get().replayRun;
    if (!afterWait || afterWait.id !== runId || afterWait.status !== "running") return;
    const durationMs = Math.max(20, Date.now() - startedAt);
    const vIdx = live.variants.findIndex((item) => item.id === variant.id);
    const passed = (vIdx + evalCase.title.length) % 2 === 0;
    const spendUsd = Number((0.02 + vIdx * 0.01).toFixed(4));
    updateCell(set, get, runId, evalCase.id, variant.id, {
      status: passed ? "passed" : "failed",
      exitCode: passed ? 0 : 1,
      durationMs,
      spendUsd,
      output: passed ? `Preview: "${evalCase.verifyCommand}" exited 0.` : `Preview: "${evalCase.verifyCommand}" exited 1.`,
    });
    await finishRunOrLaunchNext(set, get, runId);
    return;
  }

  let worktreeGrantId: string | undefined;
  let sessionId: string | undefined;
  try {
    const baseRef = variant.baseRef?.trim() || evalCase.baseCommit.trim() || "";
    const worktree = await gitWorktreeCreate(live.workspaceGrantId, baseRef);
    worktreeGrantId = worktree.grantId;
    const state = get();
    const approvalMode = approvalModeForAgent("harness", state.defaultApprovalMode);
    const orchestrator = variant.orchestratorGoal && variant.orchestratorGoal !== "off"
      ? {
          goal: variant.orchestratorGoal,
          models: {
            ...state.orchestratorModels,
            builder: {
              modelId: variant.modelId,
              ...(variant.providerId ? { providerId: variant.providerId } : {}),
            },
          },
        }
      : undefined;
    const opened = await bridge<{ sessionId: string }>("startSession", {
      agentId: "harness",
      grantId: worktree.grantId,
      modelId: variant.modelId,
      ...(variant.providerId ? { providerId: variant.providerId } : {}),
      mode: "build",
      approvalMode,
      ...(orchestrator ? { orchestrator } : {}),
    });
    sessionId = opened.sessionId;
    if (variant.outputStyleId?.trim()) {
      await bridge("setSessionOption", {
        agentId: "harness",
        sessionId,
        option: "outputStyle",
        value: variant.outputStyleId.trim(),
      });
    }
    const afterStart = get().replayRun;
    if (!afterStart || afterStart.id !== runId || afterStart.status !== "running") {
      await cleanupCell(sessionId, worktreeGrantId, false);
      return;
    }
    replayCallSpend.set(sessionId, { usd: 0, partial: false, modelId: variant.modelId });
    updateCell(set, get, runId, evalCase.id, variant.id, { sessionId, worktreeGrantId });
    await bridge("sendTurn", { agentId: "harness", sessionId, text: evalCase.prompt });
  } catch (error) {
    if (sessionId) replayCallSpend.delete(sessionId);
    await cleanupCell(sessionId, worktreeGrantId, false);
    updateCell(set, get, runId, evalCase.id, variant.id, {
      status: "error",
      durationMs: Math.max(0, Date.now() - startedAt),
      error: describeError("Replay failed", error),
    });
    await finishRunOrLaunchNext(set, get, runId);
  }
}

export function settleReplayTurn(sessionId: string, outcome: { cancelled?: boolean; failed?: boolean; error?: string }) {
  if (!storeRef) return;
  const { get, set } = storeRef;
  const run = get().replayRun;
  if (!run || run.status !== "running") return;
  const cell = run.cells.find((entry) => entry.sessionId === sessionId);
  if (!cell) return;
  const key = cellKey(run.id, cell.caseId, cell.variantId);
  if (finishingCells.has(key)) return;
  finishingCells.add(key);

  const tracked = replayCallSpend.get(sessionId);
  replayCallSpend.delete(sessionId);
  const spendPatch = tracked
    ? { spendUsd: tracked.usd, ...(tracked.partial ? { spendPartial: true } : {}) }
    : {};
  const durationMs = cell.startedAt ? Math.max(0, Date.now() - cell.startedAt) : 0;
  const evalCase = run.cases.find((item) => item.id === cell.caseId);

  void (async () => {
    try {
      if (outcome.cancelled) {
        updateCell(set, get, run.id, cell.caseId, cell.variantId, { status: "stopped", durationMs, ...spendPatch });
        await cleanupCell(sessionId, cell.worktreeGrantId, get().preview);
        return;
      }
      if (outcome.failed) {
        updateCell(set, get, run.id, cell.caseId, cell.variantId, {
          status: "error",
          durationMs,
          ...spendPatch,
          error: outcome.error ?? "Replay turn failed.",
        });
        await cleanupCell(sessionId, cell.worktreeGrantId, get().preview);
      } else if (evalCase && cell.worktreeGrantId) {
        updateCell(set, get, run.id, cell.caseId, cell.variantId, { status: "verifying", durationMs, ...spendPatch });
        let verification: VerifyWorkspaceResult;
        try {
          verification = await bridge<VerifyWorkspaceResult>("verifyWorkspace", {
            agentId: "harness",
            grantId: cell.worktreeGrantId,
            command: evalCase.verifyCommand,
          });
        } catch (err) {
          verification = {
            ok: false,
            exitCode: 1,
            timedOut: false,
            durationMs: 0,
            output: describeError("Verification failed", err),
          };
        }
        updateCell(set, get, run.id, cell.caseId, cell.variantId, {
          status: verification.ok ? "passed" : "failed",
          exitCode: verification.exitCode,
          timedOut: verification.timedOut,
          output: verification.output,
          durationMs,
          ...spendPatch,
        });
        await cleanupCell(sessionId, cell.worktreeGrantId, get().preview);
      } else {
        updateCell(set, get, run.id, cell.caseId, cell.variantId, { status: "error", durationMs, ...spendPatch, error: "Worktree unavailable for verification." });
        await cleanupCell(sessionId, cell.worktreeGrantId, get().preview);
      }
      await finishRunOrLaunchNext(set, get, run.id);
    } finally {
      finishingCells.delete(key);
    }
  })();
}

export const createReplayLabSlice = (set: StoreApi<AppStore>["setState"], get: StoreApi<AppStore>["getState"]): Pick<AppStore, ReplayLabKeys> => {
  storeRef = { get, set };
  return {
    repoEvals: [],
    replayLabOpen: false,
    replayLabTab: "suite",
    replayDraft: null,
    replayRun: null,
    replayBusy: false,
    replayError: null,

    openReplayLab: (tab, draft) => {
      const state = get();
      const workspace = activeWorkspace(state);
      set({
        replayLabOpen: true,
        replayLabTab: tab ?? (draft ? "suite" : state.replayRun ? "matrix" : "suite"),
        replayDraft: draft ?? null,
        replayError: null,
      });
      if (workspace && !state.git && !state.gitLoading) void state.refreshGit();
    },

    closeReplayLab: () => set({ replayLabOpen: false, replayDraft: null, replayError: null }),
    setReplayLabTab: (tab) => set({ replayLabTab: tab }),

    saveRepoEval: (input) => {
      const state = get();
      const workspace = activeWorkspace(state);
      const workspacePath = input.workspacePath ?? workspace?.path;
      if (!workspacePath) return "Open a workspace before saving a repo eval.";
      const err = validateRepoEvalCase(input);
      if (err) return err;
      const existing = state.repoEvals;
      if (!input.id && existing.length >= REPO_EVAL_MAX_CASES) {
        return `You can keep up to ${REPO_EVAL_MAX_CASES} saved eval cases. Delete an older one first.`;
      }
      const id = input.id?.trim() || `eval-${uid()}`;
      const record: RepoEvalCase = {
        id,
        workspacePath,
        title: input.title.replace(/\s+/g, " ").trim(),
        prompt: input.prompt.trim(),
        baseCommit: input.baseCommit.trim(),
        verifyCommand: input.verifyCommand.trim(),
        ...(input.sourceSessionId ? { sourceSessionId: input.sourceSessionId } : {}),
        ...(input.sourceTurnId ? { sourceTurnId: input.sourceTurnId } : {}),
        createdAt: input.id ? (existing.find((item) => item.id === input.id)?.createdAt ?? Date.now()) : Date.now(),
      };
      const next = input.id
        ? existing.map((item) => item.id === id ? record : item)
        : [record, ...existing];
      set({ repoEvals: normalizeRepoEvals(next), replayDraft: null, replayError: null });
      scheduleMemory(get);
      return null;
    },

    deleteRepoEval: (id) => {
      set({ repoEvals: get().repoEvals.filter((item) => item.id !== id) });
      scheduleMemory(get);
    },

    startReplayRun: async (input) => {
      const state = get();
      const workspace = activeWorkspace(state);
      const cases = state.repoEvals.filter((item) => workspace && item.workspacePath === workspace.path && input.caseIds.includes(item.id));
      const problem = validateReplayLaunch({
        hasWorkspace: Boolean(workspace),
        isRepository: Boolean(workspace) && state.git?.repository !== false,
        cases,
        variants: input.variants,
        spendCapUsd: input.spendCapUsd,
      });
      if (problem) {
        set({ replayError: problem });
        return problem;
      }
      if (!workspace) return "Open a workspace to run Replay Lab.";
      if (!state.preview && !workspace.grantId) {
        set({ replayError: UNGRANTED_ERROR });
        return UNGRANTED_ERROR;
      }
      if (state.replayRun?.status === "running" || state.replayBusy) {
        return "A Replay Lab run is already in progress.";
      }
      const runId = `replay-${uid()}`;
      const cells: RepoEvalCell[] = [];
      for (const evalCase of cases) {
        for (const variant of input.variants) {
          cells.push({ caseId: evalCase.id, variantId: variant.id, status: "pending" });
        }
      }
      const run: RepoEvalRun = {
        id: runId,
        workspacePath: workspace.path,
        workspaceGrantId: workspace.grantId ?? "",
        caseIds: cases.map((item) => item.id),
        cases,
        variants: input.variants,
        cells,
        spendCapUsd: input.spendCapUsd,
        spendCapTripped: false,
        status: "running",
        createdAt: Date.now(),
      };
      finishingCells = new Set();
      set({ replayRun: run, replayLabTab: "matrix", replayBusy: false, replayError: null });
      await finishRunOrLaunchNext(set, get, runId);
      return null;
    },

    stopReplayRun: async () => {
      const run = get().replayRun;
      if (!run || run.status !== "running") return;
      const active = run.cells.filter((cell) => cell.status === "running" || cell.status === "verifying");
      set({
        replayRun: {
          ...run,
          status: "stopped",
          cells: run.cells.map((cell) => cell.status === "pending"
            ? { ...cell, status: "skipped", error: "Stopped by user." }
            : cell.status === "running" || cell.status === "verifying"
              ? { ...cell, status: "stopped" }
              : cell),
        },
      });
      await Promise.allSettled(active.map(async (cell) => {
        if (cell.sessionId) replayCallSpend.delete(cell.sessionId);
        if (!get().preview && cell.sessionId) await bridge("cancelTurn", { sessionId: cell.sessionId }).catch(() => {});
        await cleanupCell(cell.sessionId, cell.worktreeGrantId, get().preview);
      }));
    },
  };
};
