import { CHATGPT_API_ROOT } from "../chatgpt-plan.js";
import { modelCapabilities } from "./capabilities.js";
import { UNKNOWN_OUTPUT_TOKENS, budgetWindow, outputReserve } from "./context.js";
import { imageRequestProblem } from "./images.js";
import { THINKING_BUDGET, claudeThinking, effortTiers, isCustomProvider, splitModelId, type ResolvedProvider, type Tier } from "./providers.js";

/**
 * One streaming chat call against a provider, in the harness's own message
 * shape. The two wire formats differ in every detail (roles, tool calls,
 * reasoning, usage); this file is the only place that knows either of them.
 */

export type ImagePart = { type: "image"; mediaType: string; data: string };
export type ContentPart = { type: "text"; text: string } | ImagePart;
/**
 * `started`, `replaySafe`, `approvalPending` and `approvalState` are harness
 * bookkeeping: set from the session log, never sent to a provider. `signature`
 * is a provider's opaque thought signature for the call (Gemini), sent back
 * only to the model that produced it.
 */
export type ToolCall = {
  id: string;
  name: string;
  input: Record<string, unknown>;
  started?: boolean;
  replaySafe?: boolean;
  /** Set when an approval record exists and the call never started. The approval itself is not kept across a restart. */
  approvalPending?: boolean;
  approvalState?: "pending" | "allowed" | "rejected" | "cancelled" | "expired";
  signature?: string;
};
/**
 * A reply's reasoning, sent back to the model that produced it. Anthropic
 * thinking blocks carry their signature; an OpenAI Responses reasoning item
 * carries its id and its encrypted content in `signature`; a Chat Completions
 * `reasoning_content` is text only.
 */
export type ThinkingBlock = { text: string; signature?: string; redacted?: string; id?: string };
/** `modelId` is harness bookkeeping for cross-model routing; never sent to a provider. */
export type AssistantMessage = { role: "assistant"; text: string; thinking?: ThinkingBlock[]; toolCalls?: ToolCall[]; modelId?: string };
export type ToolResultMessage = { role: "tool"; results: Array<{ id: string; name: string; output: string; isError?: boolean; images?: ImagePart[] }> };
export type ChatMessage = { role: "user"; content: ContentPart[] } | AssistantMessage | ToolResultMessage;
export type ToolSchema = { name: string; description: string; parameters: Record<string, unknown> };

export type StreamEvent =
  | { type: "text"; delta: string }
  | { type: "reasoning"; delta: string }
  /** `inputTokens` is the uncached prompt. Cache counters are disjoint from it. */
  | { type: "usage"; inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number }
  | { type: "done"; message: AssistantMessage; stopReason: string };

/** Stable prefix (cached) plus the part that may change between calls. */
export type SystemPrompt = { stable: string; volatile: string };

export type StreamTimeouts = { idleMs?: number; firstEventMs?: number; headersMs?: number };

/**
 * Stable failure codes. Retry and the UI branch on these, not on the wording
 * of a provider's error body. `MISSING_CREDENTIAL` means no key was configured;
 * `INVALID_CREDENTIAL` means a key was sent and rejected.
 */
export type ProviderFailureCode =
  | "RATE_LIMIT"
  | "CONTEXT_WINDOW_EXCEEDED"
  | "MISSING_CREDENTIAL"
  | "INVALID_CREDENTIAL"
  | "CHATGPT_AUTH_REQUIRED"
  | "CHATGPT_PLAN_LIMIT"
  | "EMPTY_RESPONSE"
  | "TIMEOUT"
  | "TRANSPORT"
  | "SERVER"
  | "STREAM_CLOSED"
  | "MALFORMED_RESPONSE";

/** A provider's 400 prose that means the input does not fit, even when the code says nothing. Exported so the host can retry an overflow reactively. */
export const CONTEXT_WINDOW = /context window|context length|maximum context|too many tokens|prompt is too long|exceeds the context|max(?:imum)? context|input is too long/i;

/**
 * The context limit a provider states in its own overflow prose, when it states one. The
 * patterns anchor to maximum-phrasings, so a prompt-size count in the same sentence ("your
 * messages resulted in 150000 tokens") is never mistaken for the window. Values outside the
 * plausible band are ignored: a stated limit is trusted only when it looks like one.
 */
export function parseContextLimit(message: string): number | null {
  for (const pattern of [/maximum context length is (\d+)/i, /maximum context length of (\d+)/i, /context length (?:is|of) (\d+)/i, /(\d+) tokens? > (\d+)/i]) {
    const match = message.match(pattern);
    if (!match) continue;
    const stated = Number(match[match.length - 1]);
    if (Number.isFinite(stated) && stated >= 1024 && stated <= 10_000_000) return stated;
  }
  return null;
}

/** Map an HTTP status and a provider message onto one code. Status wins over prose except for a context-window overflow, which is never a retry. */
export function classifyProviderFailure(status: number | undefined, message: string): ProviderFailureCode {
  if (status === 429) return "RATE_LIMIT";
  if (status === 401 || status === 403) return "INVALID_CREDENTIAL";
  if (CONTEXT_WINDOW.test(message)) return "CONTEXT_WINDOW_EXCEEDED";
  if (status === 408) return "TIMEOUT";
  if (status === 409 || (status != null && status >= 500)) return "SERVER";
  if (/sent nothing|stopped sending/i.test(message)) return "EMPTY_RESPONSE";
  if (/could not reach|network|fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT/i.test(message)) return "TRANSPORT";
  if (/ended the reply early|stream error/i.test(message)) return "STREAM_CLOSED";
  if (status == null) return "TRANSPORT";
  return "MALFORMED_RESPONSE";
}

/**
 * What a provider's mid-stream error frame means for a retry, read from the
 * frame's own `type` (Anthropic) or `code` (the OpenAI family) rather than its
 * prose. A stream that fails after a 200 has no status, and with none every
 * such failure used to read as a dropped connection and was retried, including
 * the ones that can never succeed. `undefined` leaves the old reading.
 */
export function classifyStreamError(kind: string | undefined, message: string): ProviderFailureCode | undefined {
  const name = (kind ?? "").toLowerCase();
  if (name === "context_length_exceeded" || CONTEXT_WINDOW.test(message)) return "CONTEXT_WINDOW_EXCEEDED";
  if (["overloaded_error", "api_error", "server_error", "internal_error", "service_unavailable", "bad_gateway", "engine_overloaded_error"].includes(name)) return "SERVER";
  if (["rate_limit_error", "rate_limit_exceeded", "too_many_requests", "tokens", "requests"].includes(name)) return "RATE_LIMIT";
  if (["timeout_error", "request_timeout", "gateway_timeout"].includes(name)) return "TIMEOUT";
  if (["authentication_error", "permission_error", "invalid_api_key", "invalid_authentication"].includes(name)) return "INVALID_CREDENTIAL";
  // Nothing about the same request will change: an invalid or unknown request, a refusal, an exhausted quota.
  if (["invalid_request_error", "not_found_error", "request_too_large", "invalid_prompt", "content_filter", "insufficient_quota", "billing_error", "unsupported_value", "invalid_value"].includes(name)) return "MALFORMED_RESPONSE";
  return undefined;
}

