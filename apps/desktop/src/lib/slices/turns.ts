// The store's selection and turns: selecting, creating and opening threads, split view, sending, stopping and unqueuing turns, approvals and answers, retry and continue, and per-thread session config.
// One slice of `useAppStore`; the state type and shared helpers live in lib/store.ts.
import type { StoreApi } from "zustand";
import { TRANSCRIPT_PAGE_SIZE } from "../../../../../packages/glitter-harness/src/protocol";
import { bridge, gitWorktreeCreate, gitWorktreeRemove, mockWorktree } from "../bridge";
import { parseSkillInvocation } from "../composerText";
import { continuationPrompt } from "../continuation";
import { formatCost } from "../cost";
import { describeError } from "../errors";
import { composePrompt, isTauri, nextAttentionThread, titleFromText, uid } from "../format";
import { orchestratorStart } from "../orchestrator";
import {
  type AgentId,
  type AgentSessionConfig,
  approvalModeForAgent,
  type OrchestratorRoute,
  type Thread,
  type ThreadWorktree,
  type TranscriptItem,
} from "../types";
import {
  type AppStore,
  HARNESS_MODES,
  PREVIEW_REPLY,
  UNGRANTED_ERROR,
  activeWorkspace,
  advanceApprovals,
  agentConfigPatch,
  applyItem,
  applyThreadConfig,
  bufferDelta,
  cacheTokens,
  cancelSession,
  currentThread,
  currentWorkspace,
  defaults,
  deliverApprovalFeedback,
  detectionInFlight,
  detectionSettled,
  draftKey,
  dropApproval,
  finishTurn,
  fitEffort,
  flushDeltas,
  flushDraft,
  message,
  previewReplyBursts,
  previewTimers,
  recordPrompt,
  rescope,
  scheduleMemory,
  sendBusyTurn,
  sentenceAfter,
  settleItems,
  switchDraft,
  threadScope,
  threadSpendUsd,
  trustMirrored,
  versions,
  workspaceThreads,
} from "../store";

type TurnKeys =
  | "setSessionConfig"
  | "openLastThread"
  | "selectThreadAt"
  | "selectAdjacentThread"
  | "openBeside"
  | "focusSplit"
  | "closeSplit"
  | "selectThread"
  | "newThread"
  | "selectNextAttentionThread"
  | "createThread"
  | "sendPrompt"
  | "stopTurn"
  | "unqueueTurn"
  | "pickApprovalScope"
  | "decide"
  | "reclaimApprovalFeedback"
  | "respondUserInput"
  | "retryLast"
  | "continueThread"
  | "stopRecovery";

