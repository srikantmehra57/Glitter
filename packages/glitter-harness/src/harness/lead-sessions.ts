// The Orchestrator's Lead and Builder sessions, their stage prompts and calls, and the handoff records (plans, build reports, reviews).
import { missingProvider } from "./model-catalog.js";
import { resolveProvider, splitModelId } from "./providers.js";
import { isTruncatedStop, type AssistantMessage, type ChatMessage, type ImagePart, type SystemPrompt } from "./wire.js";
import { validateBuildReport, type BuildReport, type ContextPack, type OrchestratorPlan, type ReviewNotes } from "./orchestrator/handoffs.js";
import type {
  EffortTarget,
  OrchestratorModel,
  OrchestratorRole,
  OrchestratorStage,
  RouteRecord,
  RouteStageRecord,
} from "./orchestrator/types.js";

import {
  AUDIT_MAX_COMMANDS,
  AUDIT_OUTPUT_TAIL_CHARS,
  lineDelta,
  MAX_REPORT_DIFF_CHARS,
  linePatch,
  MAX_LEAD_SESSION_MESSAGES,
  MAX_LEAD_SESSION_CHARS,
  messageWeight,
  type BuildObservations,
  type HandoffItemKind,
  type Live,
  type CallResult,
} from "./host-shared.js";
import type { TurnKernel } from "./turn-kernel.js";

export class LeadSessions {
  constructor(private readonly host: TurnKernel) {}

  /** A tool-less, off-history call for a plan or review handoff. */
  async auxiliaryCall(input: {
    live: Live;
    signal: AbortSignal;
    routeId: string;
    record: RouteRecord;
    role: OrchestratorRole | "auditor";
    stage: OrchestratorStage;
    model: OrchestratorModel;
    effort: EffortTarget;
    system: SystemPrompt;
    messages: ChatMessage[];
  }): Promise<{ text: string; message: AssistantMessage }> {
    const modelId = input.model.modelId;
    const { providerId, model } = splitModelId(modelId);
    const provider = resolveProvider(providerId, this.host.credentials);
    if (!provider) throw missingProvider(providerId, "Add it in Settings → Models, or pick another model.");
    const effort = await this.host.effortFor(modelId, input.effort);
    const row: RouteStageRecord = { providerId, modelId, stage: input.stage, ...(effort ? { effectiveEffort: effort } : {}) };
    input.record.stages.push(row);
    const listed = await this.host.models.listedFor(modelId);
    const window = this.host.models.windowFor(provider.id, model, listed?.contextLimit);
    const { message, stopReason, effort: actual } = await this.host.callModel(
      input.live,
      provider,
      modelId,
      model,
      input.system,
      [],
      input.signal,
      window,
      listed?.listedReasoning,
      listed?.reasoningEfforts,
      listed?.listedImages,
      { routeId: input.routeId, role: input.role, stage: input.stage, ...(effort ? { effort } : {}) },
      { messages: input.messages, emitText: false, emitContext: false },
    );
    if (actual !== effort) {
      if (actual) row.effectiveEffort = actual;
      else delete row.effectiveEffort;
    }
    if (isTruncatedStop(stopReason)) throw new Error("The model's handoff was cut off by a provider limit.");
    return { text: message.text, message };
  }

  stageSystem(base: SystemPrompt, addition: string): SystemPrompt {
    return { stable: base.stable, volatile: [base.volatile, addition].filter(Boolean).join("\n\n") };
  }

