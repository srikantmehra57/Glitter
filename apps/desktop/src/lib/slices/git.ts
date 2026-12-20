// The store's git state and review: status, graph, scoped diffs, line comments, stage/discard/commit, branches, push/pull and pull requests.
// One slice of `useAppStore`; the state type and shared helpers live in lib/store.ts.
import type { StoreApi } from "zustand";
import {
  gitAbortOperation,
  gitBranches,
  gitCommit,
  gitDiscardAll,
  gitDiscardFiles,
  gitDiscardHunk,
  gitGraph as readGitGraph,
  gitInit,
  gitPull,
  gitPullRequest,
  gitPush,
  gitResolveConflict,
  gitReview,
  gitSnapshot,
  gitStage,
  gitSwitch,
  gitWorktreeHandoff,
} from "../bridge";
import { commitDraftPrompt } from "../composerText";
import { dropHunk, parseUnifiedDiff, reviewTarget } from "../diff";
import { describeError } from "../errors";
import { isTauri, uid } from "../format";
import { composeLineComments, LINE_COMMENT_LIMIT } from "../lineComments";
import { lineCommentLesson } from "../lessons";
import { log } from "../logger";
import { MOCK_GIT, MOCK_GIT_GRAPH, mockGitReview } from "../mock";
import {
  type AppStore,
  UNGRANTED_ERROR,
  activeWorkspace,
  cancelScheduledGitRefresh,
  currentThread,
  currentWorkspace,
  draftKey,
  firePendingGitRefresh,
  message,
  pruneDiffTabs,
  runGitMutation,
  scheduleMemory,
  versions,
} from "../store";

type GitKeys =
  | "git"
  | "gitGraph"
  | "gitGraphLoading"
  | "gitGraphError"
  | "reviewScope"
  | "reviewBase"
  | "review"
  | "reviewLoading"
  | "reviewError"
  | "diffTabs"
  | "diffActive"
  | "gitLoading"
  | "gitError"
  | "setReviewScope"
  | "setReviewBase"
  | "refreshReview"
  | "refreshGit"
  | "refreshGitGraph"
  | "initializeGit"
  | "discardGitFiles"
  | "discardGitHunk"
  | "stageGitFiles"
  | "resolveGitConflict"
  | "abortGitOperation"
  | "commitGit"
  | "lineComments"
  | "addLineComment"
  | "removeLineComment"
  | "sendLineComments"
  | "handoffWorktree"
  | "branches"
  | "refreshBranches"
  | "switchBranch"
  | "pullBranch"
  | "pushBranch"
  | "pullRequest"
  | "pullRequestLoading"
  | "refreshPullRequest"
  | "commitDraft"
  | "commitDrafting"
  | "draftCommitMessage"
  | "discardAllGit"
  | "openFileDiff"
  | "closeFileDiff"
  | "setActiveDiff";

