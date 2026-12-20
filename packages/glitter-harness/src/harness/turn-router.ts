// Orchestrator routing: the route for a turn, role probes, the router call and stage efforts.
import { randomUUID } from "node:crypto";
import { missingProvider } from "./model-catalog.js";
import { effortTiers, resolveProvider, splitModelId } from "./providers.js";
import { isChecklistNote } from "./checklist.js";
import { isTruncatedStop } from "./wire.js";
import { PROBE_VERSION, auditorCapabilitiesFromProbes, findProbe, probeNeeded, recordProbe, roleCapabilitiesFromProbes, type ProbeRole } from "./orchestrator/probes.js";
import { crossFamily } from "./orchestrator/families.js";
import { parseRouterAssessment } from "./orchestrator/assessment.js";
import { catalogCapabilities } from "./orchestrator/capabilities.js";
import { resolveEffortTarget } from "./orchestrator/effort.js";
import { createRouteRecord, decideRoute, preRoute } from "./orchestrator/policy.js";
import { ROUTER_SYSTEM, routerEnvelope, type RouterRecentTurn } from "./orchestrator/router.js";
import { auditorFamilyErrors } from "./orchestrator/settings.js";
import type {
  EffortTarget,
  OrchestratorCapability,
  OrchestratorModel,
  OrchestratorRole,
  OrchestratorSettings,
  OrchestratorShape,
  RoutePolicyDecision,
  RouteStageRecord,
  RouterAssessment,
  RouterFailure,
} from "./orchestrator/types.js";

import {
  ROUTE_PROBE_TIMEOUT_MS,
  ROUTER_TIMEOUT_MS,
  ORCHESTRATOR_ROLE_NAME,
  type OpenTask,
  type ExecutionStage,
  type RouteResolution,
  type Live,
} from "./host-shared.js";
import type { TurnKernel } from "./turn-kernel.js";

export class TurnRouter {
  constructor(private readonly host: TurnKernel) {}

  /**
   * Decide a turn's shape before its first model call: an open task keeps its
   * shape, and an open prompt goes to the Router. Roles are checked lazily
   * because the policy treats an unchecked role as unsupported.
   */
  async resolveTurnRoute(live: Live, prompt: string, openTask: OpenTask | undefined, signal: AbortSignal, forcedShape?: OrchestratorShape): Promise<RouteResolution | undefined> {
    const settings = live.meta.orchestrator;
    if (!settings || live.meta.delegation) return undefined;
    const routeId = `r-${randomUUID()}`;
    const attachments = this.host.currentAttachments(live);
    const requiredCapabilities: OrchestratorCapability[] = attachments.some((attachment) => attachment.mediaType.startsWith("image/")) ? ["vision"] : [];
    const routed = preRoute({ prompt, ...(openTask ? { openTask } : {}), ...(forcedShape ? { forcedShape } : {}), attachments });
    const checked = await this.ensureRoleProbes(settings, signal);
    if (checked && !live.muted) {
      this.host.emit("agentNotice", { sessionId: live.meta.sessionId, level: "info", message: "Checked the Orchestrator role models; later turns reuse the result until you change a model." });
    }
    let assessment: RouterAssessment | undefined = routed.decided ? routed.assessment : undefined;
    let failure: RouterFailure | undefined;
    let routerStage: RouteStageRecord | undefined;
    if (!routed.decided) {
      const router = settings.roles.router;
      const effort = await this.effortFor(router.modelId, "low");
      try {
        const result = await this.runRouterCall(live, routeId, router, effort, prompt, openTask, attachments, signal);
        routerStage = { providerId: router.providerId, modelId: router.modelId, stage: "router", ...(result.effort ? { effectiveEffort: result.effort } : {}) };
        const parsed = parseRouterAssessment(result.text);
        if (parsed.ok) assessment = parsed.value;
        else failure = "invalid-json";
      } catch (error) {
        if (signal.aborted) throw error;
        failure = "unavailable";
        routerStage = { providerId: router.providerId, modelId: router.modelId, stage: "router" };
      }
    }
    const decision = decideRoute({
      goal: settings.goal,
      roleCapabilities: roleCapabilitiesFromProbes({
        roles: { lead: settings.roles.lead, builder: settings.roles.builder, small: settings.roles.small },
        store: this.host.checks.probes,
        catalog: await this.roleCatalogCapabilities(settings),
      }),
      tuning: this.host.tuning,
      ...(settings.roles.auditor ? { auditor: await this.auditorStanding(settings, settings.roles.auditor) } : {}),
      ...(requiredCapabilities.length ? { requiredCapabilities } : {}),
      ...(routed.decided ? { preRoute: routed } : assessment ? { assessment } : { routerFailure: failure ?? "unavailable" }),
    });
    const record = createRouteRecord({ routeId, goal: settings.goal, decision, roles: settings.roles });
    if (routerStage) record.stages.push(routerStage);
    if (!decision.canStart) return { record, decision, ...(assessment ? { assessment } : {}), blocked: this.routeBlockedMessage(settings, decision) };
    const builder = settings.roles.builder;
    if (decision.shape === "lead-guided") {
      // The staged pipeline records its own stages as they run. The early route
      // event still names the model that will do the building.
      record.executedShape = "lead-guided";
      return {
        record,
        decision,
        ...(assessment ? { assessment } : {}),
        route: {
          record,
          role: "builder",
          stage: "builder",
          modelId: builder.modelId,
          providerId: builder.providerId,
          ...(decision.efforts.builder ? { effort: await this.effortFor(builder.modelId, decision.efforts.builder) } : {}),
        },
      };
    }
    const execution = await this.executionStage(decision, settings);
    record.executedShape = execution.executedShape;
    record.stages.push({ providerId: execution.model.providerId, modelId: execution.model.modelId, stage: execution.stage, ...(execution.effort ? { effectiveEffort: execution.effort } : {}) });
    return {
      record,
      decision,
      ...(assessment ? { assessment } : {}),
      route: { record, ...(assessment ? { assessment } : {}), role: execution.role, stage: execution.stage, modelId: execution.model.modelId, providerId: execution.model.providerId, ...(execution.effort ? { effort: execution.effort } : {}) },
    };
  }

