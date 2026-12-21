// The store's thread management: rename, pin, order, archive, delete, fork, side chat, edit-and-resend, rewind, compaction, history paging, delegated children and turn snapshots.
// One slice of `useAppStore`; the state type and shared helpers live in lib/store.ts.
import { resendLesson } from "../lessons";
import type { StoreApi } from "zustand";
import { browserViewKey } from "../../../../../packages/glitter-harness/src/browser-types";
import { TRANSCRIPT_PAGE_SIZE } from "../../../../../packages/glitter-harness/src/protocol";
import { mergeHistoryItems, messageRewindBoundary } from "../agent";
import { bridge, gitSnapshot, gitWorktreeBranchStep, restoreTurnSnapshot, rewindSnapshotStep, turnSnapshots } from "../bridge";
import { describeError } from "../errors";
import { uid } from "../format";
import { type SessionPreview, type Thread, type TranscriptItem } from "../types";
import {
  type AppStore,
  UNGRANTED_ERROR,
  activeWorkspace,
  cancelThreadTurns,
  currentThread,
  deletingThreads,
  rescope,
  runGitMutation,
  scheduleMemory,
  switchDraft,
  threadScope,
  versions,
} from "../store";

type ThreadKeys =
  | "renameThread"
  | "setThreadLocal"
  | "pinThread"
  | "setThreadUnread"
  | "swapThreadOrder"
  | "reorderThreads"
  | "archiveThread"
  | "deleteThread"
  | "forkThread"
  | "openSideChat"
  | "closeSideChat"
  | "editAndResend"
  | "rewindToMessage"
  | "rewindLast"
  | "compactThread"
  | "loadEarlierHistory"
  | "childSession"
  | "openChild"
  | "forkChildThread"
  | "closeChild"
  | "refreshTurnSnapshots"
  | "restoreSnapshot"
  | "rewindToStep"
  | "stepTimelineTarget"
  | "stepTimelineBranching"
  | "stepTimelineError"
  | "openStepTimeline"
  | "closeStepTimeline"
  | "branchFromStep";

