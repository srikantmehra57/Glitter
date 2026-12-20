// Context inspection, pins and evictions, and compaction (whole thread or a span, in-thread or off-thread).
import { diagnostics as diagnosticRedactor } from "../redaction.js";
import { HARNESS_NAME } from "./identity.js";
import { missingProvider, type CatalogModel } from "./model-catalog.js";
import {
  MAX_CONTEXT_EVICTIONS,
  MAX_CONTEXT_PINS,
  MAX_EVICTION_ID_CHARS,
  MAX_TOTAL_PIN_CHARS,
  UNKNOWN_OUTPUT_TOKENS,
  budgetWindow,
  collectPinnableTargets,
  contextBudget,
  estimateRequestTokens,
  fitRequest,
  inspectContextRequest,
  type ContextInspection,
  type ContextPin,
} from "./context.js";
import { resolveProvider, splitModelId, type ResolvedProvider } from "./providers.js";
import { COMPACTION_RECORD_VERSION } from "./store.js";
import {
  CACHE_WARM_MS,
  COMPACTION_TIMEOUT_MS,
  SPAN_SUMMARY_SYSTEM,
  SUMMARY_IN_THREAD,
  SUMMARY_SYSTEM,
  capPinsForCompaction,
  compactSpanHistory,
  compactable,
  compactedHistory,
  lastUserContent,
  spanSummaryRequest,
  summaryCharLimit,
  summaryRequest,
  validateSpanBounds,
} from "./compaction.js";
export type { DiagnosticRule, DiagnosticsSettings, OutputStyle, UserHook } from "../settings-policy.js";
import { CONTEXT_WINDOW, ProviderError, isTruncatedStop, parseContextLimit, requestOutputTokens, type ChatMessage, type SystemPrompt } from "./wire.js";

import {
  type Live,
} from "./host-shared.js";
import type { TurnKernel } from "./turn-kernel.js";

export class ContextEngine {
  constructor(private readonly host: TurnKernel) {}

  /** Inspect the next request's token breakdown, prompt-cache prefix health, and heavy tool outputs without calling a provider. */
  async inspectContext(options: { sessionId: string }): Promise<ContextInspection> {
    const live = this.host.requireLive(options.sessionId);
    const modelId = live.meta.modelId ?? await this.host.models.defaultModel();
    const { providerId, model } = modelId ? splitModelId(modelId) : { providerId: "", model: "" };
    const provider = providerId ? resolveProvider(providerId, this.host.credentials) : undefined;
    const listed = modelId ? await this.host.models.listedFor(modelId) : undefined;
    const window = providerId && model ? this.host.models.windowFor(providerId, model, listed?.contextLimit) : (listed?.contextLimit ?? null);
    const turn = this.host.registry.snapshot(
      {
        sessionId: live.meta.sessionId,
        turnId: live.turnId ?? "",
        workspaceRoot: live.meta.workspaceRoot,
        mode: live.meta.mode === "plan" ? "plan" : "build",
        delegationDepth: live.meta.delegation?.depth ?? 0,
        workspaceTrusted: this.host.workspaceTrusted(live),
      },
      live.meta.delegation?.profile,
      live.meta.delegation?.tools,
    );
    try {
      const baseSystem = await this.host.systemPrompt(live, turn, { readOnly: true });
      const system = provider && model ? this.host.servingSystem(baseSystem, model, provider) : baseSystem;
      const active = live.activatedTools;
      const schemas = turn.schemas.filter((schema) => !turn.tools.get(schema.name)?.deferred || active.has(schema.name));
      const listedOutput = modelId ? this.host.models.outputLimitFor(modelId) : undefined;
      const outputReserve = provider && model
        ? requestOutputTokens({ providerId: provider.id, model, wire: provider.wire, listedOutput, window })
        : Math.min(listedOutput ?? UNKNOWN_OUTPUT_TOKENS, Math.floor(budgetWindow(window) / 2));
      return inspectContextRequest({
        sessionId: live.meta.sessionId,
        ...(modelId ? { modelId } : {}),
        ...(provider ? { providerWire: provider.wire } : {}),
        windowTokens: window,
        provisional: window == null,
        outputReserve,
        system,
        extensionSections: turn.promptSections,
        tools: schemas,
        canonicalMessages: live.messages,
        evictedToolIds: live.evictedToolIds,
        pinnedContext: live.pinnedContext,
        cacheTrace: live.cacheTrace,
        labelRedactor: (value) => diagnosticRedactor.text(value),
      });
    } finally {
      await turn.runHook("turnFinished", { context: turn.context, outcome: { inspected: true } }).catch(() => []);
    }
  }

