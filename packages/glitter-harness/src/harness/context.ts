import type { ChatMessage, ContentPart, ToolSchema } from "./wire.js";

/**
 * Context management: fit the request into the model's window before it is
 * sent. The estimator uses approximate character and image costs; it can
 * differ from a provider's tokenizer and never determines what the provider
 * charges. Providers remain the source of truth through the `usage` event.
 *
 * Trimming is a request view, like `history()`: the persisted transcript keeps
 * full output, and every rung of the ladder says what it is, so the model
 * knows the tail is not the whole output. Oversized *single* results are
 * handled earlier, in tools.ts, by spilling to `.glitter/tool-output`; this module
 * fits the accumulated history.
 */

/** How far one tool result has been shortened. */
export type TrimRung = "full" | "head_tail" | "skeleton";

export type ContextBudget = { input: number; output: number };

/** Provisional total budget, not a claim about an unlisted model's actual window. */
export const UNKNOWN_CONTEXT_WINDOW = 32_768;
/** Reserve this much output when neither the model nor its family reports a limit. */
export const UNKNOWN_OUTPUT_TOKENS = 8_192;

export function budgetWindow(window: number | null | undefined): number {
  return window ?? UNKNOWN_CONTEXT_WINDOW;
}

/** How many messages keep their tool output verbatim, at least. */
const RECENT_MESSAGES = 8;
/**
 * The clip boundary moves in steps of this many messages, so the shortened
 * prefix stays byte-identical for several calls and a provider's prompt cache
 * keeps hitting it. Between RECENT_MESSAGES and twice that stay verbatim.
 */
const CLIP_STEP = 8;
/** Older tool output beyond this is shortened, even in a roomy window. */
const OLD_OUTPUT_CHARS = 4_000;

/** Keep a cut from splitting a supplementary Unicode character. */
export function safePrefixEnd(text: string, end: number): number {
  if (end > 0 && end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff && text.charCodeAt(end) >= 0xdc00 && text.charCodeAt(end) <= 0xdfff) return end - 1;
  return end;
}

export function safeSuffixStart(text: string, start: number): number {
  if (start > 0 && start < text.length && text.charCodeAt(start - 1) >= 0xd800 && text.charCodeAt(start - 1) <= 0xdbff && text.charCodeAt(start) >= 0xdc00 && text.charCodeAt(start) <= 0xdfff) return start + 1;
  return start;
}

/**
 * The recency clip: long threads keep their recent tool output in full and
 * shorten older output. This is rung zero of the ladder — it applies before any
 * budget pressure, and a result already past it enters the ladder at head_tail.
 */
export function clipRecency(messages: readonly ChatMessage[]): ChatMessage[] {
  const keepFrom = Math.max(0, Math.floor((messages.length - RECENT_MESSAGES) / CLIP_STEP) * CLIP_STEP);
  return messages.map((message, index) => {
    if (index >= keepFrom || message.role !== "tool") return message;
    return {
      ...message,
      results: message.results.map((result) => {
        const shortened = result.output.length > OLD_OUTPUT_CHARS ? `${result.output.slice(0, safePrefixEnd(result.output, OLD_OUTPUT_CHARS / 2))}\n… (older output shortened)` : result.output;
        if (!result.images?.length) return shortened === result.output ? result : { ...result, output: shortened };
        return { ...result, output: `${shortened}\n[Older tool image omitted from this context view.]`, images: undefined };
      }),
    };
  });
}

/** What the providers charge for a 1568px image, as a flat estimate. */
const IMAGE_TOKENS = 1_100;
/** Structural costs are estimates too; actual provider tokenizers differ. */
const REQUEST_OVERHEAD = 16;
const MESSAGE_OVERHEAD = 8;
const BLOCK_OVERHEAD = 4;
const TOOL_OVERHEAD = 12;
/** Head/tail sizes at the middle rung: the head keeps what was asked, the tail keeps errors and summaries. */
const HEAD_CHARS = 3_000;
const TAIL_CHARS = 1_000;

/**
 * A heuristic reserve when a model does not list a maximum output. Actual
 * token counts can differ from the estimate.
 */
export function outputReserve(window: number): number {
  return Math.min(32_000, Math.floor(window * 0.1));
}

/** Input budget = window minus the output reserve. */
export function contextBudget(window: number, requestedOutput?: number): ContextBudget {
  const output = requestedOutput ?? outputReserve(window);
  return { input: Math.max(1, window - output), output };
}

