// Delegated child sessions: one child, read-only parallel explorers, and inspecting their transcripts.
import { randomUUID } from "node:crypto";
import { splitModelId } from "./providers.js";
import { type TurnContext } from "./registry.js";
import { DELEGATE_LEAF_PROFILE, DELEGATE_PROFILE, DELEGATE_READONLY_PROFILE, MAX_DELEGATED_STEPS, MAX_DELEGATION_DEPTH, MAX_PARALLEL_TASKS, type DelegationRequest, type DelegationResult, type ParallelDelegationResult, type ParallelTask } from "./delegation.js";
import { type DelegationPolicy, type SessionMeta } from "./store.js";
import { BUILTIN_EXTENSION } from "./tools.js";
import { discoverAgents, type AgentDefinition } from "./agents.js";
export type { DiagnosticRule, DiagnosticsSettings, OutputStyle, UserHook } from "../settings-policy.js";
import { interruptedOutput, type ChatMessage, type ToolCall } from "./wire.js";

import {
  type Live,
} from "./host-shared.js";
import type { TurnKernel } from "./turn-kernel.js";

export class DelegationRunner {
  constructor(private readonly host: TurnKernel) {}

  canDelegate(context: TurnContext): boolean {
    const policy = this.host.sessions.get(context.sessionId)?.meta.delegation;
    return policy?.profile !== DELEGATE_READONLY_PROFILE && Math.max(context.delegationDepth ?? 0, policy?.depth ?? 0) < MAX_DELEGATION_DEPTH;
  }

  /**
   * Custom agent definitions for the parent (D4.17): the workspace's own only
   * when it is trusted, plus agents imported from installed plugins.
   */
  listAgents(context: TurnContext): AgentDefinition[] {
    const live = this.host.sessions.get(context.sessionId);
    if (!live) return [];
    return discoverAgents(live.meta.workspaceRoot, this.host.workspaceTrusted(live), this.host.homeDir);
  }

  /**
   * Resolve a requested custom profile against the parent's effective tools.
   * The definition can only narrow: its tools are intersected with the
   * parent's (optional `?` markers and the depth rule for `task` included),
   * and its model never overrides an explicit request model.
   */
  resolveCustomProfile(parent: Live, depth: number, name: string): { definition: AgentDefinition; tools: string[]; profile: string } {
    const definitions = this.listAgents({ sessionId: parent.meta.sessionId, turnId: "", workspaceRoot: parent.meta.workspaceRoot, mode: parent.meta.mode === "plan" ? "plan" : "build", delegationDepth: parent.meta.delegation?.depth ?? 0, workspaceTrusted: this.host.workspaceTrusted(parent) });
    const definition = definitions.find((row) => row.name.toLowerCase() === name.trim().toLowerCase());
    if (!definition) throw new Error(`No custom agent named ${name} in this workspace. Available: ${definitions.map((row) => row.name).join(", ") || "none"}.`);
    const parentProfile = parent.meta.delegation?.profile ?? (depth >= MAX_DELEGATION_DEPTH ? DELEGATE_LEAF_PROFILE : DELEGATE_PROFILE);
    const parentTools = parent.meta.delegation?.tools ?? BUILTIN_EXTENSION.profiles?.[parentProfile] ?? BUILTIN_EXTENSION.profiles?.[DELEGATE_PROFILE] ?? [];
    const wanted = definition.tools && definition.tools.length ? definition.tools.map((tool) => tool.replace(/\?$/, "")) : parentTools.map((tool) => tool.replace(/\?$/, ""));
    const tools = parentTools.map((tool) => tool.replace(/\?$/, "")).filter((tool) => wanted.includes(tool) && (tool !== "task" || depth < MAX_DELEGATION_DEPTH));
    return { definition, tools, profile: `custom:${definition.name}` };
  }

