// The staged Lead-guided turn: plan, build, review and, in Output mode, one repair.
import { randomUUID } from "node:crypto";
import { HARNESS_NAME } from "./identity.js";
import { type TurnContributions } from "./registry.js";
import { planReviewQuestion, type Asked } from "./questions.js";
import { canonicalize } from "./tools.js";
import { type ChatMessage, type ImagePart, type SystemPrompt, type ToolCall, type ToolSchema } from "./wire.js";
import { ASK_LEAD_TOOL, LEAD_CONSULT_INSTRUCTIONS, leadConsultPrompt, stuckConsultPrompt } from "./orchestrator/consult.js";
import { parseAuditNotes, parseContextPack, parsePlan, parseReviewNotes, type BuildReport, type ContextPack, type OrchestratorPlan, type ReviewNotes } from "./orchestrator/handoffs.js";
import { AUDIT_INSTRUCTIONS, auditAsReview, auditCounts, auditPrompt, auditReferences, auditRetryPrompt, auditSummary, type AuditEvidence } from "./orchestrator/audit.js";
import { modelFamily } from "./orchestrator/families.js";
import { planMarkdown } from "./orchestrator/plan-mode.js";
import { builderInstructions, LEAD_PLAN_INSTRUCTIONS, LEAD_PLAN_READ_INSTRUCTIONS, LEAD_REVIEW_INSTRUCTIONS, leadExecutionNote, leadPlanPrompt, leadPlanReadPrompt, leadPlanRetryPrompt, leadReviewPrompt, repairInstructions } from "./orchestrator/prompts.js";
import { SCOUT_INSTRUCTIONS, scoutPackSummary, scoutPrompt, scoutRetryPrompt } from "./orchestrator/scout.js";
import { createStuckState, observeStuck, planChecksSignal, rearmStuck, stepLimitSignal, type StuckObservation, type StuckSignal } from "./orchestrator/stuck.js";
import { neutralEntries, threadBrief } from "./orchestrator/transcript.js";
import type {
  EffortTarget,
  OrchestratorModel,
  OrchestratorRole,
  OrchestratorSettings,
  OrchestratorStage,
  RoutePolicyDecision,
  RouteRecord,
  RouteStageRecord,
  RouterAssessment,
} from "./orchestrator/types.js";

import {
  browserErrorLines,
  type StageRoute,
  type BuildObservations,
  type Live,
  type CallResult,
} from "./host-shared.js";
import type { TurnKernel } from "./turn-kernel.js";

type LeadGuidedInput = {
  live: Live;
  turn: TurnContributions;
  turnId: string;
  prompt: string;
  system: SystemPrompt;
  signal: AbortSignal;
  routeId: string;
  record: RouteRecord;
  decision: RoutePolicyDecision;
  settings: OrchestratorSettings;
  assessment?: RouterAssessment;
  stepCap: number;
  active: Set<string>;
  offered: () => readonly ToolSchema[];
};

type TurnOutcome = { text: string; capped: boolean; asked: boolean };
/** A stage that ends the turn early hands back the outcome; `run` returns it unchanged. */
type Exit = { done: TurnOutcome };
type Approved = NonNullable<Live["approvedPlan"]>;
type Resumed = NonNullable<Live["builder"]>;
type StageContext = { step: number; stepsLeft: number; calls: readonly ToolCall[] };

type StageOptions = {
  role: OrchestratorRole;
  stage: OrchestratorStage;
  model: OrchestratorModel;
  effort: EffortTarget;
  system: SystemPrompt;
  collect?: BuildObservations;
  /** Builder and repair stages may ask the Lead within the goal's budget. */
  consult?: boolean;
  /** A Builder stage uses its own fresh/resumed session. */
  history?: { messages: ChatMessage[]; push: (message: ChatMessage) => Promise<void> };
  questionTarget?: "builder";
};

export class LeadGuidedRunner {
  constructor(private readonly host: TurnKernel) {}

  /**
   * The staged Lead-guided turn: plan, build, review and, in Output mode, one
   * repair. Each stage keeps its own route row; only the builder and repair
   * loops add to the thread's message history, so the plan and review calls
   * never become part of another model's conversation.
   */
  async runLeadGuided(input: LeadGuidedInput): Promise<TurnOutcome> {
    return new LeadGuidedTurn(this.host, input).run();
  }
}

/**
 * One Lead-guided turn. The fields are the state its stages share: the step
 * budget every `stage()` call spends, the answer so far, the consult budget,
 * the stuck detector, the build observations and whether the Builder session
 * is ours to close.
 */
