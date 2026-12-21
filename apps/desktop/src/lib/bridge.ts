import { diagnostics } from "../../../../packages/glitter-harness/src/redaction";
import type { ChatGptStatus } from "../../../../packages/glitter-harness/src/chatgpt-plan";
import { excludedFromModelImports, normalizeModelLibraryImport, type ModelLibraryImport } from "../../../../packages/glitter-harness/src/model-library-migration";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "./format";
import { log } from "./logger";
import { MOCK_FILES, MOCK_GIT, MOCK_GIT_GRAPH, MOCK_MODELS, MOCK_THREADS, mockAddMarketplace, mockContextInspection, mockGitReview, mockGithubInspect, mockGithubInstall, mockLibraryList, mockMarketplaceAvatars, mockRefreshMarketplace, mockRemoveMarketplace, mockRemovePlugin, mockSetPluginEnabled, mockThreads, mockWorkspaceFile, mockWorktree } from "./mock";
import type { ProviderStatus } from "./providers";
export type { ProviderStatus } from "./providers";
import type { DiagnosticsSnapshot, EditorChoice, SupportPaths, ThemeMode, BrowserControlResult, BrowserFrame, BrowserStateEvent, BrowserVisualDiff, Model, UserModelEntry } from "./types";
import type { AgentId, AgentSessionConfig, ApprovalRequest, CatalogEntry, CatalogInstallResult, CatalogList, CatalogRemoveResult, DeletionReceipt, GithubPreview, MarketplaceSource, PluginInstallOutcome, PluginLibrary, PluginUpdate, ContextUsage, Detection, DroppedFile, GitBranch, GitGraph, GoalState, HarnessMcpConfig, HarnessMcpConfigServer, HarnessMcpOAuthStatus, HarnessMcpReview, HarnessMcpScope, HarnessMcpServerInput, ModelCall, PlanItem, PullRequest, GitReview, GitReviewRequest, GitSnapshot, ReviewScope, SessionConfig, SessionMetadata, SkillRow, SnapshotRestore, ThreadWorktree, TokenUsage, TranscriptItem, TurnSnapshot, UserInputRequest, WorkspaceFile, WorktreeCherryPickResult, WorktreeRemoval, OrchestratorProbeResult, OrchestratorRole, OrchestratorRoute } from "./types";

/**
 * The payload each bridge event carries, declared once here instead of being
 * re-guessed inline at every `payload as …` site in the store. protocol.ts
 * types the wire `payload` as `unknown`; this map is the renderer's half of
 * the contract, so a shape drift has exactly one place to land.
 */
export interface BridgeEventPayloads {
  delta: { sessionId: string; itemId: string; delta: string; field?: string };
  hostExit: { kind?: string; exitCode?: number; error?: string };
  bridgeExit: { kind?: string; exitCode?: number; error?: string };
  hostStopping: { kind?: string; exitCode?: number; error?: string };
  connectionError: { kind?: string; exitCode?: number; error?: string };
  agentExit: { agentId: AgentId; error?: string | null };
  agentNotice: { sessionId?: string; scope?: "storage"; level?: "info" | "warning"; message: string | null };
  loginError: { error?: string };
  sessionTitle: { sessionId: string; title: string };
  sessionName: { sessionId: string; name: string };
  sessionRow: { session: SessionMetadata };
  threadDeleted: { receipt: DeletionReceipt; remainingWorkspaceRoots?: string[] };
  threadCleanup: { receiptId: string; level: "info" | "warning"; message: string };
  sessionStatus: { sessionId: string; status: string };
  sessionModel: { sessionId: string; modelId: string; providerId?: string };
  sessionApprovalMode: { sessionId: string; mode: SessionConfig["approvalMode"] };
  sessionEffort: { sessionId: string; effort: SessionConfig["effort"] };
  approvalUpdated: { sessionId?: string; approvalId: string; availableChoices: ApprovalRequest["availableChoices"] };
  approvalResolved: { sessionId?: string; approvalId: string };
  agentConfig: { sessionId: string; config: AgentSessionConfig };
  sessionFacts: { sessionId: string; turnId?: string; plan?: PlanItem[]; goal?: GoalState | null; context?: ContextUsage | null; usage?: TokenUsage | null; branch?: string | null };
  /** One model call the Harness made in the running turn. The app keeps them as that turn's trajectory. */
  modelCall: { sessionId: string; turnId: string; call: ModelCall };
  /** A routed turn's decision, emitted before its first stage starts. */
  route: { sessionId: string; turnId: string; route: OrchestratorRoute };
  /** `turnEnded`: the questions ended the turn (Harness), so the thread is idle until they are answered. */
  userInputs: { sessionId: string; requests: UserInputRequest[]; turnEnded?: boolean };
  item: { sessionId: string; item: TranscriptItem };
  approval: ApprovalRequest;
  approvalError: { sessionId?: string; approvalId: string; kind: string; error?: string };
  turnRetry: { sessionId: string; turnId: string; attempt?: number; maxAttempts?: number; reason?: string; retryDelayMs?: number };
  viewHealth: { sessionId: string; health: string; noneReason?: string };
  viewGap: { sessionId: string; after: string; next: string };
  viewGapHealed: { sessionId: string; after: string; next: string };
  skillChanged: { sessionId: string };
  mcpOAuthChanged: { status: HarnessMcpOAuthStatus };
  chatGptStatusChanged: { status: ChatGptStatus; firstPlanUse: boolean };
  turnError: { sessionId: string; turnId?: string; error?: string; code?: string };
  gapError: { sessionId: string; turnId?: string; error?: string; reason?: string; after?: string; next?: string };
  turnSnapshot: TurnSnapshot;
  browserState: BrowserStateEvent;
  browserFrame: BrowserFrame;
  browserVisualDiff: BrowserVisualDiff;
  /** `cause: "userInput"`: the agent continued on its own after a question was answered, not from the queue. */
  turnStarted: { sessionId: string; turnId: string; cause?: "userInput" };
  turnCompleted: { sessionId: string; turnId: string; outcome: { kind: string; params?: { terminal?: string; reason?: string; error?: { kind?: string; message: string; code?: string; status?: number } } }; viewCursor?: string };
}

