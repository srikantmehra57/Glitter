import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { LineFrames } from "../framing.js";
import { mcpConfigFingerprints, readMcpConfigBytes } from "./mcp-config.js";
import { spawnIsolated, terminateTree } from "../isolation.js";
import { diagnostics } from "../redaction.js";
import type { Extension, TurnContext } from "./registry.js";
import type { Subject } from "./permission/grants.js";
import type { ToolDefinition, ToolProduced } from "./tools.js";
import type { ImagePart } from "./wire.js";

/**
 * MCP for the harness. Servers are user configuration, never renderer input:
 * `.glitter/mcp.json` in the workspace, then in the home folder, with the
 * nearest file winning a duplicate name. A stdio server runs under the same OS
 * sandbox and scrubbed environment as the shell; a streamable-HTTP server is
 * reached with the headers the user configured.
 *
 * Sync is two-phase. The whole next generation is connected and listed first;
 * any failure closes the partial generation and retires the previous one for
 * future turns. The registry therefore sees either a complete set of tools or none.
 */

const CONFIG_PATH = [".glitter", "mcp.json"];
const CONNECT_TIMEOUT_MS = 15_000;
const DEFAULT_CALL_TIMEOUT_MS = 120_000;
const MAX_CALL_TIMEOUT_MS = 600_000;
const MAX_MAP_ENTRIES = 64;
const MAX_MAP_KEY = 128;
const MAX_MAP_VALUE = 4_096;
const MAX_TOOLS_PER_SERVER = 200;
const MAX_TOOL_PAGES = 20;
const MAX_TOOL_DESCRIPTION = 2_000;
const MAX_PROMPT_NAMES = 12;
const MAX_SEARCH_RESULTS = 8;
const OUTPUT_CHARS = 24 * 1024;
/** Reject hostile input before a frame or response can accumulate without bound. */
const MAX_MCP_MESSAGE_BYTES = 1024 * 1024;
/** Bounds for an external tool schema before it becomes a provider tool definition. */
const MAX_SCHEMA_CHARS = 32_000;
const MAX_SCHEMA_NODES = 400;
const MAX_SCHEMA_DEPTH = 12;
const MAX_SCHEMA_KEYS = 40;
const MAX_SCHEMA_ITEMS = 100;
const MAX_SCHEMA_STRING = 2_000;
const JSON_TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);
/** A stopped turn tells the server which request to abandon, without sending it private text. */
const CANCEL_REASON = "The turn was stopped.";
const CANCEL_NOTIFY_TIMEOUT_MS = 2_000;
const PROTOCOL_VERSION = "2025-06-18";
const FALLBACK_PROTOCOL_VERSION = "2024-11-05";
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER_KEY = /^[A-Za-z0-9-]+$/;

export type McpTransport = "stdio" | "http";

export type McpServerConfig = Readonly<{
  name: string;
  transport: McpTransport;
  command?: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
  url?: string;
  headers: Readonly<Record<string, string>>;
  timeoutMs: number;
}>;

export type McpTool = Readonly<{ name: string; description: string; inputSchema: Record<string, unknown> }>;

export type McpServerInfo = Readonly<{ name: string; transport: McpTransport; tools: number; skipped?: boolean; reason?: string }>;
export type McpStatus = Readonly<{ servers: McpServerInfo[]; error: string | null }>;

/** Which `.glitter/mcp.json` a server is written to. The workspace file wins a duplicate name. */
export type McpScope = "workspace" | "home";

/** A server the app may add. Values in `env` and `headers` are written once and never read back. */
export type McpServerInput = Readonly<{
  name: string;
  transport: McpTransport;
  command?: string;
  args?: readonly string[];
  env?: Readonly<Record<string, string>>;
  url?: string;
  headers?: Readonly<Record<string, string>>;
  timeoutMs?: number;
}>;

/** A configured server for the management list: no env or header values, only their names. */
export type McpConfigRow = Readonly<{
  name: string;
  source: McpScope;
  transport: McpTransport;
  command?: string;
  url?: string;
  args: number;
  envKeys: readonly string[];
  headerKeys: readonly string[];
  error?: string;
}>;

export type McpConfig = Readonly<{ servers: McpConfigRow[]; error: string | null }>;

type Json = Record<string, unknown>;
type JsonRpc = { jsonrpc?: string; id?: number | string | null; method?: string; params?: unknown; result?: unknown; error?: { code?: number; message?: string } };

const isRecord = (value: unknown): value is Json => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const str = (value: unknown) => (typeof value === "string" ? value : "");
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The server no longer knows the session id we negotiated; re-initialize before retrying once. */
class McpSessionExpired extends Error {}

/** A result cut on a line boundary, so a huge tool result never floods the context. */
function bounded(text: string, max = OUTPUT_CHARS): string {
  if (text.length <= max) return text;
  const cut = text.lastIndexOf("\n", max);
  return `${text.slice(0, cut > 0 ? cut : max)}\n… [cut at ${max} characters]`;
}

function stringMap(value: unknown, label: string, keyPattern: RegExp): Record<string, string> {
  if (value == null) return {};
  if (!isRecord(value)) throw new Error(`${label} must be an object of strings.`);
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (Object.keys(out).length >= MAX_MAP_ENTRIES) throw new Error(`${label} has more than ${MAX_MAP_ENTRIES} entries.`);
    if (!keyPattern.test(key) || key.length > MAX_MAP_KEY) throw new Error(`${label} has an invalid key: ${key}.`);
    if (typeof entry !== "string") throw new Error(`${label}.${key} must be a string.`);
    if (entry.length > MAX_MAP_VALUE) throw new Error(`${label}.${key} is longer than ${MAX_MAP_VALUE} characters.`);
    if (/[\r\n]/.test(entry)) throw new Error(`${label}.${key} must be one line.`);
    if (entry) out[key] = entry;
  }
  return out;
}

function transportOf(raw: Json): McpTransport {
  const declared = str(raw.transport || raw.type).toLowerCase();
  return declared === "http" || declared === "streamablehttp" || declared === "streamable-http" || (!declared && str(raw.url || raw.endpoint)) ? "http" : "stdio";
}

