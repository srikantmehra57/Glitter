import { humanizeToolName } from "./format";
import { itemIdentity } from "./agentIdentity";
import type { Thread, TranscriptItem, WorkflowChild } from "./types";

export type AgentStepKind =
  | "user"
  | "message"
  | "reasoning"
  | "read"
  | "edit"
  | "search"
  | "command"
  | "web"
  | "tool"
  | "subagent"
  | "workflow"
  | "compaction"
  | "reminder"
  | "other"
  | "error";

export type AgentStepStatus = "pending" | "running" | "completed" | "failed" | "cancelled" | "skipped";

export type AgentStep = {
  id: string;
  kind: AgentStepKind;
  status: AgentStepStatus;
  title: string;
  detail?: string;
  path?: string;
  command?: string;
  output?: string;
  error?: string;
  durationMs?: number;
  item: TranscriptItem;
};

export type AgentRunStatus = "running" | "completed" | "failed" | "cancelled" | "waiting" | "interrupted";

export type AgentRun = {
  id: string;
  turnId?: string;
  status: AgentRunStatus;
  steps: AgentStep[];
};

const READ = /^(read_file|read|cat|get_file|view)$/i;
const EDIT = /^(edit_file|multi_edit|write_file|write|str_replace|apply_patch|create_file)$/i;
const SEARCH = /^(grep|search|codebase_search|glob|find|list_files)$/i;
const SHELL = /^(bash|bash_output|kill_shell|shell|userShell)$/i;
const WEB = /^(web_search|web_fetch|web_lookup|fetch|browser)$/i;

export function classifyTool(tool?: string, kind?: string): AgentStepKind {
  if (kind === "userShell" || SHELL.test(tool ?? "")) return "command";
  if (kind === "subagent") return "subagent";
  if (kind === "workflow") return "workflow";
  if (kind === "compaction") return "compaction";
  if (READ.test(tool ?? "")) return "read";
  if (EDIT.test(tool ?? "")) return "edit";
  if (SEARCH.test(tool ?? "")) return "search";
  if (WEB.test(tool ?? "")) return "web";
  return "tool";
}

export function itemStatus(status?: string): AgentStepStatus {
  if (status === "inProgress" || status === "running" || status === "pending") return "running";
  if (status === "failed" || status === "error" || status === "rejected" || status === "timedOut") return "failed";
  if (status === "cancelled") return "cancelled";
  if (status === "skipped") return "skipped";
  return "completed";
}

/**
 * Steps are a pure function of an item, and items are replaced (never edited)
 * when they change, so a step can be kept for as long as its item lives. Without
 * this every render of a long thread rebuilt every step — including two
 * `JSON.parse` calls per tool call — and handed React brand-new step objects that
 * no memoized row could ever recognise as unchanged.
 */
const stepCache = new WeakMap<TranscriptItem, AgentStep>();

export function stepFromItem(item: TranscriptItem): AgentStep {
  const cached = stepCache.get(item);
  if (cached) return cached;
  const step = buildStep(item);
  stepCache.set(item, step);
  return step;
}