  /** Persist which tool result ids are collapsed in the model's next request view without mutating the saved transcript. */
  async setContextEvictions(options: { sessionId: string; callIds: readonly string[] }): Promise<ContextInspection> {
    const live = this.host.requireLive(options.sessionId);
    if (live.prompting || live.compacting) throw new Error("Wait for the current turn to finish before changing context evictions.");
    const present = new Set<string>();
    for (const message of live.messages) {
      if (message.role === "tool") for (const result of message.results) present.add(result.id);
    }
    const next: string[] = [];
    const seen = new Set<string>();
    for (const raw of options.callIds) {
      if (typeof raw !== "string") continue;
      const id = raw.trim();
      if (!id || id.length > MAX_EVICTION_ID_CHARS || seen.has(id) || !present.has(id)) continue;
      seen.add(id);
      next.push(id);
      if (next.length >= MAX_CONTEXT_EVICTIONS) break;
    }
    const nextSet = new Set(next);
    const nextPins = live.pinnedContext.filter((pin) => !(pin.kind === "tool" && pin.callId && nextSet.has(pin.callId)));
    const pinsChanged = nextPins.length !== live.pinnedContext.length;
    await this.host.store.append(live.meta.sessionId, [
      { type: "contextEviction", callIds: next },
      ...(pinsChanged ? [{ type: "contextPin" as const, pins: nextPins }] : []),
    ]);
    live.evictedToolIds = nextSet;
    if (pinsChanged) live.pinnedContext = nextPins;
    return this.inspectContext({ sessionId: live.meta.sessionId });
  }

  /** Persist which tool outputs or assistant turns are pinned verbatim across trimming and compaction. */
  async setContextPins(options: { sessionId: string; pinIds: readonly string[] }): Promise<ContextInspection> {
    const live = this.host.requireLive(options.sessionId);
    if (live.prompting || live.compacting) throw new Error("Wait for the current turn to finish before changing context pins.");
    const targets = collectPinnableTargets(live.messages, (value) => diagnosticRedactor.text(value));
    const existing = new Map(live.pinnedContext.map((pin) => [pin.id, pin]));
    const nextPins: ContextPin[] = [];
    const seen = new Set<string>();
    for (const raw of options.pinIds) {
      if (typeof raw !== "string") continue;
      const id = raw.trim();
      if (!id || seen.has(id)) continue;
      const liveTarget = targets.get(id);
      const prior = existing.get(id);
      const chosen = liveTarget ? { ...liveTarget, carriedOver: false } : prior ? { ...prior, carriedOver: true } : undefined;
      if (!chosen) continue;
      seen.add(id);
      nextPins.push(chosen);
      if (nextPins.length >= MAX_CONTEXT_PINS) break;
    }
    const totalChars = nextPins.reduce((sum, pin) => sum + pin.content.length, 0);
    if (totalChars > MAX_TOTAL_PIN_CHARS) {
      throw new Error(`Pinned context exceeds the ${MAX_TOTAL_PIN_CHARS.toLocaleString("en-US")}-character safety cap; unpin another item first.`);
    }
    const pinnedCallIds = new Set(nextPins.map((pin) => pin.callId).filter((id): id is string => Boolean(id)));
    const nextEvictions = new Set([...live.evictedToolIds].filter((id) => !pinnedCallIds.has(id)));
    const evictionsChanged = nextEvictions.size !== live.evictedToolIds.size;
    await this.host.store.append(live.meta.sessionId, [
      { type: "contextPin", pins: nextPins },
      ...(evictionsChanged ? [{ type: "contextEviction" as const, callIds: [...nextEvictions] }] : []),
    ]);
    live.pinnedContext = nextPins;
    if (evictionsChanged) live.evictedToolIds = nextEvictions;
    return this.inspectContext({ sessionId: live.meta.sessionId });
  }