class LeadGuidedTurn {
  private readonly live: Live;
  private readonly record: RouteRecord;
  private readonly decision: RoutePolicyDecision;
  private readonly settings: OrchestratorSettings;
  private readonly signal: AbortSignal;
  private readonly lead: OrchestratorModel;
  private readonly builder: OrchestratorModel;
  private remaining: number;
  private capped = false;
  private text = "";
  private consultsLeft: number;
  private readonly stuckState = createStuckState();
  private builderTouched = false;
  private builderOpen = false;
  /** Blind audits run so far this turn: the first review, then the one after a repair. */
  private auditRound = 0;
  private readonly observations: BuildObservations = { files: new Map(), checks: [], patches: [], commands: [] };
  // Set by `run` before the stages that read them.
  private objective = "";
  private brief = "";
  private planImages: ImagePart[] = [];
  private plan!: OrchestratorPlan;
  private consultSystem!: SystemPrompt;
  private builderHistory!: { messages: ChatMessage[]; push: (message: ChatMessage) => Promise<void> };

  constructor(private readonly host: TurnKernel, private readonly input: LeadGuidedInput) {
    this.live = input.live;
    this.record = input.record;
    this.decision = input.decision;
    this.settings = input.settings;
    this.signal = input.signal;
    this.lead = input.settings.roles.lead;
    this.builder = input.settings.roles.builder;
    this.remaining = input.stepCap;
    this.consultsLeft = input.decision.consultBudget;
  }

  async run(): Promise<TurnOutcome> {
    const { live } = this;
    this.objective = this.input.prompt.trim() || neutralEntries(live.messages).filter((entry) => entry.kind === "user").at(-1)?.text || "The current request.";
    this.brief = threadBrief({ ...(live.meta.title ? { title: live.meta.title } : {}), objective: this.objective, transcript: neutralEntries(live.messages) });
    const images = this.host.currentImages(live);
    await this.host.ensureRoleSessions(live);
    this.planImages = this.host.missingLeadImages(live, images);

    // A question needs no plan: the Lead answers it directly.
    if (this.input.assessment?.taskKind === "question") return this.answerQuestion();

    const approved = live.approvedPlan;
    const resumed = live.builder;
    // The plan call carries the image on a fresh plan; an approved or resumed
    // plan still needs it in the Lead's session for review and consults. Skip
    // an image the session already holds, so an approval does not duplicate it.
    if (this.planImages.length && (approved || resumed)) {
      await this.host.appendLeadMessage(live, { role: "user", content: [{ type: "text", text: "The current request includes this attachment." }, ...this.planImages] });
    }
    const scoutPack = this.decision.scout && !resumed && !approved ? await this.scout() : undefined;
    const planned = await this.makePlan(scoutPack, approved, resumed);
    if (planned.done) return planned.done;
    this.plan = planned.plan;
    if (!approved && !resumed) this.record.references.plan = this.host.emitHandoff(live, "orchestratorPlan", this.host.planSummary(this.plan));

    // Plan mode stops at the Lead's plan: the Builder starts only after the
    // user approves the same card a model's exit_plan_mode call produces.
    if (live.meta.mode === "plan" && !approved && !resumed) return this.parkPlanReview();

    await this.openBuilder(resumed);
    const built = await this.build();
    if (built) return built.done;
    const reviewed = await this.reviewAndRepair();
    if (reviewed) return reviewed.done;
    return this.finish();
  }

  private outcome(text: string, asked: boolean): TurnOutcome {
    return { text, capped: this.capped, asked };
  }

  /** One tool stage within the turn's remaining step budget, with its own route row. */
  private async stage(options: StageOptions) {
    if (this.remaining <= 0) throw new Error(`${HARNESS_NAME} reached this turn's step limit before the next stage could start.`);
    const effort = await this.host.effortFor(options.model.modelId, options.effort);
    const row: RouteStageRecord = { providerId: options.model.providerId, modelId: options.model.modelId, stage: options.stage, ...(effort ? { effectiveEffort: effort } : {}) };
    this.record.stages.push(row);
    const route: StageRoute = { routeId: this.input.routeId, record: row, role: options.role, stage: options.stage, model: options.model, ...(effort ? { effort } : {}) };
    const run = await this.host.runStageLoop(this.live, this.input.turn, {
      turnId: this.input.turnId,
      system: options.system,
      signal: this.signal,
      stepCap: this.remaining,
      noticeCap: this.input.stepCap,
      active: this.input.active,
      offered: this.input.offered,
      stage: route,
      ...(options.collect ? { collect: options.collect } : {}),
      ...(options.consult ? {
        askLead: (call: ToolCall) => this.askLead(call),
        toolSchemas: () => [...this.input.offered(), ASK_LEAD_TOOL],
        afterTools: (results: readonly CallResult[], context: StageContext) => this.afterTools(results, context),
      } : {}),
      ...(options.history ? { history: options.history } : {}),
      ...(options.questionTarget ? { questionTarget: options.questionTarget } : {}),
    });
    this.remaining = Math.max(0, this.remaining - run.steps);
    if (run.capped) this.capped = true;
    return run;
  }