function buildStep(item: TranscriptItem): AgentStep {
  if (item.kind === "userMessage") {
    return { id: item.itemId, kind: "user", status: itemStatus(item.status), title: "You", detail: item.text, item };
  }
  if (item.kind === "taskChecklist") return { id: item.itemId, kind: "other", status: "completed", title: "Plan", item };
  if (item.kind === "reasoning") {
    const detail = item.summary?.filter(Boolean).join("\n") || item.text || item.fallbackText;
    return { id: item.itemId, kind: "reasoning", status: itemStatus(item.status), title: "Planning", detail, item };
  }
  if (item.kind === "toolCall" || item.kind === "userShell") {
    const kind = classifyTool(item.tool, item.kind);
    const title = kind === "read" ? "Reading" : kind === "edit" ? "Editing" : kind === "search" ? "Searching" : kind === "command" ? "Running" : kind === "web" ? "Looking up" : "Tool";
    return {
      id: item.itemId,
      kind,
      status: item.failureReason ? "failed" : itemStatus(item.status),
      title,
      path: pathFromItem(item),
      command: item.commandText || commandFromItem(item),
      output: item.visibleOutput,
      error: item.failureReason,
      durationMs: item.durationMs,
      item,
    };
  }
  if (item.kind === "subagent") {
    return { id: item.itemId, kind: "subagent", status: itemStatus(item.status), title: item.objective || "Subagent", detail: item.fallbackText, item };
  }
  if (item.kind === "workflow") {
    return { id: item.itemId, kind: "workflow", status: itemStatus(item.status), title: item.entryId || "Workflow", detail: parseWorkflowMessage(item.message).text || item.fallbackText || item.text, item };
  }
  if (item.kind === "compaction") {
    return { id: item.itemId, kind: "compaction", status: itemStatus(item.status), title: "Compacting context", detail: item.reason || item.fallbackText, item };
  }
  if (item.kind === "reminderChild") {
    return { id: item.itemId, kind: "reminder", status: itemStatus(item.status), title: "Reminder", detail: item.text || item.fallbackText, item };
  }
  if (item.kind === "orchestratorPlan" || item.kind === "orchestratorContextPack" || item.kind === "orchestratorBuildReport" || item.kind === "orchestratorReview" || item.kind === "orchestratorConsult") {
    const title = item.kind === "orchestratorPlan" ? "Lead plan" : item.kind === "orchestratorContextPack" ? "Context pack" : item.kind === "orchestratorBuildReport" ? "Build report" : item.kind === "orchestratorReview" ? "Lead review" : "Lead guidance";
    return { id: item.itemId, kind: "other", status: itemStatus(item.status), title, detail: item.text || item.fallbackText, item };
  }
  if (item.kind === "systemMessage") {
    return { id: item.itemId, kind: "error", status: "failed", title: "System", detail: item.text || item.fallbackText, item };
  }
  if (item.kind === "agentMessage") {
    return { id: item.itemId, kind: "message", status: itemStatus(item.status), title: "Agent", detail: item.text || item.fallbackText, item };
  }
  // Open enum: unknown kinds render generically (kind + status + fallbackText), never as a reply.
  return { id: item.itemId, kind: "other", status: itemStatus(item.status), title: humanizeKind(item.kind), detail: item.text || item.fallbackText, item };
}

function humanizeKind(kind: string) {
  const words = kind.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : "Event";
}

function pathFromItem(item: TranscriptItem): string | undefined {
  const parsed = parseArgs(item.args);
  const value = parsed?.path ?? parsed?.file ?? parsed?.filePath ?? parsed?.target;
  return typeof value === "string" ? value : undefined;
}

function commandFromItem(item: TranscriptItem): string | undefined {
  const parsed = parseArgs(item.args);
  const value = parsed?.command ?? parsed?.cmd ?? parsed?.query ?? parsed?.pattern ?? parsed?.url;
  return typeof value === "string" ? value : undefined;
}