type Pending = {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

const pending = new Map<string, Pending>();
let listener: Promise<void> | null = null;
const eventHandlers = new Set<(event: string, payload: unknown) => void>();

function isEvent(value: unknown): value is { type: "event"; event: string; payload: unknown } {
  return Boolean(
    value && typeof value === "object"
    && (value as { type?: string }).type === "event"
    && typeof (value as { event?: unknown }).event === "string",
  );
}

function isResponse(value: unknown): value is { id: string; ok: boolean; result?: unknown; error?: string; code?: string; retryable?: boolean } {
  return Boolean(value && typeof value === "object" && "id" in (value as object) && "ok" in (value as object));
}

/** A bridge failure that kept the host's structure: message plus MSP kind and retryability. */
export type BridgeError = Error & { code?: string; retryable?: boolean };

export function bridgeError(message: string, code?: string, retryable?: boolean): BridgeError {
  const error = new Error(message) as BridgeError;
  if (code) error.code = code;
  if (retryable !== undefined) error.retryable = retryable;
  return error;
}

/** Events worth a diagnostic line. Checked for every streamed frame, so it is a set, not an array built per event. */
const LOGGED_EVENTS = new Set(["hostExit", "bridgeExit", "hostStopping", "connectionError", "turnCompleted", "turnError", "approvalError", "gapError", "loginDone", "loginError"]);

async function ensureListener() {
  if (!isTauri()) return;
  if (!listener) {
    listener = listen<unknown>("bridge-line", (event) => {
      const value = event.payload;
      if (isEvent(value)) {
        if (LOGGED_EVENTS.has(value.event)) {
          log[value.event.toLowerCase().includes("error") || value.event === "hostExit" || value.event === "bridgeExit" ? "warn" : "info"](`bridge.event.${value.event}`);
        }
        if (value.event === "hostExit" || value.event === "bridgeExit" || value.event === "hostStopping") {
          for (const [id, waiter] of pending) {
            if (value.event === "hostStopping" && ["startHost", "stopHost"].includes(waiter.method)) continue;
            waiter.reject(new Error("The agent connection closed. Reconnect from Settings."));
            pending.delete(id);
          }
        }
        for (const handler of eventHandlers) {
          // A handler throwing on a malformed event must not kill the dispatch
          // or poison the stream listener — the desync would be silent
          // otherwise. Log it so the dropped event is diagnosable.
          try {
            handler(value.event, value.payload);
          } catch (error) {
            log.warn("bridge.event.handler_failed", { event: value.event, error: String(error) });
          }
        }
      } else if (isResponse(value) && value.id) {
        const waiter = pending.get(value.id);
        if (!waiter) return;
        pending.delete(value.id);
        if (value.ok) waiter.resolve(value.result);
        else waiter.reject(bridgeError(value.error || "Bridge error", typeof value.code === "string" ? value.code : undefined, typeof value.retryable === "boolean" ? value.retryable : undefined));
      }
    }).then(() => {}).catch((error) => {
      listener = null;
      throw error;
    });
  }
  await listener;
}

export function onBridgeEvent(handler: (event: string, payload: unknown) => void): () => void {
  eventHandlers.add(handler);
  void ensureListener().catch((error) => handler("connectionError", { error: String(error) }));
  return () => { eventHandlers.delete(handler); };
}

export async function bridge<T = unknown>(method: string, params: Record<string, unknown> = {}, options?: { timeoutMs?: number }): Promise<T> {
  if (!isTauri()) return mockBridge(method, params) as T;
  await ensureListener();
  const id = crypto.randomUUID();
  log.debug("bridge.request", { method });
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(id);
      const timeout = new Error(`${method} timed out. Its result is unknown; check before retrying.`) as Error & { code?: string };
      timeout.code = "timeout-unknown";
      log.warn("bridge.timeout", { method });
      reject(timeout);
    }, options?.timeoutMs ?? 120_000);
    pending.set(id, {
      method,
      resolve: (value) => { window.clearTimeout(timer); log.debug("bridge.response", { method }); resolve(value as T); },
      reject: (error) => { window.clearTimeout(timer); log.warn("bridge.failure", { method, error: String(error) }); reject(error); },
    });
    void invoke("bridge_request", { id, method, params }).catch((error) => {
      pending.get(id)?.reject(new Error(diagnostics.text(String(error))));
      pending.delete(id);
    });
  });
}

/** Preview keeps MCP management state in memory, so adding and removing works without a host. */
let previewMcpConfig: HarnessMcpConfig = {
  servers: [
    { name: "preview-docs", source: "workspace", transport: "stdio", command: "npx", args: 2, envKeys: ["DOCS_TOKEN"], headerKeys: [] },
    { name: "preview-search", source: "home", transport: "http", url: "https://mcp.example.dev/search", args: 0, envKeys: [], headerKeys: ["Authorization"] },
  ],
  error: null,
};
let previewMcpConsent: { trusted: boolean; configurationDigest?: string } = { trusted: false };
let previewMcpOAuth: HarnessMcpOAuthStatus[] = [];
let previewSkills: SkillRow[] = [{ selector: "review", displayName: "Review", description: "Review the working tree", source: "user" }];
let previewMemories: { global: import("./types").MemoryEntry[]; project: import("./types").MemoryEntry[] } = {
  global: [
    {
      id: "m-previewglobal1",
      scope: "global",
      kind: "preference",
      title: "Concise diffs",
      content: "Keep edits minimal and preserve existing docstrings unless asked.",
      tags: ["style"],
      createdAt: "2026-11-18T10:00:00.000Z",
      updatedAt: "2026-11-18T10:00:00.000Z",
      lastAccessedAt: "2026-11-18T10:00:00.000Z",
      hits: 2,
    },
  ],
  project: [],
};
const previewMcpDigest = () => `preview:${previewMcpConfig.servers.map((server) => `${server.source}:${server.name}:${server.transport}:${server.command ?? server.url ?? ""}:${server.args}:${server.envKeys.join(",")}:${server.headerKeys.join(",")}`).join("|")}`;
const previewMcpReview = (): HarnessMcpReview => {
  const configurationDigest = previewMcpDigest();
  return {
    trusted: previewMcpConsent.trusted,
    current: previewMcpConsent.configurationDigest === configurationDigest,
    hasWorkspaceConfig: previewMcpConfig.servers.some((server) => server.source === "workspace"),
    configurationDigest,
  };
};

/** Preview store state lives in memory, so install and remove round-trip without the desktop shell. */
const PREVIEW_CATALOG: CatalogEntry[] = [
  { id: "code-review", kind: "skill", name: "Code review", summary: "Review a diff for correctness, security and missing tests.", description: "Find the defects that matter, with a file and line, the failure mode, and a concrete fix.", tags: ["quality", "git"], version: 1, skills: ["code-review"], servers: [], scope: "user", requiresWorkspace: false, commands: [], installed: false, installedParts: 0, totalParts: 1 },
  { id: "commit-message", kind: "skill", name: "Commit message", summary: "Write a Conventional Commits message from the staged change.", description: "Reads the staged diff, picks the right type, and writes an imperative subject plus a why-focused body.", tags: ["git", "everyday"], version: 1, skills: ["commit-message"], servers: [], scope: "user", requiresWorkspace: false, commands: [], installed: false, installedParts: 0, totalParts: 1 },
  { id: "test-first", kind: "skill", name: "Test first", summary: "One failing test, the smallest fix, then cleanup.", description: "A disciplined TDD loop for new behavior and bug fixes.", tags: ["testing"], version: 1, skills: ["test-first"], servers: [], scope: "user", requiresWorkspace: false, commands: [], installed: false, installedParts: 0, totalParts: 1 },
  { id: "playwright-testing", kind: "skill", name: "Playwright testing", summary: "Write end-to-end tests that fail only when the journey breaks.", description: "User-facing locators, retrying web-first assertions, isolated state, stubbed third parties and trace-driven debugging.", tags: ["testing", "browser"], version: 1, skills: ["playwright-testing"], servers: [], scope: "user", requiresWorkspace: false, commands: [], installed: false, installedParts: 0, totalParts: 1 },
  { id: "plain-writing", kind: "skill", name: "Plain writing", summary: "Make text direct and specific, without the tells of generated prose.", description: "Leads with the point, swaps vague words for specifics, and removes filler phrases, stock vocabulary and formulaic shapes.", tags: ["docs", "writing"], version: 1, skills: ["plain-writing"], servers: [], scope: "user", requiresWorkspace: false, commands: [], installed: false, installedParts: 0, totalParts: 1 },
  { id: "daily-driver", kind: "plugin", name: "Daily driver", summary: "Review, commit and open a PR with one consistent voice.", description: "The three skills used on every change, plus sequential thinking for plans that need room.", tags: ["git", "everyday"], version: 1, skills: ["code-review", "commit-message"], servers: ["sequential-thinking"], scope: "user", requiresWorkspace: false, commands: ["npx -y @modelcontextprotocol/server-sequential-thinking"], installed: false, installedParts: 0, totalParts: 3 },
  { id: "filesystem", kind: "mcp", name: "Filesystem", summary: "Read and write files inside this workspace.", description: "The reference filesystem server. It can only touch the workspace it was installed for.", tags: ["files", "workspace"], version: 1, skills: [], servers: ["filesystem"], scope: "workspace", requiresWorkspace: true, commands: ["npx -y @modelcontextprotocol/server-filesystem <workspace>"], installed: false, installedParts: 0, totalParts: 1 },
];
const previewCatalogInstalled = new Set<string>();
const previewContextEvictions = new Map<string, string[]>();
const previewContextPins = new Map<string, string[]>();
const previewCompactedSpans = new Map<string, Array<{ startIndex: number; endIndex: number }>>();

