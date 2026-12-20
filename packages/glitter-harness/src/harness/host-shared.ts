// Declarations shared by HarnessHost and its turn-engine collaborators: the
// per-session `Live` record, turn and call types, host limits and the small
// helpers over them. Collaborators import from here, never from host.ts, so
// there is no runtime import cycle.
import type { SeenFile } from "./edit-delta.js";
import type { BrowserConsoleError, BrowserErrorMark, BrowserNetworkError } from "../browser-types.js";
import type { ReceiptAudit } from "./done-contract.js";
import {
  UNKNOWN_CONTEXT_WINDOW,
  type CacheCallSnapshot,
  type ContextPin,
} from "./context.js";
import type { Grant } from "./permission/grants.js";
import { type ApprovalMode } from "./permission/policy.js";
import { type McpAuthorization } from "./mcp.js";
import { type Asked, type PendingQuestion } from "./questions.js";
import { checklistItem } from "./checklist.js";
import { type BuilderSessionRecord, type PendingSteer, type SessionMeta, type WorkspaceRestore } from "./store.js";
import { ProviderError, type ChatMessage, type ImagePart, type SystemPrompt, type ToolSchema } from "./wire.js";
import { type BuildReport, type OrchestratorPlan } from "./orchestrator/handoffs.js";
import { type StagedPlan } from "./orchestrator/plan-mode.js";
import type {
  OrchestratorModel,
  OrchestratorRole,
  OrchestratorShape,
  OrchestratorStage,
  RoutePolicyDecision,
  RouteRecord,
  RouteStageRecord,
  RouterAssessment,
} from "./orchestrator/types.js";

export type Emit = (event: string, payload: unknown) => void;
export type Json = Record<string, unknown>;




export const MODES = [
  { value: "build", name: "Build", description: "Reads, edits files and runs commands, within the permission mode." },
  { value: "plan", name: "Plan", description: "Reads the workspace and plans. File edits are refused." },
];

export const APPROVAL_MODES = new Set<ApprovalMode>(["denyUnmatched", "promptUnmatched", "onRequest", "guarded", "allowAll"]);

export const MAX_STEPS = 80;
/**
 * How far a turn that keeps making progress may run past Steps per turn. Each
 * extra window of Steps per turn needs fresh evidence of progress, so a stuck
 * run still stops at the configured limit.
 */
export const MAX_EXTENDED_STEPS = 1_000;
export const RETRIES = 3;
/**
 * Waiting follow-ups a busy thread accepts (D5.1): enough for a short stack
 * of corrections, bounded so a stuck turn cannot accumulate unbounded
 * queued/steered requests — each may carry images — in memory.
 */
export const MAX_QUEUED_TURNS = 8;
export const MAX_STEERING = 8;
/** Retries stop once this much time has passed since the first attempt, even if attempts remain. */
export const RETRY_ELAPSED_MS = 120_000;

/** Whether another attempt is still inside the attempt count and the elapsed cap. */
export function retryBudgetOpen(elapsedMs: number, attempt: number, cap = RETRY_ELAPSED_MS): boolean {
  return attempt <= RETRIES && elapsedMs < cap;
}

/** Changed-line counts from a common prefix and suffix; a bounded work estimate, not a real diff. */
export function lineDelta(oldText: string, newText: string): { added: number; removed: number } {
  const before = oldText ? oldText.split("\n") : [];
  const after = newText ? newText.split("\n") : [];
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < before.length - prefix && suffix < after.length - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix += 1;
  return { added: after.length - prefix - suffix, removed: before.length - prefix - suffix };
}

export const MAX_PATCH_LINES = 200;
export const MAX_REPORT_DIFF_CHARS = 60_000;

/**
 * One hunk around the changed span. It is intentionally a presentation of the
 * edit, not a git patch: enough for the Lead to judge the change, bounded so a
 * large rewrite cannot dominate the review prompt.
 */