function parseArgs(args?: string): Record<string, unknown> | null {
  if (!args) return null;
  try {
    const value = JSON.parse(args);
    return value && typeof value === "object" ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** Turn terminals the host may report; only these may settle a run's status. */
const TERMINAL_RUN_OUTCOME: ReadonlySet<AgentRunStatus> = new Set(["completed", "failed", "cancelled", "interrupted"]);

export function groupAgentRuns(items: TranscriptItem[], options?: { activeTurnId?: string | null; lastTurnId?: string | null; lastOutcome?: AgentRunStatus; waiting?: boolean; threadRunning?: boolean }): AgentRun[] {
  const runs: AgentRun[] = [];
  const index = new Map<string, AgentRun>();
  let current = "";
  for (const item of items) {
    if (item.turnId) current = item.turnId;
    else if (item.kind === "userMessage") current = `local:${item.itemId}`;
    else if (!current) current = "history";
    // Reminder children are background churn (dozens per turn, no user-facing content):
    // hidden from the timeline and excluded from run status.
    if (item.kind === "reminderChild") continue;
    let run = index.get(current);
    if (!run) {
      run = { id: current, turnId: item.turnId, status: "completed", steps: [] };
      index.set(current, run);
      runs.push(run);
    }
    run.steps.push(stepFromItem(item));
  }
  for (const run of runs) {
    const failed = run.steps.some((step) => step.status === "failed");
    // A stale activeTurnId must not resurrect an idle/error thread after cancel,
    // disconnect, or agent exit. Callers that do not know thread state keep the
    // historical behaviour; the conversation passes threadRunning explicitly.
    const active = options?.threadRunning !== false && run.turnId === options?.activeTurnId;
    const running = run.steps.some((step) => step.status === "running") || active;
    if (options?.waiting && running) run.status = "waiting";
    else if (running) run.status = "running";
    else if (failed) run.status = "failed";
    else run.status = "completed";
  }
  // The host's turn terminal is authoritative for the turn it names: a turn that
  // completed stays completed even when a mid-turn step failed and the agent
  // recovered, so a finished turn never shows a "Run failed" banner. Without an
  // outcome (history, turnError/gapError) the step-derived status still applies.
  if (options?.lastOutcome && TERMINAL_RUN_OUTCOME.has(options.lastOutcome)) {
    const target = runs.find((item) => item.turnId === options.activeTurnId)
      ?? runs.find((item) => item.turnId === options.lastTurnId)
      ?? runs[runs.length - 1];
    if (target && target.status !== "running" && target.status !== "waiting") target.status = options.lastOutcome;
  }
  const last = runs[runs.length - 1];
  if (options?.threadRunning && last && last.status === "completed") {
    last.status = options.waiting ? "waiting" : "running";
  }
  return runs;
}

/**
 * Reuse last render's run objects wherever nothing about a run changed (same
 * turn, same status, the very same step objects), so memoized run views skip it.
 * During a stream only the newest run changes; every earlier run comes back as
 * the identical object.
 */
export function stabilizeRuns(previous: AgentRun[], next: AgentRun[]): AgentRun[] {
  if (!previous.length) return next;
  const before = new Map(previous.map((run) => [run.id, run]));
  return next.map((run) => {
    const old = before.get(run.id);
    if (!old || old.turnId !== run.turnId || old.status !== run.status || old.steps.length !== run.steps.length) return run;
    for (let index = 0; index < old.steps.length; index += 1) {
      if (old.steps[index] !== run.steps[index]) return run;
    }
    return old;
  });
}

const LIVE_ITEM = new Set(["inProgress", "running", "pending"]);

/** MSP cuts are inclusive: keep the completed turn immediately before the edited prompt. */
export function messageRewindBoundary(thread: Thread, itemId: string): { turnId: string; lastTurnId?: string } | { error: string } {
  const index = thread.items.findIndex((item) => item.itemId === itemId && item.kind === "userMessage");
  const item = thread.items[index];
  const canonical = (id?: string): id is string => Boolean(id && id !== "history" && !id.startsWith("local:"));
  if (!item || item.optimistic || !canonical(item.turnId)) return { error: "This message has no confirmed turn boundary. Reload the thread before editing it." };
  if (thread.historyFailed || thread.viewGap) return { error: "History is incomplete. Reload the thread before editing it." };
  const before = thread.items.slice(0, index);
  if (before.some((entry) => entry.kind === "userMessage" && entry.turnId === item.turnId)) return { error: "Edit the first message of this run to rewind it." };
  // A legacy prompt without a turn id could be the immediate predecessor; do
  // not skip it and silently cut farther back than the user asked.
  for (let cursor = before.length - 1; cursor >= 0; cursor -= 1) {
    const previous = before[cursor];
    if (previous.kind === "userMessage" && !canonical(previous.turnId)) return { error: "The preceding message has no confirmed turn boundary. Reload the thread before editing it." };
    if (previous.turnId === item.turnId || !previous.turnId) continue;
    if (!canonical(previous.turnId) || before.some((entry) => entry.turnId === previous.turnId && LIVE_ITEM.has(entry.status))) return { error: "The preceding run has no completed boundary. Reload the thread before editing it." };
    return { turnId: item.turnId, lastTurnId: previous.turnId };
  }
  // The first item in a paged window need not be the first message ever sent.
  if (!thread.historyExhausted) return { error: "Load earlier messages before editing this one." };
  return { turnId: item.turnId };
}

/**
 * True once the visible reply is in but background-only work (hidden reminder
 * children) still holds the turn open — the timeline should stop pretending
 * the answer is being written and show a calm tail state instead.
 */
/** Items of the turn in progress: everything after the latest user message. */
export function currentTurnItems(items: TranscriptItem[]): TranscriptItem[] {
  let start = items.length;
  while (start > 0 && items[start - 1].kind !== "userMessage") start -= 1;
  return items.slice(start);
}

export function hasVisibleReply(items: TranscriptItem[]): boolean {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.kind === "userMessage") return false;
    if (item.kind === "reminderChild" || item.kind === "taskChecklist") continue;
    return item.kind === "agentMessage" && Boolean((item.text || item.fallbackText)?.trim());
  }
  return false;
}