function previewCatalogList(): CatalogList {
  return {
    entries: PREVIEW_CATALOG.map((entry) => {
      const parts = [...entry.skills, ...entry.servers];
      const installedParts = parts.filter((part) => previewCatalogInstalled.has(part)).length;
      return { ...entry, installedParts, installed: parts.length > 0 && installedParts === parts.length };
    }),
    skillsRoot: "~/.agents/skills",
    error: null,
  };
}

function mockBridge(method: string, params: Record<string, unknown>): unknown {
  switch (method) {
    case "detect":
      return { agents: [{ id: "harness", name: "Harness", protocol: "native", found: true, path: null, version: null, verified: true, signIn: "Add an API key for a model provider in Settings → Models.", authenticated: true }] } satisfies Detection;
    case "chatGptStatus":
    case "chatGptCancel":
      return { activeId: null, accounts: [], pending: false, error: null } satisfies ChatGptStatus;
    case "chatGptSignIn":
    case "chatGptSignOut":
      throw new Error("Open the Glitter desktop app to use ChatGPT sign-in.");
    case "listSessions":
      return {
        sessions: MOCK_THREADS.map((thread) => ({
          sessionId: thread.sessionId,
          workspaceRoot: params.workspaceRoot ?? thread.workspacePath,
          updatedAt: thread.updatedAt,
          status: thread.status === "running" ? "running" : "idle",
          turnCount: thread.items.length,
          title: thread.title,
          customTitle: thread.customTitle,
          pinned: thread.pinned,
          archived: thread.archived,
          order: thread.order,
          modelId: "anthropic/claude-sonnet-5",
          activeTurnId: thread.activeTurnId ?? null,
        })),
        nextCursor: null,
      };
    case "listModels":
      return { models: previewLibrary().filter((entry) => previewProviders.has(entry.providerId)).map((entry): Model => ({
        ...MOCK_MODELS.find((model) => model.modelId === `${entry.providerId}/${entry.model}`),
        modelId: `${entry.providerId}/${entry.model}`, providerId: entry.providerId,
        displayLabel: entry.displayName ?? entry.model, contextLimit: entry.contextWindow,
        outputLimit: entry.maxOutputTokens,
        reasoningEfforts: entry.efforts, defaultReasoningEffort: entry.defaultEffort,
        images: entry.images, documents: entry.documents, video: entry.video, cost: entry.cost,
      })), source: "preview" };
    case "modelLibraryList": {
      const { migration, defaults } = normalizeModelLibraryImport(params);
      const entries = previewLibrary().filter((entry) => entry.source === "user" || !excludedFromModelImports(migration, `${entry.providerId}/${entry.model}`, entry.providerId));
      for (const id of defaults ?? []) {
        const slash = id.indexOf("/");
        const providerId = id.slice(0, slash);
        if (slash < 1 || excludedFromModelImports(migration, id, providerId) || entries.some((entry) => `${entry.providerId}/${entry.model}` === id)) continue;
        entries.push({ providerId, model: id.slice(slash + 1), source: "migrated", addedAt: new Date().toISOString() });
      }
      previewLibraryEntries = entries;
      return { entries };
    }
    case "modelLibraryPut": {
      const entry = { ...params.entry as UserModelEntry, source: "user" as const, addedAt: new Date().toISOString() };
      const key = `${entry.providerId}/${entry.model}`;
      previewLibraryEntries = [...previewLibrary().filter((item) => `${item.providerId}/${item.model}` !== key), entry];
      return { entries: previewLibraryEntries };
    }
    case "modelLibraryRemove":
      previewLibraryEntries = previewLibrary().filter((item) => `${item.providerId}/${item.model}` !== params.modelId);
      return { entries: previewLibraryEntries };
    case "listProviderModels":
      return { models: MOCK_MODELS.filter((model) => model.providerId === params.providerId) };
    case "browserOpen":
    case "browserControl":
    case "browserClose":
      return {
        state: { status: "closed", url: "", title: "", viewport: { width: 1100, height: 760 } },
        text: "Browser control needs the desktop app with a real workspace.",
      } satisfies BrowserControlResult;
    case "startHost":
      return { started: true, agentId: "harness", isolation: { env: "minimal", osSandbox: "enforced", platform: "darwin", consentRequired: false } };
    case "startSession":
      return { sessionId: `preview-${Date.now()}` };
    case "sendTurn":
      return { turnId: `turn-${Date.now()}` };
    case "decideApproval":
    case "cancelTurn":
    case "stopHost":
      return { ok: true };
    case "readChildSession":
      return {
        session: { sessionId: params.sessionId },
        history: { items: [
          { itemId: "mock-child-u1", kind: "userMessage", status: "completed", text: "Audit the composer for focus traps." },
          { itemId: "mock-child-a1", kind: "agentMessage", status: "completed", text: "Checked every dialog: focus stays inside while open." },
        ] },
        pendingRequests: [],
        viewCursor: "mock-cursor",
      };
    case "setModel":
    case "setOrchestrator":
      return { commandId: "mock-cmd", status: "accepted" };
    case "setApprovalMode":
      return { commandId: "mock-cmd", status: "accepted", effectiveMode: { mode: params.mode } };
    case "suggest":
      return { text: JSON.stringify([
        { title: "Wire up the new feature", prompt: "Implement the next pending piece of the current task and keep it consistent with the existing patterns." },
        { title: "Review recent changes", prompt: "Review my uncommitted changes for bugs, edge cases, and anything to clean up before committing." },
        { title: "Add coverage for new code", prompt: "Find the code changed most recently that lacks tests and add meaningful coverage." },
        { title: "Tidy the workspace", prompt: "Look for dead code, stale TODOs, or inconsistencies in this codebase and clean them up." },
      ]) };
    case "statusLineRun":
      return { ok: false, text: "" };
    case "verifyWorkspace":
      return { ok: true, exitCode: 0, timedOut: false, durationMs: 420, output: "Preview verification passed." };
    case "checkForUpdate":
      return { available: false };
    case "installUpdate":
      return { started: true };
    case "relaunchApp":
      return {};
    case "listSkills":
      return { skills: previewSkills };
    case "setSkillDisabled":
      previewSkills = previewSkills.map((row) => row.selector === params.name
        ? { ...row, ...(params.disabled === true ? { disabled: true } : {}) }
        : row);
      if (params.disabled !== true) previewSkills = previewSkills.map((row) => {
        if (row.selector !== params.name) return row;
        const { disabled: _off, ...rest } = row;
        return rest;
      });
      return { skills: previewSkills };
    case "harnessMcp":
      return { servers: previewMcpConfig.servers.map(({ name, transport }) => ({ name, transport, tools: 3 })), error: previewMcpConfig.error };
    case "harnessMcpConfig":
      return previewMcpConfig;
    case "harnessRules":
      return { problems: [] };
    case "harnessLimits":
      return { applied: true };
    case "harnessHooks":
      return { applied: true, hooks: Array.isArray(params.hooks) ? params.hooks.length : 0 };
    case "harnessDiagnostics":
      return { applied: true, rules: Array.isArray(params.rules) ? params.rules.length : 0 };
    case "harnessDoneContract":
      return { enabled: params.enabled === true, checks: Array.isArray(params.checks) ? params.checks : [], maxChangedFiles: typeof params.maxChangedFiles === "number" ? params.maxChangedFiles : null, protectedUntouched: params.protectedUntouched !== false, noNewBrowserErrors: params.noNewBrowserErrors === true };
    case "harnessFallbacks":
      return { fallbacks: Array.isArray(params.models) ? params.models : [] };
    case "harnessWorkingStyle":
      return { applied: true, leanLoop: params.leanLoop !== false, outputStyles: Array.isArray(params.outputStyles) ? params.outputStyles.length : 0, outputStyleId: typeof params.outputStyleId === "string" ? params.outputStyleId : null };
    case "deleteSession":
      return { deleted: true };
    case "setSessionMetadata":
      return { sessionId: params.sessionId, metadata: Object.fromEntries(["title", "customTitle", "pinned", "archived", "order"].filter((key) => key in params).map((key) => [key, params[key]])) };
    case "forkSession":
      return { sessionId: `preview-${Date.now()}` };
    case "exportSession": {
      const thread = MOCK_THREADS.find((entry) => entry.sessionId === params.sessionId);
      if (!thread) throw new Error("This preview thread is no longer available.");
      const messages = thread.items.filter((item) => (item.kind === "userMessage" || item.kind === "agentMessage") && item.text)
        .map((item) => `## ${item.kind === "userMessage" ? "You" : "Assistant"}\n\n${item.text}\n\n`).join("");
      if (params.format === "json") return { json: JSON.stringify({ format: "glitter-thread", version: 1, title: thread.title, items: thread.items }, null, 2) };
      return { markdown: `# Preview thread\n\n> This export contains saved messages only.\n\n${messages}` };
    }
    case "sessionHistory": {
      const thread = MOCK_THREADS.find((entry) => entry.sessionId === params.sessionId);
      if (!thread) return { items: [], exhausted: true };
      const at = typeof params.before === "string" ? thread.items.findIndex((item) => item.itemId === params.before) : thread.items.length;
      const end = at < 0 ? thread.items.length : at;
      const limit = typeof params.limit === "number" && Number.isFinite(params.limit) ? Math.max(1, Math.floor(params.limit)) : 100;
      const start = Math.max(0, end - limit);
      return { items: thread.items.slice(start, end), exhausted: start === 0 };
    }
    case "inspectContext": {
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : "preview-1";
      return mockContextInspection(
        sessionId,
        previewContextEvictions.get(sessionId) ?? [],
        previewContextPins.get(sessionId) ?? [],
        previewCompactedSpans.get(sessionId) ?? [],
      );
    }
    case "setContextEvictions": {
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : "preview-1";
      const ids = Array.isArray(params.callIds) ? params.callIds.filter((value): value is string => typeof value === "string") : [];
      const evictedSet = new Set(ids);
      const nextPins = (previewContextPins.get(sessionId) ?? []).filter((pinId) => !pinId.startsWith("tool:") || !evictedSet.has(pinId.slice(5)));
      previewContextEvictions.set(sessionId, ids);
      previewContextPins.set(sessionId, nextPins);
      return mockContextInspection(sessionId, ids, nextPins, previewCompactedSpans.get(sessionId) ?? []);
    }
    case "setContextPins": {
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : "preview-1";
      const ids = Array.isArray(params.pinIds) ? params.pinIds.filter((value): value is string => typeof value === "string") : [];
      const pinnedCallIds = new Set(ids.filter((id) => id.startsWith("tool:")).map((id) => id.slice(5)));
      const nextEvictions = (previewContextEvictions.get(sessionId) ?? []).filter((id) => !pinnedCallIds.has(id));
      previewContextPins.set(sessionId, ids);
      previewContextEvictions.set(sessionId, nextEvictions);
      return mockContextInspection(sessionId, nextEvictions, ids, previewCompactedSpans.get(sessionId) ?? []);
    }
    case "compactSpan": {
      const sessionId = typeof params.sessionId === "string" ? params.sessionId : "preview-1";
      const startIndex = typeof params.startIndex === "number" ? params.startIndex : 0;
      const endIndex = typeof params.endIndex === "number" ? params.endIndex : 1;
      const existing = previewCompactedSpans.get(sessionId) ?? [];
      previewCompactedSpans.set(sessionId, [...existing, { startIndex, endIndex }]);
      return { status: "compacting" };
    }
    case "testModel": {
      // A preview model answers after a short, varied wait; a "busy" one shows the failure path.
      const modelId = String(params.modelId ?? "");
      return new Promise((resolve, reject) => setTimeout(() => {
        if (/kimi/i.test(modelId)) reject(bridgeError("The provider is overloaded. Try again shortly.", "SERVER", true));
        else resolve({ latencyMs: 640 + (modelId.length % 9) * 97, firstTokenMs: 410 + (modelId.length % 5) * 60, reply: "ready" });
      }, 500 + (modelId.length % 7) * 140));
    }
    case "orchestratorProbe": {
      // The preview answers each role's fixed check without a provider; a "kimi" model shows the failure path.
      const role = String(params.role ?? "") as OrchestratorRole;
      const providerId = String(params.providerId ?? "");
      const modelId = String(params.modelId ?? "");
      return new Promise((resolve, reject) => setTimeout(() => {
        if (/kimi/i.test(modelId)) reject(bridgeError("The model did not return the format the check asks for.", "SERVER", true));
        else resolve({
          role, providerId, modelId, probeVersion: 1, status: "passed",
          detail: role === "router" ? "Strict router JSON verified." : role === "lead" ? "Plan format verified." : role === "auditor" ? "Strict audit JSON verified." : "Builder tool use and edit verified.",
          capabilities: role === "builder" || role === "small" ? ["tools"] : [],
          checkedAt: Date.now(),
        } satisfies OrchestratorProbeResult);
      }, 420 + (modelId.length % 6) * 90));
    }
    case "harnessMcpAddServer": {
      const scope = params.scope as HarnessMcpScope;
      const server = params.server as HarnessMcpServerInput;
      if (previewMcpConfig.servers.some((row) => row.name === server.name)) throw new Error(`The MCP config already defines a server named “${server.name}”.`);
      const row: HarnessMcpConfigServer = {
        name: server.name,
        source: scope,
        transport: server.transport,
        ...(server.command ? { command: server.command } : {}),
        ...(server.url ? { url: server.url } : {}),
        args: server.args?.length ?? 0,
        envKeys: Object.keys(server.env ?? {}).sort(),
        headerKeys: Object.keys(server.headers ?? {}).sort(),
      };
      previewMcpConfig = { servers: [...previewMcpConfig.servers, row].sort((a, b) => a.name.localeCompare(b.name)), error: null };
      return previewMcpConfig;
    }
    case "harnessMcpRemoveServer":
      previewMcpConfig = { ...previewMcpConfig, servers: previewMcpConfig.servers.filter((row) => !(row.name === params.name && row.source === params.scope)) };
      return previewMcpConfig;
    case "harnessMcpSetServerDisabled":
      previewMcpConfig = {
        ...previewMcpConfig,
        servers: previewMcpConfig.servers.map((row) => {
          if (row.name !== params.name || row.source !== params.scope) return row;
          if (params.disabled === true) return { ...row, disabled: true };
          const { disabled: _off, ...rest } = row;
          return rest;
        }),
      };
      return previewMcpConfig;
    case "harnessMcpOAuthStart": {
      const server = previewMcpConfig.servers.find((row) => row.name === params.serverName);
      if (!server?.url) throw new Error("Choose an HTTP MCP server first.");
      if (!previewMcpOAuth.some((row) => row.serverUrl === server.url)) {
        previewMcpOAuth = [...previewMcpOAuth, { serverUrl: server.url, connected: true, hasRefreshToken: true }];
      }
      return { authorizeUrl: `${server.url}?preview_oauth=1`, serverUrl: server.url };
    }
    case "memoryList": {
      const trusted = Boolean(params.grantId);
      return {
        global: previewMemories.global,
        project: trusted ? previewMemories.project : [],
        ...(trusted ? { projectRoot: "/preview/workspace" } : {}),
        projectTrusted: trusted,
        maxEntriesPerScope: 100,
      } satisfies import("./types").MemorySnapshot;
    }
    case "memorySave": {
      const scope = params.scope === "project" ? "project" : "global";
      const now = new Date().toISOString();
      const id = typeof params.id === "string" && params.id ? params.id : `m-preview${Date.now().toString(36)}`;
      const entry: import("./types").MemoryEntry = {
        id,
        scope,
        kind: (typeof params.kind === "string" ? params.kind : "fact") as import("./types").MemoryKind,
        title: String(params.title ?? "").trim(),
        content: String(params.content ?? "").trim(),
        tags: Array.isArray(params.tags) ? params.tags.map(String) : [],
        createdAt: now,
        updatedAt: now,
        lastAccessedAt: now,
        hits: 0,
      };
      const existing = previewMemories[scope].filter((item) => item.id !== id && item.title.toLowerCase() !== entry.title.toLowerCase());
      previewMemories = { ...previewMemories, [scope]: [entry, ...existing] };
      return { entry, created: existing.length === previewMemories[scope].length - 1, evicted: 0 };
    }
    case "memoryDelete": {
      const scope = params.scope === "project" ? "project" : "global";
      const clearAll = params.clearAll === true;
      const before = previewMemories[scope].length;
      const next = clearAll ? [] : previewMemories[scope].filter((item) => item.id !== params.id);
      previewMemories = { ...previewMemories, [scope]: next };
      return { deleted: before - next.length, scope, ...(typeof params.id === "string" ? { id: params.id } : {}), ...(clearAll ? { clearAll: true } : {}) };
    }
    case "catalogList":
      return previewCatalogList();
    case "catalogInstall": {
      const entry = PREVIEW_CATALOG.find((row) => row.id === params.entryId);
      if (!entry) throw new Error("That extension is not in the bundled catalog.");
      if (entry.requiresWorkspace && !params.grantId) throw new Error("Open a workspace before installing this extension.");
      const result: CatalogInstallResult = { installedSkills: [], installedServers: [], skipped: [], errors: [] };
      for (const id of entry.skills) {
        if (previewCatalogInstalled.has(id)) result.skipped.push(id);
        else { previewCatalogInstalled.add(id); result.installedSkills.push(id); }
      }
      for (const id of entry.servers) {
        if (previewCatalogInstalled.has(id)) result.skipped.push(id);
        else { previewCatalogInstalled.add(id); result.installedServers.push(id); }
      }
      return result;
    }
    case "catalogRemove": {
      const entry = PREVIEW_CATALOG.find((row) => row.id === params.entryId);
      if (!entry) throw new Error("That extension is not in the bundled catalog.");
      const result: CatalogRemoveResult = { removed: [], skipped: [], errors: [] };
      for (const id of [...entry.skills, ...entry.servers]) {
        if (!previewCatalogInstalled.delete(id)) result.skipped.push(id);
        else result.removed.push(id);
      }
      return result;
    }
    default:
      return {};
  }
}

