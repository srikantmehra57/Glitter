import { createHash } from "node:crypto";
import type { PromptSectionRecord } from "./registry.js";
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
 *
 * The ladder is the cheap deterministic trim: before any summary compacts a
 * thread, output a tool call can produce again (a file page, a listing, a
 * search, a saved artifact) gives up bytes first, and the newest round keeps
 * its evidence. A shortened result names how to recover its full text, and a
 * spilled result keeps its artifact path at every rung.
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

/** The first line of a spilled tool output's receipt; tools.ts writes it. */
export const ARTIFACT_RECEIPT_MARKER = "[Tool output externalized";
const ARTIFACT_LINE = /^Artifact: (.+)$/m;
/** The tool calls behind the results, by id, so a shortened result can be recovered. */
type CallIndex = Map<string, { name: string; input: Record<string, unknown> }>;

function callsById(messages: readonly ChatMessage[]): CallIndex {
  const calls: CallIndex = new Map();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const call of message.toolCalls ?? []) calls.set(call.id, call);
  }
  return calls;
}

/** The artifact a spilled result was saved to, when the result is a receipt. */
export function artifactPathOf(output: string): string | undefined {
  if (!output.startsWith(ARTIFACT_RECEIPT_MARKER)) return undefined;
  const path = ARTIFACT_LINE.exec(output)?.[1]?.trim();
  return path || undefined;
}

/**
 * How the full text of a shortened result can be obtained again, for the
 * outputs a cheap deterministic call reproduces: a saved artifact, a file page,
 * a listing, or a search. Evidence that cannot be reproduced (a command's
 * output, a web page, a delegated run) has no hint and is trimmed last.
 */
export function recoveryHint(result: { name: string; output: string }, call?: { name: string; input: Record<string, unknown> }): string | undefined {
  const artifact = artifactPathOf(result.output);
  if (artifact) return `the full output is saved at ${artifact}; read it with read_file if needed`;
  if (!call) return undefined;
  const input = call.input;
  if (result.name === "read_file" && typeof input.path === "string" && input.path.trim()) {
    const range = [typeof input.offset === "number" ? `offset ${input.offset}` : "", typeof input.limit === "number" ? `limit ${input.limit}` : ""].filter(Boolean).join(", ");
    return `re-read ${input.path} with read_file${range ? ` (${range})` : ""} if needed`;
  }
  if (result.name === "list_files") {
    const path = typeof input.path === "string" && input.path.trim() ? ` ${input.path}` : "";
    return `run list_files${path} again if needed`;
  }
  if (result.name === "grep" && typeof input.pattern === "string") {
    const path = typeof input.path === "string" && input.path.trim() ? ` in ${input.path}` : "";
    return `run grep with pattern ${JSON.stringify(input.pattern)}${path} again if needed`;
  }
  if (result.name === "codebase_search" && typeof input.query === "string") {
    const path = typeof input.path === "string" && input.path.trim() ? ` in ${input.path}` : "";
    return `run codebase_search with query ${JSON.stringify(input.query)}${path} again if needed`;
  }
  return undefined;
}

/**
 * The recency clip: long threads keep their recent tool output in full and
 * shorten older output. This is rung zero of the ladder — it applies before any
 * budget pressure, and a result already past it enters the ladder at head_tail.
 * A shortened read or search names how to get the full text again, so the clip
 * never strands output a tool call could reproduce.
 */