// Subagents and workflows stay visible outside the folded activity groups.
export const ACTIVITY_KINDS = new Set<AgentStepKind>(["reasoning", "read", "edit", "search", "command", "web", "tool", "compaction", "reminder", "other"]);

export type AgentState = "pending" | "running" | "completed" | "failed" | "cancelled";

/** One workflow child's state from the host's open vocabulary: the terminal outcome wins once set. */
export function childState(child: WorkflowChild): AgentState {
  const terminal = (child.terminal ?? "").toLowerCase();
  if (terminal) return /fail|error/.test(terminal) ? "failed" : /cancel|stop|abort/.test(terminal) ? "cancelled" : "completed";
  const status = child.status.toLowerCase();
  if (/pend|queue|sched|accept|wait/.test(status)) return "pending";
  if (/fail|error/.test(status)) return "failed";
  if (/cancel|stop|abort/.test(status)) return "cancelled";
  if (/complet|succe|done|finish|terminal/.test(status)) return "completed";
  return "running";
}

export type WorkflowOutcome = {
  /** Readable final summary (markdown), empty when the host sent none. */
  text: string;
  status?: string;
  evidence: string[];
  unresolved: string[];
  failure?: string;
  /** Per-agent activity the host reported at reconciliation, keyed by agent/child id. */
  activity: Map<string, { toolCalls?: number; durationMs?: number }>;
};

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string" && !!entry.trim()) : [];
const parseJson = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };

/**
 * A workflow's final message. The host may send plain prose or a machine envelope such as
 * `<workflow-launch-reconciled>{…json…}</workflow-launch-reconciled>`; the envelope is unwrapped
 * into its summary and per-agent activity so raw JSON never reaches the transcript.
 */
export function parseWorkflowMessage(message: string | undefined): WorkflowOutcome {
  const empty: WorkflowOutcome = { text: "", evidence: [], unresolved: [], activity: new Map() };
  const raw = (message ?? "").trim();
  if (!raw) return empty;
  const envelope = /^<([a-z][\w-]*)>([\s\S]*)<\/\1>$/i.exec(raw);
  const body = (envelope ? envelope[2] : raw).trim();
  const data = body.startsWith("{") ? parseJson(body) : undefined;
  if (!data || typeof data !== "object") return envelope ? empty : { ...empty, text: raw };
  const record = data as Record<string, unknown>;
  const outcome: WorkflowOutcome = { ...empty, activity: new Map() };
  for (const entry of Array.isArray(record.agents_activity) ? record.agents_activity : []) {
    if (!entry || typeof entry !== "object" || typeof entry.agent !== "string") continue;
    outcome.activity.set(entry.agent, {
      toolCalls: typeof entry.tool_calls === "number" ? entry.tool_calls : undefined,
      durationMs: typeof entry.duration_ms === "number" ? entry.duration_ms : undefined,
    });
  }
  const failure = record.latest_failure;
  if (typeof failure === "string" && failure.trim()) outcome.failure = failure.trim();
  else if (failure && typeof failure === "object") {
    const text = (failure as Record<string, unknown>).message ?? (failure as Record<string, unknown>).reason;
    if (typeof text === "string" && text.trim()) outcome.failure = text.trim();
  }
  const final = (record.final_summary ?? record) as Record<string, unknown>;
  if (typeof final.status === "string") outcome.status = final.status;
  let summary: unknown = final.summary ?? final.message;
  // The summary itself is often a JSON string: {"complete":…, "evidence":[…], "unresolved":[…]}.
  if (typeof summary === "string" && summary.trim().startsWith("{")) summary = parseJson(summary.trim()) ?? summary;
  if (typeof summary === "string") outcome.text = summary.trim();
  else if (summary && typeof summary === "object") {
    const inner = summary as Record<string, unknown>;
    const prose = inner.summary ?? inner.message ?? inner.text;
    if (typeof prose === "string") outcome.text = prose.trim();
    outcome.evidence = strings(inner.evidence);
    outcome.unresolved = strings(inner.unresolved);
    if (!outcome.status && typeof inner.complete === "boolean") outcome.status = inner.complete ? "completed" : "incomplete";
  }
  return outcome;
}