  async runDelegate(context: TurnContext, request: DelegationRequest, signal?: AbortSignal, profileOverride?: string): Promise<DelegationResult> {
    const parent = this.host.requireLive(context.sessionId);
    if (!this.canDelegate(context)) throw new Error("This agent cannot delegate any further.");
    if (request.model && !splitModelId(request.model).providerId) throw new Error("Pick a model from the list.");
    if (signal?.aborted) throw new Error("The user stopped this turn.");
    const liveChildren = new Set([...this.host.delegating.keys(), ...[...this.host.sessions.values()].filter((live) => live.meta.delegation).map((live) => live.meta.sessionId)]);
    if (liveChildren.size >= (this.host.limits.maxParallelChildren ?? 4)) throw new Error("Not started: the delegated child limit was reached. Retry after another child finishes.");
    const depth = Math.max(context.delegationDepth ?? 0, parent.meta.delegation?.depth ?? 0) + 1;
    const custom = !profileOverride && request.profile ? this.resolveCustomProfile(parent, depth, request.profile) : undefined;
    const profile = profileOverride ?? custom?.profile ?? (depth >= MAX_DELEGATION_DEPTH ? DELEGATE_LEAF_PROFILE : DELEGATE_PROFILE);
    const planMode = parent.meta.mode === "plan";
    const now = new Date().toISOString();
    const childSessionId = `h-${randomUUID()}`;
    const controller = new AbortController();
    const parentSignal = signal ?? parent.controller?.signal;
    const abort = () => controller.abort();
    if (parentSignal?.aborted) abort();
    else parentSignal?.addEventListener("abort", abort, { once: true });
    // Reserve before storage awaits, including children still being admitted in other threads.
    this.host.delegating.set(childSessionId, { parentId: parent.meta.sessionId, controller });
    const delegation: DelegationPolicy = { parentSessionId: parent.meta.sessionId, depth, profile, ...(custom ? { tools: custom.tools } : {}), approvalMode: parent.approvalMode, planMode };
    const modelId = request.model ?? custom?.definition.model ?? parent.activeModelId ?? parent.meta.modelId;
    const meta: SessionMeta = {
      sessionId: childSessionId,
      workspaceRoot: parent.meta.workspaceRoot,
      title: request.description,
      createdAt: now,
      updatedAt: now,
      ...(modelId ? { modelId } : {}),
      ...(parent.meta.effort ? { effort: parent.meta.effort } : {}),
      mode: planMode ? "plan" : "build",
      delegation,
    };
    const itemId = this.host.itemId(parent, "subagent");
    const started = Date.now();
    const base = { itemId, kind: "subagent", role: "delegate", objective: request.description, childSessionId, readOnly: true, turnId: parent.turnId };
    let announced = false;
    try {
      await this.host.store.acquire(childSessionId);
      await this.host.store.create(meta);
      await this.host.store.append(childSessionId, [{ type: "delegation", delegation }]);
      const child = this.host.track(meta, [], delegation.approvalMode);
      child.muted = true;
      const turnId = this.host.mintTurnId();
      this.host.emitItem(parent, { ...base, status: "inProgress", controlStatus: "running" }, true);
      announced = true;
      const taskText = custom ? `${custom.definition.prompt}\n\n---\n\n${request.prompt}` : request.prompt;
      const user: ChatMessage = { role: "user", content: this.host.userContent(taskText) };
      child.messages.push(user);
      child.turnId = turnId;
      await this.host.store.append(childSessionId, [{ type: "message", message: user }, { type: "checkpoint", checkpoint: { kind: "turn", turnId, state: "open" } }]);
      this.host.emitItem(child, { itemId: `${childSessionId}:${turnId}:user`, kind: "userMessage", status: "completed", text: request.prompt, turnId }, true);
      child.prompting = true;
      const stepCap = this.host.limits.maxSubagentSteps ?? MAX_DELEGATED_STEPS;
      const work = this.host.runTurn(child, turnId, { stepCap, signal: controller.signal });
      child.work = work;
      const run = await work;
      const params = run.outcome.params as { terminal?: string; error?: { message?: string } } | undefined;
      const failed = run.outcome.kind === "failed";
      const stopped = !failed && params?.terminal === "cancelled";
      const error = params?.error?.message ?? "The delegated task failed.";
      const reason = stopped ? "The user stopped this turn." : failed ? error : run.capped ? `The delegated task reached its step limit after ${stepCap} steps without finishing.` : "";
      const reply = [reason, run.text].filter(Boolean).join("\n\n");
      const text = reply.length > 30_000 ? `${reply.slice(0, 29_980)}\n… [truncated]` : reply;
      const { items: childItems } = await this.host.store.read(childSessionId).catch(() => ({ items: [] as Array<Record<string, unknown>> }));
      const { artifactRefs, evidenceRefs } = this.childReferences(childItems);
      this.host.emitItem(parent, {
        ...base,
        status: stopped ? "cancelled" : failed ? "failed" : "completed",
        controlStatus: failed || stopped ? "failed" : "resultReady",
        durationMs: Date.now() - started,
        ...(failed || stopped
          ? { failureReason: reason }
          : { result: { summary: request.description, text, capped: run.capped, artifactRefs, evidenceRefs } }),
      }, true);
      return { childSessionId, text, failed: failed || stopped, stopped, capped: run.capped, artifactRefs, evidenceRefs };
    } catch (error) {
      if (!announced) throw error;
      const stopped = controller.signal.aborted;
      const text = stopped ? "The user stopped this turn." : error instanceof Error ? error.message : String(error);
      this.host.emitItem(parent, { ...base, status: stopped ? "cancelled" : "failed", controlStatus: "failed", durationMs: Date.now() - started, failureReason: text }, true);
      return { childSessionId, text, failed: true, stopped };
    } finally {
      parentSignal?.removeEventListener("abort", abort);
      this.host.sessions.delete(childSessionId);
      this.host.shellStates.delete(childSessionId);
      try { await this.host.store.release(childSessionId); }
      finally { this.host.delegating.delete(childSessionId); }
    }
  }

