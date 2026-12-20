// Model calls: the streamed thread call with retries, fallbacks and partial streams, auxiliary chats, and the per-model notices.
import { randomUUID } from "node:crypto";
import {
  UNKNOWN_CONTEXT_WINDOW,
  budgetWindow,
  contextBudget,
  estimateRequestTokens,
  fingerprintRequestPrefix,
  fitHistory,
  fitRequest,
} from "./context.js";
import { SENDS_NONE, effortTiers, splitModelId, type ResolvedProvider } from "./providers.js";
export type { DiagnosticRule, DiagnosticsSettings, OutputStyle, UserHook } from "../settings-policy.js";
import { capabilityGaps, modelCapabilities } from "./capabilities.js";
import { CONTEXT_WINDOW, ProviderError, isTransientProviderError, parseContextLimit, requestOutputTokens, streamChat, type AssistantMessage, type ChatMessage, type ChatRequest, type StreamEvent, type SystemPrompt, type ToolSchema } from "./wire.js";
import { sanitizeHistory } from "./orchestrator/history.js";

import {
  RETRIES,
  RETRY_ELAPSED_MS,
  retryBudgetOpen,
  unfittableContextError,
  type CallRoute,
  type CallOptions,
  type PartialStreams,
  type Live,
  SESSION_MODEL_NOTICE_LIMIT,
} from "./host-shared.js";
import type { TurnKernel } from "./turn-kernel.js";

export class ModelCaller {
  constructor(private readonly host: TurnKernel) {}

  /** Fit off-thread calls without starting a session or fetching a model catalog. */
  async *streamAuxiliaryChat(request: ChatRequest): AsyncGenerator<StreamEvent> {
    request.signal?.throwIfAborted();
    await this.host.models.library();
    request.signal?.throwIfAborted();
    const { model } = splitModelId(request.modelId);
    const listed = this.host.models.withLibrary(this.host.models.cachedModels, request.modelId);
    const window = this.host.models.windowFor(request.provider.id, model, listed?.contextLimit);
    const listedOutput = this.host.models.outputLimitFor(request.modelId) ?? request.listedOutput;
    const requestedOutput = request.outputTokens == null ? listedOutput : Math.min(request.outputTokens, listedOutput ?? Infinity);
    const outputTokens = requestOutputTokens({ providerId: request.provider.id, model, wire: request.provider.wire, listedOutput: requestedOutput, window });
    const fitted = fitRequest({ system: request.system, messages: request.messages, tools: request.tools, inputBudget: contextBudget(budgetWindow(window), outputTokens).input, offTranscript: true });
    if (fitted.outcome === "unfittable") throw new ProviderError(window == null
      ? `The request exceeds the provisional ${UNKNOWN_CONTEXT_WINDOW.toLocaleString("en-US")}-token budget used while this model's context window is unknown. Set its context window in Settings → Models if known, lower its max output tokens, or choose another model.`
      : "The model's context window cannot fit this request and its output allowance. Choose a model with a larger context window or lower its max output tokens.", undefined, "CONTEXT_WINDOW_EXCEEDED");
    let observed = false;
    try {
      for await (const event of streamChat({ ...request, messages: fitted.messages, listedOutput, outputTokens })) {
        observed = true;
        yield event;
      }
    } catch (error) {
      if (request.signal?.aborted) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      const overflow = error instanceof ProviderError && (error.code === "CONTEXT_WINDOW_EXCEEDED" || (error.status === 400 && CONTEXT_WINDOW.test(detail)));
      if (!overflow) throw error;
      const stated = parseContextLimit(detail);
      if (stated != null) this.host.models.rememberWindow(`${request.provider.id}/${model}`, stated);
      // A streamed event may already have been shown or accounted for; never
      // replay it. A rejected request gets only one genuinely smaller retry.
      if (observed) throw error;
      const fixed = estimateRequestTokens({ system: request.system, messages: [], tools: request.tools });
      const nextOutput = stated != null ? Math.min(outputTokens, requestOutputTokens({ providerId: request.provider.id, model, wire: request.provider.wire, listedOutput: requestedOutput, window: stated })) : outputTokens;
      let nextBudget: number;
      if (stated != null && window == null) nextBudget = contextBudget(stated, nextOutput).input;
      else if (window != null) {
        nextBudget = fixed + Math.floor((contextBudget(window, outputTokens).input - fixed) / 2);
        if (stated != null) nextBudget = Math.min(nextBudget, contextBudget(stated, nextOutput).input);
      } else {
        const current = estimateRequestTokens({ system: request.system, messages: fitted.messages, tools: request.tools });
        nextBudget = fixed + Math.floor(Math.max(0, current - fixed) / 2);
      }
      const retry = fitRequest({ system: request.system, messages: fitted.messages, tools: request.tools, inputBudget: nextBudget, fixedTokens: fixed, force: true, offTranscript: true });
      if (retry.outcome !== "fitted") throw error;
      const previousSize = estimateRequestTokens({ system: request.system, messages: fitted.messages, tools: request.tools }) + outputTokens;
      if (retry.tokens + nextOutput >= previousSize) throw error;
      request.signal?.throwIfAborted();
      yield* streamChat({ ...request, messages: retry.messages, listedOutput, outputTokens: nextOutput });
    }
  }