/** Counts for a workflow's agents. A finished workflow can't have agents still running: they were cut off. */
export function agentCounts(item: TranscriptItem) {
  const ended = !LIVE_ITEM.has(item.status ?? "");
  // A workflow the host reconciled as completed ran every agent it reports activity for to the end,
  // even when the per-child terminal events never arrived.
  const outcome = ended ? parseWorkflowMessage(item.message) : null;
  const succeeded = !!outcome && /^complet|^succe/i.test(outcome.status ?? "");
  const states = (item.children ?? []).map((child) => {
    const state = childState(child);
    if (!ended || (state !== "running" && state !== "pending")) return state;
    return succeeded && (outcome!.activity.has(child.childId) || !outcome!.activity.size) ? "completed" : "cancelled";
  });
  const count = (state: AgentState) => states.filter((value) => value === state).length;
  return { total: states.length, running: count("running"), pending: count("pending"), completed: count("completed"), failed: count("failed"), cancelled: count("cancelled"), states };
}

/** Status-line words for agents still working, e.g. "Waiting on 6 agents · 5 done". */
export function describeAgents(items: TranscriptItem[]): string | undefined {
  const workflows = items.filter((item) => item.kind === "workflow");
  const subagents = items.filter((item) => item.kind === "subagent");
  const total = workflows.reduce((sum, item) => sum + agentCounts(item).total, 0) + subagents.length;
  if (!total) return workflows.length ? "Starting agents" : undefined;
  if (!workflows.length && subagents.length === 1) {
    const identity = itemIdentity(subagents[0]);
    return `Waiting on ${identity.name}${identity.task ? `: ${clip(identity.task, 44)}` : ""}`;
  }
  const done = workflows.reduce((sum, item) => sum + agentCounts(item).completed, 0);
  return `Waiting on ${total} agent${total === 1 ? "" : "s"}${done ? ` · ${done} done` : ""}`;
}

/** Workflows and subagents still running in this thread (they can outlive the turn that started them). */
export function backgroundAgents(items: TranscriptItem[]): TranscriptItem[] {
  return items.filter((item) => (item.kind === "workflow" || item.kind === "subagent") && LIVE_ITEM.has(item.status ?? ""));
}

/**
 * The live run's work since its last message, in order: what the status line's dropdown shows
 * (and the timeline holds back) while the turn runs. Placeholder reminder children are skipped.
 */
export function trailingWork(items: TranscriptItem[]): AgentStep[] {
  const steps = currentTurnItems(items).filter((item) => item.kind !== "taskChecklist").map(stepFromItem);
  let start = steps.length;
  while (start > 0 && ACTIVITY_KINDS.has(steps[start - 1].kind)) start -= 1;
  return steps.slice(start).filter((step) => !(step.kind === "reminder" && !step.item.text?.trim()));
}

/**
 * Routine steps and updates from the current turn before `trailingWork`: folded
 * into the single live status line while the turn runs, so there is never a
 * second Activity row competing with the live working indicator.
 */
export function priorWork(items: TranscriptItem[]): AgentStep[] {
  const steps = currentTurnItems(items).filter((item) => item.kind !== "taskChecklist" && item.kind !== "reminderChild").map(stepFromItem);
  let start = steps.length;
  while (start > 0 && ACTIVITY_KINDS.has(steps[start - 1].kind)) start -= 1;
  return steps.slice(0, start).filter((step) => {
    if (step.kind === "compaction") return false;
    if (ACTIVITY_KINDS.has(step.kind)) return !(step.kind === "reminder" && !step.item.text?.trim());
    return step.kind === "message" && Boolean(step.detail?.trim());
  });
}

function clip(text: string, max: number) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** Show the latest completed update from this turn while its tools run. */
export function describeProgress(items: TranscriptItem[], turnId: string): string | undefined {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.turnId !== turnId || item.kind !== "agentMessage" || item.status !== "completed") continue;
    const line = item.text?.replace(/[#*_`>]/g, "").split("\n").find((part) => part.trim());
    if (line) return clip(line, 96);
  }
  return undefined;
}