export class ProviderError extends Error {
  readonly code: ProviderFailureCode;
  constructor(message: string, readonly status?: number, code?: ProviderFailureCode, readonly retryAfterMs?: number) {
    super(message);
    this.name = "ProviderError";
    this.code = code ?? classifyProviderFailure(status, message);
  }
}

/** The longest wait a provider can ask for that is still worth taking: the host's whole retry budget. Beyond it the caller reports the failure instead. */
export const RETRY_AFTER_MAX_MS = 120_000;

/** `Retry-After` as a delay, capped at the retry budget. Delta-seconds or an HTTP date. Unusable values are ignored. */
export function parseRetryAfter(header: string | null, now = Date.now()): number | undefined {
  if (!header?.trim()) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(RETRY_AFTER_MAX_MS, Math.ceil(seconds * 1000));
  const when = Date.parse(header);
  if (!Number.isFinite(when)) return undefined;
  return Math.min(RETRY_AFTER_MAX_MS, Math.max(0, when - now));
}

/** Codes the host may retry, still inside the elapsed budget from Phase 1. An empty body that carried an HTTP status is not a hung stream. */
export function isTransientProviderError(error: ProviderError): boolean {
  if (error.code === "EMPTY_RESPONSE") return error.status == null;
  return error.code === "RATE_LIMIT" || error.code === "TIMEOUT" || error.code === "SERVER" || error.code === "TRANSPORT" || error.code === "STREAM_CLOSED";
}

export type ChatRequest = {
  provider: ResolvedProvider;
  modelId: string;
  system: SystemPrompt;
  messages: ChatMessage[];
  tools: readonly ToolSchema[];
  effort?: string;
  /** Catalog-reported reasoning support for custom OpenAI-compatible providers. */
  listedReasoning?: boolean;
  /** The catalog's own effort list for this model, when it names one (OpenRouter does). */
  listedEfforts?: readonly string[];
  /** Catalog evidence that this model accepts images. Null is unknown; false rejects before the call. */
  listedImages?: boolean | null;
  /** A completion cap the user or catalog set, in tokens. */
  listedOutput?: number | null;
  /** The host's fitted output reserve, used as the wire cap for this request. */
  outputTokens?: number;
  /**
   * One opaque id per thread, sent where a provider routes its prompt cache by
   * one (OpenAI Responses `prompt_cache_key`), so a thread's calls reach the
   * machine that holds its prefix. Never a secret or a personal detail.
   */
  cacheKey?: string;
  signal?: AbortSignal;
  /** Tests shorten the watchdogs. Production uses the defaults. */
  timeouts?: StreamTimeouts;
  /** Tests point this at a stub; the bridge uses the global fetch. */
  fetchImpl?: typeof fetch;
};

/** No byte from the provider for this long, after the first frame, ends the call. */
const IDLE_MS = 180_000;
/** No complete frame for this long after the provider accepts ends the call. A separate clock from the idle one: accepting and then hanging is not the same as going quiet mid-stream. */
const FIRST_EVENT_MS = 60_000;
/** No response headers for this long after the request is sent: the provider took the connection and went quiet. */
const HEADERS_MS = 60_000;
/** One server-sent event may not grow past this. A custom endpoint that never ends an event would otherwise fill the process's memory. */
const MAX_EVENT_CHARS = 16 * 1024 * 1024;

/** A reply cut off by a provider limit. Streamed tool arguments can be valid JSON and still incomplete. */
export function isTruncatedStop(stopReason: string): boolean {
  return stopReason === "length" || stopReason === "max_tokens" || stopReason === "max_output_tokens" || stopReason === "model_context_window_exceeded" || stopReason === "incomplete" || stopReason.startsWith("incomplete:");
}

export function truncatedToolResult(name: string): string {
  return `Tool call "${name}" was not executed: the response was cut off by a provider limit, so its arguments may be truncated. Re-issue the tool call with complete arguments.`;
}

/** Interrupted before the harness recorded the call as started. Safe to retry. */
export const TOOL_NOT_STARTED = "The tool call was interrupted before it started. Retry it if it is still needed.";
/** An approval was still open, or had been granted only in memory, when the process stopped. The call did not run. */
export const TOOL_APPROVAL_INTERRUPTED = "The tool call was waiting on approval when the turn was interrupted. It did not run, and that approval was not kept. Ask the user before trying it again.";
/** The user or a timeout had already refused the call, and the refusal was not written as a result. */
export const TOOL_APPROVAL_REFUSED = "The tool call was not approved, and it did not run. Do not retry it unless the user asks.";
/** Started, and no result was saved. The model must not assume it can just run it again. */
export const TOOL_OUTCOME_UNKNOWN = "The tool call started, but no result was recorded. Its outcome is unknown. Retry only if it is read-only or idempotent. If it may have changed files or run a command, check the workspace or ask the user before retrying. Do not retry blindly.";
/** A declared read-only call interrupted after it started: no side effects, so a retry is safe. */
export const TOOL_INTERRUPTED_READ = "The tool call was interrupted after it started, before its result was recorded. It is a read-only tool with no side effects, so it is safe to call again if the result is still needed.";

/** What an unanswered call's filler says: a lost approval, never started, a safe read, or an unknown outcome. */
export function interruptedOutput(call: ToolCall): string {
  if (!call.started && call.approvalPending) {
    return call.approvalState === "rejected" || call.approvalState === "cancelled" || call.approvalState === "expired" ? TOOL_APPROVAL_REFUSED : TOOL_APPROVAL_INTERRUPTED;
  }
  if (!call.started) return TOOL_NOT_STARTED;
  return call.replaySafe ? TOOL_INTERRUPTED_READ : TOOL_OUTCOME_UNKNOWN;
}
const MAX_TOKENS = 32_000;

/** The output cap and the reserve used for fitting must describe the same request. */
export function requestOutputTokens(options: {
  providerId: string;
  model: string;
  wire: ResolvedProvider["wire"];
  listedOutput?: number | null;
  window?: number | null;
}): number {
  const knownOutput = modelCapabilities(options).output.value;
  const listed = options.listedOutput != null && Number.isFinite(options.listedOutput) && options.listedOutput > 0;
  const knownWindow = options.window != null && Number.isFinite(options.window) && options.window > 1;
  const preferred = listed
    ? Math.trunc(options.listedOutput!)
    : knownWindow ? Math.min(knownOutput ?? Infinity, Math.max(1, outputReserve(options.window!))) : Math.min(knownOutput ?? UNKNOWN_OUTPUT_TOKENS, UNKNOWN_OUTPUT_TOKENS);
  // A mistaken output limit larger than the context must not crowd out all
  // input. An unknown window uses a provisional budget, not a model claim.
  return Math.max(1, Math.min(preferred, Math.floor(budgetWindow(knownWindow ? options.window : null) / 2)));
}

