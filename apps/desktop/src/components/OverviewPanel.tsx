import { useEffect, useMemo, useState, type ReactNode } from "react";
import { GitBranch, LoaderCircle, Plug, Server } from "lucide-react";
import { FileIcon, FolderIcon } from "./FileIcon";
import { WorkspaceIcon } from "./WorkspaceIcon";
import { WorkspaceStatusMark } from "./WorkspaceStatus";
import { useShallow } from "zustand/react/shallow";
import { openPath } from "../lib/bridge";
import { describeError } from "../lib/errors";
import { formatTokens, isTauri } from "../lib/format";
import { activeWorkspace, currentThread, useAppStore } from "../lib/store";
import { agentCounts, itemStatus } from "../lib/agent";
import { agentIdentity, distinctNames, itemIdentity, type AgentIdentity } from "../lib/agentIdentity";
import { AgentAvatar } from "./AgentAvatar";
import type { BrowserState, TranscriptItem } from "../lib/types";

type Subagent = { id: string; title: string; detail?: string; status: ReturnType<typeof itemStatus>; identity: AgentIdentity };
type ThreadFile =
  | { key: string; kind: "file"; name: string; path: string; origin: "Attached" | "Output" }
  | { key: string; kind: "image"; name: string; src: string };

// Subagents spawned inside this thread: the host's own subagent items, plus
// Task/Agent-style tool calls from agents that delegate through a tool.
const SUBAGENT_TOOL = /^(task|agent|subagent|spawn_?agent|dispatch_?agent)$/i;

/** A workflow's agents, one entry each, labelled with the workflow's name. */
function workflowAgents(item: TranscriptItem): Subagent[] {
  const { states } = agentCounts(item);
  return (item.children ?? []).map((child, index) => {
    const state = states[index];
    return {
      id: `${item.itemId}:${child.childId}:${child.attempt}`,
      title: child.label || "",
      detail: [item.entryId, child.phase].filter(Boolean).join(" · ") || undefined,
      status: state,
      identity: agentIdentity(child.label || child.phase || "", { hint: child.label }),
    };
  });
}

function subagentFrom(item: TranscriptItem): Subagent | null {
  if (item.kind !== "subagent" && !(item.kind === "toolCall" && SUBAGENT_TOOL.test(item.tool ?? ""))) return null;
  let args: Record<string, unknown> = {};
  try { args = item.args ? JSON.parse(item.args) : {}; } catch { /* free-form args */ }
  const pick = (...keys: string[]) => keys.map((key) => args[key]).find((value): value is string => typeof value === "string" && value.trim().length > 0);
  const title = item.objective || pick("description", "title", "name") || "Subagent";
  const detail = pick("subagent_type", "agent", "prompt") ?? item.fallbackText?.split("\n").find(Boolean);
  // A queued child waits; it reads the same here as in the thread's agents card.
  const status = item.failureReason ? "failed" : item.status === "pending" ? "pending" : itemStatus(item.status);
  const identity = item.kind === "subagent" ? itemIdentity(item) : agentIdentity(title, { hint: pick("subagent_type", "agent") });
  return { id: item.itemId, title, detail: detail && detail !== title ? detail : undefined, status, identity };
}

const SUBAGENT_STATUS: Record<Subagent["status"], string> = { pending: "Waiting", running: "Running", completed: "Done", failed: "Failed", cancelled: "Stopped", skipped: "Skipped" };

function fileName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function localServer(state: BrowserState | null) {
  if (state?.status !== "ready") return null;
  try {
    const url = new URL(state.url);
    if (!["localhost", "127.0.0.1", "0.0.0.0", "::1", "[::1]"].includes(url.hostname)) return null;
    return { name: state.title.trim() || url.hostname, address: url.host, url: state.url };
  } catch {
    return null;
  }
}