  /** Run the missing role checks once. A check that cannot run is recorded as failed, not retried every turn. */
  async ensureRoleProbes(settings: OrchestratorSettings, signal: AbortSignal): Promise<boolean> {
    const targets: Array<{ role: ProbeRole; providerId: string; modelId: string }> = [
      { role: "lead", ...settings.roles.lead },
      { role: "builder", ...settings.roles.builder },
    ];
    const small = settings.roles.small;
    // Small-task shares the Builder's check only when it is the same model.
    if (small.providerId !== settings.roles.builder.providerId || small.modelId !== settings.roles.builder.modelId) targets.push({ role: "small", ...small });
    if (settings.roles.auditor) targets.push({ role: "auditor", ...settings.roles.auditor });
    const missing = targets.filter((target) => probeNeeded(this.host.checks.probes, target));
    if (!missing.length) return false;
    await Promise.all(missing.map(async (target) => {
      try {
        await this.host.orchestratorProbe({ role: target.role, providerId: target.providerId, modelId: target.modelId, timeoutMs: ROUTE_PROBE_TIMEOUT_MS, signal });
      } catch (error) {
        if (signal.aborted) return;
        this.host.checks.probes = recordProbe(this.host.checks.probes, {
          ...target,
          probeVersion: PROBE_VERSION,
          status: "failed",
          detail: (error instanceof Error ? error.message : "Probe execution failed.").slice(0, 500),
          capabilities: [],
          checkedAt: Date.now(),
        });
      }
    }));
    return true;
  }

  /** Catalog capabilities are added only to roles that already passed their check. */
  async roleCatalogCapabilities(settings: OrchestratorSettings): Promise<Partial<Record<OrchestratorRole, OrchestratorCapability[]>>> {
    return {
      lead: await this.catalogFor(settings.roles.lead.modelId),
      builder: await this.catalogFor(settings.roles.builder.modelId),
      small: await this.catalogFor(settings.roles.small.modelId),
    };
  }

  private async catalogFor(modelId: string): Promise<OrchestratorCapability[]> {
    const { providerId, model } = splitModelId(modelId);
    const listed = await this.host.models.listedFor(modelId);
    return catalogCapabilities({ modelId, contextLimit: this.host.models.windowFor(providerId, model, listed?.contextLimit) });
  }

