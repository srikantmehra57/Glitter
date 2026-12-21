import type { Readable, Writable } from "node:stream";
import { encodeFrame, LineFrames } from "../framing.js";

/**
 * The ACP surface of the built-in agent. One newline-delimited JSON-RPC stream
 * over stdio, speaking ACP v1 to an editor such as Zed. This is another trusted
 * host process like the `glitter` CLI: it reads the same Keychain credentials,
 * runs the same HarnessHost and never touches the desktop bridge.
 */
export type AcpHost = {
  startSession(options: { workspaceRoot: string; permissionWorkspaceRoot?: string; approvalMode?: string; modelId?: string; effort?: string }): Promise<{ sessionId: string; agentConfig?: AcpConfig }>;
  resumeSession(options: { sessionId: string; workspaceRoot: string; permissionWorkspaceRoot?: string; approvalMode?: string; historyLimit?: number }): Promise<{ sessionId: string; agentConfig?: AcpConfig }>;
  listSessions(workspaceRoot?: string): Promise<{ sessions: Array<{ sessionId: string; title?: string | null; name?: string | null; updatedAt?: string | null; workspaceRoot?: string | null; status?: string }> }>;
  listModels(sessionId?: string): Promise<{ models: Array<{ modelId: string; name?: string; providerId?: string; reasoning?: boolean; efforts?: string[] }>; modes?: Array<{ value: string; name?: string; description?: string }>; defaultMode?: string }>;
  setModel(options: { sessionId: string; modelId: string }): Promise<{ agentConfig?: AcpConfig }>;
  setOption(options: { sessionId: string; option: string; value: string }): Promise<{ agentConfig?: AcpConfig }>;
  sendTurn(options: { sessionId: string; text: string }): Promise<unknown>;
  cancelTurn(options: { sessionId: string }): Promise<unknown>;
  decideApproval(options: { approvalId: string; choiceId: string }): unknown;
  closeSession(options: { sessionId: string }): Promise<unknown>;
};

type AcpConfig = {
  modelId?: string;
  effort?: string;
  mode?: string;
  modes?: Array<{ value: string; name?: string; description?: string }>;
  /** Presence only: an Orchestrator thread uses its role models, never the manual pickers. */
  orchestrator?: unknown;
};

type Message = {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

type TranscriptItem = {
  itemId?: string;
  kind?: string;
  status?: string;
  text?: string;
  tool?: string;
  args?: string;
};

type TextChunkKind = "agent_message_chunk" | "agent_thought_chunk";
type SessionUpdates = {
  textItems: Map<string, TextChunkKind>;
  toolItems: Set<string>;
  config: AcpConfig;
  approvalMode: string;
  /** True while this session's saved history is replaying into the editor. */
  replaying?: boolean;
};

/** ACP session/load replays the same bounded history page the terminal CLI replays on resume. */
const LOAD_HISTORY_LIMIT = 200;
const LIST_PAGE_SIZE = 50;
const ACP_MODES = [
  { value: "build", name: "Build" },
  { value: "plan", name: "Plan" },
];
const ACP_TIERS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

type ApprovalChoice = { choiceId: string; label: string; decision: string; scope: string };

type PendingPermission = {
  approvalId: string;
  optionIds: ReadonlySet<string>;
  resolve: (choiceId: string | null) => void;
};

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});

function textChunk(kind: TextChunkKind, value: string) {
  return { sessionUpdate: kind, content: { type: "text", text: value } };
}

/** ACP's tool-call kind is a coarse hint for the editor's UI, not a permission decision. */
function toolKind(tool: string): "read" | "edit" | "execute" | "search" | "other" {
  if (/^(bash|shell|terminal)$/.test(tool)) return "execute";
  if (/^(write_file|edit_file|multi_edit|notebook)$/.test(tool)) return "edit";
  if (/^(read_file|list_files)$/.test(tool)) return "read";
  if (/^(grep|web_fetch|web_search|memory_search)$/.test(tool)) return "search";
  return "other";
}

function toolStatus(status: string): "pending" | "in_progress" | "completed" | "failed" {
  if (status === "completed") return "completed";
  if (status === "failed" || status === "cancelled") return "failed";
  if (status === "inProgress" || status === "running") return "in_progress";
  return "pending";
}

function rawInput(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string" || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return record(parsed);
  } catch {
    return { raw };
  }
}

export class AcpServer {
  private readonly frames = new LineFrames();
  private readonly sessions = new Map<string, SessionUpdates>();
  private readonly prompts = new Map<string, (reason: string) => void>();
  private readonly permissions = new Map<number | string, PendingPermission>();
  private nextId = 1;
  private finished = false;
  private done?: () => void;

