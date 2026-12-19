import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type { UserInputAnswer, UserInputRequest, UserInputResponse } from "../protocol.js";
import { UsageError } from "./args.js";

const MAX_FILE_BYTES = 64 * 1024;

function invalid(message: string): never {
  throw new UsageError(`Invalid answers file: ${message}`);
}

function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("expected a JSON object.");
  const result = value as Record<string, unknown>;
  if (Object.keys(result).some((key) => !keys.includes(key))) invalid("unexpected field.");
  return result;
}

function nonempty(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

/** Read a bounded regular file before parsing; never consume an unbounded pipe or device. */
export async function readAnswersFile(path: string): Promise<unknown> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) invalid("expected a regular file of at most 64 KiB.");
    const bytes = Buffer.alloc(MAX_FILE_BYTES + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > MAX_FILE_BYTES) invalid("file exceeds 64 KiB.");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length))) as unknown;
  } catch (error) {
    if (error instanceof UsageError) throw error;
    invalid("could not read a valid UTF-8 JSON file.");
  } finally {
    await handle?.close();
  }
}

/** Match the complete response to the current card before the host can settle it. */
export function answerForRequest(value: unknown, sessionId: string, request: UserInputRequest | undefined): UserInputResponse {
  const file = object(value, ["sessionId", "userInputId", "response"]);
  if (!request || file.sessionId !== sessionId || file.userInputId !== request.userInputId || request.sessionId !== sessionId) {
    invalid("session or question is not pending; refresh the thread before answering.");
  }
  const response = object(file.response, ["action", "answers", "text"]);
  if (response.action === "cancel") {
    if (Object.keys(response).length !== 1) invalid("cancel takes no other fields.");
    return { action: "cancel" };
  }
  if (response.action === "clarify") {
    if (Object.keys(response).length !== 2 || !nonempty(response.text, request.intent?.kind === "planReview" ? 4000 : 500)) invalid("clarification is empty or too long.");
    return { action: "clarify", text: response.text };
  }
  if (response.action !== "answer" || Object.keys(response).length !== 2 || !Array.isArray(response.answers) || response.answers.length !== request.questions.length) {
    invalid("answer each pending question exactly once.");
  }
  const seen = new Set<string>();
  const answers: UserInputAnswer[] = response.answers.map((entry) => {
    const answer = object(entry, ["questionId", "selectedLabel", "selectedLabels", "freeText", "note"]);
    const question = request.questions.find((item) => item.id === answer.questionId);
    if (!question || seen.has(question.id)) invalid("question IDs must match the pending questions exactly once.");
    seen.add(question.id);
    if (answer.note !== undefined && (typeof answer.note !== "string" || answer.note.length > 500)) invalid("answer note is invalid.");
    const fields = ["selectedLabel", "selectedLabels", "freeText"].filter((key) => Object.hasOwn(answer, key));
    if (fields.length !== 1) invalid("each answer needs exactly one selection or free-text value.");
    if (fields[0] === "freeText") {
      if (!nonempty(answer.freeText, request.intent?.kind === "planReview" ? 4000 : 500)) invalid("free-text answer is empty or too long.");
    } else if (fields[0] === "selectedLabel") {
      if (question.selection.mode !== "single" || !question.options.some((option) => option.label === answer.selectedLabel)) invalid("selected option is not offered for that question.");
    } else {
      const labels = answer.selectedLabels;
      if (question.selection.mode !== "multiple" || !Array.isArray(labels) || labels.length < (question.selection.minSelections ?? 1) || labels.length > (question.selection.maxSelections ?? question.options.length) || new Set(labels).size !== labels.length || labels.some((label) => typeof label !== "string" || !question.options.some((option) => option.label === label))) {
        invalid("selected options are not offered for that question.");
      }
    }
    return answer as UserInputAnswer;
  });
  return { action: "answer", answers };
}