  /** The Blind reviewer's standing for the policy: its check, its capabilities, and whether its family differs from the Builder's. */
  private async auditorStanding(settings: OrchestratorSettings, auditor: OrchestratorModel) {
    return {
      ...auditorCapabilitiesFromProbes({ auditor, store: this.host.checks.probes, catalog: await this.catalogFor(auditor.modelId) }),
      crossFamily: crossFamily(auditor.modelId, settings.roles.builder.modelId),
    };
  }

  /** The single-stage shapes: one model runs the turn. Lead-guided is staged. */
  async executionStage(decision: RoutePolicyDecision, settings: OrchestratorSettings): Promise<ExecutionStage> {
    if (decision.shape === "direct-small") {
      return { role: "small", stage: "small", model: settings.roles.small, executedShape: "direct-small", effort: await this.effortFor(settings.roles.small.modelId, decision.efforts.small ?? "highest") };
    }
    if (decision.shape === "direct-builder") {
      return { role: "builder", stage: "builder", model: settings.roles.builder, executedShape: "direct-builder", effort: await this.effortFor(settings.roles.builder.modelId, decision.efforts.builder ?? "highest") };
    }
    return {
      role: "lead",
      stage: "lead",
      model: settings.roles.lead,
      executedShape: "lead-only",
      effort: await this.effortFor(settings.roles.lead.modelId, decision.efforts.lead ?? "highest"),
    };
  }

  /** The nearest supported concrete tier for this model, or none when it exposes no effort choice. */
  async effortFor(modelId: string, target: EffortTarget): Promise<string | undefined> {
    const { providerId, model } = splitModelId(modelId);
    const provider = resolveProvider(providerId, this.host.credentials);
    if (!provider) return undefined;
    const listed = await this.host.models.listedFor(modelId);
    return resolveEffortTarget(target, effortTiers(provider.id, model, provider.wire, listed?.listedReasoning, listed?.reasoningEfforts));
  }

  routeBlockedMessage(settings: OrchestratorSettings, decision: RoutePolicyDecision): string {
    const issues = decision.capabilityIssues.map((issue) => {
      if (issue.role === "auditor") return this.auditorBlockedReason(settings, issue.capability);
      const { role, capability } = issue;
      const model = settings.roles[role];
      const probe = findProbe(this.host.checks.probes, { role, ...model });
      const reason = probe?.status === "failed" ? ` — ${probe.detail.slice(0, 200)}` : "";
      return `${ORCHESTRATOR_ROLE_NAME[role]} (${model.modelId}) cannot cover ${capability}${reason}.`;
    });
    return `Orchestrator cannot start this turn. ${[...new Set(issues)].join(" ")} Open Settings → Models → Orchestrator to check the role models.`;
  }

  /** Why the Blind reviewer cannot serve this turn, in the words the blocked message uses. */
  private auditorBlockedReason(settings: OrchestratorSettings, capability: OrchestratorCapability | "audit" | "family"): string {
    const auditor = settings.roles.auditor;
    if (!auditor) return "The Blind reviewer is not set.";
    if (capability === "family") return auditorFamilyErrors(auditor, settings.roles.builder)[0] ?? `The Blind reviewer (${auditor.modelId}) is not from another model family than the Builder.`;
    if (capability === "audit") {
      const probe = findProbe(this.host.checks.probes, { role: "auditor", ...auditor });
      return `Blind reviewer (${auditor.modelId}) has not passed its check${probe?.status === "failed" ? ` — ${probe.detail.slice(0, 200)}` : ""}.`;
    }
    return `Blind reviewer (${auditor.modelId}) cannot cover ${capability}.`;
  }