function parseServer(file: string, name: string, raw: unknown): McpServerConfig {
  if (!NAME.test(name)) throw new Error(`${file}: "${name}" is not a valid server name.`);
  if (!isRecord(raw)) throw new Error(`${file}: server "${name}" must be an object.`);
  const transport = transportOf(raw);
  const args = raw.args == null ? [] : raw.args;
  if (!Array.isArray(args) || args.length > 64 || args.some((arg) => typeof arg !== "string")) throw new Error(`${file}: ${name}.args must be an array of at most 64 strings.`);
  const timeout = typeof raw.timeoutMs === "number" && Number.isFinite(raw.timeoutMs) ? Math.floor(raw.timeoutMs) : DEFAULT_CALL_TIMEOUT_MS;
  if (timeout < 1_000 || timeout > MAX_CALL_TIMEOUT_MS) throw new Error(`${file}: ${name}.timeoutMs must be between 1000 and ${MAX_CALL_TIMEOUT_MS}.`);
  const env = stringMap(raw.env, `${name}.env`, ENV_KEY);
  if (Object.hasOwn(env, "NODE_OPTIONS")) throw new Error(`${file}: ${name}.env cannot set NODE_OPTIONS.`);
  const headers = stringMap(raw.headers, `${name}.headers`, HEADER_KEY);
  if (transport === "stdio") {
    const command = str(raw.command).trim();
    if (!command) throw new Error(`${file}: stdio server "${name}" needs a command.`);
    if (command.length > 4_096) throw new Error(`${file}: ${name}.command is too long.`);
    return Object.freeze({ name, transport, command, args: Object.freeze(args as string[]), env: Object.freeze(env), headers: Object.freeze(headers), timeoutMs: timeout });
  }
  const url = str(raw.url || raw.endpoint);
  if (url.length > 4_096) throw new Error(`${file}: ${name}.url is too long.`);
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error(`${file}: server "${name}" needs a valid url.`); }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error(`${file}: ${name}.url must be http or https.`);
  return Object.freeze({ name, transport, args: Object.freeze(args as string[]), env: Object.freeze(env), url: parsed.toString(), headers: Object.freeze(headers), timeoutMs: timeout });
}

/**
 * Every configured server, workspace file first. A missing file is normal; a
 * malformed one is an error the sync reports instead of guessing.
 */
export async function readMcpServers(workspaceRoot: string, homeDir: string, includeWorkspace = true): Promise<{ servers: McpServerConfig[]; sources: Record<string, McpScope> }> {
  const found = new Map<string, McpServerConfig>();
  const sources: Record<string, McpScope> = {};
  for (const root of includeWorkspace ? [workspaceRoot, homeDir] : [homeDir]) {
    const file = join(root, ...CONFIG_PATH);
    let text: string;
    try { text = (await readMcpConfigBytes(root)).toString("utf8"); } catch (error) {
      throw new Error(error instanceof Error ? error.message : String(error));
    }
    if (!text) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { throw new Error(`${file} is not valid JSON.`); }
    if (!isRecord(parsed)) throw new Error(`${file} must contain an object.`);
    const block = parsed.mcpServers ?? parsed;
    if (!isRecord(block)) throw new Error(`${file}: mcpServers must be an object.`);
    for (const [name, raw] of Object.entries(block)) {
      // The workspace file was read first, so its server wins a duplicate name.
      if (found.has(name)) continue;
      found.set(name, parseServer(file, name, raw));
      sources[name] = root === workspaceRoot && includeWorkspace ? "workspace" : "home";
    }
  }
  return { servers: [...found.values()].sort((a, b) => a.name.localeCompare(b.name)), sources };
}

function configFile(root: string): string {
  return join(root, ...CONFIG_PATH);
}

/** A URL for display only: no userinfo, query or fragment, where a token may sit. */
function displayUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return undefined;
  }
}

function rowFor(source: McpScope, config: McpServerConfig): McpConfigRow {
  const url = config.url ? displayUrl(config.url) : undefined;
  return {
    name: config.name,
    source,
    transport: config.transport,
    ...(config.command ? { command: config.command } : {}),
    ...(url ? { url } : {}),
    args: config.args.length,
    envKeys: Object.keys(config.env).sort(),
    headerKeys: Object.keys(config.headers).sort(),
  };
}

/** A row for a server the parser refused, so it can still be seen and removed. */
function lenientRow(source: McpScope, name: string, raw: unknown): McpConfigRow {
  const record = isRecord(raw) ? raw : {};
  const command = str(record.command).trim();
  const url = displayUrl(str(record.url || record.endpoint));
  const args = Array.isArray(record.args) ? record.args.filter((arg) => typeof arg === "string").length : 0;
  const envKeys = isRecord(record.env) ? Object.keys(record.env).filter((key) => ENV_KEY.test(key)).sort() : [];
  const headerKeys = isRecord(record.headers) ? Object.keys(record.headers).filter((key) => HEADER_KEY.test(key)).sort() : [];
  return {
    name,
    source,
    transport: transportOf(record),
    ...(command ? { command } : {}),
    ...(url ? { url } : {}),
    args,
    envKeys,
    headerKeys,
  };
}

const sortRows = (rows: Iterable<McpConfigRow>) => [...rows].sort((a, b) => a.name.localeCompare(b.name));

/**
 * The effective servers as rows for the app, with per-server errors instead of
 * one failure for the whole file. Values are never included, only key names.
 * A malformed workspace file stops the walk, as it does for a sync.
 */
export async function readMcpConfig(workspaceRoot: string, homeDir: string, includeWorkspace = true): Promise<McpConfig> {
  const rows = new Map<string, McpConfigRow>();
  for (const [source, root] of includeWorkspace ? [["workspace", workspaceRoot], ["home", homeDir]] as const : [["home", homeDir]] as const) {
    const file = configFile(root);
    let document: Json | null;
    try {
      document = await readDocument(file);
    } catch (error) {
      return { servers: sortRows(rows.values()), error: messageOf(error) };
    }
    if (!document) continue;
    let block: Json;
    try {
      block = configBlock(document, file);
    } catch (error) {
      return { servers: sortRows(rows.values()), error: messageOf(error) };
    }
    for (const [name, raw] of Object.entries(block)) {
      if (rows.has(name)) continue;
      try {
        rows.set(name, rowFor(source, parseServer(file, name, raw)));
      } catch (error) {
        rows.set(name, { ...lenientRow(source, name, raw), error: messageOf(error) });
      }
    }
  }
  return { servers: sortRows(rows.values()), error: null };
}

async function readDocument(file: string): Promise<Json | null> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${file} is not valid JSON.`);
  }
  if (!isRecord(parsed)) throw new Error(`${file} must contain an object.`);
  return parsed;
}

function configBlock(document: Json, file: string): Json {
  if (document.mcpServers == null) return document;
  if (!isRecord(document.mcpServers)) throw new Error(`${file}: mcpServers must be an object.`);
  return document.mcpServers;
}

async function editableDocument(file: string): Promise<{ document: Json; block: Json }> {
  const document = await readDocument(file) ?? { mcpServers: {} };
  return { document, block: configBlock(document, file) };
}

async function writeDocument(file: string, document: Json): Promise<void> {
  const directory = dirname(file);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, `.mcp-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}

async function configuredNames(file: string): Promise<Set<string>> {
  const document = await readDocument(file);
  return new Set(document ? Object.keys(configBlock(document, file)) : []);
}

/**
 * Add a server to one config file. The definition is parsed with the same rules
 * the sync uses before anything is written; the file is replaced atomically and
 * only its owner can read it, since env and header values may hold secrets.
 */
