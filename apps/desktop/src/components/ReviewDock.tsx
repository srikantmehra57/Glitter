import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type * as React from "react";
import { describeError } from "../lib/errors";
import { Check, ChevronLeft, Copy, Download, Ellipsis, ExternalLink, GitGraph, GitMerge, GitPullRequest, Maximize2, Upload, Minimize2, RefreshCw, Undo2, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { isArenaHunkPicked, rankArenaCandidates } from "../lib/arena";
import { parseUnifiedDiff, reviewTarget, type DiffLine, type FileDiff } from "../lib/diff";
import { browserViewKey } from "../../../../packages/glitter-harness/src/browser-types";
import { visualDiffHeadline } from "../../../../packages/glitter-harness/src/browser-visual-format";
import { DiffLines } from "./DiffLines";
import { commentContext, commentTarget, type LineComment } from "../lib/lineComments";
import { openPath, openUrl, readWorkspaceFile, saveOutputText } from "../lib/bridge";
import { editedPaths } from "../lib/agent";
import { humanizeGitStatus, isTauri } from "../lib/format";
import { clampDockWidth, dockWidthBounds, sidebarWidthFor, subscribeResize } from "../lib/reviewLayout";
import { FilesPanel } from "./FilesPanel";
import { shortcutText } from "../lib/commands";
import { usePresence } from "../lib/presence";
import { activeWorkspace, currentThread, currentWorkspace, inWorktree, useAppStore } from "../lib/store";
import { REVIEW_SCOPES, type GitFile, type ReviewScope } from "../lib/types";
import { OverviewPanel } from "./OverviewPanel";
import { CommitDialog, type CommitOperation, type CommitDialogRequest } from "./CommitDialog";
import { ConflictPanel } from "./ConflictPanel";
import { ConflictHunks } from "./ConflictHunks";
import type { ConflictChoice } from "../lib/conflicts";
import { GitGraphPanel } from "./GitGraphPanel";
import { SelectMenu, type SelectMenuOption } from "./SelectMenu";
import { VisualDiffPanel } from "./VisualDiffPanel";

const NO_PATHS: string[] = [];
const NO_COMMENTS: LineComment[] = [];
const NO_LINES: DiffLine[] = [];
/** The side panel's three views. Diff and History are detail states of Changes. */
const PANEL_TABS = [
  { value: "changes", label: "Changes" },
  { value: "files", label: "Files" },
  { value: "activity", label: "Overview" },
] as const;
type PanelTab = (typeof PANEL_TABS)[number]["value"];
const SCOPE_LABELS: Record<ReviewScope, string> = { all: "All changes", lastTurn: "Last turn", staged: "Staged", unstaged: "Unstaged", branch: "Branch" };
const SCOPE_OPTIONS = REVIEW_SCOPES.map((scope) => ({ value: scope, label: SCOPE_LABELS[scope] }));
/** Honest one-line explanations for a `previewSkipped` marker on a new file. */
const SKIPPED_REASONS: Record<string, string> = {
  binary: "This looks like a binary file — no preview.",
  tooLarge: "This file is too large to preview.",
  unavailable: "This file could not be read.",
  unsupported: "This file cannot be previewed.",
  limit: "The preview limit for this snapshot was reached.",
};

export function ReviewDock() {
  const s = useAppStore(useShallow((state) => {
    const target = reviewTarget(state);
    return ({
    workspaces: state.workspaces,
    selectedWorkspaceId: state.selectedWorkspaceId,
    selectedSessionId: state.selectedSessionId,
    git: state.git,
    gitLoading: state.gitLoading,
    gitGraphLoading: state.gitGraphLoading,
    gitError: state.gitError,
    reviewScope: state.reviewScope,
    reviewBase: state.reviewBase,
    review: state.review,
    reviewLoading: state.reviewLoading,
    reviewError: state.reviewError,
    reviewKey: target.key,
    reviewNotice: target.notice,
    refreshReview: state.refreshReview,
    setReviewScope: state.setReviewScope,
    setReviewBase: state.setReviewBase,
    preview: state.preview,
    dockOpen: state.dockOpen,
    dockWidth: state.dockWidth,
    sidebarWidth: state.sidebarWidth,
    dockExpanded: state.dockExpanded,
    sidebarCollapsed: state.sidebarCollapsed,
    shortcutOverrides: state.shortcutOverrides,
    inspectorTab: state.inspectorTab,
    diffTabs: state.diffTabs,
    diffActive: state.diffActive,
    refreshGit: state.refreshGit,
    refreshGitGraph: state.refreshGitGraph,
    openFileDiff: state.openFileDiff,
    closeFileDiff: state.closeFileDiff,
    setActiveDiff: state.setActiveDiff,
    setInspectorTab: state.setInspectorTab,
    setDockOpen: state.setDockOpen,
    setDockWidth: state.setDockWidth,
    setDockExpanded: state.setDockExpanded,
    initializeGit: state.initializeGit,
    discardGitFiles: state.discardGitFiles,
    discardGitHunk: state.discardGitHunk,
    discardAllGit: state.discardAllGit,
    stageGitFiles: state.stageGitFiles,
    abortGitOperation: state.abortGitOperation,
    resolveGitConflict: state.resolveGitConflict,
    setComposer: state.setComposer,
    lineComments: state.lineComments[state.selectedSessionId ? `thread:${state.selectedSessionId}` : `project:${state.selectedWorkspaceId}`] ?? NO_COMMENTS,
    addLineComment: state.addLineComment,
    removeLineComment: state.removeLineComment,
    sendLineComments: state.sendLineComments,
    pushBranch: state.pushBranch,
    pullBranch: state.pullBranch,
    pullRequest: state.pullRequest,
    pullRequestLoading: state.pullRequestLoading,
    refreshPullRequest: state.refreshPullRequest,
    browserVisualDiffs: state.browserVisualDiffs,
    controlBrowser: state.controlBrowser,
    dismissVisualDiff: state.dismissVisualDiff,
    sendVisualDiffToAgent: state.sendVisualDiffToAgent,
    openViewer: state.openViewer,
    confirm: state.confirm,
    arenaRace: state.arenaRace,
    arenaPickedHunks: state.arenaPickedHunks,
    openArena: state.openArena,
    inspectArenaCandidate: state.inspectArenaCandidate,
    inspectArenaLocal: state.inspectArenaLocal,
    adoptArenaCandidate: state.adoptArenaCandidate,
    cherryPickWorktreeChange: state.cherryPickWorktreeChange,
  }); }));
  // A worktree thread reviews its own checkout, not the workspace folder.
  const worktree = useAppStore((state) => currentThread(state)?.worktree);
  const baseWorkspace = currentWorkspace(s);
  const workspace = useMemo(() => inWorktree(baseWorkspace, worktree), [baseWorkspace, worktree]);
  const activeArenaRace = useMemo(() => (
    s.arenaRace && baseWorkspace && s.arenaRace.workspaceId === baseWorkspace.id ? s.arenaRace : null
  ), [s.arenaRace, baseWorkspace]);
  const arenaCandidates = useMemo(() => (
    activeArenaRace ? rankArenaCandidates(activeArenaRace.candidates).filter((cand) => cand.status !== "discarded") : []
  ), [activeArenaRace]);
  const activeArenaCandidate = useMemo(() => (
    worktree ? arenaCandidates.find((cand) => cand.worktree.grantId === worktree.grantId) ?? null : null
  ), [worktree, arenaCandidates]);
  const arenaPickedCount = useMemo(() => {
    if (!arenaCandidates.length) return 0;
    const grants = new Set(arenaCandidates.map((cand) => cand.worktree.grantId));
    return Object.values(s.arenaPickedHunks).filter((entry) => grants.has(entry.grantId)).length;
  }, [arenaCandidates, s.arenaPickedHunks]);
  // Files the agent edited in this thread. The dock used to subscribe to *every*
  // thread and re-derive this from the whole transcript on each streamed token;
  // now it selects just the (usually unchanging) list, and only while it is open.
  const editedOpen = useAppStore(useShallow((state) => {
    if (!state.dockOpen) return NO_PATHS;
    const open = currentThread(state);
    return open ? editedPaths(open.items, activeWorkspace(state)?.path) : NO_PATHS;
  }));
  // The pane keeps the list it last showed while it slides shut.
  const lastEdited = useRef(editedOpen);
  if (s.dockOpen) lastEdited.current = editedOpen;
  const editedList = lastEdited.current;
  const pane = usePresence(s.dockOpen);
  const [showUntracked, setShowUntracked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Which mutation is in flight, so its trigger disables against a double click. */
  const [busy, setBusy] = useState<string | null>(null);
  /** The open conflicted file's text, for the per-hunk picker; null until read. */
  const [conflictText, setConflictText] = useState<{ path: string; text: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [commitRequest, setCommitRequest] = useState<CommitDialogRequest | null>(null);
  const commitRequestId = useRef(0);
  // A pull rewrites files under the agent; it waits for the turn to end.
  const threadRunning = useAppStore((state) => currentThread(state)?.status === "running");
  const [commenting, setCommenting] = useState<(Omit<LineComment, "id">) | null>(null);
  const [baseDraft, setBaseDraft] = useState(s.reviewBase);
  const scoped = s.inspectorTab === "diff" && s.reviewScope !== "all";
  const reviewView = s.inspectorTab === "changes" || s.inspectorTab === "diff";
  const graphView = s.inspectorTab === "graph";
  const diffData = scoped ? s.review?.key === s.reviewKey ? s.review.data : null : s.git;
  const reviewLoading = scoped && s.reviewLoading === s.reviewKey;
  const visibleError = error || (reviewView ? scoped ? s.reviewError?.key === s.reviewKey ? s.reviewError.message : null : s.gitError : null);
  const parsed = useMemo(() => diffData?.diff ? parseUnifiedDiff(diffData.diff) : { files: [], truncated: false }, [diffData?.diff]);
  const autoOpen = parsed.files[0]?.path ?? null;
  const scopedFiles = scoped ? diffData?.files : undefined;
  const visible = useMemo(() => s.diffTabs ?? (scoped ? scopedFiles?.map((file) => file.path) ?? NO_PATHS : autoOpen ? [autoOpen] : NO_PATHS), [s.diffTabs, scoped, scopedFiles, autoOpen]);
  // Tabs model the paths the user actually opened, whether or not a diff block
  // exists for them: a skipped new file shows its own reason instead of
  // silently falling back to another file's patch.
  const openFileTabs = useMemo(() => {
    const diffs = new Map(parsed.files.map((file) => [file.path, file]));
    const entries = new Map((diffData?.files ?? []).map((file) => [file.path, file]));
    return visible
      .map((path): { path: string; diff?: FileDiff; entry?: GitFile } => ({ path, diff: diffs.get(path), entry: entries.get(path) }))
      .filter((tab) => tab.diff || tab.entry);
  }, [visible, parsed.files, diffData?.files]);
  const activeTab = openFileTabs.find((tab) => tab.path === s.diffActive) ?? openFileTabs[0];
  const activeFile = activeTab?.diff;
  const activeEntry = activeTab?.entry;
  const activeConflicted = Boolean(activeTab && (s.git?.conflicted ?? []).includes(activeTab.path));
  // Read the open conflicted file so its hunks can be picked. A failed read
  // (binary, oversized) simply leaves the hunk picker hidden.
  const activePath: string | undefined = activeTab?.path;
  const grantId = workspace?.grantId;
  useEffect(() => {
    if (!activeConflicted || !activePath || !grantId) { setConflictText(null); return; }
    const path: string = activePath;
    const grant: string = grantId;
    let live = true;
    readWorkspaceFile(grant, path)
      .then((file) => { if (live && file.content != null) setConflictText({ path, text: file.content }); })
      .catch(() => { if (live) setConflictText(null); });
    return () => { live = false; };
  }, [activeConflicted, activePath, grantId, s.git?.diff]);
  const skippedReason = activeEntry?.previewSkipped ? SKIPPED_REASONS[activeEntry.previewSkipped] ?? "This file has no preview." : null;
  // Unified vs split is a preference; split only takes effect when the dock's
  // rendered width (not the saved value) has room for two columns.
  const [diffMode, setDiffMode] = useState<"unified" | "split">("unified");
  const asideRef = useRef<HTMLElement | null>(null);
  const [dockPx, setDockPx] = useState(0);
  // The aside unmounts while the dock is closed: rebind on every reopen so
  // split availability always tracks the live element.
  useEffect(() => {
    const node = asideRef.current;
    if (!node || typeof ResizeObserver === "undefined") { setDockPx(0); return; }
    const observer = new ResizeObserver((entries) => setDockPx(entries[0]?.contentRect.width ?? 0));
    observer.observe(node);
    return () => observer.disconnect();
  }, [s.dockOpen]);
  const splitReady = diffMode === "split" && dockPx >= 640;
  // Dock width: the saved preference clamps against the live window so a
  // resize never rewrites the stored value.
  const viewport = useSyncExternalStore(subscribeResize, () => window.innerWidth, () => 1280);
  const sidebar = sidebarWidthFor(viewport, s.sidebarCollapsed, s.sidebarWidth);
  const bounds = dockWidthBounds(viewport, sidebar);
  const width = clampDockWidth(s.dockWidth, viewport, sidebar);
  const startWidth = useRef(width);
  startWidth.current = width;
  const stopResize = useRef<(() => void) | null>(null);
  useEffect(() => () => stopResize.current?.(), []);
  // Closing or expanding the dock hides the handle mid-drag too — release it.
  useEffect(() => { if (!s.dockOpen || s.dockExpanded) stopResize.current?.(); }, [s.dockOpen, s.dockExpanded]);
  const finishResize = () => {
    stopResize.current?.();
  };
  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    // A second gesture ends any capture the first one left behind, and the
    // body styles go back to whatever they were — not a blank wipe.
    stopResize.current?.();
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const start = startWidth.current;
    handle.setPointerCapture?.(pointerId);
    const priorSelect = document.body.style.userSelect;
    const priorCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    const move = (moved: PointerEvent) => {
      if (moved.pointerId !== pointerId) return;
      const state = useAppStore.getState();
      // Dragging the left edge leftwards widens the dock.
      state.setDockWidth(clampDockWidth(start + (startX - moved.clientX), window.innerWidth, sidebarWidthFor(window.innerWidth, state.sidebarCollapsed, state.sidebarWidth)));
    };
    const end = (ended: PointerEvent) => { if (ended.pointerId === pointerId) finishResize(); };
    const cleanup = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      handle.removeEventListener("lostpointercapture", end);
      document.body.style.userSelect = priorSelect;
      document.body.style.cursor = priorCursor;
      stopResize.current = null;
    };
    stopResize.current = cleanup;
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
    handle.addEventListener("lostpointercapture", end);
  };
  const resizeKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 96 : 24;
    let next: number | null = null;
    if (event.key === "ArrowLeft") next = width + step;
    else if (event.key === "ArrowRight") next = width - step;
    else if (event.key === "Home") next = bounds.min;
    else if (event.key === "End") next = bounds.max;
    if (next == null) return;
    event.preventDefault();
    s.setDockWidth(clampDockWidth(next, viewport, sidebar));
  };
  const sessionPaths = useMemo(() => new Set(editedList), [editedList]);
  const sessionFiles = useMemo(() => (s.git?.files ?? []).filter((file) => sessionPaths.has(file.path)), [s.git?.files, sessionPaths]);
  const otherFiles = useMemo(() => (s.git?.files ?? []).filter((file) => !sessionPaths.has(file.path)), [s.git?.files, sessionPaths]);
  useEffect(() => { setShowUntracked(false); setError(null); }, [workspace?.id, s.reviewScope]);
  useEffect(() => { setBaseDraft(s.reviewBase); }, [workspace?.id, s.reviewBase]);
  const { refreshReview, refreshGit } = s;
  useEffect(() => {
    if (s.dockOpen && s.inspectorTab === "diff" && s.reviewScope !== "all") void refreshReview();
    // The review key already names the scope, so a scope change reruns this through it.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- rerun on the key and git state only
  }, [s.dockOpen, s.inspectorTab, s.reviewKey, s.git, s.gitLoading, refreshReview]);
  useEffect(() => {
    if (workspace && !s.git && !s.gitLoading && !s.gitError && !s.preview) void refreshGit();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per workspace; later git changes refresh through their own paths
  }, [workspace?.id]);
  const lines = activeFile?.lines ?? NO_LINES;
  // Hunk groups with true per-file indices (the native side counts the same
  // `@@` blocks from a fresh diff); the render cap cuts groups, never indices.
  const hunks = useMemo(() => {
    const groups: { index: number; header: DiffLine; lines: DiffLine[]; start: number }[] = [];
    lines.forEach((line, at) => {
      if (line.type === "hunk") groups.push({ index: groups.length, header: line, lines: [], start: at });
      else if (groups.length) groups[groups.length - 1].lines.push(line);
    });
    return groups;
  }, [lines]);
  const renderedHunks = useMemo(() => {
    const capped: typeof hunks = [];
    let count = 0;
    for (const group of hunks) {
      if (count >= 2000) break;
      capped.push(group);
      count += 1 + group.lines.length;
    }
    return capped;
  }, [hunks]);
  // Every hook runs before the dock can bail out: a closed dock that skipped
  // the hunk memos would render more hooks the moment it opened, which React
  // rejects outright (error #310).
  if (!pane.mounted) return null;
  const fileCount = s.git?.files.length ?? 0;
  const statFiles = s.inspectorTab === "diff" ? diffData?.files ?? [] : s.git?.files ?? [];
  const added = statFiles.reduce((sum, file) => sum + file.added, 0);
  const removed = statFiles.reduce((sum, file) => sum + file.removed, 0);
  const openFile = (path: string) => {
    setError(null);
    s.openFileDiff(path);
  };
  const closeFile = (path: string) => s.closeFileDiff(path);
  const granted = () => {
    if (workspace?.grantId || !isTauri()) return true;
    setError("This folder is not granted. Re-open it to restore access.");
    return false;
  };
  /** One git action at a time, with its failure shown in the dock. */
  const run = async (key: string, failure: string, action: () => Promise<unknown>) => {
    if (!workspace || !granted() || busy) return false;
    setError(null);
    setNotice(null);
    setBusy(key);
    try { await action(); return true; }
    catch (cause) { setError(describeError(failure, cause)); return false; }
    finally { setBusy(null); }
  };
  const openCommit = (operation?: CommitOperation) => {
    setError(null);
    setNotice(null);
    commitRequestId.current += 1;
    setCommitRequest({ id: commitRequestId.current, operation });
  };
  const createPullRequest = async () => {
    const branch = s.git?.branch;
    if (!branch || busy) return;
    if (!(await s.confirm({ title: `Create a pull request for ${branch}?`, body: "This pushes the branch, then opens a pull request with the GitHub CLI. The title and description come from the branch's commits.", confirmLabel: "Create pull request" }))) return;
    if (!(await run("push", "Could not push", () => s.pushBranch()))) return;
    // The branch may already have one (made elsewhere, or before a relaunch): show it instead of failing.
    if (!(await run("pr", "Could not read the pull request", () => s.refreshPullRequest(false)))) return;
    const existing = useAppStore.getState().pullRequest;
    if (existing?.url) { setNotice("This branch already has a pull request."); return; }
    if (existing?.unavailable) return;
    await run("pr", "Could not create the pull request", () => s.refreshPullRequest(true));
  };
  const discardOne = async (file: GitFile) => {
    if (!workspace || !granted() || busy) return;
    const label = file.status === "??"
      ? `Delete new file ${file.path}?`
      : `Discard changes to ${file.path}?`;
    if (!(await s.confirm({ title: label, body: "This cannot be undone.", confirmLabel: file.status === "??" ? "Delete" : "Discard", danger: true }))) return;
    setError(null);
    setBusy(file.path);
    try {
      await s.discardGitFiles([file.path]);
    } catch (cause) {
      setError(describeError(`Could not discard ${file.path}`, cause));
    } finally {
      setBusy(null);
    }
  };
  const discardHunk = async (path: string, hunk: number) => {
    if (!workspace || !granted() || busy) return;
    if (!(await s.confirm({ title: `Discard hunk ${hunk + 1} of ${path}?`, body: "The file is unstaged first. This cannot be undone.", confirmLabel: "Discard", danger: true }))) return;
    setError(null);
    setBusy(path + "#" + hunk);
    try {
      await s.discardGitHunk(path, hunk);
    } catch (cause) {
      setError(describeError("Could not discard that change", cause));
    } finally {
      setBusy(null);
    }
  };
  const cherryPickFile = async (path: string) => {
    if (!worktree || !workspace || !granted() || busy) return;
    if (s.inspectorTab === "diff" && s.reviewScope === "lastTurn") return;
    const scope = s.inspectorTab === "diff" ? s.reviewScope : "all";
    const targetName = baseWorkspace?.name ?? "Local";
    await run(`pick:${path}`, `Could not cherry-pick ${path}`, async () => {
      const res = await s.cherryPickWorktreeChange({
        grantId: worktree.grantId,
        path,
        hunk: null,
        scope,
        ...(scope === "branch" ? { base: s.reviewBase } : {}),
        ...(activeArenaCandidate ? { candidateId: activeArenaCandidate.id, candidateLabel: activeArenaCandidate.label } : {}),
      });
      setNotice(res.alreadyApplied
        ? `${path} is already applied in ${targetName}.`
        : `Cherry-picked ${path} into ${targetName}.`);
    });
  };
  const cherryPickHunk = async (path: string, hunk: number) => {
    if (!worktree || !workspace || !granted() || busy) return;
    if (s.reviewScope === "lastTurn") return;
    const targetName = baseWorkspace?.name ?? "Local";
    await run(`pick:${path}#${hunk}`, `Could not cherry-pick hunk ${hunk + 1} of ${path}`, async () => {
      const res = await s.cherryPickWorktreeChange({
        grantId: worktree.grantId,
        path,
        hunk,
        scope: s.reviewScope,
        ...(s.reviewScope === "branch" ? { base: s.reviewBase } : {}),
        ...(activeArenaCandidate ? { candidateId: activeArenaCandidate.id, candidateLabel: activeArenaCandidate.label } : {}),
      });
      setNotice(res.alreadyApplied
        ? `Hunk ${hunk + 1} of ${path} is already applied in ${targetName}.`
        : `Cherry-picked hunk ${hunk + 1} of ${path} into ${targetName}.`);
    });
  };
  const discardAll = async () => {
    if (!workspace || !fileCount || !granted() || busy) return;
    if (!(await s.confirm({ title: `Discard all ${fileCount} uncommitted change${fileCount === 1 ? "" : "s"}?`, body: "Tracked files restore, new files are deleted. This cannot be undone.", confirmLabel: "Discard all", danger: true }))) return;
    setError(null);
    setBusy("all");
    try {
      await s.discardAllGit();
    } catch (cause) {
      setError(describeError("Could not discard the changes", cause));
    } finally {
      setBusy(null);
    }
  };
  const initRepo = async () => {
    if (!workspace || !granted() || busy) return;
    const target = { id: workspace.id, grantId: workspace.grantId ?? null };
    if (!(await s.confirm({ title: `Initialize a git repository in ${workspace.name}?`, body: `This creates a .git folder inside ${workspace.name}. Existing files stay exactly as they are and nothing is committed.`, confirmLabel: "Initialize" }))) return;
    // The confirmation can outlive a workspace switch or a re-issued grant:
    // initialize only the folder the user just agreed to.
    const current = activeWorkspace(useAppStore.getState());
    if (!current || current.id !== target.id || (current.grantId ?? null) !== target.grantId) return;
    setError(null);
    setBusy("init");
    try {
      await s.initializeGit();
    } catch (cause) {
      const latest = currentWorkspace(useAppStore.getState());
      if (latest?.id === target.id && (latest.grantId ?? null) === target.grantId) setError(describeError("Could not initialize the repository", cause));
    } finally {
      setBusy(null);
    }
  };
  const toggleStage = async (file: GitFile) => {
    if (!workspace || !granted() || busy) return;
    const staged = file.status[0] !== " " && file.status[0] !== "?";
    setError(null);
    setBusy(file.path);
    try {
      await s.stageGitFiles([file.path], !staged);
    } catch (cause) {
      setError(describeError(`Could not ${staged ? "unstage" : "stage"} ${file.path}`, cause));
    } finally {
      setBusy(null);
    }
  };
  const renderRow = (file: GitFile) => {
    const separator = file.path.lastIndexOf("/");
    const name = file.path.slice(separator + 1);
    const directory = separator >= 0 ? file.path.slice(0, separator) : "";
    const staged = file.status[0] !== " " && file.status[0] !== "?";
    const statusLabel = humanizeGitStatus(file.status);
    return (
    <div key={file.path} className={`file-row ${activeTab?.path === file.path ? "active" : ""}`}>
      <button className="file-open" aria-label={`Open changes for ${file.path}`} title={`${statusLabel} · ${file.path}`} onClick={() => openFile(file.path)}>
        <span className="path"><span className="file-name">{name}</span>{directory ? <span className="file-directory">{directory}</span> : null}</span>
        {statusLabel !== "Modified" ? <span className={`file-status s-${file.status.trim().replace("??", "new") || "m"}`}>{statusLabel}</span> : null}
        {file.status !== "??" && <><span className={`add${file.added ? "" : " zero"}`}>+{file.added}</span><span className={`del${file.removed ? "" : " zero"}`}>−{file.removed}</span></>}
      </button>
      <button type="button" className="file-stage" role="checkbox" aria-label={`Stage ${file.path}`} title={staged ? "Unstage file" : "Stage file"} aria-checked={staged} disabled={busy === file.path} onClick={() => void toggleStage(file)}><span aria-hidden="true">{staged ? <Check size={11} strokeWidth={2.5} /> : null}</span></button>
      {worktree ? <button type="button" className={`icon-btn small file-cherry-pick${isArenaHunkPicked(s.arenaPickedHunks, worktree.grantId, file.path, null) ? " picked" : ""}`} aria-label={`Cherry-pick ${file.path} to Local`} data-tooltip-align="end" data-tooltip={isArenaHunkPicked(s.arenaPickedHunks, worktree.grantId, file.path, null) ? "Cherry-picked to Local" : "Cherry-pick file to Local"} disabled={busy === `pick:${file.path}`} onClick={() => void cherryPickFile(file.path)}><GitMerge size={12} /></button> : null}
      <button className="icon-btn small file-discard" aria-label={`Discard changes to ${file.path}`} data-tooltip-align="end" data-tooltip="Discard changes" disabled={busy === file.path} onClick={() => void discardOne(file)}><Undo2 size={13} /></button>
    </div>
    );
  };
  const unstagedPaths = (s.git?.files ?? []).filter((file) => file.status === "??" || (file.status[1] ?? " ") !== " ").map((file) => file.path);
  const activeVisualKey = workspace ? browserViewKey(workspace.path, s.selectedSessionId ?? undefined) : "";
  const activeVisualDiff = activeVisualKey ? s.browserVisualDiffs[activeVisualKey] ?? null : null;
  const viewTitle = s.inspectorTab === "activity" ? "Overview" : s.inspectorTab === "files" ? "Files" : s.inspectorTab === "graph" ? "History" : s.inspectorTab === "visual" ? "Visual diff" : "Changes";
  const panelTab: PanelTab = s.inspectorTab === "activity" || s.inspectorTab === "files" ? s.inspectorTab : "changes";
  // Arrow keys move between tabs and choose them, as a tab strip does.
  const tabKey = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const at = PANEL_TABS.findIndex((tab) => tab.value === panelTab);
    const next = event.key === "ArrowRight" ? at + 1 : event.key === "ArrowLeft" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? PANEL_TABS.length - 1 : null;
    if (next == null) return;
    event.preventDefault();
    const tab = PANEL_TABS[(next + PANEL_TABS.length) % PANEL_TABS.length];
    s.setInspectorTab(tab.value);
    document.getElementById(`dock-tab-${tab.value}`)?.focus();
  };
  const remoteOptions: SelectMenuOption[] = [];
  if (fileCount && s.git?.branch) remoteOptions.push({ value: "commit-push", label: "Commit and push", description: "Choose changes and a message, then push this branch", disabled: Boolean(busy), icon: <Check size={12} /> });
  if (s.git?.branch) {
    remoteOptions.push({ value: "pull", label: busy === "pull" ? "Pulling…" : "Pull", description: threadRunning ? "Available when the running turn ends" : `Fast-forward ${s.git.branch} to its upstream`, disabled: Boolean(busy) || threadRunning, icon: <Download size={12} /> });
    remoteOptions.push({ value: "push", label: "Push", description: `Push ${s.git.branch} with your git credentials`, disabled: Boolean(busy), icon: <Upload size={12} /> });
    if (!s.pullRequest?.url && !s.pullRequest?.unavailable) remoteOptions.push({ value: "pr", label: busy === "pr" ? "Creating…" : "Create pull request", description: "Push this branch and open a pull request", disabled: Boolean(busy) || s.pullRequestLoading, icon: <GitPullRequest size={12} /> });
  }
  if (s.git?.repository) remoteOptions.push({ value: "history", label: "History", description: "Branch topology and recent commits", icon: <GitGraph size={12} /> });
  const remoteAction = (value: string) => {
    if (value === "commit-push") openCommit("commit-push");
    else if (value === "pull") void run("pull", "Could not pull", async () => { await s.pullBranch(); setNotice(`Pulled ${s.git?.branch}.`); });
    else if (value === "push") openCommit("push");
    else if (value === "pr") void createPullRequest();
    else if (value === "history") s.setInspectorTab("graph");
  };
  const refreshing = s.gitLoading || reviewLoading || Boolean(s.gitGraphLoading);
  const refreshButton = <button className="icon-btn small" aria-label={graphView ? "Refresh history" : "Refresh changes"} data-tooltip-align="end" data-tooltip="Refresh" disabled={!workspace || refreshing} onClick={() => { if (graphView) void s.refreshGitGraph(); else if (scoped) void s.refreshReview(); else void s.refreshGit(); }}><RefreshCw size={13} className={refreshing ? "spin" : ""} /></button>;
  const backButton = <button type="button" className="icon-btn small dock-back" aria-label="Back to changes" data-tooltip="Back to changes" onClick={() => s.setInspectorTab("changes")}><ChevronLeft size={14} /></button>;
  // Session files always show (new files the agent created included); unrelated
  // untracked files hide behind a toggle so the list stays scannable.
  const hiddenUntracked = otherFiles.filter((file) => file.status === "??");
  const visibleOther = showUntracked ? otherFiles : otherFiles.filter((file) => file.status !== "??");
  const untrackedToggle = hiddenUntracked.length ? (
    <button type="button" className="text-btn dock-toggle" aria-expanded={showUntracked} onClick={() => setShowUntracked((show) => !show)}>
      {showUntracked ? "Hide untracked files" : `Show ${hiddenUntracked.length} untracked file${hiddenUntracked.length === 1 ? "" : "s"}`}
    </button>
  ) : null;
  return <aside ref={asideRef} className={`dock${pane.closing ? " closing" : ""}`} aria-label="Inspector" style={{ "--dock-width": `${width}px` } as React.CSSProperties}>
    <div
      className="dock-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${viewTitle} pane`}
      aria-valuemin={bounds.min}
      aria-valuemax={bounds.max}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={startResize}
      onKeyDown={resizeKey}
    />
    <div className="dock-head">
      <div className="dock-tabs" role="tablist" aria-label="Side panel views">
        {PANEL_TABS.map((tab) => {
          const selected = tab.value === panelTab;
          return <button key={tab.value} type="button" role="tab" id={`dock-tab-${tab.value}`} aria-selected={selected} aria-controls="dock-panel" tabIndex={selected ? 0 : -1} onKeyDown={tabKey} onClick={() => { if (tab.value !== s.inspectorTab) s.setInspectorTab(tab.value); }}>
            {tab.label}{tab.value === "changes" && fileCount ? <span className="dock-tab-count">{fileCount}</span> : null}
          </button>;
        })}
      </div>
      <span className="grow" />
      <button className="icon-btn small" aria-label={s.dockExpanded ? "Restore split view" : `Expand ${viewTitle.toLowerCase()}`} aria-pressed={s.dockExpanded} data-tooltip-align="end" data-tooltip={s.dockExpanded ? "Restore split view" : "Expand"} onClick={() => s.setDockExpanded(!s.dockExpanded)}>{s.dockExpanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}</button>
      <button className="icon-btn small" aria-label="Close side panel" data-tooltip-align="end" data-tooltip={`Close  ${shortcutText("toggle-changes")}`} onClick={() => s.setDockOpen(false)}><X size={14} /></button>
    </div>
    {reviewView && s.gitLoading ? <p className="review-note">Refreshing changes…</p> : null}
    {visibleError && <div className="banner" role="alert"><span>{visibleError}</span><button className="ghost-btn small" onClick={() => { setError(null); if (scoped) void s.refreshReview(); else void s.refreshGit(); }}>Retry</button></div>}
    {notice ? <p className="review-note dock-notice" role="status">{notice}</p> : null}
    {reviewView && (!workspace ? <p className="review-note">Open a workspace to review changes.</p> : !scoped && !s.git && !s.gitLoading && !s.gitError ? <p className="review-note">Loading changes…</p> : null)}
    <div id="dock-panel" role="tabpanel" aria-label={viewTitle}>
    {graphView ? <div className="review-controls">
      {backButton}
      <span className="review-controls-title">History</span>
      <span className="grow" />
      {refreshButton}
    </div> : null}
    {reviewView ? <>
      <div className="review-controls">
        {s.inspectorTab === "diff" ? backButton : null}
        <SelectMenu id="review-scope" ariaLabel="Review scope" value={s.inspectorTab === "changes" ? "all" : s.reviewScope} placeholder="All changes" options={SCOPE_OPTIONS} onChange={(value) => { const scope = REVIEW_SCOPES.find((scope) => scope === value); if (scope) { s.setReviewScope(scope); s.setInspectorTab("diff"); } }} />
        {s.inspectorTab === "diff" && diffData && diffData.files.length > 1 ? <SelectMenu id="review-file" className="review-file" ariaLabel="Review file" value={activeTab?.path} placeholder="Choose file" options={diffData.files.map((file) => ({ value: file.path, label: file.path }))} onChange={(path) => s.openFileDiff(path, true)} /> : <span className="grow" />}
        {s.inspectorTab === "changes" && fileCount && unstagedPaths.length ? <button type="button" className="ghost-btn small" disabled={Boolean(busy)} onClick={() => void run("stage", "Could not stage the files", () => s.stageGitFiles(unstagedPaths, true))}>Stage all</button> : null}
        {refreshButton}
        {s.inspectorTab === "changes" && remoteOptions.length ? <SelectMenu id="git-actions" className="action-menu git-more" ariaLabel="Git actions" value="" placeholder="" options={remoteOptions} onChange={remoteAction} icon={<Ellipsis size={15} />} /> : null}
      </div>
      {s.inspectorTab === "diff" && s.reviewScope === "branch" ? <form className="review-base" onSubmit={(event) => { event.preventDefault(); if (baseDraft.trim() === s.reviewBase) void s.refreshReview(); else s.setReviewBase(baseDraft); }}>
        <input aria-label="Base branch or commit" placeholder="Base branch or commit" value={baseDraft} maxLength={256} onChange={(event) => setBaseDraft(event.target.value)} />
        <button type="submit" className="ghost-btn small" disabled={!baseDraft.trim()}>Compare</button>
      </form> : null}
      {s.inspectorTab === "diff" && scoped ? <p className="review-note review-scope-note">{s.reviewNotice ?? (s.reviewScope === "lastTurn" ? "Saved changes during the last finished run, including shell or other app edits made during that run." : s.reviewScope === "branch" ? `Committed changes since the common ancestor with ${s.reviewBase}.` : s.reviewScope === "staged" ? "Changes staged for the next commit." : "Edits not yet staged, including new files.")}</p> : null}
      {arenaCandidates.length > 0 ? <section className="arena-dock-bar" aria-label="Arena candidates">
        <div className="arena-dock-pills" role="group" aria-label="Switch review target">
          <button type="button" className={`arena-dock-pill${!worktree ? " active" : ""}`} aria-pressed={!worktree} onClick={() => s.inspectArenaLocal()}>Local</button>
          {arenaCandidates.map((cand, index) => {
            const active = activeArenaCandidate?.id === cand.id;
            const verifyClass = cand.verification ? (cand.verification.ok ? " pass" : " fail") : "";
            return (
              <button
                key={cand.id}
                type="button"
                className={`arena-dock-pill${active ? " active" : ""}`}
                aria-pressed={active}
                onClick={() => void s.inspectArenaCandidate(cand.id, { openDiff: s.inspectorTab === "diff" })}
              >
                {verifyClass ? <span className={`arena-dock-dot${verifyClass}`} aria-hidden="true" /> : null}
                <span>#{index + 1} {cand.label}</span>
              </button>
            );
          })}
        </div>
        <div className="arena-dock-actions">
          {activeArenaCandidate && activeArenaCandidate.status !== "running" && activeArenaCandidate.status !== "pending" ? (
            <button
              type="button"
              className="ghost-btn small"
              disabled={Boolean(busy) || activeArenaCandidate.adopted}
              onClick={() => void run(`adopt:${activeArenaCandidate.id}`, `Could not adopt ${activeArenaCandidate.label}`, () => s.adoptArenaCandidate(activeArenaCandidate.id))}
            >
              <Upload size={11} aria-hidden="true" />
              {activeArenaCandidate.adopted ? "Adopted" : "Adopt all"}
            </button>
          ) : !worktree && arenaPickedCount > 0 ? (
            <span className="arena-picked-count">{arenaPickedCount} picked</span>
          ) : null}
          <button type="button" className="ghost-btn small" onClick={() => s.openArena()}>Scorecard</button>
        </div>
      </section> : null}
    </> : null}
    {s.inspectorTab === "files" ? <FilesPanel workspace={workspace} /> : s.inspectorTab === "activity" ? <OverviewPanel /> : s.inspectorTab === "graph" ? <GitGraphPanel /> : s.inspectorTab === "visual" ? <VisualDiffPanel
      diff={activeVisualDiff}
      busy={busy === "visual"}
      backButton={backButton}
      onCaptureDiff={() => void run("visual", "Could not capture visual diff", async () => {
        const res = await s.controlBrowser({ action: "visualDiff" });
        if (res?.visualBaseline && !res.visualDiff) setNotice("Baseline updated from the current page. Make edits and re-capture to compare.");
      })}
      onResetBaseline={() => void run("visual", "Could not reset visual baseline", async () => {
        const res = await s.controlBrowser({ action: "visualBaseline" });
        if (res?.visualBaseline) setNotice("Visual baseline reset to the current page.");
      })}
      onSendToAgent={s.sendVisualDiffToAgent}
      onOpenImages={s.openViewer}
    /> : s.git?.repository === false && !scoped ? <div className="nonrepo">
      <p className="review-note">Changes needs git to review edits in {workspace?.name ?? "this workspace"}.</p>
      <button className="primary nonrepo-init" disabled={busy === "init" || s.gitLoading} onClick={() => void initRepo()}>
        {busy === "init" || s.gitLoading ? "Initializing…" : "Initialize repository"}
      </button>
    </div> : s.git && s.inspectorTab === "changes" ? <><div className="scroll">
      {(s.git.conflicted?.length ?? 0) > 0 ? <ConflictPanel
        operation={s.git.operation}
        conflicted={s.git.conflicted ?? []}
        busy={Boolean(busy)}
        onOpen={openFile}
        onAbort={() => void run("abort", "Could not abort the operation", async () => {
          if (!(await s.confirm({ title: `Abort the ${s.git?.operation ?? "merge"}?`, body: "Git restores the repository to the state it was in before the operation started. Conflicted edits made since then are discarded.", confirmLabel: "Abort operation" }))) return;
          await s.abortGitOperation();
          setNotice("Operation aborted. The repository is back to its pre-operation state.");
        })}
        onHandToAgent={() => {
          const files = s.git?.conflicted ?? [];
          s.setComposer(`Resolve the merge conflicts in ${files.join(", ")}. For each conflicted file, choose the correct resolution (ours, theirs, or a blend), remove every conflict marker, and stage the file when it is resolved. Do not commit.`);
          document.getElementById("prompt")?.focus();
        }}
      /> : null}
      {s.pullRequest?.unavailable ? <p className="review-note">{s.pullRequest.unavailable}</p> : null}
      {s.pullRequest?.url ? <p className="review-note pr-line">
        <GitPullRequest size={12} aria-hidden="true" />
        <button type="button" className="text-btn" onClick={() => void openUrl(s.pullRequest!.url!).catch((cause) => setError(describeError("Could not open the pull request", cause)))}>Pull request #{s.pullRequest.number}</button>
        <span>{s.pullRequest.state === "MERGED" ? "merged" : s.pullRequest.state === "CLOSED" ? "closed" : s.pullRequest.checks === "none" || !s.pullRequest.checks ? "no checks" : `checks ${s.pullRequest.checks}`}</span>
        <button type="button" className="icon-btn small" aria-label="Refresh pull request status" data-tooltip-align="end" data-tooltip="Refresh pull request status" disabled={s.pullRequestLoading} onClick={() => void run("pr-refresh", "Could not read the pull request", () => s.refreshPullRequest(false))}><RefreshCw size={12} className={s.pullRequestLoading ? "spin" : ""} /></button>
      </p> : null}
      {activeVisualDiff ? <section className={`visual-check-strip${activeVisualDiff.hasRegression ? " regression" : ""}`} aria-label="Visual check">
        <div className="visual-check-copy">
          <strong>{activeVisualDiff.hasRegression ? "Visual regression detected" : "Visual check"}</strong>
          <span>{visualDiffHeadline(activeVisualDiff)}</span>
          <span className="visual-check-url" title={activeVisualDiff.url}>{activeVisualDiff.url}</span>
        </div>
        <div className="visual-check-actions">
          <button type="button" className="ghost-btn small" onClick={() => s.setInspectorTab("visual")}>Compare</button>
          {activeVisualDiff.hasRegression || activeVisualDiff.diffPercent > 0 ? (
            <button type="button" className="ghost-btn small" onClick={() => s.sendVisualDiffToAgent(activeVisualDiff)}>Send to agent</button>
          ) : null}
          <button type="button" className="icon-btn small" aria-label="Dismiss visual check" data-tooltip="Dismiss visual check" onClick={() => s.dismissVisualDiff(activeVisualKey)}><X size={12} aria-hidden="true" /></button>
        </div>
      </section> : null}
      {sessionFiles.length ? <>
        <h3 className="dock-group">This thread</h3>
        {sessionFiles.map(renderRow)}
        {visibleOther.length || untrackedToggle ? <h3 className="dock-group">Other changes</h3> : null}
        {visibleOther.map(renderRow)}
        {untrackedToggle}
      </> : <>
        {visibleOther.map(renderRow)}
        {untrackedToggle}
        {!s.git.files.length && <p className="review-note">Working tree is clean.</p>}
      </>}
      {fileCount > 1 ? <button type="button" className="text-btn dock-toggle dock-danger" disabled={busy === "all"} onClick={() => void discardAll()}>Discard all {fileCount} changes</button> : null}
    </div>
    {/* The one commit action stays in reach at the foot, with what it would commit. */}
    {fileCount ? <div className="dock-foot">
      <span className="dock-foot-summary"><span className="dock-foot-files">{fileCount} {fileCount === 1 ? "file" : "files"}</span><span className={`add${added ? "" : " zero"}`}>+{added}</span><span className={`del${removed ? "" : " zero"}`}>−{removed}</span></span>
      <button type="button" className="primary commit-submit" disabled={Boolean(busy)} onClick={() => openCommit("commit")}><Check size={12} />Commit or push</button>
    </div> : null}
    </> : s.inspectorTab === "diff" ? <div className="diff-pane">
      {diffData?.truncated || parsed.truncated ? <p className="review-note">Diff truncated for performance.</p> : null}
      {/* One open file is already named by the file picker and the toolbar; tabs earn their row from two. */}
      {openFileTabs.length > 1 ? <div className="file-tabs" role="tablist" aria-label="Open files">{openFileTabs.map((tab) => <div key={tab.path} className={`file-tab ${tab.path === activeTab?.path ? "active" : ""}`}>
        <button role="tab" aria-selected={tab.path === activeTab?.path} title={tab.path} onClick={() => s.setActiveDiff(tab.path)}>{tab.path.split("/").pop()}</button>
        <button className="file-tab-close" aria-label={`Close ${tab.path}`} title="Close file" onClick={() => closeFile(tab.path)}><X size={11} /></button>
      </div>)}</div> : null}
      {activeConflicted && activeTab && conflictText?.path === activeTab.path ? <ConflictHunks
        path={activeTab.path}
        text={conflictText.text}
        busy={Boolean(busy)}
        onResolve={(path, hunk, choice: ConflictChoice) => void run(`resolve:${path}#${hunk}`, "Could not resolve that conflict hunk", async () => {
          await s.resolveGitConflict(path, hunk, choice);
          setNotice(`Kept ${choice} for conflict ${hunk + 1} of ${path}.`);
        })}
      /> : null}
      <div className="diff" role="log" aria-label={scoped ? `${SCOPE_LABELS[s.reviewScope]} diff` : "Uncommitted diff"} aria-busy={reviewLoading}>
        {activeTab ? <div className="diff-toolbar"><span className="path" title={activeTab.path}>{activeTab.path.split("/").pop()}</span>
          {activeFile ? <div className="segmented diff-mode" role="group" aria-label="Diff layout">
            <button className={diffMode === "unified" ? "active" : ""} aria-pressed={diffMode === "unified"} onClick={() => setDiffMode("unified")}>Unified</button>
            <button className={diffMode === "split" ? "active" : ""} aria-pressed={diffMode === "split"} onClick={() => setDiffMode("split")}>Split</button>
          </div> : null}
          <span className="grow" />
          {worktree && s.reviewScope !== "lastTurn" ? (() => {
            const pickedFile = isArenaHunkPicked(s.arenaPickedHunks, worktree.grantId, activeTab.path, null);
            return (
              <button
                type="button"
                className={`ghost-btn small hunk-pick-btn${pickedFile ? " picked" : ""}`}
                aria-label={`Cherry-pick ${activeTab.path} to Local`}
                disabled={busy === `pick:${activeTab.path}`}
                onClick={() => void cherryPickFile(activeTab.path)}
              >
                {pickedFile ? <><Check size={12} aria-hidden="true" /> Cherry-picked file</> : <><GitMerge size={12} aria-hidden="true" /> Cherry-pick file</>}
              </button>
            );
          })() : null}
          <button className="icon-btn small" aria-label={scoped ? "Open current file" : "Open file"} data-tooltip-align="end" data-tooltip={scoped ? "Open current file" : "Open file"} onClick={() => { if (!workspace) return; if (!workspace.grantId && isTauri()) { setError("This folder is not granted. Re-open it to restore access."); return; } void openPath(`${workspace.path}/${activeTab.path}`, workspace.grantId ?? "preview", useAppStore.getState().editor).catch((cause) => setError(describeError(`Could not open ${activeTab.path}`, cause))); }}><ExternalLink size={13} /></button>
          {activeFile ? <button className="icon-btn small" aria-label="Copy patch" data-tooltip-align="end" data-tooltip="Copy patch" onClick={() => void navigator.clipboard.writeText(activeFile.patch)}><Copy size={13} /></button> : null}
          {activeFile ? <button className="icon-btn small" aria-label="Export patch" data-tooltip-align="end" data-tooltip="Export patch" onClick={() => { const name = activeTab.path.split("/").pop() ?? "patch"; void saveOutputText(`${name}.patch`, activeFile.patch, false).catch((cause) => setError(describeError(`Could not export ${name}.patch`, cause))); }}><Download size={13} /></button> : null}
          {activeEntry && !scoped ? <button className="icon-btn small" aria-label={`Discard changes to ${activeEntry.path}`} data-tooltip-align="end" data-tooltip="Discard changes" onClick={() => void discardOne(activeEntry)}><Undo2 size={13} /></button> : null}
        </div> : null}
        {diffMode === "split" && !splitReady && activeFile ? <p className="review-note">Widen Changes to use split view</p> : null}
        {activeFile?.header.some((line) => line.startsWith("old mode")) ? <p className="review-note">{activeFile.header.filter((line) => /^(old|new) mode /.test(line)).join(" · ")}</p> : null}
        {!lines.length && !s.reviewNotice && !visibleError && <p className="review-note">{scoped && !diffData ? reviewLoading || s.gitLoading ? "Loading review…" : "" : skippedReason ?? (activeFile?.header.some((line) => line.startsWith("new file mode")) ? "This new file is empty." : activeFile?.header.some((line) => line.startsWith("old mode")) ? "File mode changed." : activeTab && !activeFile ? "This file has no diff preview." : parsed.files.length && !openFileTabs.length ? "No file open. Choose a file above." : scoped ? `No ${s.reviewScope === "lastTurn" ? "saved changes in the last turn" : s.reviewScope === "branch" ? "committed changes against this base" : `${SCOPE_LABELS[s.reviewScope].toLowerCase()} changes`}.` : s.git?.dirty ? "Changed files are untracked or non-text. See Changes." : "No uncommitted changes.")}</p>}
        {renderedHunks.map((group) => {
          const pickedHunk = worktree ? isArenaHunkPicked(s.arenaPickedHunks, worktree.grantId, activeTab?.path ?? "", group.index) : false;
          return (
          <div key={group.start} className="hunk-block">
            <div className="hunk hunk-head">
              <span>{group.header.text}</span>
              {worktree && activeTab && s.reviewScope !== "lastTurn" ? (
                <button
                  type="button"
                  className={`ghost-btn small hunk-pick-btn${pickedHunk ? " picked" : ""}`}
                  aria-label={`Cherry-pick hunk ${group.index + 1} of ${activeTab.path} to Local`}
                  disabled={busy === `pick:${activeTab.path}#${group.index}`}
                  onClick={() => void cherryPickHunk(activeTab.path, group.index)}
                >
                  {pickedHunk ? <><Check size={11} aria-hidden="true" /> Cherry-picked</> : <><GitMerge size={11} aria-hidden="true" /> Cherry-pick</>}
                </button>
              ) : null}
              {activeFile && !scoped && activeEntry?.status !== "??" ? <button className="icon-btn small" aria-label={`Discard hunk ${group.index + 1} of ${activeTab?.path}`} data-tooltip-align="end" data-tooltip="Discard hunk (unstages the file)" disabled={busy === `${activeTab?.path}#${group.index}`} onClick={() => { if (activeTab) void discardHunk(activeTab.path, group.index); }}><Undo2 size={11} /></button> : null}
            </div>
            <DiffLines lines={group.lines} mode={splitReady ? "split" : "unified"} path={activeTab?.path} onComment={activeTab ? (line) => {
              const target = commentTarget(line);
              if (target) setCommenting({ path: activeTab.path, ...target, context: commentContext(group.header.text, group.lines, line), text: "" });
            } : undefined} onOpenInEditor={activeTab && workspace ? (line) => {
              const target = commentTarget(line);
              if (!target || target.removed) return;
              if (!workspace.grantId && isTauri()) { setError("This folder is not granted. Re-open it to restore access."); return; }
              void openPath(`${workspace.path}/${activeTab.path}`, workspace.grantId ?? "preview", useAppStore.getState().editor, target.line).catch((cause) => setError(describeError(`Could not open ${activeTab.path}`, cause)));
            } : undefined} />
          </div>
          );
        })}
        {renderedHunks.length < hunks.length ? <p className="review-note">Showing the first hunks of this file.</p> : null}
      </div>
      {commenting ? <form className="line-comment-form" onSubmit={(event) => {
        event.preventDefault();
        if (!commenting.text.trim()) return;
        s.addLineComment({ ...commenting, text: commenting.text.trim() });
        setCommenting(null);
      }}>
        <label htmlFor="line-comment">Comment on {commenting.path}:{commenting.line}{commenting.removed ? " (removed line)" : ""}</label>
        <textarea id="line-comment" autoFocus rows={2} maxLength={2000} value={commenting.text} onChange={(event) => setCommenting({ ...commenting, text: event.target.value })} onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setCommenting(null); }
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
        }} />
        <div className="line-comment-row">
          <button type="button" className="ghost-btn small" onClick={() => setCommenting(null)}>Cancel</button>
          <button type="submit" className="ghost-btn small" disabled={!commenting.text.trim()}>Add comment</button>
        </div>
      </form> : null}
      {s.lineComments.length ? <section className="line-comments" aria-label="Pending comments">
        <ul>{s.lineComments.map((comment) => <li key={comment.id}>
          <button type="button" className="text-btn" title="Show this file" onClick={() => s.openFileDiff(comment.path, true)}>{comment.path.split("/").pop()}:{comment.line}</button>
          <span>{comment.text}</span>
          <button type="button" className="icon-btn small" aria-label={`Remove comment on ${comment.path}:${comment.line}`} data-tooltip-align="end" data-tooltip="Remove comment" onClick={() => s.removeLineComment(comment.id)}><X size={12} /></button>
        </li>)}</ul>
        <button type="button" className="ghost-btn small" disabled={Boolean(busy)} title="Send every comment to the agent as one message" onClick={() => void run("comments", "Could not send the comments", s.sendLineComments)}>{busy === "comments" ? "Sending…" : `Send ${s.lineComments.length} comment${s.lineComments.length === 1 ? "" : "s"}`}</button>
      </section> : null}
    </div> : null}
    </div>
    <CommitDialog request={commitRequest} onClose={() => setCommitRequest(null)} onNotice={setNotice} />
  </aside>;
}