  private async answerQuestion(): Promise<TurnOutcome> {
    const { live, record, lead } = this;
    live.activeModelId = lead.modelId;
    const run = await this.stage({ role: "lead", stage: "lead", model: lead, effort: this.decision.efforts.lead ?? "highest", system: this.host.stageSystem(this.input.system, leadExecutionNote("question")) });
    record.executedShape = "lead-only";
    record.reasonCodes.push("execution:lead-question");
    return this.outcome(run.text, run.asked);
  }

  /** The optional Small-role scout: a read-only context pack for the Lead's plan. */
  private async scout(): Promise<ContextPack | undefined> {
    const { live, record, signal, input } = this;
    let scoutPack: ContextPack | undefined;
    const small = this.settings.roles.small;
    try {
      const probe = await this.host.checks.orchestratorReadProbe({ modelId: small.modelId, signal });
      if (!probe.ok) {
        this.host.reason(record, "scout:unavailable");
        record.fallbacks.push("scout:unavailable");
        this.host.notice(live, "info", `Scouting was skipped: ${probe.detail}`);
      } else {
        const scoutMessages: ChatMessage[] = [];
        const scoutHistory = { messages: scoutMessages, push: async (message: ChatMessage) => { scoutMessages.push(message); } };
        const scoutSystem = this.host.stageSystem(input.system, SCOUT_INSTRUCTIONS);
        const runScout = (briefText: string) => this.host.runReadOnlyStage({
          live,
          turn: input.turn,
          turnId: input.turnId,
          signal,
          routeId: input.routeId,
          record,
          role: "small",
          stage: "scout",
          model: small,
          effort: "low",
          system: scoutSystem,
          brief: briefText,
          maxSteps: this.host.tuning.scout.maxReadCalls,
          maxChars: this.host.tuning.scout.maxPackChars,
          history: scoutHistory,
        });
        let run = await runScout(scoutPrompt({ brief: this.brief, maxPackChars: this.host.tuning.scout.maxPackChars, maxExcerptChars: this.host.tuning.scout.maxExcerptChars }));
        let parsed = parseContextPack(run.text);
        let errors = parsed.ok ? this.host.validateScoutPack(parsed.value, run.toolsUsed) : parsed.errors;
        if (errors.length) {
          run = await runScout(scoutRetryPrompt(errors));
          parsed = parseContextPack(run.text);
          errors = parsed.ok ? this.host.validateScoutPack(parsed.value, run.toolsUsed) : parsed.errors;
        }
        if (parsed.ok && !errors.length) {
          scoutPack = parsed.value;
          record.references.contextPack = this.host.emitHandoff(live, "orchestratorContextPack", scoutPackSummary(scoutPack));
          this.host.reason(record, "scout:used");
        } else {
          this.host.reason(record, "scout:invalid");
          record.fallbacks.push("scout:invalid");
          this.host.notice(live, "warning", `Scouting did not produce a usable context pack: ${errors.join(" ")}`);
        }
      }
    } catch (error) {
      if (signal.aborted) throw error;
      this.host.reason(record, "scout:unavailable");
      record.fallbacks.push("scout:unavailable");
      this.host.notice(live, "warning", `Scouting was skipped: ${error instanceof Error ? error.message : String(error)}`);
    }
    return scoutPack;
  }