function wireOutputTokens(request: ChatRequest): number {
  if (request.outputTokens != null && Number.isFinite(request.outputTokens) && request.outputTokens > 0) return Math.trunc(request.outputTokens);
  const { model } = splitModelId(request.modelId);
  return requestOutputTokens({ providerId: request.provider.id, model, wire: request.provider.wire, listedOutput: request.listedOutput });
}

export async function* streamChat(request: ChatRequest): AsyncGenerator<StreamEvent> {
  const repaired = repairHistory(request.messages);
  const { model } = splitModelId(request.modelId);
  const supported = modelCapabilities({ providerId: request.provider.id, model, wire: request.provider.wire, ...(request.listedImages != null ? { listedImages: request.listedImages } : {}) }).images.value;
  const images = imageRequestProblem(repaired, supported);
  // Before any fetch, so a rejected image is not billed. Tool arguments are not rewritten.
  if (images) throw new ProviderError(images, undefined, "MALFORMED_RESPONSE");
  if (request.provider.wire === "anthropic") yield* streamAnthropic({ ...request, messages: repaired });
  // Both OpenAI routes use Responses, with a different request shape for plan usage.
  else if (request.provider.id === "openai" || request.provider.chatGpt) yield* streamResponses({ ...request, messages: repaired });
  else yield* streamOpenAi({ ...request, messages: repaired });
}

/**
 * A stopped turn can leave an assistant tool call with no result, and both
 * APIs reject a history like that. Missing results are filled in as
 * cancelled, and back-to-back user messages are merged.
 */
export function repairHistory(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    const previous = out[out.length - 1];
    if (message.role === "user" && previous?.role === "user") {
      out[out.length - 1] = { role: "user", content: [...previous.content, ...message.content] };
      continue;
    }
    out.push(message);
    if (message.role === "assistant" && message.toolCalls?.length) {
      const next = messages[index + 1];
      const answered = new Set(next?.role === "tool" ? next.results.map((result) => result.id) : []);
      const missing = message.toolCalls.filter((call) => !answered.has(call.id));
      if (!missing.length) continue;
      const filler = missing.map((call) => ({ id: call.id, name: call.name, output: interruptedOutput(call), isError: true }));
      if (next?.role === "tool") {
        messages = [...messages.slice(0, index + 1), { role: "tool", results: [...next.results, ...filler] }, ...messages.slice(index + 2)];
      } else {
        out.push({ role: "tool", results: filler });
      }
    }
  }
  return out;
}