function textTokens(text: string): number {
  // ASCII prose often averages about four characters per token. Punctuation
  // and line breaks are denser in code, and many non-Latin scripts use a token
  // per character or more. Count UTF-16 units for non-ASCII, so supplementary
  // characters (including emoji) receive two tokens instead of disappearing
  // into a four-character average. This remains an estimate, not a tokenizer.
  let quarters = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charCodeAt(index);
    if (char > 0x7f) quarters += 4;
    else if ((char >= 0x21 && char <= 0x2f) || (char >= 0x3a && char <= 0x40)
      || (char >= 0x5b && char <= 0x60) || (char >= 0x7b && char <= 0x7e) || char === 0x0a) quarters += 2;
    else quarters += 1;
  }
  return Math.ceil(quarters / 4);
}

/** Opaque signatures and encrypted reasoning are often dense encoded data. */
function opaqueTokens(text: string | undefined): number {
  return text ? Math.ceil(text.length / 2) : 0;
}

function contentTokens(parts: readonly ContentPart[]): number {
  let tokens = 0;
  for (const part of parts) {
    tokens += BLOCK_OVERHEAD;
    if (part.type === "text") tokens += textTokens(part.text);
    else tokens += IMAGE_TOKENS;
  }
  return tokens;
}

/** History fields that may be replayed on a provider wire, including opaque signatures. */
function historyTokens(messages: readonly ChatMessage[]): number {
  let tokens = 0;
  for (const [index, message] of messages.entries()) {
    tokens += MESSAGE_OVERHEAD;
    if (message.role === "user") tokens += contentTokens(message.content);
    else if (message.role === "assistant") {
      tokens += textTokens(message.text);
      for (const block of message.thinking ?? []) {
        tokens += BLOCK_OVERHEAD + textTokens(block.text) + opaqueTokens(block.signature) + opaqueTokens(block.redacted) + textTokens(block.id ?? "");
      }
      const next = messages[index + 1];
      const answered = new Set(next?.role === "tool" ? next.results.map((result) => result.id) : []);
      for (const call of message.toolCalls ?? []) {
        tokens += TOOL_OVERHEAD + textTokens(call.id) + textTokens(call.name) + textTokens(JSON.stringify(call.input)) + opaqueTokens(call.signature);
        // repairHistory supplies a result for a call interrupted before its
        // result was saved; allow for that extra provider message and text.
        if (!answered.has(call.id)) tokens += MESSAGE_OVERHEAD + TOOL_OVERHEAD + 80;
      }
    } else {
      for (const result of message.results) tokens += BLOCK_OVERHEAD + textTokens(result.id) + textTokens(result.output) + (result.images?.length ?? 0) * (BLOCK_OVERHEAD + IMAGE_TOKENS);
    }
  }
  return tokens;
}

/** Estimate the tokens a request costs, in the shape the wires send. */
export function estimateRequestTokens(options: {
  system: { stable: string; volatile: string };
  messages: readonly ChatMessage[];
  tools: readonly ToolSchema[];
}): number {
  let tokens = REQUEST_OVERHEAD + textTokens(options.system.stable) + textTokens(options.system.volatile);
  for (const tool of options.tools) tokens += TOOL_OVERHEAD + textTokens(tool.name) + textTokens(tool.description) + textTokens(JSON.stringify(tool.parameters));
  return tokens + historyTokens(options.messages);
}

/** The marker a head+tail result carries. A result containing it is on the middle rung. */
export const HEADTAIL_MARKER = "chars elided";
/** The marker a skeleton carries. A result containing it is on the lowest rung. */
export const SKELETON_MARKER = "shortened to fit the context window";

/** Head + tail, marked; the model sees that the middle is gone. */
export function headTail(output: string, head = HEAD_CHARS, tail = TAIL_CHARS, offTranscript = false): string {
  if (output.length <= head + tail) return output;
  const firstEnd = safePrefixEnd(output, head);
  const lastStart = safeSuffixStart(output, output.length - tail);
  const elided = lastStart - firstEnd;
  const where = offTranscript ? "the omitted text is not included in this request" : "the full text is in the transcript's earlier messages and in any saved tool output";
  return `${output.slice(0, firstEnd)}\n… (${elided.toLocaleString("en-US")} ${HEADTAIL_MARKER} — ${where}) …\n${output.slice(lastStart)}`;
}

/** The lowest rung: what the call was, its first line, and how big the *original* result was. */
export function skeleton(name: string, output: string, originalChars = output.length, offTranscript = false): string {
  const line = output.split("\n", 1)[0];
  const first = line.slice(0, safePrefixEnd(line, 200));
  const where = offTranscript ? "The omitted text is not included in this request." : "The full text is in the transcript's earlier messages and in any saved tool output.";
  return `[Tool result ${SKELETON_MARKER}. Tool: ${name}. First line: ${first}. Size: ${originalChars.toLocaleString("en-US")} chars. ${where}]`;
}

/** Which rung a result is on, by its own marker. Our markers are deterministic; a tool result that happens to contain one is trimmed one rung deeper, which is safe. */
function rungOf(output: string): TrimRung {
  if (output.includes(SKELETON_MARKER)) return "skeleton";
  if (output.includes(HEADTAIL_MARKER)) return "head_tail";
  return "full";
}