export function linePatch(path: string, oldText: string, newText: string): string | undefined {
  const before = oldText ? oldText.split("\n") : [];
  const after = newText ? newText.split("\n") : [];
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < before.length - prefix && suffix < after.length - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix += 1;
  const oldLines = before.slice(prefix, before.length - suffix);
  const newLines = after.slice(prefix, after.length - suffix);
  if (!oldLines.length && !newLines.length) return undefined;
  const cut = oldLines.length > MAX_PATCH_LINES || newLines.length > MAX_PATCH_LINES;
  return [
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${prefix + 1},${Math.min(oldLines.length, MAX_PATCH_LINES)} +${prefix + 1},${Math.min(newLines.length, MAX_PATCH_LINES)} @@`,
    ...oldLines.slice(0, MAX_PATCH_LINES).map((line) => `-${line}`),
    ...newLines.slice(0, MAX_PATCH_LINES).map((line) => `+${line}`),
    ...(cut ? ["… (patch shortened)"] : []),
  ].join("\n");
}
/** First-turn role checks get a shorter budget than a Settings-initiated check. */
export const ROUTE_PROBE_TIMEOUT_MS = 60_000;
/** Classification is one short call; it must not hold a turn open. */
export const ROUTER_TIMEOUT_MS = 30_000;
/** The Lead session is durable but bounded; older exchanges are compacted. */
export const MAX_LEAD_SESSION_MESSAGES = 80;
export const MAX_LEAD_SESSION_CHARS = 240_000;
/** Image bytes do not count against the text budget; the context fitter still sees the part. */
export const IMAGE_SESSION_WEIGHT = 4_000;

export function messageWeight(message: ChatMessage): number {
  if (message.role !== "user") return JSON.stringify(message).length;
  return message.content.reduce((sum, part) => sum + (part.type === "text" ? part.text.length : IMAGE_SESSION_WEIGHT), 0);
}
export const ORCHESTRATOR_ROLE_NAME: Record<OrchestratorRole, string> = { lead: "Lead", builder: "Builder", small: "Small-task" };

export function unfittableContextError(provisional = false): ProviderError {
  return new ProviderError(
    provisional
      ? `The request exceeds the provisional ${UNKNOWN_CONTEXT_WINDOW.toLocaleString("en-US")}-token budget used while this model's context window is unknown. The full transcript is preserved. Set the model's context window in Settings → Models if known, lower its max output tokens, start a new thread, or choose another model.`
      : "The request cannot fit the model's context window, even after all available history trimming. The full transcript is preserved. Start a new thread or choose a model with a larger context window.",
    undefined,
    "CONTEXT_WINDOW_EXCEEDED",
  );
}



/**
 * Every way an approval request can end. Each reaches the model as its own
 * message, so it can tell a refusal from a timeout or from no one to ask.
 */
export type ApprovalOutcome =
  | { kind: "allowed"; grant?: Grant }
  | { kind: "rejected" }
  | { kind: "cancelled" }
  | { kind: "expired"; timeoutMs: number }
  /** No channel can answer: the request fails closed instead of waiting. */
  | { kind: "unavailable" };

export type Approval = { sessionId: string; turnId: string; choices: Map<string, ApprovalOutcome>; expiresAtMono: number; timeoutMs: number; resolve: (outcome: ApprovalOutcome) => void };

export const REFUSALS: Record<Exclude<ApprovalOutcome["kind"], "allowed" | "expired">, string> = {
  rejected: "The user denied this tool call.",
  cancelled: "The user stopped this turn.",
  unavailable: "No one can approve tool calls in this session, so the call was refused. Continue without it, or explain what approval is needed.",
};

export function approvalRefusal(outcome: Exclude<ApprovalOutcome, { kind: "allowed" }>): string {
  if (outcome.kind !== "expired") return REFUSALS[outcome.kind];
  const seconds = outcome.timeoutMs / 1000;
  const unit = seconds === 1 ? "second" : "seconds";
  return `No one answered the approval request within ${seconds} ${unit}, so the call did not run. Ask the user before trying it again.`;
}

export type TurnRequest = {
  turnId: string;
  /** What the model receives. */
  text: string;
  /** What the transcript shows, when it differs: a `/skill` the user typed. */
  display?: string;
  images?: Array<{ mediaType: string; base64Data: string }>;
  effort?: string;
  /** This message's override; floors still apply to it. */
  forcedShape?: OrchestratorShape;
  workspaceRestores?: WorkspaceRestore[];
  continueTask?: boolean;
};

export type SteerRequest = PendingSteer;

export type SkillInvocation = { selector: string; arguments?: string };

/** The routed task a pending question belongs to; the answer continues in the same shape. */
export type OpenTask = { shape: OrchestratorShape; assessment?: RouterAssessment };

/** The role a routed turn executes as, for one model call's accounting. */
/** The role a model call served; the Blind reviewer is tagged `auditor`. */
export type CallRoute = { routeId: string; role: OrchestratorRole | "auditor"; stage: OrchestratorStage; effort?: string };

/** One line per browser console or network error, as the Done contract and the blind audit show them. */
export function browserErrorLines(found: { consoleErrors: readonly BrowserConsoleError[]; networkErrors: readonly BrowserNetworkError[] }): string[] {
  return [
    ...found.consoleErrors.map((error) => `console ${error.level}: ${error.text}${error.location ? ` (${error.location})` : ""}`),
    ...found.networkErrors.map((error) => `${error.method} ${error.url} → ${error.status}${error.detail ? ` ${error.detail}` : ""}`),
  ];
}

/** A plan or review call: its own message list, no transcript items and no thread context reading. */
export type CallOptions = { messages?: readonly ChatMessage[]; emitText?: boolean; emitContext?: boolean; partials?: PartialStreams };

/**
 * What a failed attempt had already streamed. A retry writes over these items
 * (the same ids), so a reply that was cut off and then retried is shown once,
 * and one that is never retried is marked cut off rather than finished.
 */
export type PartialStreams = { kept: { reasoning?: string; text?: string }; parked: Map<string, { kind: "reasoning" | "text"; text: string; turnId: string }> };

export type TurnRoute = {
  record: RouteRecord;
  assessment?: RouterAssessment;
  role: OrchestratorRole;
  stage: OrchestratorStage;
  modelId: string;
  providerId: string;
  effort?: string;
};

export type ExecutionStage = {
  role: OrchestratorRole;
  stage: OrchestratorStage;
  model: OrchestratorModel;
  executedShape: OrchestratorShape;
  effort?: string;
};

/** One model stage in a routed turn, with the record row its call reports against. */
export type StageRoute = {
  routeId: string;
  record: RouteStageRecord;
  role: OrchestratorRole;
  stage: OrchestratorStage;
  model: OrchestratorModel;
  effort?: string;
};

/** What one tool call changed, as the Builder reports it to the Lead. */
export type ToolObservation = {
  path?: string;
  command?: string;
  exitCode?: number;
  oldText?: string;
  newText?: string;
};

export type BuildObservations = {
  files: Map<string, { added: number; removed: number }>;
  checks: BuildReport["checks"];
  /** Bounded hunks for the review; never shown as a tool item. */
  patches: string[];
  /**
   * Every command the Builder ran, with its exit code and the tail of the
   * output it saw, for the Blind reviewer's evidence. Bounded per entry and in
   * count.
   */
  commands: Array<{ command: string; exitCode: number; output: string }>;
};

/** The most output kept per command for the Blind reviewer, and the most commands kept. */
export const AUDIT_OUTPUT_TAIL_CHARS = 2_000;
export const AUDIT_MAX_COMMANDS = 40;

/** Durable, user-visible handoff documents in the turn's trajectory. */
export type HandoffItemKind = "orchestratorPlan" | "orchestratorContextPack" | "orchestratorBuildReport" | "orchestratorReview" | "orchestratorConsult";

export type RouteResolution = {
  record: RouteRecord;
  route?: TurnRoute;
  assessment?: RouterAssessment;
  decision?: RoutePolicyDecision;
  /** Set when the policy found no role that can cover the request. */
  blocked?: string;
};

export type Live = {
  checklist?: ReturnType<typeof checklistItem>;
  /** Whether this turn's system prompt carried Lean Loop, so its model calls say which style produced them. */
  leanLoop?: boolean;
  /** The step-limit notice of a turn, re-sent once the turn ends so the reason it stopped stays in view. */
  capNotice?: { turnId: string; message: string };
  meta: SessionMeta;
  messages: ChatMessage[];
  evictedToolIds: Set<string>;
  pinnedContext: ContextPin[];
  cacheTrace: CacheCallSnapshot[];
  workspaceRestoreIds?: Set<string>;
  approvalMode: ApprovalMode;
  /** Commands, prefixes, files and folders the user allowed for the rest of the thread. */
  grants: Grant[];
  prompting: boolean;
  work?: Promise<unknown>;
  controller: AbortController | null;
  turnId: string;
  counter: number;
  /** Distinguishes this run's `idle` item ids from those of an earlier run of the same thread. */
  nonce: string;
  muted?: boolean;
  /** Running totals the providers reported. Prompt tokens are uncached; cache counters are disjoint. */
  usage: { promptTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
  /** Follow-ups waiting for the current turn to finish. */
  queue: TurnRequest[];
  /** Messages to fold in at the next tool boundary of the running turn. */
  steering: SteerRequest[];
  /** The running turn is being replaced. Its finish must start the queue even though it was aborted. */
  replacing: boolean;
  /** Identical-call chain. A user message clears it. */
  repeatKey?: string;
  repeatCount: number;
  /** The questions the last turn ended with, until the user settles them. */
  question?: PendingQuestion;
  /** The context-shortening notice has been shown for this session; say it once. */
  contextNotified?: boolean;
  /** Models whose output cap has already been told to the user, with the cap that was stated. Bounded with `effortRejected`. */
  outputCapsNoted?: Map<string, number>;
  mcpAuthorization: McpAuthorization;
  permissionWorkspaceRoot?: string;
  /** Set by a routed turn so a delegated child defaults to the model actually running. */
  activeModelId?: string;
  /** Set when a routed turn ends asking a question; its answer keeps the shape. */
  openTask?: OpenTask;
  /** A staged plan waiting in the Plan-mode review card. */
  pendingPlan?: StagedPlan & { itemId?: string };
  /** A staged plan the user approved; the next Build turn executes it without re-planning. */
  approvedPlan?: { plan: OrchestratorPlan; itemId?: string };
  /** The Lead's own durable session for this thread. */
  leadMessages: ChatMessage[];
  /** The current plan's fresh Builder session, kept across a user question. */
  builder?: BuilderSessionRecord;
  /** Models that rejected the reasoning setting this session: later calls skip it instead of failing first. Bounded (D5.1): one entry per distinct model a long thread tries. */
  effortRejected?: Set<string>;
  /** Models whose missing capabilities have already been told to the user. Bounded with `effortRejected`. */
  capabilityNoted?: Set<string>;
  /** A manual compaction in progress; new sends are refused until it finishes. */
  compacting?: Promise<void>;
  /** Manual compaction is cancelled when the session or host closes. */
  compactionController?: AbortController;
  /** Nested AGENTS.md files already shown to the model in this session. */
  rulesLoaded?: Set<string>;
  /** When a failed background save last raised a warning, so a failing disk is one notice, not one per model call. */
  persistWarnedAt?: number;
  /** Pending coalesced save of the usage totals. */
  usageTimer?: ReturnType<typeof setTimeout>;
  /** The last turn whose `turnCompleted` went out, so the safety net never sends a second one. */
  settledTurnId?: string;
  /** A fallback model used for the rest of this turn after the primary failed. */
  fallback?: { turnId: string; modelId: string };
  /** Models that already failed in this turn, so a chain never retries one. */
  failedTurn?: string;
  failedModels?: Set<string>;
  /**
   * Deferred MCP tools discovered by `tool_search` in this thread, kept across
   * turns so the tool list and prompt-cache prefix stay stable. Insertion order
   * is activation order; the set is capped (see `activateTools`) so a long
   * exploratory thread cannot grow the offered schemas without bound.
   */
  activatedTools: Set<string>;
  /**
   * Files the model read or edited in this thread, with what it last saw of
   * each (snapshotted when a turn ends), so the next user turn can report what
   * changed outside its tool calls. In memory only; bounded (`edit-delta.ts`).
   */
  seenFiles?: Map<string, SeenFile>;
  /** Files the current turn changed through its edit tools, with line counts, for the Done contract and its receipt. */
  turnEdits?: { turnId: string; files: Map<string, { added: number; removed: number }> };
  /** The Blind reviewer's latest readable verdicts in this turn, for its Done receipt. */
  turnAudit?: { turnId: string } & ReceiptAudit;
  /**
   * The prefix of the thread's latest unrouted call on its own history, and
   * whether the provider reported it cached. A compaction soon after reuses it,
   * so the summary request reads that prefix instead of paying for it again.
   */
  lastThreadCall?: { modelId: string; system: SystemPrompt; tools: readonly ToolSchema[]; at: number; cached: boolean };
};

export const ACTIVATED_MCP_LINE = /^(mcp__[A-Za-z0-9_-]+|mcp_read_resource|mcp_get_prompt)(?: \([^)]*\))? — /gm;
export const isDeferredMcpTool = (name: string) => name.startsWith("mcp__") || name === "mcp_read_resource" || name === "mcp_get_prompt";

/** Most deferred tools a thread may carry at once; the least recently activated is evicted first. */
export const MAX_ACTIVATED_TOOLS = 24;

/** Most model ids a per-session notice set keeps (effort-rejected, capability and output-cap notices, D5.1). */
export const SESSION_MODEL_NOTICE_LIMIT = 256;

export function addActivatedFromSearchOutput(target: Set<string>, text: string) {
  for (const match of text.matchAll(ACTIVATED_MCP_LINE)) {
    if (match[1]) target.add(match[1]);
  }
}

/**
 * Activate tools into a thread's set, bounding its size. Re-activating a tool
 * already present refreshes its position (delete + add), so the cap evicts
 * the genuinely stale ones. Eviction runs here, at activation time, rather
 * than on read: the offered set only changes when a new tool is discovered,
 * which keeps the prompt-cache prefix stable between activations.
 */
export function activateTools(target: Set<string>, names: readonly string[]) {
  for (const name of names) {
    target.delete(name);
    target.add(name);
  }
  while (target.size > MAX_ACTIVATED_TOOLS) {
    const oldest = target.values().next().value;
    if (oldest === undefined) break;
    target.delete(oldest);
  }
}

export function restoredActivatedTools(messages: readonly ChatMessage[], items: readonly Json[] = [], question?: PendingQuestion): Set<string> {
  const active = new Set<string>();
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const call of message.toolCalls ?? []) {
        if (isDeferredMcpTool(call.name)) activateTools(active, [call.name]);
      }
    } else if (message.role === "tool") {
      for (const result of message.results) {
        if (isDeferredMcpTool(result.name)) activateTools(active, [result.name]);
        else if (result.name === "tool_search") addActivatedFromSearchOutput(active, result.output);
      }
    }
  }
  for (const item of items) {
    if (item.kind !== "toolCall") continue;
    if (typeof item.tool === "string" && isDeferredMcpTool(item.tool)) activateTools(active, [item.tool]);
    else if (item.tool === "tool_search" && typeof item.visibleOutput === "string") addActivatedFromSearchOutput(active, item.visibleOutput);
  }
  for (const result of question?.results ?? []) {
    if (isDeferredMcpTool(result.name)) activateTools(active, [result.name]);
    else if (result.name === "tool_search") addActivatedFromSearchOutput(active, result.output);
  }
  // The collected set can exceed the cap after a long thread; the live loop
  // bounds it as tools activate, but a restored thread starts bounded too.
  while (active.size > MAX_ACTIVATED_TOOLS) {
    const oldest = active.values().next().value;
    if (oldest === undefined) break;
    active.delete(oldest);
  }
  return active;
}

/** One call's result. A call that asks the user also carries its questions and its transcript item. */
export type CallResult = { id: string; name: string; output: string; isError?: boolean; question?: Asked; item?: Json; activate?: readonly string[]; images?: ImagePart[]; observation?: ToolObservation };

export type HostLimits = {
  idleMs?: number;
  firstEventMs?: number;
  /** How long a provider may take to answer with headers. */
  headersMs?: number;
  /** How long a Stop waits for the turn to end before answering `stopping`. */
  cancelWaitMs?: number;
  retryElapsedMs?: number;
  /** Settings' run limit: steps one thread may take in a turn. */
  maxSteps?: number;
  /** Steps a delegated child may take. */
  maxSubagentSteps?: number;
  /** Maximum number of delegated children alive at once, including parallel explorers. */
  maxParallelChildren?: number;
  /** How long an approval card waits for an answer; afterwards the call is refused. */
  approvalTtlMs?: number;
  /** Test seam: invoked after a call is approved and before it runs. Production leaves it unset. */
  beforeTool?: (name: string) => Promise<void> | void;
  /** Native desktop checkpoint barrier, before any tool that can affect files. */
  snapshotBarrier?: (sessionId: string, turnId: string, itemId: string, signal: AbortSignal) => Promise<void>;
  /** False when nothing can answer an approval (a headless run): every request is refused as unavailable. */
  approvalChannel?: boolean;
  /** False when the client can handle permission prompts but has no question UI. */
  questionChannel?: boolean;
  /** True when the client draws a suggested-thread card (the desktop app); only then is `suggest_thread` offered. */
  threadChannel?: boolean;
  /** Test seam: the folder user skills load from. Production uses the OS home folder. */
  homeDir?: string;
  /** Internal Orchestrator tuning for the evaluator and tests; never exposed in Settings. */
  tuning?: unknown;
  /** Console and network errors the thread's browser logged in this turn (or since `since`), for the Done contract's browser gate. Undefined when no page was watched. */
  browserErrors?: (info: { sessionId: string; turnId: string; workspaceRoot: string; since?: BrowserErrorMark }) => { consoleErrors: BrowserConsoleError[]; networkErrors: BrowserNetworkError[]; mark: BrowserErrorMark } | undefined;
  /** Optional post-edit feedback (such as newly logged browser runtime errors) appended to edit results. */
  postEditFeedback?: (info: { sessionId: string; turnId: string; workspaceRoot: string; path: string }) => string | Promise<string>;
};