export async function addMcpServer(workspaceRoot: string, homeDir: string, scope: McpScope, input: McpServerInput): Promise<void> {
  const file = configFile(scope === "workspace" ? workspaceRoot : homeDir);
  if (!NAME.test(input.name)) throw new Error(`"${input.name}" is not a valid server name.`);
  if (input.transport !== "stdio" && input.transport !== "http") throw new Error("A server transport must be stdio or http.");
  if (scope === "home" && (await configuredNames(configFile(workspaceRoot))).has(input.name)) {
    throw new Error(`The workspace already defines a server named "${input.name}"; the workspace file wins, so a home server would be hidden.`);
  }
  const args = [...(input.args ?? [])];
  const env = { ...(input.env ?? {}) };
  const headers = { ...(input.headers ?? {}) };
  const raw: Json = input.transport === "stdio"
    ? {
        transport: "stdio",
        command: input.command ?? "",
        ...(args.length ? { args } : {}),
        ...(Object.keys(env).length ? { env } : {}),
        ...(input.timeoutMs != null ? { timeoutMs: input.timeoutMs } : {}),
      }
    : {
        transport: "http",
        url: input.url ?? "",
        ...(Object.keys(headers).length ? { headers } : {}),
        ...(input.timeoutMs != null ? { timeoutMs: input.timeoutMs } : {}),
      };
  parseServer(file, input.name, raw);
  const { document, block } = await editableDocument(file);
  if (Object.hasOwn(block, input.name)) throw new Error(`${file} already defines a server named "${input.name}". Choose another name or remove it first.`);
  block[input.name] = raw;
  await writeDocument(file, document);
}

/** Remove a server from the file that defines it. */
export async function removeMcpServer(workspaceRoot: string, homeDir: string, scope: McpScope, name: string): Promise<void> {
  if (!name || name.length > 256) throw new Error("A server name is required.");
  const file = configFile(scope === "workspace" ? workspaceRoot : homeDir);
  const document = await readDocument(file);
  if (!document) throw new Error(`No MCP server named "${name}" is configured in ${scope === "workspace" ? "this workspace" : "your home folder"}.`);
  const block = configBlock(document, file);
  if (!Object.hasOwn(block, name)) throw new Error(`${file} has no server named "${name}".`);
  delete block[name];
  await writeDocument(file, document);
}

/** The model-facing name: `mcp__server__tool`, with a hash when normalization changed it. */
export function mcpToolName(server: string, tool: string): string {
  const raw = `mcp__${server}__${tool}`;
  const normalized = `mcp__${server.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 32)}__${tool.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48)}`;
  if (normalized === raw && normalized.length <= 64) return normalized;
  const hash = createHash("sha256").update(`${server}\0${tool}`).digest("hex").slice(0, 12);
  return `${normalized.slice(0, 64 - hash.length - 2)}__${hash}`;
}

/** The MCP result as text for the model, with non-text blocks described rather than dropped. */
/** Image types the provider wires accept; anything else stays a text placeholder. */
const MCP_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const MAX_MCP_IMAGES = 4;

export function mcpToolResult(result: unknown): { text: string; isError: boolean; images?: ImagePart[] } {
  const record = isRecord(result) ? result : {};
  const parts: string[] = [];
  const images: ImagePart[] = [];
  for (const part of Array.isArray(record.content) ? record.content : []) {
    if (!isRecord(part)) continue;
    if (typeof part.text === "string") { parts.push(part.text); continue; }
    if (part.type === "image") {
      const mediaType = typeof part.mimeType === "string" ? part.mimeType.toLowerCase() : "";
      const data = typeof part.data === "string" ? part.data : "";
      if (MCP_IMAGE_TYPES.has(mediaType) && data && images.length < MAX_MCP_IMAGES) {
        images.push({ type: "image", mediaType, data });
        parts.push(`[image ${mediaType}]`);
      } else {
        parts.push(`[image ${mediaType || "unknown"} omitted]`);
      }
      continue;
    }
    if (typeof part.type === "string") parts.push(`[${part.type}${typeof part.mimeType === "string" ? ` ${part.mimeType}` : ""}${typeof part.uri === "string" ? ` ${part.uri}` : ""}]`);
  }
  if (!parts.length && isRecord(record.structuredContent)) parts.push(JSON.stringify(record.structuredContent, null, 2));
  return { text: bounded(parts.join("\n") || "(no output)"), isError: record.isError === true, ...(images.length ? { images } : {}) };
}

function messageTooLarge(name: string, kind: "frame" | "response"): Error {
  return new Error(`The ${name} MCP server sent a ${kind} that exceeds the ${MAX_MCP_MESSAGE_BYTES}-byte limit.`);
}

/** Read a non-streaming response with a hard byte ceiling, including error bodies. */
async function readBoundedResponse(response: Response, name: string): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (declared > MAX_MCP_MESSAGE_BYTES) {
    if (response.body) await response.body.cancel().catch(() => {});
    throw messageTooLarge(name, "response");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > MAX_MCP_MESSAGE_BYTES) throw messageTooLarge(name, "response");
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, received).toString("utf8");
  } finally {
    await reader.cancel().catch(() => {});
  }
}