/** One quiet section: an engraved heading with an optional count or action, then its rows. */
function Section({ title, meta, action, children }: { title: string; meta?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return <section className="overview-section" aria-label={title}>
    <div className="overview-heading"><h3>{title}</h3>{meta != null ? <span className="overview-meta">{meta}</span> : null}<span className="grow" />{action}</div>
    {children}
  </section>;
}

/**
 * Overview: what this thread is working with. The workspace and its branch,
 * the context window, subagents, the files it attached or produced, connectors
 * and local servers. Git detail lives in Changes; this only links to it.
 */
export function OverviewPanel() {
  const s = useAppStore(useShallow((state) => ({
    workspaces: state.workspaces,
    selectedWorkspaceId: state.selectedWorkspaceId,
    threads: state.threads,
    selectedSessionId: state.selectedSessionId,
    contextRefs: state.contextRefs,
    images: state.images,
    git: state.git,
    harnessMcp: state.harnessMcp,
    harnessMcpConfig: state.harnessMcpConfig,
    harnessMcpLoading: state.harnessMcpLoading,
    harnessMcpConfigLoading: state.harnessMcpConfigLoading,
    harnessMcpError: state.harnessMcpError,
    harnessMcpConfigError: state.harnessMcpConfigError,
    browserState: state.browserState,
    refreshHarnessMcp: state.refreshHarnessMcp,
    refreshHarnessMcpConfig: state.refreshHarnessMcpConfig,
    setSettingsOpen: state.setSettingsOpen,
    setInspectorTab: state.setInspectorTab,
    setBrowserOpen: state.setBrowserOpen,
    setWorkspaceDialogOpen: state.setWorkspaceDialogOpen,
    openFile: state.openFile,
  })));
  const workspace = activeWorkspace(s);
  const thread = currentThread(s);
  const sessionId = thread?.sessionId ?? null;
  const [error, setError] = useState<string | null>(null);

  const { refreshHarnessMcp, refreshHarnessMcpConfig } = s;
  useEffect(() => {
    if (!sessionId) return;
    void refreshHarnessMcp(sessionId);
    void refreshHarnessMcpConfig(sessionId);
  }, [sessionId, refreshHarnessMcp, refreshHarnessMcpConfig]);

  const subagents = useMemo(() => (thread?.items ?? []).flatMap((item) => item.kind === "workflow" ? workflowAgents(item) : [subagentFrom(item)].filter((entry): entry is Subagent => entry != null)), [thread?.items]);
  const running = subagents.filter((item) => item.status === "running").length;
  const subagentNames = distinctNames(subagents.map((item) => item.identity));

  // Everything the thread touched as a file, once: what was attached to it and what its tools saved.
  const files = useMemo(() => {
    const collected = new Map<string, ThreadFile>();
    const addFile = (path: string, origin: "Attached" | "Output") => {
      if (!collected.has(`file:${path}`)) collected.set(`file:${path}`, { key: `file:${path}`, kind: "file", name: fileName(path), path, origin });
    };
    for (const item of thread?.items ?? []) {
      for (const ref of item.refs ?? []) {
        if (ref.kind !== "element") addFile(ref.path, "Attached");
      }
      for (const [index, image] of (item.images ?? []).entries()) collected.set(`image:${item.itemId}:${index}`, { key: `image:${item.itemId}:${index}`, kind: "image", name: image.name, src: `data:${image.mediaType};base64,${image.base64Data}` });
      const artifact = item.presentation?.artifactPath?.trim();
      if (artifact) addFile(artifact, "Output");
    }
    for (const ref of s.contextRefs) {
      if (ref.kind !== "element") addFile(ref.path, "Attached");
    }
    for (const [index, image] of s.images.entries()) collected.set(`image:draft:${index}`, { key: `image:draft:${index}`, kind: "image", name: image.name, src: `data:${image.mediaType};base64,${image.base64Data}` });
    return [...collected.values()];
  }, [thread?.items, s.contextRefs, s.images]);

  const context = thread?.context;
  const contextPercent = context?.windowTokens && context.usedTokens != null
    ? Math.min(100, Math.round((context.usedTokens / context.windowTokens) * 100))
    : null;
  const connectors = thread ? s.harnessMcpConfig?.servers ?? [] : [];
  const connectorsLoading = Boolean(thread && (s.harnessMcpLoading || s.harnessMcpConfigLoading));
  const connectorError = thread ? s.harnessMcpConfigError ?? s.harnessMcpError ?? s.harnessMcpConfig?.error ?? s.harnessMcp?.error : null;
  const server = localServer(s.browserState);
  const branch = s.git?.branch || thread?.hostBranch || "";
  const gitFiles = s.git?.files ?? [];
  const added = gitFiles.reduce((sum, file) => sum + file.added, 0);
  const removed = gitFiles.reduce((sum, file) => sum + file.removed, 0);

  // Workspace files open in the Files viewer; a path outside it opens in the user's editor.
  const openThreadFile = (path: string) => {
    setError(null);
    const absolute = path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path);
    if (!absolute || (workspace && path.startsWith(`${workspace.path}/`))) {
      void s.openFile(absolute && workspace ? path.slice(workspace.path.length + 1) : path);
      return;
    }
    if (!workspace) return;
    if (!workspace.grantId && isTauri()) { setError("This folder is not granted. Re-open it to restore access."); return; }
    void openPath(path, workspace.grantId ?? "preview", useAppStore.getState().editor).catch((cause) => setError(describeError(`Could not open ${path}`, cause)));
  };

  return <div className="overview-panel scroll" aria-label="Thread overview">
    <Section title="Workspace">
      {workspace ? <>
        <button type="button" className="overview-row" title={workspace.path} onClick={() => s.setInspectorTab("files")}>
          <span className="overview-icon"><WorkspaceIcon icon={workspace.icon} size={15} /></span>
          <span className="overview-primary">{workspace.name}</span>
          <WorkspaceStatusMark status={workspace.status} />
          <span className="overview-secondary">{workspace.path}</span>
        </button>
        {branch ? <button type="button" className="overview-row" aria-label={`${branch}, ${gitFiles.length} changed files, ${added} additions and ${removed} deletions`} onClick={() => s.setInspectorTab("changes")}>
          <GitBranch size={15} className="overview-icon" aria-hidden="true" />
          <span className="overview-primary">{branch}</span>
          {gitFiles.length ? <span className="overview-diff"><span className={`add${added ? "" : " zero"}`}>+{added}</span><span className={`del${removed ? "" : " zero"}`}>−{removed}</span></span> : <span className="overview-secondary">Clean</span>}
        </button> : null}
      </> : <button type="button" className="overview-row" onClick={() => s.setWorkspaceDialogOpen(true)}>
        <span className="overview-icon"><FolderIcon size={15} /></span>
        <span className="overview-primary">Open a workspace</span>
      </button>}
    </Section>

    <Section title="Context" meta={contextPercent != null ? `${contextPercent}%` : undefined}>
      {contextPercent != null && context ? <div className="overview-context">
        <span className="overview-meter" role="meter" aria-label="Context window used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={contextPercent}><span style={{ width: `${contextPercent}%` }} /></span>
        <span className="overview-context-figures"><span>{formatTokens(context.usedTokens ?? 0)} / {formatTokens(context.windowTokens ?? 0)}</span><span>{formatTokens(Math.max(0, (context.windowTokens ?? 0) - (context.usedTokens ?? 0)))} left</span></span>
      </div> : <p className="overview-empty">{thread ? "The agent has not reported context usage yet." : "Open a thread to see its context usage."}</p>}
    </Section>

    <Section title="Subagents" meta={subagents.length ? running ? `${running} running` : subagents.length : undefined}>
      {subagents.map((item, index) => <div key={item.id} className={`overview-row static subagent-row ${item.status}`}>
        <AgentAvatar identity={item.identity} status={item.status} size={20} />
        <span className="overview-agent">
          <span className="overview-primary">{subagentNames[index]}</span>
          <span className="overview-agent-task" title={item.title}>{item.identity.task || item.detail || item.title}</span>
        </span>
        <span className="overview-secondary">{item.status === "running" ? <LoaderCircle size={11} className="spin" aria-hidden="true" /> : null}{SUBAGENT_STATUS[item.status]}</span>
      </div>)}
      {!subagents.length ? <p className="overview-empty">{thread ? "Subagents this thread starts appear here." : "Open a thread to see its subagents."}</p> : null}
    </Section>

    <Section title="Thread files" meta={files.length || undefined}>
      {files.map((file) => file.kind === "image" ? <div key={file.key} className="overview-row static">
        <img className="overview-thumb" src={file.src} alt="" />
        <span className="overview-primary" title={file.name}>{file.name}</span>
        <span className="overview-secondary">Image</span>
      </div> : <button type="button" key={file.key} className="overview-row" title={file.path} onClick={() => openThreadFile(file.path)}>
        <span className="overview-icon"><FileIcon path={file.path} size={15} /></span>
        <span className="overview-primary">{file.name}</span>
        <span className="overview-secondary">{file.origin}</span>
      </button>)}
      {!files.length ? <p className="overview-empty">Files you attach and files the agent saves appear here.</p> : null}
      {error ? <p className="overview-error" role="alert">{error}</p> : null}
    </Section>

    <Section title="Connectors" meta={connectors.length || undefined} action={thread ? <button type="button" className="text-btn" onClick={() => s.setSettingsOpen(true, "Extensions")}>Manage</button> : null}>
      {connectorError ? <p className="overview-error" role="alert">{connectorError}</p> : null}
      {connectors.map((connector) => {
        const live = s.harnessMcp?.servers.find((item) => item.name === connector.name);
        const detail = `${connector.source === "workspace" ? "Workspace" : "Home"} · ${connector.transport}`;
        return <div className="overview-row static" key={connector.name}>
          <Plug size={15} className="overview-icon" aria-hidden="true" />
          <span className="overview-primary">{connector.name}</span>
          <span className="overview-secondary" title={detail}>{live ? `${live.tools} tools` : detail}</span>
        </div>;
      })}
      {connectorsLoading && !connectors.length ? <p className="overview-empty">Loading connectors…</p>
        : !connectors.length && !connectorError ? <p className="overview-empty">{thread ? "No MCP connectors configured." : "Open a thread to see its connectors."}</p> : null}
    </Section>

    <Section title="Servers" action={!server && workspace ? <button type="button" className="text-btn" onClick={() => s.setBrowserOpen(true)}>Open Browser</button> : null}>
      {server ? <button type="button" className="overview-row" aria-label={`Open ${server.name} in Browser`} title={server.url} onClick={() => s.setBrowserOpen(true)}>
        <Server size={15} className="overview-icon" aria-hidden="true" />
        <span className="overview-primary">{server.name}</span>
        <span className="overview-secondary">{server.address}</span>
        <span className="overview-live" aria-hidden="true" />
      </button> : <p className="overview-empty">Local servers opened in Browser appear here.</p>}
    </Section>
  </div>;
}

