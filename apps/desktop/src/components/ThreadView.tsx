import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { backgroundAgents, describeAgents, describeLive, estimateTurnTokens, trailingWork } from "../lib/agent";
import { GitFork, MessagesSquare, ArrowDown, ArrowUpRight, TriangleAlert, Bug, CircleAlert, FlaskConical, FolderOpen, GitCompareArrows, LoaderCircle, Pencil, ScanSearch, WifiOff, X } from "lucide-react";
import { BrowserGlyph, PanelGlyph, SearchGlyph, TerminalGlyph } from "./Glyph";
import { WorkspaceIcon } from "./WorkspaceIcon";
import { NextPromptChip, nextPromptFor } from "./NextPromptChip";
import { SelectMenu } from "./SelectMenu";
import { Orb } from "./Orb";
import { BranchMenu } from "./BranchMenu";
import { FindBar } from "./FindBar";
import { TurnRail } from "./TurnRail";
import { WorkLocation } from "./WorkLocation";
import { TerminalPane } from "./TerminalPane";
import { BrowserPane } from "./BrowserPane";
import { shortcutText } from "../lib/commands";
import { EXIT_FAST_MS, usePresence, useRetained } from "../lib/presence";
import { useFollowScroll } from "../lib/useFollowScroll";
import { Collapse } from "./Presence";
import { currentThread, currentWorkspace, needsGrant, needsWorkspace, turnTokens, useAppStore } from "../lib/store";
import { formatDuration, formatTokens } from "../lib/format";
import { formatTokenSpeed, readTokenSpeed } from "../lib/tokenSpeed";
import type { Thread } from "../lib/types";
import { AgentTimeline, WorkingIndicator } from "./AgentTimeline";
import { PendingMessage } from "./ThreadMessage";
import { ReviewDock } from "./ReviewDock";
import { defaultTier, isPeak, modelFor, tiersFor } from "../lib/effort";
import { orchestratorRouteFloor, orchestratorRouteLabel } from "../lib/orchestrator";
import { ApprovalCard } from "./ApprovalCard";
import { Composer } from "./Composer";
import { ErrorBoundary } from "./ErrorBoundary";
import { SplitPane } from "./SplitPane";
import { HandoffSourceChip } from "./HandoffDialog";
import { UserInputCards } from "./UserInputCards";
import { AGENT_LABELS, type AgentId } from "../lib/types";