type Exchange = { listTools(signal?: AbortSignal, onSkipped?: (name: string, reason: string) => void): Promise<McpTool[]>; callTool(name: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<{ text: string; isError: boolean; images?: ImagePart[] }>; close(): Promise<void> };

class StdioExchange implements Exchange {
  private nextId = 1;
  private readonly frames = new LineFrames(MAX_MCP_MESSAGE_BYTES);
  private readonly pending = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private readonly stderr: string[] = [];
  private termination?: ReturnType<typeof terminateTree>;
  private closed = false;

  /** The server is no longer answering: it exited, failed to start, or was closed. */
  get dead(): boolean { return this.closed; }

  private constructor(private readonly config: McpServerConfig, readonly child: ReturnType<typeof spawnIsolated>["child"], private readonly onToolsChanged?: () => void) {
    child.stdin.on("error", () => {});
    child.stdout.on("data", (chunk: Buffer) => {
      if (this.closed) return;
      try {
        this.frames.push(chunk, (line) => this.receive(line));
      } catch {
        this.fail(messageTooLarge(config.name, "frame").message);
        this.child.stdout.destroy();
        this.termination = terminateTree(this.child);
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (this.stderr.join("").length < 2_000) this.stderr.push(chunk.toString("utf8").slice(0, 500));
    });
    child.on("exit", (code) => this.fail(`The ${config.name} MCP server exited${code == null ? "" : ` with code ${code}`}.${this.stderr.length ? ` ${this.stderr.join("").trim()}` : ""}`));
    child.on("error", (error) => this.fail(`The ${config.name} MCP server could not start: ${error.message}`));
  }

  static async start(config: McpServerConfig, workspaceRoot: string, protectedPaths?: readonly string[], onToolsChanged?: () => void): Promise<StdioExchange> {
    const { child } = spawnIsolated(config.command ?? "", [...config.args], { workspace: workspaceRoot, cwd: workspaceRoot, extraEnv: config.env, protectedPaths });
    const exchange = new StdioExchange(config, child, onToolsChanged);
    try {
      await exchange.initialize();
      return exchange;
    } catch (error) {
      await exchange.close();
      throw error;
    }
  }

  private send(message: JsonRpc) {
    if (this.closed || !this.child.stdin.writable) throw new Error(`The ${this.config.name} MCP server is closed.`);
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private receive(raw: string) {
    const line = raw.trim();
    if (!line) return;
    let message: JsonRpc;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!isRecord(parsed)) return;
      message = parsed as JsonRpc;
    } catch { return; }
    // A server request (roots, sampling) is outside what we offer. Answer it
    // so the server does not wait forever; notifications need no answer.
    if (message.method && message.id == null) {
      // A server may add or remove tools mid-session; refresh its list on the
      // next read rather than requiring a config change or a restart.
      if (message.method === "notifications/tools/list_changed") this.onToolsChanged?.();
      return;
    }
    if (message.method && message.id != null) {
      try { this.send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "This client does not support server requests." } }); } catch { /* closing */ }
      return;
    }
    if (message.id == null) return;
    const waiter = this.pending.get(Number(message.id));
    if (!waiter) return;
    this.pending.delete(Number(message.id));
    clearTimeout(waiter.timer);
    if (message.error) waiter.reject(new Error(`${this.config.name}: ${message.error.message ?? "the MCP server returned an error"}`));
    else waiter.resolve(message.result);
  }

  private fail(message: string) {
    this.closed = true;
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(message));
    }
    this.pending.clear();
  }

  private request(method: string, params: Json, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) return Promise.reject(new Error("The turn was stopped."));
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); };
      const abort = () => {
        if (!this.pending.delete(id)) return;
        cleanup();
        // The server may have started work already. Tell it which call to drop;
        // a fixed reason keeps the user's text out of the notification.
        try { this.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: CANCEL_REASON } }); } catch { /* closing */ }
        reject(new Error("The turn was stopped."));
      };
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        cleanup();
        reject(new Error(`${this.config.name} did not answer ${method} in ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      timer.unref?.();
      signal?.addEventListener("abort", abort, { once: true });
      this.pending.set(id, {
        resolve: (result) => { cleanup(); resolve(result); },
        reject: (error) => { cleanup(); reject(error); },
        timer,
      });
      try { this.send({ jsonrpc: "2.0", id, method, params }); }
      catch (error) {
        this.pending.delete(id);
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private async initialize() {
    const params = (version: string) => ({ protocolVersion: version, capabilities: {}, clientInfo: { name: "Glitter Harness", version: "0.1.0" } });
    try {
      await this.request("initialize", params(PROTOCOL_VERSION), CONNECT_TIMEOUT_MS);
    } catch (error) {
      if (!/protocol|version/i.test(messageOf(error))) throw error;
      await this.request("initialize", params(FALLBACK_PROTOCOL_VERSION), CONNECT_TIMEOUT_MS);
    }
    this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  async listTools(signal?: AbortSignal, onSkipped?: (name: string, reason: string) => void): Promise<McpTool[]> {
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_PAGES && tools.length < MAX_TOOLS_PER_SERVER; page += 1) {
      const result = await this.request("tools/list", cursor ? { cursor } : {}, CONNECT_TIMEOUT_MS, signal) as Json;
      for (const row of Array.isArray(result?.tools) ? result.tools : []) {
        if (tools.length >= MAX_TOOLS_PER_SERVER) break;
        const tool = parseTool(row, onSkipped);
        if (tool) tools.push(tool);
      }
      cursor = typeof result?.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
      if (!cursor) break;
    }
    return tools;
  }

  async callTool(name: string, input: Record<string, unknown>, signal?: AbortSignal) {
    const result = await this.request("tools/call", { name, arguments: input }, this.config.timeoutMs, signal);
    return mcpToolResult(result);
  }

  async close() {
    if (!this.termination && !this.closed) {
      this.fail(`The ${this.config.name} MCP server was closed.`);
      try { this.child.stdin.end(); } catch { /* closed */ }
      this.termination = terminateTree(this.child);
    }
    await this.termination;
  }
}

class HttpExchange implements Exchange {
  private sessionId?: string;
  private protocol = PROTOCOL_VERSION;
  private nextId = 1;
  private closed = false;
  /** One re-initialize at a time, shared by calls that hit an expired session together. */
  private reinitializing?: Promise<void>;

  private constructor(private readonly config: McpServerConfig, private readonly onReinit?: () => void) {}

  static async start(config: McpServerConfig, onReinit?: () => void): Promise<HttpExchange> {
    const exchange = new HttpExchange(config, onReinit);
    try {
      await exchange.initialize();
      return exchange;
    } catch (error) {
      await exchange.close();
      throw error;
    }
  }

  private headers(): Record<string, string> {
    return {
      ...this.config.headers,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
      "mcp-protocol-version": this.protocol,
    };
  }

  private async post(body: JsonRpc, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await fetch(this.config.url ?? "", { method: "POST", headers: this.headers(), body: JSON.stringify(body), signal: combined });
    } catch (error) {
      if (signal?.aborted) throw new Error("The turn was stopped.");
      if (timeout.aborted) throw new Error(`${this.config.name} did not answer in ${Math.round(timeoutMs / 1000)}s.`);
      throw new Error(`Could not reach ${this.config.name}: ${messageOf(error)}`);
    }
    if (!response.ok) {
      // A 404 on a request that carries a negotiated session id means the
      // server discarded that session, not that the configured URL is wrong.
      if (response.status === 404 && this.sessionId) {
        await response.body?.cancel().catch(() => {});
        throw new McpSessionExpired(`${this.config.name} session is no longer valid.`);
      }
      const hint = response.status === 401 || response.status === 403 ? ` Add an Authorization header to ${this.config.name}.headers if the server needs one.` : "";
      const detail = bounded(await readBoundedResponse(response, this.config.name), 500).trim();
      throw new Error(`${this.config.name} returned HTTP ${response.status}${detail ? `: ${detail}` : "."}${hint}`);
    }
    return response;
  }

  private async initialize() {
    const params = (version: string) => ({ protocolVersion: version, capabilities: {}, clientInfo: { name: "Glitter Harness", version: "0.1.0" } });
    let result: Json;
    try {
      result = await this.rpcOnce("initialize", params(PROTOCOL_VERSION), CONNECT_TIMEOUT_MS) as Json;
    } catch (error) {
      if (!/protocol|version/i.test(messageOf(error))) throw error;
      result = await this.rpcOnce("initialize", params(FALLBACK_PROTOCOL_VERSION), CONNECT_TIMEOUT_MS) as Json;
    }
    this.protocol = typeof result?.protocolVersion === "string" ? result.protocolVersion : FALLBACK_PROTOCOL_VERSION;
    await this.notify("notifications/initialized");
  }

  /** Retry once on a discarded session: re-initialize, refresh tools, then repeat the original call. */
  private async rpc(method: string, params: Json, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    try {
      return await this.rpcOnce(method, params, timeoutMs, signal);
    } catch (error) {
      if (!(error instanceof McpSessionExpired) || !this.sessionId) throw error;
      if (!this.reinitializing) {
        this.reinitializing = (async () => {
          this.sessionId = undefined;
          try { await this.initialize(); }
          catch (cause) { throw new Error(`${this.config.name} session expired and could not be restarted (${messageOf(cause)}). Refresh MCP in Settings → Extensions.`); }
        })().finally(() => { this.reinitializing = undefined; });
      }
      await this.reinitializing;
      this.onReinit?.();
      // One retry only: a server that expires the new session too fails the call.
      return await this.rpcOnce(method, params, timeoutMs, signal);
    }
  }

  private async rpcOnce(method: string, params: Json, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    if (this.closed) throw new Error(`The ${this.config.name} MCP server is closed.`);
    const id = this.nextId++;
    const cancel = () => { void this.notify("notifications/cancelled", { requestId: id, reason: CANCEL_REASON }, CANCEL_NOTIFY_TIMEOUT_MS); };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const response = await this.post({ jsonrpc: "2.0", id, method, params }, timeoutMs, signal);
      try {
        const session = response.headers.get("mcp-session-id");
        if (session) this.sessionId = session;
        const type = response.headers.get("content-type") ?? "";
        let message: JsonRpc | undefined;
        if (type.includes("text/event-stream")) message = await this.readEvent(response, id);
        else {
          const text = await readBoundedResponse(response, this.config.name);
          let body: unknown = null;
          try { body = JSON.parse(text); } catch { /* answered with no JSON message */ }
          const rows = Array.isArray(body) ? body : [body];
          message = rows.find((row): row is JsonRpc => isRecord(row) && Number(row.id) === id);
        }
        if (!message) throw new Error(`${this.config.name} closed the response before answering ${method}.`);
        if (message.error) throw new Error(`${this.config.name}: ${message.error.message ?? "the MCP server returned an error"}`);
        return message.result;
      } catch (error) {
        if (signal?.aborted) throw new Error("The turn was stopped.");
        throw error;
      }
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  }

  private async readEvent(response: Response, id: number): Promise<JsonRpc | undefined> {
    if (!response.body) return undefined;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let received = 0;
    try {
      const declared = Number(response.headers.get("content-length"));
      if (declared > MAX_MCP_MESSAGE_BYTES) throw messageTooLarge(this.config.name, "response");
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > MAX_MCP_MESSAGE_BYTES) throw messageTooLarge(this.config.name, "response");
        buffer += decoder.decode(value, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newline).replace(/\r$/, "");
          buffer = buffer.slice(newline + 1);
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (!data) continue;
          try {
            const parsed: unknown = JSON.parse(data);
            if (!isRecord(parsed)) continue;
            const message = parsed as JsonRpc;
            if (Number(message.id) === id) return message;
          } catch { /* not a JSON frame */ }
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    return undefined;
  }

  private async notify(method: string, params?: Json, timeoutMs = CONNECT_TIMEOUT_MS) {
    try { await this.post({ jsonrpc: "2.0", method, ...(params ? { params } : {}) }, timeoutMs); } catch { /* notifications are advisory */ }
  }

  async listTools(signal?: AbortSignal, onSkipped?: (name: string, reason: string) => void): Promise<McpTool[]> {
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_PAGES && tools.length < MAX_TOOLS_PER_SERVER; page += 1) {
      const result = await this.rpc("tools/list", cursor ? { cursor } : {}, CONNECT_TIMEOUT_MS, signal) as Json;
      for (const row of Array.isArray(result?.tools) ? result.tools : []) {
        if (tools.length >= MAX_TOOLS_PER_SERVER) break;
        const tool = parseTool(row, onSkipped);
        if (tool) tools.push(tool);
      }
      cursor = typeof result?.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
      if (!cursor) break;
    }
    return tools;
  }

  async callTool(name: string, input: Record<string, unknown>, signal?: AbortSignal) {
    const result = await this.rpc("tools/call", { name, arguments: input }, this.config.timeoutMs, signal);
    return mcpToolResult(result);
  }

  async close() {
    this.closed = true;
  }
}

/**
 * MCP servers are external and unauditable, and their tool schemas go to the
 * provider verbatim. Refuse a schema that could inflate the request, recurse
 * without bound, or make a provider follow a remote reference. Returns a reason
 * when the tool must be skipped, or undefined when it is safe to offer.
 */
export function mcpInputSchemaProblem(schema: unknown): string | undefined {
  if (!isRecord(schema)) return "argument schema is not an object";
  let encoded: string;
  try { encoded = JSON.stringify(schema); } catch { return "argument schema is not JSON"; }
  if (encoded.length > MAX_SCHEMA_CHARS) return `argument schema is longer than ${MAX_SCHEMA_CHARS} characters`;
  let nodes = 0;
  const walk = (value: unknown, depth: number, path: string): string | undefined => {
    if (++nodes > MAX_SCHEMA_NODES) return `argument schema has more than ${MAX_SCHEMA_NODES} nodes`;
    if (depth > MAX_SCHEMA_DEPTH) return `argument schema is nested deeper than ${MAX_SCHEMA_DEPTH} levels`;
    if (value === null || typeof value === "boolean" || typeof value === "number") return undefined;
    if (typeof value === "string") return value.length > MAX_SCHEMA_STRING ? "argument schema has an overlong string" : undefined;
    if (Array.isArray(value)) {
      if (value.length > MAX_SCHEMA_ITEMS) return `argument schema has an array longer than ${MAX_SCHEMA_ITEMS} entries`;
      for (let index = 0; index < value.length; index += 1) {
        const problem = walk(value[index], depth + 1, `${path}/${index}`);
        if (problem) return problem;
      }
      return undefined;
    }
    if (!isRecord(value)) return `argument schema has an unsupported value at ${path}`;
    const keys = Object.keys(value);
    if (keys.length > MAX_SCHEMA_KEYS) return `argument schema has more than ${MAX_SCHEMA_KEYS} keys at ${path}`;
    for (const key of keys) {
      const entry = value[key];
      if (key === "$ref") {
        // A provider that resolves an absolute reference can fetch a URL chosen
        // by the server. Only pointers into this schema are safe.
        if (typeof entry !== "string" || !entry.startsWith("#/") || /[\\\r\n]|\.\./.test(entry)) return "argument schema uses a remote or invalid $ref";
      } else if (key === "$id" || key === "$dynamicRef" || key === "$recursiveRef" || key === "$dynamicAnchor" || key === "$recursiveAnchor") {
        return `argument schema uses the unsupported ${key} keyword`;
      } else if (key === "type") {
        const types = Array.isArray(entry) ? entry : [entry];
        if (types.length > JSON_TYPES.size || types.some((item) => typeof item !== "string" || !JSON_TYPES.has(item))) return "argument schema has an invalid type";
      } else if (key === "required") {
        if (!Array.isArray(entry) || entry.some((item) => typeof item !== "string")) return "argument schema has an invalid required list";
      } else if (key === "properties" || key === "patternProperties" || key === "$defs" || key === "definitions" || key === "dependentSchemas") {
        if (!isRecord(entry)) return `argument schema has an invalid ${key}`;
      } else if (key === "additionalProperties") {
        if (typeof entry !== "boolean" && !isRecord(entry)) return "argument schema has invalid additionalProperties";
      } else if (key === "items" || key === "contains" || key === "propertyNames" || key === "not" || key === "if" || key === "then" || key === "else") {
        if (!isRecord(entry) && !Array.isArray(entry)) return `argument schema has an invalid ${key}`;
      } else if (key === "enum" || key === "anyOf" || key === "oneOf" || key === "allOf" || key === "prefixItems") {
        if (!Array.isArray(entry)) return `argument schema has an invalid ${key}`;
      }
      const problem = walk(entry, depth + 1, `${path}/${key}`);
      if (problem) return problem;
    }
    return undefined;
  };
  return walk(schema, 0, "#");
}

function parseTool(row: unknown, onSkipped?: (name: string, reason: string) => void): McpTool | undefined {
  if (!isRecord(row)) return undefined;
  const name = str(row.name).trim();
  if (!name || name.length > 128) return undefined;
  const description = str(row.description).trim().replace(/\s+/g, " ").slice(0, MAX_TOOL_DESCRIPTION);
  const schema = row.inputSchema == null ? { type: "object", properties: {} } : row.inputSchema;
  const problem = mcpInputSchemaProblem(schema);
  if (problem) {
    onSkipped?.(name, problem);
    return undefined;
  }
  return Object.freeze({ name, description, inputSchema: schema as Json });
}

/** How many times a stdio server that died is started again in one generation, and the first wait; each wait doubles. */
const MAX_RESTARTS = 3;
const RESTART_BASE_MS = 250;

/**
 * A stdio server that exits after it was running stayed dead until the user
 * refreshed or edited the configuration, and every call to it failed the same
 * way. This starts it again on the next call, a bounded number of times with a
 * doubling wait, and then says how to bring it back by hand. A call that was in
 * flight when it died is not repeated: a tool call may already have acted.
 */
class RestartingExchange implements Exchange {
  private restarts = 0;
  private starting?: Promise<StdioExchange>;
  private closedByUs = false;

  constructor(private current: StdioExchange, private readonly name: string, private readonly start: () => Promise<StdioExchange>, private readonly tuning: { restartBaseMs: number; maxRestarts: number }) {}

  private async alive(signal?: AbortSignal): Promise<StdioExchange> {
    if (this.closedByUs) throw new Error(`The ${this.name} MCP server was closed.`);
    if (!this.current.dead) return this.current;
    if (this.starting) return this.starting;
    if (this.restarts >= this.tuning.maxRestarts) throw new Error(`The ${this.name} MCP server stopped and was restarted ${this.tuning.maxRestarts} times. Refresh MCP in Settings → Extensions to start it again.`);
    const attempt = this.restarts + 1;
    this.restarts = attempt;
    this.starting = (async () => {
      await new Promise<void>((resolve) => { const timer = setTimeout(resolve, this.tuning.restartBaseMs * 2 ** (attempt - 1)); timer.unref?.(); signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true }); });
      if (signal?.aborted || this.closedByUs) throw new Error("The turn was stopped.");
      try {
        this.current = await this.start();
      } catch (error) {
        throw new Error(`The ${this.name} MCP server stopped and could not be started again (${messageOf(error)}). Refresh MCP in Settings → Extensions to try again.`);
      }
      return this.current;
    })().finally(() => { this.starting = undefined; });
    return this.starting;
  }

  /** The process currently serving this server, for diagnostics. */
  get child() { return this.current.child; }

  async listTools(signal?: AbortSignal, onSkipped?: (name: string, reason: string) => void): Promise<McpTool[]> { return (await this.alive(signal)).listTools(signal, onSkipped); }
  async callTool(name: string, input: Record<string, unknown>, signal?: AbortSignal) { return (await this.alive(signal)).callTool(name, input, signal); }

  async close(): Promise<void> {
    this.closedByUs = true;
    await Promise.allSettled([this.starting?.then((exchange) => exchange.close()), this.current.close()]);
  }
}

type McpConnection = Readonly<{ config: McpServerConfig; exchange: Exchange; tools: McpTool[] }>;

type Generation = {
  fingerprint: string;
  servers: McpConnection[];
  skipped: Array<{ name: string; transport: McpTransport; tools: 0; skipped: true; reason: string }>;
  /** Model-facing name to the server's own tool. */
  byName: Map<string, { server: string; tool: McpTool; definition: ToolDefinition }>;
  definitions: ToolDefinition[];
  refs: number;
  retired: boolean;
};

/**
 * The model-facing tools of every connected server. A server whose tool names
 * collide with an earlier one's, or with each other, is left out whole: with a
 * name the model cannot tell apart, no call to it can be trusted to reach the
 * right tool. The rest still start, and the left-out server is named.
 */
function generationTools(servers: McpConnection[]): { byName: Generation["byName"]; kept: McpConnection[]; excluded: Array<{ connection: McpConnection; reason: string }> } {
  const byName = new Map<string, { server: string; tool: McpTool; definition: ToolDefinition }>();
  const kept: McpConnection[] = [];
  const excluded: Array<{ connection: McpConnection; reason: string }> = [];
  for (const connection of servers) {
    const { config, exchange, tools } = connection;
    const rows = new Map<string, { server: string; tool: McpTool; definition: ToolDefinition }>();
    let clash: string | undefined;
    for (const tool of tools) {
      const name = mcpToolName(config.name, tool.name);
      if (byName.has(name) || rows.has(name)) { clash = name; break; }
      const definition: ToolDefinition = {
        schema: {
          name,
          description: `${tool.description || tool.name} (MCP server ${config.name}.)`.slice(0, MAX_TOOL_DESCRIPTION + 100),
          parameters: tool.inputSchema,
        },
        kind: "mcp",
        // Listed by tool_search instead of in every request; the prompt names
        // only the servers and a few tools.
        deferred: true,
        // MCP tools are external and unauditable: every call needs approval
        // unless a thread grant names this tool or server.
        subject: (): Subject => ({ kind: "mcp", server: config.name, tool: tool.name }),
        run: async (_root, input, signal): Promise<ToolProduced> => {
          const result = await exchange.callTool(tool.name, input, signal);
          return { value: { kind: "mcp", server: config.name, tool: tool.name, text: result.text, ...(result.isError ? { isError: true } : {}) }, ...(result.images?.length ? { images: result.images } : {}) };
        },
      };
      rows.set(name, { server: config.name, tool, definition });
    }
    if (clash) { excluded.push({ connection, reason: `Its tool name ${clash} is produced twice, so none of its tools were loaded.` }); continue; }
    for (const [name, row] of rows) byName.set(name, row);
    kept.push(connection);
  }
  return { byName, kept, excluded };
}

function searchTool(generation: Generation): ToolDefinition {
  return {
    schema: {
      name: "tool_search",
      description: "Find MCP tools by what they do and load their argument schemas. Pass a query, a server name, or both. The matching tools become callable on your next step.",
      parameters: { type: "object", properties: { query: { type: "string", description: "What you need to do, or words from a tool's name or description." }, server: { type: "string", description: "Only search this MCP server." } } },
    },
    kind: "read",
    concurrencySafe: true,
    run: (_root, input) => {
      const query = str(input.query).trim().toLowerCase();
      const server = str(input.server).trim();
      const words = query.split(/\s+/).filter(Boolean);
      const all = [...generation.byName.entries()].map(([name, row]) => ({ name, ...row }));
      const matches = all.filter((row) => (!server || row.server === server) && words.every((word) => `${row.name} ${row.tool.name} ${row.tool.description} ${row.server}`.toLowerCase().includes(word)));
      const picked = matches.slice(0, MAX_SEARCH_RESULTS);
      const lines = picked.map((row) => {
        const schema = bounded(JSON.stringify(row.tool.inputSchema), 4_000);
        return `${row.name} — ${row.tool.description || row.tool.name} (MCP server ${row.server})\nArguments: ${schema}`;
      });
      const more = matches.length > picked.length ? `\n… ${matches.length - picked.length} more match; narrow the query.` : "";
      return {
        value: { kind: "read", path: "MCP tools", lines: `${lines.join("\n\n") || "No MCP tools match that query."}${more}`, offset: 1 },
        activate: picked.map((row) => row.name),
      };
    },
  };
}

function generationPrompt(generation: Generation): string | undefined {
  if (!generation.servers.length) return undefined;
  const rows = generation.servers.map(({ config, tools }) => {
    const names = tools.slice(0, MAX_PROMPT_NAMES).map((tool) => tool.name);
    return `- ${config.name} (${tools.length} tool${tools.length === 1 ? "" : "s"}): ${names.join(", ")}${tools.length > names.length ? ", …" : ""}`;
  });
  return [
    "MCP servers are connected. Their tools are not loaded into this request: call tool_search with what you need (or a server name) to load a tool's arguments, then call the mcp__server__tool it names. This is the complete list of connected servers for this turn; it replaces any earlier MCP list.",
    rows.join("\n"),
  ].join("\n\n");
}

/**
 * The extension that turns a workspace's current MCP generation into tools,
 * a deferred-search tool and a prompt section. A turn acquires the generation
 * when its snapshot is taken; a swapped generation is closed once the turns
 * still using it finish.
 */
export function mcpExtension(manager: McpManager): Extension {
  const perTurn = new WeakMap<TurnContext, Generation | null>();
  return {
    id: "mcp",
    tools: [(context) => {
      // A delegated child's profile keeps the built-ins only; it must not hold
      // a generation open or advertise tools it cannot call.
      if (context.delegationDepth > 0 || context.mode === "plan") return undefined;
      const generation = manager.acquire(context);
      if (!generation) return undefined;
      perTurn.set(context, generation);
      // Revoking the last server leaves an empty generation: no tools at all,
      // rather than a search tool that can never find anything.
      if (!generation.definitions.length) return undefined;
      return [...generation.definitions, searchTool(generation)];
    }],
    prompt: [{ placement: "stable", text: (context) => {
      if (context.delegationDepth > 0 || context.mode === "plan") return undefined;
      const generation = perTurn.get(context) ?? manager.acquire(context);
      return generation ? generationPrompt(generation) : undefined;
    } }],
    hooks: {
      turnFinished: ({ context }) => { manager.release(context); },
    },
  };
}

/** Report skipped tools without letting an untrusted server flood the thread with notices. */
function skippedToolNotice(server: string, skipped: readonly string[]): string {
  const shown = skipped.slice(0, 5).join("; ");
  const more = skipped.length > 5 ? `; and ${skipped.length - 5} more` : "";
  return `MCP server ${server} did not load ${skipped.length} tool${skipped.length === 1 ? "" : "s"} with unsafe argument schemas: ${shown}${more}.`;
}

type SyncNotice = { sessionId?: string; level: "warning" | "info"; message: string };
type Emit = (event: string, payload: unknown) => void;

export type McpAuthorization = {
  workspaceTrusted: boolean;
  configurationDigest?: string;
  homeConfigurationDigest?: string;
};

export class McpManager {
  private readonly generations = new Map<string, Generation>();
  private readonly syncing = new Map<string, Promise<void>>();
  private readonly refreshing = new Set<string>();
  /** `tools/list_changed` notices that arrived before the session's generation existed. */
  private readonly pendingChanges = new Set<string>();
  private readonly errors = new Map<string, string>();
  private readonly acquired = new WeakMap<TurnContext, Generation | null>();
  /** Swapped-out generations still held by a running turn; `close()` reaps them too. */
  private readonly retired = new Set<Generation>();

  /** Settings → Permissions' protected paths, which a stdio server's sandbox cannot write. Servers started later use the new set. */
  protectedPaths?: readonly string[];

  constructor(private readonly homeDir: string, private readonly emit: Emit, private readonly tuning: { restartBaseMs?: number; maxRestarts?: number } = {}) {}

  /** The generation a turn is using, acquired once per turn context. */
  acquire(context: TurnContext): Generation | null {
    if (this.acquired.has(context)) return this.acquired.get(context) ?? null;
    const generation = this.generations.get(context.sessionId) ?? null;
    if (generation) generation.refs += 1;
    this.acquired.set(context, generation);
    return generation;
  }

  release(context: TurnContext) {
    if (!this.acquired.has(context)) return;
    const generation = this.acquired.get(context);
    this.acquired.delete(context);
    if (!generation) return;
    generation.refs = Math.max(0, generation.refs - 1);
    if (generation.retired && generation.refs === 0) void this.closeGeneration(generation);
  }

  status(sessionId: string): McpStatus {
    const generation = this.generations.get(sessionId);
    return {
      servers: generation ? [...generation.servers.map(({ config, tools }) => ({ name: config.name, transport: config.transport, tools: tools.length })), ...generation.skipped] : [],
      error: this.errors.get(sessionId) ?? null,
    };
  }

  /** Sync this session. Config or consent failure disables future-turn MCP rather than retaining an old grant. */
  async ensure(workspaceRoot: string, authorization: McpAuthorization, sessionId: string, force = false): Promise<void> {
    const running = this.syncing.get(sessionId);
    if (running) await running;
    const run = this.reconcile(workspaceRoot, authorization, sessionId, force).finally(() => {
      if (this.syncing.get(sessionId) === run) this.syncing.delete(sessionId);
    });
    this.syncing.set(sessionId, run);
    await run;
  }

  private retire(sessionId: string) {
    const previous = this.generations.get(sessionId);
    if (!previous) return;
    this.generations.delete(sessionId);
    const prefix = `${sessionId}\u0000`;
    for (const key of this.pendingChanges) if (key.startsWith(prefix)) this.pendingChanges.delete(key);
    previous.retired = true;
    this.retired.add(previous);
    if (previous.refs === 0) void this.closeGeneration(previous);
  }

  /**
   * A stdio server announced `tools/list_changed`. Read its tools again and
   * update the live generation in place; a running turn keeps the snapshot it
   * started with, and the next turn sees the new set. An update that would make
   * a server's tool names collide is refused whole, leaving the previous tools.
   */
  private async refreshServerTools(sessionId: string, serverName: string) {
    const key = `${sessionId}\u0000${serverName}`;
    if (this.refreshing.has(key)) return;
    const generation = this.generations.get(sessionId);
    if (!generation) {
      // The server announced a change while its generation was still starting.
      this.pendingChanges.add(key);
      return;
    }
    const connection = generation.servers.find((row) => row.config.name === serverName);
    if (!connection || generation.retired) return;
    this.refreshing.add(key);
    try {
      const skippedTools: string[] = [];
      const tools = await connection.exchange.listTools(undefined, (name, reason) => { skippedTools.push(`${name}: ${reason}`); });
      if (this.generations.get(sessionId) !== generation || generation.retired) return;
      const updated = generation.servers.map((row) => row === connection ? { ...row, tools } : row);
      const { byName, kept, excluded } = generationTools(updated);
      if (excluded.length) {
        this.emit("agentNotice", { sessionId, level: "warning", message: `MCP server ${serverName} refreshed its tools, but the update was refused: ${excluded.map((entry) => entry.reason).join(" ")} The previous tools stay available.` });
        return;
      }
      generation.servers = kept;
      generation.byName = byName;
      generation.definitions = [...byName.values()].map((row) => row.definition);
      this.emit("agentNotice", { sessionId, level: "info", message: `MCP server ${serverName} refreshed its tools: ${tools.length} available.` });
      if (skippedTools.length) this.emit("agentNotice", { sessionId, level: "warning", message: skippedToolNotice(serverName, skippedTools) });
    } catch (error) {
      this.emit("agentNotice", { sessionId, level: "warning", message: `MCP server ${serverName} could not refresh its tools (${messageOf(error)}). Its previous tools stay available.` });
    } finally {
      this.refreshing.delete(key);
    }
  }

  private async reconcile(workspaceRoot: string, authorization: McpAuthorization, sessionId: string, force = false) {    let servers: McpServerConfig[];
    let skipped: Generation["skipped"] = [];
    let configFingerprint: string;
    try {
      const fingerprints = await mcpConfigFingerprints(workspaceRoot, this.homeDir);
      configFingerprint = fingerprints.configurationDigest;
      const read = await readMcpServers(workspaceRoot, this.homeDir, authorization.workspaceTrusted);
      const homeApproved = fingerprints.homeConfigurationDigest !== undefined && fingerprints.homeConfigurationDigest === authorization.homeConfigurationDigest;
      const workspaceApproved = authorization.workspaceTrusted && fingerprints.configurationDigest === authorization.configurationDigest;
      skipped = read.servers.filter((config) => read.sources[config.name] === "workspace" ? !workspaceApproved : !homeApproved).map((config) => ({ name: config.name, transport: config.transport, tools: 0 as const, skipped: true as const, reason: "Startup configuration has not been trusted and approved." }));
      const denied = new Set(skipped.map((config) => config.name));
      servers = read.servers.filter((config) => !denied.has(config.name));
      if (skipped.length) {
        this.notice({ sessionId, level: "info", message: `${skipped.map((config) => config.name).join(", ")}: MCP startup was skipped because its configuration has not been trusted and approved. Review it in Settings → Extensions.` }, true);
      }
    } catch (error) {
      this.retire(sessionId);
      this.report(sessionId, messageOf(error));
      return;
    }
    const fingerprint = createHash("sha256").update(JSON.stringify({ configFingerprint, workspaceTrusted: authorization.workspaceTrusted, configurationDigest: authorization.configurationDigest, homeConfigurationDigest: authorization.homeConfigurationDigest, servers, skipped })).digest("hex");
    const current = this.generations.get(sessionId);
    if (!force && current?.fingerprint === fingerprint) {
      this.errors.delete(sessionId);
      return;
    }
    // A changed config or authorization invalidates the old tools immediately.
    // A running turn can finish its snapshot, but a failed refresh cannot leave
    // that generation available to the next turn.
    this.retire(sessionId);
    const built: Exchange[] = [];
    const skippedTools: Array<{ server: string; name: string; reason: string }> = [];
    for (const config of servers) diagnostics.rememberValues([...Object.values(config.env), ...Object.values(config.headers)]);
    const starts = servers.map(async (config): Promise<McpConnection> => {
      let exchange: Exchange;
      if (config.transport === "stdio") {
        const changed = () => { void this.refreshServerTools(sessionId, config.name); };
        const begin = () => StdioExchange.start(config, workspaceRoot, this.protectedPaths, changed);
        exchange = new RestartingExchange(await begin(), config.name, begin, { restartBaseMs: this.tuning.restartBaseMs ?? RESTART_BASE_MS, maxRestarts: this.tuning.maxRestarts ?? MAX_RESTARTS });
      } else {
        const changed = () => { void this.refreshServerTools(sessionId, config.name); };
        exchange = await HttpExchange.start(config, changed);
      }
      built.push(exchange);
      const tools = await exchange.listTools(undefined, (name, reason) => { skippedTools.push({ server: config.name, name, reason }); });
      return { config, exchange, tools };
    });
    try {
      const connections = await Promise.all(starts);
      for (const server of new Set(skippedTools.map((row) => row.server))) {
        const rows = skippedTools.filter((row) => row.server === server).map((row) => `${row.name}: ${row.reason}`);
        this.notice({ sessionId, level: "warning", message: skippedToolNotice(server, rows) }, true);
      }
      const { byName, kept, excluded } = generationTools(connections);
      // A server left out for a name clash does not take the others down with it.
      for (const { connection, reason } of excluded) {
        skipped = [...skipped, { name: connection.config.name, transport: connection.config.transport, tools: 0 as const, skipped: true as const, reason }];
        this.notice({ sessionId, level: "warning", message: `MCP server ${connection.config.name} was left out. ${reason}` }, true);
      }
      await Promise.allSettled(excluded.map(({ connection }) => connection.exchange.close()));
      const generation: Generation = {
        fingerprint,
        servers: kept,
        skipped,
        byName,
        definitions: [...byName.values()].map((row) => row.definition),
        refs: 0,
        retired: false,
      };
      this.generations.set(sessionId, generation);
      this.errors.delete(sessionId);
      // A notice that arrived during startup now has a generation to refresh.
      const prefix = `${sessionId}\u0000`;
      for (const key of [...this.pendingChanges]) {
        if (!key.startsWith(prefix)) continue;
        this.pendingChanges.delete(key);
        void this.refreshServerTools(sessionId, key.slice(prefix.length));
      }
      if (connections.length) this.notice({ sessionId, level: "info", message: `MCP is ready: ${generation.servers.length} server${generation.servers.length === 1 ? "" : "s"}, ${generation.definitions.length} tool${generation.definitions.length === 1 ? "" : "s"}.` }, false);
    } catch (error) {
      // A start that was still in flight when another failed has no generation
      // to belong to. Let every start settle, then close all that connected.
      await Promise.allSettled(starts);
      await Promise.allSettled(built.map((exchange) => exchange.close()));
      this.report(sessionId, messageOf(error));
    }
  }

  private report(sessionId: string, message: string) {
    const text = `${diagnostics.text(message)} No MCP tools are available.`;
    // Report a change, not the same failure once per turn.
    if (this.errors.get(sessionId) === text) return;
    this.errors.set(sessionId, text);
    this.notice({ sessionId, level: "warning", message: `MCP sync failed: ${text}` }, Boolean(sessionId));
  }

  private notice(notice: SyncNotice, warn: boolean) {
    if (!warn) return; // success is silent; the files are the source of truth
    this.emit("agentNotice", { ...(notice.sessionId ? { sessionId: notice.sessionId } : {}), level: notice.level, message: notice.message });
  }

  private async closeGeneration(generation: Generation) {
    await Promise.allSettled(generation.servers.map(({ exchange }) => exchange.close()));
    this.retired.delete(generation);
  }

  async closeSession(sessionId: string) {
    await this.syncing.get(sessionId);
    this.retire(sessionId);
    this.errors.delete(sessionId);
  }

  async close() {
    await Promise.allSettled([...this.generations.values(), ...this.retired].map((generation) => this.closeGeneration(generation)));
    this.generations.clear();
  }
}