export async function gitSnapshot(grantId: string): Promise<GitSnapshot> {
  if (!isTauri()) return MOCK_GIT;
  return invoke<GitSnapshot>("git_snapshot", { grantId });
}

export async function gitGraph(grantId: string): Promise<GitGraph> {
  if (!isTauri()) return MOCK_GIT_GRAPH;
  return invoke<GitGraph>("git_graph", { grantId });
}

export async function gitReview(grantId: string, request: GitReviewRequest): Promise<GitReview> {
  if (!isTauri()) return mockGitReview(request);
  return invoke<GitReview>("git_review", { grantId, request });
}

/** Metadata only; checkpoint bytes never cross into the renderer. */
export async function turnSnapshots(grantId: string, sessionId: string): Promise<TurnSnapshot[]> {
  if (!isTauri()) return Object.values(MOCK_THREADS.find((thread) => thread.sessionId === sessionId)?.snapshots ?? {});
  return invoke<TurnSnapshot[]>("turn_snapshots", { grantId, sessionId });
}

export async function restoreTurnSnapshot(grantId: string, sessionId: string, snapshotId: string, reapply: boolean): Promise<SnapshotRestore> {
  if (!isTauri()) throw new Error("Restoring files needs the desktop app.");
  return invoke<SnapshotRestore>("turn_snapshot_restore", { grantId, sessionId, snapshotId, reapply });
}