async function post(request: ChatRequest, url: string, headers: Record<string, string>, body: unknown): Promise<Response> {
  const fetcher = request.fetchImpl ?? fetch;
  let response: Response;
  // The caller's Stop and a clock for the headers share one signal. The clock is
  // dropped once headers arrive; Stop stays linked, so it still ends the body.
  const controller = new AbortController();
  let silent = false;
  const stop = () => controller.abort(request.signal?.reason);
  if (request.signal?.aborted) stop(); else request.signal?.addEventListener("abort", stop, { once: true });
  const headersMs = request.timeouts?.headersMs ?? HEADERS_MS;
  const timer = setTimeout(() => { silent = true; controller.abort(); }, headersMs);
  timer.unref?.();
  try {
    response = await fetcher(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: controller.signal, ...(request.provider.chatGpt ? { redirect: "error" } : {}) });
  } catch (error) {
    request.signal?.removeEventListener("abort", stop);
    if (request.signal?.aborted) throw error;
    if (silent) throw new ProviderError(`${request.provider.name} did not answer within ${Math.round(headersMs / 1000)}s.`, undefined, "TIMEOUT");
    throw new ProviderError(`Could not reach ${request.provider.name}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    if (request.provider.chatGpt) {
      const raw = await response.text().catch(() => "");
      const failure = json(raw);
      const detail = failure?.error ?? failure?.detail ?? raw;
      throw chatGptFailure(detail, response, response.status);
    }
    throw new ProviderError(await errorText(request.provider.name, response), response.status, undefined, parseRetryAfter(response.headers.get("retry-after")));
  }
  if (!response.body) throw new ProviderError(`${request.provider.name} sent an empty response.`, response.status, "EMPTY_RESPONSE");
  return response;
}

function chatGptFailure(detail: unknown, response: Response, status?: number): ProviderError {
  const error = typeof detail === "object" && detail !== null ? detail as { code?: unknown; message?: unknown; param?: unknown } : undefined;
  const code = typeof error?.code === "string" ? error.code : undefined;
  const text = typeof error?.message === "string" ? error.message : typeof detail === "string" ? detail : "";
  const requestId = response.headers.get("x-request-id");
  const diagnostic = [status ? `HTTP ${status}` : null, code, typeof error?.param === "string" ? error.param : null, requestId ? `request ${requestId}` : null].filter(Boolean).join(" · ");
  const failure = (message: string, kind?: ProviderFailureCode) => new ProviderError(`${message}${diagnostic ? ` (${diagnostic})` : ""}`, status, kind, parseRetryAfter(response.headers.get("retry-after")));
  if (code === "subscription_sharing_usage_limit_exceeded") return failure("ChatGPT plan usage limit reached. Review your limits in ChatGPT usage settings.", "CHATGPT_PLAN_LIMIT");
  if (code === "subscription_sharing_user_not_eligible") return failure("ChatGPT plan usage is unavailable for this account or workspace.", "MALFORMED_RESPONSE");
  if (code === "subscription_sharing_usage_unavailable" || code === "subscription_sharing_user_unavailable") return failure("ChatGPT plan usage is temporarily unavailable.", "SERVER");
  if (status === 401 || code === "subscription_sharing_invalid_user") return failure("ChatGPT could not authorize this request. Check your account in Settings → Models.", "CHATGPT_AUTH_REQUIRED");
  return failure(`ChatGPT plan request failed.${text ? ` ${text.slice(0, 600)}` : ""}`, classifyStreamError(code, text) ?? (status == null ? "MALFORMED_RESPONSE" : undefined));
}

async function errorText(name: string, response: Response): Promise<string> {
  let detail = "";
  try {
    const raw = await response.text();
    try {
      // `detail` is the RFC 7807 problem shape NVIDIA NIM answers with.
      const parsed = JSON.parse(raw) as { error?: { message?: string } | string; message?: string; detail?: string };
      detail = typeof parsed.error === "string" ? parsed.error : parsed.error?.message ?? parsed.message ?? parsed.detail ?? raw;
    } catch {
      detail = raw;
    }
  } catch { /* no body */ }
  const hint = response.status === 401 || response.status === 403 ? " Check the key in Settings → Models." : response.status === 429 ? " The provider is rate-limiting this key; wait, then retry." : "";
  return `${name} returned ${response.status}${detail ? `: ${detail.slice(0, 600)}` : ""}.${hint}`;
}

/** Server-sent events: yields each event's name and data payload. */
async function* sse(response: Response, signal?: AbortSignal, timeouts?: StreamTimeouts): AsyncGenerator<{ event?: string; data: string }> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let timer: NodeJS.Timeout | undefined;
  let sawFrame = false;
  // The cancel reason is not always the error `read` rejects with, so the kind lives here.
  let timedOut: "first-event" | "idle" | undefined;
  const arm = (kind: "first-event" | "idle", ms: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = kind;
      void reader.cancel(new Error(kind)).catch(() => {});
    }, ms);
    timer.unref?.();
  };
  const watchdog = () => {
    if (!timedOut) return null;
    return new ProviderError(timedOut === "first-event" ? "The provider accepted the request but sent nothing." : "The provider stopped sending.", undefined, "EMPTY_RESPONSE");
  };
  try {
    arm("first-event", timeouts?.firstEventMs ?? FIRST_EVENT_MS);
    for (;;) {
      if (signal?.aborted) return;
      let read: ReadableStreamReadResult<Uint8Array>;
      try {
        read = await reader.read();
      } catch (error) {
        if (signal?.aborted) return;
        throw watchdog() ?? error;
      }
      if (timedOut) throw watchdog();
      if (read.done) break;
      // Bytes before the first complete frame do not postpone the first-event clock.
      if (sawFrame) arm("idle", timeouts?.idleMs ?? IDLE_MS);
      buffer += decoder.decode(read.value, { stream: true }).replace(/\r\n/g, "\n");
      if (buffer.length > MAX_EVENT_CHARS) {
        void reader.cancel(new Error("event too large")).catch(() => {});
        throw new ProviderError("The provider sent a single event larger than 16 MB, so the reply was dropped.", undefined, "MALFORMED_RESPONSE");
      }
      let boundary: number;
      while ((boundary = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        let event: string | undefined;
        const data: string[] = [];
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        }
        if (!data.length) continue;
        if (!sawFrame) {
          sawFrame = true;
          arm("idle", timeouts?.idleMs ?? IDLE_MS);
        }
        yield { event, data: data.join("\n") };
      }
    }
  } finally {
    if (timer) clearTimeout(timer);
    reader.releaseLock();
  }
}

function json(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function parseArgs(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  return json(raw) ?? { _unparsed: raw };
}

/**
 * A stream that closes without its end marker is not a finished reply: the
 * partial text or tool call must not be taken as the model's answer. Neither
 * carries a status, so both stay retryable inside the elapsed budget.
 */
function closedEarly(request: ChatRequest, opened: boolean, finished: boolean) {
  if (!opened) throw new ProviderError(`${request.provider.name} closed the stream without sending a reply.`, undefined, "EMPTY_RESPONSE");
  if (!finished) throw new ProviderError(`${request.provider.name} ended the reply early.`, undefined, "STREAM_CLOSED");
}

// ─── Anthropic Messages ─────────────────────────────────────────────────────

function withoutThinking(message: ChatMessage): ChatMessage {
  return message.role === "assistant" && message.thinking?.length ? { ...message, thinking: undefined } : message;
}

/**
 * Prompt-cache breakpoints on the history. The last message writes the prefix
 * the next call reads; the message that ended the previous call is marked too,
 * so the read hits even when a step adds more blocks than the cache looks back
 * over. With the tools and system breakpoints that is all four allowed.
 */
export function cacheHistory(messages: Array<{ role: string; content: unknown[] }>): Array<{ role: string; content: unknown[] }> {
  const marks = new Set([messages.length - 1, messages.length - 3].filter((index) => index >= 0));
  return messages.map((message, index) => {
    if (!marks.has(index)) return message;
    let last = message.content.length - 1;
    // A thinking block cannot carry a breakpoint; mark the block before it.
    while (last >= 0 && /thinking/.test(String((message.content[last] as { type?: unknown }).type))) last -= 1;
    if (last < 0) return message;
    const content = [...message.content];
    content[last] = { ...(content[last] as Record<string, unknown>), cache_control: { type: "ephemeral" } };
    return { ...message, content };
  });
}

/**
 * Tool ids minted by another provider can carry characters or lengths a strict
 * provider rejects. Keep every already-safe id exactly as it is — a provider's
 * own history keeps its prompt-cache prefix — and map only unsafe ids through
 * one map shared by calls and results, so pairing survives. Returns the input
 * array unchanged when every id is safe.
 */
const SAFE_TOOL_ID = /^[A-Za-z0-9_-]{1,64}$/;
export function safeToolIds(messages: ChatMessage[]): ChatMessage[] {
  let unsafe = false;
  const used = new Set<string>();
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const call of message.toolCalls ?? []) {
        used.add(call.id);
        if (!SAFE_TOOL_ID.test(call.id)) unsafe = true;
      }
    } else if (message.role === "tool") {
      for (const result of message.results) {
        used.add(result.id);
        if (!SAFE_TOOL_ID.test(result.id)) unsafe = true;
      }
    }
  }
  if (!unsafe) return messages;
  const mapped = new Map<string, string>();
  let next = 0;
  const replacement = (id: string): string => {
    const known = mapped.get(id);
    if (known) return known;
    let candidate: string;
    do { candidate = `glitter_tool_${++next}`; } while (used.has(candidate));
    used.add(candidate);
    mapped.set(id, candidate);
    return candidate;
  };
  return messages.map((message) => {
    if (message.role === "assistant" && message.toolCalls?.length) {
      return { ...message, toolCalls: message.toolCalls.map((call) => SAFE_TOOL_ID.test(call.id) ? call : { ...call, id: replacement(call.id) }) };
    }
    if (message.role === "tool") {
      return { ...message, results: message.results.map((result) => SAFE_TOOL_ID.test(result.id) ? result : { ...result, id: replacement(result.id) }) };
    }
    return message;
  });
}

export function anthropicMessages(messages: ChatMessage[]) {
  messages = safeToolIds(messages);
  const out: Array<{ role: string; content: unknown[] }> = [];
  for (const message of messages) {
    let next: { role: string; content: unknown[] };
    if (message.role === "user") {
      next = {
        role: "user",
        content: message.content.map((part) => part.type === "text"
          ? { type: "text", text: part.text }
          : { type: "image", source: { type: "base64", media_type: part.mediaType, data: part.data } }),
      };
    } else if (message.role === "tool") {
      next = {
        role: "user",
        content: message.results.map((result) => ({
          type: "tool_result",
          tool_use_id: result.id,
          content: result.images?.length ? [
            { type: "text", text: result.output || "(no output)" },
            ...result.images.map((image) => ({ type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data } })),
          ] : result.output || "(no output)",
          ...(result.isError ? { is_error: true } : {}),
        })),
      };
    } else {
      const content: unknown[] = [];
      for (const block of message.thinking ?? []) {
        // An OpenAI reasoning item is not a Claude thinking block.
        if (block.id) continue;
        if (block.redacted) content.push({ type: "redacted_thinking", data: block.redacted });
        else if (block.signature) content.push({ type: "thinking", thinking: block.text, signature: block.signature });
      }
      if (message.text) content.push({ type: "text", text: message.text });
      for (const call of message.toolCalls ?? []) content.push({ type: "tool_use", id: call.id, name: call.name, input: call.input });
      if (!content.length) content.push({ type: "text", text: "(no reply)" });
      next = { role: "assistant", content };
    }
    // Tool results are user messages. A steer after them must share that message; Anthropic rejects two user messages in a row.
    const previous = out[out.length - 1];
    if (next.role === "user" && previous?.role === "user") previous.content.push(...next.content);
    else out.push(next);
  }
  return out;
}

/**
 * The request fields that carry a Claude model's reasoning. Claude 4.6 and
 * later take adaptive thinking with `output_config.effort` and reject a token
 * budget; older families keep the budget. First-party models that check a
 * replayed thinking block against its history drop a mismatched block instead
 * of failing the call, as a backstop to the append-only history.
 */
export function anthropicReasoning(providerId: string, model: string, effort: string | undefined, listedEfforts?: readonly string[], outputTokens = MAX_TOKENS): { fields: Record<string, unknown>; beta?: string; thinkingOff: boolean } {
  const thinking = claudeThinking(model);
  if (!thinking) return { fields: {}, thinkingOff: true };
  const tiers = effortTiers(providerId, model, "anthropic", undefined, listedEfforts) as string[];
  const tier = effort && tiers.includes(effort) ? effort as Tier : undefined;
  if (thinking.mode === "budget") {
    const budget = tier && tier !== "none" ? THINKING_BUDGET[tier] : undefined;
    if (!budget) return { fields: {}, thinkingOff: true };
    if (outputTokens <= 1_024) throw new ProviderError("This reasoning effort requires max output tokens above 1,024. Raise the model's output limit or turn reasoning off.", undefined, "MALFORMED_RESPONSE");
    const answerRoom = Math.min(4_000, Math.floor(outputTokens / 2));
    return { fields: { thinking: { type: "enabled", budget_tokens: Math.min(budget, MAX_TOKENS - 4_000, Math.max(1_024, outputTokens - answerRoom)) } }, thinkingOff: false };
  }
  if (tier === "none") {
    return thinking.off === "disabled" ? { fields: { thinking: { type: "disabled" } }, thinkingOff: true } : { fields: {}, thinkingOff: true };
  }
  if (!tier && !thinking.defaultOn) return { fields: {}, thinkingOff: true };
  const bound = thinking.binding && providerId === "anthropic";
  return {
    fields: {
      thinking: {
        type: "adaptive",
        ...(thinking.display ? { display: "summarized" } : {}),
        ...(bound ? { block_binding: { prefix_mismatch_behavior: "drop_block" } } : {}),
      },
      ...(tier ? { output_config: { effort: tier } } : {}),
    },
    ...(bound ? { beta: THINKING_BINDING_BETA } : {}),
    thinkingOff: false,
  };
}

const THINKING_BINDING_BETA = "thinking-binding-controls-2026-08-01";

async function* streamAnthropic(request: ChatRequest): AsyncGenerator<StreamEvent> {
  const { model } = splitModelId(request.modelId);
  const outputLimit = wireOutputTokens(request);
  const reasoning = anthropicReasoning(request.provider.id, model, request.effort, request.listedEfforts, outputLimit);
  // A thinking-off request carries no thinking blocks: a model with thinking
  // disabled rejects a replayed block whose history has changed.
  const messages = reasoning.thinkingOff && claudeThinking(model)?.mode === "adaptive" ? request.messages.map(withoutThinking) : request.messages;
  const body: Record<string, unknown> = {
    model,
    max_tokens: outputLimit,
    system: anthropicSystem(request.system),
    messages: cacheHistory(anthropicMessages(messages)),
    stream: true,
    ...(request.tools.length ? { tools: anthropicTools(request.tools) } : {}),
    ...reasoning.fields,
  };
  const headers: Record<string, string> = { "x-api-key": request.provider.apiKey, "anthropic-version": "2023-06-01", ...(reasoning.beta ? { "anthropic-beta": reasoning.beta } : {}) };
  const response = await post(request, `${request.provider.root}/messages`, headers, body);
  type Usage = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
  type Block = { type: string; text: string; signature?: string; data?: string; id?: string; name?: string; json: string };
  const blocks: Block[] = [];
  let stopReason = "end_turn";
  let opened = false;
  let finished = false;
  for await (const { data } of sse(response, request.signal, request.timeouts)) {
    const frame = json(data);
    if (!frame) continue;
    const type = frame.type;
    if (type === "message_start") opened = true;
    else if (type === "message_stop") finished = true;
    if (type === "error") {
      const error = frame.error as { message?: string; type?: string } | undefined;
      const message = error?.message ?? "stream error";
      throw new ProviderError(`${request.provider.name}: ${message}`, undefined, classifyStreamError(error?.type, message));
    }
    if (type === "message_start") {
      const usage = (frame.message as { usage?: Usage } | undefined)?.usage;
      // Anthropic's input_tokens excludes cache. The window is the sum of the three.
      if (usage && (usage.input_tokens != null || usage.cache_read_input_tokens != null || usage.cache_creation_input_tokens != null)) {
        yield {
          type: "usage",
          ...(usage.input_tokens != null ? { inputTokens: usage.input_tokens } : {}),
          ...(usage.cache_read_input_tokens != null ? { cacheReadTokens: usage.cache_read_input_tokens } : {}),
          ...(usage.cache_creation_input_tokens != null ? { cacheWriteTokens: usage.cache_creation_input_tokens } : {}),
        };
      }
    } else if (type === "content_block_start") {
      const block = frame.content_block as Record<string, unknown>;
      blocks[frame.index as number] = { type: String(block.type), text: String(block.text ?? block.thinking ?? ""), data: typeof block.data === "string" ? block.data : undefined, id: typeof block.id === "string" ? block.id : undefined, name: typeof block.name === "string" ? block.name : undefined, json: "" };
    } else if (type === "content_block_delta") {
      const block = blocks[frame.index as number];
      const delta = frame.delta as Record<string, unknown>;
      if (!block) continue;
      if (delta.type === "text_delta" && typeof delta.text === "string") { block.text += delta.text; yield { type: "text", delta: delta.text }; }
      else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") { block.text += delta.thinking; yield { type: "reasoning", delta: delta.thinking }; }
      else if (delta.type === "signature_delta" && typeof delta.signature === "string") block.signature = (block.signature ?? "") + delta.signature;
      else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") block.json += delta.partial_json;
    } else if (type === "message_delta") {
      const delta = frame.delta as { stop_reason?: string } | undefined;
      if (delta?.stop_reason) { stopReason = delta.stop_reason; finished = true; }
      const usage = frame.usage as { output_tokens?: number } | undefined;
      if (usage?.output_tokens != null) yield { type: "usage", outputTokens: usage.output_tokens };
    }
  }
  // A stop by the user keeps what arrived, as before. Only an unasked-for close is a failure.
  if (!request.signal?.aborted) closedEarly(request, opened, finished);
  const present = blocks.filter(Boolean);
  const message: AssistantMessage = {
    role: "assistant",
    text: present.filter((block) => block.type === "text").map((block) => block.text).join(""),
    thinking: present.filter((block) => block.type === "thinking" || block.type === "redacted_thinking").map((block) => block.type === "redacted_thinking" ? { text: "", redacted: block.data } : { text: block.text, signature: block.signature }),
    toolCalls: present.filter((block) => block.type === "tool_use" && block.id && block.name).map((block) => ({ id: block.id!, name: block.name!, input: parseArgs(block.json) })),
  };
  yield { type: "done", message, stopReason };
}

// ─── OpenAI-compatible Chat Completions ─────────────────────────────────────

/**
 * Tools lead the cached prefix, and they change less often than the system
 * prompt: a saved memory or an edited AGENTS.md rewrites the system, not the
 * tool list. A breakpoint on the last tool keeps the schemas a cache read when
 * only the system below them changed.
 */
export function anthropicTools(tools: readonly ToolSchema[]) {
  return tools.map((tool, index) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters,
    ...(index === tools.length - 1 ? { cache_control: { type: "ephemeral" } } : {}),
  }));
}

/** The cached prefix first, then the part that may change, so a date or mode change does not rewrite the prefix. */
function anthropicSystem(system: SystemPrompt) {
  const blocks: Array<{ type: "text"; text: string; cache_control?: { type: "ephemeral" } }> = [
    { type: "text", text: system.stable, cache_control: { type: "ephemeral" } },
  ];
  if (system.volatile.trim()) blocks.push({ type: "text", text: system.volatile });
  return blocks;
}

/**
 * Providers whose thinking models must see their own `reasoning_content` again
 * inside a tool loop. Only the current turn's replies carry it: the reasoning
 * of earlier turns is not part of the next request.
 */
export function sendsReasoningBack(providerId: string, model: string): boolean {
  if (providerId === "deepseek") return true;
  return (isCustomProvider(providerId) || providerId === "nvidia") && /deepseek|kimi|glm|qwen3|minimax/i.test(model);
}

export function openAiMessages(system: SystemPrompt, messages: ChatMessage[], providerId = "", model = "") {
  messages = safeToolIds(messages);
  const out: unknown[] = [{ role: "system", content: system.stable }];
  if (system.volatile.trim()) out.push({ role: "system", content: system.volatile });
  const reasoningBack = sendsReasoningBack(providerId, model);
  const signatures = providerId === "google";
  // The current turn starts after the last user message that is not a tool result.
  let turnStart = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === "user") { turnStart = index; break; }
  }
  messages.forEach((message, index) => {
    if (message.role === "user") {
      const images = message.content.some((part) => part.type === "image");
      out.push({
        role: "user",
        content: images
          ? message.content.map((part) => part.type === "text" ? { type: "text", text: part.text } : { type: "image_url", image_url: { url: `data:${part.mediaType};base64,${part.data}` } })
          : message.content.map((part) => part.type === "text" ? part.text : "").join("\n"),
      });
    } else if (message.role === "tool") {
      // Chat Completions keeps tool results text-only. Send every result first,
      // then attach their images in one following user message so a multi-call
      // batch never breaks the assistant → tool-call pairing.
      const images = message.results.flatMap((result) => result.images ?? []);
      for (const result of message.results) out.push({ role: "tool", tool_call_id: result.id, content: result.output || "(no output)" });
      if (images.length) out.push({
        role: "user",
        content: [
          { type: "text", text: `Image output from the preceding tool result${images.length === 1 ? "" : "s"}.` },
          ...images.map((image) => ({ type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.data}` } })),
        ],
      });
    } else {
      const reasoning = reasoningBack && index > turnStart ? (message.thinking ?? []).filter((block) => !block.signature).map((block) => block.text).join("") : "";
      out.push({
        role: "assistant",
        content: message.text || null,
        ...(reasoning ? { reasoning_content: reasoning } : {}),
        ...(message.toolCalls?.length ? {
          tool_calls: message.toolCalls.map((call) => ({
            id: call.id,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.input) },
            ...(signatures && call.signature ? { extra_content: { google: { thought_signature: call.signature } } } : {}),
          })),
        } : {}),
      });
    }
  });
  return out;
}

