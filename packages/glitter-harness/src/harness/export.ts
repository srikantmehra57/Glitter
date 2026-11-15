import { decodeDiagnosticText, diagnostics, REDACTED } from "../redaction.js";
import type { McpServerConfig } from "./mcp.js";
import type { ProviderCredentials } from "./providers.js";

/** Keep the JSON bridge frame well below its 64 MiB limit even after escaping. */
export const EXPORT_MARKDOWN_LIMIT = 8 * 1024 * 1024;
/** Bound both the file projection and its model-history/image records. */
export const EXPORT_LOG_LIMIT = 64 * 1024 * 1024;
const EXPORT_MESSAGE_LINES = 100_000;

/** Include both effective and overridden home MCP values, without exposing them to the renderer. */
export function exportSecretValues(credentials: ProviderCredentials, servers: readonly McpServerConfig[]): string[] {
  const values = new Set<string>();
  const add = (value: string | undefined) => { if (value) values.add(value); };
  const urlValues = (value: string | undefined) => {
    if (!value) return;
    try {
      const url = new URL(value);
      for (const part of [url.username, url.password, url.hash.slice(1), ...url.searchParams.values()]) {
        if (!part) continue;
        add(part);
        try { add(decodeURIComponent(part)); } catch { add(part); }
      }
    } catch { /* The provider's address is not a usable URL. */ }
  };
  for (const credential of Object.values(credentials)) { add(credential.key); urlValues(credential.baseUrl); }
  for (const server of servers) {
    for (const value of [...Object.values(server.env), ...Object.values(server.headers)]) add(value);
    for (const arg of server.args) {
      add(arg);
      const equals = arg.indexOf("=");
      if (equals >= 0) add(arg.slice(equals + 1));
    }
    urlValues(server.url);
  }
  if (values.size > 512) throw new Error("There are too many configured values to redact this export safely.");
  return [...values];
}

/** Redact a copy, never the canonical transcript. Known values are checked even when very short. */
function redactedText(value: string, secrets: readonly string[], state = { privateKey: false }): string {
  if (Buffer.byteLength(value) > EXPORT_MARKDOWN_LIMIT) throw new Error("This thread is too large to export as Markdown (over 8 MiB in one message).");
  let lines = 1;
  for (let at = value.indexOf("\n"); at >= 0; at = value.indexOf("\n", at + 1)) {
    if (++lines > EXPORT_MESSAGE_LINES) throw new Error("This message has too many lines to export.");
  }
  const decoded = decodeDiagnosticText(value);
  const twice = decoded.includes("%") ? decodeDiagnosticText(decoded) : decoded;
  const containsKnown = secrets.some((secret) => secret && (value.includes(secret) || decoded.includes(secret) || twice.includes(secret)));
  const result = value.split("\n").map((line) => {
    const begins = /-----BEGIN[ A-Z]*PRIVATE KEY-----/.test(line);
    const ends = /-----END[ A-Z]*PRIVATE KEY-----/.test(line);
    if (begins) state.privateKey = true;
    if (state.privateKey) {
      if (ends) state.privateKey = false;
      return REDACTED;
    }
    return diagnostics.text(line);
  }).join("\n");
  return containsKnown ? REDACTED : result;
}

/** A bounded message-only projection; hidden child sessions and raw model history never enter it. */
export function renderThreadMarkdown(title: string | null, items: readonly Record<string, unknown>[], secrets: readonly string[]): string {
  const heading = redactedText(title?.trim() || "Thread", secrets).replace(/[\r\n]+/g, " ");
  const parts = [`# ${heading}\n\n`, "> This export contains saved messages only. Tools, reasoning, attachments and delegated conversations are omitted. Redaction is best effort; review the file before sharing.\n\n"];
  let bytes = Buffer.byteLength(parts.join(""));
  if (bytes > EXPORT_MARKDOWN_LIMIT) throw new Error("This thread is too large to export as Markdown (over 8 MiB).");
  const state = { privateKey: false };
  for (const item of items) {
    if ((item.kind !== "userMessage" && item.kind !== "agentMessage") || typeof item.text !== "string" || !item.text) continue;
    const role = item.kind === "userMessage" ? "You" : "Assistant";
    const incomplete = typeof item.status === "string" && item.status !== "completed" ? " (incomplete)" : "";
    // Quote the message so its own Markdown headings cannot impersonate a role.
    const content = redactedText(item.text, secrets, state).split("\n").map((line) => line ? `> ${line}` : ">").join("\n");
    const part = `## ${role}${incomplete}\n\n${content}\n\n`;
    bytes += Buffer.byteLength(part);
    if (bytes > EXPORT_MARKDOWN_LIMIT) throw new Error("This thread is too large to export as Markdown (over 8 MiB).");
    parts.push(part);
  }
  return parts.join("");
}