/** Restore the file state captured at one tool call; paths stay native. */
export async function rewindSnapshotStep(grantId: string, sessionId: string, snapshotId: string, itemId: string): Promise<SnapshotRestore> {
  if (!isTauri()) throw new Error("Restoring files needs the desktop app.");
  return invoke<SnapshotRestore>("turn_snapshot_rewind_step", { grantId, sessionId, snapshotId, itemId });
}

/** Immutable file diff for one saved tool checkpoint (`scope`: `"step"` or `"turn"`). */
export async function turnSnapshotStepReview(
  grantId: string,
  sessionId: string,
  snapshotId: string,
  itemId: string,
  scope: "step" | "turn" = "step",
): Promise<GitReview> {
  if (!isTauri()) {
    return {
      files: [{ path: "preview.ts", status: "M", added: 1, removed: 1 }],
      diff: `diff --git a/preview.ts b/preview.ts\n--- a/preview.ts\n+++ b/preview.ts\n@@ -1 +1 @@\n-const step = "${scope}";\n+const step = "${itemId}";\n`,
      truncated: false,
    };
  }
  return invoke<GitReview>("turn_snapshot_step_review", { grantId, sessionId, snapshotId, itemId, scope });
}

export async function forgetTurnSnapshots(grantId: string, sessionId: string): Promise<void> {
  if (!isTauri()) return;
  return invoke<void>("turn_snapshots_forget", { grantId, sessionId });
}

/** Repo-relative paths for @-mentions: `git ls-files` in repos, bounded walk elsewhere. */
export async function listWorkspaceFiles(grantId: string): Promise<string[]> {
  if (!isTauri()) return MOCK_FILES;
  return invoke<string[]>("list_workspace_files", { grantId });
}

/** Discard working-tree changes for repo-relative paths; returns a fresh snapshot. */
export async function gitDiscardFiles(grantId: string, paths: string[]): Promise<GitSnapshot> {
  if (!isTauri()) throw new Error("Discarding changes needs the desktop app.");
  return invoke<GitSnapshot>("git_discard_files", { grantId, paths });
}

/** Discard one hunk of a tracked file (the file is unstaged first); returns a fresh snapshot. */
export async function gitDiscardHunk(grantId: string, path: string, hunk: number): Promise<GitSnapshot> {
  if (!isTauri()) throw new Error("Discarding changes needs the desktop app.");
  return invoke<GitSnapshot>("git_discard_hunk", { grantId, path, hunk });
}

/** Stage or unstage paths; returns a fresh snapshot. */
export async function gitStage(grantId: string, paths: string[], stage: boolean): Promise<GitSnapshot> {
  if (!isTauri()) throw new Error("Staging changes needs the desktop app.");
  return invoke<GitSnapshot>("git_stage", { grantId, paths, stage });
}

/** Commit staged changes, optionally including every non-ignored unstaged/new file; returns a fresh snapshot. */
export async function gitCommit(grantId: string, message: string, includeUnstaged = false): Promise<GitSnapshot> {
  if (!isTauri()) throw new Error("Committing needs the desktop app.");
  return invoke<GitSnapshot>("git_commit", { grantId, message, includeUnstaged });
}

/** Resolve one conflict hunk (ours/theirs/both) in a conflicted file; returns a fresh snapshot. */
export async function gitResolveConflict(grantId: string, path: string, hunk: number, choice: "ours" | "theirs" | "both"): Promise<GitSnapshot> {
  if (!isTauri()) throw new Error("Resolving conflicts needs the desktop app.");
  return invoke<GitSnapshot>("git_resolve_conflict", { grantId, path, hunk, choice });
}

/** Abort an in-progress merge/rebase/cherry-pick/revert; returns a fresh snapshot. */
export async function gitAbortOperation(grantId: string): Promise<GitSnapshot> {
  if (!isTauri()) throw new Error("Aborting needs the desktop app.");
  return invoke<GitSnapshot>("git_abort_operation", { grantId });
}

/** Discard every uncommitted change (tracked restores, untracked removals, ignored kept). */
export async function gitDiscardAll(grantId: string): Promise<GitSnapshot> {
  if (!isTauri()) throw new Error("Discarding changes needs the desktop app.");
  return invoke<GitSnapshot>("git_discard_all", { grantId });
}

/** Initialize git inside the granted folder (files untouched, nothing committed). */
export async function gitInit(grantId: string): Promise<GitSnapshot> {
  if (!isTauri()) return { ...MOCK_GIT, repository: true };
  return invoke<GitSnapshot>("git_init", { grantId });
}

export type TerminalEvent = { id: string; kind: "output"; data: Uint8Array } | { id: string; kind: "exit"; code: number | null };