function Activity({ thread, closing = false }: { thread: Thread; closing?: boolean }) {
  const waiting = !!thread.pendingApproval || Boolean(thread.userInputs?.length);
  // Turns the host started (or ones already running when the thread opened) have no send time; count from when we saw them.
  const [seen] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(timer); }, []);
  const reported = turnTokens(thread) ?? 0;
  const estimated = estimateTurnTokens(thread.items);
  // Prefer the host's count; until it catches up, show the streamed estimate marked with "~".
  const tokens = reported >= estimated ? (reported ? `${formatTokens(reported)} tokens` : "") : `~${formatTokens(estimated)} tokens`;
  const speedReading = readTokenSpeed(thread.tokenSpeed, now);
  const speed = !closing && !waiting && !thread.cancelRequested && speedReading && !speedReading.idle ? formatTokenSpeed(speedReading.tokensPerSecond) : "";
  const route = thread.activeTurnId ? thread.routes?.[thread.activeTurnId] : undefined;
  const routeFloor = route ? orchestratorRouteFloor(route) : undefined;
  const live = useMemo(() => trailingWork(thread.items), [thread.items]);
  const liveAction = useMemo(() => describeLive(live), [live]);
  // The agent's updates are in the transcript above; this line names what is happening now.
  const newest = thread.items[thread.items.length - 1];
  const writing = !live.length && newest?.kind === "agentMessage" && newest.status !== "completed";
  const label = thread.userInputs?.length ? "Waiting for your answer" : thread.pendingApproval ? "Waiting for approval" : thread.cancelRequested ? "Stopping…" : liveAction ?? (writing ? "Responding" : undefined) ?? describeAgents(backgroundAgents(thread.items)) ?? thread.goal?.currentWork ?? "Working";
  const meta = [formatDuration(now - (thread.turnStartedAt ?? seen)), route ? `${orchestratorRouteLabel(route)} route${routeFloor ? " · floor" : ""}` : "", tokens, speed].filter(Boolean).join(" · ");
  const models = useAppStore((state) => state.models);
  const model = modelFor(models, thread.config ?? {});
  const tiers = tiersFor(model);
  const peak = isPeak(thread.config?.effort ?? defaultTier(model, tiers), tiers);
  const agentId: AgentId = "harness";
  const agentName = useAppStore((state) => state.agents.find((agent) => agent.id === agentId)?.name ?? AGENT_LABELS[agentId]);
  const retry = thread.retry && (!thread.activeTurnId || thread.activeTurnId === thread.retry.turnId) ? thread.retry : null;
  const retryIn = retry ? Math.max(0, Math.ceil((retry.retryAt - now) / 1000)) : 0;
  const stop = useAppStore((state) => state.stopTurn);
  return (
    <>
      <WorkingIndicator label={/retrying/i.test(thread.notice?.message ?? "") ? "Retrying" : thread.notice?.level === "warning" ? "Couldn't complete" : label} paused={waiting || thread.cancelRequested} peak={peak} meta={meta} live={live} agentId={agentId} agentName={agentName} closing={closing} />
      {retry ? (
        <div className="agent-notice info retry-notice" role="status">
          <LoaderCircle size={13} className="spin" aria-hidden="true" />
          <span>Attempt {retry.attempt} of {retry.maxAttempts} failed ({retry.reason}) · retrying{retryIn > 0 ? ` in ${retryIn}s` : "…"}</span>
          <button type="button" className="ghost-btn small" disabled={thread.cancelRequested} onClick={() => void stop()}>Stop</button>
        </div>
      ) : null}
      {thread.notice ? <div className={`agent-notice ${thread.notice.level}`} role="status"><TriangleAlert size={13} aria-hidden="true" /><span>{thread.notice.message}</span></div> : null}
    </>
  );
}

/** Agents launched by a finished turn can keep working; say so, so the thread doesn't look stopped. */
function BackgroundAgents({ thread, closing = false }: { thread: Thread; closing?: boolean }) {
  const running = useMemo(() => backgroundAgents(thread.items), [thread.items]);
  const label = describeAgents(running);
  const agentId: AgentId = "harness";
  const agentName = useAppStore((state) => state.agents.find((agent) => agent.id === agentId)?.name ?? AGENT_LABELS[agentId]);
  if (!label) return null;
  return <WorkingIndicator label={`${label} in the background`} agentId={agentId} agentName={agentName} closing={closing} />;
}

/** The project selector's last row, which opens the folder picker instead of switching. */
const OPEN_WORKSPACE = "\u0000open-workspace";

const SUGGESTIONS = [
  { icon: ScanSearch, title: "Explain this codebase", prompt: "Give me a tour of this codebase: the architecture, the main entry points, and how the pieces fit together." },
  { icon: Bug, title: "Find and fix a bug", prompt: "Look for a likely bug in this codebase, explain the root cause, and fix it." },
  { icon: FlaskConical, title: "Add missing tests", prompt: "Find the most important untested code in this codebase and write tests for it." },
  { icon: GitCompareArrows, title: "Review my changes", prompt: "Review my uncommitted changes for bugs, edge cases, and anything I should clean up before committing." },
];

function SplitFrame({ split, children }: { split: boolean; children: ReactNode }) {
  return split ? <div className="split-panes">{children}</div> : <>{children}</>;
}

