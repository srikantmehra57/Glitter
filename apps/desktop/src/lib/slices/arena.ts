// The store's Worktree Arena: racing candidates, scoring, adopting and cherry-picking.
// One slice of `useAppStore`; the state type and shared helpers live in lib/store.ts.
import type { StoreApi } from "zustand";
import { browserViewKey } from "../../../../../packages/glitter-harness/src/browser-types";
import {
  arenaPickKey,
  buildArenaCandidatePrompt,
  defaultArenaCandidates,
  diffStatFromSnapshot,
  rankArenaCandidates,
  validateArenaLaunch,
} from "../arena";
import {
  bridge,
  gitSnapshot,
  gitWorktreeCherryPick,
  gitWorktreeCreate,
  gitWorktreeHandoff,
  gitWorktreeRemove,
  mockWorktree,
} from "../bridge";
import { describeError } from "../errors";
import { isTauri, uid } from "../format";
import { MOCK_GIT } from "../mock";
import {
  approvalModeForAgent,
  type ArenaCandidate,
  type ArenaDraft,
  type ArenaRace,
  type Thread,
  type ThreadWorktree,
  type VerifyWorkspaceResult,
  type WorktreeCherryPickResult,
} from "../types";
import {
  type AppStore,
  HARNESS_MODES,
  UNGRANTED_ERROR,
  activeWorkspace,
  currentThread,
  currentWorkspace,
  rescope,
  scheduleMemory,
  settleArenaTurn,
  settleRaceStatus,
  switchDraft,
  syncArenaSpend,
  trustMirrored,
} from "../store";

type ArenaKeys =
  | "arenaOpen"
  | "arenaDraft"
  | "arenaRace"
  | "arenaBusy"
  | "arenaPickedHunks"
  | "openArena"
  | "closeArena"
  | "resetArenaRace"
  | "startArenaRace"
  | "scoreArenaCandidate"
  | "reverifyArenaCandidate"
  | "stopArenaRace"
  | "inspectArenaCandidate"
  | "inspectArenaLocal"
  | "compareArenaCandidates"
  | "adoptArenaCandidate"
  | "cherryPickWorktreeChange"
  | "discardArenaCandidate"
  | "discardLosingArenaCandidates";