  constructor(private readonly options: {
    host: AcpHost;
    input?: Readable;
    output?: Writable;
    approvalMode?: string;
    modelId?: string;
    effort?: string;
    /** Reuse the CLI's workspace guard: return a reason to refuse, or null. */
    validateWorkspace?: (cwd: string) => string | null;
    /** The canonical root that owns an editor folder's saved rules, when it is an app-managed worktree. */
    permissionRootFor?: (cwd: string) => string | undefined;
  }) {}

  /** Resolves when the editor closes the stream. The caller owns the host's lifetime. */
  run(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.done = resolve;
      const input = this.options.input ?? process.stdin;
      input.on("data", (chunk: Buffer) => {
        try {
          this.frames.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk), (line) => this.onLine(line));
        } catch (error) {
          this.fail(null, error instanceof Error ? error.message : String(error));
          this.shutdown();
        }
      });
      input.on("end", () => this.shutdown());
      input.on("error", () => this.shutdown());
    });
  }

  /** Translate one HarnessHost event into ACP notifications and permission requests. */
  onHostEvent(event: string, payload: unknown): void {
    const body = record(payload);
    const sessionId = text(body.sessionId);
    const session = this.sessions.get(sessionId);
    switch (event) {
      case "item": {
        if (!session) return;
        const update = this.itemUpdate(session, record(body.item) as TranscriptItem);
        if (update) this.notify(sessionId, update);
        return;
      }
      case "agentConfig": {
        if (!session) return;
        session.config = record(body.config) as AcpConfig;
        return;
      }
      case "delta": {
        const kind = session?.textItems.get(text(body.itemId));
        if (kind && body.field === "text" && typeof body.delta === "string") {
          this.notify(sessionId, textChunk(kind, body.delta));
        }
        return;
      }
      case "sessionFacts": {
        const plan = body.plan;
        if (!session || !Array.isArray(plan)) return;
        this.notify(sessionId, {
          sessionUpdate: "plan",
          entries: plan.map((entry) => {
            const row = record(entry);
            return { content: text(row.content), status: text(row.status), priority: "medium" };
          }),
        });
        return;
      }
      case "approval":
        void this.requestPermission(body);
        return;
      case "approvalResolved":
        this.retract(text(body.approvalId));
        return;
      case "turnCompleted":
      case "turnError":
        session?.textItems.clear();
        session?.toolItems.clear();
        this.finishPrompt(sessionId, event === "turnError" ? "refusal" : "end_turn");
        return;
      default:
        return;
    }
  }

  private itemUpdate(session: SessionUpdates, item: TranscriptItem): Record<string, unknown> | null {
    const itemId = text(item.itemId);
    if (!itemId) return null;
    if (item.kind === "agentMessage" || item.kind === "reasoning") {
      // During session/load the host replays the saved page: completed items
      // carry their full text, which the editor has never seen.
      if (session.replaying) {
        const full = text(item.text);
        return full ? textChunk(item.kind === "agentMessage" ? "agent_message_chunk" : "agent_thought_chunk", full) : null;
      }
      // Only the first chunk arrives as an item. Later deltas carry no kind,
      // and the terminal item holds the full text already sent to the editor.
      if (item.status !== "inProgress") {
        session.textItems.delete(itemId);
        return null;
      }
      const kind = item.kind === "agentMessage" ? "agent_message_chunk" : "agent_thought_chunk";
      session.textItems.set(itemId, kind);
      const initial = text(item.text);
      return initial ? textChunk(kind, initial) : null;
    }
    if (item.kind === "toolCall") {
      const status = toolStatus(text(item.status));
      if (session.toolItems.has(itemId)) return { sessionUpdate: "tool_call_update", toolCallId: itemId, status };
      session.toolItems.add(itemId);
      return {
        sessionUpdate: "tool_call",
        toolCallId: itemId,
        title: text(item.tool) || "Tool",
        kind: toolKind(text(item.tool)),
        status,
        rawInput: rawInput(item.args),
      };
    }
    return null;
  }

  private onLine(line: string): void {
    if (!line.trim()) return;
    let message: Message;
    try {
      message = JSON.parse(line) as Message;
    } catch {
      this.fail(null, "Invalid JSON.");
      return;
    }
    if (!message || typeof message !== "object") {
      this.fail(null, "Invalid JSON-RPC message.");
      return;
    }
    if (typeof message.method === "string") void this.onRequest(message);
    else if (message.id !== undefined) this.onReply(message);
  }

  private async onRequest(message: Message): Promise<void> {
    const id = message.id;
    try {
      const result = await this.dispatch(text(message.method), record(message.params));
      if (id !== undefined) this.reply(id, result);
    } catch (error) {
      if (id === undefined) return;
      const detail = error instanceof Error ? error.message : String(error);
      this.fail(id, detail, detail.startsWith("unsupported ") ? -32601 : -32603);
    }
  }

  private async dispatch(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    switch (method) {
      case "initialize":
        return {
          protocolVersion: 1,
          serverInfo: { name: "glitter", version: "0.1.0" },
          agentCapabilities: { loadSession: true, promptCapabilities: { image: false }, sessionCapabilities: { close: {}, list: {}, nestedAgent: {} } },
        };
      case "session/new": {
        const workspaceRoot = text(params.cwd);
        if (!workspaceRoot) throw new Error("A workspace path is required.");
        const problem = this.options.validateWorkspace?.(workspaceRoot);
        if (problem) throw new Error(problem);
        const opened = await this.options.host.startSession({
          workspaceRoot,
          permissionWorkspaceRoot: this.options.permissionRootFor?.(workspaceRoot),
          ...(this.options.approvalMode ? { approvalMode: this.options.approvalMode } : {}),
          ...(this.options.modelId ? { modelId: this.options.modelId } : {}),
          ...(this.options.effort ? { effort: this.options.effort } : {}),
        });
        const session: SessionUpdates = {
          textItems: new Map(),
          toolItems: new Set(),
          config: { modelId: this.options.modelId, effort: this.options.effort, mode: "build", ...opened.agentConfig },
          approvalMode: this.options.approvalMode ?? "promptUnmatched",
        };
        this.sessions.set(opened.sessionId, session);
        return { sessionId: opened.sessionId, configOptions: await this.configOptions(session) };
      }
      case "session/list":
        return this.listSessions(params);
      case "session/load": {
        const session = await this.loadSession(params);
        return { configOptions: await this.configOptions(session) };
      }
      case "session/set_config_option": {
        const session = await this.setConfigOption(params);
        return { configOptions: await this.configOptions(session) };
      }
      case "session/prompt": {
        const sessionId = text(params.sessionId);
        if (!this.sessions.has(sessionId)) throw new Error(`Unknown session: ${sessionId}`);
        const blocks = Array.isArray(params.prompt) ? params.prompt : [];
        const promptText = blocks
          .map((block) => record(block))
          .filter((block) => block.type === "text" && typeof block.text === "string")
          .map((block) => text(block.text))
          .join("\n");
        if (!promptText.trim()) throw new Error("The prompt has no text.");
        if (this.prompts.has(sessionId)) throw new Error("A prompt is already running in that session.");
        const stopReason = await new Promise<string>((resolve) => {
          this.prompts.set(sessionId, resolve);
          void Promise.resolve(this.options.host.sendTurn({ sessionId, text: promptText })).catch((error: unknown) => {
            this.notify(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Could not start the turn: ${error instanceof Error ? error.message : String(error)}` } });
            this.finishPrompt(sessionId, "refusal");
          });
        });
        return { stopReason };
      }
      case "session/cancel": {
        const sessionId = text(params.sessionId);
        void Promise.resolve(this.options.host.cancelTurn({ sessionId })).catch(() => undefined);
        this.finishPrompt(sessionId, "cancelled");
        return {};
      }
      case "session/close": {
        const sessionId = text(params.sessionId);
        await this.options.host.closeSession({ sessionId });
        this.sessions.delete(sessionId);
        return {};
      }
      case "shutdown":
        this.shutdown();
        return {};
      default:
        throw new Error(`unsupported ${method}`);
    }
  }

  /** Guarded editor cwd: the same refusal the terminal CLI applies before any session opens. */
  private guardedCwd(params: Record<string, unknown>): string {
    const workspaceRoot = text(params.cwd);
    if (!workspaceRoot) throw new Error("A workspace path is required.");
    const problem = this.options.validateWorkspace?.(workspaceRoot);
    if (problem) throw new Error(problem);
    return workspaceRoot;
  }

  private async listSessions(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const workspaceRoot = this.guardedCwd(params);
    const { sessions } = await this.options.host.listSessions(workspaceRoot);
    const indexed = sessions.findIndex((row) => row.sessionId === text(params.cursor));
    const page = indexed >= 0 ? sessions.slice(indexed + 1, indexed + 1 + LIST_PAGE_SIZE) : sessions.slice(0, LIST_PAGE_SIZE);
    const last = page[page.length - 1];
    return {
      sessions: page.map((row) => ({
        sessionId: row.sessionId,
        cwd: row.workspaceRoot ?? workspaceRoot,
        title: text(row.title) || text(row.name) || undefined,
        updatedAt: text(row.updatedAt) || undefined,
        ...(row.status === "running" ? { _meta: { glitter: { status: "running" } } } : {}),
      })),
      ...(last && page.length === LIST_PAGE_SIZE && indexed + 1 + LIST_PAGE_SIZE < sessions.length ? { nextCursor: last.sessionId } : {}),
    };
  }

  private async loadSession(params: Record<string, unknown>): Promise<SessionUpdates> {
    const sessionId = text(params.sessionId);
    if (!sessionId) throw new Error("A session id is required.");
    const workspaceRoot = this.guardedCwd(params);
    const existing = this.sessions.get(sessionId);
    // Claim the slot before resuming so the host's bounded replay (emitted
    // synchronously through onHostEvent) reaches this editor, and so a second
    // load of the same thread is refused instead of double-replayed.
    const session: SessionUpdates = existing ?? {
      textItems: new Map(),
      toolItems: new Set(),
      config: {},
      approvalMode: this.options.approvalMode ?? "promptUnmatched",
    };
    if (!existing) this.sessions.set(sessionId, session);
    session.replaying = true;
    try {
      const resumed = await this.options.host.resumeSession({
        sessionId,
        workspaceRoot,
        permissionWorkspaceRoot: this.options.permissionRootFor?.(workspaceRoot),
        ...(this.options.approvalMode ? { approvalMode: this.options.approvalMode } : {}),
        historyLimit: LOAD_HISTORY_LIMIT,
      });
      session.config = resumed.agentConfig ?? session.config;
      return session;
    } catch (error) {
      if (!existing) this.sessions.delete(sessionId);
      throw error;
    } finally {
      session.replaying = false;
    }
  }

  private async setConfigOption(params: Record<string, unknown>): Promise<SessionUpdates> {
    const sessionId = text(params.sessionId);
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Unknown session: ${sessionId}`);
    const configId = text(params.configId) || text(record(params).configId);
    const value = text(params.value);
    if (!configId) throw new Error("A config option id is required.");
    if (configId === "permission") throw new Error("Permission mode is set when Glitter starts and cannot be changed from the editor.");
    if (!value) throw new Error("A config option value is required.");
    if (configId === "model") {
      const updated = await this.options.host.setModel({ sessionId, modelId: value });
      if (updated.agentConfig) session.config = updated.agentConfig;
      else session.config = { ...session.config, modelId: value };
    } else if (configId === "effort" || configId === "mode") {
      const updated = await this.options.host.setOption({ sessionId, option: configId, value });
      if (updated.agentConfig) session.config = updated.agentConfig;
      else session.config = { ...session.config, [configId]: value };
    } else {
      throw new Error(`Unknown config option: ${configId}`);
    }
    return session;
  }

  /** The complete ACP config state for one session: model, effort, mode, and the read-only permission report. */
  private async configOptions(session: SessionUpdates): Promise<Array<Record<string, unknown>>> {
    const options: Array<Record<string, unknown>> = [];
    const orchestrator = session.config.orchestrator;
    if (!orchestrator) {
      const { models } = await this.options.host.listModels();
      const current = text(session.config.modelId);
      const rows = models.filter((model) => typeof model.modelId === "string" && model.modelId);
      const present = rows.some((model) => model.modelId === current);
      const modelOptions = rows.map((model) => ({ value: model.modelId, name: text(model.name) || model.modelId }));
      if (current && !present) modelOptions.unshift({ value: current, name: current });
      if (modelOptions.length) {
        options.push({ id: "model", category: "model", type: "select", currentValue: current || modelOptions[0].value, options: modelOptions });
        const active = rows.find((model) => model.modelId === current);
        const tiers = active?.efforts?.length ? active.efforts.filter((tier) => ACP_TIERS.includes(tier)) : ACP_TIERS;
        if (tiers.length > 1) {
          const effort = text(session.config.effort) || "medium";
          options.push({
            id: "effort",
            category: "thought_level",
            type: "select",
            currentValue: tiers.includes(effort) ? effort : tiers[Math.min(3, tiers.length - 1)],
            options: tiers.map((tier) => ({ value: tier, name: tier[0].toUpperCase() + tier.slice(1) })),
          });
        }
      } else if (current) {
        options.push({ id: "model", category: "model", type: "select", currentValue: current, options: [{ value: current, name: current }] });
      }
    }
    const modes = session.config.modes?.length ? session.config.modes : ACP_MODES;
    options.push({
      id: "mode",
      category: "mode",
      type: "select",
      currentValue: text(session.config.mode) === "plan" ? "plan" : "build",
      options: modes.map((mode) => ({ value: mode.value, name: text(mode.name) || mode.value })),
    });
    // Reported, never settable from an editor: approval policy is bound when the
    // ACP process launches, so an editor cannot widen it past that bound.
    options.push({
      id: "permission",
      category: "mode",
      type: "select",
      currentValue: session.approvalMode,
      options: [{ value: session.approvalMode, name: `Permission: ${session.approvalMode} (set at launch)` }],
    });
    return options;
  }

  private async requestPermission(body: Record<string, unknown>): Promise<void> {
    if (this.finished) return;
    const approvalId = text(body.approvalId);
    const sessionId = text(body.sessionId);
    const choices = (Array.isArray(body.availableChoices) ? body.availableChoices : [])
      .map((choice) => record(choice))
      .filter((choice): choice is ApprovalChoice => typeof choice.choiceId === "string" && typeof choice.label === "string");
    const options = choices.map((choice) => ({
      optionId: choice.choiceId,
      name: choice.label,
      kind: choice.decision === "denied" ? "reject_once" : choice.scope === "session" ? "allow_always" : "allow_once",
    }));
    if (!options.length) return this.settlePermission(approvalId, "deny");
    const id = this.nextId++;
    const request = {
      id,
      method: "session/request_permission",
      params: {
        sessionId,
        toolCall: {
          // Delegated approvals can surface without a visible transcript item.
          toolCallId: text(body.itemId) || approvalId,
          title: text(body.toolName) || "Tool",
          kind: toolKind(text(body.toolName)),
          status: "pending",
          rawInput: rawInput(body.rawArgs),
        },
        options,
      },
    };
    const decision = new Promise<string | null>((resolve) => {
      this.permissions.set(id, { approvalId, optionIds: new Set(options.map(({ optionId }) => optionId)), resolve });
    });
    try {
      this.send(request);
    } catch {
      this.permissions.delete(id);
      return this.settlePermission(approvalId, "deny");
    }
    const choiceId = await decision;
    // Retraction can win even after the reply was read, before it reaches Harness.
    if (!this.permissions.delete(id) || choiceId === null) return;
    await this.settlePermission(approvalId, choiceId);
  }

  private async settlePermission(approvalId: string, choiceId: string): Promise<void> {
    try {
      await this.options.host.decideApproval({ approvalId, choiceId });
    } catch {
      // Harness may already have settled or expired the approval. Never retry it.
    }
  }

  private onReply(message: Message): void {
    const pending = message.id !== undefined ? this.permissions.get(message.id) : undefined;
    if (!pending) return;
    const outcome = record(message.result?.outcome);
    const optionId = outcome.optionId;
    const selected = message.jsonrpc === "2.0" && message.method === undefined && message.error === undefined
      && outcome.outcome === "selected" && typeof optionId === "string" && pending.optionIds.has(optionId);
    // An invalid answer settles the wait, but cannot authorize the tool.
    pending.resolve(selected ? optionId : "deny");
  }

  private retract(approvalId: string): void {
    if (!approvalId) return;
    for (const [id, pending] of this.permissions) {
      if (pending.approvalId !== approvalId) continue;
      this.permissions.delete(id);
      pending.resolve(null);
    }
  }

  private finishPrompt(sessionId: string, reason: string): void {
    const resolve = this.prompts.get(sessionId);
    if (!resolve) return;
    this.prompts.delete(sessionId);
    resolve(reason);
  }

  private send(message: Record<string, unknown>): void {
    if (this.finished) return;
    (this.options.output ?? process.stdout).write(encodeFrame({ jsonrpc: "2.0", ...message }));
  }

  private reply(id: number | string, result: Record<string, unknown>): void {
    this.send({ id, result });
  }

  private fail(id: number | string | null, message: string, code = -32603): void {
    this.send({ ...(id === null ? {} : { id }), error: { code: id === null ? -32700 : code, message } });
  }

  private notify(sessionId: string, update: Record<string, unknown>): void {
    this.send({ method: "session/update", params: { sessionId, update } });
  }

  private shutdown(): void {
    if (this.finished) return;
    this.finished = true;
    this.sessions.clear();
    for (const resolve of this.prompts.values()) resolve("cancelled");
    this.prompts.clear();
    for (const pending of this.permissions.values()) pending.resolve(null);
    this.permissions.clear();
    this.done?.();
  }
}