/** The request field that carries a reasoning effort, per provider. */
function effortField(providerId: string, model: string, effort: string | undefined, wire: ResolvedProvider["wire"], listedReasoning?: boolean, listedEfforts?: readonly string[]): Record<string, unknown> {
  if (!effort) return {};
  const tiers = effortTiers(providerId, model, wire, listedReasoning, listedEfforts) as string[];
  if (!tiers.includes(effort)) return {};
  // OpenRouter, and the Kilo gateway in front of it, take `reasoning.effort` (including "none").
  if (providerId === "openrouter" || providerId === "kilo") return { reasoning: { effort } };
  // The Cline API takes the same pair its own CLI sends: the level and an on/off switch.
  if (providerId === "cline") return { reasoning_effort: effort, reasoning: { enabled: effort !== "none" } };
  if (providerId === "nvidia" && tiers.includes("none")) {
    // Hybrid thinkers read one of these two template switches; the other is ignored.
    const on = effort !== "none";
    return { chat_template_kwargs: { thinking: on, enable_thinking: on } };
  }
  return { reasoning_effort: effort };
}

/**
 * Providers known to accept `stream_options.include_usage`. NIM, Cline and Kilo
 * stay off this list. A custom gateway such as ZenMux is asked too: without the
 * flag its stream omits `usage`, and the app then counts only the reply.
 */
