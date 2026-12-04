import type { Readable, Writable } from "node:stream";
import { encodeFrame, LineFrames } from "../framing.js";

/**
 * The ACP surface of the built-in agent. One newline-delimited JSON-RPC stream
 * over stdio, speaking ACP v1 to an editor such as Zed. This is another trusted
 * host process like the `glitter` CLI: it reads the same Keychain credentials,
 * runs the same HarnessHost and never touches the desktop bridge.
 */
export type AcpHost = {
  startSession(options: { workspaceRoot: string; permissionWorkspaceRoot?: string; approvalMode?: string; modelId?: string; effort?: string }): Promise<{ sessionId: string }>;
  sendTurn(options: { sessionId: string; text: string }): Promise<unknown>;
  cancelTurn(options: { sessionId: string }): Promise<unknown>;
  decideApproval(options: { approvalId: string; choiceId: string }): unknown;
  closeSession(options: { sessionId: string }): Promise<unknown>;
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
};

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
  if (/^(write_file|edit_file|multi_edit)$/.test(tool)) return "edit";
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
          agentCapabilities: { loadSession: false, promptCapabilities: { image: false }, sessionCapabilities: { close: {} } },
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
        this.sessions.set(opened.sessionId, { textItems: new Map(), toolItems: new Set() });
        // Glitter's model and approval mode are chosen in Settings; no editor-side config options.
        return { sessionId: opened.sessionId, configOptions: [] };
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
