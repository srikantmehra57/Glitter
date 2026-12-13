import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { LineFrames } from "../framing.js";
import { mcpConfigFingerprints, readMcpConfigBytes } from "./mcp-config.js";
import {
  McpOAuthInvalidGrant,
  McpOAuthManager,
  McpOAuthRequired,
  canonicalMcpResourceUrl,
  refreshMcpOAuthToken,
  safeOAuthUrl,
  type McpOAuthConfig,
  type McpOAuthCredential,
  type McpOAuthCredentials,
} from "./mcp-oauth.js";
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
const MAX_RESOURCES_PER_SERVER = 200;
const MAX_PROMPTS_PER_SERVER = 200;
const MAX_TOOL_PAGES = 20;
const MAX_TOOL_DESCRIPTION = 2_000;
const MAX_RESOURCE_DESCRIPTION = 1_000;
const MAX_PROMPT_ARGS = 32;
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
  oauth?: McpOAuthConfig;
  timeoutMs: number;
  /** Installed but switched off by the user: kept in config, never connected. */
  disabled?: boolean;
}>;

export type McpTool = Readonly<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
export type McpResource = Readonly<{ uri: string; name: string; description: string; mimeType?: string }>;
export type McpPromptArgument = Readonly<{ name: string; description: string; required?: boolean }>;
export type McpPrompt = Readonly<{ name: string; description: string; arguments: readonly McpPromptArgument[] }>;

export type McpServerInfo = Readonly<{ name: string; transport: McpTransport; tools: number; resources?: number; prompts?: number; skipped?: boolean; disabled?: boolean; reason?: string }>;
export type McpStatus = Readonly<{ servers: McpServerInfo[]; error: string | null; authRequired?: string[] }>;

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
  oauthConfigured?: boolean;
  disabled?: boolean;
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

/** An unauthenticated 404/405 on the first POST may be a legacy 2024-11-05 HTTP+SSE server expecting GET on its stream URL. */
class McpLegacySseCandidate extends Error {
  constructor(readonly originalError: Error) {
    super(originalError.message);
  }
}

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
  return declared === "http" || declared === "sse" || declared === "streamablehttp" || declared === "streamable-http" || (!declared && str(raw.url || raw.endpoint)) ? "http" : "stdio";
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
  if (raw.disabled != null && typeof raw.disabled !== "boolean") throw new Error(`${file}: ${name}.disabled must be a boolean.`);
  const disabled = raw.disabled === true;
  const headers = stringMap(raw.headers, `${name}.headers`, HEADER_KEY);
  if (transport === "stdio") {
    const command = str(raw.command).trim();
    if (!command) throw new Error(`${file}: stdio server "${name}" needs a command.`);
    if (command.length > 4_096) throw new Error(`${file}: ${name}.command is too long.`);
    return Object.freeze({ name, transport, command, args: Object.freeze(args as string[]), env: Object.freeze(env), headers: Object.freeze(headers), timeoutMs: timeout, ...(disabled ? { disabled: true } : {}) });
  }
  const url = str(raw.url || raw.endpoint);
  if (url.length > 4_096) throw new Error(`${file}: ${name}.url is too long.`);
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error(`${file}: server "${name}" needs a valid url.`); }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error(`${file}: ${name}.url must be http or https.`);
  let oauth: McpOAuthConfig | undefined;
  if (raw.oauth != null) {
    if (!isRecord(raw.oauth)) throw new Error(`${file}: ${name}.oauth must be an object.`);
    const clientId = str(raw.oauth.clientId).trim() || undefined;
    const clientSecret = str(raw.oauth.clientSecret).trim() || undefined;
    const authServerRaw = str(raw.oauth.authorizationServer).trim() || undefined;
    if (clientId && clientId.length > 512) throw new Error(`${file}: ${name}.oauth.clientId is too long.`);
    if (clientSecret && (clientSecret.length > MAX_MAP_VALUE || /[\r\n]/.test(clientSecret))) throw new Error(`${file}: ${name}.oauth.clientSecret is invalid.`);
    let authorizationServer: string | undefined;
    if (authServerRaw) {
      try { authorizationServer = safeOAuthUrl(authServerRaw); } catch (error) { throw new Error(`${file}: ${name}.oauth.authorizationServer: ${messageOf(error)}`); }
    }
    let scopes: string[] | undefined;
    if (raw.oauth.scopes != null) {
      if (!Array.isArray(raw.oauth.scopes) || raw.oauth.scopes.length > 32 || raw.oauth.scopes.some((s) => typeof s !== "string" || !s.trim() || s.length > 256 || /[\r\n]/.test(s))) {
        throw new Error(`${file}: ${name}.oauth.scopes must be an array of up to 32 scope strings.`);
      }
      scopes = (raw.oauth.scopes as string[]).map((s) => s.trim());
    }
    oauth = Object.freeze({
      ...(clientId ? { clientId } : {}),
      ...(clientSecret ? { clientSecret } : {}),
      ...(scopes?.length ? { scopes: Object.freeze(scopes) } : {}),
      ...(authorizationServer ? { authorizationServer } : {}),
    });
  }
  return Object.freeze({ name, transport, args: Object.freeze(args as string[]), env: Object.freeze(env), url: parsed.toString(), headers: Object.freeze(headers), ...(oauth ? { oauth } : {}), timeoutMs: timeout, ...(disabled ? { disabled: true } : {}) });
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
    ...(config.oauth ? { oauthConfigured: true } : {}),
    ...(config.disabled ? { disabled: true } : {}),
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
    ...(record.disabled === true ? { disabled: true } : {}),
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

/**
 * Switch a server on or off in the file that defines it. The entry stays in
 * `mcp.json` (env/headers and all) with `disabled` flipped; the sync skips
 * disabled servers entirely, so an off server spawns nothing and offers no
 * tools, but nothing about its configuration is lost.
 */