/** Start the user's shell on a PTY in the granted folder. Returns the terminal's id. */
export async function terminalOpen(grantId: string, cols: number, rows: number): Promise<string> {
  if (!isTauri()) throw new Error("The terminal needs the desktop app.");
  return invoke<string>("terminal_open", { grantId, cols, rows });
}

export async function terminalWrite(id: string, data: string): Promise<void> {
  if (isTauri()) await invoke("terminal_write", { id, data });
}

export async function terminalResize(id: string, cols: number, rows: number): Promise<void> {
  if (isTauri()) await invoke("terminal_resize", { id, cols, rows });
}

export async function terminalClose(id: string): Promise<void> {
  if (isTauri()) await invoke("terminal_close", { id });
}

declare global {
  // ES2025's native base64 decode. The tsconfig pins ES2021 libs, so the
  // member is declared optional here: recent system webviews have it, older
  // ones take the `atob` path below.
  interface Uint8ArrayConstructor {
    fromBase64?(base64: string): Uint8Array;
  }
}

/**
 * Decode one `terminal-output` payload. Output stays bytes — a flushed chunk
 * can still end mid-character, so it is a `Uint8Array` for xterm rather than
 * a decoded string.
 */
const decodeTerminalOutput = (data: string): Uint8Array =>
  typeof Uint8Array.fromBase64 === "function"
    ? Uint8Array.fromBase64(data)
    : Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));

/** Output and exit events for every terminal. Output is bytes: a chunk can end mid-character. */
export function onTerminalEvent(handler: (event: TerminalEvent) => void): () => void {
  if (!isTauri()) return () => {};
  const output = listen<{ id: string; data: string }>("terminal-output", (event) => {
    handler({ id: event.payload.id, kind: "output", data: decodeTerminalOutput(event.payload.data) });
  });
  const exit = listen<{ id: string; code: number | null }>("terminal-exit", (event) => handler({ id: event.payload.id, kind: "exit", code: event.payload.code ?? null }));
  return () => { void output.then((off) => off()); void exit.then((off) => off()); };
}

/** Tell the native menu which accelerators the user rebound (menu item id → accelerator). */
export async function setMenuShortcuts(accelerators: Record<string, string>): Promise<void> {
  if (!isTauri()) return;
  await invoke("set_menu_shortcuts", { accelerators });
}

/**
 * Give the desktop window the interface's appearance, so the material behind a
 * translucent sidebar is the light or dark one the theme expects. `system` hands
 * the choice back to the OS.
 */
export async function setWindowAppearance(theme: ThemeMode): Promise<void> {
  if (!isTauri()) return;
  await invoke("set_window_appearance", { theme });
}

/** Set the desktop window's zoom. The browser preview keeps the browser's own zoom. */
export async function setInterfaceZoom(level: number): Promise<void> {
  if (!isTauri()) return;
  await invoke("set_interface_zoom", { level });
}

/**
 * The window's close has been requested but the webview is still alive — the
 * last moment the renderer can write state. `beforeunload`/`pagehide` are not
 * reliably delivered before a WKWebView is destroyed on macOS, so this native
 * signal is the dependable half of the teardown story.
 */
export function onWindowCloseRequested(handler: () => void): () => void {
  if (!isTauri()) return () => {};
  const pending = listen("tauri://close-requested", () => handler());
  return () => { void pending.then((off) => off()); };
}

/** Local branches, most recently committed first. */
export async function gitBranches(grantId: string): Promise<GitBranch[]> {
  if (!isTauri()) return [{ name: MOCK_GIT.branch, current: true, upstream: `origin/${MOCK_GIT.branch}` }, { name: "feature/review-pane", current: false }, { name: "fix/approval-copy", current: false }];
  return invoke<GitBranch[]>("git_branches", { grantId });
}

/** Switch to a local branch, or create one from the current commit. */
export async function gitSwitch(grantId: string, branch: string, create: boolean): Promise<GitSnapshot> {
  if (!isTauri()) return { ...MOCK_GIT, branch };
  return invoke<GitSnapshot>("git_switch", { grantId, branch, create });
}

/** Push the current branch with the user's own git credentials. */
export async function gitPush(grantId: string): Promise<{ branch: string; remote: string }> {
  if (!isTauri()) throw new Error("Pushing needs the desktop app.");
  return invoke("git_push", { grantId });
}

/** Fast-forward the current branch to its upstream. Diverged history is refused, never merged. */
export async function gitPull(grantId: string): Promise<GitSnapshot> {
  if (!isTauri()) throw new Error("Pulling needs the desktop app.");
  return invoke<GitSnapshot>("git_pull", { grantId });
}

/** Read the current branch's pull request, or create it first, through the user's `gh`. */
export async function gitPullRequest(grantId: string, create: boolean): Promise<PullRequest> {
  if (!isTauri()) return { unavailable: "Pull requests need the desktop app." };
  return invoke<PullRequest>("git_pull_request", { grantId, create });
}

/** One workspace file for the read-only viewer: bounded, text only, confined to the grant. */
export async function readWorkspaceFile(grantId: string, path: string): Promise<WorkspaceFile> {
  if (!isTauri()) return mockWorkspaceFile(path);
  return invoke<WorkspaceFile>("read_workspace_file", { grantId, path });
}

/** Create a worktree of the granted repository on a new branch. An empty base starts from the current branch. */
export async function gitWorktreeCreate(grantId: string, base: string): Promise<Omit<ThreadWorktree, "workspaceId"> & { warning?: string }> {
  if (!isTauri()) return mockWorktree(base);
  return invoke("git_worktree_create", { grantId, base: base || null });
}

/** Create a linked worktree checked out at one saved tool step's file state. */
export async function gitWorktreeBranchStep(
  grantId: string,
  sessionId: string,
  snapshotId: string,
  itemId: string,
): Promise<Omit<ThreadWorktree, "workspaceId"> & { warning?: string }> {
  if (!isTauri()) return mockWorktree("step");
  return invoke("git_worktree_branch_step", { grantId, sessionId, snapshotId, itemId });
}

/** Apply a worktree's changes to the workspace folder it came from, all or nothing. */
export async function gitWorktreeHandoff(grantId: string): Promise<{ files: number; snapshot: GitSnapshot }> {
  if (!isTauri()) return { files: 0, snapshot: MOCK_GIT };
  return invoke("git_worktree_handoff", { grantId });
}

/** Cherry-pick one file or a single hunk from an app-made worktree into the owning workspace. */
export async function gitWorktreeCherryPick(
  grantId: string,
  path: string,
  options?: { hunk?: number | null; scope?: ReviewScope; base?: string },
): Promise<WorktreeCherryPickResult> {
  if (!isTauri()) return { path, hunk: options?.hunk ?? null, alreadyApplied: false, snapshot: MOCK_GIT };
  return invoke<WorktreeCherryPickResult>("git_worktree_cherry_pick", {
    grantId,
    path,
    hunk: options?.hunk ?? null,
    scope: options?.scope ?? null,
    base: options?.base ?? null,
  });
}

/** Remove an app-made worktree with its uncommitted files and revoke its grant. */
export async function gitWorktreeRemove(grantId: string, options?: { deleteBranch?: boolean }): Promise<WorktreeRemoval> {
  if (!isTauri()) return { branch: null, branchKept: false };
  return invoke<WorktreeRemoval>("git_worktree_remove", {
    grantId,
    ...(options?.deleteBranch ? { deleteBranch: true } : {}),
  });
}

/** Inspect native OS drop paths (images come back with base64 bytes). */
export async function readDroppedPaths(paths: string[]): Promise<DroppedFile[]> {
  if (!isTauri()) return [];
  return invoke<DroppedFile[]>("read_dropped_files", { paths });
}

/** What `repairStoreDocument` found when it inspected the settings file. */
export type StoreRepair = {
  status: "ok" | "restored" | "quarantined" | "empty";
  restoredFrom?: string | null;
  quarantinedTo?: string | null;
};

/**
 * Persist the settings document atomically (temp file + rename, previous copy
 * kept as `.bak`). `tauri-plugin-store`'s own `save()` truncates in place, so a
 * crash mid-write can destroy every draft and thread title.
 */
