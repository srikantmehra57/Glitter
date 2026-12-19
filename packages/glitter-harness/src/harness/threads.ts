import type { Extension } from "./registry.js";
import type { ToolDefinition } from "./tools.js";

/**
 * `suggest_thread`: the model offers the user a separate follow-up task as a
 * new thread. Nothing runs. The desktop app draws the call as a card with the
 * title and the brief, and the user may start it: a new thread in the same
 * workspace whose first message is the brief. Only a client that can draw the
 * card registers it (`threadChannel`), and only a top-level thread is offered
 * it, since a delegated child reports to its parent instead.
 *
 * The guidance lives in the tool's description rather than the system prompt,
 * so a turn that is not offered the tool (a Builder on a profile, a child) is
 * never told to call it.
 */

export const THREAD_TITLE_MAX = 80;
export const THREAD_BRIEF_MIN = 40;
export const THREAD_BRIEF_MAX = 12_000;
export const THREAD_REASON_MAX = 240;

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** Why a suggestion's arguments cannot become a card, or undefined when they can. */
export function threadSuggestionProblem(input: Readonly<Record<string, unknown>>): string | undefined {
  const title = text(input.title);
  if (!title) return "A title is required.";
  if (title.length > THREAD_TITLE_MAX) return `Keep the title to ${THREAD_TITLE_MAX} characters.`;
  if (/[\u0000-\u001f\u007f]/.test(title)) return "The title must be a single line.";
  const brief = text(input.brief);
  if (brief.length < THREAD_BRIEF_MIN) return "Write the brief as the new thread's complete first message: the goal, the files, findings and decisions it needs from this conversation, and what done looks like.";
  if (brief.length > THREAD_BRIEF_MAX) return `Keep the brief under ${THREAD_BRIEF_MAX.toLocaleString("en-US")} characters.`;
  if (text(input.reason).length > THREAD_REASON_MAX) return `Keep the reason to one sentence of at most ${THREAD_REASON_MAX} characters.`;
  return undefined;
}

export const SUGGEST_THREAD_TOOL: ToolDefinition = {
  schema: {
    name: "suggest_thread",
    description: [
      "Offer the user a separate task as a new thread.",
      "Use it when your work turns up a task of its own: something outside what the user asked, a problem you noticed in passing, or the follow-up your answer recommends.",
      "Offer it here instead of doing it unasked or only mentioning it in a sentence.",
      "Do not use it for steps of the current task, and keep doing what the user asked.",
      "Nothing runs: the user sees a card with your title and brief and decides whether to start it.",
      "The new thread starts with none of this conversation, so write the brief as a complete, self-contained prompt: the goal, the files, findings and decisions it needs from here, any constraints, and what done looks like.",
      "Offer at most three per turn and never the same task twice.",
    ].join(" "),
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "A short imperative name for the task, under 60 characters, such as \"Fix the flaky upload test\"." },
        brief: { type: "string", description: "The new thread's first message: a complete prompt for an agent that has not seen this conversation." },
        reason: { type: "string", description: "One sentence on why this is a separate task." },
      },
      required: ["title", "brief"],
      additionalProperties: false,
    },
  },
  // Offering a card acts on nothing, so it needs no approval in any mode.
  kind: "plan",
  concurrencySafe: true,
  validate: (_root, input) => threadSuggestionProblem(input),
  run: (_root, input) => ({ value: { kind: "thread", title: text(input.title) } }),
};

export const threadSuggestionsExtension: Extension = {
  id: "threads",
  tools: [(context) => (context.delegationDepth === 0 ? SUGGEST_THREAD_TOOL : undefined)],
};