export function clipRecency(messages: readonly ChatMessage[], pinnedToolIds?: ReadonlySet<string>): ChatMessage[] {
  const keepFrom = Math.max(0, Math.floor((messages.length - RECENT_MESSAGES) / CLIP_STEP) * CLIP_STEP);
  const calls = callsById(messages);
  return messages.map((message, index) => {
    if (index >= keepFrom || message.role !== "tool") return message;
    return {
      ...message,
      results: message.results.map((result) => {
        if (pinnedToolIds?.has(result.id)) return result;
        const hint = recoveryHint(result, calls.get(result.id));
        const marker = hint ? `\n… (older output shortened; ${hint})` : "\n… (older output shortened)";
        const shortened = result.output.length > OLD_OUTPUT_CHARS ? `${result.output.slice(0, safePrefixEnd(result.output, OLD_OUTPUT_CHARS / 2))}${marker}` : result.output;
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

/** Head + tail, marked; the model sees that the middle is gone and how to recover it. */
export function headTail(output: string, head = HEAD_CHARS, tail = TAIL_CHARS, offTranscript = false, recovery?: string): string {
  if (output.length <= head + tail) return output;
  const firstEnd = safePrefixEnd(output, head);
  const lastStart = safeSuffixStart(output, output.length - tail);
  const elided = lastStart - firstEnd;
  const where = recovery ?? (offTranscript ? "the omitted text is not included in this request" : "the full text is in the transcript's earlier messages and in any saved tool output");
  return `${output.slice(0, firstEnd)}\n… (${elided.toLocaleString("en-US")} ${HEADTAIL_MARKER} — ${where}) …\n${output.slice(lastStart)}`;
}

/** The lowest rung: what the call was, its first line, how big the *original* result was, and any recovery. */
export function skeleton(name: string, output: string, originalChars = output.length, offTranscript = false, recovery?: string): string {
  const line = output.split("\n", 1)[0];
  const first = line.slice(0, safePrefixEnd(line, 200));
  const where = recovery ? `${recovery[0].toUpperCase()}${recovery.slice(1)}.` : offTranscript ? "The omitted text is not included in this request." : "The full text is in the transcript's earlier messages and in any saved tool output.";
  return `[Tool result ${SKELETON_MARKER}. Tool: ${name}. First line: ${first}. Size: ${originalChars.toLocaleString("en-US")} chars. ${where}]`;
}

/**
 * The bottom rung for one result. A spilled result is already a reference:
 * shorten it to the artifact line it exists to carry, never to a first line
 * that would strand the saved output.
 */
function lowestRung(name: string, output: string, originalChars: number, offTranscript = false, recovery?: string): string {
  const artifact = artifactPathOf(output);
  if (artifact) {
    const source = /^Source: (.+)$/m.exec(output)?.[1]?.trim();
    return `[Tool output is saved in a pageable artifact.${source ? ` Source: ${source}.` : ""} Artifact: ${artifact}. Read it with read_file if its content is needed.]`;
  }
  return skeleton(name, output, originalChars, offTranscript, recovery);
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
export type FitHistory = { messages: ChatMessage[]; trimmed: boolean; tokens: number; outcome: FitOutcome; pinsOverridden?: boolean };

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
  pinnedToolIds?: ReadonlySet<string>;
  carriedPinIndex?: number | null;
  allowPinOverride?: boolean;
}): FitHistory {
  if (options.inputBudget == null) return fitHistory({ messages: options.messages, budget: null });
  const fixed = options.fixedTokens ?? estimateRequestTokens({ system: options.system, messages: [], tools: options.tools });
  if (fixed >= options.inputBudget) return { messages: [...options.messages], trimmed: false, tokens: fixed + historyTokens(options.messages), outcome: "unfittable" };
  const fitted = fitHistory({
    messages: options.messages,
    budget: options.inputBudget - fixed,
    force: options.force,
    offTranscript: options.offTranscript,
    pinnedToolIds: options.pinnedToolIds,
    carriedPinIndex: options.carriedPinIndex,
    allowPinOverride: options.allowPinOverride,
  });
  return { ...fitted, tokens: fixed + fitted.tokens };
}

export function fitHistory(options: {
  messages: readonly ChatMessage[];
  budget?: number | null;
  force?: boolean;
  offTranscript?: boolean;
  pinnedToolIds?: ReadonlySet<string>;
  carriedPinIndex?: number | null;
  allowPinOverride?: boolean;
}): FitHistory {
  const budget = options.budget;
  if (budget == null) return { messages: options.messages as ChatMessage[], trimmed: false, tokens: 0, outcome: "unknown_window" };
  let tokens = historyTokens(options.messages);
  if (tokens <= budget && !options.force) return { messages: options.messages as ChatMessage[], trimmed: false, tokens, outcome: "fitted" };

  const pinned = options.pinnedToolIds ?? new Set<string>();
  // Clone the mutable request-view messages (tool messages, and carried-over pin message only if override is enabled) so canonical history stays untouched.
  const messages = options.messages.map((message, index) => {
    if (message.role === "tool") return { ...message, results: message.results.map((result) => ({ ...result })) };
    if (options.allowPinOverride && index === options.carriedPinIndex && message.role === "user") {
      return { ...message, content: message.content.map((part) => ({ ...part })) };
    }
    return message;
  });
  // Each result descends its own ladder completely — full → head+tail → skeleton —
  // before the next result is touched: the oldest result is the least relevant, so
  // it gives up the most bytes first, and the newest stays verbatim as long as it can.
  const state = new Map<string, { rung: TrimRung; original: number }>();
  let changed = false;
  let pinsOverridden = false;

  // Pass 1: drop images from unpinned results first.
  for (const message of messages) {
    if (message.role !== "tool") continue;
    for (const result of message.results) {
      if (pinned.has(result.id)) continue;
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

  const calls = callsById(options.messages);
  const recentFrom = Math.max(0, messages.length - RECENT_MESSAGES);
  const hintFor = (result: { id: string; name: string; output: string }) => (options.offTranscript ? undefined : recoveryHint(result, calls.get(result.id)));
  // Cheap and deterministic first: outside the recent window, output a tool
  // call can produce again gives up bytes before evidence that cannot be
  // reproduced, so the newest round and irreplaceable results stay verbatim.
  type TrimTarget = { index: number; result: { id: string; name: string; output: string; images?: unknown[] } };
  const reproducible: TrimTarget[] = [];
  const rest: TrimTarget[] = [];
  const pinnedTargets: TrimTarget[] = [];
  for (const [index, message] of messages.entries()) {
    if (message.role !== "tool") continue;
    for (const result of message.results) {
      if (pinned.has(result.id)) {
        pinnedTargets.push({ index, result });
        continue;
      }
      if (!options.force && index < recentFrom && hintFor(result)) reproducible.push({ index, result });
      else rest.push({ index, result });
    }
  }
  const trimList = (targets: readonly TrimTarget[], markPinOverride: boolean) => {
    for (const { index, result } of targets) {
      if (!options.force && tokens <= budget) break;
      const hint = hintFor(result);
      const recorded = state.get(`${index}:${result.id}`) ?? { rung: rungOf(result.output), original: result.output.length };
      while ((options.force || tokens > budget) && recorded.rung !== "skeleton") {
        const current = result.output;
        const next = recorded.rung === "full" ? headTail(current, HEAD_CHARS, TAIL_CHARS, options.offTranscript, hint) : lowestRung(result.name, current, recorded.original, options.offTranscript, hint);
        recorded.rung = recorded.rung === "full" ? "head_tail" : "skeleton";
        state.set(`${index}:${result.id}`, recorded);
        // A no-op (already short) or a cut that does not pay for its marker leaves the result alone.
        const saved = textTokens(current) - textTokens(next);
        if (next === current || saved <= 0) continue;
        tokens -= saved;
        result.output = next;
        changed = true;
        if (markPinOverride) pinsOverridden = true;
      }
      if (tokens <= budget) break;
    }
  };

  trimList(options.force ? rest : [...reproducible, ...rest], false);

  // Pass 2: only when explicit pin override is permitted and still over budget (or nothing unpinned shrank on a forced retry).
  if (options.allowPinOverride && (tokens > budget || (options.force && !changed))) {
    for (const { result } of pinnedTargets) {
      if ((!options.force && tokens <= budget) || !result.images?.length) continue;
      tokens -= result.images.length * (BLOCK_OVERHEAD + IMAGE_TOKENS);
      result.images = undefined;
      const note = "\n[Pinned tool image omitted to fit the context window.]";
      const previous = result.output;
      result.output += note;
      tokens += textTokens(result.output) - textTokens(previous);
      changed = true;
      pinsOverridden = true;
    }
    if (tokens > budget || (options.force && !changed)) {
      trimList(pinnedTargets, true);
    }
    if ((tokens > budget || (options.force && !changed)) && options.carriedPinIndex != null) {
      const carried = messages[options.carriedPinIndex];
      if (carried?.role === "user") {
        for (const part of carried.content) {
          if (part.type !== "text") continue;
          const prev = part.text;
          const prevTokens = textTokens(prev);
          const excess = Math.max(256, tokens - budget + (options.force ? 256 : 0));
          const targetTokens = Math.max(64, prevTokens - excess);
          const targetChars = Math.max(200, Math.min(prev.length - 64, targetTokens * 3));
          if (prev.length > targetChars + 48) {
            const candidate = `${prev.slice(0, safePrefixEnd(prev, targetChars))}\n… [Pinned context shortened to fit budget]`;
            const nextTokens = textTokens(candidate);
            if (nextTokens < prevTokens) {
              part.text = candidate;
              tokens -= prevTokens - nextTokens;
              changed = true;
              pinsOverridden = true;
            }
          }
          if (tokens <= budget) break;
        }
      }
    }
  }

  return {
    messages,
    trimmed: changed,
    tokens: Math.max(0, tokens),
    outcome: tokens <= budget ? "fitted" : "unfittable",
    ...(pinsOverridden ? { pinsOverridden: true } : {}),
  };
}

export const MAX_CONTEXT_EVICTIONS = 200;
export const MAX_EVICTION_ID_CHARS = 128;
export const MAX_CONTEXT_PINS = 24;
export const MAX_PIN_ID_CHARS = 140;
export const MAX_PIN_CHARS = 32_000;
export const MAX_TOTAL_PIN_CHARS = 80_000;
export const PIN_BUDGET_SHARE = 0.35;
export const CARRIED_PINS_MARKER = "[Pinned context preserved across compaction — verbatim]";
export const SPAN_COMPACTION_MARKER = "[Compacted earlier span:";
export const HEAVY_ITEM_MIN_TOKENS = 250;
export const MAX_HEAVY_ITEMS = 30;
const CACHE_TTL_IDLE_MS = 5 * 60_000;

export type ContextPinKind = "tool" | "assistant";

export type ContextPin = {
  id: string;
  kind: ContextPinKind;
  label: string;
  tool?: string;
  callId?: string;
  content: string;
  tokens: number;
  truncated?: boolean;
  carriedOver?: boolean;
};

export type ContextPinSummary = {
  id: string;
  kind: ContextPinKind;
  label: string;
  tool?: string;
  callId?: string;
  tokens: number;
  truncated: boolean;
  carriedOver: boolean;
};

export type ContextMessageEntry = {
  index: number;
  endIndex: number;
  role: "user" | "assistant" | "tool";
  label: string;
  tokens: number;
  pinId?: string;
  pinned: boolean;
  toolCount?: number;
  isCompactionSummary?: boolean;
};

export type ContextCategoryId =
  | "system_core"
  | "memory"
  | "skills"
  | "mcp_catalog"
  | "tools_builtin"
  | "tools_mcp"
  | "system_volatile"
  | "conversation"
  | "tool_outputs"
  | "images";

export type ContextCategory = {
  id: ContextCategoryId;
  label: string;
  placement: "stable" | "volatile" | "history";
  tokens: number;
  share: number;
};

export type ContextCacheStatus = "warm" | "cold" | "shifted" | "unknown";

export type ContextCacheHealth = {
  status: ContextCacheStatus;
  hitRate: number | null;
  lastInputTokens?: number;
  lastCacheReadTokens?: number;
  lastCacheWriteTokens?: number;
  shifts: string[];
  projectedShift?: string;
};

export type ContextHeavyItem = {
  callId: string;
  pinId: string;
  tool: string;
  label: string;
  originalTokens: number;
  effectiveTokens: number;
  savedTokens: number;
  rung: TrimRung | "evicted";
  evicted: boolean;
  pinned: boolean;
  recoverable: boolean;
  inCachedPrefix: boolean;
  hasImages: boolean;
  messageIndex: number;
};

export type ContextInspection = {
  sessionId: string;
  modelId?: string;
  providerWire?: string;
  windowTokens: number | null;
  provisional: boolean;
  inputBudget: number;
  outputReserve: number;
  estimatedTotal: number;
  savedTokens: number;
  utilization: number;
  evictedCount: number;
  pinnedCount: number;
  pinnedTokens: number;
  pinCapChars: number;
  pinnedItems: ContextPinSummary[];
  messages: ContextMessageEntry[];
  canCompactSpan: boolean;
  categories: ContextCategory[];
  cache: ContextCacheHealth;
  heavyItems: ContextHeavyItem[];
};

export type CacheCallSnapshot = {
  at: number;
  modelId: string;
  stableSystemHash: string;
  toolsHash: string;
  messageHashes: string[];
  clipBoundary: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

function shortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

function isMcpSchema(name: string): boolean {
  return name.startsWith("mcp__") || name === "tool_search" || name === "mcp_read_resource" || name === "mcp_get_prompt";
}

function clipBoundaryFor(messages: readonly ChatMessage[], providerWire?: string): number {
  if (providerWire === "anthropic") return 0;
  return Math.max(0, Math.floor((messages.length - RECENT_MESSAGES) / CLIP_STEP) * CLIP_STEP);
}

/**
 * Collapse user-evicted tool outputs to their lowest rung in the request view,
 * keeping recovery hints and artifact references intact. The canonical history
 * and saved transcript are never mutated.
 */
export function applyEvictions(messages: readonly ChatMessage[], evictedToolIds?: ReadonlySet<string>, offTranscript = false): ChatMessage[] {
  if (!evictedToolIds?.size) return messages as ChatMessage[];
  const calls = callsById(messages);
  let changed = false;
  const next = messages.map((message) => {
    if (message.role !== "tool") return message;
    if (!message.results.some((result) => evictedToolIds.has(result.id))) return message;
    changed = true;
    return {
      ...message,
      results: message.results.map((result) => {
        if (!evictedToolIds.has(result.id)) return result;
        const hint = offTranscript ? undefined : recoveryHint(result, calls.get(result.id));
        const collapsed = lowestRung(result.name, result.output, result.output.length, offTranscript, hint);
        return { ...result, output: collapsed, images: undefined };
      }),
    };
  });
  return changed ? next : (messages as ChatMessage[]);
}

/** Deterministic prefix fingerprints matching what the provider wires cache across calls. */
export function fingerprintRequestPrefix(options: {
  system: { stable: string; volatile: string };
  tools: readonly ToolSchema[];
  messages: readonly ChatMessage[];
  providerWire?: string;
}): { stableSystemHash: string; toolsHash: string; messageHashes: string[]; clipBoundary: number } {
  return {
    stableSystemHash: shortHash(options.system.stable),
    toolsHash: shortHash(JSON.stringify(options.tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })))),
    messageHashes: options.messages.map((message) => shortHash(JSON.stringify(message))),
    clipBoundary: clipBoundaryFor(options.messages, options.providerWire),
  };
}

/** Diagnose why the latest model call hit, missed, or shifted its prompt cache, and whether the next request will rewrite it. */
export function analyzeCacheHealth(
  trace: readonly CacheCallSnapshot[],
  currentPrefix: { modelId?: string; stableSystemHash: string; toolsHash: string; messageHashes: string[]; clipBoundary: number },
): ContextCacheHealth {
  if (!trace.length) return { status: "unknown", hitRate: null, shifts: [] };
  const latest = trace[trace.length - 1];
  const previous = trace.length >= 2 ? trace[trace.length - 2] : undefined;
  const hitRate = latest.inputTokens > 0 && (latest.cacheReadTokens > 0 || latest.cacheWriteTokens > 0)
    ? Math.min(1, Math.max(0, latest.cacheReadTokens / latest.inputTokens))
    : null;
  const shifts: string[] = [];
  if (previous) {
    if (previous.modelId !== latest.modelId) shifts.push("Model switched between calls.");
    if (previous.stableSystemHash !== latest.stableSystemHash) shifts.push("Stable system prompt changed (rules, memory, skills, or output style).");
    if (previous.toolsHash !== latest.toolsHash) shifts.push("Tool definitions changed (e.g. an MCP tool was activated).");
    if (previous.clipBoundary !== latest.clipBoundary) shifts.push("Recency clip boundary shifted onto newer messages.");
    const common = Math.min(previous.messageHashes.length, latest.messageHashes.length);
    for (let index = 0; index < common; index += 1) {
      if (previous.messageHashes[index] !== latest.messageHashes[index]) {
        shifts.push("Earlier conversation prefix changed (compaction or surgical eviction).");
        break;
      }
    }
    if (latest.messageHashes.length < previous.messageHashes.length && !shifts.some((line) => line.startsWith("Earlier conversation"))) {
      shifts.push("Conversation history was compacted.");
    }
    if (!shifts.length && latest.cacheReadTokens === 0 && (previous.cacheReadTokens > 0 || previous.cacheWriteTokens > 0) && latest.at - previous.at > CACHE_TTL_IDLE_MS) {
      shifts.push("Provider prompt cache likely expired after >5 min idle.");
    }
  }
  const hadPrefixShift = shifts.length > 0 && (
    latest.cacheReadTokens === 0
    || latest.cacheWriteTokens > 0
    || (previous != null && latest.cacheReadTokens < previous.cacheReadTokens)
  );
  const status: ContextCacheStatus = hadPrefixShift
    ? "shifted"
    : latest.cacheReadTokens > 0
      ? "warm"
      : latest.cacheWriteTokens > 0 || latest.inputTokens > 0
        ? "cold"
        : "unknown";

  const projectedReasons: string[] = [];
  if (currentPrefix.modelId && latest.modelId && currentPrefix.modelId !== latest.modelId) projectedReasons.push("model changed");
  if (currentPrefix.stableSystemHash !== latest.stableSystemHash) projectedReasons.push("stable system prompt changed");
  if (currentPrefix.toolsHash !== latest.toolsHash) projectedReasons.push("tool schemas changed");
  if (currentPrefix.clipBoundary !== latest.clipBoundary) projectedReasons.push("recency clip shifted");
  const commonNext = Math.min(latest.messageHashes.length, currentPrefix.messageHashes.length);
  let historyPrefixChanged = currentPrefix.messageHashes.length < latest.messageHashes.length;
  if (!historyPrefixChanged) {
    for (let index = 0; index < commonNext; index += 1) {
      if (latest.messageHashes[index] !== currentPrefix.messageHashes[index]) {
        historyPrefixChanged = true;
        break;
      }
    }
  }
  if (historyPrefixChanged) projectedReasons.push("earlier messages changed");
  const projectedShift = projectedReasons.length
    ? `Next turn will rewrite the cached prefix once (${projectedReasons.join(", ")}), then re-stabilize.`
    : undefined;

  return {
    status,
    hitRate,
    ...(latest.inputTokens > 0 ? { lastInputTokens: latest.inputTokens } : {}),
    ...(latest.cacheReadTokens > 0 ? { lastCacheReadTokens: latest.cacheReadTokens } : {}),
    ...(latest.cacheWriteTokens > 0 ? { lastCacheWriteTokens: latest.cacheWriteTokens } : {}),
    shifts,
    ...(projectedShift ? { projectedShift } : {}),
  };
}

function heavyItemLabel(
  result: { name: string; output: string },
  call: { name: string; input: Record<string, unknown> } | undefined,
  redactor?: (value: string) => string,
): string {
  const input = call?.input ?? {};
  const candidate = [input.path, input.command, input.pattern, input.query, input.url, input.description, input.skill]
    .find((value): value is string => typeof value === "string" && value.trim().length > 0);
  const raw = (candidate ?? result.output.split("\n").find((line) => line.trim().length > 0) ?? result.name).replace(/\s+/g, " ").trim();
  const clipped = raw.slice(0, safePrefixEnd(raw, 120));
  const redacted = redactor ? redactor(clipped) : clipped;
  return redacted.slice(0, safePrefixEnd(redacted, 120));
}

function toolResultTokens(result: { id: string; output: string; images?: readonly unknown[] }): number {
  return BLOCK_OVERHEAD + textTokens(result.id) + textTokens(result.output) + (result.images?.length ?? 0) * (BLOCK_OVERHEAD + IMAGE_TOKENS);
}

function clipLine(raw: string, maxChars = 120, redactor?: (value: string) => string): string {
  const normalized = raw.replace(/\s+/g, " ").trim();
  const clipped = normalized.slice(0, safePrefixEnd(normalized, maxChars));
  const redacted = redactor ? redactor(clipped) : clipped;
  return redacted.slice(0, safePrefixEnd(redacted, maxChars));
}

export function toolPinId(callId: string): string {
  return `tool:${callId}`;
}

export function pinnedToolIdSet(pins?: readonly ContextPin[]): Set<string> {
  const ids = new Set<string>();
  for (const pin of pins ?? []) {
    if (pin.kind === "tool" && pin.callId) ids.add(pin.callId);
  }
  return ids;
}

export function buildMessagePinMap(messages: readonly ChatMessage[]): Map<number, string> {
  const map = new Map<number, string>();
  const counts = new Map<string, number>();
  for (const [index, message] of messages.entries()) {
    if (message.role !== "assistant" || !message.text.trim()) continue;
    const base = shortHash(`${message.text}\0${(message.toolCalls ?? []).map((call) => call.id).join(",")}`);
    const seen = (counts.get(base) ?? 0) + 1;
    counts.set(base, seen);
    map.set(index, seen === 1 ? `msg:${base}` : `msg:${base}:${seen}`);
  }
  return map;
}

export function truncatePinContent(text: string): { content: string; truncated: boolean } {
  if (text.length <= MAX_PIN_CHARS) return { content: text, truncated: false };
  const excerpt = text.slice(0, safePrefixEnd(text, MAX_PIN_CHARS - 64));
  return { content: `${excerpt}\n… [Pinned excerpt truncated at 32,000 chars]`, truncated: true };
}

/** Collect every pinnable tool result and non-empty assistant turn in `messages`. */
export function collectPinnableTargets(
  messages: readonly ChatMessage[],
  labelRedactor?: (value: string) => string,
): Map<string, ContextPin> {
  const calls = callsById(messages);
  const assistantMap = buildMessagePinMap(messages);
  const targets = new Map<string, ContextPin>();
  for (const [index, message] of messages.entries()) {
    if (message.role === "assistant") {
      const pinId = assistantMap.get(index);
      if (!pinId) continue;
      const firstLine = message.text.split("\n").find((line) => line.trim().length > 0) ?? "Assistant note";
      const { content, truncated } = truncatePinContent(message.text);
      targets.set(pinId, {
        id: pinId,
        kind: "assistant",
        label: clipLine(firstLine, 120, labelRedactor) || "Assistant note",
        content,
        tokens: textTokens(content),
        ...(truncated ? { truncated: true } : {}),
        carriedOver: false,
      });
    } else if (message.role === "tool") {
      for (const result of message.results) {
        const pinId = toolPinId(result.id);
        const { content, truncated } = truncatePinContent(result.output);
        targets.set(pinId, {
          id: pinId,
          kind: "tool",
          tool: result.name,
          callId: result.id,
          label: heavyItemLabel(result, calls.get(result.id), labelRedactor),
          content,
          tokens: textTokens(content),
          ...(truncated ? { truncated: true } : {}),
          carriedOver: false,
        });
      }
    }
  }
  return targets;
}

/**
 * Re-inject carried-over pins (from compacted spans or earlier full compactions)
 * into the model's request view without altering the canonical transcript.
 */
export function applyCarriedPins(
  messages: readonly ChatMessage[],
  pins?: readonly ContextPin[],
): { messages: ChatMessage[]; carriedIndex: number | null } {
  if (!pins?.length) return { messages: messages as ChatMessage[], carriedIndex: null };
  const liveIds = new Set<string>();
  const assistantMap = buildMessagePinMap(messages);
  for (const pinId of assistantMap.values()) liveIds.add(pinId);
  for (const message of messages) {
    if (message.role !== "tool") continue;
    for (const result of message.results) liveIds.add(toolPinId(result.id));
  }
  const carried = pins.filter((pin) => pin.carriedOver && !liveIds.has(pin.id));
  if (!carried.length) return { messages: messages as ChatMessage[], carriedIndex: null };

  const blocks = carried.map((pin) => {
    const header = pin.kind === "tool"
      ? `### Pinned tool output: ${pin.tool ?? "tool"} (${pin.label})`
      : `### Pinned assistant note (${pin.label})`;
    return `${header}\n${pin.content}`;
  });
  const pinMessage: ChatMessage = {
    role: "user",
    content: [{ type: "text", text: `${CARRIED_PINS_MARKER}\n\n${blocks.join("\n\n")}` }],
  };
  const firstText = messages[0]?.role === "user"
    ? messages[0].content.find((part): part is Extract<ContentPart, { type: "text" }> => part.type === "text")?.text ?? ""
    : "";
  const carriedIndex = firstText.startsWith("This thread was compacted") ? 1 : 0;
  const inserted = [
    ...messages.slice(0, carriedIndex),
    pinMessage,
    ...messages.slice(carriedIndex),
  ];
  return { messages: inserted, carriedIndex };
}

function unitLabel(message: ChatMessage, redactor?: (value: string) => string): string {
  if (message.role === "user") {
    const firstText = message.content.find((part): part is Extract<ContentPart, { type: "text" }> => part.type === "text")?.text ?? "";
    const firstLine = firstText.split("\n").find((line) => line.trim().length > 0);
    if (firstLine) return clipLine(firstLine, 120, redactor) || "User message";
    const imageCount = message.content.filter((part) => part.type === "image").length;
    return imageCount > 1 ? `[${imageCount} images]` : imageCount === 1 ? "[Image attachment]" : "User message";
  }
  if (message.role === "assistant") {
    const firstLine = message.text.split("\n").find((line) => line.trim().length > 0);
    if (firstLine) return clipLine(firstLine, 120, redactor) || "Assistant message";
    if (message.toolCalls?.length) {
      return clipLine(`Called ${message.toolCalls.map((call) => call.name).join(", ")}`, 120, redactor);
    }
    return "Assistant message";
  }
  return clipLine(`Tool results (${message.results.map((result) => result.name).join(", ")})`, 120, redactor);
}

/** Build atomic message units (pairing assistant tool_use with following tool results) for pin and span inspection. */
export function buildMessageUnits(
  messages: readonly ChatMessage[],
  pinnedIds: ReadonlySet<string>,
  labelRedactor?: (value: string) => string,
): { entries: ContextMessageEntry[]; canCompactSpan: boolean } {
  const assistantMap = buildMessagePinMap(messages);
  const entries: ContextMessageEntry[] = [];
  for (let index = 0; index < messages.length;) {
    const current = messages[index];
    const next = messages[index + 1];
    if (current.role === "assistant" && next?.role === "tool") {
      const pinId = assistantMap.get(index);
      let label = unitLabel(current, labelRedactor);
      if (!current.text.trim()) {
        label = clipLine(`Tool round: ${next.results.map((result) => result.name).join(", ")}`, 120, labelRedactor);
      }
      entries.push({
        index,
        endIndex: index + 1,
        role: "assistant",
        label,
        tokens: historyTokens(messages.slice(index, index + 2)),
        ...(pinId ? { pinId } : {}),
        pinned: Boolean(pinId && pinnedIds.has(pinId)),
        toolCount: next.results.length,
      });
      index += 2;
      continue;
    }
    const pinId = current.role === "assistant" ? assistantMap.get(index) : undefined;
    const firstText = current.role === "user"
      ? current.content.find((part): part is Extract<ContentPart, { type: "text" }> => part.type === "text")?.text ?? ""
      : "";
    const isCompactionSummary = current.role === "user" && (firstText.startsWith("This thread was compacted") || firstText.startsWith(SPAN_COMPACTION_MARKER));
    entries.push({
      index,
      endIndex: index,
      role: current.role,
      label: unitLabel(current, labelRedactor),
      tokens: historyTokens([current]),
      ...(pinId ? { pinId } : {}),
      pinned: Boolean(pinId && pinnedIds.has(pinId)),
      ...(isCompactionSummary ? { isCompactionSummary: true } : {}),
    });
    index += 1;
  }
  const canCompactSpan = entries.length >= 2 && entries[entries.length - 2].endIndex >= 1;
  return { entries, canCompactSpan };
}

/** Produce a full token, cache-prefix, pin, span, and heavy-tool breakdown of the thread's next request view. */
export function inspectContextRequest(options: {
  sessionId: string;
  modelId?: string;
  providerWire?: string;
  windowTokens: number | null;
  provisional: boolean;
  outputReserve: number;
  system: { stable: string; volatile: string };
  extensionSections: readonly PromptSectionRecord[];
  tools: readonly ToolSchema[];
  canonicalMessages: readonly ChatMessage[];
  evictedToolIds?: ReadonlySet<string>;
  pinnedContext?: readonly ContextPin[];
  cacheTrace?: readonly CacheCallSnapshot[];
  labelRedactor?: (value: string) => string;
}): ContextInspection {
  const effectiveWindow = budgetWindow(options.windowTokens);
  const inputBudget = contextBudget(effectiveWindow, options.outputReserve).input;
  const evicted = options.evictedToolIds ?? new Set<string>();
  const pinnedList = options.pinnedContext ?? [];
  const pinnedToolIds = pinnedToolIdSet(pinnedList);
  const pinnedIdSet = new Set(pinnedList.map((pin) => pin.id));

  const afterEvictions = applyEvictions(options.canonicalMessages, evicted);
  const { messages: afterPins, carriedIndex } = applyCarriedPins(afterEvictions, pinnedList);
  const view = options.providerWire === "anthropic" ? afterPins : clipRecency(afterPins, pinnedToolIds);
  const fixedTokens = estimateRequestTokens({ system: options.system, messages: [], tools: options.tools });
  const fitted = fitRequest({
    system: options.system,
    messages: view,
    tools: options.tools,
    inputBudget,
    fixedTokens,
    pinnedToolIds,
    carriedPinIndex: carriedIndex,
  });

  let memoryStableTokens = 0;
  let memoryVolatileTokens = 0;
  let skillsTokens = 0;
  let mcpCatalogTokens = 0;
  for (const section of options.extensionSections) {
    const tokens = textTokens(section.text);
    if (section.extensionId === "memory") {
      if (section.placement === "stable") memoryStableTokens += tokens;
      else memoryVolatileTokens += tokens;
    } else if (section.extensionId === "skills") {
      skillsTokens += tokens;
    } else if (section.extensionId === "mcp") {
      mcpCatalogTokens += tokens;
    }
  }
  const stableSystemTokens = textTokens(options.system.stable);
  const volatileSystemTokens = textTokens(options.system.volatile);
  const attributedStable = Math.min(stableSystemTokens, memoryStableTokens + skillsTokens + mcpCatalogTokens);
  const systemCoreTokens = REQUEST_OVERHEAD + Math.max(0, stableSystemTokens - attributedStable);
  const attributedVolatile = Math.min(volatileSystemTokens, memoryVolatileTokens);
  const systemVolatileTokens = Math.max(0, volatileSystemTokens - attributedVolatile);
  const memoryTokens = attributedStable > 0 || attributedVolatile > 0
    ? Math.min(memoryStableTokens, stableSystemTokens) + attributedVolatile
    : 0;

  let toolsBuiltinTokens = 0;
  let toolsMcpTokens = 0;
  for (const tool of options.tools) {
    const tokens = TOOL_OVERHEAD + textTokens(tool.name) + textTokens(tool.description) + textTokens(JSON.stringify(tool.parameters));
    if (isMcpSchema(tool.name)) toolsMcpTokens += tokens;
    else toolsBuiltinTokens += tokens;
  }

  let conversationTokens = 0;
  let toolOutputsTokens = 0;
  let imagesTokens = 0;
  for (const [index, message] of fitted.messages.entries()) {
    if (message.role === "user") {
      conversationTokens += MESSAGE_OVERHEAD;
      for (const part of message.content) {
        if (part.type === "text") conversationTokens += BLOCK_OVERHEAD + textTokens(part.text);
        else imagesTokens += BLOCK_OVERHEAD + IMAGE_TOKENS;
      }
    } else if (message.role === "assistant") {
      conversationTokens += MESSAGE_OVERHEAD + textTokens(message.text);
      for (const block of message.thinking ?? []) {
        conversationTokens += BLOCK_OVERHEAD + textTokens(block.text) + opaqueTokens(block.signature) + opaqueTokens(block.redacted) + textTokens(block.id ?? "");
      }
      const next = fitted.messages[index + 1];
      const answered = new Set(next?.role === "tool" ? next.results.map((result) => result.id) : []);
      for (const call of message.toolCalls ?? []) {
        conversationTokens += TOOL_OVERHEAD + textTokens(call.id) + textTokens(call.name) + textTokens(JSON.stringify(call.input)) + opaqueTokens(call.signature);
        if (!answered.has(call.id)) conversationTokens += MESSAGE_OVERHEAD + TOOL_OVERHEAD + 80;
      }
    } else {
      toolOutputsTokens += MESSAGE_OVERHEAD;
      for (const result of message.results) {
        toolOutputsTokens += BLOCK_OVERHEAD + textTokens(result.id) + textTokens(result.output);
        imagesTokens += (result.images?.length ?? 0) * (BLOCK_OVERHEAD + IMAGE_TOKENS);
      }
    }
  }

  const rawCategories: Array<Omit<ContextCategory, "share">> = [
    { id: "system_core", label: "System & rules", placement: "stable", tokens: systemCoreTokens },
    { id: "memory", label: "Memory", placement: "stable", tokens: memoryTokens },
    { id: "skills", label: "Skills", placement: "stable", tokens: skillsTokens },
    { id: "mcp_catalog", label: "MCP catalog", placement: "stable", tokens: mcpCatalogTokens },
    { id: "tools_builtin", label: "Built-in tools", placement: "stable", tokens: toolsBuiltinTokens },
    { id: "tools_mcp", label: "MCP tools", placement: "stable", tokens: toolsMcpTokens },
    { id: "system_volatile", label: "Volatile prompt", placement: "volatile", tokens: systemVolatileTokens },
    { id: "conversation", label: "Conversation", placement: "history", tokens: conversationTokens },
    { id: "tool_outputs", label: "Tool outputs", placement: "history", tokens: toolOutputsTokens },
    { id: "images", label: "Images", placement: "history", tokens: imagesTokens },
  ];
  const estimatedTotal = fitted.tokens;
  const totalBase = Math.max(1, estimatedTotal);
  const categories: ContextCategory[] = rawCategories
    .filter((entry) => entry.tokens > 0)
    .map((entry) => ({ ...entry, share: entry.tokens / totalBase }));

  const effectiveResults = new Map<string, { id: string; name: string; output: string; images?: readonly unknown[] }>();
  for (const message of fitted.messages) {
    if (message.role !== "tool") continue;
    for (const result of message.results) effectiveResults.set(result.id, result);
  }

  const calls = callsById(options.canonicalMessages);
  const trace = options.cacheTrace ?? [];
  const lastTrace = trace.length ? trace[trace.length - 1] : undefined;
  const cachedPrefixActive = Boolean(lastTrace && (lastTrace.cacheReadTokens > 0 || lastTrace.cacheWriteTokens > 0));
  const pinOffset = afterPins.length - options.canonicalMessages.length;
  const heavyAll: ContextHeavyItem[] = [];
  let savedTokens = 0;

  for (const [messageIndex, message] of options.canonicalMessages.entries()) {
    if (message.role !== "tool") continue;
    for (const canonicalResult of message.results) {
      const effectiveResult = effectiveResults.get(canonicalResult.id) ?? canonicalResult;
      const originalTokens = toolResultTokens(canonicalResult);
      const effectiveTokens = toolResultTokens(effectiveResult);
      const pinId = toolPinId(canonicalResult.id);
      const isEvicted = evicted.has(canonicalResult.id);
      const isPinned = pinnedIdSet.has(pinId);
      const hasImages = Boolean(canonicalResult.images?.length);
      const itemSaved = Math.max(0, originalTokens - effectiveTokens);
      if (isEvicted) savedTokens += itemSaved;
      if (!isEvicted && !isPinned && !hasImages && originalTokens < HEAVY_ITEM_MIN_TOKENS) continue;
      const call = calls.get(canonicalResult.id);
      const recoverable = Boolean(recoveryHint(canonicalResult, call));
      const inCachedPrefix = Boolean(cachedPrefixActive && lastTrace && messageIndex + pinOffset < lastTrace.messageHashes.length);
      heavyAll.push({
        callId: canonicalResult.id,
        pinId,
        tool: canonicalResult.name,
        label: heavyItemLabel(canonicalResult, call, options.labelRedactor),
        originalTokens,
        effectiveTokens,
        savedTokens: itemSaved,
        rung: isEvicted ? "evicted" : rungOf(effectiveResult.output),
        evicted: isEvicted,
        pinned: isPinned,
        recoverable,
        inCachedPrefix,
        hasImages,
        messageIndex,
      });
    }
  }

  heavyAll.sort((a, b) => (b.originalTokens - a.originalTokens) || (b.messageIndex - a.messageIndex));
  const pinnedOrEvicted = heavyAll.filter((item) => item.evicted || item.pinned);
  const restHeavy = heavyAll.filter((item) => !item.evicted && !item.pinned);
  const heavyItems = [...pinnedOrEvicted, ...restHeavy.slice(0, Math.max(0, MAX_HEAVY_ITEMS - pinnedOrEvicted.length))]
    .sort((a, b) => (b.originalTokens - a.originalTokens) || (b.messageIndex - a.messageIndex));

  const pinnedItems: ContextPinSummary[] = pinnedList.map((pin) => ({
    id: pin.id,
    kind: pin.kind,
    label: options.labelRedactor ? options.labelRedactor(pin.label) : pin.label,
    ...(pin.tool ? { tool: pin.tool } : {}),
    ...(pin.callId ? { callId: pin.callId } : {}),
    tokens: pin.tokens,
    truncated: pin.truncated === true,
    carriedOver: pin.carriedOver === true,
  }));
  const pinnedTokens = pinnedItems.reduce((sum, pin) => sum + pin.tokens, 0);
  const { entries: messages, canCompactSpan } = buildMessageUnits(options.canonicalMessages, pinnedIdSet, options.labelRedactor);

  const currentPrefix = fingerprintRequestPrefix({
    system: options.system,
    tools: options.tools,
    messages: fitted.messages,
    providerWire: options.providerWire,
  });
  const cache = analyzeCacheHealth(trace, { ...(options.modelId ? { modelId: options.modelId } : {}), ...currentPrefix });

  return {
    sessionId: options.sessionId,
    ...(options.modelId ? { modelId: options.modelId } : {}),
    ...(options.providerWire ? { providerWire: options.providerWire } : {}),
    windowTokens: options.windowTokens,
    provisional: options.provisional,
    inputBudget,
    outputReserve: options.outputReserve,
    estimatedTotal,
    savedTokens,
    utilization: Math.min(1, estimatedTotal / Math.max(1, effectiveWindow)),
    evictedCount: evicted.size,
    pinnedCount: pinnedItems.length,
    pinnedTokens,
    pinCapChars: MAX_TOTAL_PIN_CHARS,
    pinnedItems,
    messages,
    canCompactSpan,
    categories,
    cache,
    heavyItems,
  };
}
