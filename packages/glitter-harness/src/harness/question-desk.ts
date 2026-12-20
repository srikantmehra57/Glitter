// Questions the agent parks for the user, and their answers (ask_user, plan review).
import { randomUUID } from "node:crypto";
import { HARNESS_NAME } from "./identity.js";
import type { UserInputResponse } from "../protocol.js";
import { ASK_USER_TOOL, questionRequest, settlement, type PendingQuestion } from "./questions.js";
import { checklistRows, unfinishedChecklist } from "./checklist.js";
export type { DiagnosticRule, DiagnosticsSettings, OutputStyle, UserHook } from "../settings-policy.js";
import { type ChatMessage } from "./wire.js";

import {
  type Live,
  type CallResult,
} from "./host-shared.js";
import type { TurnKernel } from "./turn-kernel.js";

export class QuestionDesk {
  constructor(private readonly host: TurnKernel) {}

  /** The question this thread is waiting on, as the app's card renders it. */
  openQuestions(live: Live) {
    return live.question ? [questionRequest(live.meta.sessionId, live.question)] : [];
  }

  /** Record that a turn ended asking the user. Only the first ask in a batch stands. */
  async parkQuestion(live: Live, turnId: string, results: CallResult[], target?: { builder?: { planId: string } }) {
    const asked = results.findIndex((result) => result.question);
    const refusal = "Only one set of questions can wait at a time. Ask them together in one ask_user call.";
    for (const [index, result] of results.entries()) {
      if (index === asked || !result.question) continue;
      if (result.item) this.host.emitItem(live, { ...result.item, status: "failed", failureReason: refusal, visibleOutput: refusal }, true);
      results[index] = { id: result.id, name: result.name, output: refusal, isError: true };
    }
    const ask = results[asked];
    const pending: PendingQuestion = {
      userInputId: `q-${randomUUID()}`,
      turnId,
      callId: ask.id,
      toolName: ask.name,
      itemId: String(ask.item?.itemId ?? ""),
      item: ask.item ?? {},
      questions: ask.question?.questions ?? [],
      ...(ask.name === ASK_USER_TOOL.schema.name ? { requiresAnswer: live.meta.mode !== "plan" } : {}),
      ...(ask.question?.intent ? { intent: ask.question.intent } : {}),
      ...(target?.builder ? { target: "builder" as const, planId: target.builder.planId } : {}),
      results: results.map(({ id, name, output, isError }) => ({ id, name, output, ...(isError ? { isError } : {}) })),
    };
    live.question = pending;
    // The open card is written too: in-progress items are not persisted, and a reopened thread must still show it.
    await this.host.store.append(live.meta.sessionId, [{ type: "item", item: { ...pending.item, status: "inProgress" } }, { type: "question", question: pending }]);
  }

  /**
   * Complete the pending question's tool message from how the user settled it.
   * Throws, changing nothing, when the answers do not fit the questions.
   */
  async settleQuestion(live: Live, response: UserInputResponse | { action: "superseded" }) {
    const pending = live.question;
    if (!pending) return undefined;
    const settled = settlement(pending, response);
    if (pending.intent?.kind === "planReview" && live.pendingPlan) {
      // Approval hands the validated plan to the next Build turn; any other
      // answer drops it so the Lead plans again.
      if (settled.leavePlanMode) {
        live.approvedPlan = { plan: live.pendingPlan.plan, ...(live.pendingPlan.itemId ? { itemId: live.pendingPlan.itemId } : {}) };
        await this.host.appendLeadMessage(live, { role: "user", content: [{ type: "text", text: "The user approved the plan. Carry it out." }] });
      }
      live.pendingPlan = undefined;
    }
    const message: ChatMessage = { role: "tool", results: pending.results.map((result) => (result.id === pending.callId ? { id: result.id, name: result.name, output: settled.output } : result)) };
    live.question = undefined;
    if (pending.target === "builder") {
      // The Builder continues in its own session; the thread keeps only a
      // neutral note so a future plan can see what was decided.
      if (live.builder && pending.planId === live.builder.planId) await this.host.appendBuilderMessage(live, message);
      const neutral: ChatMessage = { role: "user", content: [{ type: "text", text: `The user answered the Builder's question: ${settled.summary}` }] };
      live.messages.push(neutral);
      await this.host.store.append(live.meta.sessionId, [{ type: "message", message: neutral }, { type: "questionSettled", userInputId: pending.userInputId }]);
    } else {
      live.messages.push(message);
      await this.host.store.append(live.meta.sessionId, [{ type: "message", message }, { type: "questionSettled", userInputId: pending.userInputId }]);
    }
    this.host.emitItem(live, { ...pending.item, status: "completed", visibleOutput: settled.summary }, true);
    this.host.emit("userInputs", { sessionId: live.meta.sessionId, requests: [] });
    return settled;
  }