  /** One model call, streamed into reasoning and message items, with retries for transient failures. */
  async callModel(live: Live, provider: ResolvedProvider, modelId: string, model: string, system: SystemPrompt, tools: readonly ToolSchema[], signal: AbortSignal, window: number | null, listedReasoning?: boolean, listedEfforts?: readonly string[], listedImages?: boolean | null, route?: CallRoute, options: CallOptions = {}): Promise<{ message: AssistantMessage; stopReason: string; effort?: string }> {
    const partials: PartialStreams = { kept: {}, parked: new Map() };
    try {
      const result = await this.attemptModelCalls(live, provider, modelId, model, system, tools, signal, window, listedReasoning, listedEfforts, listedImages, route, { ...options, partials });
      // A retry that streamed no reasoning leaves the first attempt's thinking with nothing to replace it: blank it rather than show a stale copy.
      this.settlePartials(live, partials, "completed");
      return result;
    } catch (error) {
      this.settlePartials(live, partials, signal.aborted ? "cancelled" : "failed", error);
      throw error;
    }
  }

  /** Close the items a failed attempt left open, as the truth: replaced by a retry, cut off, or stopped. */
  settlePartials(live: Live, partials: PartialStreams, outcome: "completed" | "failed" | "cancelled", error?: unknown) {
    for (const [itemId, part] of partials.parked) {
      const reason = `The reply was cut off: ${error instanceof Error ? error.message : String(error ?? "the stream ended early")}`;
      this.host.emitItem(live, {
        itemId,
        kind: part.kind === "text" ? "agentMessage" : "reasoning",
        status: outcome,
        text: outcome === "completed" ? "" : part.text,
        turnId: part.turnId,
        ...(outcome === "failed" ? { failureReason: reason } : {}),
      }, true);
    }
    partials.parked.clear();
    partials.kept = {};
  }