/**
 * Fit `messages` into `budget` tokens. Tool results are shortened one rung at a
 * time — full → head+tail → skeleton, oldest first — until the messages fit.
 * A result already carrying a marker (a view fitted on an earlier attempt)
 * continues from that rung, so a retry is strictly smaller than the request
 * before it. Returns the request messages (the input array is never mutated),
 * whether anything changed, the estimate afterwards, and a truthful fit outcome.
 * A missing budget is explicitly unknown and preserves the request unchanged.
 * `force` is reserved for a provider-reported overflow: it advances one rung
 * even when the conservative local estimate already fits.
 */
export type FitOutcome = "fitted" | "unfittable" | "unknown_window";
export type FitHistory = { messages: ChatMessage[]; trimmed: boolean; tokens: number; outcome: FitOutcome };

/** Fit the full request, reserving space for its fixed system and tool schemas. */
export function fitRequest(options: {
  system: { stable: string; volatile: string };
  messages: readonly ChatMessage[];
  tools: readonly ToolSchema[];
  inputBudget?: number | null;
  /** The host can reuse this across retries when its system and tools are unchanged. */
  fixedTokens?: number;
  force?: boolean;
  /** Diagnostic and probe histories are not stored as thread transcripts. */
  offTranscript?: boolean;
}): FitHistory {
  if (options.inputBudget == null) return fitHistory({ messages: options.messages, budget: null });
  const fixed = options.fixedTokens ?? estimateRequestTokens({ system: options.system, messages: [], tools: options.tools });
  if (fixed >= options.inputBudget) return { messages: [...options.messages], trimmed: false, tokens: fixed + historyTokens(options.messages), outcome: "unfittable" };
  const fitted = fitHistory({ messages: options.messages, budget: options.inputBudget - fixed, force: options.force, offTranscript: options.offTranscript });
  return { ...fitted, tokens: fixed + fitted.tokens };
}

export function fitHistory(options: { messages: readonly ChatMessage[]; budget?: number | null; force?: boolean; offTranscript?: boolean }): FitHistory {
  const budget = options.budget;
  if (budget == null) return { messages: options.messages as ChatMessage[], trimmed: false, tokens: 0, outcome: "unknown_window" };
  let tokens = historyTokens(options.messages);
  if (tokens <= budget && !options.force) return { messages: options.messages as ChatMessage[], trimmed: false, tokens, outcome: "fitted" };

  // Clone the tool messages (the only mutable rung) so the canonical history is untouched.
  const messages = options.messages.map((message) => (message.role === "tool" ? { ...message, results: message.results.map((result) => ({ ...result })) } : message));
  // Each result descends its own ladder completely — full → head+tail → skeleton —
  // before the next result is touched: the oldest result is the least relevant, so
  // it gives up the most bytes first, and the newest stays verbatim as long as it can.
  const state = new Map<string, { rung: TrimRung; original: number }>();
  let changed = false;
  // Images are large and cannot be shortened like text. Drop the oldest ones
  // first, before spending another text-trimming rung, and say what was removed.
  for (const message of messages) {
    if (message.role !== "tool") continue;
    for (const result of message.results) {
      if ((!options.force && tokens <= budget) || !result.images?.length) continue;
      tokens -= result.images.length * (BLOCK_OVERHEAD + IMAGE_TOKENS);
      result.images = undefined;
      const note = "\n[Tool image omitted to fit the context window.]";
      const previous = result.output;
      result.output += note;
      tokens += textTokens(result.output) - textTokens(previous);
      changed = true;
    }
  }
  outer: for (let index = 0; index < messages.length && (options.force || tokens > budget); index += 1) {
    const message = messages[index];
    if (message.role !== "tool") continue;
    for (const result of message.results) {
      const recorded = state.get(`${index}:${result.id}`) ?? { rung: rungOf(result.output), original: result.output.length };
      while ((options.force || tokens > budget) && recorded.rung !== "skeleton") {
        const current = result.output;
        const next = recorded.rung === "full" ? headTail(current, HEAD_CHARS, TAIL_CHARS, options.offTranscript) : skeleton(result.name, current, recorded.original, options.offTranscript);
        recorded.rung = recorded.rung === "full" ? "head_tail" : "skeleton";
        state.set(`${index}:${result.id}`, recorded);
        // A no-op (already short) or a cut that does not pay for its marker leaves the result alone.
        const saved = textTokens(current) - textTokens(next);
        if (next === current || saved <= 0) continue;
        tokens -= saved;
        result.output = next;
        changed = true;
      }
      if (tokens <= budget) break outer;
    }
  }
  return { messages, trimmed: changed, tokens: Math.max(0, tokens), outcome: tokens <= budget ? "fitted" : "unfittable" };
}