  lastAssistantModel(messages: readonly ChatMessage[]): string | undefined {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message.role === "assistant" && message.modelId) return message.modelId;
    }
    return undefined;
  }

  /** Reset a role session when its model changed; provider-specific blocks must not cross models. */
  async ensureRoleSessions(live: Live) {
    const settings = live.meta.orchestrator;
    if (!settings) return;
    const leadUsed = this.lastAssistantModel(live.leadMessages);
    if (leadUsed && leadUsed !== settings.roles.lead.modelId) {
      await this.resetLeadSession(live);
      this.host.notice(live, "info", "The Lead model changed; its session starts fresh.");
    }
    if (live.builder) {
      const builderUsed = this.lastAssistantModel(live.builder.messages);
      if (builderUsed && builderUsed !== settings.roles.builder.modelId) {
        await this.endBuilderSession(live);
        this.host.notice(live, "info", "The Builder model changed; its plan session starts fresh.");
      }
    }
  }

  async appendLeadMessage(live: Live, message: ChatMessage) {
    live.leadMessages.push(message);
    await this.host.store.append(live.meta.sessionId, [{ type: "leadMessage", message }]);
    await this.trimLeadSession(live);
  }

  async trimLeadSession(live: Live) {
    const size = live.leadMessages.reduce((sum, message) => sum + messageWeight(message), 0);
    if (live.leadMessages.length <= MAX_LEAD_SESSION_MESSAGES && size <= MAX_LEAD_SESSION_CHARS) return;
    const keep = live.leadMessages.slice(-Math.floor(MAX_LEAD_SESSION_MESSAGES / 2));
    const note: ChatMessage = { role: "user", content: [{ type: "text", text: "[Earlier Lead session compacted; keep the current plan and latest reports in mind.]" }] };
    // Keep the same array: a read stage may be holding this reference while it appends.
    live.leadMessages.splice(0, live.leadMessages.length, note, ...keep);
    await this.host.store.append(live.meta.sessionId, [{ type: "leadReset" }, ...live.leadMessages.map((message) => ({ type: "leadMessage" as const, message }))]);
  }

  async resetLeadSession(live: Live) {
    if (!live.leadMessages.length) return;
    live.leadMessages = [];
    await this.host.store.append(live.meta.sessionId, [{ type: "leadReset" }]);
  }

  async endBuilderSession(live: Live) {
    const builder = live.builder;
    if (!builder) return;
    live.builder = undefined;
    await this.host.store.append(live.meta.sessionId, [{ type: "builderEnd", planId: builder.planId }]).catch(() => {});
  }

  async startBuilderSession(live: Live, planId: string, plan: OrchestratorPlan, seed: ChatMessage) {
    if (live.builder) await this.endBuilderSession(live);
    live.builder = { planId, plan, messages: [seed], observations: [] };
    await this.host.store.append(live.meta.sessionId, [{ type: "builderStart", planId, plan }, { type: "builderMessage", planId, message: seed }]);
  }

  async appendBuilderMessage(live: Live, message: ChatMessage) {
    if (!live.builder) return;
    live.builder.messages.push(message);
    await this.host.store.append(live.meta.sessionId, [{ type: "builderMessage", planId: live.builder.planId, message }]);
  }

  /** The thread stores only the neutral final answer, never the Builder's tool traffic. */
  async appendThreadAnswer(live: Live, text: string, modelId?: string) {
    if (!text.trim()) return;
    const message: ChatMessage = { role: "assistant", text, ...(modelId ? { modelId } : {}) };
    live.messages.push(message);
    await this.host.store.append(live.meta.sessionId, [{ type: "message", message }]);
  }

  async leadTurn(input: {
    live: Live;
    signal: AbortSignal;
    routeId: string;
    record: RouteRecord;
    stage: OrchestratorStage;
    model: OrchestratorModel;
    effort: EffortTarget;
    system: SystemPrompt;
    user: string;
    images?: ImagePart[];
  }): Promise<{ text: string; message: AssistantMessage }> {
    await this.ensureRoleSessions(input.live);
    const user: ChatMessage = { role: "user", content: [{ type: "text", text: input.user }, ...(input.images ?? [])] };
    const result = await this.auxiliaryCall({
      live: input.live,
      signal: input.signal,
      routeId: input.routeId,
      record: input.record,
      role: "lead",
      stage: input.stage,
      model: input.model,
      effort: input.effort,
      system: input.system,
      messages: [...input.live.leadMessages, user],
    });
    await this.appendLeadMessage(input.live, user);
    await this.appendLeadMessage(input.live, result.message);
    return { text: result.message.text, message: result.message };
  }

  collectObservation(collect: BuildObservations, result: CallResult, live?: Live) {
    const observation = result.observation;
    if (!observation) return;
    if (live?.builder) {
      live.builder.observations ??= [];
      live.builder.observations.push({
        ...(observation.path ? { path: observation.path } : {}),
        ...(observation.command ? { command: observation.command } : {}),
        ...(observation.exitCode !== undefined ? { exitCode: observation.exitCode } : {}),
        ...(observation.oldText !== undefined ? { oldText: observation.oldText } : {}),
        ...(observation.newText !== undefined ? { newText: observation.newText } : {}),
        ...(result.isError ? { isError: true } : {}),
        ...(result.output ? { output: result.output.split("\n")[0].slice(0, 300) } : {}),
      });
    }
    if (observation.path && (observation.oldText !== undefined || observation.newText !== undefined)) {
      const delta = lineDelta(observation.oldText ?? "", observation.newText ?? "");
      const current = collect.files.get(observation.path) ?? { added: 0, removed: 0 };
      collect.files.set(observation.path, { added: current.added + delta.added, removed: current.removed + delta.removed });
      const patch = linePatch(observation.path, observation.oldText ?? "", observation.newText ?? "");
      if (patch) collect.patches.push(patch);
    }
    if (observation.command && observation.exitCode !== undefined) {
      const output = result.output.length > AUDIT_OUTPUT_TAIL_CHARS ? `… ${result.output.slice(-AUDIT_OUTPUT_TAIL_CHARS)}` : result.output;
      collect.commands.push({ command: observation.command.slice(0, 500), exitCode: observation.exitCode, output });
      if (collect.commands.length > AUDIT_MAX_COMMANDS) collect.commands.shift();
      collect.checks.push({
        command: observation.command.slice(0, 500),
        status: observation.exitCode === 0 ? "passed" : "failed",
        ...(result.isError ? { detail: result.output.split("\n")[0].slice(0, 300) } : {}),
      });
    }
  }

  buildReport(observations: BuildObservations, answer: string): BuildReport {
    let added = 0;
    let removed = 0;
    for (const delta of observations.files.values()) {
      added += delta.added;
      removed += delta.removed;
    }
    const files = observations.files.size;
    const patch = observations.patches.join("\n");
    const diff = patch.length <= MAX_REPORT_DIFF_CHARS ? patch : `${patch.slice(0, MAX_REPORT_DIFF_CHARS - 100)}\n… (diff shortened)`;
    const report: BuildReport = {
      kind: "build-report",
      version: 1,
      summary: (answer.trim() || "The Builder finished without a final summary.").slice(0, 4_000),
      diffStat: files ? `${files} file${files === 1 ? "" : "s"} changed, +${added}/-${removed}` : "No file changes were recorded.",
      diff,
      checks: observations.checks,
      deviations: [],
      openQuestions: [],
    };
    const valid = validateBuildReport(report);
    if (!valid.ok) throw new Error(`The Builder's report could not be assembled: ${valid.errors.join(" ")}`);
    return valid.value;
  }

  /** Put a handoff document in the turn's trajectory and return its item id. A blind audit's review is marked `reviewer: "blind"`. */
  emitHandoff(live: Live, kind: HandoffItemKind, text: string, extra: { reviewer?: "blind" } = {}): string {
    const itemId = this.host.itemId(live, "orchestrator");
    this.host.emitItem(live, { itemId, kind, status: "completed", text: text.slice(0, 12_000), turnId: live.turnId, ...(extra.reviewer ? { reviewer: extra.reviewer } : {}) }, true);
    return itemId;
  }

  validateScoutPack(pack: ContextPack, toolsUsed: readonly string[]): string[] {
    const errors: string[] = [];
    if (!toolsUsed.length) errors.push("The scout must read at least one file.");
    const serialized = JSON.stringify(pack);
    if (serialized.length > this.host.tuning.scout.maxPackChars) errors.push(`The context pack is too large; keep it under ${this.host.tuning.scout.maxPackChars} characters.`);
    if (pack.excerpts.length > 20) errors.push("Use at most 20 excerpts.");
    const long = pack.excerpts.find((excerpt) => excerpt.text.length > this.host.tuning.scout.maxExcerptChars);
    if (long) errors.push(`The excerpt for ${long.path} is too long; keep each under ${this.host.tuning.scout.maxExcerptChars} characters.`);
    return errors;
  }

  planSummary(plan: OrchestratorPlan): string {    const lines = [
      `Goal: ${plan.goal}`,
      `Acceptance: ${plan.acceptanceCriteria.join("; ")}`,
      `Files: ${plan.fileTargets.map((target) => `${target.path}${target.intent ? ` — ${target.intent}` : ""}`).join("; ")}`,
      `Steps: ${plan.steps.map((step, index) => `${index + 1}. ${step.intent}${step.files.length ? ` (${step.files.join(", ")})` : ""}`).join(" ")}`,
    ];
    if (plan.checks.length) lines.push(`Checks: ${plan.checks.join("; ")}`);
    if (plan.constraints.length) lines.push(`Constraints: ${plan.constraints.join("; ")}`);
    if (plan.risks.length) lines.push(`Risks: ${plan.risks.join("; ")}`);
    if (plan.askLeadIf.length) lines.push(`Ask the Lead if: ${plan.askLeadIf.join("; ")}`);
    return lines.join("\n");
  }

  reportSummary(report: BuildReport, label: string): string {
    const checks = report.checks.length
      ? `Checks: ${report.checks.map((check) => `${check.command} — ${check.status}${check.detail ? ` (${check.detail})` : ""}`).join("; ")}`
      : "Checks: none recorded";
    const lines = [`${label}: ${report.summary}`, report.diffStat, checks];
    if (report.deviations.length) lines.push(`Deviations: ${report.deviations.join("; ")}`);
    if (report.openQuestions.length) lines.push(`Open questions: ${report.openQuestions.join("; ")}`);
    return lines.join("\n");
  }

  reviewSummary(notes: ReviewNotes): string {
    return [`Review: ${notes.outcome}`, ...(notes.fixes.length ? [`Fixes: ${notes.fixes.join("; ")}`] : [])].join("\n");
  }
}
