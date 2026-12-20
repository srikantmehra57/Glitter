import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { missingProvider } from "./model-catalog.js";
import { PROBE_CONTENT, PROBE_DONE, PROBE_FILE, createProbeStore, findProbe, isProbeRole, recordProbe, runProbe, type ProbeRequest, type ProbeResponse, type ProbeResult, type ProbeRole, type ProbeStore } from "./orchestrator/probes.js";
import { READ_ONLY_TOOL_NAMES } from "./orchestrator/read.js";
import { resolveProvider, splitModelId, type ProviderCredentials, type ResolvedProvider } from "./providers.js";
import { BUILTIN_TOOLS, executeTool, prepareTool } from "./tools.js";
import { ProviderError, isTruncatedStop, type AssistantMessage, type ChatMessage, type ChatRequest, type StreamEvent } from "./wire.js";

/** The host's stream timeouts, applied to every check's request. */
export type CheckTimeouts = { idleMs?: number; firstEventMs?: number; headersMs?: number };

export type ModelChecksDeps = {
  credentials: () => ProviderCredentials;
  fetch: () => typeof fetch;
  limits: () => CheckTimeouts;
  /** The host's off-transcript chat: the model catalog fits the request to the model's window. */
  chat: (request: ChatRequest) => AsyncGenerator<StreamEvent>;
};

/**
 * Checks that run a model outside any thread: the Settings model Test, the
 * Orchestrator's per-role probes and the read-tool probe. Nothing reaches a
 * session, transcript or store; results are cached for the host's lifetime.
 */
export class ModelChecks {
  /** Settings' role checks, kept for this host's lifetime. A failed check stays failed until a refresh. */
  probes: ProbeStore = createProbeStore();
  /** One live check per role and model, so two Settings views never pay for the same probe. */
  private readonly probeRuns = new Map<string, Promise<ProbeResult>>();
  /** Read-tool capability per model; a failed check is cached for this host's lifetime. Bounded oldest-first (D5.1) like the learned windows. */
  private readonly readProbes = new Map<string, Promise<{ ok: boolean; detail: string }>>();
  private static readonly READ_PROBE_LIMIT = 256;

  constructor(private readonly deps: ModelChecksDeps) {}

  private rememberReadProbe(modelId: string, run: Promise<{ ok: boolean; detail: string }>): void {
    this.readProbes.delete(modelId);
    this.readProbes.set(modelId, run);
    while (this.readProbes.size > ModelChecks.READ_PROBE_LIMIT) {
      const oldest = this.readProbes.keys().next().value;
      if (oldest === undefined) break;
      this.readProbes.delete(oldest);
    }
  }