/** The buckets the activity summary bar draws, in draw order. */
export type ActivityBucket = "thinking" | "files" | "commands" | "other";

export type ActivitySummary = {
  steps: number;
  thoughts: number;
  edits: number;
  /** Distinct paths touched by reads and edits. */
  files: number;
  commands: number;
  failures: number;
  durationMs: number;
  /** Step counts per bucket, unnormalized; the bar draws them as flex shares. */
  shares: Record<ActivityBucket, number>;
};

const TOOL_KINDS = new Set<AgentStepKind>(["read", "edit", "search", "command", "web", "tool"]);

/** The collapsed group's words: what ran, in the fewest honest words. Thoughts stay inside that title so a run of reasoning does not rename the row. */
export function activityTitle(steps: AgentStep[], live = false): string {
  if (live) return "Running";
  const tools = steps.filter((step) => TOOL_KINDS.has(step.kind)).length;
  if (tools > 0) return `Ran ${tools} tool${tools === 1 ? "" : "s"}`;
  const thoughts = steps.filter((step) => step.kind === "reasoning").length;
  if (thoughts > 0 && thoughts === steps.length) return `${thoughts} thought${thoughts === 1 ? "" : "s"}`;
  return `${steps.length} step${steps.length === 1 ? "" : "s"}`;
}

/** What a run's collapsed activity row says: counts of what happened, from the steps the host reported. */
export function activitySummary(steps: AgentStep[]): ActivitySummary {
  const files = new Set<string>();
  const shares: Record<ActivityBucket, number> = { thinking: 0, files: 0, commands: 0, other: 0 };
  let thoughts = 0;
  let edits = 0;
  let commands = 0;
  let failures = 0;
  let durationMs = 0;
  for (const step of steps) {
    if (step.kind === "reasoning") {
      thoughts += 1;
      shares.thinking += 1;
    } else if (step.kind === "read" || step.kind === "edit") {
      if (step.kind === "edit") edits += 1;
      if (step.path) files.add(step.path);
      shares.files += 1;
    } else if (step.kind === "command") {
      commands += 1;
      shares.commands += 1;
    } else {
      shares.other += 1;
    }
    if (step.status === "failed") failures += 1;
    durationMs += step.durationMs ?? 0;
  }
  return { steps: steps.length, thoughts, edits, files: files.size, commands, failures, durationMs, shares };
}

/**
 * What the agent is doing right now, in words, for the live status line (like Claude desktop):
 * the newest running step of the current turn — "Reading store.ts", "Running npm test", or
 * the headline of the thought in progress. Undefined when nothing specific is running.
 */