  async attemptModelCalls(live: Live, provider: ResolvedProvider, modelId: string, model: string, system: SystemPrompt, tools: readonly ToolSchema[], signal: AbortSignal, window: number | null, listedReasoning?: boolean, listedEfforts?: readonly string[], listedImages?: boolean | null, route?: CallRoute, options: CallOptions = {}): Promise<{ message: AssistantMessage; stopReason: string; effort?: string }> {
    const partials: PartialStreams = options.partials ?? { kept: {}, parked: new Map() };
    const serving = this.host.servingSystem(system, model, provider);
    let effort = route ? route.effort : live.meta.effort && (live.meta.effort !== "none" || SENDS_NONE.has(provider.id) || provider.wire === "anthropic") ? live.meta.effort : undefined;
    if (live.effortRejected?.has(modelId)) effort = undefined;
    const tiers = effortTiers(provider.id, model, provider.wire, listedReasoning, listedEfforts) as string[];
    if (effort && !tiers.includes(effort)) effort = undefined;
    // ZenMux fills an omitted effort with medium. Kimi K3 does not accept that, and its published default is max.
    if (!effort && tiers.length === 3 && tiers[0] === "low" && tiers[1] === "high" && tiers[2] === "max") effort = "max";
    this.noteCapabilities(live, modelId, model, provider.id, window, listedReasoning, listedEfforts, listedImages);
    if (tools.length) {
      const toolsKnown = modelCapabilities({ providerId: provider.id, model, wire: provider.wire, ...(listedReasoning !== undefined ? { listedReasoning } : {}), ...(listedEfforts ? { listedEfforts } : {}) }).tools.value;
      if (toolsKnown === false) throw new ProviderError(`${model} does not accept tools, so this turn was not sent.`, undefined, "MALFORMED_RESPONSE");
    }
    const startedAt = Date.now();
    const cap = this.host.limits.retryElapsedMs ?? RETRY_ELAPSED_MS;
    // A missing window uses a provisional budget without claiming it is the
    // provider's actual limit. A reported limit replaces it on the next call.
    const listedOutput = this.host.models.outputLimitFor(modelId);
    let outputTokens = requestOutputTokens({ providerId: provider.id, model, wire: provider.wire, listedOutput, window });
    let provisional = window == null;
    this.noteOutputCap(live, modelId, listedOutput, outputTokens, provisional);
    let budget = contextBudget(budgetWindow(window), outputTokens);
    // System prompt and tool schemas never change within a call, so their cost is measured once.
    const fixedTokens = estimateRequestTokens({ system: serving, messages: [], tools });
    if (fixedTokens >= budget.input) throw unfittableContextError(provisional);
    // One tighter refit after a reported overflow. A second rejection stands.
    let overflowRetried = false;
    const activeView = options.messages ? undefined : this.host.historyView(live, provider);
    // The request view, re-fitted per attempt: a retry after an overflow fits the already-trimmed
    // view again, so each attempt is strictly smaller than the one the provider rejected.
    let view: ChatMessage[] | undefined;
    for (let attempt = 1; ; attempt += 1) {
      const streams: { reasoning?: { itemId: string; text: string }; text?: { itemId: string; text: string } } = {};
      // This call's own counts. Cache fields stay put when a later event omits them.
      const spent = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      const attemptAt = Date.now();
      const close = () => {
        if (options.emitText === false) return;
        for (const kind of ["reasoning", "text"] as const) {
          const open = streams[kind];
          if (open) this.host.emitItem(live, { itemId: open.itemId, kind: kind === "text" ? "agentMessage" : "reasoning", status: "completed", text: open.text, turnId: live.turnId }, true);
        }
      };
      // Fit the request into the window before sending. Trimming is a request view:
      // the transcript keeps full output, and the model is told what was shortened.
      // `view` persists across attempts, so a retry after an overflow fits the
      // already-trimmed view again — each attempt strictly smaller than the last.
      // Thinking blocks carry the signature of the model that produced them, so
      // a routed turn strips any that came from another model before sending.
      view ??= sanitizeHistory(options.messages ?? activeView!.messages, modelId, live.meta.modelId);
      let fitted = fitRequest({
        system: serving,
        messages: view,
        tools,
        inputBudget: budget.input,
        fixedTokens,
        pinnedToolIds: activeView?.pinnedToolIds,
        carriedPinIndex: activeView?.carriedPinIndex,
      });
      if (fitted.outcome === "unfittable" && activeView && live.pinnedContext.length > 0) {
        fitted = fitRequest({
          system: serving,
          messages: view,
          tools,
          inputBudget: budget.input,
          fixedTokens,
          pinnedToolIds: activeView.pinnedToolIds,
          carriedPinIndex: activeView.carriedPinIndex,
          allowPinOverride: true,
        });
        if (fitted.outcome !== "unfittable" && fitted.pinsOverridden && !live.muted && !overflowRetried) {
          this.host.emit("agentNotice", {
            sessionId: live.meta.sessionId,
            level: "warning",
            message: "Some pinned context was shortened to fit the model's context window. Unpin items in Context X-Ray to restore headroom.",
          });
        }
      }
      if (fitted.outcome === "unfittable") throw unfittableContextError(provisional);
      view = fitted.messages;
      if (fitted.trimmed && !live.muted && !live.contextNotified) {
        live.contextNotified = true;
        this.host.emit("agentNotice", {
          sessionId: live.meta.sessionId,
          level: "info",
          message: `The thread's history was shortened to fit ${provisional ? "the provisional context budget" : "the model's context window"}; the full transcript keeps everything.`,
        });
      }
      try {
        for await (const event of streamChat({ provider, modelId, system: serving, messages: fitted.messages, tools, effort, listedReasoning, listedEfforts, listedImages, listedOutput, outputTokens, cacheKey: this.host.cacheKey(live), signal, timeouts: { idleMs: this.host.limits.idleMs, firstEventMs: this.host.limits.firstEventMs, headersMs: this.host.limits.headersMs }, fetchImpl: this.host.fetchImpl })) {
          if (event.type === "text" || event.type === "reasoning") {
            if (options.emitText === false) continue;
            const kind = event.type;
            // A reply that switches from thinking to text closes the thinking item first.
            if (kind === "text" && streams.reasoning && !streams.text) {
              const open = streams.reasoning;
              this.host.emitItem(live, { itemId: open.itemId, kind: "reasoning", status: "completed", text: open.text, turnId: live.turnId }, true);
              streams.reasoning = undefined;
            }
            const open = streams[kind];
            if (!open) {
              // After a failed attempt the new stream takes over the item the old one left, so the reply is not shown twice.
              const itemId = partials.kept[kind] ?? this.host.itemId(live, kind === "text" ? "agentMessage" : "reasoning");
              if (partials.kept[kind]) { partials.parked.delete(itemId); delete partials.kept[kind]; }
              streams[kind] = { itemId, text: event.delta };
              this.host.emitItem(live, { itemId, kind: kind === "text" ? "agentMessage" : "reasoning", status: "inProgress", text: event.delta, turnId: live.turnId });
            } else {
              open.text += event.delta;
              if (!live.muted) this.host.emit("delta", { sessionId: live.meta.sessionId, itemId: open.itemId, field: "text", delta: event.delta });
            }
          } else if (event.type === "usage") {
            if (event.inputTokens != null) spent.input = event.inputTokens;
            if (event.outputTokens != null) spent.output = event.outputTokens;
            if (event.cacheReadTokens != null) spent.cacheRead = event.cacheReadTokens;
            if (event.cacheWriteTokens != null) spent.cacheWrite = event.cacheWriteTokens;
            const reportedInput = event.inputTokens != null || event.cacheReadTokens != null || event.cacheWriteTokens != null;
            const window = this.host.models.windowFor(provider.id, model, (await this.host.models.listedFor(modelId))?.contextLimit);
            const surface = this.host.surface(live);
            if (reportedInput && window && !surface.muted && options.emitContext !== false) {
              this.host.emit("sessionFacts", {
                sessionId: surface.meta.sessionId,
                context: {
                  usedTokens: spent.input + spent.cacheRead + spent.cacheWrite,
                  windowTokens: window,
                  ...(spent.cacheRead ? { cacheReadTokens: spent.cacheRead } : {}),
                  ...(spent.cacheWrite ? { cacheWriteTokens: spent.cacheWrite } : {}),
                },
              });
            }
          } else if (event.type === "done") {
            close();
            this.host.accumulateUsage(live, spent);
            const reported = Boolean(spent.input || spent.output || spent.cacheRead || spent.cacheWrite);
            if (!live.muted || reported) this.host.emitCall(this.host.surface(live), {
              callId: randomUUID(),
              ...(route ? { routeId: route.routeId, role: route.role, stage: route.stage } : {}),
              at: attemptAt,
              providerId: provider.id,
              modelId,
              ...(effort ? { effort } : {}),
              inputTokens: spent.input + spent.cacheRead + spent.cacheWrite,
              cachedTokens: spent.cacheRead + spent.cacheWrite,
              cacheReadTokens: spent.cacheRead,
              cacheWriteTokens: spent.cacheWrite,
              outputTokens: spent.output,
              ...(event.stopReason ? { stopReason: event.stopReason } : {}),
              durationMs: Date.now() - attemptAt,
              // Only a retried call says so: the first attempt is the normal case.
              ...(attempt > 1 ? { attempt } : {}),
              toolCalls: event.message.toolCalls?.length ?? 0,
            });
            if (!options.messages) {
              const prefix = fingerprintRequestPrefix({ system: serving, tools, messages: fitted.messages, providerWire: provider.wire });
              live.cacheTrace.push({
                at: attemptAt,
                modelId,
                ...prefix,
                inputTokens: spent.input + spent.cacheRead + spent.cacheWrite,
                cacheReadTokens: spent.cacheRead,
                cacheWriteTokens: spent.cacheWrite,
              });
              if (live.cacheTrace.length > 12) live.cacheTrace.shift();
            }
            if (!route && !options.messages) {
              live.lastThreadCall = { modelId, system, tools, at: attemptAt, cached: spent.cacheRead + spent.cacheWrite > 0 };
            }
            // The model is part of the message so a later cross-model call can
            // tell which thinking blocks are safe to send back.
            return { message: { ...event.message, modelId }, stopReason: event.stopReason, ...(effort ? { effort } : {}) };
          }
        }
        throw new ProviderError(`${provider.name} ended the reply early.`);
      } catch (error) {
        // A failed attempt still cost the provider's tokens: bill whatever its stream reported,
        // so a flaky day does not silently under-record them. An attempt that reported nothing
        // adds nothing (accumulateUsage ignores all-zero spent).
        if (spent.input || spent.output || spent.cacheRead || spent.cacheWrite) {
          this.host.accumulateUsage(live, spent);
          this.host.emitCall(this.host.surface(live), {
            callId: randomUUID(),
            ...(route ? { routeId: route.routeId, role: route.role, stage: route.stage } : {}),
            at: attemptAt,
            providerId: provider.id,
            modelId,
            ...(effort ? { effort } : {}),
            inputTokens: spent.input + spent.cacheRead + spent.cacheWrite,
            cachedTokens: spent.cacheRead + spent.cacheWrite,
            cacheReadTokens: spent.cacheRead,
            cacheWriteTokens: spent.cacheWrite,
            outputTokens: spent.output,
            stopReason: "error",
            durationMs: Date.now() - attemptAt,
            ...(attempt > 1 ? { attempt } : {}),
            toolCalls: 0,
          });
        }
        // What streamed so far is held, not finished: a retry will write over it.
        for (const kind of ["reasoning", "text"] as const) {
          const open = streams[kind];
          if (!open || options.emitText === false) continue;
          partials.kept[kind] = open.itemId;
          partials.parked.set(open.itemId, { kind, text: open.text, turnId: live.turnId });
        }
        if (signal.aborted) throw error;
        const status = error instanceof ProviderError ? error.status : undefined;
        const message = error instanceof Error ? error.message : String(error);
        // A model that rejects the reasoning setting gets one retry without it.
        if (effort && status === 400 && /thinking|reasoning|effort|budget/i.test(message)) {
          effort = undefined;
          // Remembered for the session, so each later step does not fail first.
          this.host.rememberModelId(live.effortRejected ??= new Set(), modelId);
          if (!live.muted) this.host.emit("agentNotice", { sessionId: live.meta.sessionId, level: "info", message: `${model} does not accept that effort level; continuing without it.` });
          continue;
        }
        // An input overflow cannot be retried as-is. One retry refits the rejected view
        // and forces the next trim rung; a second rejection stands. The provider's own stated
        // limit is adopted as the window — it is what actually enforces — and a rejection that
        // states nothing is met with half the estimated messages.
        const overflow = error instanceof ProviderError && (error.code === "CONTEXT_WINDOW_EXCEEDED" || (error.status === 400 && CONTEXT_WINDOW.test(message)));
        if (overflow) {
          if (!overflowRetried) {
            // Refit the rejected view, never the larger original, and do not
            // increase the requested output after a provider rejects it.
            const stated = parseContextLimit(message);
            if (stated != null) {
              this.host.models.rememberWindow(`${provider.id}/${model}`, stated);
              provisional = false;
            }
            const previousOutput = outputTokens;
            let room: number;
            if (stated != null && window == null) {
              outputTokens = Math.min(outputTokens, requestOutputTokens({ providerId: provider.id, model, wire: provider.wire, listedOutput, window: stated }));
              budget = contextBudget(stated, outputTokens);
              room = budget.input - fixedTokens;
            } else {
              room = Math.floor((budget.input - fixedTokens) / 2);
              if (stated != null) {
                outputTokens = Math.min(outputTokens, requestOutputTokens({ providerId: provider.id, model, wire: provider.wire, listedOutput, window: stated }));
                room = Math.min(room, contextBudget(stated, outputTokens).input - fixedTokens);
              } else if (provisional) {
                const current = estimateRequestTokens({ system: serving, messages: view, tools }) - fixedTokens;
                room = Math.min(room, Math.floor(Math.max(1, current) / 2));
              }
            }
            if (room < 1) throw unfittableContextError(provisional);
            this.noteOutputCap(live, modelId, listedOutput, outputTokens, provisional);
            const tighter = fitHistory({
              messages: view,
              budget: room,
              force: true,
              pinnedToolIds: activeView?.pinnedToolIds,
              carriedPinIndex: activeView?.carriedPinIndex,
              allowPinOverride: true,
            });
            // A second provider call is useful only when the smaller request actually fits.
            if (tighter.outcome === "unfittable") throw unfittableContextError(provisional);
            const before = estimateRequestTokens({ system: serving, messages: view, tools }) + previousOutput;
            const after = estimateRequestTokens({ system: serving, messages: tighter.messages, tools }) + outputTokens;
            if (after >= before) throw error;
            overflowRetried = true;
            view = tighter.messages;
            budget = { input: fixedTokens + room, output: outputTokens };
            if (!live.muted) this.host.emit("agentNotice", { sessionId: live.meta.sessionId, level: "warning", message: `${message} ${tighter.trimmed ? "Shortening the thread's history further" : "Reducing the output limit"} and retrying.` });
            continue;
          }
          throw error;
        }
        const transient = error instanceof ProviderError ? isTransientProviderError(error) : true;
        const elapsed = Date.now() - startedAt;
        // A provider that names its own wait is honored up to the retry budget (the check below declines one that does not fit);
        // the doubling backoff, which nobody asked for, stays short.
        const wait = error instanceof ProviderError && error.retryAfterMs != null ? error.retryAfterMs : Math.min(20_000, 1500 * 2 ** (attempt - 1));
        if (transient && retryBudgetOpen(elapsed, attempt, cap) && elapsed + wait <= cap) {
          if (!live.muted) this.host.emit("agentNotice", { sessionId: live.meta.sessionId, level: "warning", message: `${message} Retrying in ${Math.round(wait / 1000)}s (attempt ${attempt + 1} of ${RETRIES + 1}).` });
          await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, wait);
            signal.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("cancelled")); }, { once: true });
          });
          continue;
        }
        throw error;
      }
    }
  }

  noteOutputCap(live: Live, modelId: string, listedOutput: number | null | undefined, outputTokens: number, provisional: boolean) {
    if (live.muted || listedOutput == null || outputTokens >= listedOutput || live.outputCapsNoted?.get(modelId) === outputTokens) return;
    const noted = live.outputCapsNoted ??= new Map();
    noted.delete(modelId);
    noted.set(modelId, outputTokens);
    while (noted.size > SESSION_MODEL_NOTICE_LIMIT) {
      const oldest = noted.keys().next().value;
      if (oldest === undefined) break;
      noted.delete(oldest);
    }
    this.host.emit("agentNotice", { sessionId: live.meta.sessionId, level: "info", message: `${modelId} is limited to ${outputTokens.toLocaleString("en-US")} output tokens per call to leave room in ${provisional ? "the provisional context budget" : "its context window"}.` });
  }

  /** Say once what this model cannot do. The model id does not change. */
  noteCapabilities(live: Live, modelId: string, model: string, providerId: string, window: number | null, listedReasoning?: boolean, listedEfforts?: readonly string[], listedImages?: boolean | null) {
    if (live.muted || live.capabilityNoted?.has(modelId)) return;
    this.host.rememberModelId(live.capabilityNoted ??= new Set(), modelId);
    const gaps = capabilityGaps(modelCapabilities({ providerId, model, listedContext: window, ...(listedReasoning !== undefined ? { listedReasoning } : {}), ...(listedEfforts ? { listedEfforts } : {}), ...(listedImages != null ? { listedImages } : {}) }));
    if (!gaps.length) return;
    const fallback = window == null ? ` A provisional ${UNKNOWN_CONTEXT_WINDOW.toLocaleString("en-US")}-token budget is used. Set the model's context window in Settings → Models if known.` : "";
    this.host.emit("agentNotice", { sessionId: live.meta.sessionId, level: "info", message: `${model} has ${gaps.join(", ")}. This turn still uses ${modelId}.${fallback}` });
  }
}