async function* streamOpenAi(request: ChatRequest): AsyncGenerator<StreamEvent> {
  const { providerId, model } = splitModelId(request.modelId);
  const askUsage = modelCapabilities({ providerId, model, wire: "openai" }).streamingUsage.value === true;
  const body: Record<string, unknown> = {
    model,
    messages: openAiMessages(request.system, request.messages, providerId, model),
    stream: true,
    ...(askUsage ? { stream_options: { include_usage: true } } : {}),
    ...(request.tools.length ? { tools: request.tools.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } })) } : {}),
    ...effortField(providerId, model, request.effort, request.provider.wire, request.listedReasoning, request.listedEfforts),
    // OpenAI itself uses Responses; gateways and local Chat Completions use max_tokens.
    max_tokens: wireOutputTokens(request),
  };
  const headers: Record<string, string> = request.provider.apiKey ? { authorization: `Bearer ${request.provider.apiKey}` } : {};
  if (providerId === "openrouter") headers["x-title"] = "Glitter";
  const url = `${request.provider.root}/chat/completions`;
  let response: Response;
  try {
    response = await post(request, url, headers, body);
  } catch (error) {
    // A strict local gateway can reject the usage flag. Ask once more without it.
    const rejected = askUsage && error instanceof ProviderError && error.status === 400 && /stream_options|include_usage/i.test(error.message);
    if (!rejected) throw error;
    delete body.stream_options;
    response = await post(request, url, headers, body);
  }
  type PromptDetails = { cached_tokens?: number };
  let text = "";
  let reasoning = "";
  let stopReason = "stop";
  let opened = false;
  let finished = false;
  const calls: Array<{ id: string; name: string; json: string; signature?: string }> = [];
  for await (const { data } of sse(response, request.signal, request.timeouts)) {
    opened = true;
    if (data === "[DONE]") { finished = true; break; }
    const frame = json(data);
    if (!frame) continue;
    if (frame.error) {
      const error = frame.error as { message?: string; type?: string; code?: string } | string;
      const message = typeof error === "string" ? error : error.message ?? "stream error";
      throw new ProviderError(`${request.provider.name}: ${message}`, undefined, typeof error === "string" ? classifyStreamError(undefined, message) : classifyStreamError(error.type ?? error.code, message));
    }
    const usage = frame.usage as { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: PromptDetails; prompt_cache_hit_tokens?: number; cached_tokens?: number } | undefined;
    if (usage && (usage.prompt_tokens != null || usage.completion_tokens != null)) {
      // prompt_tokens already includes the cached portion. Subtract it so the uncached counter stays disjoint.
      // DeepSeek reports the hit as `prompt_cache_hit_tokens` and Moonshot as a top-level `cached_tokens`.
      const cached = usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens ?? usage.cached_tokens ?? 0;
      yield {
        type: "usage",
        ...(usage.prompt_tokens != null ? { inputTokens: Math.max(0, usage.prompt_tokens - cached), ...(cached ? { cacheReadTokens: cached } : {}) } : {}),
        ...(usage.completion_tokens != null ? { outputTokens: usage.completion_tokens } : {}),
      };
    }
    const choice = (frame.choices as Array<Record<string, unknown>> | undefined)?.[0];
    if (!choice) continue;
    const delta = (choice.delta ?? {}) as Record<string, unknown>;
    const thought = typeof delta.reasoning_content === "string" ? delta.reasoning_content : typeof delta.reasoning === "string" ? delta.reasoning : "";
    if (thought) { reasoning += thought; yield { type: "reasoning", delta: thought }; }
    if (typeof delta.content === "string" && delta.content) { text += delta.content; yield { type: "text", delta: delta.content }; }
    for (const call of (delta.tool_calls as Array<Record<string, unknown>> | undefined) ?? []) {
      const index = typeof call.index === "number" ? call.index : calls.length;
      const fn = (call.function ?? {}) as { name?: string; arguments?: string };
      calls[index] ??= { id: "", name: "", json: "" };
      if (typeof call.id === "string" && call.id) calls[index].id = call.id;
      if (fn.name) calls[index].name += fn.name;
      if (fn.arguments) calls[index].json += fn.arguments;
      // Gemini signs a function call; the signature must come back with it.
      const signature = (call.extra_content as { google?: { thought_signature?: unknown } } | undefined)?.google?.thought_signature;
      if (typeof signature === "string" && signature) calls[index].signature = signature;
    }
    if (typeof choice.finish_reason === "string") { stopReason = choice.finish_reason; finished = true; }
  }
  // A stop by the user keeps what arrived, as before. Only an unasked-for close is a failure.
  if (!request.signal?.aborted) closedEarly(request, opened, finished);
  const message: AssistantMessage = {
    role: "assistant",
    text,
    ...(reasoning ? { thinking: [{ text: reasoning }] } : {}),
    toolCalls: calls.filter((call) => call && call.name).map((call, index) => ({ id: call.id || `call_${index}_${Date.now().toString(36)}`, name: call.name, input: parseArgs(call.json), ...(call.signature ? { signature: call.signature } : {}) })),
  };
  yield { type: "done", message, stopReason };
}