  /**
   * The plan this turn builds: the resumed Builder's, the one the user
   * approved, or a fresh Lead plan (with reads when tuned) and one retry. Two
   * rejected plans hand the turn to the Lead, as the plan stage specifies.
   */
  private async makePlan(scoutPack: ContextPack | undefined, approved: Approved | undefined, resumed: Resumed | undefined): Promise<{ plan: OrchestratorPlan; done?: undefined } | Exit> {
    const { live, record, signal, input, decision, lead } = this;
    let plan: ReturnType<typeof parsePlan> | undefined;
    if (resumed) {
      // A user answer continued the same plan; keep the Builder's own session.
      plan = { ok: true, value: resumed.plan };
      record.reasonCodes.push("execution:resumed-builder");
      record.references.plan = resumed.planId;
    } else if (approved) {
      plan = { ok: true, value: approved.plan };
      record.reasonCodes.push("execution:approved-plan");
      if (approved.itemId) record.references.plan = approved.itemId;
    } else {
      const planBrief = scoutPack ? `${this.brief}\n\nScout context pack (read-only excerpts):\n${JSON.stringify(scoutPack)}` : this.brief;
      const reads = this.host.tuning.leadReads[this.settings.goal];
      let readAttempted = false;
      if (reads.calls > 0 && reads.chars > 0) {
        try {
          const probe = await this.host.checks.orchestratorReadProbe({ modelId: lead.modelId, signal });
          if (!probe.ok) {
            this.host.reason(record, "lead-read:unavailable");
            record.fallbacks.push("lead-read:unavailable");
            this.host.notice(live, "info", `Lead reads were skipped: ${probe.detail}`);
          } else {
            readAttempted = true;
            const readSystem = this.host.stageSystem(input.system, LEAD_PLAN_READ_INSTRUCTIONS);
            const leadHistory = { messages: live.leadMessages, push: (message: ChatMessage) => this.host.appendLeadMessage(live, message) };
            const runPlan = (text: string, withImages = false) => this.host.runReadOnlyStage({
              live,
              turn: input.turn,
              turnId: input.turnId,
              signal,
              routeId: input.routeId,
              record,
              role: "lead",
              stage: "lead-plan",
              model: lead,
              effort: decision.efforts.lead ?? "high",
              system: readSystem,
              brief: text,
              ...(withImages && this.planImages.length ? { images: this.planImages } : {}),
              maxSteps: reads.calls,
              maxChars: reads.chars,
              history: leadHistory,
            });
            const first = await runPlan(leadPlanReadPrompt(planBrief, reads.calls, reads.chars), true);
            plan = parsePlan(first.text);
            if (!plan.ok) {
              this.host.reason(record, "plan:retry");
              const retry = await runPlan(leadPlanRetryPrompt(plan.errors));
              plan = parsePlan(retry.text);
            }
          }
        } catch (error) {
          if (signal.aborted) throw error;
          readAttempted = false;
          this.host.reason(record, "lead-read:unavailable");
          record.fallbacks.push("lead-read:unavailable");
          this.host.notice(live, "warning", `Lead reads failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (!readAttempted) {
        const leadPlanSystem = this.host.stageSystem(input.system, LEAD_PLAN_INSTRUCTIONS);
        const first = await this.host.leadTurn({
          live,
          signal,
          routeId: input.routeId,
          record,
          stage: "lead-plan",
          model: lead,
          effort: decision.efforts.lead ?? "high",
          system: leadPlanSystem,
          user: leadPlanPrompt(planBrief),
          ...(this.planImages.length ? { images: this.planImages } : {}),
        });
        plan = parsePlan(first.text);
        if (!plan.ok) {
          this.host.reason(record, "plan:retry");
          const retry = await this.host.leadTurn({
            live,
            signal,
            routeId: input.routeId,
            record,
            stage: "lead-plan",
            model: lead,
            effort: decision.efforts.lead ?? "high",
            system: leadPlanSystem,
            user: leadPlanRetryPrompt(plan.errors),
          });
          plan = parsePlan(retry.text);
        }
      }
    }

    // Two rejected plans: the Lead does the work itself, as the plan specifies.
    if (!plan) throw new Error("The Lead plan stage did not produce a result.");
    if (!plan.ok) {
      live.activeModelId = lead.modelId;
      const run = await this.stage({ role: "lead", stage: "lead", model: lead, effort: "highest", system: this.host.stageSystem(input.system, leadExecutionNote("plan-invalid")) });
      record.executedShape = "lead-only";
      record.executionFallback = "plan-invalid";
      record.reasonCodes.push("execution:plan-invalid");
      record.fallbacks.push("plan:invalid");
      return { done: this.outcome(run.text, run.asked) };
    }
    return { plan: plan.value };
  }

  /** Plan mode: present the plan in the review card and end the turn asking. */
  private async parkPlanReview(): Promise<TurnOutcome> {
    const { live, record, plan } = this;
    const markdown = planMarkdown(plan);
    const call: ToolCall = { id: `plan-${randomUUID()}`, name: "exit_plan_mode", input: { plan: markdown, orchestratorPlan: plan } };
    const message: ChatMessage = { role: "assistant", text: "", toolCalls: [call], modelId: this.lead.modelId };
    live.messages.push(message);
    await this.host.store.append(live.meta.sessionId, [{ type: "message", message }]);
    const item = this.host.toolBase(live, call, { plan: markdown });
    live.pendingPlan = { plan, markdown, ...(record.references.plan ? { itemId: record.references.plan } : {}) };
    this.host.emitItem(live, { ...item, status: "inProgress" });
    const asked: Asked = { questions: [planReviewQuestion(markdown)], intent: { kind: "planReview", plan: markdown } };
    await this.host.parkQuestion(live, this.input.turnId, [{ id: call.id, name: call.name, output: "", question: asked, item }]);
    record.executedShape = "lead-guided";
    record.reasonCodes.push("execution:plan-review");
    return this.outcome("", true);
  }

  /** The Builder's own session (fresh, or the resumed one) and any observations it already made. */
  private async openBuilder(resumed: Resumed | undefined) {
    const { live, record } = this;
    this.consultSystem = this.host.stageSystem(this.input.system, LEAD_CONSULT_INSTRUCTIONS);
    const planId = resumed ? resumed.planId : record.references.plan ?? `plan-${randomUUID()}`;
    this.builderTouched = Boolean(resumed);
    this.builderOpen = false;
    if (!resumed) {
      const seed: ChatMessage = {
        role: "user",
        content: [{ type: "text", text: `Execute the Lead's plan.\n\n${threadBrief({ ...(live.meta.title ? { title: live.meta.title } : {}), objective: this.objective, transcript: neutralEntries(live.messages) })}` }],
      };
      await this.host.startBuilderSession(live, planId, this.plan, seed);
      this.builderTouched = true;
    }
    this.builderHistory = { messages: live.builder!.messages, push: (message: ChatMessage) => this.host.appendBuilderMessage(live, message) };
    for (const earlier of resumed?.observations ?? []) {
      this.host.collectObservation(this.observations, {
        id: "resumed",
        name: "resumed",
        output: earlier.output ?? "",
        ...(earlier.isError ? { isError: true } : {}),
        observation: {
          ...(earlier.path ? { path: earlier.path } : {}),
          ...(earlier.command ? { command: earlier.command } : {}),
          ...(earlier.exitCode !== undefined ? { exitCode: earlier.exitCode } : {}),
          ...(earlier.oldText !== undefined ? { oldText: earlier.oldText } : {}),
          ...(earlier.newText !== undefined ? { newText: earlier.newText } : {}),
        },
      });
    }
  }

  /** End the Builder session unless a question leaves it open for the answer. */
  private async closeBuilder() {
    if (this.builderTouched && !this.builderOpen) await this.host.endBuilderSession(this.live);
  }

  /** An explicit `ask_lead` call from the Builder, within the consult budget. */
  private async askLead(call: ToolCall): Promise<CallResult> {
    const { live, record, signal, input, decision } = this;
    const question = typeof call.input.question === "string" ? call.input.question.trim() : "";
    const excerpt = typeof call.input.excerpt === "string" ? call.input.excerpt.trim() : "";
    const base = this.host.toolBase(live, call, call.input);
    const refuse = (output: string): CallResult => {
      this.host.emitItem(live, { ...base, status: "failed", failureReason: output, visibleOutput: output }, true);
      return { id: call.id, name: call.name, output, isError: true };
    };
    if (!question) return refuse("ask_lead needs a question.");
    if (question.length > 4_000) return refuse("The question is too long; keep it under 4,000 characters.");
    if (excerpt.length > 20_000) return refuse("The excerpt is too long; keep it under 20,000 characters.");
    if (this.consultsLeft <= 0) {
      this.host.reason(record, "consult:budget-exhausted");
      return refuse("No Lead consults remain for this turn. Continue with the plan, or finish and explain what is blocked.");
    }
    this.consultsLeft -= 1;
    record.consultCount += 1;
    this.host.reason(record, "consult:explicit");
    this.host.emitItem(live, { ...base, status: "inProgress" });
    try {
      const answer = await this.host.leadTurn({
        live,
        signal,
        routeId: input.routeId,
        record,
        stage: "consult",
        model: this.lead,
        effort: decision.efforts.lead ?? "high",
        system: this.consultSystem,
        user: leadConsultPrompt({ plan: this.plan, question, ...(excerpt ? { excerpt } : {}) }),
      });
      const guidance = answer.text.trim().slice(0, 8_000) || "The Lead returned no guidance.";
      this.host.emitItem(live, { ...base, status: "completed", visibleOutput: guidance }, true);
      return { id: call.id, name: call.name, output: guidance };
    } catch (error) {
      if (signal.aborted) throw error;
      this.host.reason(record, "consult:unavailable");
      record.fallbacks.push("consult:unavailable");
      return refuse(`The Lead could not answer: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** After each Builder step: watch for stuck signals and consult the Lead automatically. */
  private async afterTools(results: readonly CallResult[], context: StageContext) {
    const { live, record, signal, input, decision, stuckState } = this;
    const asked = results.some((result) => result.name === ASK_LEAD_TOOL.name);
    let stuck: StuckSignal | undefined;
    for (const [index, result] of results.entries()) {
      if (result.name === ASK_LEAD_TOOL.name) continue;
      const call = context.calls[index];
      const observation: StuckObservation = {
        ...result.observation,
        ...(call ? { tool: call.name, inputKey: JSON.stringify(canonicalize(call.input)) } : {}),
        ...(result.isError ? { failed: true, detail: (result.output.split("\n")[0] ?? result.output).slice(0, 300) } : {}),
        ...(call && typeof call.input.path === "string" && !result.observation?.path ? { path: call.input.path } : {}),
      };
      const found = observeStuck(stuckState, observation, this.host.tuning.stuck, context.step);
      if (!stuck && found) stuck = found;
    }
    if (asked) return;
    if (context.stepsLeft <= 0) return;
    stuck ??= planChecksSignal(stuckState, this.plan.checks, context.stepsLeft, this.host.tuning.stuck);
    stuck ??= stepLimitSignal(stuckState, context.stepsLeft, this.host.tuning.stuck.stepLimitStepsLeft);
    if (!stuck) return;
    this.host.reason(record, `stuck:${stuck.code}`);
    if (this.consultsLeft <= 0) return;
    this.consultsLeft -= 1;
    record.consultCount += 1;
    this.host.reason(record, `consult:auto:${stuck.code}`);
    const evidence = [
      ...stuckState.recentFailures,
      ...(stuckState.editedPaths.size ? [`Edited: ${[...stuckState.editedPaths].slice(-6).join(", ")}`] : []),
    ].join("\n");
    this.host.notice(live, "info", `The Builder looks stuck (${stuck.code}); the Lead was consulted.`);
    try {
      const answer = await this.host.leadTurn({
        live,
        signal,
        routeId: input.routeId,
        record,
        stage: "consult",
        model: this.lead,
        effort: decision.efforts.lead ?? "high",
        system: this.consultSystem,
        user: stuckConsultPrompt({ plan: this.plan, reason: stuck.detail, ...(evidence ? { evidence } : {}) }),
      });
      const guidance = answer.text.trim();
      if (!guidance) {
        this.host.notice(live, "warning", "The Lead returned no guidance for the stuck check.");
        return;
      }
      this.host.emitHandoff(live, "orchestratorConsult", `Automatic consult · ${stuck.code}\n${guidance.slice(0, 8_000)}`);
      const message: ChatMessage = { role: "user", content: [{ type: "text", text: `Lead guidance (automatic consult · ${stuck.code}):\n${guidance.slice(0, 8_000)}` }] };
      if (live.builder) await this.host.appendBuilderMessage(live, message);
      else {
        live.messages.push(message);
        await this.host.store.append(live.meta.sessionId, [{ type: "message", message }]);
      }
      // One further attempt may ask again; the first consult is never repeated without new work.
      rearmStuck(stuckState, stuck.code);
    } catch (error) {
      if (signal.aborted) throw error;
      this.host.reason(record, "consult:unavailable");
      record.fallbacks.push("consult:unavailable");
      this.host.notice(live, "warning", `The Lead could not answer the stuck check: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** The Builder failed: the Lead takes over and completes the plan in this turn. */
  private async takeOver(reason: string, builtText: string): Promise<TurnOutcome> {
    const { live, record, lead } = this;
    record.takeovers.push(`builder:${reason}`.slice(0, 300));
    record.reasonCodes.push("execution:takeover");
    live.activeModelId = lead.modelId;
    await this.host.endBuilderSession(live);
    this.builderOpen = false;
    const note = [
      builderInstructions(this.plan),
      `The Builder could not finish: ${reason}`,
      "Take over and complete the plan yourself. State what changed and what you checked.",
    ].join("\n\n");
    const run = await this.stage({ role: "lead", stage: "takeover", model: lead, effort: "highest", system: this.host.stageSystem(this.input.system, note) });
    record.executedShape = "lead-guided";
    return this.outcome(run.text || builtText, run.asked);
  }

  /**
   * A Builder stage (build or repair) threw: a stop closes the session and
   * rethrows; otherwise the Lead takes over when the goal allows it, or the
   * session closes and the error stands.
   */
  private async builderFailed(error: unknown): Promise<Exit> {
    if (this.signal.aborted) { await this.closeBuilder(); throw error; }
    if (this.decision.builderFailure === "takeover") return { done: await this.takeOver(error instanceof Error ? error.message : String(error), this.text) };
    await this.closeBuilder();
    throw error;
  }

  /**
   * After a Builder stage: a stop keeps the work, a question leaves the
   * session open for the answer. Undefined means the turn goes on.
   */
  private async builderStopped(run: { cancelled?: boolean; asked: boolean }): Promise<Exit | undefined> {
    if (run.cancelled) {
      if (this.text.trim()) await this.host.appendThreadAnswer(this.live, this.text, this.builder.modelId);
      await this.closeBuilder();
      this.record.executedShape = "lead-guided";
      return { done: this.outcome(this.text, false) };
    }
    if (run.asked) {
      this.builderOpen = true;
      this.record.executedShape = "lead-guided";
      return { done: this.outcome(this.text, true) };
    }
    return undefined;
  }

  /** The build stage. Returns an exit when the turn ends here. */
  private async build(): Promise<Exit | undefined> {
    const { live, record, builder, decision } = this;
    live.activeModelId = builder.modelId;
    const builderSystem = this.host.stageSystem(this.input.system, builderInstructions(this.plan));
    let build: Awaited<ReturnType<LeadGuidedTurn["stage"]>>;
    try {
      build = await this.stage({ role: "builder", stage: "builder", model: builder, effort: decision.efforts.builder ?? "highest", system: builderSystem, collect: this.observations, consult: true, history: this.builderHistory, questionTarget: "builder" });
    } catch (error) {
      return this.builderFailed(error);
    }
    this.text = build.text;
    const stopped = await this.builderStopped(build);
    if (stopped) return stopped;
    if (build.capped) {
      // The Builder spent the turn's step budget, so there is no budget left
      // for a takeover in this turn. Stop with the work that exists.
      if (this.text.trim()) await this.host.appendThreadAnswer(live, this.text, builder.modelId);
      await this.closeBuilder();
      this.host.notice(live, "warning", "The Builder hit the turn's step limit before finishing. Send a message to continue.");
      record.executedShape = "lead-guided";
      return { done: this.outcome(this.text, false) };
    }
    return undefined;
  }

  /**
   * One review of the build: the Blind reviewer's audit when the policy chose
   * one, otherwise the Lead's own. Undefined when it is unusable or unavailable.
   */
  private async review(answer: string, report: BuildReport): Promise<ReviewNotes | undefined> {
    if (this.decision.audit) return this.audit(report);
    const { live, record, signal, input, decision } = this;
    const reviewSystem = this.host.stageSystem(input.system, LEAD_REVIEW_INSTRUCTIONS);
    try {
      const reviewRaw = await this.host.leadTurn({
        live,
        signal,
        routeId: input.routeId,
        record,
        stage: "review",
        model: this.lead,
        effort: decision.efforts.lead ?? "high",
        system: reviewSystem,
        user: leadReviewPrompt({ plan: this.plan, report, answer }),
      });
      const notes = parseReviewNotes(reviewRaw.text);
      if (!notes.ok) {
        this.host.reason(record, "review:invalid");
        record.fallbacks.push("review:invalid");
        this.host.notice(live, "warning", "The Lead's review could not be read, so the build stands without review notes.");
        return undefined;
      }
      record.reviewCount += 1;
      this.host.reason(record, `review:${notes.value.outcome}`);
      record.references.reviewNotes = this.host.emitHandoff(live, "orchestratorReview", this.host.reviewSummary(notes.value));
      return notes.value;
    } catch (error) {
      if (signal.aborted) throw error;
      this.host.reason(record, "review:unavailable");
      record.fallbacks.push("review:unavailable");
      this.host.notice(live, "warning", `The Lead could not review the build: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  /** The evidence the Blind reviewer judges, all of it recorded by the harness. */
  private auditEvidence(report: BuildReport): AuditEvidence {
    const { live } = this;
    const found = this.host.limits.browserErrors?.({ sessionId: live.meta.sessionId, turnId: this.input.turnId, workspaceRoot: live.meta.workspaceRoot });
    return {
      request: this.objective,
      plan: { goal: this.plan.goal, acceptanceCriteria: this.plan.acceptanceCriteria, constraints: this.plan.constraints },
      files: [...this.observations.files].map(([path, delta]) => ({ path, ...delta })),
      diff: report.diff,
      commands: this.observations.commands,
      ...(found ? { browserErrors: browserErrorLines(found) } : {}),
    };
  }

  /**
   * The Blind reviewer's audit: a fresh call outside every session, on the
   * recorded evidence only (`auditEvidence`), with the request's images. A
   * reply that fails validation gets one retry naming the errors. An audit that
   * stays unreadable or cannot run leaves the build standing with a warning,
   * never a review by the Lead of its own plan.
   */
  private async audit(report: BuildReport): Promise<ReviewNotes | undefined> {
    const { live, record, signal, input, decision } = this;
    const auditor = this.settings.roles.auditor;
    if (!auditor) return undefined;
    const round: 1 | 2 = this.auditRound === 0 ? 1 : 2;
    this.auditRound += 1;
    const families = { family: modelFamily(auditor.modelId) ?? "unknown", builderFamily: modelFamily(this.builder.modelId) ?? "unknown" };
    const entry = (outcome: "pass" | "changes-required" | "invalid" | "unavailable", counts = { met: 0, unmet: 0, unverified: 0 }, reference?: string) => {
      record.audits ??= [];
      record.audits.push({ providerId: auditor.providerId, modelId: auditor.modelId, round, ...families, outcome, ...counts, ...(reference ? { reference } : {}) });
    };
    const evidence = this.auditEvidence(report);
    const options = { criteria: this.plan.acceptanceCriteria.length, references: auditReferences(evidence) };
    const call = (messages: ChatMessage[]) => this.host.auxiliaryCall({
      live,
      signal,
      routeId: input.routeId,
      record,
      role: "auditor",
      stage: "audit",
      model: auditor,
      effort: decision.efforts.lead ?? "high",
      // The stable base keeps the workspace's instruction files; no volatile thread state.
      system: { stable: input.system.stable, volatile: AUDIT_INSTRUCTIONS },
      messages,
    });
    const first: ChatMessage = { role: "user", content: [{ type: "text", text: auditPrompt(evidence) }, ...this.host.currentImages(live)] };
    try {
      let reply = await call([first]);
      let notes = parseAuditNotes(reply.text, options);
      if (!notes.ok) {
        reply = await call([first, reply.message, { role: "user", content: [{ type: "text", text: auditRetryPrompt(notes.errors) }] }]);
        notes = parseAuditNotes(reply.text, options);
      }
      if (!notes.ok) {
        this.host.reason(record, "audit:invalid");
        record.fallbacks.push("audit:invalid");
        entry("invalid");
        this.host.notice(live, "warning", "The Blind reviewer's audit could not be read, so the build stands without review notes.");
        return undefined;
      }
      record.reviewCount += 1;
      this.host.reason(record, `audit:${notes.value.outcome}`);
      const reference = this.host.emitHandoff(live, "orchestratorReview", auditSummary(notes.value, this.plan.acceptanceCriteria, auditor.modelId), { reviewer: "blind" });
      live.turnAudit = {
        turnId: input.turnId,
        modelId: auditor.modelId,
        criteria: [...notes.value.criteria].sort((left, right) => left.index - right.index).map((entry) => ({ criterion: this.plan.acceptanceCriteria[entry.index] ?? "", verdict: entry.verdict, evidence: entry.evidence })),
      };
      record.references.reviewNotes = reference;
      entry(notes.value.outcome, auditCounts(notes.value), reference);
      return auditAsReview(notes.value);
    } catch (error) {
      if (signal.aborted) throw error;
      this.host.reason(record, "audit:unavailable");
      record.fallbacks.push("audit:unavailable");
      entry("unavailable");
      this.host.notice(live, "warning", `The Blind reviewer could not audit the build: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  }

  /** The build report, the review and, when it requires changes, one repair and a second review. */
  private async reviewAndRepair(): Promise<Exit | undefined> {
    const { live, record, builder, decision } = this;
    let report = this.host.buildReport(this.observations, this.text);
    record.references.buildReport = this.host.emitHandoff(live, "orchestratorBuildReport", this.host.reportSummary(report, "Build report"));
    if (!decision.leadReview) return undefined;
    const notes = await this.review(this.text, report);
    if (notes?.outcome !== "changes-required") return undefined;
    if (!(decision.repairBudget > 0 && this.remaining > 0)) {
      this.host.notice(live, "warning", `${this.reviewer()} reviewed the build and requires fixes: ${notes.fixes.join("; ").slice(0, 500)}`);
      return undefined;
    }
    try {
      const repair = await this.stage({ role: "builder", stage: "repair", model: builder, effort: decision.efforts.builder ?? "highest", system: this.host.stageSystem(this.input.system, repairInstructions(this.plan, notes)), collect: this.observations, consult: true, history: this.builderHistory, questionTarget: "builder" });
      this.text = repair.text || this.text;
      const stopped = await this.builderStopped(repair);
      if (stopped) return stopped;
      if (repair.capped) {
        this.host.notice(live, "warning", "The Builder hit the turn's step limit during the repair.");
      } else {
        report = this.host.buildReport(this.observations, this.text);
        record.references.buildReport = this.host.emitHandoff(live, "orchestratorBuildReport", this.host.reportSummary(report, "Build report after repair"));
        const again = await this.review(this.text, report);
        if (again?.outcome === "changes-required") {
          this.host.notice(live, "warning", `${this.reviewer()} still requires fixes: ${again.fixes.join("; ").slice(0, 500)}`);
        }
      }
    } catch (error) {
      return this.builderFailed(error);
    }
    return undefined;
  }

  private reviewer(): string {
    return this.decision.audit ? "The Blind reviewer" : "The Lead";
  }

  private async finish(): Promise<TurnOutcome> {
    if (this.text.trim()) await this.host.appendThreadAnswer(this.live, this.text, this.builder.modelId);
    await this.closeBuilder();
    this.record.executedShape = "lead-guided";
    return this.outcome(this.text, false);
  }
}