  /** Compact a contiguous historical span `[startIndex..endIndex]` into an inline summary while preserving newer messages verbatim. */
  async compactSpan(options: { sessionId: string; startIndex: number; endIndex: number; instructions?: string }) {
    const live = this.host.requireLive(options.sessionId);
    if (live.prompting || live.compacting) throw new Error("The thread is busy. Wait for the turn to finish, or stop it, then compact.");
    if (live.question || live.pendingPlan || live.approvedPlan || live.builder) throw new Error("Finish the pending question or plan before compacting this thread.");
    validateSpanBounds(live.messages, options.startIndex, options.endIndex);
    const controller = new AbortController();
    live.compactionController = controller;
    live.compacting = this.compactSpanLive(live, options.startIndex, options.endIndex, options.instructions, controller.signal).catch((error) => {
      if (!live.muted && this.host.sessions.get(live.meta.sessionId) === live) this.host.emit("agentNotice", { sessionId: live.meta.sessionId, level: "warning", message: `Could not compact span: ${error instanceof Error ? error.message : String(error)}` });
    }).finally(() => { live.compacting = undefined; live.compactionController = undefined; });
    return { status: "compacting" };
  }

  /** /compact returns immediately; the compaction item reports the result. */
  async compactSession(options: { sessionId: string }) {
    const live = this.host.requireLive(options.sessionId);
    if (live.prompting || live.compacting) throw new Error("The thread is busy. Wait for the turn to finish, or stop it, then compact.");
    if (live.question || live.pendingPlan || live.approvedPlan || live.builder) throw new Error("Finish the pending question or plan before compacting this thread.");
    // A summary-shaped history (one user message) must not be re-compacted, but a
    // short history that no longer fits its window at all must be summable: trimming
    // can only shrink tool output, and a few huge user messages may be all there is.
    if (!compactable(live.messages) && !(await this.overBudget(live))) return { status: "noop", reason: "no_compactable_history" };
    const controller = new AbortController();
    live.compactionController = controller;
    live.compacting = this.compactLive(live, "manual", controller.signal).catch((error) => {
      if (!live.muted && this.host.sessions.get(live.meta.sessionId) === live) this.host.emit("agentNotice", { sessionId: live.meta.sessionId, level: "warning", message: `Could not compact the thread: ${error instanceof Error ? error.message : String(error)}` });
    }).finally(() => { live.compacting = undefined; live.compactionController = undefined; });
    return { status: "compacting" };
  }

  /**
   * Whether the live history, after ordinary trimming, still exceeds the model's window.
   * Measured with the same system prompt and offered tools a real turn would send,
   * so the answer matches what the next turn would face.
   */
  async overBudget(live: Live): Promise<boolean> {
    const modelId = live.meta.modelId;
    if (!modelId) return false;
    const { providerId, model } = splitModelId(modelId);
    const provider = resolveProvider(providerId, this.host.credentials);
    if (!provider) return false;
    const listed = await this.host.models.listedFor(modelId);
    const window = this.host.models.windowFor(provider.id, model, listed?.contextLimit);
    const turn = this.host.registry.snapshot({ sessionId: live.meta.sessionId, turnId: live.turnId ?? "", workspaceRoot: live.meta.workspaceRoot, mode: live.meta.mode === "plan" ? "plan" : "build", delegationDepth: live.meta.delegation?.depth ?? 0, workspaceTrusted: this.host.workspaceTrusted(live) }, live.meta.delegation?.profile, live.meta.delegation?.tools);
    const system = await this.host.systemPrompt(live, turn);
    const active = live.activatedTools;
    const schemas = turn.schemas.filter((schema) => !turn.tools.get(schema.name)?.deferred || active.has(schema.name));
    const output = requestOutputTokens({ providerId, model, wire: provider.wire, listedOutput: this.host.models.outputLimitFor(modelId), window });
    const inputBudget = contextBudget(budgetWindow(window), output).input;
    const view = this.host.historyView(live, provider);
    const fitted = fitRequest({
      system: this.host.servingSystem(system, model, provider),
      messages: view.messages,
      tools: schemas,
      inputBudget,
      pinnedToolIds: view.pinnedToolIds,
      carriedPinIndex: view.carriedPinIndex,
    });
    return fitted.outcome === "unfittable";
  }

  /**
   * Replace the model history with a summary written by the thread's own
   * model. The summary call is off the history and off the transcript; the
   * compaction item says what happened, and the session log records the new
   * history so a resumed thread starts from the same place.
   */

