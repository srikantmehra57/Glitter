import { closeSync, openSync, readSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Custom delegation profiles (D4.17): Claude Code-format agent definitions in
 * `<workspace>/.claude/agents/*.md` — frontmatter (`name`, `description`,
 * `tools`, `model`) plus a body that becomes the child's system-side prompt.
 * A definition can only narrow the parent's tools; the host intersects its
 * tool list with the parent profile before stamping the child. Workspace
 * definitions load only for a trusted folder, exactly like project skills: an
 * untrusted workspace's definitions are never even listed. Agents imported
 * from an installed plugin live under `~/.glitter/agents/<plugin>/` and are
 * user-level, like user skills.
 */

export type AgentDefinition = {
  name: string;
  description: string;
  /** Tool names as written in the definition (unvalidated; the host intersects). */
  tools: string[] | null;
  model?: string;
  /** The prompt body, bounded. */
  prompt: string;
  source: string;
};

const MAX_AGENTS = 32;
const MAX_FILE_BYTES = 32 * 1024;
const MAX_PROMPT_CHARS = 16_000;
const MAX_CATALOG_CHARS = 4_000;
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

function realDirectory(path: string): string | undefined {
  try { return realpathSync(path); } catch { return undefined; }
}

function readBounded(path: string): string | undefined {
  let fd: number | undefined;
  try {
    const info = statSync(path);
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return undefined;
    fd = openSync(path, "r");
    const buffer = Buffer.alloc(Math.min(info.size, MAX_FILE_BYTES));
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    return buffer.subarray(0, read).toString("utf8");
  } catch { return undefined; }
  finally { if (fd !== undefined) closeSync(fd); }
}

/** Minimal frontmatter: `key: value` scalars and inline `[a, b]` or `a, b` lists. */
function parseFrontmatter(text: string): { fields: Map<string, string>; body: string } | undefined {
  if (!text.startsWith("---")) return undefined;
  const end = text.indexOf("\n---", 3);
  if (end === -1) return undefined;
  const block = text.slice(3, end);
  const bodyStart = text.indexOf("\n", end + 1);
  const body = bodyStart === -1 ? "" : text.slice(bodyStart + 1);
  const fields = new Map<string, string>();
  for (const line of block.split("\n")) {
    const match = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line.trim());
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    fields.set(match[1].toLowerCase(), value);
  }
  return { fields, body };
}

function parseTools(raw: string | undefined): string[] | null {
  if (raw === undefined) return null;
  const inner = raw.trim().replace(/^\[|\]$/g, "");
  const tools = inner.split(/[,\s]+/).map((part) => part.trim()).filter(Boolean);
  return tools.length ? tools : null;
}

function parseDefinition(text: string, source: string, fallbackName: string): AgentDefinition | undefined {
  const parsed = parseFrontmatter(text);
  if (!parsed) return undefined;
  const name = (parsed.fields.get("name") ?? fallbackName).trim();
  if (!NAME.test(name) || name.length > 64) return undefined;
  const description = (parsed.fields.get("description") ?? "").trim().slice(0, 300);
  const prompt = parsed.body.trim().slice(0, MAX_PROMPT_CHARS);
  if (!prompt) return undefined;
  const model = parsed.fields.get("model")?.trim() || undefined;
  return { name, description, tools: parseTools(parsed.fields.get("tools")), ...(model ? { model } : {}), prompt, source };
}

function scanFolder(base: string | undefined, label: string, found: Map<string, AgentDefinition>): void {
  if (!base) return;
  let entries: string[];
  try { entries = readdirSync(base).sort((a, b) => a.localeCompare(b)); } catch { return; }
  for (const entry of entries) {
    if (found.size >= MAX_AGENTS) return;
    if (!entry.toLowerCase().endsWith(".md")) continue;
    const file = realDirectory(join(base, entry));
    if (!file) continue;
    const text = readBounded(file);
    if (!text) continue;
    const definition = parseDefinition(text, `${label}/${entry}`, entry.replace(/\.md$/i, ""));
    if (!definition) continue;
    const key = definition.name.toLowerCase();
    if (!found.has(key)) found.set(key, definition);
  }
}

/** Folder that holds agents installed from plugins, one subfolder per plugin. */
export const PLUGIN_AGENTS_DIR = [".glitter", "agents"] as const;

/**
 * Custom agent definitions, in name order. A workspace's own
 * `.claude/agents/*.md` load only when the folder is trusted; an untrusted
 * workspace's folder is never read. Agents installed from plugins
 * (`~/.glitter/agents/<plugin>/*.md`, written by the native importer only
 * after the user installs and enables the plugin) are user-level and load in
 * any workspace. On a name clash the workspace definition wins, then plugins
 * in folder order. Every definition still only narrows its parent's tools.
 */
export function discoverAgents(workspaceRoot: string, workspaceTrusted: boolean, homeDir?: string): AgentDefinition[] {
  const found = new Map<string, AgentDefinition>();
  if (workspaceTrusted) scanFolder(realDirectory(join(workspaceRoot, ".claude", "agents")), ".claude/agents", found);
  if (homeDir) {
    const pluginsBase = realDirectory(join(homeDir, ...PLUGIN_AGENTS_DIR));
    let plugins: string[] = [];
    if (pluginsBase) {
      try { plugins = readdirSync(pluginsBase).filter((name) => NAME.test(name)).sort((a, b) => a.localeCompare(b)); } catch { plugins = []; }
    }
    for (const plugin of plugins) {
      if (found.size >= MAX_AGENTS) break;
      const folder = realDirectory(join(pluginsBase!, plugin));
      if (!folder || !folder.startsWith(pluginsBase! + "/")) continue;
      try { if (!statSync(folder).isDirectory()) continue; } catch { continue; }
      scanFolder(folder, `plugin:${plugin}`, found);
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** One bounded catalog line per definition for the task tool's description. */
export function agentCatalog(definitions: readonly AgentDefinition[]): string {
  if (!definitions.length) return "";
  const lines = ["Custom agents available via the profile parameter:"];
  let used = lines[0].length;
  for (const definition of definitions) {
    const line = `- ${definition.name}: ${definition.description || definition.prompt.slice(0, 120)}`;
    if (used + line.length + 1 > MAX_CATALOG_CHARS) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join("\n");
}