  childReferences(items: ReadonlyArray<Record<string, unknown>>): { artifactRefs: string[]; evidenceRefs: string[] } {
    const artifacts = new Set<string>();
    const evidence = new Set<string>();
    const addArtifact = (ref?: string) => {
      const clean = ref?.trim();
      if (clean && artifacts.size < 20) artifacts.add(clean);
    };
    const addEvidence = (ref?: string) => {
      const clean = ref?.trim();
      if (clean && evidence.size < 20) evidence.add(clean);
    };
    for (const item of items) {
      if (item.kind !== "toolCall" || (item.status !== "completed" && item.status !== "failed")) continue;
      const pres = item.presentation && typeof item.presentation === "object" && !Array.isArray(item.presentation) ? item.presentation as Record<string, unknown> : undefined;
      if (!pres) continue;
      if (typeof pres.artifactPath === "string") addArtifact(pres.artifactPath);
      if (pres.kind === "diff" && typeof pres.path === "string" && item.status === "completed") addArtifact(pres.path);
      else if ((pres.kind === "read" || pres.kind === "list" || pres.kind === "grep" || pres.kind === "semantic" || pres.kind === "web") && typeof pres.path === "string" && item.status === "completed") addEvidence(pres.path);
      else if (pres.kind === "terminal" && typeof pres.command === "string") {
        const exit = typeof pres.exitCode === "number" ? pres.exitCode : item.status === "completed" ? 0 : 1;
        addEvidence(`${pres.command.replace(/\s+/g, " ").slice(0, 120)} (exit ${exit})`);
      }
    }
    return { artifactRefs: [...artifacts], evidenceRefs: [...evidence] };
  }

  async delegate(context: TurnContext, request: DelegationRequest, signal?: AbortSignal): Promise<DelegationResult> {
    return this.runDelegate(context, request, signal);
  }

  async inspectChild(context: TurnContext, childSessionId: string): Promise<string> {
    const { session, history } = await this.readChildSession({ sessionId: context.sessionId, childSessionId });
    const items = history.items;
    const { artifactRefs, evidenceRefs } = this.childReferences(items);
    const lines: string[] = [
      `Child session: ${session.sessionId}`,
      ...(session.title ? [`Objective: ${session.title}`] : []),
      ...(artifactRefs.length ? [`Artifacts: ${artifactRefs.join(", ")}`] : []),
      ...(evidenceRefs.length ? [`Evidence: ${evidenceRefs.join(", ")}`] : []),
    ];
    const entries: string[] = [];
    for (const item of items) {
      if (item.kind === "userMessage" && typeof item.text === "string" && item.text.trim()) {
        entries.push(`[Prompt] ${item.text.trim().slice(0, 1_000)}`);
      } else if (item.kind === "toolCall") {
        const tool = typeof item.tool === "string" ? item.tool : "tool";
        const status = typeof item.status === "string" ? item.status : "completed";
        const pres = item.presentation && typeof item.presentation === "object" && !Array.isArray(item.presentation) ? item.presentation as Record<string, unknown> : undefined;
        const target = typeof pres?.path === "string" ? pres.path : typeof pres?.command === "string" ? pres.command.replace(/\s+/g, " ").slice(0, 120) : "";
        const snippet = typeof item.visibleOutput === "string" ? item.visibleOutput.trim().replace(/\s+/g, " ").slice(0, 400) : "";
        entries.push(`[Tool ${tool}${target ? ` · ${target}` : ""} · ${status}]${snippet ? ` ${snippet}` : ""}`);
      } else if (item.kind === "agentMessage" && typeof item.text === "string" && item.text.trim()) {
        entries.push(`[Reply] ${item.text.trim().slice(0, 2_000)}`);
      }
    }
    lines.push(entries.length ? `Transcript (${entries.length} item${entries.length === 1 ? "" : "s"}):\n${entries.join("\n")}` : "Transcript: no recorded items.");
    return lines.join("\n\n");
  }