// ─── OpenAI Responses ───────────────────────────────────────────────────────

/** Models whose organization cannot receive reasoning summaries; they are asked once, then not again. */
const NO_SUMMARY = new Set<string>();
/** Endpoints that refused `prompt_cache_key` (a gateway behind a custom OpenAI address); asked once, then not again. */
const NO_CACHE_KEY = new Set<string>();

/**
 * The Responses API input. A reply's reasoning items go back verbatim (their
 * encrypted content, with `store: false`), so a reasoning model keeps its
 * chain of thought across tool calls.
 */
export function responsesInput(messages: ChatMessage[], replayReasoning = true): unknown[] {
  messages = safeToolIds(messages);
  const out: unknown[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      out.push({
        role: "user",
        content: message.content.map((part) => part.type === "text" ? { type: "input_text", text: part.text } : { type: "input_image", image_url: `data:${part.mediaType};base64,${part.data}` }),
      });
    } else if (message.role === "tool") {
      const images = message.results.flatMap((result) => result.images ?? []);
      for (const result of message.results) out.push({ type: "function_call_output", call_id: result.id, output: result.output || "(no output)" });
      if (images.length) out.push({
        role: "user",
        content: [
          { type: "input_text", text: `Image output from the preceding tool result${images.length === 1 ? "" : "s"}.` },
          ...images.map((image) => ({ type: "input_image", image_url: `data:${image.mediaType};base64,${image.data}` })),
        ],
      });
    } else {
      for (const block of replayReasoning ? message.thinking ?? [] : []) {
        if (block.id && block.signature) out.push({ type: "reasoning", id: block.id, encrypted_content: block.signature, summary: block.text ? [{ type: "summary_text", text: block.text }] : [] });
      }
      if (message.text) out.push({ role: "assistant", content: message.text });
      for (const call of message.toolCalls ?? []) out.push({ type: "function_call", call_id: call.id, name: call.name, arguments: JSON.stringify(call.input) });
    }
  }
  return out;
}