export function describeLive(steps: AgentStep[]): string | undefined {
  const step = [...steps].reverse().find((item) => item.status === "running" && item.kind !== "reminder");
  if (!step) return undefined;
  const file = step.path?.split(/[\\/]/).filter(Boolean).pop();
  switch (step.kind) {
    case "reasoning": {
      const headline = (step.detail ?? "").replace(/[#*_`>]/g, "").split("\n").map((line) => line.trim()).find(Boolean);
      return headline ? clip(headline, 64) : undefined;
    }
    case "read": return file ? `Reading ${file}` : "Reading files";
    case "edit": return file ? `Editing ${file}` : "Editing files";
    case "search": return step.command ? `Searching for ${clip(step.command, 40)}` : "Searching the codebase";
    case "command": return step.command ? `Running ${clip(step.command, 48)}` : "Running a command";
    case "web": return step.command ? `Looking up ${clip(step.command, 44)}` : "Searching the web";
    case "subagent": {
      const identity = itemIdentity(step.item);
      return `${identity.name}: ${clip(identity.task || step.title, 44)}`;
    }
    case "workflow": {
      const counts = agentCounts(step.item);
      return counts.total ? `Running ${counts.total} agents · ${counts.completed} done` : "Running a workflow";
    }
    case "compaction": return "Compacting context";
    case "tool": return `Using ${humanizeToolName(step.item.tool ?? "", step.item.kind)}`;
    default: return undefined;
  }
}

/**
 * Rough output tokens for the current turn from what has streamed so far (~4 characters a token).
 * Hosts report real usage only when a model call finishes, so long thinking would otherwise show nothing.
 */
export function estimateTurnTokens(items: TranscriptItem[]): number {
  let chars = 0;
  for (const item of currentTurnItems(items)) {
    if (item.kind === "reasoning") chars += (item.text ?? item.summary?.join("\n") ?? "").length;
    else if (item.kind === "agentMessage") chars += (item.text ?? "").length;
    else if (item.kind === "toolCall") chars += (item.args ?? "").length;
  }
  return Math.round(chars / 4);
}

/**
 * Terminal receipts (failed/cancelled/interrupted) are actionable state, not history:
 * only the latest run shows one, and it hides the moment a new turn starts so a
 * Continue/Retry never leaves a stale "Run failed" banner behind.
 */
export function showTerminalReceipt(status: AgentRunStatus, isLast: boolean, busy: boolean): boolean {
  if (status !== "failed" && status !== "cancelled" && status !== "interrupted") return false;
  return isLast && !busy;
}

/** Workspace-relative paths this thread's agent wrote (edit/write/create tool calls), in first-touch order. */
/** The raw path an edit tool call wrote (null for anything else), kept per item like steps are. */
const editedPathCache = new WeakMap<TranscriptItem, string | null>();

function editedPathOf(item: TranscriptItem): string | null {
  const known = editedPathCache.get(item);
  if (known !== undefined) return known;
  const path = (item.kind === "toolCall" || item.kind === "userShell") && classifyTool(item.tool, item.kind) === "edit" ? pathFromItem(item) ?? null : null;
  editedPathCache.set(item, path);
  return path;
}

export function editedPaths(items: TranscriptItem[], workspaceRoot?: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const raw = editedPathOf(item);
    if (raw === null) continue;
    const relative = relativeToWorkspace(raw, workspaceRoot);
    if (!relative || seen.has(relative)) continue;
    seen.add(relative);
    out.push(relative);
  }
  return out;
}

const changeCounts = new WeakMap<TranscriptItem[], { files: unknown; root?: string; added: number; removed: number }>();

/**
 * Lines added and removed in the uncommitted files this thread's agent edited,
 * out of a git snapshot of the same folder. Remembered per transcript and
 * snapshot, so asking again on every store update costs a lookup.
 */
export function threadChangeCounts(items: TranscriptItem[], root: string | undefined, files: ReadonlyArray<{ path: string; added: number; removed: number }> | undefined): { added: number; removed: number } {
  if (!files?.length || !items.length) return { added: 0, removed: 0 };
  const known = changeCounts.get(items);
  if (known && known.files === files && known.root === root) return known;
  const edited = new Set(editedPaths(items, root));
  let added = 0;
  let removed = 0;
  for (const file of files) {
    if (!edited.has(file.path)) continue;
    added += file.added;
    removed += file.removed;
  }
  const counts = { files, root, added, removed };
  changeCounts.set(items, counts);
  return counts;
}

/** Best-effort workspace-relative path for matching transcript paths against git/diff paths. */
export function relativeToWorkspace(raw: string | undefined, root?: string): string | null {
  if (!raw) return null;
  const norm = raw.replace(/\\/g, "/");
  const base = root?.replace(/\\/g, "/").replace(/\/+$/, "");
  if (base) {
    if (norm === base) return null;
    if (norm.startsWith(`${base}/`)) return norm.slice(base.length + 1);
  }
  if (norm.startsWith("/") || /^[A-Za-z]:\//.test(norm)) return null;
  const stripped = norm.replace(/^\.\//, "").replace(/^\/+/, "");
  return stripped || null;
}

export function runSummary(run: AgentRun): { title: string; changed: string[]; files: number } {
  const message = [...run.steps].reverse().find((step) => step.kind === "message" && step.detail)?.detail?.split("\n\n")[0] ?? "Run finished.";
  const edits = run.steps.filter((step) => step.kind === "edit" && step.path).map((step) => step.path as string);
  return { title: message.slice(0, 240), changed: [...new Set(edits)], files: new Set(edits).size };
}

/** The older page supplies transcript order. An overlapping live item keeps
 * its latest contents at the position where the journal first recorded it. */
export function mergeHistoryItems(existing: TranscriptItem[], older: TranscriptItem[]): TranscriptItem[] {
  const held = new Map(existing.map((item) => [item.itemId, item]));
  const pageIds = new Set(older.map((item) => item.itemId));
  return [...older.map((item) => held.get(item.itemId) ?? item), ...existing.filter((item) => !pageIds.has(item.itemId))];
}

/** Steps of a run's latest checklist that were never completed. A turn that
 * ends with any left did not finish its plan, whatever its outcome says. */
export function openPlanSteps(run: AgentRun): number {
  for (let index = run.steps.length - 1; index >= 0; index -= 1) {
    const plan = run.steps[index].item.kind === "taskChecklist" ? run.steps[index].item.plan : undefined;
    if (plan?.length) return plan.filter((row) => row.status === "pending" || row.status === "inProgress").length;
  }
  return 0;
}

export function dockedChecklist(thread: Thread | undefined) {
  if (!thread) return undefined;
  const running = thread.status === "running" && Boolean(thread.activeTurnId);
  // A question can end its turn; answering continues the same task in a new
  // turn that carries the checklist over. While it waits, the open checklist of
  // the turn that asked stays docked, so it does not drop into the transcript
  // and jump back above the composer once the answer is sent.
  const asking = running ? undefined : thread.userInputs?.[0]?.turnId;
  const turnId = running ? thread.activeTurnId : asking;
  if (!turnId) return undefined;
  const item = thread.items.find((entry) => entry.kind === "taskChecklist" && entry.turnId === turnId);
  const open = item?.plan?.some((row) => row.status === "pending" || row.status === "inProgress");
  if (!item || !open) return undefined;
  return running ? (item.status === "inProgress" ? item : undefined) : item;
}

/** Continuing a stopped task starts a new turn with a fresh checklist, so the
 * unfinished one it replaces would sit stale in the transcript. Finished plans
 * stay as history; an unfinished one gives way once a later turn writes its own. */
export function withoutSupersededChecklists(items: TranscriptItem[]): TranscriptItem[] {
  let newer = false;
  const superseded = new Set<string>();
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item.kind !== "taskChecklist") continue;
    if (newer && item.plan?.some((row) => row.status !== "completed")) superseded.add(item.itemId);
    newer = true;
  }
  return superseded.size ? items.filter((item) => !superseded.has(item.itemId)) : items;
}

/** Estimate run height in pixels before it has been measured in the DOM. */
export function estimateRunHeight(run: AgentRun): number {
  let est = 70;
  let hasSubagents = false;
  for (const step of run.steps) {
    if (step.kind === "message") est += step.detail && step.detail.length > 200 ? 120 : 60;
    else if (step.kind === "reasoning") est += 50;
    else if (step.kind === "workflow") est += 160;
    else if (step.kind === "subagent") {
      est += hasSubagents ? 32 : 80;
      hasSubagents = true;
    }
    else est += 36;
  }
  return Math.max(90, Math.min(1200, est));
}

export type VirtualWindow = {
  startIndex: number;
  endIndex: number;
  totalHeight: number;
  isVirtualized: boolean;
};

/**
 * Compute the visible slice of runs for long threads (100+ items).
 * When runs.length <= minThreshold, all runs are rendered directly.
 */
export function computeVirtualWindow(
  runs: AgentRun[],
  scrollTop: number,
  viewportHeight: number,
  getHeight: (run: AgentRun) => number,
  overscan = 4,
  minThreshold = 10,
): VirtualWindow {
  const count = runs.length;
  if (count <= minThreshold || viewportHeight <= 0) {
    const total = runs.reduce((sum, r) => sum + getHeight(r), 0);
    return { startIndex: 0, endIndex: Math.max(0, count - 1), totalHeight: total, isVirtualized: false };
  }

  const heights = runs.map(getHeight);
  const offsets: number[] = new Array(count);
  let currentOffset = 0;
  for (let i = 0; i < count; i++) {
    offsets[i] = currentOffset;
    currentOffset += heights[i];
  }
  const totalHeight = currentOffset;

  const viewTop = Math.max(0, scrollTop);
  const viewBottom = viewTop + viewportHeight;

  let start = 0;
  while (start < count - 1 && offsets[start] + heights[start] < viewTop) {
    start++;
  }

  let end = start;
  while (end < count - 1 && offsets[end] < viewBottom) {
    end++;
  }

  const startIndex = Math.max(0, start - overscan);
  const endIndex = Math.min(count - 1, end + overscan);

  return { startIndex, endIndex, totalHeight, isVirtualized: true };
}