export const createGitSlice = (set: StoreApi<AppStore>["setState"], get: StoreApi<AppStore>["getState"]): Pick<AppStore, GitKeys> => ({
  git: null,
  gitGraph: null,
  gitGraphLoading: null,
  gitGraphError: null,
  reviewScope: "all",
  reviewBase: "",
  review: null,
  reviewLoading: null,
  reviewError: null,
  diffTabs: null,
  diffActive: null,
  gitLoading: false,
  gitError: null,
  setReviewScope: (scope) => {
    ++versions.review;
    set({ reviewScope: scope, review: null, reviewError: null, reviewLoading: null, diffTabs: null, diffActive: null });
  },
  setReviewBase: (base) => {
    ++versions.review;
    set({ reviewBase: base.trim(), review: null, reviewError: null, reviewLoading: null, diffTabs: null, diffActive: null });
  },
  refreshReview: async () => {
    const state = get();
    const version = ++versions.review;
    const target = reviewTarget(state);
    const workspace = activeWorkspace(state);
    if (state.reviewScope === "all" || !workspace || !target.request || state.gitLoading) {
      set({ review: null, reviewLoading: null, reviewError: null }); return;
    }
    if (!workspace.grantId && isTauri() && !state.preview) {
      set({ review: null, reviewLoading: null, reviewError: { key: target.key, message: UNGRANTED_ERROR } }); return;
    }
    const selection = versions.selection;
    const gitReadVersion = versions.git;
    const owns = () => version === versions.review && selection === versions.selection && gitReadVersion === versions.git && target.key === reviewTarget(get()).key;
    set({ review: null, reviewLoading: target.key, reviewError: null });
    try {
      const data = state.preview ? mockGitReview(target.request) : await gitReview(workspace.grantId ?? "preview", target.request);
      if (owns()) set({ review: { key: target.key, data } });
    } catch (error) {
      if (owns()) set({ reviewError: { key: target.key, message: describeError("Could not load the review", error) } });
    } finally {
      if (version === versions.review) set({ reviewLoading: null });
    }
  },

  refreshGit: async () => {
    // An explicit read supersedes anything the debounce armed — otherwise the
    // trailing timer would fire a second, identical read right behind this one.
    cancelScheduledGitRefresh();
    ++versions.gitGraph;
    if (get().preview) { set({ git: MOCK_GIT, gitError: null, gitLoading: false, gitGraph: null, gitGraphLoading: null, gitGraphError: null }); return; }
    const version = ++versions.git;
    const workspace = activeWorkspace(get());
    if (!workspace) { set({ git: null, gitError: null, gitLoading: false, gitGraph: null, gitGraphLoading: null, gitGraphError: null }); return; }
    if (!workspace.grantId && isTauri()) { set({ git: null, gitError: UNGRANTED_ERROR, gitLoading: false, gitGraph: null, gitGraphLoading: null, gitGraphError: null }); return; }
    const grantId = workspace.grantId ?? null;
    // A read applies only while the workspace, grant and request version are
    // all still current — a grant re-issue or a newer call owns the answer.
    const owns = () => version === versions.git
      && get().selectedWorkspaceId === workspace.id
      && (activeWorkspace(get())?.grantId ?? null) === grantId;
    set({ gitLoading: true, gitError: null, gitGraphLoading: null });
    try {
      const git = await gitSnapshot(grantId ?? "preview");
      if (owns()) set({ git, gitGraph: null, gitGraphError: null });
    } catch (error) {
      if (owns()) set({ git: null, gitError: describeError("Could not load the changes", error) });
    } finally {
      if (owns()) set({ gitLoading: false });
      // An edit completed while this read was in flight: the snapshot it just
      // missed is owed another look once the debounce settles.
      firePendingGitRefresh();
    }
  },

  refreshGitGraph: async () => {
    const state = get();
    const version = ++versions.gitGraph;
    const selection = versions.selection;
    const workspace = activeWorkspace(state);
    if (!workspace) { set({ gitGraph: null, gitGraphLoading: null, gitGraphError: null }); return; }
    const grantId = workspace.grantId ?? null;
    const key = `${workspace.id}\u0000${grantId ?? ""}`;
    if (!grantId && isTauri() && !state.preview) {
      set({ gitGraph: null, gitGraphLoading: null, gitGraphError: { key, message: UNGRANTED_ERROR } }); return;
    }
    const owns = () => version === versions.gitGraph
      && selection === versions.selection
      && get().selectedWorkspaceId === workspace.id
      && (activeWorkspace(get())?.grantId ?? null) === grantId;
    set({ gitGraphLoading: key, gitGraphError: null });
    try {
      const data = state.preview ? MOCK_GIT_GRAPH : await readGitGraph(grantId ?? "preview");
      if (owns()) set({ gitGraph: { key, data } });
    } catch (error) {
      if (owns()) set({ gitGraph: null, gitGraphError: { key, message: describeError("Could not load the Git graph", error) } });
    } finally {
      if (version === versions.gitGraph) set({ gitGraphLoading: null });
    }
  },

  initializeGit: async () => {
    const workspace = activeWorkspace(get());
    if (!workspace) return;
    if (!workspace.grantId && isTauri()) throw new Error(UNGRANTED_ERROR);
    await runGitMutation(workspace, versions.selection, () => gitInit(workspace.grantId ?? "preview"));
  },

  discardGitFiles: async (paths) => {
    const state = get();
    const workspace = activeWorkspace(state);
    if (!paths.length) return;
    // Preview discards demo rows locally; the dock re-renders from state.
    if (state.preview && state.git) {
      const dropped = new Set(paths);
      const files = state.git.files.filter((file) => !dropped.has(file.path));
      set({ git: { ...state.git, files, dirty: files.length > 0 } });
      pruneDiffTabs(dropped);
      return;
    }
    if (!workspace || (!workspace.grantId && isTauri())) throw new Error(UNGRANTED_ERROR);
    await runGitMutation(workspace, versions.selection, () => gitDiscardFiles(workspace.grantId ?? "preview", paths), () => pruneDiffTabs(new Set(paths)));
  },

  discardGitHunk: async (path, hunk) => {
    const state = get();
    const workspace = activeWorkspace(state);
    if (state.preview && state.git) {
      set({ git: { ...state.git, diff: dropHunk(state.git.diff, path, hunk) } });
      return;
    }
    if (!workspace || (!workspace.grantId && isTauri())) throw new Error(UNGRANTED_ERROR);
    await runGitMutation(workspace, versions.selection, () => gitDiscardHunk(workspace.grantId ?? "preview", path, hunk));
  },

  stageGitFiles: async (paths, stage) => {
    const state = get();
    const workspace = activeWorkspace(state);
    if (!paths.length) return;
    if (state.preview && state.git) {
      const picked = new Set(paths);
      const files = state.git.files.map((file) => {
        if (!picked.has(file.path)) return file;
        const index = stage ? (file.status === "??" ? "A" : "M") : " ";
        return { ...file, status: `${index}${file.status.slice(1)}` };
      });
      set({ git: { ...state.git, files } });
      return;
    }
    if (!workspace || (!workspace.grantId && isTauri())) throw new Error(UNGRANTED_ERROR);
    await runGitMutation(workspace, versions.selection, () => gitStage(workspace.grantId ?? "preview", paths, stage));
  },

  resolveGitConflict: async (path, hunk, choice) => {
    const workspace = activeWorkspace(get());
    if (!workspace || (!workspace.grantId && isTauri())) throw new Error(UNGRANTED_ERROR);
    await runGitMutation(workspace, versions.selection, () => gitResolveConflict(workspace.grantId ?? "preview", path, hunk, choice));
  },

  abortGitOperation: async () => {
    const state = get();
    const workspace = activeWorkspace(state);
    if (state.preview && state.git) {
      set({ git: { ...state.git, conflicted: [], operation: undefined, dirty: state.git.files.length > 0 } });
      return;
    }
    if (!workspace || (!workspace.grantId && isTauri())) throw new Error(UNGRANTED_ERROR);
    await runGitMutation(workspace, versions.selection, () => gitAbortOperation(workspace.grantId ?? "preview"));
  },

  commitGit: async (message, includeUnstaged = false) => {
    const state = get();
    const workspace = activeWorkspace(state);
    if (state.preview && state.git) {
      const files = includeUnstaged ? [] : state.git.files.filter((file) => file.status[0] === " " || file.status[0] === "?");
      ++versions.gitGraph;
      set({ git: { ...state.git, files, dirty: files.length > 0 }, gitGraph: null, gitGraphLoading: null, gitGraphError: null });
      return;
    }
    if (!workspace || (!workspace.grantId && isTauri())) throw new Error(UNGRANTED_ERROR);
    await runGitMutation(workspace, versions.selection, () => gitCommit(workspace.grantId ?? "preview", message, includeUnstaged));
  },

  lineComments: {},
  addLineComment: (comment) => {
    const key = draftKey(get());
    set({ lineComments: { ...get().lineComments, [key]: [...(get().lineComments[key] ?? []), { ...comment, id: uid() }].slice(-LINE_COMMENT_LIMIT) } });
    scheduleMemory(get);
  },
  removeLineComment: (id) => {
    const key = draftKey(get());
    set({ lineComments: { ...get().lineComments, [key]: (get().lineComments[key] ?? []).filter((comment) => comment.id !== id) } });
    scheduleMemory(get);
  },
  sendLineComments: async () => {
    const state = get();
    const key = draftKey(state);
    const comments = state.lineComments[key] ?? [];
    if (!comments.length) return;
    const thread = currentThread(state);
    const running = thread?.status === "running";
    if (running && state.preview) throw new Error("Stop the running turn first. The preview cannot take a message mid-turn.");
    if (state.submitting || state.starting) throw new Error("Another message is being sent. Try again in a moment.");
    // The comments travel through the normal send path, which reads the
    // composer. The user's own draft is set aside and put back afterwards.
    const text = composeLineComments(comments);
    const lesson = lineCommentLesson(comments);
    const held = { composer: state.composer, images: state.images, contextRefs: state.contextRefs };
    set({ composer: text, images: [], contextRefs: [] });
    let sent = false;
    try { sent = await get().sendPrompt(running ? { disposition: "steer" } : undefined); }
    finally {
      const drafts = { ...get().drafts, [key]: { ...get().drafts[key], text: held.composer, images: held.images, refs: held.contextRefs } };
      if (draftKey(get()) === key) set({ ...held, drafts });
      else set({ drafts });
      if (sent) {
        const lineComments = { ...get().lineComments };
        delete lineComments[key];
        set({ lineComments });
        // The turn that acts on the comments may end with an offer to keep them as a lesson (Differentiation 7.2).
        const target = currentThread(get());
        if (lesson && target?.activeTurnId) get().offerLesson(target.sessionId, { ...lesson, turnId: target.activeTurnId, state: "open" });
      }
      scheduleMemory(get);
    }
    if (get().lineComments[key]) throw new Error(currentThread(get())?.error ?? get().error ?? "The comments were not sent. They are still here.");
  },
  handoffWorktree: async () => {
    const state = get();
    const thread = currentThread(state);
    const worktree = thread?.worktree;
    const workspace = currentWorkspace(state);
    if (!thread || !worktree || !workspace) return;
    const note = (level: "info" | "warning", text: string) => set({ threads: get().threads.map((item) => item.sessionId === thread.sessionId ? { ...item, notice: { level, message: text } } : item) });
    if (thread.status === "running") { note("warning", "Wait for the running turn to finish, then apply its changes."); return; }
    const confirmed = await state.confirm({ title: `Apply this worktree’s changes to ${workspace.name}?`, body: "Its commits and uncommitted edits are applied to the workspace folder as uncommitted changes. If any part does not apply cleanly, nothing there changes. The worktree and its branch are kept.", confirmLabel: "Apply to Local" });
    if (!confirmed) return;
    if (state.preview) { note("info", "Preview — no files were changed."); return; }
    try {
      const { files } = await gitWorktreeHandoff(worktree.grantId);
      note("info", files ? `Applied ${files} file${files === 1 ? "" : "s"} to ${workspace.name} as uncommitted changes. Open a Local thread to review them.` : "This worktree has no changes to apply.");
    } catch (error) { note("warning", describeError("Could not apply the changes", error)); }
  },
  branches: null,
  refreshBranches: async () => {
    const workspace = activeWorkspace(get());
    if (!workspace || (!workspace.grantId && isTauri() && !get().preview)) { set({ branches: [] }); return; }
    const grantId = workspace.grantId ?? null;
    try {
      const branches = await gitBranches(grantId ?? "preview");
      if ((activeWorkspace(get())?.grantId ?? null) === grantId) set({ branches });
    } catch (error) {
      log.warn("git.branches.failed", { error: message(error) });
      if ((activeWorkspace(get())?.grantId ?? null) === grantId) set({ branches: [] });
    }
  },
  switchBranch: async (branch, create) => {
    const state = get();
    const workspace = activeWorkspace(state);
    if (state.preview && state.git) { set({ git: { ...state.git, branch }, branches: null }); return; }
    if (!workspace || (!workspace.grantId && isTauri())) throw new Error(UNGRANTED_ERROR);
    await runGitMutation(workspace, versions.selection, () => gitSwitch(workspace.grantId ?? "preview", branch, create), () => {
      // Another branch means other files, another diff and another pull request.
      pruneDiffTabs(null);
      set({ branches: null, pullRequest: null, fileView: null });
      get().refreshFileIndex();
    });
  },
  pullBranch: async () => {
    const workspace = activeWorkspace(get());
    if (!workspace || (!workspace.grantId && isTauri())) throw new Error(UNGRANTED_ERROR);
    await runGitMutation(workspace, versions.selection, () => gitPull(workspace.grantId ?? "preview"), () => {
      set({ fileView: null });
      get().refreshFileIndex();
    });
  },
  pushBranch: async () => {
    const workspace = activeWorkspace(get());
    if (!workspace || (!workspace.grantId && isTauri())) throw new Error(UNGRANTED_ERROR);
    const pushed = await gitPush(workspace.grantId ?? "preview");
    set({ branches: null });
    return pushed;
  },
  pullRequest: null,
  pullRequestLoading: false,
  refreshPullRequest: async (create = false) => {
    const workspace = activeWorkspace(get());
    if (!workspace || (!workspace.grantId && isTauri())) throw new Error(UNGRANTED_ERROR);
    const grantId = workspace.grantId ?? null;
    set({ pullRequestLoading: true });
    try {
      const pullRequest = await gitPullRequest(grantId ?? "preview", create);
      if ((activeWorkspace(get())?.grantId ?? null) !== grantId) return;
      set({ pullRequest });
      const thread = currentThread(get());
      if (create && pullRequest.url && thread) {
        const checks = pullRequest.checks && pullRequest.checks !== "none" ? ` Checks: ${pullRequest.checks}.` : "";
        set({ threads: get().threads.map((item) => item.sessionId === thread.sessionId ? { ...item, notice: { level: "info", message: `Pull request #${pullRequest.number ?? ""} opened: ${pullRequest.url}.${checks}` } } : item) });
      }
    } finally { set({ pullRequestLoading: false }); }
  },
  commitDraft: null,
  commitDrafting: null,
  draftCommitMessage: async (includeUnstaged = false) => {
    const thread = currentThread(get());
    if (!thread) throw new Error("Open a thread first. The agent drafts the message in the thread.");
    if (thread.status === "running" || get().submitting) throw new Error("Wait for the running turn to finish, then draft the message.");
    if (get().composer.trim() || get().images.length || get().contextRefs.length) throw new Error("Send or clear your draft in the composer first, so it is not replaced.");
    set({ composer: commitDraftPrompt(includeUnstaged), images: [], contextRefs: [], commitDrafting: thread.sessionId });
    await get().sendPrompt();
    // Nothing was sent (a lock, an error): no reply is coming to wait for.
    if (get().threads.find((item) => item.sessionId === thread.sessionId)?.status !== "running") set({ commitDrafting: null });
  },

  discardAllGit: async () => {
    const state = get();
    const workspace = activeWorkspace(state);
    if (state.preview) {
      if (state.git) set({ git: { ...state.git, files: [], dirty: false, diff: "", truncated: false } });
      pruneDiffTabs(null);
      return;
    }
    if (!workspace || (!workspace.grantId && isTauri())) throw new Error(UNGRANTED_ERROR);
    await runGitMutation(workspace, versions.selection, () => gitDiscardAll(workspace.grantId ?? "preview"), () => pruneDiffTabs(null));
  },

  openFileDiff: (path, keepScope = false) => {
    const state = get();
    if (!keepScope && state.reviewScope !== "all") get().setReviewScope("all");
    const live = get();
    const data = live.reviewScope === "all" ? live.git : live.review?.key === reviewTarget(live).key ? live.review.data : null;
    const first = data?.diff ? parseUnifiedDiff(data.diff).files[0]?.path : undefined;
    const base = live.diffTabs ?? (live.reviewScope !== "all" ? data?.files.map((file) => file.path) ?? [] : first ? [first] : []);
    set({
      diffTabs: base.includes(path) ? base : [...base, path],
      diffActive: path,
      dockOpen: true,
      terminalOpen: false,
      browserOpen: false,
      inspectorTab: "diff",
      dockTab: "diff",
    });
  },
  closeFileDiff: (path) => {
    const state = get();
    const data = state.reviewScope === "all" ? state.git : state.review?.key === reviewTarget(state).key ? state.review.data : null;
    const first = data?.diff ? parseUnifiedDiff(data.diff).files[0]?.path : undefined;
    const base = state.diffTabs ?? (state.reviewScope !== "all" ? data?.files.map((file) => file.path) ?? [] : first ? [first] : []);
    const remaining = base.filter((entry) => entry !== path);
    const active = state.diffActive === path
      ? remaining[Math.min(Math.max(base.indexOf(path), 0), remaining.length - 1)] ?? null
      : state.diffActive;
    set({ diffTabs: remaining, diffActive: active });
  },
  setActiveDiff: (path) => set({ diffActive: path }),
});