async function* streamResponses(request: ChatRequest): AsyncGenerator<StreamEvent> {
  const plan = request.provider.chatGpt;
  if (plan) {
    request = { ...request, signal: request.signal ? AbortSignal.any([request.signal, plan.signal]) : plan.signal };
    request.signal?.throwIfAborted();
  }
  const { providerId, model } = splitModelId(request.modelId);
  const tiers = effortTiers(providerId, model, "openai", request.listedReasoning, request.listedEfforts) as string[];
  const reasoner = tiers.length > 0;
  const effort = request.effort && tiers.includes(request.effort) ? request.effort : undefined;
  const summaryKey = `${request.provider.root} ${model}`;
  const tools = request.tools.map((tool) => ({ type: "function", name: tool.name, description: tool.description, parameters: tool.parameters, strict: false }));
  // Plan requests use developer-supplied tool declarations and full stateless history.
  // Keep account-specific encrypted reasoning out of the replay when an account changes.
  const input = responsesInput(request.messages, !plan);
  if (plan && tools.length) input.unshift({ type: "additional_tools", role: "developer", tools });
  const body: Record<string, unknown> = {
    model,
    instructions: [request.system.stable, request.system.volatile].filter((part) => part.trim()).join("\n\n"),
    input,
    stream: true,
    store: false,
    // Without a key, a stateless request lands on whichever machine is free and rarely finds its prefix.
    ...(request.cacheKey && !NO_CACHE_KEY.has(request.provider.root) ? { prompt_cache_key: request.cacheKey } : {}),
    ...(!plan && tools.length ? { tools, parallel_tool_calls: true } : {}),
    ...(plan ? (effort ? { reasoning: { effort } } : {}) : {
      ...(reasoner ? { include: ["reasoning.encrypted_content"], reasoning: { ...(effort ? { effort } : {}), ...(NO_SUMMARY.has(summaryKey) ? {} : { summary: "auto" }) } } : {}),
      max_output_tokens: wireOutputTokens(request),
    }),
  };
  const token = plan ? await plan.accessToken() : request.provider.apiKey;
  request.signal?.throwIfAborted();
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  const url = `${plan ? CHATGPT_API_ROOT : request.provider.root}/responses`;
  let response: Response;
  try {
    response = await post(request, url, headers, body);
  } catch (error) {
    const invalid = error instanceof ProviderError && error.status === 400;
    // The cache key only steers routing: an endpoint that does not know it is asked again without it.
    const keyRejected = invalid && "prompt_cache_key" in body && /prompt_cache_key/i.test(error.message);
    // An unverified organization cannot receive reasoning summaries. The reasoning still runs; ask without them.
    const summaryRejected = !keyRejected && !plan && reasoner && invalid && /summar|verif/i.test(error.message);
    if (!keyRejected && !summaryRejected) throw error;
    if (keyRejected) {
      NO_CACHE_KEY.add(request.provider.root);
      delete body.prompt_cache_key;
    } else {
      NO_SUMMARY.add(summaryKey);
      const reasoning = body.reasoning as Record<string, unknown>;
      delete reasoning.summary;
    }
    response = await post(request, url, headers, body);
  }
  let text = "";
  let stopReason = "stop";
  let opened = false;
  let finished = false;
  const thinking: ThinkingBlock[] = [];
  const calls: ToolCall[] = [];
  const pendingArgs = new Map<string, { callId: string; name: string; json: string }>();
  for await (const { data } of sse(response, request.signal, request.timeouts)) {
    opened = true;
    if (data === "[DONE]") break;
    const frame = json(data);
    if (!frame) continue;
    const type = String(frame.type ?? "");
    if (type === "error" || type === "response.failed") {
      const failure = (type === "error" ? frame : (frame.response as Record<string, unknown> | undefined)?.error) as { message?: string; code?: string; type?: string } | undefined;
      if (plan) throw chatGptFailure(failure, response);
      const message = failure?.message ?? "stream error";
      throw new ProviderError(`${request.provider.name}: ${message}`, undefined, classifyStreamError(failure?.code ?? failure?.type, message));
    }
    if (type === "response.output_text.delta" && typeof frame.delta === "string") {
      text += frame.delta;
      yield { type: "text", delta: frame.delta };
    } else if ((type === "response.reasoning_summary_text.delta" || type === "response.reasoning_text.delta") && typeof frame.delta === "string") {
      yield { type: "reasoning", delta: frame.delta };
    } else if (type === "response.output_item.added") {
      const item = frame.item as Record<string, unknown> | undefined;
      if (item?.type === "function_call" && typeof item.id === "string") pendingArgs.set(item.id, { callId: String(item.call_id ?? item.id), name: String(item.name ?? ""), json: "" });
    } else if (type === "response.function_call_arguments.delta" && typeof frame.item_id === "string" && typeof frame.delta === "string") {
      const pending = pendingArgs.get(frame.item_id);
      if (pending) pending.json += frame.delta;
    } else if (type === "response.output_item.done") {
      const item = frame.item as Record<string, unknown> | undefined;
      if (item?.type === "reasoning" && typeof item.id === "string") {
        const summary = Array.isArray(item.summary) ? (item.summary as Array<{ text?: unknown }>).map((part) => typeof part.text === "string" ? part.text : "").join("\n\n") : "";
        thinking.push({ text: summary, id: item.id, ...(typeof item.encrypted_content === "string" ? { signature: item.encrypted_content } : {}) });
      } else if (item?.type === "function_call") {
        const pending = typeof item.id === "string" ? pendingArgs.get(item.id) : undefined;
        const raw = typeof item.arguments === "string" ? item.arguments : pending?.json ?? "";
        calls.push({ id: String(item.call_id ?? pending?.callId ?? item.id), name: String(item.name ?? pending?.name ?? ""), input: parseArgs(raw) });
      }
    } else if (type === "response.completed" || type === "response.incomplete") {
      finished = true;
      const result = (frame.response ?? {}) as { usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } }; incomplete_details?: { reason?: string } };
      const usage = result.usage;
      if (usage) {
        const cached = usage.input_tokens_details?.cached_tokens ?? 0;
        yield {
          type: "usage",
          ...(usage.input_tokens != null ? { inputTokens: Math.max(0, usage.input_tokens - cached), ...(cached ? { cacheReadTokens: cached } : {}) } : {}),
          ...(usage.output_tokens != null ? { outputTokens: usage.output_tokens } : {}),
        };
      }
      if (plan && type === "response.incomplete") throw chatGptFailure(`The reply was incomplete (${result.incomplete_details?.reason ?? "unknown"}).`, response);
      stopReason = type === "response.incomplete" ? `incomplete:${result.incomplete_details?.reason ?? "unknown"}` : calls.length ? "tool_calls" : "stop";
      break;
    }
  }
  plan?.signal.throwIfAborted();
  if (!request.signal?.aborted) closedEarly(request, opened, finished);
  const message: AssistantMessage = {
    role: "assistant",
    text,
    ...(thinking.length ? { thinking } : {}),
    toolCalls: calls.filter((call) => call.name),
  };
  yield { type: "done", message, stopReason };
}