  canParallelExplore(context: TurnContext): boolean {
    return this.canDelegate(context) && (context.delegationDepth ?? 0) === 0 && !this.host.sessions.get(context.sessionId)?.meta.delegation;
  }

  async delegateParallel(context: TurnContext, tasks: ParallelTask[], signal?: AbortSignal): Promise<ParallelDelegationResult[]> {
    if (!this.canParallelExplore(context)) throw new Error("This agent cannot start parallel exploration.");
    if (signal?.aborted) throw new Error("The user stopped this turn.");
    if (!tasks.length || tasks.length > MAX_PARALLEL_TASKS) throw new Error(`Provide between 1 and at most ${MAX_PARALLEL_TASKS} investigations.`);
    return Promise.all(tasks.map(async (task): Promise<ParallelDelegationResult> => {
      try {
        return { description: task.description, ...await this.runDelegate(context, task, signal, DELEGATE_READONLY_PROFILE) };
      } catch (error) {
        return { description: task.description, text: error instanceof Error ? error.message : String(error), failed: true, ...(signal?.aborted ? { stopped: true } : {}) };
      }
    }));
  }

  /**
   * Fillers for calls a crash left unanswered. A started delegated task points
   * at the child that already exists and reconciles that child in place.
   * Resuming the parent does not create another child, and the child's own
   * permission mode is the one used, never the mode the caller passed.
   */
  async interruptedResults(sessionId: string, calls: ToolCall[], items: Array<Record<string, unknown>>): Promise<Array<{ id: string; name: string; output: string; isError: true }>> {
    const childIds = items.flatMap((item) => item.kind === "subagent" && typeof item.childSessionId === "string" && item.status !== "completed" ? [item.childSessionId] : []);
    const used = new Set<string>();
    const results = [];
    for (const call of calls) {
      let output = interruptedOutput(call);
      if (call.name === "task" && call.started) {
        const childId = childIds.find((id) => !used.has(id));
        if (childId) {
          used.add(childId);
          const child = await this.host.store.meta(childId);
          if (child?.delegation?.parentSessionId === sessionId) {
            if (!this.host.sessions.has(childId)) await this.host.resumeSession({ sessionId: childId, workspaceRoot: child.workspaceRoot, approvalMode: child.delegation.approvalMode });
            output = `The delegated task was interrupted. Its child session is ${childId}. Its outcome is unknown. Do not start another child for this task. Read that child session with task({ child_session_id: "${childId}" }) before deciding whether any work remains.`;
          }
        }
      }
      results.push({ id: call.id, name: call.name, output, isError: true as const });
    }
    return results;
  }

  /** A delegated child's transcript, read through the parent's session binding. */
  async readChildSession(options: { sessionId: string; childSessionId: string; excludeItems?: boolean }) {
    const child = await this.host.store.meta(options.childSessionId);
    if (!child?.delegation || child.delegation.parentSessionId !== options.sessionId) throw new Error("That session is not a delegated child of this thread.");
    const { items } = await this.host.store.read(options.childSessionId);
    return {
      session: { sessionId: child.sessionId, workspaceRoot: child.workspaceRoot, modelId: child.modelId ?? null, title: child.title },
      history: { items: options.excludeItems ? [] : items },
    };
  }

  // ─── Turns ────────────────────────────────────────────────────────────────
}