export const createArenaSlice = (set: StoreApi<AppStore>["setState"], get: StoreApi<AppStore>["getState"]): Pick<AppStore, ArenaKeys> => ({
  arenaOpen: false,
  arenaDraft: null,
  arenaRace: null,
  arenaBusy: false,
  arenaPickedHunks: {},
  openArena: (seed) => {
    const state = get();
    const workspace = currentWorkspace(state);
    const thread = currentThread(state);
    const prevDraft = state.arenaDraft;
    const currentModelId = thread?.config?.modelId ?? state.defaultModel ?? state.models.find((m) => m.isActive || m.isDefault)?.modelId;
    const prompt = seed?.prompt ?? (state.composer.trim() || prevDraft?.prompt || "");
    const draft: ArenaDraft = {
      prompt,
      ...(seed?.sourcePlan !== undefined ? { sourcePlan: seed.sourcePlan } : prevDraft?.sourcePlan ? { sourcePlan: prevDraft.sourcePlan } : {}),
      base: seed?.base ?? prevDraft?.base ?? "",
      verifyCommand: seed?.verifyCommand ?? prevDraft?.verifyCommand ?? "",
      spendCapUsd: seed?.spendCapUsd !== undefined ? seed.spendCapUsd : (prevDraft?.spendCapUsd ?? state.spendCapUsd ?? null),
      candidates: seed?.candidates?.length ? seed.candidates : (prevDraft?.candidates?.length ? prevDraft.candidates : defaultArenaCandidates(state.models, currentModelId)),
    };
    set({ arenaOpen: true, arenaDraft: draft });
    if (workspace && !state.git && !state.gitLoading) void state.refreshGit();
  },
  closeArena: () => set({ arenaOpen: false }),
  resetArenaRace: () => {
    const race = get().arenaRace;
    if (race && race.status === "running") return;
    set({ arenaRace: null, arenaPickedHunks: {} });
  },
  startArenaRace: async (input) => {
    const state = get();
    const workspace = activeWorkspace(state);
    const repository = Boolean(workspace) && state.git?.repository !== false;
    const problem = validateArenaLaunch({
      hasWorkspace: Boolean(workspace),
      isRepository: repository,
      prompt: input.prompt,
      candidates: input.candidates,
      verifyCommand: input.verifyCommand,
      spendCapUsd: input.spendCapUsd,
    });
    if (problem) throw new Error(problem);
    if (!workspace) return;
    if (!workspace.grantId && isTauri() && !state.preview) {
      throw new Error(UNGRANTED_ERROR);
    }
    if (state.arenaRace?.status === "running" || state.arenaBusy) {
      throw new Error("An Arena race is already running.");
    }
    set({ arenaBusy: true, arenaDraft: input });
    const preview = state.preview;
    const workspaceGrantId = workspace.grantId ?? "preview";
    const approvalMode = approvalModeForAgent("harness", state.defaultApprovalMode) ?? "promptUnmatched";
    const created: Array<{
      id: string;
      label: string;
      modelId: string;
      providerId?: string;
      planNote?: string;
      sessionId: string;
      worktree: ThreadWorktree;
    }> = [];
    try {
      if (!preview) {
        await trustMirrored;
        await Promise.all([
          get().applyHarnessRules(),
          get().applyHarnessLimits(),
          get().applyHarnessHooks(),
          get().applyHarnessDiagnostics(),
          get().applyDoneContracts(),
          get().applyHarnessFallbacks(),
          get().applyHarnessWorkingStyle(),
        ]);
      }
      for (const [index, spec] of input.candidates.entries()) {
        const made = preview
          ? mockWorktree(input.base)
          : await gitWorktreeCreate(workspaceGrantId, input.base);
        const worktree: ThreadWorktree = {
          grantId: made.grantId,
          path: made.path,
          branch: made.branch,
          base: made.base,
          workspaceId: workspace.id,
        };
        try {
          const opened = preview
            ? { sessionId: `preview-arena-${uid()}` }
            : await bridge<{ sessionId: string }>("startSession", {
                agentId: "harness",
                grantId: worktree.grantId,
                modelId: spec.modelId,
                mode: "build",
                approvalMode,
              });
          created.push({
            id: `cand-${index + 1}-${uid()}`,
            label: spec.label.trim() || spec.modelId.split("/").pop() || `Candidate ${index + 1}`,
            modelId: spec.modelId,
            ...(spec.providerId ? { providerId: spec.providerId } : {}),
            ...(spec.planNote.trim() ? { planNote: spec.planNote.trim() } : {}),
            sessionId: opened.sessionId,
            worktree,
          });
        } catch (err) {
          if (!preview) await gitWorktreeRemove(worktree.grantId, { deleteBranch: true }).catch(() => {});
          throw err;
        }
      }
    } catch (error) {
      for (const entry of created) {
        if (!preview) {
          await bridge("deleteSession", { sessionId: entry.sessionId }).catch(() => {});
          await gitWorktreeRemove(entry.worktree.grantId, { deleteBranch: true }).catch(() => {});
        }
      }
      set({ arenaBusy: false });
      throw error;
    }

    const now = Date.now();
    const candidates: ArenaCandidate[] = created.map((entry) => ({
      ...entry,
      status: "running",
      startedAt: now,
    }));
    const race: ArenaRace = {
      id: `arena-${uid()}`,
      workspaceId: workspace.id,
      workspacePath: workspace.path,
      workspaceGrantId,
      prompt: input.prompt.trim(),
      ...(input.sourcePlan?.trim() ? { sourcePlan: input.sourcePlan.trim() } : {}),
      base: input.base.trim(),
      verifyCommand: input.verifyCommand.trim(),
      spendCapUsd: input.spendCapUsd,
      spendCapTripped: false,
      status: "running",
      createdAt: now,
      candidates,
    };
    const newThreads: Thread[] = created.map((entry, idx) => ({
      sessionId: entry.sessionId,
      agentId: "harness",
      workspacePath: workspace.path,
      worktree: entry.worktree,
      title: `Arena · ${entry.label}`,
      order: now - idx,
      updatedAt: new Date(now).toISOString(),
      status: "running",
      unread: true,
      items: [],
      opened: true,
      historyExhausted: true,
      config: {
        agentId: "harness",
        modelId: entry.modelId,
        ...(entry.providerId ? { providerId: entry.providerId } : {}),
        mode: "build",
        approvalMode,
      },
      modes: HARNESS_MODES,
      turnStartedAt: now,
    }));
    set({
      arenaBusy: false,
      arenaOpen: true,
      arenaRace: race,
      arenaPickedHunks: {},
      threads: [...newThreads, ...get().threads],
    });
    scheduleMemory(get);

    await Promise.allSettled(created.map(async (entry, idx) => {
      const prompt = buildArenaCandidatePrompt(race.prompt, race.sourcePlan, entry.planNote);
      if (preview) {
        await new Promise((resolve) => window.setTimeout(resolve, 40 + idx * 25));
        const liveRace = get().arenaRace;
        const liveCand = liveRace?.candidates.find((c) => c.id === entry.id);
        if (!liveRace || liveRace.id !== race.id || !liveCand || liveCand.status === "stopped" || liveCand.status === "discarded") return;
        const finishedAt = Date.now();
        const spend = Number((0.02 + idx * 0.01).toFixed(4));
        const nextCandidates = liveRace.candidates.map((cand) => cand.id === entry.id
          ? {
              ...cand,
              status: liveRace.verifyCommand ? ("verifying" as const) : ("completed" as const),
              finishedAt,
              durationMs: Math.max(40, finishedAt - cand.startedAt),
              estimatedSpendUsd: spend,
              diffStat: { files: 1 + idx, added: 18 + idx * 9, removed: 4 + idx * 2 },
            }
          : cand);
        set({
          arenaRace: { ...liveRace, candidates: nextCandidates },
          threads: get().threads.map((item) => item.sessionId === entry.sessionId
            ? {
                ...item,
                status: "idle",
                lastOutcome: "completed",
                items: [
                  { itemId: `u-${entry.id}`, kind: "userMessage", status: "completed", text: prompt },
                  { itemId: `a-${entry.id}`, kind: "agentMessage", status: "completed", text: `Preview candidate ${entry.label} completed changes in worktree ${entry.worktree.branch}.` },
                ],
              }
            : item),
        });
        syncArenaSpend(entry.sessionId);
        const postCap = get().arenaRace;
        const afterCapCand = postCap?.candidates.find((c) => c.id === entry.id);
        if (postCap && afterCapCand && afterCapCand.status !== "stopped" && afterCapCand.status !== "discarded") {
          await get().scoreArenaCandidate(race.id, entry.id);
        }
        return;
      }
      try {
        await bridge("sendTurn", {
          agentId: "harness",
          sessionId: entry.sessionId,
          text: prompt,
        });
      } catch (err) {
        settleArenaTurn(entry.sessionId, { failed: true, error: describeError("Could not start candidate turn", err) });
      }
    }));
  },
  scoreArenaCandidate: async (raceId, candidateId) => {
    const initial = get().arenaRace;
    const cand = initial?.candidates.find((c) => c.id === candidateId);
    if (!initial || initial.id !== raceId || !cand || cand.status === "discarded") return;

    let diffStat = cand.diffStat;
    if (!get().preview) {
      try {
        const snapshot = await gitSnapshot(cand.worktree.grantId);
        diffStat = diffStatFromSnapshot(snapshot);
      } catch {
        // Non-fatal: keep previous diffStat if git snapshot failed.
      }
    }

    const visual =
      get().browserVisualDiffs[browserViewKey(cand.worktree.path, cand.sessionId)]
      ?? get().browserVisualDiffs[browserViewKey(initial.workspacePath, cand.sessionId)];
    const screenshot = visual?.afterImage ?? cand.screenshot;
    const screenshotUrl = visual?.url ?? cand.screenshotUrl;

    let verification: VerifyWorkspaceResult | undefined = cand.verification;
    if (initial.verifyCommand.trim()) {
      try {
        verification = await bridge<VerifyWorkspaceResult>("verifyWorkspace", {
          agentId: "harness",
          grantId: cand.worktree.grantId,
          command: initial.verifyCommand.trim(),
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
    }

    const latest = get().arenaRace;
    if (!latest || latest.id !== raceId) return;
    const nextCandidates = latest.candidates.map((item) => item.id === candidateId && item.status !== "discarded"
      ? {
          ...item,
          status: item.status === "stopped" ? ("stopped" as const) : ("completed" as const),
          ...(diffStat ? { diffStat } : {}),
          ...(verification ? { verification } : {}),
          ...(screenshot ? { screenshot } : {}),
          ...(screenshotUrl ? { screenshotUrl } : {}),
        }
      : item);
    const ranked = rankArenaCandidates(nextCandidates);
    const topCompleted = ranked.find((item) => item.status === "completed");
    const adopted = nextCandidates.find((item) => item.adopted && item.status !== "discarded");
    const nextWinnerId = adopted
      ? adopted.id
      : topCompleted && (!latest.verifyCommand.trim() || topCompleted.verification?.ok)
        ? topCompleted.id
        : undefined;
    set({
      arenaRace: {
        ...latest,
        candidates: nextCandidates,
        status: settleRaceStatus(nextCandidates, latest.spendCapTripped),
        winnerId: nextWinnerId,
      },
    });
  },
  reverifyArenaCandidate: async (candidateId) => {
    const race = get().arenaRace;
    const cand = race?.candidates.find((item) => item.id === candidateId);
    if (!race || !cand || cand.status === "discarded" || cand.status === "running" || cand.status === "verifying") return;
    set({
      arenaRace: {
        ...race,
        candidates: race.candidates.map((item) => item.id === candidateId ? { ...item, status: "verifying" } : item),
      },
    });
    await get().scoreArenaCandidate(race.id, candidateId);
  },
  stopArenaRace: async () => {
    const race = get().arenaRace;
    if (!race) return;
    const active = race.candidates.filter((c) => c.status === "pending" || c.status === "running" || c.status === "verifying");
    const now = Date.now();
    set({
      arenaRace: {
        ...race,
        status: "stopped",
        candidates: race.candidates.map((c) => c.status === "pending" || c.status === "running" || c.status === "verifying"
          ? { ...c, status: "stopped", finishedAt: c.finishedAt ?? now, durationMs: c.durationMs ?? Math.max(0, now - c.startedAt) }
          : c),
      },
    });
    if (!get().preview) {
      await Promise.allSettled(active.map((c) => bridge("cancelTurn", { sessionId: c.sessionId })));
    }
  },
  inspectArenaCandidate: async (candidateId, options) => {
    const race = get().arenaRace;
    const cand = race?.candidates.find((item) => item.id === candidateId);
    if (!race || !cand) return;
    const tab = options?.openDiff ? "diff" : "changes";
    set({
      arenaOpen: false,
      dockOpen: true,
      inspectorTab: tab,
      dockTab: tab,
      ...(options?.openDiff ? { reviewScope: "all" } : {}),
      browserOpen: false,
      terminalOpen: false,
    });
    await get().selectThread(cand.sessionId);
  },
  inspectArenaLocal: () => {
    const race = get().arenaRace;
    const workspace = race
      ? get().workspaces.find((w) => w.id === race.workspaceId)
      : currentWorkspace(get());
    if (!workspace) return;
    const scope = activeWorkspace(get())?.grantId;
    const localThread = get().threads
      .filter((t) => t.workspacePath === workspace.path && !t.worktree && !t.archived && !t.sideChat)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
    set({
      arenaOpen: false,
      dockOpen: true,
      browserOpen: false,
      terminalOpen: false,
      ...switchDraft(get(), workspace.id, localThread?.sessionId ?? null),
    });
    rescope(get, set, scope);
  },
  compareArenaCandidates: async (firstId, secondId) => {
    const race = get().arenaRace;
    const first = race?.candidates.find((item) => item.id === firstId && item.status !== "discarded");
    const second = race?.candidates.find((item) => item.id === secondId && item.status !== "discarded" && item.id !== firstId);
    if (!race || !first || !second) return;
    set({ arenaOpen: false });
    await get().selectThread(first.sessionId);
    await get().openBeside(second.sessionId);
  },
  adoptArenaCandidate: async (candidateId) => {
    const race = get().arenaRace;
    const cand = race?.candidates.find((item) => item.id === candidateId && item.status !== "discarded");
    const workspace = race ? get().workspaces.find((w) => w.id === race.workspaceId) : undefined;
    if (!race || !cand || !workspace) return;
    const confirmed = await get().confirm({
      title: `Adopt ${cand.label} to ${workspace.name}?`,
      body: "Its commits and uncommitted edits are applied to the workspace folder as uncommitted changes. If any part does not apply cleanly, nothing there changes.",
      confirmLabel: "Adopt to Local",
    });
    if (!confirmed) return;
    if (!get().preview) {
      await gitWorktreeHandoff(cand.worktree.grantId);
    }
    const latest = get().arenaRace;
    if (!latest || latest.id !== race.id) return;
    set({
      arenaRace: {
        ...latest,
        winnerId: cand.id,
        candidates: latest.candidates.map((item) => ({ ...item, adopted: item.id === cand.id })),
      },
    });
    if (!get().preview) void get().refreshGit();
  },
  cherryPickWorktreeChange: async ({ grantId, path, hunk = null, scope, base, candidateId, candidateLabel }) => {
    const result: WorktreeCherryPickResult = get().preview
      ? { path, hunk, alreadyApplied: false, snapshot: get().git ?? MOCK_GIT }
      : await gitWorktreeCherryPick(grantId, path, { hunk, scope, base });
    const key = arenaPickKey(grantId, path, hunk);
    set({
      arenaPickedHunks: {
        ...get().arenaPickedHunks,
        [key]: {
          key,
          grantId,
          path,
          hunk,
          appliedAt: Date.now(),
          ...(candidateId ? { candidateId } : {}),
          ...(candidateLabel ? { candidateLabel } : {}),
        },
      },
    });
    return result;
  },
  discardArenaCandidate: async (candidateId) => {
    const race = get().arenaRace;
    const cand = race?.candidates.find((item) => item.id === candidateId);
    if (!race || !cand || cand.status === "discarded") return;
    if (!get().preview) {
      if (cand.status === "pending" || cand.status === "running") {
        await bridge("cancelTurn", { sessionId: cand.sessionId }).catch(() => {});
      }
      await bridge("deleteSession", { sessionId: cand.sessionId }).catch(() => {});
      await gitWorktreeRemove(cand.worktree.grantId, { deleteBranch: true }).catch(() => {});
    }
    const selected = get().selectedSessionId === cand.sessionId;
    const split = get().split;
    const drafts = { ...get().drafts };
    delete drafts[`thread:${cand.sessionId}`];
    const lineComments = { ...get().lineComments };
    delete lineComments[`thread:${cand.sessionId}`];
    const browserVisualDiffs = { ...get().browserVisualDiffs };
    delete browserVisualDiffs[browserViewKey(cand.worktree.path, cand.sessionId)];
    delete browserVisualDiffs[browserViewKey(race.workspacePath, cand.sessionId)];
    const latest = get().arenaRace;
    const nextCandidates = latest
      ? latest.candidates.map((item) => item.id === cand.id ? { ...item, status: "discarded" as const } : item)
      : [];
    set({
      drafts,
      lineComments,
      browserVisualDiffs,
      threads: get().threads.filter((item) => item.sessionId !== cand.sessionId),
      threadMeta: { ...get().threadMeta, [cand.sessionId]: { ...get().threadMeta[cand.sessionId], deleted: true, archived: true } },
      ...(selected ? switchDraft(get(), race.workspaceId, null) : {}),
      ...(split?.sessionId === cand.sessionId || (selected && split) ? { split: null } : {}),
      ...(latest && latest.id === race.id
        ? {
            arenaRace: {
              ...latest,
              ...(latest.winnerId === cand.id ? { winnerId: undefined } : {}),
              candidates: nextCandidates,
              status: settleRaceStatus(nextCandidates, latest.spendCapTripped),
            },
          }
        : {}),
    });
    scheduleMemory(get);
  },
  discardLosingArenaCandidates: async (keepCandidateId) => {
    const race = get().arenaRace;
    if (!race) return;
    const keepId = keepCandidateId ?? race.winnerId;
    if (!keepId) return;
    const targets = race.candidates.filter((c) => c.status !== "discarded" && c.id !== keepId);
    await Promise.all(targets.map((c) => get().discardArenaCandidate(c.id)));
  },
});