  /** The user settled the question the last turn ended with: record it, then continue in a new turn. */
  async respondUserInput(options: { sessionId: string; userInputId: string; response: UserInputResponse }) {
    const live = this.host.requireLive(options.sessionId);
    const pending = live.question;
    if (pending?.userInputId !== options.userInputId) throw new Error("This question is no longer pending. Reopen the thread to refresh it.");
    if (live.prompting) throw new Error(`${HARNESS_NAME} is still working. Answer when the turn ends.`);
    // The answer continues the task the question belongs to, so it keeps that shape.
    const openTask = live.openTask;
    let prompt = "Continue the current task.";
    // Claimed before the first await, so a message sent meanwhile queues behind this turn.
    live.prompting = true;
    const startup = new AbortController();
    live.controller = startup;
    let turnId: string | undefined;
    let carried: ReturnType<typeof checklistRows> | undefined;
    try {
      const settled = await this.settleQuestion(live, options.response);
      if (pending.requiresAnswer && options.response.action === "cancel") {
        live.openTask = undefined;
        if (pending.target === "builder") await this.host.endBuilderSession(live);
      }
      // An approved plan leaves Plan mode before the next turn's snapshot, so edits are allowed in it.
      if (settled?.leavePlanMode) await this.host.changed(live, { mode: "build" });
      if (settled?.continueTurn) {
        // The answer continues the task the question paused: its open checklist
        // moves into the new turn, as Continue does, so the app keeps it docked.
        const previous = await this.host.store.read(live.meta.sessionId);
        carried = unfinishedChecklist(previous.items, previous.checkpoint.turn?.turnId)?.rows;
        turnId = this.host.mintTurnId();
        live.turnId = turnId;
        // Plan feedback is the user's own message: it goes in as one, and the transcript shows it.
        if (settled.feedback) {
          prompt = settled.feedback;
          const message: ChatMessage = { role: "user", content: this.host.userContent(settled.feedback) };
          live.messages.push(message);
          await this.host.store.append(live.meta.sessionId, [{ type: "message", message }]);
          this.host.emitItem(live, { itemId: `${turnId}:user`, kind: "userMessage", status: "completed", text: settled.feedback, turnId }, true);
        }
      }
    } catch (error) {
      live.prompting = false;
      live.controller = null;
      throw error;
    }
    if (!turnId) {
      // Declining a required choice or keeping a plan without feedback does not resume its task.
      live.prompting = false;
      live.controller = null;
      const startNext = live.replacing || !startup.signal.aborted;
      live.replacing = false;
      if (startNext) this.host.pump(live);
      return { status: "accepted" as const, userInputId: options.userInputId };
    }
    this.host.resetRepeat(live);
    try {
      await this.host.store.append(live.meta.sessionId, [{ type: "checkpoint", checkpoint: { kind: "turn", turnId, state: "open" } }]);
    } catch (error) {
      live.prompting = false;
      live.controller = null;
      throw error;
    }
    this.host.emit("turnStarted", { sessionId: live.meta.sessionId, turnId, cause: "userInput" });
    if (carried?.length) this.host.updateChecklist(live, carried);
    this.host.guardTurn(live, turnId, this.host.runTurn(live, turnId, { signal: startup.signal, prompt, ...(openTask ? { openTask } : {}) }));
    return { status: "accepted" as const, userInputId: options.userInputId, turnId };
  }
}