export const createThreadsSlice = (set: StoreApi<AppStore>["setState"], get: StoreApi<AppStore>["getState"]): Pick<AppStore, ThreadKeys> => ({
  renameThread: (sessionId, title) => {
    const next = title.replace(/\s+/g, " ").trim();
    if (!next) return;
    const previous = get().threads.find((item) => item.sessionId === sessionId);
    if (!previous || (previous.title === next && previous.customTitle)) return;
    set({ threads: get().threads.map((item) => item.sessionId === sessionId ? { ...item, title: next, customTitle: true } : item) });
    scheduleMemory(get);
    void bridge("setSessionMetadata", { sessionId, title: next, customTitle: true }).catch((error) => {
      set({ threads: get().threads.map((item) => item.sessionId === sessionId && item.title === next && item.customTitle ? { ...item, title: previous.title, customTitle: previous.customTitle } : item), error: describeError("Could not rename the thread", error) });
      scheduleMemory(get);
    });
  },

  setThreadLocal: (sessionId, patch) => {
    set({ threads: get().threads.map((thread) => thread.sessionId === sessionId ? { ...thread, ...patch } : thread) });
    scheduleMemory(get);
  },

  pinThread: (sessionId) => {
    const previous = get().threads.find((thread) => thread.sessionId === sessionId);
    if (!previous) return;
    const pinned = !previous.pinned;
    set({ threads: get().threads.map((thread) => thread.sessionId === sessionId ? { ...thread, pinned } : thread) });
    scheduleMemory(get);
    void bridge("setSessionMetadata", { sessionId, pinned }).catch((error) => {
      set({ threads: get().threads.map((thread) => thread.sessionId === sessionId && thread.pinned === pinned ? { ...thread, pinned: previous.pinned } : thread), error: describeError("Could not update the thread pin", error) });
      scheduleMemory(get);
    });
  },

  setThreadUnread: (sessionId, unread) => {
    set({ threads: get().threads.map((thread) => thread.sessionId === sessionId ? { ...thread, unread } : thread) });
    scheduleMemory(get);
  },

  swapThreadOrder: (sessionId, otherId) => {
    const threads = get().threads;
    const a = threads.find((thread) => thread.sessionId === sessionId);
    const b = threads.find((thread) => thread.sessionId === otherId);
    if (!a || !b) return;
    const aOrder = a.order ?? 0;
    const bOrder = b.order ?? 0;
    // Equal keys can't be swapped; nudge the moved thread just past its neighbour instead.
    const nextA = aOrder === bOrder ? bOrder + (threads.indexOf(a) > threads.indexOf(b) ? 1 : -1) : bOrder;
    const nextB = aOrder === bOrder ? bOrder : aOrder;
    set({ threads: threads.map((thread) => thread.sessionId === sessionId ? { ...thread, order: nextA } : thread.sessionId === otherId ? { ...thread, order: nextB } : thread) });
    scheduleMemory(get);
    for (const [id, order] of [[sessionId, nextA], [otherId, nextB]] as const) void bridge("setSessionMetadata", { sessionId: id, order }).catch((error) => set({ error: describeError("Could not save the thread order", error) }));
  },

  reorderThreads: (sessionIds) => {
    // Order keys sort descending, so walking the dropped list downward and
    // handing out decreasing keys reproduces exactly what the user sees.
    const base = Date.now();
    const orders = new Map(sessionIds.map((sessionId, index) => [sessionId, base - index]));
    set({ threads: get().threads.map((thread) => orders.has(thread.sessionId) ? { ...thread, order: orders.get(thread.sessionId) } : thread) });
    scheduleMemory(get);
    for (const [sessionId, order] of orders) void bridge("setSessionMetadata", { sessionId, order }).catch((error) => set({ error: describeError("Could not save the thread order", error) }));
  },

  archiveThread: (sessionId, archived = true) => {
    const apply = () => {
      const current = get();
      const selected = current.selectedSessionId === sessionId;
      const scope = activeWorkspace(current)?.grantId;
      // Archiving hides a thread from the sidebar but keeps it, so a live turn is
      // deliberately left running: it still streams into the transcript and its
      // approval cards stay answerable while the thread is restored.
      const split = current.split;
      set({
        threads: get().threads.map((thread) => thread.sessionId === sessionId ? { ...thread, archived } : thread),
        ...(selected && archived ? switchDraft(get(), get().selectedWorkspaceId, null) : {}),
        ...(archived && (split?.sessionId === sessionId || (selected && split)) ? { split: null } : {}),
      });
      scheduleMemory(get);
      rescope(get, set, scope);
      // The other pane takes the whole view when the focused thread leaves it.
      if (archived && selected && split && split.sessionId !== sessionId) void get().selectThread(split.sessionId);
    };
    void bridge("setSessionMetadata", { sessionId, archived }).then(apply).catch((error) => set({ error: describeError("Could not update the thread archive", error) }));
  },

  deleteThread: async (sessionId) => {
    if (deletingThreads.has(sessionId)) return;
    const removed = get().threads.find((thread) => thread.sessionId === sessionId);
    if (!removed) return;
    deletingThreads.add(sessionId);
    try {
      if (!get().preview) {
        await cancelThreadTurns([removed]);
        await bridge("deleteSession", { sessionId });
      }
    } catch (error) {
      set({ error: describeError("Could not delete the thread. Retry deletion", error) });
      deletingThreads.delete(sessionId);
      return;
    }
    deletingThreads.delete(sessionId);
    const selected = get().selectedSessionId === sessionId;
    const scope = activeWorkspace(get())?.grantId;
    const drafts = { ...get().drafts };
    delete drafts[`thread:${sessionId}`];
    const lineComments = { ...get().lineComments };
    delete lineComments[`thread:${sessionId}`];
    const next = selected ? switchDraft(get(), get().selectedWorkspaceId, null) : null;
    const split = get().split;
    const browserVisualDiffs = { ...get().browserVisualDiffs };
    delete browserVisualDiffs[browserViewKey(removed.workspacePath, sessionId)];
    set({
      lineComments,
      threads: get().threads.filter((thread) => thread.sessionId !== sessionId),
      drafts,
      browserVisualDiffs,
      threadMeta: { ...get().threadMeta, [sessionId]: { ...get().threadMeta[sessionId], deleted: true, archived: true } },
      ...next,
      ...(selected && get().inspectorTab === "visual" ? { inspectorTab: "changes", dockTab: "changes" } : {}),
      ...(split?.sessionId === sessionId || (selected && split) ? { split: null } : {}),
    });
    scheduleMemory(get);
    rescope(get, set, scope);
    if (selected && split && split.sessionId !== sessionId) void get().selectThread(split.sessionId);
  },

  forkThread: async (sessionId, options) => {
    const source = get().threads.find((thread) => thread.sessionId === sessionId);
    if (!source) return null;
    if (source.status === "running") { set({ error: "Wait for the turn to finish before forking this thread." }); return null; }
    const preview = get().preview;
    const cutTurnId = options?.cutTurnId;
    try {
      const opened = preview ? { sessionId: `preview-${uid()}` } : await bridge<{ sessionId: string }>("forkSession", { agentId: "harness", sessionId, ...(cutTurnId ? { cutTurnId } : {}) });
      // A fork shares its source's worktree and restores no files; the clone's
      // transcript loads through the normal resume path when it is selected.
      const cutItems = () => {
        if (!cutTurnId) return [...source.items];
        const at = source.items.findIndex((item) => item.turnId === cutTurnId);
        return at < 0 ? [...source.items] : source.items.slice(0, at);
      };
      const fork: Thread = {
        sessionId: opened.sessionId,
        agentId: source.agentId,
        workspacePath: source.workspacePath,
        worktree: source.worktree,
        title: source.title ? `${source.title} (fork)` : "Fork",
        order: Date.now(),
        updatedAt: new Date().toISOString(),
        status: "idle",
        unread: false,
        items: preview ? cutItems() : [],
        opened: preview,
        historyExhausted: preview,
        config: { ...source.config },
        modes: source.modes,
        forkedFrom: { sessionId: source.sessionId, title: source.title || "Untitled thread", ...(cutTurnId ? { cutTurnId } : {}), ...(options?.firstMessage ? { firstMessage: true } : {}) },
      };
      set({ threads: [fork, ...get().threads] });
      scheduleMemory(get);
      await get().selectThread(opened.sessionId);
      return opened.sessionId;
    } catch (error) {
      set({ error: describeError("Could not fork the thread", error) });
      return null;
    }
  },

  openSideChat: async (sessionId) => {
    const source = get().threads.find((thread) => thread.sessionId === sessionId);
    if (!source) return null;
    if (source.status === "running") { set({ error: "Wait for the turn to finish before opening a side chat." }); return null; }
    const preview = get().preview;
    try {
      const opened = preview
        ? { sessionId: `preview-${uid()}` }
        : await bridge<{ sessionId: string }>("forkSession", { agentId: "harness", sessionId, sideChat: true });
      const title = `Side chat · ${source.title}`.slice(0, 200);
      const sideChat: Thread = {
        sessionId: opened.sessionId,
        agentId: "harness",
        workspacePath: source.workspacePath,
        worktree: source.worktree,
        title,
        customTitle: true,
        order: Date.now(),
        updatedAt: new Date().toISOString(),
        status: "idle",
        unread: false,
        items: preview ? [...source.items] : [],
        opened: preview,
        historyExhausted: preview,
        config: { ...source.config, mode: "plan", orchestrator: null },
        modes: source.modes,
        sideChat: true,
        sideChatOf: { sessionId: source.sessionId, title: source.title },
      };
      set({ threads: [sideChat, ...get().threads] });
      scheduleMemory(get);
      await get().selectThread(opened.sessionId);
      return opened.sessionId;
    } catch (error) {
      set({ error: describeError("Could not open a side chat", error) });
      return null;
    }
  },

  closeSideChat: async (sessionId) => {
    const thread = get().threads.find((item) => item.sessionId === sessionId);
    if (!thread?.sideChat) return;
    const confirmed = await get().confirm({
      title: "Close this side chat?",
      body: "Its conversation is permanently deleted. The thread it came from and its history are unchanged.",
      confirmLabel: "Close side chat",
    });
    if (!confirmed) return;
    const sourceId = thread.sideChatOf?.sessionId;
    await get().deleteThread(sessionId);
    if (get().threads.some((item) => item.sessionId === sessionId)) return;
    if (sourceId && get().threads.some((item) => item.sessionId === sourceId)) await get().selectThread(sourceId);
  },

  editAndResend: async (sessionId, turnId, value, images, refs) => {
    const source = get().threads.find((thread) => thread.sessionId === sessionId);
    if (!source || !turnId) return;
    // Editing branches the conversation: fork before the edited turn, then send
    // the revision in the fork, so the original thread keeps its history.
    // Only a complete window can prove the edited message is the thread's first.
    const firstMessage = source.historyExhausted !== false && source.items.find((item) => item.kind === "userMessage")?.turnId === turnId;
    const forkedId = await get().forkThread(sessionId, { cutTurnId: turnId, firstMessage });
    if (!forkedId) return;
    const revision = { text: value, images: images ?? [], refs: refs ?? [] };
    const key = `thread:${forkedId}`;
    set((state) => ({
      drafts: { ...state.drafts, [key]: { ...state.drafts[key], ...revision } },
      ...(state.selectedSessionId === forkedId ? { composer: value, images: revision.images, contextRefs: revision.refs } : {}),
    }));
    scheduleMemory(get);
    const sent = await get().sendPrompt({ sessionId: forkedId, resetTaskState: true });
    // The resent turn may end with an offer to keep the correction as a lesson (Differentiation 7.2).
    const lesson = resendLesson(value);
    const resentTurnId = get().threads.find((thread) => thread.sessionId === forkedId)?.activeTurnId;
    if (sent && lesson && resentTurnId) get().offerLesson(forkedId, { ...lesson, turnId: resentTurnId, state: "open" });
  },

  rewindToMessage: async (sessionId, itemId, options) => {
    const state = get();
    const thread = state.threads.find((item) => item.sessionId === sessionId);
    if (!thread || thread.status === "running" || state.submitting || thread.rewindPending) return;
    const item = thread.items.find((entry) => entry.itemId === itemId);
    if (!item || item.kind !== "userMessage") return;
    const boundary = messageRewindBoundary(thread, itemId);
    if ("error" in boundary) { set({ error: boundary.error }); return; }
    const restoreFiles = Boolean(options?.restoreFiles);
    const snapshot = thread.snapshots?.[boundary.turnId];
    if (restoreFiles && (!snapshot || snapshot.state !== "ready" || !snapshot.files.length)) {
      set({ error: "This turn has no saved file state to restore." });
      return;
    }
    if (restoreFiles) {
      const confirmed = await state.confirm({
        title: "Rewind and restore files?",
        body: "The conversation forks before this message, and the files this turn changed return to their state before it. Every affected file must still match the saved state; otherwise nothing is restored and only the conversation is rewound.",
        confirmLabel: "Rewind and restore",
      });
      if (!confirmed) return;
    }
    const update = (patch: Partial<Thread>) => set({ threads: get().threads.map((entry) => entry.sessionId === sessionId ? { ...entry, ...patch } : entry) });
    update({ rewindPending: itemId });
    try {
      // The file restore runs first, while the source is the selected thread:
      // the fork then opens the new conversation on the restored files.
      let restored = false;
      if (restoreFiles) restored = await get().restoreSnapshot(sessionId, boundary.turnId, { confirmed: true });
      const forkedId = await get().forkThread(sessionId, { cutTurnId: boundary.turnId });
      if (!forkedId) {
        if (restored) set({ error: "Files were restored to before this turn, but the conversation could not be forked." });
        return;
      }
      set({ composer: item.text ?? "", images: item.images ?? [], contextRefs: item.refs ?? [] });
      if (restoreFiles && !restored) {
        const reason = get().threads.find((entry) => entry.sessionId === sessionId)?.snapshotError?.message;
        set({ error: `The conversation was rewound, but files were not restored${reason ? `: ${reason}` : "."}` });
      }
    } finally {
      update({ rewindPending: undefined });
    }
  },

  rewindLast: async () => {
    const thread = currentThread(get());
    if (!thread) return;
    const last = [...thread.items].reverse().find((item) => item.kind === "userMessage" && !item.optimistic);
    if (!last) { set({ error: "There is no message to rewind to." }); return; }
    await get().rewindToMessage(thread.sessionId, last.itemId);
  },

  compactThread: async () => {
    const thread = currentThread(get());
    if (!thread || get().preview || thread.status === "running") return;
    set({ threads: get().threads.map((item) => item.sessionId === thread.sessionId ? { ...item, notice: { level: "info", message: "Compacting context…", key: "compacting" } } : item) });
    try {
      const result = await bridge<{ status: string; reason?: string }>("compactSession", { agentId: "harness", sessionId: thread.sessionId });
      if (result.status === "noop") {
        const reason = result.reason === "no_compactable_history" ? "no compactable history yet" : result.reason ?? "nothing to do";
        set({ threads: get().threads.map((item) => item.sessionId === thread.sessionId ? { ...item, notice: { level: "info", message: `Already compact: ${reason}.` } } : item) });
        return;
      }
    } catch (error) {
      set({ threads: get().threads.map((item) => item.sessionId === thread.sessionId ? { ...item, ...(item.notice?.key === "compacting" ? { notice: null } : {}), error: describeError("Could not compact the thread", error) } : item) });
    }
  },

  loadEarlierHistory: async (sessionId) => {
    const thread = get().threads.find((item) => item.sessionId === sessionId);
    if (!thread || thread.historyLoading || get().preview) return;
    const before = thread.historyCursor;
    if (!before) return;
    const update = (patch: Partial<Thread>) => set({ threads: get().threads.map((item) => item.sessionId === sessionId ? { ...item, ...patch } : item) });
    update({ historyLoading: true, historyFailed: false });
    try {
      const page = await bridge<{ items: TranscriptItem[]; exhausted: boolean }>("sessionHistory", { agentId: "harness", sessionId, before, limit: TRANSCRIPT_PAGE_SIZE });
      const live = get().threads.find((item) => item.sessionId === sessionId);
      if (!live) return;
      // A live checklist may already be here. Its saved page supplies its
      // position while the fresher copy supplies its contents.
      update({
        items: mergeHistoryItems(live.items, page.items),
        historyLoading: false,
        historyFailed: false,
        historyExhausted: page.exhausted,
        historyCursor: page.exhausted ? null : page.items[0]?.itemId ?? live.historyCursor,
        ...(live.notice?.key === "history" ? { notice: null } : {}),
      });
    } catch (error) {
      update({
        historyLoading: false,
        historyFailed: true,
        notice: { level: "warning", message: describeError("Could not load earlier messages", error), key: "history" },
      });
    }
  },

  childSession: null,

  openChild: async (sessionId, itemId) => {
    const thread = get().threads.find((item) => item.sessionId === sessionId);
    const item = thread?.items.find((entry) => entry.itemId === itemId);
    if (!thread || !item || item.kind !== "subagent" || !item.childSessionId) return;
    const title = item.objective || "Subagent";
    set({ childSession: { sessionId, childSessionId: item.childSessionId, itemId, title, loading: true, error: null, result: item.result ?? null, items: [] } });
    try {
      const snapshot = await bridge<SessionPreview>("readChildSession", { agentId: "harness", sessionId, childSessionId: item.childSessionId, excludeItems: false });
      if (get().childSession?.itemId !== itemId) return;
      set({ childSession: { sessionId, childSessionId: item.childSessionId, itemId, title, loading: false, error: null, result: item.result ?? null, items: snapshot?.history?.items ?? [] } });
    } catch (error) {
      if (get().childSession?.itemId !== itemId) return;
      set({ childSession: { sessionId, childSessionId: item.childSessionId, itemId, title, loading: false, error: describeError("Could not read the child transcript", error), result: item.result ?? null, items: [] } });
    }
  },

  forkChildThread: async () => {
    const child = get().childSession;
    if (!child || child.loading) return null;
    const parent = get().threads.find((item) => item.sessionId === child.sessionId);
    if (!parent) { set({ error: "The thread that ran this delegated task is no longer available." }); return null; }
    const preview = get().preview;
    try {
      const opened = preview
        ? { sessionId: `preview-${uid()}` }
        : await bridge<{ sessionId: string }>("forkSession", { agentId: "harness", sessionId: parent.sessionId, childSessionId: child.childSessionId });
      const fork: Thread = {
        sessionId: opened.sessionId,
        agentId: "harness",
        workspacePath: parent.workspacePath,
        worktree: parent.worktree,
        title: `${child.title} (fork)`,
        order: Date.now(),
        updatedAt: new Date().toISOString(),
        status: "idle",
        unread: false,
        items: preview ? [...child.items] : [],
        opened: preview,
        historyExhausted: preview,
        config: { ...parent.config, orchestrator: null },
        modes: parent.modes,
        forkedFrom: { sessionId: child.childSessionId, title: child.title },
      };
      set({ threads: [fork, ...get().threads], childSession: null });
      scheduleMemory(get);
      await get().selectThread(opened.sessionId);
      return opened.sessionId;
    } catch (error) {
      set({ error: describeError("Could not fork the delegated task", error) });
      return null;
    }
  },

  closeChild: () => set({ childSession: null }),

  refreshTurnSnapshots: async (sessionId) => {
    const state = get();
    const thread = state.threads.find((item) => item.sessionId === sessionId);
    const workspace = threadScope(state, thread);
    if (!thread || thread.snapshotPending || state.preview || !workspace?.grantId) return;
    const held = thread.snapshots;
    try {
      const snapshots = await turnSnapshots(workspace.grantId, sessionId);
      if (threadScope(get(), thread)?.grantId !== workspace.grantId) return;
      set({ threads: get().threads.map((item) => item.sessionId === sessionId && !item.snapshotPending && item.snapshots === held ? { ...item, snapshots: Object.fromEntries(snapshots.filter((snapshot) => snapshot.turnId).map((snapshot) => [snapshot.turnId!, snapshot])) } : item) });
    } catch { /* Old or unavailable checkpoints never prevent opening a thread. */ }
  },

  restoreSnapshot: async (sessionId, turnId, options) => {
    const state = get();
    const thread = state.threads.find((item) => item.sessionId === sessionId);
    const workspace = threadScope(state, thread);
    const snapshot = thread?.snapshots?.[turnId];
    if (!thread || !workspace || !snapshot || !["ready", "undone"].includes(snapshot.state) || thread.snapshotPending || thread.rewindPending && !options?.confirmed || state.submitting || thread.status === "running") return false;
    const reapply = snapshot.state === "undone";
    const verb = reapply ? "Reapply" : "Undo";
    let restored = false;
    const update = (patch: Partial<Thread>) => set({ threads: get().threads.map((item) => item.sessionId === sessionId ? { ...item, ...patch } : item) });
    update({ snapshotPending: turnId, snapshotError: undefined });
    try {
      const confirmed = options?.confirmed || await state.confirm({ title: `${verb} this turn’s ${snapshot.files.length} file change${snapshot.files.length === 1 ? "" : "s"}?`, body: "This restores the saved file contents and keeps the thread history. Changes made by shell commands or another app during the turn cannot be separated from the agent’s edits. Every affected file must still match the saved state; otherwise nothing is restored.", confirmLabel: verb });
      if (!confirmed) return false;
      const live = get().threads.find((item) => item.sessionId === sessionId);
      if (!live || live.status === "running" || get().submitting || get().selectedSessionId !== sessionId || get().selectedWorkspaceId !== workspace.id || threadScope(get(), live)?.grantId !== workspace.grantId || live.snapshots?.[turnId] !== snapshot) return false;
      if (state.preview) {
        update({ snapshots: { ...live.snapshots, [turnId]: { ...snapshot, state: reapply ? "ready" : "undone" } }, notice: { level: "info", message: "Preview — no workspace files were changed." } });
        return true;
      }
      if (!workspace.grantId) throw new Error(UNGRANTED_ERROR);
      const selection = versions.selection;
      await runGitMutation(workspace, selection, async () => {
        const result = await restoreTurnSnapshot(workspace.grantId!, sessionId, snapshot.snapshotId, reapply);
        if (result.conflicts.length) throw new Error(`Files changed since the saved state: ${result.conflicts.slice(0, 8).join(", ")}${result.conflicts.length > 8 ? ` and ${result.conflicts.length - 8} more` : ""}. Nothing was restored.`);
        restored = true;
        const current = get().threads.find((item) => item.sessionId === sessionId);
        if (current?.snapshots?.[turnId] === snapshot) update({ snapshots: { ...current.snapshots, [turnId]: result.snapshot } });
        return gitSnapshot(workspace.grantId!);
      });
      get().refreshFileIndex();
    } catch (error) { update({ snapshotError: { turnId, message: describeError(restored ? "Files restored; Changes could not refresh" : `${verb} failed`, error) } }); }
    finally { update({ snapshotPending: undefined }); }
    return restored;
  },

  rewindToStep: async (sessionId, turnId, itemId) => {
    const state = get();
    const thread = state.threads.find((item) => item.sessionId === sessionId);
    const workspace = threadScope(state, thread);
    const snapshot = thread?.snapshots?.[turnId];
    const step = snapshot?.steps?.find((item) => item.itemId === itemId);
    const key = `${turnId}:${itemId}`;
    if (!thread || !workspace || !snapshot || !step || step.state !== "ready" || thread.snapshotPending || thread.rewindPending || state.submitting || thread.status === "running") return false;
    const update = (patch: Partial<Thread>) => set({ threads: get().threads.map((item) => item.sessionId === sessionId ? { ...item, ...patch } : item) });
    let restored = false;
    update({ snapshotPending: key, snapshotError: undefined });
    try {
      const confirmed = await state.confirm({ title: "Rewind files to this tool call?", body: "Glitter restores the workspace files to the state captured at this step and undoes the file changes made by later tool calls in the turn. Earlier work in the turn stays. Every affected file must still match its saved state; otherwise nothing is restored. The conversation is unchanged.", confirmLabel: "Rewind files" });
      if (!confirmed) return false;
      const live = get().threads.find((item) => item.sessionId === sessionId);
      if (!live || live.status === "running" || get().submitting || get().selectedSessionId !== sessionId || get().selectedWorkspaceId !== workspace.id || threadScope(get(), live)?.grantId !== workspace.grantId || live.snapshots?.[turnId] !== snapshot) return false;
      if (state.preview) {
        update({ snapshots: { ...live.snapshots, [turnId]: { ...snapshot, steps: snapshot.steps?.map((entry) => entry.itemId === itemId ? { ...entry, state: "undone" } : entry) } }, notice: { level: "info", message: "Preview — no workspace files were changed." } });
        return true;
      }
      if (!workspace.grantId) throw new Error(UNGRANTED_ERROR);
      const selection = versions.selection;
      await runGitMutation(workspace, selection, async () => {
        const result = await rewindSnapshotStep(workspace.grantId!, sessionId, snapshot.snapshotId, itemId);
        if (result.conflicts.length) throw new Error(`Files changed since this step: ${result.conflicts.slice(0, 8).join(", ")}${result.conflicts.length > 8 ? ` and ${result.conflicts.length - 8} more` : ""}. Nothing was restored.`);
        restored = true;
        const current = get().threads.find((item) => item.sessionId === sessionId);
        if (current?.snapshots?.[turnId] === snapshot) update({ snapshots: { ...current.snapshots, [turnId]: result.snapshot } });
        return gitSnapshot(workspace.grantId!);
      });
      get().refreshFileIndex();
    } catch (error) { update({ snapshotError: { turnId, message: describeError(restored ? "Files restored; Changes could not refresh" : "Rewind to this step failed", error) } }); }
    finally { update({ snapshotPending: undefined }); }
    return restored;
  },

  stepTimelineTarget: null,
  stepTimelineBranching: false,
  stepTimelineError: null,
  openStepTimeline: (sessionId, turnId, itemId) => set({ stepTimelineTarget: { sessionId, turnId, ...(itemId ? { itemId } : {}) }, stepTimelineError: null }),
  closeStepTimeline: () => set({ stepTimelineTarget: null, stepTimelineError: null }),

  branchFromStep: async (sessionId, turnId, itemId) => {
    const state = get();
    const source = state.threads.find((item) => item.sessionId === sessionId);
    const workspace = source ? threadScope(state, source) : undefined;
    const snapshot = source?.snapshots?.[turnId];
    const step = snapshot?.steps?.find((entry) => entry.itemId === itemId);
    if (!source || !workspace || !snapshot || !step || step.state !== "ready") return null;
    if (source.status === "running") {
      set({ stepTimelineError: "Wait for the turn to finish before branching from a step." });
      return null;
    }
    if (state.stepTimelineBranching) return null;
    const preview = state.preview;
    set({ stepTimelineBranching: true, stepTimelineError: null });
    try {
      if (!preview && !workspace.grantId) throw new Error(UNGRANTED_ERROR);
      const worktree = await gitWorktreeBranchStep(workspace.grantId ?? "", sessionId, snapshot.snapshotId, itemId);
      const opened = preview
        ? { sessionId: `preview-branch-${uid()}` }
        : await bridge<{ sessionId: string }>("forkSession", {
            agentId: "harness",
            sessionId,
            cutAfterItemId: itemId,
            targetGrantId: worktree.grantId,
          });
      const stepIndex = source.items.findIndex((item) => item.itemId === itemId);
      const previewItems = stepIndex >= 0 ? source.items.slice(0, stepIndex + 1) : [...source.items];
      const branched: Thread = {
        sessionId: opened.sessionId,
        agentId: source.agentId,
        workspacePath: source.workspacePath,
        worktree: { ...worktree, workspaceId: state.workspaces.find((item) => item.path === source.workspacePath)?.id ?? workspace.id },
        title: source.title ? `${source.title} (branch)` : "Branch",
        order: Date.now(),
        updatedAt: new Date().toISOString(),
        status: "idle",
        unread: false,
        items: preview ? previewItems : [],
        opened: preview,
        historyExhausted: preview,
        config: { ...source.config },
        modes: source.modes,
        forkedFrom: { sessionId: source.sessionId, title: source.title || "Untitled thread" },
      };
      set({ threads: [branched, ...get().threads], stepTimelineTarget: null, stepTimelineError: null });
      scheduleMemory(get);
      await get().openBeside(opened.sessionId);
      return opened.sessionId;
    } catch (error) {
      set({ stepTimelineError: describeError("Could not branch from this step", error) });
      return null;
    } finally {
      set({ stepTimelineBranching: false });
    }
  },
});