  /**
   * The model Test in Settings: a one-word, tool-less, off-transcript request,
   * so a busy or retired model shows up before a thread depends on it. The
   * reply is cut to a short line; only the timing and that line come back.
   */
  async testModel(options: { modelId: string; timeoutMs?: number }) {
    const { providerId } = splitModelId(options.modelId);
    if (!providerId) throw new Error(`${options.modelId} does not name a provider.`);
    const provider = resolveProvider(providerId, this.deps.credentials());
    if (!provider) throw missingProvider(providerId);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 30_000);
    timer.unref?.();
    const started = Date.now();
    let firstTokenMs: number | null = null;
    let text = "";
    try {
      for await (const event of this.deps.chat({ provider, modelId: options.modelId, system: { stable: "Reply with one word.", volatile: "" }, messages: [{ role: "user", content: [{ type: "text", text: "Reply with the word: ready" }] }], tools: [], signal: controller.signal, fetchImpl: this.deps.fetch() })) {
        if ((event.type === "text" || event.type === "reasoning") && firstTokenMs === null) firstTokenMs = Date.now() - started;
        if (event.type === "text") text += event.delta;
        else if (event.type === "done" && isTruncatedStop(event.stopReason)) throw new Error("The test reply was cut off by a provider limit.");
      }
    } catch (error) {
      if (controller.signal.aborted) throw new ProviderError(`No reply within ${Math.round((options.timeoutMs ?? 30_000) / 1000)} seconds.`, undefined, "TIMEOUT");
      throw error;
    } finally {
      clearTimeout(timer);
    }
    return { latencyMs: Date.now() - started, firstTokenMs, reply: text.trim().replace(/\s+/g, " ").slice(0, 80) };
  }

  /**
   * Settings → Models → Orchestrator's role check. Builder and Small-task run a real
   * write/read in a throwaway directory; Router and Lead are tool-less format
   * checks. Nothing reaches a session, transcript or store, and the result is
   * cached for this host's lifetime unless a refresh is requested.
   */
  async orchestratorProbe(options: { role: string; providerId: string; modelId: string; timeoutMs?: number; refresh?: boolean; signal?: AbortSignal }): Promise<ProbeResult> {
    if (!isProbeRole(options.role)) throw new Error(`Unknown orchestrator role: ${options.role || "none"}.`);
    const role = options.role;
    const modelId = options.modelId.trim();
    if (!modelId) throw new Error("A model is required for the probe.");
    const providerId = options.providerId.trim() || splitModelId(modelId).providerId;
    if (!providerId) throw new Error(`${modelId} does not name a provider.`);
    const target = { role, providerId, modelId };
    const cached = findProbe(this.probes, target);
    if (cached && options.refresh !== true) return cached;
    const key = `${role}\u0000${providerId}\u0000${modelId}`;
    const running = this.probeRuns.get(key);
    if (running) return running;
    const run = this.runOrchestratorProbe(target, options.timeoutMs, options.signal)
      .then((result) => {
        // A check cut short by a stopped turn says nothing about the model.
        if (!options.signal?.aborted) this.probes = recordProbe(this.probes, result);
        return result;
      })
      .finally(() => { this.probeRuns.delete(key); });
    this.probeRuns.set(key, run);
    return run;
  }

  /**
   * A read-tool capability check for a read-enabled role. It is internal (not a
   * Settings probe): the caller falls back to no reads when it fails, never to
   * another model. The result is cached for this host's lifetime.
   */
  async orchestratorReadProbe(options: { modelId: string; timeoutMs?: number; signal?: AbortSignal }): Promise<{ ok: boolean; detail: string }> {
    const modelId = options.modelId.trim();
    if (!modelId) throw new Error("A model is required for the read probe.");
    const cached = this.readProbes.get(modelId);
    if (cached) return cached;
    const run = this.runReadProbe(modelId, options.timeoutMs, options.signal);
    this.rememberReadProbe(modelId, run);
    // Both outcomes are handled here: a failed probe is the caller's to report, and must not also be an unhandled rejection of this copy.
    void run.then(() => { if (options.signal?.aborted) this.readProbes.delete(modelId); }, () => { this.readProbes.delete(modelId); });
    return run;
  }

  private async runReadProbe(modelId: string, timeoutMs?: number, signal?: AbortSignal): Promise<{ ok: boolean; detail: string }> {
    const { providerId } = splitModelId(modelId);
    const provider = resolveProvider(providerId, this.deps.credentials());
    if (!provider) return { ok: false, detail: missingProvider(providerId).message };
    const budget = Math.min(120_000, Math.max(5_000, timeoutMs ?? 90_000));
    const controller = new AbortController();
    const forwardAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", forwardAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), budget);
    timer.unref?.();
    const scratch = await mkdtemp(join(tmpdir(), "glitter-read-probe-"));
    const definitions = BUILTIN_TOOLS.filter((definition) => READ_ONLY_TOOL_NAMES.has(definition.schema.name));
    const messages: ChatMessage[] = [{ role: "user", content: [{ type: "text", text: `Read ./${PROBE_FILE} with the read_file tool. Do not use any other tool. Reply with exactly: ${PROBE_DONE}` }] }];
    let readProbeFile = false;
    try {
      await writeFile(join(scratch, PROBE_FILE), PROBE_CONTENT, "utf8");
      for (let step = 0; step < 3; step += 1) {
        if (controller.signal.aborted) return { ok: false, detail: "The read probe was interrupted." };
        let reply: AssistantMessage | undefined;
        for await (const event of this.deps.chat({
          provider,
          modelId,
          system: { stable: "You are running a fixed read-only capability check. Follow the instructions exactly, do not ask questions, and do not call tools that were not provided.", volatile: "" },
          messages,
          tools: definitions.map((definition) => definition.schema),
          signal: controller.signal,
          timeouts: { idleMs: this.deps.limits().idleMs, firstEventMs: this.deps.limits().firstEventMs, headersMs: this.deps.limits().headersMs },
          fetchImpl: this.deps.fetch(),
        })) {
          if (event.type === "done") {
            if (isTruncatedStop(event.stopReason)) return { ok: false, detail: "The read probe response was cut off by a provider limit." };
            reply = event.message;
          }
        }
        if (!reply) return { ok: false, detail: `${provider.name} ended the read probe without a reply.` };
        messages.push(reply);
        if (!reply.toolCalls?.length) {
          const ok = readProbeFile && reply.text.trim() === PROBE_DONE;
          return { ok, detail: ok ? "Read tool use verified." : "The read probe must read the probe file and reply probe-ok." };
        }
        const results: Array<{ id: string; name: string; output: string; isError?: boolean }> = [];
        for (const call of reply.toolCalls) {
          const definition = definitions.find((tool) => tool.schema.name === call.name);
          if (!definition) {
            results.push({ id: call.id, name: call.name, output: `Unknown tool: ${call.name}. Only read_file, list_files and grep are available.`, isError: true });
            continue;
          }
          const prepared = await prepareTool(definition, scratch, call.input);
          if (prepared.error) {
            results.push({ id: call.id, name: call.name, output: prepared.error, isError: true });
            continue;
          }
          const outcome = await executeTool(definition, scratch, prepared.input, controller.signal);
          const path = typeof call.input.path === "string" ? call.input.path.replace(/^\.\//, "") : "";
          if (call.name === "read_file" && path === PROBE_FILE && !outcome.isError && outcome.output.includes(PROBE_CONTENT)) readProbeFile = true;
          results.push({ id: call.id, name: call.name, output: outcome.output, ...(outcome.isError ? { isError: true } : {}) });
        }
        messages.push({ role: "tool", results });
      }
      return { ok: false, detail: "The read probe did not finish within three model turns." };
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, detail: `The read probe did not finish within ${Math.round(budget / 1000)} seconds.` };
      return { ok: false, detail: error instanceof Error ? error.message.slice(0, 500) : "The read probe failed." };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", forwardAbort);
      await rm(scratch, { recursive: true, force: true }).catch(() => {});
    }
  }

  private async runOrchestratorProbe(target: { role: ProbeRole; providerId: string; modelId: string }, timeoutMs?: number, signal?: AbortSignal): Promise<ProbeResult> {
    const provider = resolveProvider(target.providerId, this.deps.credentials());
    if (!provider) throw missingProvider(target.providerId);
    const budget = Math.min(120_000, Math.max(5_000, timeoutMs ?? 90_000));
    const controller = new AbortController();
    const forwardAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener("abort", forwardAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), budget);
    timer.unref?.();
    let scratch: string | undefined;
    try {
      if (target.role === "builder" || target.role === "small") scratch = await mkdtemp(join(tmpdir(), "glitter-probe-"));
      return await runProbe({
        target,
        checkedAt: Date.now(),
        execute: async (request) => {
          try {
            return await this.executeProbe(request, provider, target.modelId, scratch, controller.signal);
          } catch (error) {
            if (controller.signal.aborted) throw new ProviderError(`The probe did not finish within ${Math.round(budget / 1000)} seconds.`, undefined, "TIMEOUT");
            throw error;
          }
        },
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", forwardAbort);
      if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => {});
    }
  }

  private async executeProbe(request: ProbeRequest, provider: ResolvedProvider, modelId: string, scratch: string | undefined, signal: AbortSignal): Promise<ProbeResponse> {
    const definitions = request.kind === "builder-tool-edit" && scratch
      ? BUILTIN_TOOLS.filter((tool) => tool.schema.name === "read_file" || tool.schema.name === "write_file")
      : [];
    const tools = definitions.map((definition) => definition.schema);
    const messages: ChatMessage[] = [{ role: "user", content: [{ type: "text", text: request.prompt }] }];
    const toolCalls: ProbeResponse["toolCalls"] = [];
    for (let step = 0; step < 4; step += 1) {
      if (signal.aborted) throw new ProviderError("The probe was interrupted.", undefined, "TIMEOUT");
      let reply: AssistantMessage | undefined;
      for await (const event of this.deps.chat({
        provider,
        modelId,
        system: { stable: "You are running a fixed capability check. Follow the instructions exactly, do not ask questions, and do not call tools that were not provided.", volatile: "" },
        messages,
        tools,
        signal,
        timeouts: { idleMs: this.deps.limits().idleMs, firstEventMs: this.deps.limits().firstEventMs, headersMs: this.deps.limits().headersMs },
        fetchImpl: this.deps.fetch(),
      })) {
        if (event.type === "done") {
          if (isTruncatedStop(event.stopReason)) throw new Error("The probe response was cut off by a provider limit.");
          reply = event.message;
        }
      }
      if (!reply) throw new ProviderError(`${provider.name} ended the probe without a reply.`);
      if (request.kind !== "builder-tool-edit" || !scratch) return { text: reply.text, toolCalls: [] };
      messages.push(reply);
      if (!reply.toolCalls?.length) {
        const content = await readFile(join(scratch, PROBE_FILE), "utf8").catch(() => undefined);
        return { text: reply.text, toolCalls, ...(content !== undefined ? { files: { [PROBE_FILE]: content } } : {}) };
      }
      const results: Array<{ id: string; name: string; output: string; isError?: boolean }> = [];
      for (const call of reply.toolCalls) {
        toolCalls.push({ name: call.name, arguments: call.input });
        const definition = definitions.find((tool) => tool.schema.name === call.name);
        if (!definition) {
          results.push({ id: call.id, name: call.name, output: `Unknown tool: ${call.name}. Only write_file and read_file are available.`, isError: true });
          continue;
        }
        const prepared = await prepareTool(definition, scratch, call.input);
        if (prepared.error) {
          results.push({ id: call.id, name: call.name, output: prepared.error, isError: true });
          continue;
        }
        const outcome = await executeTool(definition, scratch, prepared.input, signal);
        results.push({ id: call.id, name: call.name, output: outcome.output, ...(outcome.isError ? { isError: true } : {}) });
      }
      messages.push({ role: "tool", results });
    }
    throw new Error("The probe did not finish within four model turns.");
  }
}