export async function persistStoreDocument(json: string): Promise<void> {
  if (!isTauri()) return;
  await invoke<void>("persist_store_atomic", { json });
}

/** Preserve a pre-keychain Muse key before its obsolete settings field is removed. */
export async function preserveLegacyMuseKey(value: string): Promise<void> {
  if (isTauri()) await invoke<void>("preserve_legacy_muse_key", { value });
}

/**
 * Make the settings file safe to read before hydration. An unreadable file is
 * quarantined and the newest complete backup restored. Preview is a no-op.
 */
export async function repairStoreDocument(): Promise<StoreRepair> {
  if (!isTauri()) return { status: "ok" };
  return invoke<StoreRepair>("repair_store_document");
}

export type PickedFolder = { path: string; grantId: string; warning?: string };

export async function pickFolder(): Promise<PickedFolder | null> {
  if (!isTauri()) return { path: "/Users/you/Glitter", grantId: "preview" };
  // Only cancellation returns null. Surface errors so the user can retry, and
  // never fall back to a picker that cannot mint a native grant.
  const picked = await invoke<PickedFolder | null>("pick_folder");
  if (picked === null) return null;
  if (!picked?.path || !picked.grantId) throw new Error("The folder picker did not grant access.");
  return picked;
}

export type GrantVerdict = { id: string; ok: boolean; path?: string | null };

/**
 * Verify-only reconciliation: submit the (id, path) pairs this renderer
 * holds; the native side confirms each without ever listing the grant set.
 */
export async function verifyGrants(entries: Array<{ id: string; path: string }>): Promise<GrantVerdict[]> {
  if (!isTauri()) return [];
  return invoke<GrantVerdict[]>("verify_grants", { entries });
}

/**
 * Fast-path native listing of saved harness sessions across granted workspaces
 * directly from `index.json` + `deletions.json`. Returns `null` when recovery
 * or a bridge-backed listing is needed.
 */