  async summarizeOffThread(
    live: Live,
    provider: ResolvedProvider,
    modelId: string,
    model: string,
    window: number | null,
    listed: CatalogModel | undefined,
    compactSignal: AbortSignal,
    system: SystemPrompt,
    buildMessages: (limit: number | null, serving: SystemPrompt, inputBudget: number) => ChatMessage[],
  ): Promise<{ summary: string; effectiveWindow: number | null }> {
    const summaryFor = (limit: number | null) => {
      const serving = this.host.servingSystem(system, model, provider);
      const output = requestOutputTokens({ providerId: provider.id, model, wire: provider.wire, listedOutput: this.host.models.outputLimitFor(modelId), window: limit });
      const inputBudget = contextBudget(budgetWindow(limit), output).input;
      return { serving, output, messages: buildMessages(limit, serving, inputBudget) };
    };
    const initial = summaryFor(window);
    let outputCap = initial.output;
    let effectiveWindow = window;
    const summarize = (limit: number | null, messages: ChatMessage[]) => this.host.callModel(live, provider, modelId, model, system, [], compactSignal, limit, listed?.listedReasoning, listed?.reasoningEfforts, listed?.listedImages, undefined, { messages, emitText: false, emitContext: false });
    let result: Awaited<ReturnType<typeof summarize>>;
    try {
      result = await summarize(window, initial.messages);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const overflow = error instanceof ProviderError && (error.code === "CONTEXT_WINDOW_EXCEEDED" || (error.status === 400 && CONTEXT_WINDOW.test(detail)));
      const stated = parseContextLimit(detail);
      if (stated != null) this.host.models.rememberWindow(`${provider.id}/${model}`, stated);
      const learned = this.host.models.windowFor(provider.id, model, listed?.contextLimit);
      if (!overflow || !learned || learned === window) throw error;
      compactSignal.throwIfAborted();
      const retry = summaryFor(learned);
      const size = (candidate: typeof initial) => estimateRequestTokens({ system: candidate.serving, messages: candidate.messages, tools: [] }) + candidate.output;
      if (size(retry) >= size(initial)) throw error;
      if (!live.muted) this.host.emit("agentNotice", { sessionId: live.meta.sessionId, level: "info", message: "The provider reported a different context window. Resizing the summary request and retrying once." });
      outputCap = retry.output;
      effectiveWindow = learned;
      result = await summarize(learned, retry.messages);
    }
    const { message, stopReason } = result;
    if (isTruncatedStop(stopReason)) throw new Error("the model's summary was cut off by a provider limit");
    const summary = message.text.trim();
    if (!summary) throw new Error("the model returned an empty summary");
    const charLimit = summaryCharLimit(outputCap);
    if (summary.length > charLimit) throw new Error(`the model's summary exceeded its output limit (${summary.length.toLocaleString("en-US")} chars over ${charLimit.toLocaleString("en-US")}) and was not used`);
    return { summary, effectiveWindow };
  }