export async function setMcpServerDisabled(workspaceRoot: string, homeDir: string, scope: McpScope, name: string, disabled: boolean): Promise<void> {
  if (!name || name.length > 256) throw new Error("A server name is required.");
  const file = configFile(scope === "workspace" ? workspaceRoot : homeDir);
  const document = await readDocument(file);
  if (!document) throw new Error(`No MCP server named "${name}" is configured in ${scope === "workspace" ? "this workspace" : "your home folder"}.`);
  const block = configBlock(document, file);
  if (!Object.hasOwn(block, name)) throw new Error(`${file} has no server named "${name}".`);
  const entry = block[name];
  if (!isRecord(entry)) throw new Error(`${file}: server "${name}" must be an object.`);
  if (disabled) entry.disabled = true;
  else delete entry.disabled;
  // The flipped entry must still parse under the sync's rules before writing.
  parseServer(file, name, entry);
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

export function mcpResourceResult(result: unknown): { text: string; isError: boolean; images?: ImagePart[] } {
  const record = isRecord(result) ? result : {};
  const contents = Array.isArray(record.contents) ? record.contents.filter(isRecord) : [];
  const parts: string[] = [];
  const images: ImagePart[] = [];
  for (const item of contents) {
    const uri = str(item.uri).trim();
    const mimeType = str(item.mimeType).trim().toLowerCase();
    const header = contents.length > 1 && uri ? `[${uri}] ` : "";
    if (typeof item.text === "string") {
      parts.push(`${header}${item.text}`);
      continue;
    }
    if (typeof item.blob === "string" && item.blob) {
      if (MCP_IMAGE_TYPES.has(mimeType) && images.length < MAX_MCP_IMAGES) {
        images.push({ type: "image", mediaType: mimeType, data: item.blob });
        parts.push(`${header}[image ${mimeType}]`);
      } else {
        parts.push(`${header}[binary resource ${mimeType || "application/octet-stream"}]`);
      }
      continue;
    }
    if (uri) parts.push(`[resource ${uri}${mimeType ? ` ${mimeType}` : ""}]`);
  }
  return { text: bounded(parts.join("\n\n") || "(empty resource)"), isError: false, ...(images.length ? { images } : {}) };
}

export function mcpPromptResult(result: unknown): { text: string; isError: boolean; images?: ImagePart[] } {
  const record = isRecord(result) ? result : {};
  const description = str(record.description).trim();
  const messages = Array.isArray(record.messages) ? record.messages.filter(isRecord) : [];
  const lines: string[] = [];
  const images: ImagePart[] = [];
  for (const message of messages) {
    const role = str(message.role).trim() || "user";
    const items = Array.isArray(message.content) ? message.content : [message.content];
    const chunks: string[] = [];
    for (const part of items) {
      if (!isRecord(part)) continue;
      if (typeof part.text === "string") { chunks.push(part.text); continue; }
      if (part.type === "image") {
        const mediaType = str(part.mimeType).trim().toLowerCase();
        const data = str(part.data);
        if (MCP_IMAGE_TYPES.has(mediaType) && data && images.length < MAX_MCP_IMAGES) {
          images.push({ type: "image", mediaType, data });
          chunks.push(`[image ${mediaType}]`);
        } else {
          chunks.push(`[image ${mediaType || "unknown"} omitted]`);
        }
        continue;
      }
      if (part.type === "resource" && isRecord(part.resource)) {
        const resource = part.resource;
        const uri = str(resource.uri).trim();
        if (typeof resource.text === "string") {
          chunks.push(uri ? `[${uri}]\n${resource.text}` : resource.text);
        } else if (typeof resource.blob === "string" && resource.blob) {
          const mimeType = str(resource.mimeType).trim().toLowerCase();
          if (MCP_IMAGE_TYPES.has(mimeType) && images.length < MAX_MCP_IMAGES) {
            images.push({ type: "image", mediaType: mimeType, data: resource.blob });
            chunks.push(`[image ${mimeType}]`);
          } else {
            chunks.push(`[resource ${uri || "blob"}${mimeType ? ` ${mimeType}` : ""}]`);
          }
        }
      }
    }
    if (chunks.length) lines.push(`${role}: ${chunks.join("\n")}`);
  }
  const combined = [description, ...lines].filter(Boolean).join("\n\n");
  return { text: bounded(combined || "(empty prompt)"), isError: false, ...(images.length ? { images } : {}) };
}

function isCatalogChangedNotification(method?: string): boolean {
  return method === "notifications/tools/list_changed"
    || method === "notifications/resources/list_changed"
    || method === "notifications/prompts/list_changed";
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

type Exchange = {
  listTools(signal?: AbortSignal, onSkipped?: (name: string, reason: string) => void): Promise<McpTool[]>;
  callTool(name: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<{ text: string; isError: boolean; images?: ImagePart[] }>;
  listResources(signal?: AbortSignal): Promise<McpResource[]>;
  readResource(uri: string, signal?: AbortSignal): Promise<{ text: string; isError: boolean; images?: ImagePart[] }>;
  listPrompts(signal?: AbortSignal): Promise<McpPrompt[]>;
  getPrompt(name: string, args: Record<string, string>, signal?: AbortSignal): Promise<{ text: string; isError: boolean; images?: ImagePart[] }>;
  close(): Promise<void>;
};

class StdioExchange implements Exchange {
  private nextId = 1;
  private serverCapabilities: Json = {};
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
      // A server may add or remove tools, resources or prompts mid-session;
      // refresh its catalog on the next read rather than requiring a restart.
      if (isCatalogChangedNotification(message.method)) this.onToolsChanged?.();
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
    let result: unknown;
    try {
      result = await this.request("initialize", params(PROTOCOL_VERSION), CONNECT_TIMEOUT_MS);
    } catch (error) {
      if (!/protocol|version/i.test(messageOf(error))) throw error;
      result = await this.request("initialize", params(FALLBACK_PROTOCOL_VERSION), CONNECT_TIMEOUT_MS);
    }
    this.serverCapabilities = isRecord(result) && isRecord(result.capabilities) ? result.capabilities : {};
    this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  async listTools(signal?: AbortSignal, onSkipped?: (name: string, reason: string) => void): Promise<McpTool[]> {
    if (!isRecord(this.serverCapabilities.tools) && (isRecord(this.serverCapabilities.resources) || isRecord(this.serverCapabilities.prompts))) {
      try {
        return await this.readToolPages(signal, onSkipped);
      } catch (error) {
        if (/method not found|-32601|not supported/i.test(messageOf(error))) return [];
        throw error;
      }
    }
    return this.readToolPages(signal, onSkipped);
  }

  private async readToolPages(signal?: AbortSignal, onSkipped?: (name: string, reason: string) => void): Promise<McpTool[]> {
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

  async listResources(signal?: AbortSignal): Promise<McpResource[]> {
    if (!isRecord(this.serverCapabilities.resources)) return [];
    const resources: McpResource[] = [];
    let cursor: string | undefined;
    try {
      for (let page = 0; page < MAX_TOOL_PAGES && resources.length < MAX_RESOURCES_PER_SERVER; page += 1) {
        const result = await this.request("resources/list", cursor ? { cursor } : {}, CONNECT_TIMEOUT_MS, signal) as Json;
        for (const row of Array.isArray(result?.resources) ? result.resources : []) {
          if (resources.length >= MAX_RESOURCES_PER_SERVER) break;
          const resource = parseResource(row);
          if (resource) resources.push(resource);
        }
        cursor = typeof result?.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
        if (!cursor) break;
      }
    } catch (error) {
      if (/method not found|-32601|not supported/i.test(messageOf(error))) return [];
      throw error;
    }
    return resources;
  }

  async readResource(uri: string, signal?: AbortSignal) {
    const result = await this.request("resources/read", { uri }, this.config.timeoutMs, signal);
    return mcpResourceResult(result);
  }

  async listPrompts(signal?: AbortSignal): Promise<McpPrompt[]> {
    if (!isRecord(this.serverCapabilities.prompts)) return [];
    const prompts: McpPrompt[] = [];
    let cursor: string | undefined;
    try {
      for (let page = 0; page < MAX_TOOL_PAGES && prompts.length < MAX_PROMPTS_PER_SERVER; page += 1) {
        const result = await this.request("prompts/list", cursor ? { cursor } : {}, CONNECT_TIMEOUT_MS, signal) as Json;
        for (const row of Array.isArray(result?.prompts) ? result.prompts : []) {
          if (prompts.length >= MAX_PROMPTS_PER_SERVER) break;
          const prompt = parsePrompt(row);
          if (prompt) prompts.push(prompt);
        }
        cursor = typeof result?.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
        if (!cursor) break;
      }
    } catch (error) {
      if (/method not found|-32601|not supported/i.test(messageOf(error))) return [];
      throw error;
    }
    return prompts;
  }

  async getPrompt(name: string, args: Record<string, string>, signal?: AbortSignal) {
    const result = await this.request("prompts/get", { name, ...(Object.keys(args).length ? { arguments: args } : {}) }, this.config.timeoutMs, signal);
    return mcpPromptResult(result);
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

type HttpOAuthHooks = {
  getCredential?: (serverUrl: string) => McpOAuthCredential | undefined;
  onSave?: (serverUrl: string, credential: McpOAuthCredential) => Promise<void> | void;
  onClear?: (serverUrl: string) => Promise<void> | void;
};

class HttpExchange implements Exchange {
  private sessionId?: string;
  private sseEndpoint?: string;
  private sseController?: AbortController;
  private readonly ssePending = new Map<number, { resolve: (message: JsonRpc) => void; reject: (error: Error) => void }>();
  private serverCapabilities: Json = {};
  private protocol = PROTOCOL_VERSION;
  private nextId = 1;
  private closed = false;
  /** One re-initialize at a time, shared by calls that hit an expired session together. */
  private reinitializing?: Promise<void>;
  /** One OAuth token refresh at a time, shared by concurrent requests. */
  private refreshingAuth?: Promise<McpOAuthCredential>;
  private readonly resourceUrl: string;

  private constructor(private readonly config: McpServerConfig, private readonly onReinit?: () => void, private readonly oauth?: HttpOAuthHooks) {
    let resource = "";
    if (config.url) {
      try { resource = canonicalMcpResourceUrl(config.url); } catch { /* plain remote http:// never uses OAuth */ }
    }
    this.resourceUrl = resource;
  }

  static async start(config: McpServerConfig, onReinit?: () => void, oauth?: HttpOAuthHooks): Promise<HttpExchange> {
    const exchange = new HttpExchange(config, onReinit, oauth);
    try {
      await exchange.initialize();
      return exchange;
    } catch (error) {
      await exchange.close();
      throw error;
    }
  }

  private hasStaticAuthHeader(): boolean {
    return Object.keys(this.config.headers).some((key) => key.toLowerCase() === "authorization");
  }

  private async authorizationHeaders(forceRefresh = false): Promise<Record<string, string>> {
    if (this.hasStaticAuthHeader() || !this.resourceUrl) return {};
    const cred = this.oauth?.getCredential?.(this.resourceUrl);
    if (!cred) return {};
    const expiring = cred.expiresAt != null && cred.expiresAt - Date.now() < 60_000;
    let active = cred;
    if ((forceRefresh || expiring) && cred.refreshToken) {
      if (!this.refreshingAuth) {
        this.refreshingAuth = (async () => {
          try {
            const refreshed = await refreshMcpOAuthToken({ serverUrl: this.resourceUrl, credential: cred });
            await this.oauth?.onSave?.(this.resourceUrl, refreshed);
            return refreshed;
          } catch (error) {
            if (error instanceof McpOAuthInvalidGrant) {
              await this.oauth?.onClear?.(this.resourceUrl);
              throw new McpOAuthRequired(`${this.config.name} needs OAuth sign-in again. Sign in under Settings → Extensions → MCP servers.`, this.config.name, this.resourceUrl);
            }
            throw error;
          }
        })().finally(() => { this.refreshingAuth = undefined; });
      }
      active = await this.refreshingAuth;
    } else if (forceRefresh) {
      throw new McpOAuthRequired(`${this.config.name} requires OAuth sign-in. Sign in under Settings → Extensions → MCP servers.`, this.config.name, this.resourceUrl);
    }
    const scheme = active.tokenType || "Bearer";
    return { authorization: `${scheme} ${active.accessToken}` };
  }

  private async headers(forceRefresh = false): Promise<Record<string, string>> {
    const auth = await this.authorizationHeaders(forceRefresh);
    return {
      ...auth,
      ...this.config.headers,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
      "mcp-protocol-version": this.protocol,
    };
  }

  private async post(body: JsonRpc, timeoutMs: number, signal?: AbortSignal, retriedAuth = false): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const targetUrl = this.sseEndpoint ?? this.config.url ?? "";
    const headers = await this.headers(retriedAuth);
    let response: Response;
    try {
      response = await fetch(targetUrl, { method: "POST", headers, body: JSON.stringify(body), signal: combined });
    } catch (error) {
      if (signal?.aborted) throw new Error("The turn was stopped.");
      if (timeout.aborted) throw new Error(`${this.config.name} did not answer in ${Math.round(timeoutMs / 1000)}s.`);
      throw new Error(`Could not reach ${this.config.name}: ${messageOf(error)}`);
    }
    if (!response.ok) {
      if (response.status === 401 && !this.hasStaticAuthHeader() && this.resourceUrl) {
        await response.body?.cancel().catch(() => {});
        const cred = this.oauth?.getCredential?.(this.resourceUrl);
        if (!retriedAuth && cred?.refreshToken) {
          return this.post(body, timeoutMs, signal, true);
        }
        throw new McpOAuthRequired(`${this.config.name} requires OAuth sign-in. Sign in under Settings → Extensions → MCP servers.`, this.config.name, this.resourceUrl);
      }
      // A 404 on a request that carries a negotiated session id means the
      // server discarded that session, not that the configured URL is wrong.
      if (response.status === 404 && this.sessionId) {
        await response.body?.cancel().catch(() => {});
        throw new McpSessionExpired(`${this.config.name} session is no longer valid.`);
      }
      const hint = response.status === 401 || response.status === 403 ? ` Add an Authorization header to ${this.config.name}.headers if the server needs one.` : "";
      const detail = bounded(await readBoundedResponse(response, this.config.name), 500).trim();
      const failure = new Error(`${this.config.name} returned HTTP ${response.status}${detail ? `: ${detail}` : "."}${hint}`);
      if ((response.status === 404 || response.status === 405) && !this.sessionId && !this.sseEndpoint) {
        throw new McpLegacySseCandidate(failure);
      }
      throw failure;
    }
    return response;
  }

  /**
   * Legacy 2024-11-05 HTTP+SSE transport: open a GET event stream to the
   * configured URL, wait for its same-origin `endpoint` event, and route
   * JSON-RPC replies and notifications arriving on that stream.
   */
  private async connectLegacySse(timeoutMs: number, retriedAuth = false): Promise<void> {
    this.sseController?.abort();
    const controller = new AbortController();
    this.sseController = controller;
    const auth = await this.authorizationHeaders(retriedAuth);
    // Bound the wait for both headers and the endpoint event, not the life of
    // the established stream. Fetch keeps its abort signal after headers.
    const deadline = setTimeout(() => {
      controller.abort(new Error(`${this.config.name} did not open an SSE endpoint in ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);
    deadline.unref?.();
    try {
      const response = await fetch(this.config.url ?? "", {
        method: "GET",
        headers: { ...auth, ...this.config.headers, accept: "text/event-stream" },
        signal: controller.signal,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        if (response.status === 401 && !this.hasStaticAuthHeader() && this.resourceUrl) {
          const cred = this.oauth?.getCredential?.(this.resourceUrl);
          if (!retriedAuth && cred?.refreshToken) {
            return this.connectLegacySse(timeoutMs, true);
          }
          throw new McpOAuthRequired(`${this.config.name} requires OAuth sign-in. Sign in under Settings → Extensions → MCP servers.`, this.config.name, this.resourceUrl);
        }
        throw new Error(`${this.config.name} returned HTTP ${response.status}.`);
      }
      const type = response.headers.get("content-type") ?? "";
      if (!type.includes("text/event-stream") || !response.body) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`${this.config.name} did not open an event stream.`);
      }
      await this.readLegacySse(response.body, controller);
    } finally {
      clearTimeout(deadline);
    }
  }

  /** Resolve on the endpoint event; the reader keeps routing events until close. */
  private async readLegacySse(body: ReadableStream<Uint8Array>, controller: AbortController): Promise<void> {
    const configuredOrigin = new URL(this.config.url ?? "").origin;
    const reader = body.getReader();
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finishHandshake = (error?: Error) => {
        if (settled) return;
        settled = true;
        if (error) {
          controller.abort();
          reject(error);
        } else {
          resolve();
        }
      };
      void (async () => {
        const decoder = new TextDecoder();
        let buffer = "";
        try {
          while (!this.closed && !controller.signal.aborted) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
            if (buffer.length > MAX_MCP_MESSAGE_BYTES) throw messageTooLarge(this.config.name, "frame");
            let boundary: number;
            while ((boundary = buffer.indexOf("\n\n")) >= 0) {
              const block = buffer.slice(0, boundary);
              buffer = buffer.slice(boundary + 2);
              let event = "message";
              const dataLines: string[] = [];
              for (const rawLine of block.split("\n")) {
                const line = rawLine.replace(/\r$/, "");
                if (line.startsWith("event:")) event = line.slice(6).trim();
                else if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
              }
              const data = dataLines.join("\n").trim();
              if (!data) continue;
              if (event === "endpoint") {
                let target: URL;
                try { target = new URL(data, this.config.url); } catch {
                  finishHandshake(new Error(`${this.config.name} sent an invalid SSE endpoint URL.`));
                  return;
                }
                // Never forward configured headers (which can hold bearer tokens) to another origin.
                if (target.origin !== configuredOrigin || (target.protocol !== "http:" && target.protocol !== "https:")) {
                  finishHandshake(new Error(`${this.config.name} sent a cross-origin SSE endpoint (${target.origin}), which was refused.`));
                  return;
                }
                this.sseEndpoint = target.toString();
                finishHandshake();
                continue;
              }
              if (event !== "message") continue;
              let parsed: unknown;
              try { parsed = JSON.parse(data); } catch { continue; }
              const rows = Array.isArray(parsed) ? parsed : [parsed];
              for (const row of rows) {
                if (!isRecord(row)) continue;
                const message = row as JsonRpc;
                if (message.method && message.id == null) {
                  if (isCatalogChangedNotification(message.method)) this.onReinit?.();
                  continue;
                }
                if (message.method && message.id != null) {
                  void this.post({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "This client does not support server requests." } }, CANCEL_NOTIFY_TIMEOUT_MS).catch(() => {});
                  continue;
                }
                if (message.id == null) continue;
                const waiter = this.ssePending.get(Number(message.id));
                if (!waiter) continue;
                waiter.resolve(message);
              }
            }
          }
          finishHandshake(new Error(`${this.config.name} closed the SSE stream before sending an endpoint.`));
        } catch (error) {
          const failure = error instanceof Error ? error : new Error(String(error));
          finishHandshake(failure);
          for (const waiter of this.ssePending.values()) waiter.reject(failure);
          this.ssePending.clear();
          return;
        } finally {
          await reader.cancel().catch(() => {});
        }
        const closedError = new Error(`${this.config.name} closed the SSE stream.`);
        for (const waiter of this.ssePending.values()) waiter.reject(closedError);
        this.ssePending.clear();
      })();
    });
  }

  private async initialize() {
    const params = (version: string) => ({ protocolVersion: version, capabilities: {}, clientInfo: { name: "Glitter Harness", version: "0.1.0" } });
    const tryInit = async (): Promise<Json> => {
      try {
        return await this.rpcOnce("initialize", params(PROTOCOL_VERSION), CONNECT_TIMEOUT_MS) as Json;
      } catch (error) {
        if (!/protocol|version/i.test(messageOf(error))) throw error;
        return await this.rpcOnce("initialize", params(FALLBACK_PROTOCOL_VERSION), CONNECT_TIMEOUT_MS) as Json;
      }
    };
    let result: Json;
    try {
      result = await tryInit();
    } catch (error) {
      if (!(error instanceof McpLegacySseCandidate)) throw error;
      try {
        await this.connectLegacySse(CONNECT_TIMEOUT_MS);
      } catch (sseError) {
        if (/cross-origin SSE endpoint|exceeds the .* limit/i.test(messageOf(sseError))) throw sseError;
        throw error.originalError;
      }
      result = await tryInit();
    }
    this.protocol = typeof result?.protocolVersion === "string" ? result.protocolVersion : FALLBACK_PROTOCOL_VERSION;
    this.serverCapabilities = isRecord(result?.capabilities) ? result.capabilities : {};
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
    let sseReply: Promise<JsonRpc> | undefined;
    if (this.sseEndpoint) {
      sseReply = new Promise<JsonRpc>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.ssePending.get(id)?.reject(new Error(`${this.config.name} did not answer ${method} in ${Math.round(timeoutMs / 1000)}s.`));
        }, timeoutMs);
        timer.unref?.();
        const onAbort = () => {
          this.ssePending.get(id)?.reject(new Error("The turn was stopped."));
        };
        const cleanup = () => {
          this.ssePending.delete(id);
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        this.ssePending.set(id, {
          resolve: (msg) => { cleanup(); resolve(msg); },
          reject: (err) => { cleanup(); reject(err); },
        });
      });
      // Prevent unhandled rejection if the POST itself answers or throws first.
      sseReply.catch(() => {});
    }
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
          for (const row of rows) {
            if (isRecord(row) && isCatalogChangedNotification(str(row.method)) && row.id == null) this.onReinit?.();
          }
          message = rows.find((row): row is JsonRpc => isRecord(row) && Number(row.id) === id);
        }
        if (!message && sseReply) message = await sseReply;
        if (!message) throw new Error(`${this.config.name} closed the response before answering ${method}.`);
        if (message.error) throw new Error(`${this.config.name}: ${message.error.message ?? "the MCP server returned an error"}`);
        return message.result;
      } catch (error) {
        if (signal?.aborted) throw new Error("The turn was stopped.");
        throw error;
      }
    } finally {
      // A direct response or POST failure can leave an unused SSE waiter.
      // Settle it rather than dropping its entry and leaving its timer/listener.
      this.ssePending.get(id)?.reject(new Error("The SSE reply is no longer needed."));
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
            const rows = Array.isArray(parsed) ? parsed : [parsed];
            for (const row of rows) {
              if (!isRecord(row)) continue;
              const message = row as JsonRpc;
              if (isCatalogChangedNotification(message.method) && message.id == null) {
                this.onReinit?.();
                continue;
              }
              if (Number(message.id) === id) return message;
            }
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
    if (!isRecord(this.serverCapabilities.tools) && (isRecord(this.serverCapabilities.resources) || isRecord(this.serverCapabilities.prompts))) {
      try {
        return await this.readToolPages(signal, onSkipped);
      } catch (error) {
        if (/method not found|-32601|not supported/i.test(messageOf(error))) return [];
        throw error;
      }
    }
    return this.readToolPages(signal, onSkipped);
  }

  private async readToolPages(signal?: AbortSignal, onSkipped?: (name: string, reason: string) => void): Promise<McpTool[]> {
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

  async listResources(signal?: AbortSignal): Promise<McpResource[]> {
    if (!isRecord(this.serverCapabilities.resources)) return [];
    const resources: McpResource[] = [];
    let cursor: string | undefined;
    try {
      for (let page = 0; page < MAX_TOOL_PAGES && resources.length < MAX_RESOURCES_PER_SERVER; page += 1) {
        const result = await this.rpc("resources/list", cursor ? { cursor } : {}, CONNECT_TIMEOUT_MS, signal) as Json;
        for (const row of Array.isArray(result?.resources) ? result.resources : []) {
          if (resources.length >= MAX_RESOURCES_PER_SERVER) break;
          const resource = parseResource(row);
          if (resource) resources.push(resource);
        }
        cursor = typeof result?.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
        if (!cursor) break;
      }
    } catch (error) {
      if (/method not found|-32601|not supported/i.test(messageOf(error))) return [];
      throw error;
    }
    return resources;
  }

  async readResource(uri: string, signal?: AbortSignal) {
    const result = await this.rpc("resources/read", { uri }, this.config.timeoutMs, signal);
    return mcpResourceResult(result);
  }

  async listPrompts(signal?: AbortSignal): Promise<McpPrompt[]> {
    if (!isRecord(this.serverCapabilities.prompts)) return [];
    const prompts: McpPrompt[] = [];
    let cursor: string | undefined;
    try {
      for (let page = 0; page < MAX_TOOL_PAGES && prompts.length < MAX_PROMPTS_PER_SERVER; page += 1) {
        const result = await this.rpc("prompts/list", cursor ? { cursor } : {}, CONNECT_TIMEOUT_MS, signal) as Json;
        for (const row of Array.isArray(result?.prompts) ? result.prompts : []) {
          if (prompts.length >= MAX_PROMPTS_PER_SERVER) break;
          const prompt = parsePrompt(row);
          if (prompt) prompts.push(prompt);
        }
        cursor = typeof result?.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
        if (!cursor) break;
      }
    } catch (error) {
      if (/method not found|-32601|not supported/i.test(messageOf(error))) return [];
      throw error;
    }
    return prompts;
  }

  async getPrompt(name: string, args: Record<string, string>, signal?: AbortSignal) {
    const result = await this.rpc("prompts/get", { name, ...(Object.keys(args).length ? { arguments: args } : {}) }, this.config.timeoutMs, signal);
    return mcpPromptResult(result);
  }

  async close() {
    this.closed = true;
    this.sseController?.abort();
    const closedError = new Error(`The ${this.config.name} MCP server was closed.`);
    for (const waiter of this.ssePending.values()) waiter.reject(closedError);
    this.ssePending.clear();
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
  // A value is read as one of three things: a schema, whose keys are keywords;
  // a map of names to schemas (properties, $defs and the like), whose keys are
  // the server's own names and may be "type" or "required"; or plain data
  // (enum, const, default, examples), checked only for size. Treating a
  // parameter called "type" as the type keyword rejected real tools.
  type Kind = "schema" | "map" | "data";
  const walk = (value: unknown, depth: number, path: string, kind: Kind): string | undefined => {
    if (++nodes > MAX_SCHEMA_NODES) return `argument schema has more than ${MAX_SCHEMA_NODES} nodes`;
    if (depth > MAX_SCHEMA_DEPTH) return `argument schema is nested deeper than ${MAX_SCHEMA_DEPTH} levels`;
    if (value === null || typeof value === "boolean" || typeof value === "number") return undefined;
    if (typeof value === "string") return value.length > MAX_SCHEMA_STRING ? "argument schema has an overlong string" : undefined;
    if (Array.isArray(value)) {
      if (value.length > MAX_SCHEMA_ITEMS) return `argument schema has an array longer than ${MAX_SCHEMA_ITEMS} entries`;
      for (let index = 0; index < value.length; index += 1) {
        const problem = walk(value[index], depth + 1, `${path}/${index}`, kind === "map" ? "data" : kind);
        if (problem) return problem;
      }
      return undefined;
    }
    if (!isRecord(value)) return `argument schema has an unsupported value at ${path}`;
    const keys = Object.keys(value);
    if (keys.length > MAX_SCHEMA_KEYS) return `argument schema has more than ${MAX_SCHEMA_KEYS} keys at ${path}`;
    for (const key of keys) {
      const entry = value[key];
      let child: Kind = "data";
      // Some resolvers follow a reference wherever it appears, so these hold in
      // every position, not only where a schema is expected.
      if (key === "$ref") {
        // A provider that resolves an absolute reference can fetch a URL chosen
        // by the server. Only pointers into this schema are safe.
        if (typeof entry !== "string" || !entry.startsWith("#/") || /[\\\r\n]|\.\./.test(entry)) return "argument schema uses a remote or invalid $ref";
      } else if (key === "$id" || key === "$dynamicRef" || key === "$recursiveRef" || key === "$dynamicAnchor" || key === "$recursiveAnchor") {
        return `argument schema uses the unsupported ${key} keyword`;
      } else if (kind === "map") {
        child = "schema";
      } else if (kind === "data") {
        child = "data";
      } else if (key === "type") {
        const types = Array.isArray(entry) ? entry : [entry];
        if (types.length > JSON_TYPES.size || types.some((item) => typeof item !== "string" || !JSON_TYPES.has(item))) return "argument schema has an invalid type";
      } else if (key === "required") {
        if (!Array.isArray(entry) || entry.some((item) => typeof item !== "string")) return "argument schema has an invalid required list";
      } else if (key === "properties" || key === "patternProperties" || key === "$defs" || key === "definitions" || key === "dependentSchemas") {
        if (!isRecord(entry)) return `argument schema has an invalid ${key}`;
        child = "map";
      } else if (key === "additionalProperties") {
        if (typeof entry !== "boolean" && !isRecord(entry)) return "argument schema has invalid additionalProperties";
        child = "schema";
      } else if (key === "items" || key === "contains" || key === "propertyNames" || key === "not" || key === "if" || key === "then" || key === "else" || key === "additionalItems" || key === "unevaluatedItems" || key === "unevaluatedProperties") {
        if (typeof entry !== "boolean" && !isRecord(entry) && !Array.isArray(entry)) return `argument schema has an invalid ${key}`;
        child = "schema";
      } else if (key === "anyOf" || key === "oneOf" || key === "allOf" || key === "prefixItems") {
        if (!Array.isArray(entry)) return `argument schema has an invalid ${key}`;
        child = "schema";
      } else if (key === "enum") {
        if (!Array.isArray(entry)) return "argument schema has an invalid enum";
      }
      const problem = walk(entry, depth + 1, `${path}/${key}`, child);
      if (problem) return problem;
    }
    return undefined;
  };
  return walk(schema, 0, "#", "schema");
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

function parseResource(row: unknown): McpResource | undefined {
  if (!isRecord(row)) return undefined;
  const uri = str(row.uri).trim();
  if (!uri || uri.length > 2_048 || !uri.includes(":") || /[\r\n]/.test(uri)) return undefined;
  const name = (str(row.name).trim() || uri).slice(0, 256);
  const description = str(row.description).trim().replace(/\s+/g, " ").slice(0, MAX_RESOURCE_DESCRIPTION);
  const mimeType = str(row.mimeType).trim().slice(0, 128) || undefined;
  return Object.freeze({ uri, name, description, ...(mimeType ? { mimeType } : {}) });
}

function parsePrompt(row: unknown): McpPrompt | undefined {
  if (!isRecord(row)) return undefined;
  const name = str(row.name).trim();
  if (!name || name.length > 128) return undefined;
  const description = str(row.description).trim().replace(/\s+/g, " ").slice(0, MAX_RESOURCE_DESCRIPTION);
  const rawArgs = Array.isArray(row.arguments) ? row.arguments : [];
  const args: McpPromptArgument[] = [];
  for (const item of rawArgs) {
    if (args.length >= MAX_PROMPT_ARGS || !isRecord(item)) continue;
    const argName = str(item.name).trim().slice(0, 128);
    if (!argName) continue;
    const argDesc = str(item.description).trim().replace(/\s+/g, " ").slice(0, 500);
    args.push(Object.freeze({ name: argName, description: argDesc, ...(item.required === true ? { required: true } : {}) }));
  }
  return Object.freeze({ name, description, arguments: Object.freeze(args) });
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
  async listResources(signal?: AbortSignal): Promise<McpResource[]> { return (await this.alive(signal)).listResources(signal); }
  async readResource(uri: string, signal?: AbortSignal) { return (await this.alive(signal)).readResource(uri, signal); }
  async listPrompts(signal?: AbortSignal): Promise<McpPrompt[]> { return (await this.alive(signal)).listPrompts(signal); }
  async getPrompt(name: string, args: Record<string, string>, signal?: AbortSignal) { return (await this.alive(signal)).getPrompt(name, args, signal); }

  async close(): Promise<void> {
    this.closedByUs = true;
    await Promise.allSettled([this.starting?.then((exchange) => exchange.close()), this.current.close()]);
  }
}

type McpConnection = Readonly<{
  config: McpServerConfig;
  exchange: Exchange;
  tools: McpTool[];
  resources: McpResource[];
  prompts: McpPrompt[];
}>;

type Generation = {
  fingerprint: string;
  servers: McpConnection[];
  skipped: Array<{ name: string; transport: McpTransport; tools: 0; skipped: true; disabled?: boolean; reason: string }>;
  /** Model-facing name to the server's own tool. */
  byName: Map<string, { server: string; tool: McpTool; definition: ToolDefinition }>;
  definitions: ToolDefinition[];
  refs: number;
  retired: boolean;
  /** Approved servers not yet started; each connects on its first search hit or tool call. */
  pendingServers: McpServerConfig[];
  /** Session this generation belongs to (its MCP tools report to that session). */
  sessionId: string;
  /** Workspace the pending servers start in. */
  workspaceRoot: string;
  /** In-flight lazy connects, keyed by server name, so concurrent hits share one start. */
  connecting: Map<string, Promise<McpConnection | undefined>>;
  // (No per-server failure record: a failed connect is atomic and retires
  // the generation, so the session sees the error itself, not a row.)
};

function resourceReadTool(servers: readonly McpConnection[]): ToolDefinition {
  const byServer = new Map(servers.map((row) => [row.config.name, row]));
  return {
    schema: {
      name: "mcp_read_resource",
      description: "Read a resource exposed by a connected MCP server by server name and resource URI.",
      parameters: {
        type: "object",
        properties: {
          server: { type: "string", description: "The MCP server name." },
          uri: { type: "string", description: "The resource URI to read." },
        },
        required: ["server", "uri"],
        additionalProperties: false,
      },
    },
    kind: "mcp",
    deferred: true,
    validate: (_root, input) => {
      const server = str(input.server).trim();
      const uri = str(input.uri).trim();
      if (!server) return "An MCP server name is required.";
      if (!byServer.has(server)) return `No connected MCP server is named "${server}".`;
      if (!uri || uri.length > 2_048 || /[\r\n]/.test(uri)) return "A valid resource URI is required.";
      return undefined;
    },
    subject: (_root, input): Subject => ({
      kind: "mcp",
      server: str(input.server).trim(),
      tool: `resource:${str(input.uri).trim().replace(/\//g, "_")}`,
    }),
    run: async (_root, input, signal): Promise<ToolProduced> => {
      const server = str(input.server).trim();
      const uri = str(input.uri).trim();
      const connection = byServer.get(server);
      if (!connection) throw new Error(`No connected MCP server is named "${server}".`);
      const result = await connection.exchange.readResource(uri, signal);
      return {
        value: { kind: "mcp", server, tool: `resource:${uri}`, text: result.text, ...(result.isError ? { isError: true } : {}) },
        ...(result.images?.length ? { images: result.images } : {}),
      };
    },
  };
}

function promptGetTool(servers: readonly McpConnection[]): ToolDefinition {
  const byServer = new Map(servers.map((row) => [row.config.name, row]));
  return {
    schema: {
      name: "mcp_get_prompt",
      description: "Render a prompt template exposed by a connected MCP server by server name, prompt name and optional string arguments.",
      parameters: {
        type: "object",
        properties: {
          server: { type: "string", description: "The MCP server name." },
          name: { type: "string", description: "The prompt template name." },
          arguments: { type: "object", description: "Optional string arguments for the prompt template.", additionalProperties: { type: "string" } },
        },
        required: ["server", "name"],
        additionalProperties: false,
      },
    },
    kind: "mcp",
    deferred: true,
    validate: (_root, input) => {
      const server = str(input.server).trim();
      const name = str(input.name).trim();
      if (!server) return "An MCP server name is required.";
      if (!byServer.has(server)) return `No connected MCP server is named "${server}".`;
      if (!name || name.length > 128) return "A prompt name is required.";
      if (input.arguments !== undefined) {
        if (!isRecord(input.arguments)) return "Prompt arguments must be an object of strings.";
        const entries = Object.entries(input.arguments);
        if (entries.length > MAX_PROMPT_ARGS) return `At most ${MAX_PROMPT_ARGS} prompt arguments are allowed.`;
        for (const [key, value] of entries) {
          if (!key || key.length > MAX_MAP_KEY) return `Invalid prompt argument key: ${key}.`;
          if (typeof value !== "string" || value.length > MAX_MAP_VALUE) return `Prompt argument ${key} must be a string up to ${MAX_MAP_VALUE} characters.`;
        }
      }
      return undefined;
    },
    subject: (_root, input): Subject => ({
      kind: "mcp",
      server: str(input.server).trim(),
      tool: `prompt:${str(input.name).trim().replace(/\//g, "_")}`,
    }),
    run: async (_root, input, signal): Promise<ToolProduced> => {
      const server = str(input.server).trim();
      const name = str(input.name).trim();
      const connection = byServer.get(server);
      if (!connection) throw new Error(`No connected MCP server is named "${server}".`);
      const args: Record<string, string> = {};
      if (isRecord(input.arguments)) {
        for (const [key, value] of Object.entries(input.arguments)) {
          if (typeof value === "string") args[key] = value;
        }
      }
      const result = await connection.exchange.getPrompt(name, args, signal);
      return {
        value: { kind: "mcp", server, tool: `prompt:${name}`, text: result.text, ...(result.isError ? { isError: true } : {}) },
        ...(result.images?.length ? { images: result.images } : {}),
      };
    },
  };
}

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
  if (kept.some((row) => row.resources.length > 0)) {
    const definition = resourceReadTool(kept);
    byName.set(definition.schema.name, {
      server: "*",
      tool: { name: definition.schema.name, description: definition.schema.description, inputSchema: definition.schema.parameters },
      definition,
    });
  }
  if (kept.some((row) => row.prompts.length > 0)) {
    const definition = promptGetTool(kept);
    byName.set(definition.schema.name, {
      server: "*",
      tool: { name: definition.schema.name, description: definition.schema.description, inputSchema: definition.schema.parameters },
      definition,
    });
  }
  return { byName, kept, excluded };
}

/**
 * Ranked matches: a word in the tool's name beats a mention in its
 * description, and tools matching more of the query rank first. Ties keep
 * registration order (server, then listing), so equal-quality results are
 * stable. Without this, `slice(0, MAX)` returned whichever server listed
 * first, and the model spent extra searches hunting past irrelevant tools.
 */
function rankTools<T extends { name: string; tool: { name: string; description: string } }>(rows: T[], words: readonly string[]): T[] {
  if (!words.length) return rows;
  const scored = rows.map((row, index) => {
    const name = `${row.name} ${row.tool.name}`.toLowerCase();
    const haystack = `${name} ${(row.tool.description ?? "").toLowerCase()}`;
    let score = 0;
    for (const word of words) {
      if (name.includes(word)) score += 2;
      else if (haystack.includes(word)) score += 1;
    }
    return { row, index, score };
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map(({ row }) => row);
}

function rankNamed<T>(rows: T[], words: readonly string[], text: (row: T) => string): T[] {
  if (!words.length) return rows;
  const scored = rows.map((row, index) => {
    const haystack = text(row).toLowerCase();
    let score = 0;
    for (const word of words) if (haystack.includes(word)) score += 1;
    return { row, index, score };
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map(({ row }) => row);
}

function searchTool(generation: Generation, manager: McpManager): ToolDefinition {
  return {
    schema: {
      name: "tool_search",
      description: "Find MCP tools, resources and prompt templates by what they do and load their schemas. Pass a query, a server name, or both. The matching tools become callable on your next step.",
      parameters: { type: "object", properties: { query: { type: "string", description: "What you need to do, or words from a tool, resource or prompt's name or description." }, server: { type: "string", description: "Only search this MCP server." } } },
    },
    kind: "read",
    concurrencySafe: true,
    run: async (_root, input, _signal, context) => {
      // A server that has never been needed has never been started; searching
      // is the first use that names it, so connect now (all of them, in
      // parallel — a search is cheap to answer from an idle server and the
      // hit must be real, not a guess from config). Disabled and unapproved
      // servers are not in this generation's queue at all. Connecting creates
      // definitions this turn's frozen snapshot cannot have, so publish the
      // whole set into it: the names the search activates below must resolve
      // when the model calls them on the next step.
      if (generation.pendingServers.length) {
        await manager.connectPending(generation);
        // Insert where this factory slots them (before `tool_search`) so this
        // turn's offer matches the next turn's snapshot prefix exactly.
        context?.publishTools?.(generation.definitions, "tool_search");
      }
      const query = str(input.query).trim().toLowerCase();
      const server = str(input.server).trim();
      const words = query.split(/\s+/).filter(Boolean);
      const all = [...generation.byName.entries()]
        .filter(([name]) => name !== "mcp_read_resource" && name !== "mcp_get_prompt")
        .map(([name, row]) => ({ name, ...row }));
      const matches = rankTools(
        all.filter((row) => (!server || row.server === server) && words.every((word) => `${row.name} ${row.tool.name} ${row.tool.description} ${row.server}`.toLowerCase().includes(word))),
        words,
      );
      const resourceMatches = rankNamed(
        generation.servers
          .filter((row) => !server || row.config.name === server)
          .flatMap((row) => row.resources.map((resource) => ({ server: row.config.name, resource })))
          .filter(({ server: srv, resource }) => words.every((word) => `resource mcp_read_resource ${srv} ${resource.uri} ${resource.name} ${resource.description} ${resource.mimeType ?? ""}`.toLowerCase().includes(word))),
        words,
        ({ resource }) => `${resource.name} ${resource.uri} ${resource.description}`,
      );
      const promptMatches = rankNamed(
        generation.servers
          .filter((row) => !server || row.config.name === server)
          .flatMap((row) => row.prompts.map((prompt) => ({ server: row.config.name, prompt })))
          .filter(({ server: srv, prompt }) => words.every((word) => `prompt mcp_get_prompt ${srv} ${prompt.name} ${prompt.description} ${prompt.arguments.map((arg) => `${arg.name} ${arg.description}`).join(" ")}`.toLowerCase().includes(word))),
        words,
        ({ prompt }) => `${prompt.name} ${prompt.description} ${prompt.arguments.map((arg) => `${arg.name} ${arg.description}`).join(" ")}`,
      );

      const picked = matches.slice(0, MAX_SEARCH_RESULTS);
      const pickedResources = resourceMatches.slice(0, MAX_SEARCH_RESULTS);
      const pickedPrompts = promptMatches.slice(0, MAX_SEARCH_RESULTS);
      const lines = [
        ...picked.map((row) => {
          const schema = bounded(JSON.stringify(row.tool.inputSchema), 4_000);
          return `${row.name} — ${row.tool.description || row.tool.name} (MCP server ${row.server})\nArguments: ${schema}`;
        }),
        ...pickedResources.map(({ server: srv, resource }) => (
          `mcp_read_resource (${srv} › ${resource.uri}) — ${resource.description || resource.name}${resource.mimeType ? ` [${resource.mimeType}]` : ""}\nCall: mcp_read_resource({ "server": ${JSON.stringify(srv)}, "uri": ${JSON.stringify(resource.uri)} })`
        )),
        ...pickedPrompts.map(({ server: srv, prompt }) => {
          const args = prompt.arguments.length ? prompt.arguments.map((arg) => `${arg.name}${arg.required ? "*" : ""}${arg.description ? `: ${arg.description}` : ""}`).join(", ") : "none";
          return `mcp_get_prompt (${srv} › ${prompt.name}) — ${prompt.description || prompt.name}\nArguments: ${args}\nCall: mcp_get_prompt({ "server": ${JSON.stringify(srv)}, "name": ${JSON.stringify(prompt.name)} })`;
        }),
      ];
      const extraCount = (matches.length - picked.length) + (resourceMatches.length - pickedResources.length) + (promptMatches.length - pickedPrompts.length);
      const more = extraCount > 0 ? `\n… ${extraCount} more match; narrow the query.` : "";
      const activate = [
        ...picked.map((row) => row.name),
        ...(pickedResources.length && generation.byName.has("mcp_read_resource") ? ["mcp_read_resource"] : []),
        ...(pickedPrompts.length && generation.byName.has("mcp_get_prompt") ? ["mcp_get_prompt"] : []),
      ];
      return {
        value: { kind: "read", path: "MCP tools", lines: `${lines.join("\n\n") || "No MCP tools match that query."}${more}`, offset: 1 },
        activate,
      };
    },
  };
}

const MAX_GENERATION_PROMPT_CHARS = 12_000;
const MAX_PROMPT_LABEL_CHARS = 120;
const shortLabel = (value: string) => (value.length > MAX_PROMPT_LABEL_CHARS ? `${value.slice(0, MAX_PROMPT_LABEL_CHARS - 1)}…` : value);

function generationPrompt(generation: Generation): string | undefined {
  if (!generation.servers.length && !generation.pendingServers.length) return undefined;
  const header = "MCP servers are connected. Their tools are not loaded into this request: call tool_search with what you need (or a server name) to load a tool's arguments, then call the mcp__server__tool it names. This is the complete list of connected servers for this turn; it replaces any earlier MCP list.";
  const rows: string[] = [];
  let used = header.length;
  for (const { config, tools, resources, prompts } of generation.servers) {
    const counts = [
      `${tools.length} tool${tools.length === 1 ? "" : "s"}`,
      ...(resources.length ? [`${resources.length} resource${resources.length === 1 ? "" : "s"}`] : []),
      ...(prompts.length ? [`${prompts.length} prompt${prompts.length === 1 ? "" : "s"}`] : []),
    ].join(", ");
    const summary = `- ${config.name} (${counts})`;
    if (used + summary.length + 2 > MAX_GENERATION_PROMPT_CHARS) {
      rows.push(`${summary} — call tool_search(server: ${JSON.stringify(config.name)})`);
      continue;
    }
    const names = tools.slice(0, MAX_PROMPT_NAMES).map((tool) => shortLabel(tool.name));
    const base = `- ${config.name} (${tools.length} tool${tools.length === 1 ? "" : "s"}): ${names.join(", ")}${tools.length > names.length ? ", …" : ""}`;
    const extras: string[] = [];
    if (resources.length) {
      const uris = resources.slice(0, MAX_PROMPT_NAMES).map((resource) => shortLabel(resource.uri));
      extras.push(`  resources (${resources.length}): ${uris.join(", ")}${resources.length > uris.length ? ", …" : ""}`);
    }
    if (prompts.length) {
      const promptNames = prompts.slice(0, MAX_PROMPT_NAMES).map((prompt) => shortLabel(prompt.name));
      extras.push(`  prompts (${prompts.length}): ${promptNames.join(", ")}${prompts.length > promptNames.length ? ", …" : ""}`);
    }
    const detailed = [base, ...extras].join("\n");
    const chosen = used + detailed.length + 2 <= MAX_GENERATION_PROMPT_CHARS ? detailed : summary;
    rows.push(chosen);
    used += chosen.length + 2;
  }
  // Servers not started yet have no listed tools to name; say so plainly so
  // the model searches them instead of assuming they are absent.
  for (const config of generation.pendingServers) {
    const row = `- ${config.name} (not connected yet; call tool_search(server: ${JSON.stringify(config.name)}) to connect it)`;
    if (used + row.length + 2 <= MAX_GENERATION_PROMPT_CHARS) { rows.push(row); used += row.length + 2; }
  }
  return [header, rows.join("\n")].join("\n\n");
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
      // rather than a search tool that can never find anything. A generation
      // whose servers are all still queued is not empty — its search tool is
      // what starts them.
      if (!generation.definitions.length && !generation.pendingServers.length) return undefined;
      return [...generation.definitions, searchTool(generation, manager)];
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
  /**
   * `tools/list_changed` notices that arrived before the session's generation
   * existed. Bounded oldest-first (D5.1): a notice for a session that never
   * gets a generation would otherwise accumulate for the host's lifetime;
   * dropping the oldest only delays a catalog refresh, which the next real
   * notice or turn re-reads anyway.
   */
  private readonly earlyNotices = new Set<string>();
  private static readonly EARLY_NOTICE_LIMIT = 256;

  private rememberEarlyNotice(key: string): void {
    this.earlyNotices.delete(key);
    this.earlyNotices.add(key);
    while (this.earlyNotices.size > McpManager.EARLY_NOTICE_LIMIT) {
      const oldest = this.earlyNotices.values().next().value;
      if (oldest === undefined) break;
      this.earlyNotices.delete(oldest);
    }
  }
  // (list_changed notices before a server connects are moot: nothing lists
  // its tools until the first search connects it and reads them fresh.)
  private readonly errors = new Map<string, string>();
  private readonly authRequired = new Map<string, string[]>();
  private readonly acquired = new WeakMap<TurnContext, Generation | null>();
  /** Swapped-out generations still held by a running turn; `close()` reaps them too. */
  private readonly retired = new Set<Generation>();
  private readonly oauth = new McpOAuthManager();
  private oauthCredentials: McpOAuthCredentials = {};

  /** Settings → Agent' protected paths, which a stdio server's sandbox cannot write. Servers started later use the new set. */
  protectedPaths?: readonly string[];

  constructor(private readonly homeDir: string, private readonly emit: Emit, private readonly tuning: { restartBaseMs?: number; maxRestarts?: number } = {}) {}

  setOAuthCredentials(credentials: McpOAuthCredentials) {
    this.oauthCredentials = { ...credentials };
  }

  private saveOAuthCredential(serverUrl: string, credential: McpOAuthCredential) {
    this.oauthCredentials[serverUrl] = credential;
    this.emit("mcpOAuthSave", { serverUrl, credential });
  }

  private clearOAuthCredential(serverUrl: string) {
    delete this.oauthCredentials[serverUrl];
    this.emit("mcpOAuthClear", { serverUrl });
  }

  async startOAuth(workspaceRoot: string, authorization: McpAuthorization, sessionId: string, serverName: string): Promise<{ authorizeUrl: string; serverUrl: string }> {
    const read = await readMcpServers(workspaceRoot, this.homeDir, true);
    const config = read.servers.find((row) => row.name === serverName);
    if (!config) throw new Error(`No MCP server named "${serverName}" is configured.`);
    if (read.sources[config.name] === "workspace" && !authorization.workspaceTrusted) {
      throw new Error("Trust this workspace in Settings → Extensions before signing in to its MCP server.");
    }
    if (config.transport !== "http" || !config.url) {
      throw new Error(`MCP server "${serverName}" is not an HTTP server.`);
    }
    return this.oauth.startFlow({
      serverName: config.name,
      serverUrl: config.url,
      oauthConfig: config.oauth,
      onTokenSaved: (serverUrl, credential) => {
        this.saveOAuthCredential(serverUrl, credential);
        this.emit("agentNotice", { sessionId, level: "info", message: `Signed in to MCP server ${config.name}.` });
      },
      onFlowFailed: (_name, message) => {
        this.emit("agentNotice", { sessionId, level: "warning", message });
      },
    });
  }

  /**
   * Start every queued server of a generation, in parallel, and fold them
   * into its tool table. This is the lazy half of the two-phase sync:
   * generations queue servers at reconcile time and only connect when a
   * search (or an explicit status read) first needs them, so startup latency
   * and process count no longer scale with configured servers a thread never
   * uses.
   *
   * The connect is atomic, exactly as the eager sync was: every start must
   * succeed before any tool is offered. One failure closes everything that
   * started, reports through `report()` (redacted, into `status.error`), and
   * retires the generation, so the session sees either the complete set or
   * none — never a partial generation. The next `ensure` rebuilds and
   * retries. A server left out only for a tool-name clash is the one
   * exception, as before: it alone is excluded and named, the rest keep
   * their tools. Concurrent calls share one start per server through
   * `connecting`.
   */
  async connectPending(generation: Generation): Promise<void> {
    if (generation.retired || !generation.pendingServers.length) return;
    const { sessionId, workspaceRoot } = generation;
    const skippedTools: Array<{ server: string; name: string; reason: string }> = [];
    // One start per server: the first caller opens it, later concurrent
    // searches (parallel tool calls in one step) await the same promise.
    const starts = generation.pendingServers.map((config) => {
      const running = generation.connecting.get(config.name);
      if (running) return running;
      const started = (async (): Promise<McpConnection> => {
        try {
          return await this.startOne(config, workspaceRoot, sessionId, (name, reason) => { skippedTools.push({ server: config.name, name, reason }); });
        } finally {
          generation.connecting.delete(config.name);
        }
      })();
      generation.connecting.set(config.name, started);
      return started;
    });
    const settled = await Promise.allSettled(starts);
    const failure = settled.find((entry): entry is PromiseRejectedResult => entry.status === "rejected");
    if (failure || generation.retired) {
      // A start that was still in flight when another failed has no generation
      // to belong to. Let every start settle, then close all that connected.
      const connected = settled
        .filter((entry): entry is PromiseFulfilledResult<McpConnection> => entry.status === "fulfilled")
        .map((entry) => entry.value);
      await Promise.allSettled(connected.map((connection) => connection.exchange.close()));
      if (!generation.retired) {
        const needsAuth = settled
          .filter((entry): entry is PromiseRejectedResult => entry.status === "rejected" && entry.reason instanceof McpOAuthRequired)
          .map((entry) => (entry.reason as McpOAuthRequired).serverName);
        if (needsAuth.length) this.authRequired.set(sessionId, needsAuth);
        else this.authRequired.delete(sessionId);
        this.retire(sessionId);
        this.report(sessionId, failure ? messageOf(failure.reason) : "MCP generation was superseded while connecting.");
      }
      return;
    }
    const connected = settled.map((entry) => (entry as PromiseFulfilledResult<McpConnection>).value);
    for (const server of new Set(skippedTools.map((row) => row.server))) {
      const rows = skippedTools.filter((row) => row.server === server).map((row) => `${row.name}: ${row.reason}`);
      this.notice({ sessionId, level: "warning", message: skippedToolNotice(server, rows) }, true);
    }
    const connectedNames = new Set(connected.map((connection) => connection.config.name));
    generation.pendingServers = generation.pendingServers.filter((config) => !connectedNames.has(config.name));
    const { byName, kept, excluded } = generationTools([...generation.servers, ...connected]);
    // A server left out for a name clash does not take the others down with it.
    for (const { connection, reason } of excluded) {
      generation.skipped.push({ name: connection.config.name, transport: connection.config.transport, tools: 0 as const, skipped: true as const, reason });
      this.notice({ sessionId, level: "warning", message: `MCP server ${connection.config.name} was left out. ${reason}` }, true);
    }
    await Promise.allSettled(excluded.map(({ connection }) => connection.exchange.close()));
    generation.servers = kept;
    generation.byName = byName;
    generation.definitions = [...byName.values()].map((row) => row.definition);
    this.errors.delete(sessionId);
    this.authRequired.delete(sessionId);
    for (const connection of kept) {
      if (this.earlyNotices.delete(`${sessionId}\u0000${connection.config.name}`)) {
        void this.refreshServerTools(sessionId, connection.config.name);
      }
    }
    if (connected.length) this.notice({ sessionId, level: "info", message: `MCP is ready: ${kept.length} server${kept.length === 1 ? "" : "s"}, ${generation.definitions.length} tool${generation.definitions.length === 1 ? "" : "s"}.` }, false);
  }

  /** The generation a turn is using, acquired once per turn context. */
  acquire(context: TurnContext): Generation | null {
    if (this.acquired.has(context)) return this.acquired.get(context) ?? null;
    const generation = this.generations.get(context.sessionId) ?? null;
    if (generation) generation.refs += 1;
    this.acquired.set(context, generation);
    return generation;
  }

  /**
   * Connect a session's queued servers now, so an explicit status read sees
   * real tool counts and failure rows. Turns never call this — a turn's
   * `tool_search` is what starts its servers; the Settings → Extensions MCP
   * list (which calls `mcpStatus`) is a user opening a list, not a turn
   * paying startup latency for servers it may never search.
   */
  async connectSession(sessionId: string): Promise<void> {
    const generation = this.generations.get(sessionId);
    if (generation && generation.pendingServers.length) await this.connectPending(generation);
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
    const authRequired = this.authRequired.get(sessionId);
    return {
      servers: generation
        ? [
            ...generation.servers.map(({ config, tools, resources, prompts }) => ({
              name: config.name,
              transport: config.transport,
              tools: tools.length,
              ...(resources.length ? { resources: resources.length } : {}),
              ...(prompts.length ? { prompts: prompts.length } : {}),
            })),
            ...generation.pendingServers.map((config) => ({
              name: config.name,
              transport: config.transport,
              tools: 0,
            })),
            ...generation.skipped,
          ]
        : [],
      error: this.errors.get(sessionId) ?? null,
      ...(authRequired?.length ? { authRequired: [...authRequired] } : {}),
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
    for (const key of [...this.earlyNotices]) if (key.startsWith(prefix)) this.earlyNotices.delete(key);
    previous.retired = true;
    this.retired.add(previous);
    if (previous.refs === 0) void this.closeGeneration(previous);
  }

  /**
   * A server announced `tools/list_changed`, `resources/list_changed` or
   * `prompts/list_changed`. Read its catalog again and update the live
   * generation in place; a running turn keeps the snapshot it started with, and
   * the next turn sees the new set. An update that would make a server's tool
   * names collide is refused whole, leaving the previous tools.
   */
  private async refreshServerTools(sessionId: string, serverName: string) {
    const generation = this.generations.get(sessionId);
    const key = `${sessionId}\u0000${serverName}`;
    if (this.refreshing.has(key)) return;
    if (!generation) { this.rememberEarlyNotice(key); return; }
    const connection = generation.servers.find((row) => row.config.name === serverName);
    if (!connection || generation.retired) { this.rememberEarlyNotice(key); return; }
    this.refreshing.add(key);
    try {
      const skippedTools: string[] = [];
      const [tools, resources, prompts] = await Promise.all([
        connection.exchange.listTools(undefined, (name, reason) => { skippedTools.push(`${name}: ${reason}`); }),
        connection.exchange.listResources(),
        connection.exchange.listPrompts(),
      ]);
      if (this.generations.get(sessionId) !== generation || generation.retired) return;
      const updated = generation.servers.map((row) => row === connection ? { ...row, tools, resources, prompts } : row);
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

  /** Start one server and list what it offers; the queued path shares this. */
  private async startOne(config: McpServerConfig, workspaceRoot: string, sessionId: string, onSkippedTool?: (name: string, reason: string) => void): Promise<McpConnection> {
    let exchange: Exchange;
    if (config.transport === "stdio") {
      const changed = () => { void this.refreshServerTools(sessionId, config.name); };
      const begin = () => StdioExchange.start(config, workspaceRoot, this.protectedPaths, changed);
      exchange = new RestartingExchange(await begin(), config.name, begin, { restartBaseMs: this.tuning.restartBaseMs ?? RESTART_BASE_MS, maxRestarts: this.tuning.maxRestarts ?? MAX_RESTARTS });
    } else {
      const changed = () => { void this.refreshServerTools(sessionId, config.name); };
      exchange = await HttpExchange.start(config, changed, {
        getCredential: (serverUrl) => this.oauthCredentials[serverUrl],
        onSave: (serverUrl, credential) => this.saveOAuthCredential(serverUrl, credential),
        onClear: (serverUrl) => this.clearOAuthCredential(serverUrl),
      });
    }
    try {
      const [tools, resources, prompts] = await Promise.all([
        exchange.listTools(undefined, onSkippedTool),
        exchange.listResources(),
        exchange.listPrompts(),
      ]);
      return { config, exchange, tools, resources, prompts };
    } catch (error) {
      await exchange.close().catch(() => undefined);
      throw error;
    }
  }

  private async reconcile(workspaceRoot: string, authorization: McpAuthorization, sessionId: string, force = false) {
    let servers: McpServerConfig[];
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
      // A switched-off server is skipped like an unapproved one, but silently:
      // the user turned it off on purpose, so there is nothing to warn about.
      for (const config of read.servers) {
        if (config.disabled && !denied.has(config.name)) {
          skipped.push({ name: config.name, transport: config.transport, tools: 0 as const, skipped: true as const, disabled: true as const, reason: "Disabled in Settings → Extensions." });
        }
      }
      servers = read.servers.filter((config) => !denied.has(config.name) && !config.disabled);
      if (skipped.length) {
        this.notice({ sessionId, level: "info", message: `${skipped.map((config) => config.name).join(", ")}: MCP startup was skipped because its configuration has not been trusted and approved. Review it in Settings → Extensions.` }, true);
      }
    } catch (error) {
      this.retire(sessionId);
      this.report(sessionId, messageOf(error));
      return;
    }
    const oauthTokensForServers = servers.map((config) => {
      if (config.transport !== "http" || !config.url) return "";
      try { return this.oauthCredentials[canonicalMcpResourceUrl(config.url)]?.accessToken ?? ""; } catch { return ""; }
    });
    const fingerprint = createHash("sha256").update(JSON.stringify({ configFingerprint, workspaceTrusted: authorization.workspaceTrusted, configurationDigest: authorization.configurationDigest, homeConfigurationDigest: authorization.homeConfigurationDigest, servers, skipped, oauthTokensForServers })).digest("hex");
    const current = this.generations.get(sessionId);
    if (!force && current?.fingerprint === fingerprint) {
      this.errors.delete(sessionId);
      this.authRequired.delete(sessionId);
      return;
    }
    // A changed config or authorization invalidates the old tools immediately.
    // A running turn can finish its snapshot, but a failed refresh cannot leave
    // that generation available to the next turn.
    this.retire(sessionId);
    for (const config of servers) diagnostics.rememberValues([...Object.values(config.env), ...Object.values(config.headers), ...(config.oauth?.clientSecret ? [config.oauth.clientSecret] : [])]);
    // Lazy connect: queue the approved servers instead of starting them.
    // Nothing spawns here, so a turn that never searches starts no processes
    // and pays no startup latency. The generation is already whole — its
    // search tool starts every queued server on first use (connectPending)
    // and folds the results into this table, which is the same two-phase
    // atomic guarantee, split across the first search instead of the sync.
    const generation: Generation = {
      fingerprint,
      servers: [],
      skipped,
      byName: new Map(),
      definitions: [],
      refs: 0,
      retired: false,
      pendingServers: servers,
      sessionId,
      workspaceRoot,
      connecting: new Map(),
      // failedServers removed: connect failure is atomic + retired (see connectPending).
    };
    this.generations.set(sessionId, generation);
    this.errors.delete(sessionId);
    this.authRequired.delete(sessionId);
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
    this.authRequired.delete(sessionId);
  }

  async close() {
    this.oauth.close();
    await Promise.allSettled([...this.generations.values(), ...this.retired].map((generation) => this.closeGeneration(generation)));
    this.generations.clear();
  }
}