export function ThreadView() {
  const thread = useAppStore(currentThread);
  const workspace = useAppStore(currentWorkspace);
  const s = useAppStore(useShallow((state) => ({
    restoringSession: state.restoringSession,
    pendingSend: state.pendingSend,
    error: state.error,
    agents: state.agents,
    git: state.git,
    dockOpen: state.dockOpen,
    dockExpanded: state.dockExpanded,
    inspectorTab: state.inspectorTab,
    shortcutOverrides: state.shortcutOverrides,
    offline: state.offline,
    renameThread: state.renameThread,
    workspaces: state.workspaces,
    selectWorkspace: state.selectWorkspace,
    threads: state.threads,
    setInspectorTab: state.setInspectorTab,
    setDockOpen: state.setDockOpen,
    setWorkspaceDialogOpen: state.setWorkspaceDialogOpen,
    pickWorkspaceFolder: state.pickWorkspaceFolder,
    selectThread: state.selectThread,
    setSettingsOpen: state.setSettingsOpen,
    dismissError: state.dismissError,
    persistNotice: state.persistNotice,
    dismissPersistNotice: state.dismissPersistNotice,
    setComposer: state.setComposer,
    suggestions: state.suggestions,
    suggestionsEnabled: state.suggestionsEnabled,
    refreshSuggestions: state.refreshSuggestions,
    selectedSessionId: state.selectedSessionId,
    fileIndex: state.fileIndex,
    closeSideChat: state.closeSideChat,
  })));
  const findOpen = useAppStore((state) => state.findOpen);
  const setFindOpen = useAppStore((state) => state.setFindOpen);
  const terminalOpen = useAppStore((state) => state.terminalOpen);
  const setTerminalOpen = useAppStore((state) => state.setTerminalOpen);
  const browserOpen = useAppStore((state) => state.browserOpen);
  // Split view puts a second thread beside this one; this pane stays the focused
  // one. The other pane stays mounted for one exit after it closes.
  const liveSplit = useAppStore((state) => (state.split && state.threads.some((item) => item.sessionId === state.split!.sessionId) ? state.split : null));
  const splitPresence = usePresence(Boolean(liveSplit));
  const shownSplit = useRetained(liveSplit);
  const splitSide = splitPresence.mounted && shownSplit ? shownSplit.side : null;
  const setBrowserOpen = useAppStore((state) => state.setBrowserOpen);
  const [editingTitle, setEditingTitle] = useState(false);
  const titleEditRequest = useAppStore((state) => state.titleEditRequest);
  const seenTitleEdit = useRef(titleEditRequest);
  useEffect(() => {
    if (seenTitleEdit.current === titleEditRequest) return;
    seenTitleEdit.current = titleEditRequest;
    setEditingTitle(true);
  }, [titleEditRequest]);
  const empty = !thread || thread.items.length === 0;
  const starting = !thread && workspace && s.pendingSend?.workspaceId === workspace.id ? s.pendingSend : null;
  const newThreadView = !thread || (empty && thread.status !== "running");
  const transcriptMounted = Boolean(workspace && !starting && !newThreadView);
  const lastUserItemId = useMemo(() => {
    const items = thread?.items;
    if (!items?.length) return undefined;
    for (let i = items.length - 1; i >= 0; i -= 1) {
      if (items[i].kind === "userMessage") return items[i].itemId;
    }
    return undefined;
  }, [thread?.items]);
  const turnSignal = thread ? `${thread.turnStartedAt ?? ""}:${lastUserItemId ?? ""}` : undefined;
  const contentSignal = thread ? `${thread.items.length}:${thread.status}:${thread.pendingApproval ? 1 : 0}:${thread.userInputs?.length ?? 0}` : undefined;
  const { scroller, content, jumpButton, showLatest, jump, pauseFollowing, scrollerProps } = useFollowScroll({
    sessionId: thread?.sessionId,
    active: transcriptMounted,
    turnSignal,
    contentSignal,
  });
  const turnFault = thread?.lastOutcome === "failed" || thread?.lastOutcome === "cancelled";
  const error = s.error || (turnFault ? null : thread?.error);
  // What a banner shows while it shrinks away, after its cause has cleared.
  const shownError = useRetained(error);
  const persistNotice = useRetained(s.persistNotice);
  const viewHealth = useRetained(thread?.viewHealth);
  const latest = usePresence(showLatest, EXIT_FAST_MS);
  const activeAgentId: AgentId = "harness";
  const activeAgentName = s.agents.find((agent) => agent.id === activeAgentId)?.name ?? AGENT_LABELS[activeAgentId];
  const topTitle = thread?.title ?? (workspace ? "No thread selected" : "Welcome");
  useEffect(() => { document.title = `${topTitle} · ${activeAgentName}`; }, [topTitle, activeAgentName]);
  const branch = s.git?.branch ?? thread?.hostBranch;
  const find = usePresence(Boolean(findOpen && thread && workspace && !newThreadView), EXIT_FAST_MS);
  // The live cards leave on the shared `closing` convention: presence keeps them
  // mounted for one rise-out exit instead of dropping them on the same frame.
  // The status line stays for the whole running turn, under the work as it lands,
  // so an update the agent writes mid-turn never swaps it out and back.
  const workingThread = thread?.status === "running" ? thread : undefined;
  const lastWorkingThread = useRetained(workingThread);
  const activity = usePresence(Boolean(workingThread));
  const background = usePresence(Boolean(thread && thread.status !== "running" && describeAgents(backgroundAgents(thread.items))));
  const refreshSuggestions = s.refreshSuggestions;
  const git = s.git;
  // Predicted starters belong to the workspace draft only. An empty thread
  // whose items have not loaded yet, and a restore still in flight, are not
  // that draft — refreshing them would spend a turn the user never sees.
  const suggestionDraft = !s.selectedSessionId && !s.restoringSession && Boolean(workspace);
  useEffect(() => {
    if (!suggestionDraft) return;
    void refreshSuggestions();
  }, [suggestionDraft, workspace?.id, git, s.fileIndex, s.suggestionsEnabled, refreshSuggestions]);
  // At launch the previous thread is reopened in the background; until it is
  // listed there is no thread yet, and offering a blank one would be a lie.
  const restoring = !thread && Boolean(s.restoringSession);
  // Same visibility the welcome card used: the draft's own stage, not an
  // opening thread, a restore, or a history failure.
  const suggestionsVisible = Boolean(workspace && newThreadView && !starting && !restoring && !thread?.opening && !thread?.historyFailed);
  // The cards fade out with the empty state instead of vanishing under the first message.
  const starters = usePresence(suggestionsVisible, EXIT_FAST_MS);
  // The empty thread is the workspace's home: its title page settles onto the
  // cards and the composer, which stays docked at the foot of the column.
  const home = Boolean(workspace && newThreadView && !starting);
  const changesOpen = s.inspectorTab === "changes" || s.inspectorTab === "diff";
  // One button for the side panel: it opens on Changes, and its tabs reach Files and Overview.
  const toggleSidePanel = () => {
    if (s.dockOpen) { s.setDockOpen(false); return; }
    if (!changesOpen && s.inspectorTab !== "graph" && s.inspectorTab !== "visual") s.setInspectorTab("changes");
    s.setDockOpen(true);
  };
  const sessionId = thread?.sessionId;
  const aboveComposer = useMemo(() => {
    const isRunning = thread?.status === "running";
    const jumpRow = latest.mounted ? (
      <div className="jump-latest-row">
        <button ref={jumpButton} className={`jump-latest${latest.closing ? " closing" : ""}${isRunning ? " live" : ""}`} tabIndex={latest.closing ? -1 : undefined} onClick={jump}>
          {isRunning ? <i className="jump-latest-dot" aria-hidden="true" /> : null}
          <ArrowDown size={13} aria-hidden="true" />
          Jump to latest
        </button>
      </div>
    ) : null;
    const questionDock = sessionId ? <div className="question-dock"><UserInputCards filter="questions" /></div> : null;
    return jumpRow || questionDock ? <>{jumpRow}{questionDock}</> : undefined;
  }, [latest.mounted, latest.closing, jump, jumpButton, thread?.status, sessionId]);
  const setComposer = s.setComposer;
  // The next-prompt chip follows the thread's turn state, so the memo lists
  // each field it reads; the thread object itself changes on every delta.
  const belowComposer = useMemo(() => {
    if (thread?.lastTurnId && thread.lastOutcome === "completed" && thread.status !== "running" && !thread.pendingApproval && !thread.userInputs?.length) {
      const reply = [...thread.items].reverse().find((item) => item.kind === "agentMessage" && item.status === "completed");
      const prompt = nextPromptFor({ lastOutcome: thread.lastOutcome, lastReplyText: reply?.text });
      if (prompt) return <NextPromptChip turnId={thread.lastTurnId} prompt={prompt} />;
    }
    if (!starters.mounted || !workspace) return undefined;
    const predicted = s.suggestionsEnabled && s.suggestions?.workspaceId === workspace.id ? s.suggestions : null;
    const chips: Array<{ icon?: typeof ScanSearch; title: string; prompt: string }> = (predicted?.items ?? SUGGESTIONS).slice(0, 4);
    return (
      <div className={`suggestions${starters.closing ? " closing" : ""}`} key={predicted?.signature ?? "static"} inert={starters.closing} style={{ "--n": chips.length } as CSSProperties}>
        {chips.map(({ icon: Icon = ArrowUpRight, title, prompt }, index) => (
          <button key={title} className="suggestion" aria-label={title} title={prompt} style={{ "--i": index } as CSSProperties} onClick={() => { setComposer(prompt); document.getElementById("prompt")?.focus(); }}>
            <Icon size={13} className="suggestion-icon" aria-hidden="true" />
            <span className="suggestion-title">{title}</span>
          </button>
        ))}
      </div>
    );
  }, [thread?.lastTurnId, thread?.lastOutcome, thread?.status, thread?.pendingApproval, thread?.userInputs?.length, thread?.items, starters.mounted, starters.closing, workspace, s.suggestionsEnabled, s.suggestions, setComposer]);
  // The right side sits inside one rounded frame so the left navigation shell wraps smoothly around it.
  return <div className="workspace-frame">
    <header className="topbar" data-tauri-drag-region>
      <nav className="crumbs" aria-label="Location">
        {workspace ? <>
          {/* The project selector: every open workspace, and a way to open another. */}
          <div className="project-select" title={workspace.path}>
            <SelectMenu
              id="project-select"
              ariaLabel="Workspace"
              heading="Workspaces"
              icon={<WorkspaceIcon icon={workspace.icon} size={14} />}
              value={workspace.id}
              placeholder={workspace.name}
              options={[
                ...s.workspaces.map((item) => ({ value: item.id, label: item.name, description: item.path, icon: <WorkspaceIcon icon={item.icon} size={15} /> })),
                { value: OPEN_WORKSPACE, label: "Open workspace…", heading: "Elsewhere", icon: <FolderOpen size={15} aria-hidden="true" /> },
              ]}
              onChange={(value) => {
                if (value === OPEN_WORKSPACE) s.setWorkspaceDialogOpen(true);
                else if (value !== workspace.id) void s.selectWorkspace(value);
              }}
            />
          </div>
          <span className="crumb-sep" aria-hidden="true">/</span>
        </> : null}
        {editingTitle && thread ? (
          <input
            className="title-edit"
            defaultValue={thread.title}
            autoFocus
            aria-label="Thread name"
            onFocus={(event) => event.target.select()}
            onBlur={(event) => { s.renameThread(thread.sessionId, event.target.value); setEditingTitle(false); }}
            onKeyDown={(event) => {
              if (event.key === "Enter") { s.renameThread(thread.sessionId, (event.target as HTMLInputElement).value); setEditingTitle(false); }
              if (event.key === "Escape") setEditingTitle(false);
            }}
          />
        ) : (
          <>
            <h1 title={thread ? `${topTitle} — double-click to rename` : topTitle} onDoubleClick={() => thread && setEditingTitle(true)}>{thread ? topTitle : workspace ? "New thread" : "Welcome"}</h1>
            {thread ? <button className="icon-btn title-rename" aria-label="Rename thread" data-tooltip="Rename" onClick={() => setEditingTitle(true)}><Pencil size={12} /></button> : null}
            {thread?.forkedFrom ? <span className="fork-chip" title={thread.forkedFrom.firstMessage ? `Started from an edited first message in ${thread.forkedFrom.title}; no earlier history` : `Branched from ${thread.forkedFrom.title}`}><GitFork size={11} aria-hidden="true" />{thread.forkedFrom.firstMessage ? "Edited from" : "Fork of"} {thread.forkedFrom.title}</span> : null}
            {thread?.handoffFrom && !thread.forkedFrom ? <HandoffSourceChip source={thread.handoffFrom} /> : null}
          </>
        )}
        {thread?.status === "running" ? <span className="live-pill"><i aria-hidden="true" />Running</span> : null}
      </nav>
      <span className="grow" />
      <WorkLocation />
      {branch ? <BranchMenu branch={branch} worktree={Boolean(thread?.worktree)} locked={thread?.status === "running"} /> : null}
      {thread && !newThreadView ? <button type="button" className="icon-btn topbar-action thread-find" aria-label="Find in thread" aria-pressed={findOpen} data-tooltip={`Find in thread  ${shortcutText("find")}`} onClick={() => {
        const transcriptVisible = Boolean(scroller.current?.clientHeight);
        if (!transcriptVisible && browserOpen) setBrowserOpen(false);
        if (!transcriptVisible && s.dockOpen) s.setDockOpen(false);
        setFindOpen(!transcriptVisible || !findOpen);
      }}><SearchGlyph size={16} /></button> : null}
      {/* Three panes share the space beside the thread: Browser, Terminal, and
          the side panel whose tabs hold Changes, Files and Overview. */}
      <div className="pane-cluster" role="group" aria-label="Panels">
        {workspace ? <button className="icon-btn topbar-action" aria-label="Toggle browser" aria-pressed={browserOpen} data-tooltip="Browser" onClick={() => setBrowserOpen(!browserOpen)}><BrowserGlyph /></button> : null}
        {workspace ? <button className="icon-btn topbar-action" aria-label="Toggle terminal" aria-pressed={terminalOpen} data-tooltip={`Terminal  ${shortcutText("terminal")}`} onClick={() => setTerminalOpen(!terminalOpen)}><TerminalGlyph /></button> : null}
        <button className="icon-btn topbar-action" aria-label="Toggle changes" aria-pressed={s.dockOpen} data-tooltip={`Changes, files and overview  ${shortcutText("toggle-changes")}`} data-tooltip-align="end" onClick={toggleSidePanel}><PanelGlyph /></button>
      </div>
      {/* Compact widths and the expanded dock show Changes full-pane; the
          thread is still one tap away without losing the composer. */}
      {!browserOpen ? <div className="review-toggle segmented" role="group" aria-label="Thread or Changes view">
        <button aria-pressed={!s.dockOpen} onClick={() => s.setDockOpen(false)}>Thread</button>
        <button aria-pressed={s.dockOpen} onClick={() => { if (!changesOpen) s.setInspectorTab("changes"); s.setDockOpen(true); }}>Changes</button>
      </div> : null}
    </header>
    <main id="main-content" tabIndex={-1} className={`main ${s.dockOpen ? "" : "solo"}${s.dockExpanded && s.dockOpen ? " dock-focused" : ""}`}>
    {/* Banners grow in and shrink out, so the panel below them slides instead of jumping. */}
    <Collapse open={s.offline}>{() => <div className="banner warn" role="status"><WifiOff size={14} aria-hidden="true" /><span>You are offline. Agents can’t reach their model providers until the network returns.</span></div>}</Collapse>
    <Collapse open={Boolean(s.persistNotice)}>{() => <div className="banner warn" role="status"><TriangleAlert size={14} aria-hidden="true" /><span>{persistNotice}</span><button className="icon-btn small" aria-label="Dismiss" onClick={s.dismissPersistNotice}><X size={13} /></button></div>}</Collapse>
    <Collapse open={Boolean(error)}>{() => <div className="banner" role="alert"><CircleAlert size={14} aria-hidden="true" /><span>{shownError}</span>{needsGrant(shownError ?? "") && <button className="ghost-btn small" onClick={() => void s.pickWorkspaceFolder()}><FolderOpen size={13} />Open workspace</button>}{needsWorkspace(shownError ?? "") && <button className="ghost-btn small" onClick={() => s.setWorkspaceDialogOpen(true)}><FolderOpen size={13} />Open a workspace</button>}{thread && !thread.opened && <button className="ghost-btn small" onClick={() => void s.selectThread(thread.sessionId)}>Reconnect</button>}<button className="ghost-btn small" onClick={() => s.setSettingsOpen(true)}>Settings</button><button className="icon-btn small" aria-label="Dismiss" onClick={s.dismissError}><X size={13} /></button></div>}</Collapse>
    <Collapse open={Boolean(thread?.viewHealth)}>{() => <div className="banner warn" role="status"><TriangleAlert size={14} aria-hidden="true" /><span>Live updates unavailable{viewHealth?.noneReason ? ` (${viewHealth.noneReason})` : ""}. Reconnect to restore them.</span>{thread && <button className="ghost-btn small" onClick={() => void s.selectThread(thread.sessionId)}>Reconnect</button>}</div>}</Collapse>
    <Collapse open={Boolean(thread?.sideChat)}>{() => <div className="banner info" role="status"><MessagesSquare size={14} aria-hidden="true" /><span>Side chat — a temporary, read-only copy of this thread’s conversation. Closing it deletes the side chat; the original thread is unchanged.</span>{thread ? <button className="ghost-btn small" onClick={() => void s.closeSideChat(thread.sessionId)}>Close side chat</button> : null}</div>}</Collapse>
    <div className={`review-layout${s.dockOpen ? " docked" : ""}${s.dockExpanded && s.dockOpen ? " expanded" : ""}${browserOpen ? " browser-docked" : ""}`}>
    {/* In split view both threads share one container, so the other pane can
        step aside when the room beside the side panels runs short. */}
    <SplitFrame split={Boolean(splitSide)}>
    {splitSide === "left" && shownSplit ? <ErrorBoundary pane="split" label="The other pane" as="section" className="split-pane left" resetKey={shownSplit.sessionId}><SplitPane split={shownSplit} closing={splitPresence.closing} /></ErrorBoundary> : null}
    <div className={`thread-main${home ? " home" : ""}${splitSide ? ` split-focused ${splitSide === "left" ? "right" : "left"}` : ""}`}>
    <div className="thread-transcript">
    <ErrorBoundary pane="thread" label="This thread" className="conversation" resetKey={thread?.sessionId}>
    {thread && workspace && !newThreadView ? <TurnRail key={thread.sessionId} thread={thread} scroller={scroller} onNavigate={pauseFollowing} /> : null}
    {find.mounted && thread ? <FindBar key={`find-${thread.sessionId}`} thread={thread} scroller={scroller} closing={find.closing} onNavigate={pauseFollowing} /> : null}
    {!workspace ? (
      <div className="empty welcome-stage">
        <section className="welcome-card" aria-labelledby="workspace-welcome-title">
        <p className="welcome-kicker engraved" aria-hidden="true">Glitter</p>
        <h2 id="workspace-welcome-title">Open a workspace</h2>
        <p>Pick a folder. An agent can plan, edit files, and run commands inside it.</p>
        <button className="primary lg" onClick={() => s.setWorkspaceDialogOpen(true)}><FolderOpen size={15} />Open a workspace<kbd>{shortcutText("open-workspace")}</kbd></button>
        </section>
      </div>
    ) : starting ? (
      // The first message of a new thread, shown at once while its session starts.
      <div className="conversation" aria-label="Agent"><div className="conversation-inner">
        <div className="timeline"><section className="run running"><PendingMessage text={starting.text} images={starting.images} /></section></div>
        <WorkingIndicator label="Starting thread" />
      </div></div>
    ) : newThreadView ? (
      thread?.opening || restoring ? (
        <div className="empty welcome-stage thread-welcome">
          <section className="welcome-card" aria-labelledby="thread-welcome-title">
            <Orb state="connecting" size={64} aria-label="Connecting" />
            <h2 id="thread-welcome-title">{thread?.opening ? "Opening thread…" : "Restoring your last thread…"}</h2>
            {restoring ? <p className="welcome-meta">Reconnecting to your workspace.</p> : null}
          </section>
        </div>
      ) : null
    ) : <div className="conversation" ref={scroller} role="region" aria-label="Thread messages" tabIndex={0} {...scrollerProps}><div className="conversation-inner" ref={content} role="log" aria-label="Thread transcript" aria-live="off">
        {thread ? <AgentTimeline key={`timeline-${thread.sessionId}`} thread={thread} scrollContainerRef={scroller} hideActiveTrace={Boolean(workingThread)} /> : null}
        <ApprovalCard />
        <UserInputCards filter="planReview" />
        {activity.mounted && lastWorkingThread && lastWorkingThread.sessionId === thread?.sessionId ? <Activity key={`activity-${thread.sessionId}`} thread={lastWorkingThread} closing={activity.closing} /> : null}
        {background.mounted && thread ? <BackgroundAgents key={`background-${thread.sessionId}`} thread={thread} closing={background.closing} /> : null}
        {thread?.lastOutcome === "cancelled" && thread.status !== "running" && !thread.items.length ? <p className="muted">Turn cancelled.</p> : null}
      </div></div>}
    </ErrorBoundary>
    </div>
    <ErrorBoundary pane="composer" label="The composer" className="composer-wrap" resetKey={thread?.sessionId}><Composer above={aboveComposer} below={belowComposer} /></ErrorBoundary>
    </div>
    {splitSide === "right" && shownSplit ? <ErrorBoundary pane="split" label="The other pane" as="section" className="split-pane right" resetKey={shownSplit.sessionId}><SplitPane split={shownSplit} closing={splitPresence.closing} /></ErrorBoundary> : null}
    </SplitFrame>
    {/* Each side pane has its own boundary; closing and reopening a crashed one mounts it afresh. */}
    {workspace ? <ErrorBoundary pane="browser" label="The browser" as="aside" className="browser-pane" hidden={!browserOpen} resetKey={browserOpen}><BrowserPane /></ErrorBoundary> : null}
    {workspace ? <ErrorBoundary pane="terminal" label="The terminal" as="aside" className="terminal-pane" hidden={!terminalOpen} resetKey={terminalOpen}><TerminalPane /></ErrorBoundary> : null}
    <ErrorBoundary pane="inspector" label="The side panel" as="aside" className="dock" hidden={!s.dockOpen} resetKey={`${s.dockOpen}:${s.inspectorTab}`}><ReviewDock /></ErrorBoundary>
    </div>
    </main>
  </div>;
}