  /** One tool-less classification call. It never enters the transcript or the model history. */
  async runRouterCall(live: Live, routeId: string, router: OrchestratorModel, effort: string | undefined, prompt: string, openTask: OpenTask | undefined, attachments: readonly { name: string; mediaType?: string }[], signal: AbortSignal): Promise<{ text: string; effort?: string }> {
    const { providerId } = splitModelId(router.modelId);
    const provider = resolveProvider(providerId, this.host.credentials);
    if (!provider) throw missingProvider(providerId, "Add it in Settings → Models.");
    const controller = new AbortController();
    const forwardAbort = () => controller.abort();
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", forwardAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), ROUTER_TIMEOUT_MS);
    timer.unref?.();
    const spent = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    const at = Date.now();
    let text = "";
    let reported = false;
    try {
      const envelope = routerEnvelope({
        prompt,
        mode: live.meta.mode,
        ...(attachments.length ? { attachmentNames: attachments } : {}),
        recent: this.recentTurns(live, prompt),
        ...(openTask ? { openTask: openTask.shape } : {}),
      });
      const listed = await this.host.models.listedFor(router.modelId);
      for await (const event of this.host.streamAuxiliaryChat({
        provider,
        modelId: router.modelId,
        system: { stable: ROUTER_SYSTEM, volatile: "" },
        messages: [{ role: "user", content: [{ type: "text", text: envelope }] }],
        tools: [],
        effort,
        listedReasoning: listed?.listedReasoning,
        listedEfforts: listed?.reasoningEfforts,
        listedImages: listed?.listedImages,
        listedOutput: listed?.listedOutput,
        signal: controller.signal,
        timeouts: { idleMs: this.host.limits.idleMs, firstEventMs: this.host.limits.firstEventMs, headersMs: this.host.limits.headersMs },
        fetchImpl: this.host.fetchImpl,
      })) {
        if (event.type === "text") text += event.delta;
        else if (event.type === "usage") {
          if (event.inputTokens != null) spent.input = event.inputTokens;
          if (event.outputTokens != null) spent.output = event.outputTokens;
          if (event.cacheReadTokens != null) spent.cacheRead = event.cacheReadTokens;
          if (event.cacheWriteTokens != null) spent.cacheWrite = event.cacheWriteTokens;
        } else if (event.type === "done") {
          this.host.accumulateUsage(live, spent);
          this.host.emitCall(this.host.surface(live), {
            callId: randomUUID(),
            routeId,
            role: "router",
            stage: "router",
            at,
            providerId: provider.id,
            modelId: router.modelId,
            ...(effort ? { effort } : {}),
            inputTokens: spent.input + spent.cacheRead + spent.cacheWrite,
            cachedTokens: spent.cacheRead + spent.cacheWrite,
            cacheReadTokens: spent.cacheRead,
            cacheWriteTokens: spent.cacheWrite,
            outputTokens: spent.output,
            ...(event.stopReason ? { stopReason: event.stopReason } : {}),
            durationMs: Date.now() - at,
            toolCalls: 0,
          });
          reported = true;
          if (isTruncatedStop(event.stopReason)) throw new Error("The routing response was cut off by a provider limit.");
          return { text, ...(effort ? { effort } : {}) };
        }
      }
      // streamChat throws when a stream closes without its end marker.
      return { text, ...(effort ? { effort } : {}) };
    } catch (error) {
      // A failed stream may already have reported billable usage. A completed
      // but truncated response was accounted for above, so do not count it twice.
      if (!reported && (spent.input || spent.output || spent.cacheRead || spent.cacheWrite)) {
        this.host.accumulateUsage(live, spent);
        this.host.emitCall(this.host.surface(live), {
          callId: randomUUID(), routeId, role: "router", stage: "router", at,
          providerId: provider.id, modelId: router.modelId,
          ...(effort ? { effort } : {}),
          inputTokens: spent.input + spent.cacheRead + spent.cacheWrite,
          cachedTokens: spent.cacheRead + spent.cacheWrite,
          cacheReadTokens: spent.cacheRead, cacheWriteTokens: spent.cacheWrite,
          outputTokens: spent.output, stopReason: "error", durationMs: Date.now() - at, toolCalls: 0,
        });
      }
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", forwardAbort);
    }
  }

  /** The tail of the conversation, with the prompt this turn is routing excluded. */
  recentTurns(live: Live, prompt: string): RouterRecentTurn[] {
    const messages = [...live.messages];
    const last = messages.at(-1);
    if (last?.role === "user" && this.host.userText(last) === prompt.trim()) messages.pop();
    const recent: RouterRecentTurn[] = [];
    for (let index = messages.length - 1; index >= 0 && recent.length < 4; index -= 1) {
      const message = messages[index];
      if (message.role === "user") {
        const text = this.host.userText(message);
        if (text && !isChecklistNote(text)) recent.unshift({ role: "user", text });
      } else if (message.role === "assistant") {
        const text = message.text.trim();
        if (text) recent.unshift({ role: "assistant", text });
      }
    }
    return recent;
  }
}