export async function listSessionsNative(grantIds: string[]): Promise<SessionMetadata[] | null> {
  if (!isTauri() || !grantIds.length) return null;
  try {
    const rows = await invoke<SessionMetadata[] | null>("list_sessions_native", { grantIds });
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

export async function removeGrant(grantId: string): Promise<void> {
  if (!isTauri()) return;
  await invoke("remove_grant", { grantId });
}

/** What the renderer may know about a model provider's saved credential: never the key itself. */

/** One custom or saved provider credential as the preview holds it in memory. */
type PreviewCredential = { key?: string; baseUrl?: string; name?: string; wire?: string };

/** The browser preview keeps provider setup in memory, so the Providers page can be exercised without a keychain. */
const previewProviders = new Map<string, PreviewCredential>([...new Set(MOCK_MODELS.map((model) => model.providerId).filter((id): id is string => Boolean(id)))].map((id) => [id, {}]));
const previewStatusRow = (id: string, saved: PreviewCredential | undefined): ProviderStatus => {
  const wire = saved?.wire === "anthropic" || saved?.wire === "openai" ? saved.wire : null;
  return { id, configured: Boolean(saved), keyHint: saved?.key ? `••••${saved.key.slice(-4)}` : null, baseUrl: saved?.baseUrl ?? null, name: saved?.name ?? null, wire };
};
const previewStatus = (ids: readonly string[]): ProviderStatus[] => {
  const rows = ids.map((id) => previewStatusRow(id, previewProviders.get(id)));
  for (const id of [...previewProviders.keys()].filter((id) => /^custom-\d{1,4}$/.test(id)).sort((a, b) => Number(a.slice(7)) - Number(b.slice(7)))) {
    rows.push(previewStatusRow(id, previewProviders.get(id)));
  }
  return rows;
};
/** The preview mints custom ids the way the keychain does, so the page behaves the same without one. */
function previewMintCustom(): string {
  let n = 1;
  while (previewProviders.has(`custom-${n}`)) n += 1;
  return `custom-${n}`;
}

export async function providerKeysGet(ids: readonly string[]): Promise<ProviderStatus[]> {
  if (!isTauri()) return previewStatus(ids);
  return invoke<ProviderStatus[]>("provider_keys_get");
}

/** Save, replace or remove one provider's key. `custom` creates a new custom endpoint (name, wire, address, optional key); a `custom-N` id edits it. Answers the masked list. */
export async function providerKeySet(ids: readonly string[], provider: string, change: { key?: string; baseUrl?: string; name?: string; wire?: string; clear?: boolean }): Promise<ProviderStatus[]> {
  if (!isTauri()) {
    if (change.clear) previewProviders.delete(provider);
    else if (provider === "custom") {
      const id = previewMintCustom();
      previewProviders.set(id, { key: change.key, baseUrl: change.baseUrl, name: change.name, wire: change.wire });
    } else {
      const previous = previewProviders.get(provider) ?? {};
      const urlChanged = change.baseUrl != null && change.baseUrl !== previous.baseUrl;
      previewProviders.set(provider, { ...previous, ...(change.key ? { key: change.key } : urlChanged ? { key: undefined } : {}), ...(change.baseUrl ? { baseUrl: change.baseUrl } : {}), ...(change.name ? { name: change.name } : {}), ...(change.wire ? { wire: change.wire } : {}) });
    }
    return previewStatus(ids);
  }
  return invoke<ProviderStatus[]>("provider_key_set", { provider, key: change.key ?? null, baseUrl: change.baseUrl ?? null, name: change.name ?? null, wire: change.wire ?? null, clear: change.clear ?? null });
}

/** The model library: the models the user added, which the harness persists (`models.json`). */

/** The preview keeps the library in memory, so adding and removing round-trips without the harness. */
const previewEntry = (model: Model): UserModelEntry => ({
  providerId: model.providerId ?? "",
  model: model.modelId.includes("/") ? model.modelId.slice(model.modelId.indexOf("/") + 1) : model.modelId,
  displayName: model.displayLabel,
  contextWindow: model.contextLimit ?? null,
  maxOutputTokens: model.outputLimit ?? null,
  efforts: model.reasoningEfforts,
  defaultEffort: model.defaultReasoningEffort,
  images: true,
  documents: null,
  video: null,
  cost: model.cost ? { input: model.cost.input, output: model.cost.output, currency: model.cost.currency ?? null } : null,
  effortSource: "fetched",
  source: "user",
  addedAt: new Date(0).toISOString(),
});
let previewLibraryEntries: UserModelEntry[] | null = null;
const previewLibrary = (): UserModelEntry[] => (previewLibraryEntries ??= MOCK_MODELS.map(previewEntry));

export async function modelLibraryList(options: ModelLibraryImport = {}): Promise<{ entries: UserModelEntry[] }> {
  return bridge<{ entries: UserModelEntry[] }>("modelLibraryList", options);
}

/** Add or update one library entry; answers the whole library, so the page re-renders from one source. */
export async function modelLibraryPut(entry: Omit<UserModelEntry, "source" | "addedAt">): Promise<{ entries: UserModelEntry[] }> {
  return bridge<{ entries: UserModelEntry[] }>("modelLibraryPut", { entry });
}

export async function modelLibraryRemove(modelId: string): Promise<{ entries: UserModelEntry[] }> {
  return bridge<{ entries: UserModelEntry[] }>("modelLibraryRemove", { modelId });
}

/** One provider's own listing, for the add-model dialog's suggestions. Not the library. */
export async function listProviderModels(providerId: string, refresh = false): Promise<{ models: Model[] }> {
  return bridge<{ models: Model[] }>("listProviderModels", { providerId, ...(refresh ? { refresh: true } : {}) });
}

/** Run the user's status-line command offline in the granted workspace; never throws into the UI. */
export async function runStatusLineCommand(grantId: string, command: string, timeoutMs?: number): Promise<{ ok: boolean; text: string }> {
  try {
    return await bridge<{ ok: boolean; text: string }>(
      "statusLineRun",
      { agentId: "harness", grantId, command, ...(timeoutMs != null ? { timeoutMs } : {}) },
      { timeoutMs: 8_000 },
    );
  } catch {
    return { ok: false, text: "" };
  }
}

/** Reveal the app-log directory; resolves the current file's path for the notice. */
export async function openLogFolder(): Promise<string> {
  if (!isTauri()) throw new Error("The log folder needs the desktop app.");
  return invoke<string>("open_log_folder");
}

/** App-owned support paths. Harness is the only agent with a canonical session log. */
export async function supportPaths(sessionId?: string): Promise<SupportPaths> {
  if (!isTauri()) throw new Error("Support paths need the desktop app.");
  return invoke<SupportPaths>("support_paths", { sessionId });
}

/** Open Glitter's own settings document with the OS default JSON editor. */
export async function openConfigFile(): Promise<void> {
  if (!isTauri()) throw new Error("The config file needs the desktop app.");
  await invoke<void>("open_config_file");
}

export async function diagnosticsSnapshot(): Promise<DiagnosticsSnapshot> {
  if (!isTauri()) return { os: "browser-preview", arch: "", logTail: [] };
  return invoke<DiagnosticsSnapshot>("diagnostics_snapshot");
}

/** Open a workspace file in the system's default app, or in the editor chosen in Settings. `line` (1-based) opens at that line for editors that support it. */
export async function openPath(path: string, grantId: string, editor: EditorChoice = "default", line?: number) {
  if (!isTauri()) return;
  await invoke("open_path", { path, grantId, editor, line: line ?? null });
}

export async function openUrl(url: string) {
  if (!isTauri()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  await invoke("open_url", { url });
}

/**
 * Save fetched full output through a native save dialog. In preview mode
 * (no Tauri) the browser downloads the file instead.
 */
export async function saveOutputText(fileName: string, content: string, base64: boolean): Promise<string | null> {
  if (!isTauri()) {
    const bytes = base64 ? Uint8Array.from(atob(content), (ch) => ch.charCodeAt(0)) : new TextEncoder().encode(content);
    const url = URL.createObjectURL(new Blob([bytes.buffer as ArrayBuffer], { type: "application/octet-stream" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return fileName;
  }
  return invoke<string | null>("save_output_text", { fileName, content, base64 });
}

/** Native MCP review never returns config values; its digest binds approval to what was reviewed. */
export async function reviewMcp(grantId: string): Promise<HarnessMcpReview> {
  if (!isTauri()) return previewMcpReview();
  return invoke<HarnessMcpReview>("review_mcp", { grantId });
}

export async function consentMcp(grantId: string, approve: boolean, expectedDigest?: string): Promise<void> {
  if (!isTauri()) {
    const configurationDigest = previewMcpDigest();
    if (approve && expectedDigest !== configurationDigest) throw new Error("The MCP configuration changed. Review it again before approving.");
    previewMcpConsent = { trusted: approve, ...(approve ? { configurationDigest } : {}) };
    return;
  }
  await invoke<void>("consent_mcp", { grantId, approve, expectedDigest: expectedDigest ?? null });
}

export async function mcpOAuthStatus(): Promise<HarnessMcpOAuthStatus[]> {
  if (!isTauri()) return previewMcpOAuth;
  return invoke<HarnessMcpOAuthStatus[]>("mcp_oauth_status");
}

export async function mcpOAuthDisconnect(serverUrl: string): Promise<HarnessMcpOAuthStatus[]> {
  if (!isTauri()) {
    previewMcpOAuth = previewMcpOAuth.filter((row) => row.serverUrl !== serverUrl);
    return previewMcpOAuth;
  }
  return invoke<HarnessMcpOAuthStatus[]>("mcp_oauth_disconnect", { serverUrl });
}

/** The bundled extension store. Installation is native: no CLI and no network. */
export async function catalogList(grantId: string | undefined): Promise<CatalogList> {
  if (!isTauri()) return previewCatalogList();
  return invoke<CatalogList>("catalog_list", { grantId: grantId ?? "" });
}

export async function catalogInstall(entryId: string, grantId: string | undefined): Promise<CatalogInstallResult> {
  if (!isTauri()) return mockBridge("catalogInstall", { entryId, grantId: grantId ?? "" }) as CatalogInstallResult;
  return invoke<CatalogInstallResult>("catalog_install", { entryId, grantId: grantId ?? "" });
}

export async function catalogRemove(entryId: string, grantId: string | undefined): Promise<CatalogRemoveResult> {
  if (!isTauri()) return mockBridge("catalogRemove", { entryId, grantId: grantId ?? "" }) as CatalogRemoveResult;
  return invoke<CatalogRemoveResult>("catalog_remove", { entryId, grantId: grantId ?? "" });
}

/**
 * Plugins and marketplaces from GitHub. The native side builds the clone URL,
 * fetches one commit and reads it; install uses what that preview fetched.
 */
export async function githubInspect(source: string, plugin?: string | null): Promise<GithubPreview> {
  if (!isTauri()) return mockGithubInspect(source, plugin);
  return invoke<GithubPreview>("github_inspect", { source, plugin: plugin ?? null });
}

export async function githubInstall(token: string, selected?: string[] | null): Promise<PluginInstallOutcome> {
  if (!isTauri()) return mockGithubInstall(token, selected);
  return invoke<PluginInstallOutcome>("github_install", { token, selected: selected ?? null });
}

/** Drop a preview the user closed without installing. */
export async function githubDiscard(token: string): Promise<void> {
  if (!isTauri()) return;
  await invoke("github_discard", { token });
}

export async function libraryList(): Promise<PluginLibrary> {
  if (!isTauri()) return mockLibraryList();
  return invoke<PluginLibrary>("library_list", {});
}

export async function librarySetEnabled(id: string, enabled: boolean): Promise<PluginInstallOutcome> {
  if (!isTauri()) return mockSetPluginEnabled(id, enabled);
  return invoke<PluginInstallOutcome>("library_set_enabled", { id, enabled });
}

export async function libraryRemove(id: string): Promise<string[]> {
  if (!isTauri()) return mockRemovePlugin(id);
  return invoke<string[]>("library_remove", { id });
}

export async function libraryCheckUpdates(): Promise<PluginUpdate[]> {
  if (!isTauri()) return [];
  return invoke<PluginUpdate[]>("library_check_updates", {});
}

export async function marketplaceAdd(token: string): Promise<MarketplaceSource> {
  if (!isTauri()) return mockAddMarketplace(token);
  return invoke<MarketplaceSource>("marketplace_add", { token });
}

export async function marketplaceRefresh(id: string): Promise<MarketplaceSource> {
  if (!isTauri()) return mockRefreshMarketplace(id);
  return invoke<MarketplaceSource>("marketplace_refresh", { id });
}

/** Fetch the avatars of the repositories the sources' listings live in; returns how many arrived. */
export async function marketplaceAvatars(): Promise<number> {
  if (!isTauri()) return mockMarketplaceAvatars();
  return invoke<number>("marketplace_avatars", {});
}

export async function marketplaceRemove(id: string): Promise<void> {
  if (!isTauri()) { mockRemoveMarketplace(id); return; }
  await invoke("marketplace_remove", { id });
}

/**
 * Record the user's trust decision where it is enforced. The settings document
 * only remembers the choice; the native record is what decides whether the
 * agent receives the workspace's rules and skills.
 */
export async function setWorkspaceTrust(grantId: string, trusted: boolean): Promise<void> {
  if (!isTauri()) return;
  await invoke<void>("workspace_trust_set", { grantId, trusted });
}

export async function trustPreview(grantId: string): Promise<import("./types").TrustPreview> {
  if (!isTauri()) {
    return {
      skills: [{ name: "/preview-skill", description: "Preview placeholder: real workspace skills appear in the desktop app." }],
      rules: { path: "AGENTS.md", excerpt: "# Preview rules\n\nThe desktop app shows this workspace's AGENTS.md here.", truncated: false },
    };
  }
  return invoke<import("./types").TrustPreview>("trust_preview", { grantId });
}


export { MOCK_FILES, mockThreads, mockWorkspaceFile, mockWorktree };