export const createTurnsSlice = (set: StoreApi<AppStore>["setState"], get: StoreApi<AppStore>["getState"]): Pick<AppStore, TurnKeys> => ({
  setSessionConfig: async (patch) => {
    const state = get();
    const thread = currentThread(state);
    if (state.starting || state.submitting || thread?.status === "running" || thread?.opening || thread?.snapshotPending || thread?.rewindPending) return;
    if (!thread) {
      const key = draftKey(state);
      const previous = state.drafts[key]?.config ?? defaults(state);
      const next = fitEffort({ ...previous, ...patch }, state.models);
      if (patch.modelId !== undefined && patch.orchestrator == null) next.orchestrator = null;
      next.approvalMode = approvalModeForAgent("harness", next.approvalMode);
      set({ drafts: { ...state.drafts, [key]: { text: state.composer, images: state.images, refs: state.contextRefs, config: next } } });
      // A newly picked model is described, so its effort levels show before the thread exists.
      if (patch.modelId) void get().refreshModels();
      return;
    }
    await applyThreadConfig(get, set, thread, patch);
  },

  openLastThread: async () => {
    const state = get();
    const pool = state.showAllWorkspaces ? state.threads : state.threads.filter((thread) => thread.workspacePath === currentWorkspace(state)?.path);
    const last = pool.filter((thread) => !thread.archived).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
    if (last) await get().selectThread(last.sessionId);
  },

  selectThreadAt: async (index) => {
    const target = workspaceThreads(get())[index];
    if (target && target.sessionId !== get().selectedSessionId) await get().selectThread(target.sessionId);
  },
  selectAdjacentThread: async (delta) => {
    const ordered = workspaceThreads(get());
    if (!ordered.length) return;
    const at = ordered.findIndex((thread) => thread.sessionId === get().selectedSessionId);
    const target = ordered[at < 0 ? (delta > 0 ? 0 : ordered.length - 1) : (at + delta + ordered.length) % ordered.length];
    if (target.sessionId !== get().selectedSessionId) await get().selectThread(target.sessionId);
  },
  openBeside: async (sessionId) => {
    const current = get().selectedSessionId;
    if (!current || current === sessionId) return;
    if (!get().threads.some((item) => item.sessionId === sessionId)) return;
    // The thread being left moves to the left pane; the chosen one opens focused.
    await get().selectThread(sessionId);
    if (get().selectedSessionId === sessionId) set({ split: { sessionId: current, side: "left" } });
  },
  focusSplit: async () => {
    const split = get().split;
    if (split) await get().selectThread(split.sessionId);
  },
  closeSplit: () => set({ split: null }),

  selectThread: async (sessionId) => {
    const thread = get().threads.find((item) => item.sessionId === sessionId);
    if (!thread) return;
    const workspace = get().workspaces.find((item) => item.path === thread.workspacePath);
    if (!workspace) return;
    // Choosing the other pane's thread moves focus there and leaves both panes
    // where they are; with no thread to hand back (a draft) the split closes.
    const split = get().split;
    if (split?.sessionId === sessionId) {
      const previous = get().selectedSessionId;
      set({ split: previous ? { sessionId: previous, side: split.side === "left" ? "right" : "left" } : null });
    }
    const workspaceChanged = get().selectedWorkspaceId !== workspace.id;
    const viewChanged = get().selectedSessionId !== sessionId;
    const scope = activeWorkspace(get())?.grantId;
    ++versions.selection;
    ++versions.review;
    if (viewChanged) ++versions.contextXRay;
    set({ ...switchDraft(get(), workspace.id, sessionId), error: null, review: null, reviewError: null, reviewLoading: null, ...(viewChanged ? { browserState: null, browserFrame: null, browserBusy: false, browserError: null, contextXRayOpen: false, contextXRay: null, contextXRayLoading: false, contextXRayError: null } : {}), ...(workspaceChanged || get().reviewScope === "lastTurn" ? { diffTabs: null, diffActive: null } : {}), ...(workspaceChanged ? { git: null, gitError: null, gitGraph: null, gitGraphLoading: null, gitGraphError: null, reviewBase: "" } : {}), threads: get().threads.map((item) => item.sessionId === sessionId ? { ...item, unread: false } : item) });
    scheduleMemory(get);
    if (workspaceChanged) void get().refreshGit();
    else rescope(get, set, scope);
    if (get().preview || thread.opening) return;
    if (thread.opened) {
      void get().refreshTurnSnapshots(sessionId);
      if (!get().models.length) void get().refreshModels();
      return;
    }
    // Same fail-closed rule as every other session entry point: a stale
    // native binding must not let an ungranted workspace keep opening threads.
    const home = threadScope(get(), thread) ?? workspace;
    if (!home.grantId && isTauri()) {
      set({ threads: get().threads.map((item) => item.sessionId === sessionId ? { ...item, error: UNGRANTED_ERROR } : item) });
      return;
    }
    const update = (patch: Partial<Thread>) => set({ threads: get().threads.map((item) => item.sessionId === sessionId ? { ...item, ...patch } : item) });
    update({ opening: true, error: null, ...(thread.items.length ? {} : { historyExhausted: false }) });
    try {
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
      // A reopened thread keeps the app's permission mode; pass it directly and
      // request inline history to avoid per-item IPC storms and a trailing RPC.
      const approvalMode = approvalModeForAgent("harness", thread.config?.approvalMode);
      type ResumeResult = {
        agentConfig?: AgentSessionConfig;
        alreadyOpen?: boolean;
        history?: { cursor: string | null; exhausted: boolean; items?: TranscriptItem[]; routes?: Array<{ turnId: string; route: OrchestratorRoute }> };
      };
      const opened = await bridge<ResumeResult>("resumeSession", {
        agentId: "harness",
        sessionId,
        ...(approvalMode ? { approvalMode } : {}),
        historyLimit: TRANSCRIPT_PAGE_SIZE,
        inlineHistory: true,
      });
      void get().refreshTurnSnapshots(sessionId);
      // A reconnect keeps the window the user already expanded; the page cursor
      // from this resume describes only the newest page.
      const latest = get().threads.find((item) => item.sessionId === sessionId) ?? thread;
      const inlineItems = opened.history?.items;
      const inlineRoutes = opened.history?.routes;
      let mergedItems: TranscriptItem[] | undefined;
      if (inlineItems?.length) {
        const byId = new Map<string, TranscriptItem>();
        for (const existing of latest.items) byId.set(existing.itemId, existing);
        for (const incoming of inlineItems) {
          const prior = byId.get(incoming.itemId);
          byId.set(incoming.itemId, prior ? { ...prior, ...incoming } : incoming);
        }
        mergedItems = [...byId.values()];
      }
      let mergedRoutes = latest.routes;
      if (inlineRoutes?.length) {
        mergedRoutes = { ...latest.routes };
        for (const entry of inlineRoutes) mergedRoutes[entry.turnId] = entry.route;
      }
      const exhausted = opened.history && !thread.items.length ? opened.history.exhausted : latest.historyExhausted;
      const firstUser = exhausted !== false && mergedItems ? mergedItems.find((item) => item.kind === "userMessage" && item.text) : undefined;
      update({
        opened: true,
        config: { ...thread.config, ...agentConfigPatch(opened.agentConfig), agentId: "harness", ...(approvalMode ? { approvalMode } : {}) },
        modes: opened.agentConfig?.modes ?? thread.modes,
        ...(mergedItems ? { items: mergedItems, title: latest.customTitle ? latest.title : firstUser?.text ? titleFromText(firstUser.text) : latest.title } : {}),
        ...(mergedRoutes && inlineRoutes?.length ? { routes: mergedRoutes } : {}),
        ...(opened.history && !thread.items.length ? { historyCursor: opened.history.cursor, historyExhausted: opened.history.exhausted, historyFailed: false, historyLoading: false } : {}),
      });
      // The picker keeps showing the last catalog meanwhile; opening does not wait on it.
      if (get().selectedSessionId === sessionId && !get().models.length) void get().refreshModels();
    } catch (error) {
      update({ error: describeError("Could not open the thread", error), opened: false });
    } finally { update({ opening: false }); }
  },

  newThread: async () => {
    if (get().starting) return;
    const workspace = currentWorkspace(get());
    if (!workspace) { set({ error: "Add a workspace folder first." }); return; }
    if (!workspace.grantId && isTauri() && !get().preview) { set({ error: UNGRANTED_ERROR }); return; }
    // A new thread is the workspace draft until its first send starts the
    // session (sendPrompt → createThread). Starting one here left an empty
    // "New thread" row and a live CLI session behind whenever nothing was sent.
    // The version bump also stops a launch restore from pulling the user back.
    ++versions.selection;
    const scope = activeWorkspace(get())?.grantId;
    if (get().selectedSessionId) {
      const projectKey = `project:${workspace.id}`;
      const next = switchDraft(get(), workspace.id, null);
      // Like a fresh session, the draft starts from the defaults rather than
      // whatever agent or model an earlier draft left behind.
      ++versions.contextXRay;
      set({ ...next, drafts: { ...next.drafts, [projectKey]: { ...next.drafts[projectKey], text: next.composer, images: next.images, config: undefined } }, browserState: null, browserFrame: null, browserBusy: false, browserError: null, contextXRayOpen: false, contextXRay: null, contextXRayLoading: false, contextXRayError: null, error: null });
      scheduleMemory(get);
      if (!get().models.length) void get().refreshModels();
      rescope(get, set, scope);
    }
    set({ restoringSession: null, composerFocus: get().composerFocus + 1 });
  },

  selectNextAttentionThread: async () => {
    const state = get();
    const rank = new Map(state.workspaces.map((workspace, index) => [workspace.path, index]));
    const ordered = state.threads
      .filter((thread) => !thread.archived && !thread.sideChat && rank.has(thread.workspacePath))
      .sort((a, b) => rank.get(a.workspacePath)! - rank.get(b.workspacePath)! || Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || (b.order ?? 0) - (a.order ?? 0));
    const next = nextAttentionThread(ordered, state.selectedSessionId);
    if (next && next.sessionId !== state.selectedSessionId) await get().selectThread(next.sessionId);
  },

  createThread: async () => {
    // Which agent a new thread uses depends on detection; at launch it may still be running.
    // Capture the workspace before that wait. A switch during it used to be
    // overwritten: the version bump happened afterwards, so the new session
    // was created in whichever folder was current and the user was pulled onto it.
    const workspace = currentWorkspace(get());
    if (!workspace) { set({ error: "Add a workspace folder first." }); return null; }
    const versionBeforeDetection = versions.selection;
    if (detectionInFlight) await detectionSettled();
    if (versions.selection !== versionBeforeDetection) return null;
    if (get().starting) return null;
    if (get().selectedWorkspaceId !== workspace.id) return null;
    if (!workspace.grantId && isTauri() && !get().preview) { set({ error: UNGRANTED_ERROR }); return null; }
    const version = ++versions.selection;
    const scope = activeWorkspace(get())?.grantId;
    const sourceKey = draftKey(get());
    const fromProject = !get().selectedSessionId;
    const config = fromProject ? get().drafts[sourceKey]?.config ?? defaults(get()) : defaults(get());
    set({ starting: true, error: null });
    const agentId: AgentId = "harness";
    const approvalMode = approvalModeForAgent(agentId, config.approvalMode);
    try {
      let thread: Thread;
      const existingCount = get().threads.filter((t) => t.workspacePath === workspace.path && /^(New thread|Untitled thread)/.test(t.title)).length;
      const title = existingCount === 0 ? "New thread" : `New thread ${existingCount + 1}`;
      // The worktree exists before the session does, so the agent starts in it.
      // A session that then fails to start takes its empty worktree with it.
      const wanted = fromProject ? get().drafts[sourceKey]?.worktree : undefined;
      const made = !wanted ? undefined : get().preview ? mockWorktree(wanted.base) : await gitWorktreeCreate(workspace.grantId ?? "preview", wanted.base);
      const worktree: ThreadWorktree | undefined = made && { grantId: made.grantId, path: made.path, branch: made.branch, base: made.base, workspaceId: workspace.id };
      const notice = made?.warning ? { notice: { level: "warning" as const, message: made.warning } } : {};
      if (get().preview) {
        thread = { sessionId: `preview-${uid()}`, agentId, workspacePath: workspace.path, worktree, title, order: Date.now(), updatedAt: new Date().toISOString(), status: "idle", unread: false, items: [], opened: true, historyExhausted: true, config: { ...config, agentId, mode: "build" }, modes: HARNESS_MODES, ...notice };
      } else {
        // Only hand over a model the catalog listed.
        const ownModel = get().models.some((model) => model.modelId === config.modelId);
        const mode = config.mode ?? get().agentModes[agentId]?.defaultMode;
        // Orchestrator replaces the manual model and effort. A draft switched in
        // the composer carries its own answer; otherwise Settings decides.
        const orchestrator = config.orchestrator !== undefined ? config.orchestrator ?? undefined : orchestratorStart(get());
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
      await get().applyHarnessFallbacks();
      await get().applyHarnessWorkingStyle();
        let opened: { sessionId: string; agentConfig?: AgentSessionConfig };
        try {
          opened = await bridge<{ sessionId: string; agentConfig?: AgentSessionConfig }>("startSession", { agentId, grantId: worktree?.grantId ?? workspace.grantId ?? undefined, ...(orchestrator ? { orchestrator } : { modelId: ownModel ? config.modelId : undefined, reasoningEffort: config.effort }), ...(mode ? { mode } : {}), ...(approvalMode ? { approvalMode } : {}) });
        } catch (error) {
          if (worktree) await gitWorktreeRemove(worktree.grantId).catch(() => {});
          throw error;
        }
        thread = { sessionId: opened.sessionId, agentId, workspacePath: workspace.path, worktree, title, order: Date.now(), updatedAt: new Date().toISOString(), status: "idle", unread: false, items: [], opened: true, historyExhausted: true, config: { ...config, ...agentConfigPatch(opened.agentConfig), ...(approvalMode ? { approvalMode } : {}), agentId }, modes: opened.agentConfig?.modes, ...notice };
      }
      const opened = { sessionId: thread.sessionId };
      set({ threads: [thread, ...get().threads] });
      scheduleMemory(get);
      if (version === versions.selection) {
        const draft = { text: get().composer, images: get().images, refs: get().contextRefs, config };
        set(switchDraft(get(), workspace.id, opened.sessionId));
        // The Local or Worktree choice stays with the workspace for the next new thread.
        if (fromProject) set({ composer: draft.text, images: draft.images, contextRefs: draft.refs ?? [], drafts: { ...get().drafts, [sourceKey]: { text: "", images: [], refs: [], config, worktree: get().drafts[sourceKey]?.worktree }, [`thread:${opened.sessionId}`]: draft } });
        rescope(get, set, scope);
      }
      return opened.sessionId;
    } catch (error) {
      set({ error: sentenceAfter(describeError("Could not start the thread", error), "Your draft is unchanged.") });
      return null;
    } finally { set({ starting: false }); }
  },

  sendPrompt: async (options) => {
    const initial = get();
    let sessionId = options?.sessionId ?? initial.selectedSessionId;
    const active = initial.threads.find((thread) => thread.sessionId === sessionId);
    if (options?.sessionId && (!active || active.status === "running")) return false;
    const background = sessionId !== initial.selectedSessionId;
    const sourceKey = sessionId ? `thread:${sessionId}` : draftKey(initial);
    const draft = background ? initial.drafts[sourceKey] : undefined;
    const workspace = background ? threadScope(initial, active) : currentWorkspace(initial);
    if (initial.starting || initial.submitting || active?.opening || active?.configPending || active?.snapshotPending || active?.rewindPending) return false;
    // Harness accepts busy sends; preview keeps the Stop-to-send lock.
    const busySend = active?.status === "running" && !initial.preview;
    if (active?.status === "running" && !busySend) return false;
    if (!workspace) { set({ error: "Open a workspace before sending." }); return false; }
    if (background && !draft) return false;
    const rawText = draft?.text ?? initial.composer;
    const text = rawText.trim();
    const images = draft?.images ?? initial.images;
    const refs = draft ? draft.refs ?? [] : initial.contextRefs;
    if (!text && !images.length && !refs.length) return false;
    if (active && initial.spendCapUsd) {
      const spend = threadSpendUsd(initial, active);
      if (spend != null && spend >= initial.spendCapUsd) {
        set({ error: `This thread has reached its estimated spend cap (${formatCost(spend)}). Raise the cap in Settings → Agent or start a new thread.` });
        return false;
      }
    }
    const payload = composePrompt(text, refs);
    // Persist the draft now: a pending debounce firing mid-send would be fine
    // (it reads get() at fire time), but this guarantees it lands before the
    // composer is cleared on success.
    flushDraft(get);
    set({ submitting: true, error: null });
    // The composer empties the moment the message is sent, not when the agent
    // acknowledges it: starting a session or a turn can take seconds, and text
    // left sitting there reads as a send that did not happen. The message is
    // held here and put back if it turns out it never went. Busy sends and the
    // shell escape keep their own text-matched retry handling.
    const held = !busySend ? { text: rawText, images, refs } : null;
    let delivered = false;
    if (held) {
      set({ ...(!background ? { composer: "", images: [], contextRefs: [] } : {}), drafts: { ...initial.drafts, [sourceKey]: { ...initial.drafts[sourceKey], text: "", images: [], refs: [] } }, ...(!sessionId && initial.selectedWorkspaceId ? { pendingSend: { workspaceId: initial.selectedWorkspaceId, text: text || payload, images } } : {}) });
    }
    const putBack = () => {
      if (!held || delivered) return;
      const key = sessionId ? `thread:${sessionId}` : sourceKey;
      const live = get();
      if (draftKey(live) === key) {
        if (!live.composer && !live.images.length && !live.contextRefs.length) set({ composer: held.text, images: held.images, contextRefs: held.refs });
      } else if (!live.drafts[key]?.text && !live.drafts[key]?.images?.length) {
        set({ drafts: { ...live.drafts, [key]: { ...live.drafts[key], text: held.text, images: held.images, refs: held.refs } } });
      }
      scheduleMemory(get);
    };
    try {
      if (!sessionId) {
        // The session belongs to this send even if the user has moved to another
        // thread while it started: the message follows it there instead of being
        // stranded in the workspace draft.
        sessionId = held ? await get().createThread().finally(() => set({ pendingSend: null })) : await get().createThread();
      }
      if (!sessionId) return false;
      const thread = get().threads.find((item) => item.sessionId === sessionId);
      // Say why it did not open when the open attempt recorded a reason: the
      // generic line hid a fork that the native side had refused to bind.
      if (!thread?.opened && !get().preview) throw new Error(thread?.error || "Thread is not open. Select it again to reconnect before sending.");
      await get().applyHarnessRules();
      await get().applyHarnessLimits();
      await get().applyHarnessHooks();
      await get().applyHarnessDiagnostics();
      await get().applyDoneContracts();
      await get().applyHarnessFallbacks();
      await get().applyHarnessWorkingStyle();
      // A leading `/selector` invokes a session skill for real: the typed
      // spelling matches the catalog verbatim (unknown stays plain text),
      // and the invocation travels as a structured skill part.
      const invocation = parseSkillInvocation(text);
      const skill = thread && invocation
        ? (thread.skills ?? []).find((row) => row.selector.replace(/^\//, "").toLowerCase() === invocation.selector.replace(/^\//, "").toLowerCase())
        : undefined;
      const skillPart = skill ? { selector: skill.selector, ...(invocation!.args ? { arguments: invocation!.args } : {}) } : undefined;
      if (busySend && thread) {
        await sendBusyTurn(sessionId, options?.disposition ?? "queue", skillPart ? composePrompt("", refs) : payload, text, images, skillPart, thread.agentId, options?.shape);
        return true;
      }
      const previousOutcome = thread?.lastOutcome;
      const userItem: TranscriptItem = { itemId: uid(), kind: "userMessage", status: "completed", text: text || payload, images, refs, recordedAt: new Date().toISOString(), optimistic: !get().preview, ...(get().preview ? { turnId: `preview-turn-${uid()}` } : {}) };
      set({ threads: get().threads.map((item) => item.sessionId === sessionId ? { ...applyItem(item, userItem), status: "running", error: null, activeTurnId: get().preview ? userItem.turnId : null, cancelRequested: false, activity: "working", lastOutcome: undefined, recoveryDismissed: false, turnStartedAt: Date.now(), turnStartOutput: item.usage?.outputTokens ?? 0, turnStartPrompt: item.usage?.promptTokens ?? 0, turnStartCache: cacheTokens(item.usage), turnStats: undefined, tokenSpeed: undefined, turnCalls: [], ...(options?.resetTaskState ? { goal: null } : {}) } : item) });
      try {
        if (get().preview) {
          // The preview streams a reply through the same delta path as the host
          // (bursty chunks, buffered per frame) so reveal and scroll motion can be
          // seen and tuned without a provider.
          const id = sessionId;
          const replyId = uid();
          const bursts = previewReplyBursts(PREVIEW_REPLY);
          let next = 0;
          const running = () => get().threads.find((item) => item.sessionId === id)?.status === "running";
          const finish = () => {
            previewTimers.delete(id);
            flushDeltas();
            set({ threads: get().threads.map((item) => item.sessionId === id && item.status === "running" ? { ...applyItem(item, { itemId: replyId, kind: "agentMessage", status: "completed", turnId: userItem.turnId, recordedAt: new Date().toISOString(), text: PREVIEW_REPLY }), status: "idle", lastTurnId: userItem.turnId, lastOutcome: "completed", activeTurnId: null, unread: get().selectedSessionId !== id, activity: undefined } : item) });
          };
          const tick = () => {
            if (!running()) { previewTimers.delete(id); return; }
            if (next >= bursts.length) { finish(); return; }
            const burst = bursts[next++];
            for (const delta of burst.chunks) bufferDelta({ sessionId: id, itemId: replyId, delta });
            previewTimers.set(id, window.setTimeout(tick, burst.wait));
          };
          previewTimers.set(id, window.setTimeout(() => {
            if (!running()) { previewTimers.delete(id); return; }
            set({ threads: get().threads.map((item) => item.sessionId === id ? applyItem(item, { itemId: replyId, kind: "agentMessage", status: "inProgress", turnId: userItem.turnId, text: "" }) : item) });
            tick();
          }, 1400));
        } else {
          const result = await bridge<{ turnId: string; deduped?: boolean }>("sendTurn", { agentId: "harness", sessionId, text: skillPart ? composePrompt("", refs) : payload, reasoningEffort: thread?.config?.effort, images: images.map(({ mediaType, base64Data }) => ({ mediaType, base64Data })), ...(skillPart ? { skill: skillPart } : {}), ...(options?.shape ? { forcedShape: options.shape } : {}), ...(options?.continueTask ? { continueTask: true } : {}) });
          const latest = get().threads.find((item) => item.sessionId === sessionId);
          if (latest?.status === "running" && latest.lastTurnId !== result.turnId) {
            set({ threads: get().threads.map((item) => item.sessionId === sessionId ? { ...item, activeTurnId: result.turnId, pendingTurnKey: null, notice: result.deduped ? { level: "info", message: "Resumed the pending turn instead of sending a duplicate." } : item.notice } : item) });
            if (latest.cancelRequested) await cancelSession(sessionId, result.turnId);
          } else {
            set({ threads: get().threads.map((item) => item.sessionId === sessionId ? { ...item, pendingTurnKey: null } : item) });
          }
        }
        recordPrompt(workspace.id, text);
        delivered = true;
      } catch (error) {
        // The classified reason (host detail + recovery) belongs on screen —
        // the title alone used to answer "what happened" with "Send failed".
        set({ threads: get().threads.map((item) => item.sessionId === sessionId ? { ...item, items: item.items.filter((entry) => entry.itemId !== userItem.itemId), status: "error", activeTurnId: null, pendingTurnKey: null, cancelRequested: false, activity: undefined, error: describeError("Send failed", error), lastOutcome: previousOutcome } : item) });
        // The catalog moved under us: refresh it so the next pick is real.
        if ((error as Error & { code?: string })?.code === "skillNotFound") void get().refreshSkills(sessionId).catch(() => {});
      }
    } catch (error) { set({ error: describeError("Send failed", error) }); }
    finally { putBack(); set({ submitting: false }); }
    return delivered;
  },

  stopTurn: async () => {
    const thread = currentThread(get());
    if (!thread || thread.status !== "running" || thread.cancelRequested) return;
    set({ threads: get().threads.map((item) => item.sessionId === thread.sessionId ? { ...item, cancelRequested: true, error: null,
      approvalFeedback: item.approvalFeedback?.map((entry) => entry.state === "queued" ? { ...entry, state: "failed" as const, error: "Turn stopped. Feedback was not sent." } : entry),
    } : item) });
    if (get().preview) {
      window.clearTimeout(previewTimers.get(thread.sessionId));
      previewTimers.delete(thread.sessionId);
      set({ threads: get().threads.map((item) => item.sessionId === thread.sessionId ? {
        ...item,
        ...finishTurn(item, item.activeTurnId ?? item.lastTurnId),
        status: "idle",
        lastOutcome: "cancelled",
        activeTurnId: null,
        lastTurnId: item.activeTurnId ?? item.lastTurnId,
        pendingApproval: null,
        queuedApprovals: [],
        cancelRequested: false,
        activity: undefined,
        items: settleItems(item.items, "cancelled", true),
      } : item) });
    } else {
      // Stop drains the queue too: queued turns would otherwise launch the
      // moment the active turn dies, contradicting the user's stop.
      const queued = thread.queuedTurns ?? [];
      if (queued.length) {
        await Promise.allSettled(queued.map((entry) => bridge("unqueueTurn", { sessionId: thread.sessionId, turnId: entry.turnId, agentId: thread.agentId })));
        set({ threads: get().threads.map((item) => item.sessionId === thread.sessionId ? { ...item, queuedTurns: [] } : item) });
      }
      await cancelSession(thread.sessionId, thread.activeTurnId ?? undefined);
      // If the stop never reached the host (cancel delivery failed, no terminal event coming),
      // don't strand the thread: park it idle with the key retained so the next send dedupes.
      const stuck = get().threads.find((item) => item.sessionId === thread.sessionId);
      if (stuck?.status === "running" && !stuck.cancelRequested) {
        const parked = stuck.pendingTurnKey
          ? "Stop may not have reached the agent. Retry is safe — it resumes the pending turn."
          : "Stop may not have reached the agent. Check the thread before retrying.";
        set({ threads: get().threads.map((item) => item.sessionId === thread.sessionId ? { ...item, status: "idle", activity: undefined, error: parked, notice: null } : item) });
      }
    }
  },

  unqueueTurn: async (turnId) => {
    const thread = currentThread(get());
    if (!thread || get().preview) return;
    if (!(thread.queuedTurns ?? []).some((entry) => entry.turnId === turnId)) return;
    try {
      await bridge("unqueueTurn", { sessionId: thread.sessionId, turnId, agentId: thread.agentId });
      set({ threads: get().threads.map((item) => item.sessionId === thread.sessionId ? { ...item, queuedTurns: (item.queuedTurns ?? []).filter((entry) => entry.turnId !== turnId) } : item) });
    } catch (error) {
      // A failed reclaim usually means the turn already launched: its
      // turnStarted event promotes it, so the entry is left to reconcile.
      set({ threads: get().threads.map((item) => item.sessionId === thread.sessionId ? { ...item, notice: { level: "warning", message: describeError("Could not reclaim the queued turn", error) } } : item) });
    }
  },

  pickApprovalScope: (approvalId, choiceId) => {
    set({ threads: get().threads.map((item) => item.pendingApproval?.approvalId === approvalId ? { ...item, approvalScope: { approvalId, choiceId } } : item) });
  },

  decide: async (approvalId, choiceId, feedback) => {
    const thread = get().threads.find((item) => item.pendingApproval?.approvalId === approvalId || item.queuedApprovals?.some((queued) => queued.approvalId === approvalId));
    if (!thread || thread.approvalPending || thread.cancelRequested) return;
    const approval = [thread.pendingApproval, ...(thread.queuedApprovals ?? [])].find((request) => request?.approvalId === approvalId);
    const choice = approval?.availableChoices.find((option) => option.choiceId === choiceId);
    if (!choice || (approval?.expiresAt != null && approval.expiresAt <= Date.now())) return;
    const explanation = choice.decision.startsWith("denied") ? feedback?.trim() : undefined;
    const update = (patch: Partial<Thread>) => set({ threads: get().threads.map((item) => item.sessionId === thread.sessionId ? { ...item, ...patch } : item) });
    const settle = () => set({ threads: get().threads.map((item) => {
      if (item.sessionId !== thread.sessionId) return item;
      return item.pendingApproval?.approvalId === approvalId ? advanceApprovals(item) : dropApproval(item, approvalId).thread;
    }) });
    update({ approvalPending: true, error: null });
    try {
      if (!choice.decision.startsWith("denied")) await get().applyHarnessRules();
      if (!get().preview) await bridge("decideApproval", { approvalId, choiceId, sessionId: thread.sessionId });
      settle();
      if (explanation) {
        set({ threads: get().threads.map((item) => item.sessionId === thread.sessionId ? {
          ...item, approvalFeedback: [...(item.approvalFeedback ?? []), { id: uid(), text: explanation, state: "queued" as const }],
        } : item) });
        await deliverApprovalFeedback(thread.sessionId);
      }
    } catch (error) {
      if (/no (longer )?pending approval/i.test(message(error))) {
        // Decided elsewhere (or already settled): drop it and surface the next waiter.
        set({ threads: get().threads.map((item) => item.sessionId === thread.sessionId ? { ...dropApproval(item, approvalId).thread, notice: { level: "info", message: "That approval was already resolved." } } : item) });
      } else update({ error: sentenceAfter(describeError("Approval failed", error), "Try again or stop the turn.") });
    }
    finally { update({ approvalPending: false }); }
  },

  reclaimApprovalFeedback: (sessionId, id) => {
    const state = get();
    const thread = state.threads.find((item) => item.sessionId === sessionId);
    const feedback = thread?.approvalFeedback?.find((entry) => entry.id === id);
    if (!feedback || feedback.state === "sending") return;
    const key = `thread:${sessionId}`;
    const selected = state.selectedSessionId === sessionId;
    const draft = selected ? { text: state.composer, images: state.images, refs: state.contextRefs } : state.drafts[key];
    const text = [draft?.text, feedback.text].filter(Boolean).join("\n\n");
    set({ ...(selected ? { composer: text } : {}),
      drafts: { ...state.drafts, [key]: { ...state.drafts[key], ...draft, text, images: draft?.images ?? [] } },
      threads: state.threads.map((item) => item.sessionId === sessionId ? { ...item, approvalFeedback: item.approvalFeedback?.filter((entry) => entry.id !== id) } : item),
    });
    scheduleMemory(get);
  },

  respondUserInput: async (sessionId, userInputId, response) => {
    const thread = get().threads.find((item) => item.sessionId === sessionId);
    if (!thread || thread.userInputPending || !thread.userInputs?.some((request) => request.userInputId === userInputId)) return;
    const update = (patch: Partial<Thread>) => set({ threads: get().threads.map((item) => item.sessionId === sessionId ? { ...item, ...patch } : item) });
    update({ userInputPending: userInputId, error: null });
    try {
      await get().applyHarnessRules();
      await get().applyHarnessLimits();
      await get().applyHarnessHooks();
      await get().applyHarnessDiagnostics();
      await get().applyDoneContracts();
      await get().applyHarnessFallbacks();
      await get().applyHarnessWorkingStyle();
      if (!get().preview) await bridge("respondUserInput", { sessionId, userInputId, response });
      update({ userInputs: get().threads.find((item) => item.sessionId === sessionId)?.userInputs?.filter((request) => request.userInputId !== userInputId) });
    } catch (error) { update({ error: sentenceAfter(describeError("Could not respond", error), "Your answer is retained; retry or cancel the question.") }); }
    finally { update({ userInputPending: undefined }); }
  },

  retryLast: async () => {
    const thread = currentThread(get());
    if (!thread || thread.status === "running" || get().submitting) return;
    const last = [...thread.items].reverse().find((item) => item.kind === "userMessage");
    if (!last?.text && !last?.images?.length && !last?.refs?.length) return;
    set({ composer: last.text ?? "", images: last.images ?? [], contextRefs: last.refs ?? [] });
    await get().sendPrompt({ resetTaskState: true });
  },
  continueThread: async () => {
    const thread = currentThread(get());
    if (!thread || thread.status === "running" || thread.opening || get().submitting || thread.recoveryDismissed) return;
    if (!thread.opened && !get().preview) {
      await get().selectThread(thread.sessionId);
      const reopened = currentThread(get());
      if (!reopened?.opened || reopened.sessionId !== thread.sessionId || reopened.status === "running" || get().submitting) return;
    }
    set({ composer: continuationPrompt(thread.agentId, thread.lastOutcome), images: [], contextRefs: [] });
    await get().sendPrompt({ sessionId: thread.sessionId, continueTask: true });
  },
  stopRecovery: () => {
    const thread = currentThread(get());
    if (!thread || thread.status === "running" || thread.lastOutcome !== "interrupted" || thread.recoveryDismissed) return;
    set({ threads: get().threads.map((item) => item.sessionId === thread.sessionId ? { ...item, recoveryDismissed: true } : item) });
    scheduleMemory(get);
  },
});