  async compactLive(live: Live, trigger: "auto" | "manual", signal?: AbortSignal, provisional = false): Promise<void> {
    const compactSignal = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(COMPACTION_TIMEOUT_MS)]);
    const count = live.messages.length;
    const itemId = this.host.itemId(live, "compaction");
    const reason = trigger === "auto" ? `Summarizing ${count} earlier messages to fit ${provisional ? "the provisional context budget" : "the context window"}` : `Summarizing ${count} earlier messages`;
    // Durable before the summary call, so a crash during compaction is visible and is not mistaken for a finished summary.
    this.host.emitItem(live, { itemId, kind: "compaction", status: "inProgress", turnId: live.turnId, reason }, true);
    try {
      const modelId = live.meta.modelId ?? await this.host.models.defaultModel();
      if (!modelId) throw new Error(`${HARNESS_NAME} has no model to use. Add one in Settings → Models.`);
      const { providerId, model } = splitModelId(modelId);
      const provider = resolveProvider(providerId, this.host.credentials);
      if (!provider) throw missingProvider(providerId, "Add it in Settings → Models, or pick another model.");
      const listed = await this.host.models.listedFor(modelId);
      let effectiveWindow = this.host.models.windowFor(provider.id, model, listed?.contextLimit);
      compactSignal.throwIfAborted();
      const pinnedLabels = live.pinnedContext.map((pin) => pin.label);
      // A prefix the provider still caches is read, not re-sent as a transcript.
      let summary = await this.summarizeInThread(live, provider, modelId, model, effectiveWindow, listed, compactSignal);
      if (summary === undefined) {
        const out = await this.summarizeOffThread(
          live,
          provider,
          modelId,
          model,
          effectiveWindow,
          listed,
          compactSignal,
          { stable: SUMMARY_SYSTEM, volatile: "" },
          (limit, serving, inputBudget) => summaryRequest(live.messages, { system: serving, inputBudget, provisional: limit == null, pinnedLabels }),
        );
        summary = out.summary;
        effectiveWindow = out.effectiveWindow;
      }
      compactSignal.throwIfAborted();
      const next = compactedHistory(summary, lastUserContent(live.messages));
      const effOutput = requestOutputTokens({ providerId: provider.id, model, wire: provider.wire, listedOutput: this.host.models.outputLimitFor(modelId), window: effectiveWindow });
      const effInputBudget = contextBudget(budgetWindow(effectiveWindow), effOutput).input;
      const hadPins = live.pinnedContext.length > 0;
      const { kept, droppedCount } = capPinsForCompaction(live.pinnedContext.map((pin) => ({ ...pin, carriedOver: true })), effInputBudget);
      await this.host.store.append(live.meta.sessionId, [
        { type: "compaction", version: COMPACTION_RECORD_VERSION, messages: next },
        ...(hadPins ? [{ type: "contextPin" as const, pins: kept }] : []),
      ]);
      live.messages.splice(0, live.messages.length, ...next);
      live.pinnedContext = kept;
      live.evictedToolIds.clear();
      live.contextNotified = false;
      this.host.resetRepeat(live);
      if (!live.muted) this.host.emit("sessionFacts", { sessionId: live.meta.sessionId, context: null });
      const pinNote = kept.length || droppedCount
        ? ` Pinned context: ${kept.length} preserved${droppedCount ? `, ${droppedCount} dropped by cap` : ""}.`
        : "";
      this.host.emitItem(live, { itemId, kind: "compaction", status: "completed", turnId: live.turnId, reason: `${trigger === "auto" ? `Compacted to fit ${provisional ? "the provisional context budget" : "the context window"}` : "Compacted"}: ${count} messages became a summary.${pinNote} The full transcript is kept.`, text: summary }, true);
    } catch (error) {
      this.host.emitItem(live, { itemId, kind: "compaction", status: "failed", turnId: live.turnId, reason: `Compaction failed: ${error instanceof Error ? error.message : String(error)}` }, true);
      throw error;
    }
  }

  async compactSpanLive(live: Live, startIndex: number, endIndex: number, instructions: string | undefined, signal?: AbortSignal): Promise<void> {
    const compactSignal = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(COMPACTION_TIMEOUT_MS)]);
    const itemId = this.host.itemId(live, "compaction");
    this.host.emitItem(live, { itemId, kind: "compaction", status: "inProgress", turnId: live.turnId, reason: `Summarizing messages ${startIndex + 1}–${endIndex + 1}` }, true);
    try {
      validateSpanBounds(live.messages, startIndex, endIndex);
      const modelId = live.meta.modelId ?? await this.host.models.defaultModel();
      if (!modelId) throw new Error(`${HARNESS_NAME} has no model to use. Add one in Settings → Models.`);
      const { providerId, model } = splitModelId(modelId);
      const provider = resolveProvider(providerId, this.host.credentials);
      if (!provider) throw missingProvider(providerId, "Add it in Settings → Models, or pick another model.");
      const listed = await this.host.models.listedFor(modelId);
      const window = this.host.models.windowFor(provider.id, model, listed?.contextLimit);
      compactSignal.throwIfAborted();
      const spanSlice = live.messages.slice(startIndex, endIndex + 1);
      const pinnedLabels = live.pinnedContext.map((pin) => pin.label);
      const { summary, effectiveWindow } = await this.summarizeOffThread(
        live,
        provider,
        modelId,
        model,
        window,
        listed,
        compactSignal,
        { stable: SPAN_SUMMARY_SYSTEM, volatile: "" },
        (limit, serving, inputBudget) => spanSummaryRequest(spanSlice, { system: serving, inputBudget, instructions, provisional: limit == null, pinnedLabels }),
      );
      compactSignal.throwIfAborted();
      validateSpanBounds(live.messages, startIndex, endIndex);
      const keptNewer = Math.max(0, live.messages.length - 1 - endIndex);
      const next = compactSpanHistory(live.messages, startIndex, endIndex, summary);
      const effOutput = requestOutputTokens({ providerId: provider.id, model, wire: provider.wire, listedOutput: this.host.models.outputLimitFor(modelId), window: effectiveWindow });
      const effInputBudget = contextBudget(budgetWindow(effectiveWindow), effOutput).input;

      const remainingPinIds = new Set(collectPinnableTargets(next).keys());
      const updatedPins = live.pinnedContext.map((pin) => ({
        ...pin,
        carriedOver: !remainingPinIds.has(pin.id),
      }));
      const hadPins = live.pinnedContext.length > 0;
      const { kept: keptPins, droppedCount } = capPinsForCompaction(updatedPins, effInputBudget);

      const remainingToolIds = new Set<string>();
      for (const message of next) {
        if (message.role === "tool") for (const result of message.results) remainingToolIds.add(result.id);
      }
      const nextEvictions = new Set([...live.evictedToolIds].filter((id) => remainingToolIds.has(id)));

      await this.host.store.append(live.meta.sessionId, [
        { type: "compaction", version: COMPACTION_RECORD_VERSION, messages: next },
        ...(hadPins ? [{ type: "contextPin" as const, pins: keptPins }] : []),
        ...(nextEvictions.size ? [{ type: "contextEviction" as const, callIds: [...nextEvictions] }] : []),
      ]);
      live.messages.splice(0, live.messages.length, ...next);
      live.pinnedContext = keptPins;
      live.evictedToolIds = nextEvictions;
      live.contextNotified = false;
      this.host.resetRepeat(live);
      if (!live.muted) this.host.emit("sessionFacts", { sessionId: live.meta.sessionId, context: null });
      const pinNote = keptPins.length || droppedCount
        ? ` Pinned context: ${keptPins.length} preserved${droppedCount ? `, ${droppedCount} dropped by cap` : ""}.`
        : "";
      this.host.emitItem(live, {
        itemId,
        kind: "compaction",
        status: "completed",
        turnId: live.turnId,
        reason: `Compacted messages ${startIndex + 1}–${endIndex + 1} into an inline summary (kept ${keptNewer} newer message${keptNewer === 1 ? "" : "s"} verbatim).${pinNote} The full transcript is kept.`,
        text: summary,
      }, true);
    } catch (error) {
      this.host.emitItem(live, { itemId, kind: "compaction", status: "failed", turnId: live.turnId, reason: `Span compaction failed: ${error instanceof Error ? error.message : String(error)}` }, true);
      throw error;
    }
  }

  /**
   * The summary asked inside the thread while its prefix is still cached: the
   * system prompt and tools of the thread's last call, its history view, and
   * one request at the end, so the provider reads the long prefix from cache.
   * Undefined when the cache is cold or unreported, the request would not fit,
   * or the answer is not a usable summary (a tool call, cut off, empty or too
   * long); the transcript summarizer runs instead.
   */
  async summarizeInThread(live: Live, provider: ResolvedProvider, modelId: string, model: string, window: number | null, listed: CatalogModel | undefined, signal: AbortSignal): Promise<string | undefined> {
    const warm = live.lastThreadCall;
    if (!warm?.cached || warm.modelId !== modelId || Date.now() - warm.at > CACHE_WARM_MS || window == null) return undefined;
    // The view the thread's own calls send, so the cached prefix matches byte for byte.
    const messages: ChatMessage[] = [...this.host.history(live, provider), { role: "user", content: [{ type: "text", text: SUMMARY_IN_THREAD }] }];
    const output = requestOutputTokens({ providerId: provider.id, model, wire: provider.wire, listedOutput: this.host.models.outputLimitFor(modelId), window });
    if (estimateRequestTokens({ system: this.host.servingSystem(warm.system, model, provider), messages, tools: warm.tools }) > contextBudget(window, output).input) return undefined;
    try {
      const { message, stopReason } = await this.host.callModel(live, provider, modelId, model, warm.system, warm.tools, signal, window, listed?.listedReasoning, listed?.reasoningEfforts, listed?.listedImages, undefined, { messages, emitText: false, emitContext: false });
      const summary = message.text.trim();
      if (message.toolCalls?.length || isTruncatedStop(stopReason) || !summary || summary.length > summaryCharLimit(output)) return undefined;
      return summary;
    } catch (error) {
      if (signal.aborted) throw error;
      return undefined;
    }
  }
}
