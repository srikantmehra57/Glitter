import { closeSync, openSync, readSync, readdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import type { Extension, TurnContext } from "./registry.js";
import type { ToolDefinition } from "./tools.js";

/**
 * Skills for the harness: a folder holding a `SKILL.md` whose frontmatter has
 * a `name` and a `description`. Progressive disclosure, as in the four
 * reviewed harnesses: a turn's system prompt carries only names and
 * descriptions, the `skill` tool loads a body when the model needs it, and the
 * same tool reads the other files in that skill's folder. The catalog is
 * rebuilt for every turn and replaces the previous one; it is never appended.
 *
 * Discovery is synchronous and bounded: it runs inside the turn snapshot, which
 * must not await, and it reads at most a small prefix of each `SKILL.md`.
 */

export type SkillScope = "project" | "user";
export type Skill = Readonly<{ name: string; description: string; scope: SkillScope; folder: string; label: string; disabled?: boolean }>;

/** Nearest first: on a duplicate name the earlier root wins. */
const ROOTS: Array<{ path: string[]; scope: SkillScope }> = [
  { path: [".glitter", "skills"], scope: "project" },
  { path: [".agents", "skills"], scope: "project" },
  { path: [".glitter", "skills"], scope: "user" },
  { path: [".agents", "skills"], scope: "user" },
];

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_SKILLS = 200;
const HEAD_BYTES = 16 * 1024;
const DESCRIPTION_CHARS = 1024;
const CATALOG_DESCRIPTION_CHARS = 220;
/** Hard bound on one turn's catalog text; past it, later skills degrade to names only. */
export const CATALOG_MAX_CHARS = 6_000;
const CONTENT_CHARS = 100_000;
const ICON_BYTES = 256 * 1024;
/** Where a skill keeps its own logo when `agents/openai.yaml` names none. */
const ICON_FILES = ["assets/icon.png", "assets/logo.png", "assets/icon.svg", "assets/logo.svg", "icon.png", "logo.png"];

/**
 * A disabled skill stays installed but is never offered: a marker file in its
 * folder, written by the Extensions toggle, so a catalog reinstall (which
 * rewrites SKILL.md, not our marker) does not silently re-enable it and a
 * frontmatter edit is never needed to switch it off.
 */
export const SKILL_DISABLED_MARKER = ".glitter-disabled";

function isSkillDisabled(folder: string): boolean {
  try { statSync(join(folder, SKILL_DISABLED_MARKER)); return true; } catch { return false; }
}

/** Write or remove a skill's disabled marker. `folder` must be a discovered skill's folder. */
export function setSkillDisabled(folder: string, disabled: boolean): void {
  const marker = join(folder, SKILL_DISABLED_MARKER);
  if (disabled) writeFileSync(marker, "");
  else {
    try { unlinkSync(marker); } catch { /* already enabled */ }
  }
}

/** Enabled skills only: the prompt, the `skill` tool and `/name` all share this. */
export function enabledSkills(skills: readonly Skill[]): Skill[] {
  return skills.filter((skill) => !skill.disabled);
}

class SkillError extends Error {
  constructor(message: string, readonly code?: string) { super(message); }
}

function inside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function realDirectory(path: string): string | null {
  try { return statSync(path).isDirectory() ? realpathSync(path) : null; } catch { return null; }
}

/** The first bytes of a file, enough for its frontmatter. */
function head(path: string): string {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const read = readSync(fd, buffer, 0, HEAD_BYTES, 0);
    return buffer.subarray(0, read).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

const unquote = (value: string) => {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && ((trimmed.startsWith("\"") && trimmed.endsWith("\"")) || (trimmed.startsWith("'") && trimmed.endsWith("'")))) return trimmed.slice(1, -1);
  return trimmed;
};

/**
 * The `key: value` pairs between the opening and closing `---`, and where the
 * body starts. Folded (`>`) and literal (`|`) block values are joined from
 * their indented lines. Anything else YAML allows is not needed here.
 */
export function parseFrontmatter(text: string): { fields: Record<string, string>; bodyStart: number } | null {
  const source = text.replace(/^﻿/, "");
  const offset = text.length - source.length;
  const opening = /^---[ \t]*\r?\n/.exec(source);
  if (!opening) return null;
  const closing = /\r?\n---[ \t]*(?:\r?\n|$)/.exec(source.slice(opening[0].length));
  if (!closing) return null;
  const lines = source.slice(opening[0].length, opening[0].length + closing.index).split(/\r?\n/);
  const fields: Record<string, string> = {};
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^([A-Za-z_][A-Za-z0-9_-]*):(.*)$/.exec(lines[index]);
    if (!match) continue;
    const [, key, raw] = match;
    const block = /^\s*([>|])[-+]?\s*$/.exec(raw);
    if (block) {
      const parts: string[] = [];
      while (index + 1 < lines.length && (/^\s+\S/.test(lines[index + 1]) || lines[index + 1].trim() === "")) parts.push(lines[(index += 1)].trim());
      fields[key] = (block[1] === ">" ? parts.join(" ").replace(/\s+/g, " ") : parts.join("\n")).trim();
    } else {
      fields[key] = unquote(raw);
    }
  }
  return { fields, bodyStart: offset + opening[0].length + closing.index + closing[0].length };
}

/** How a folder is named to the user and the model: workspace-relative, or under `~`. */
function labelFor(folder: string, workspace: string, home: string): string {
  if (inside(workspace, folder)) return relative(workspace, folder).split(sep).join("/");
  if (inside(home, folder)) return `~/${relative(home, folder).split(sep).join("/")}`;
  return folder;
}

/**
 * One resolved root's skills plus the fingerprint of everything discovery
 * read to produce them: the root directory's mtime/size, its entry list, and
 * each candidate `SKILL.md`'s mtime/size. Any install, edit or removal moves
 * one of those, so a matching fingerprint means the cached list is exact and
 * no `SKILL.md` needs opening.
 */
export type SkillRootCache = {
  fingerprint: string;
  skills: readonly Skill[];
  /** Per-folder `SKILL.md` mtime:size, for reusing a parsed skill across a rescan. */
  fileFingerprints: ReadonlyMap<string, string>;
};

/**
 * Every skill the workspace and the home folder provide, by name. A skill
 * without a description, with an invalid name, or whose folder or `SKILL.md`
 * resolves outside its root (a symlink out) is skipped. The workspace's own
 * skills are text a repository supplies to the model, so they are read only
 * once the user has trusted that workspace; the home folder's are the user's.
 *
 * Discovery is cached per root: `options.cache` is the caller's map (the
 * skills extension passes one shared by every turn of the host), and a root
 * whose fingerprint still matches returns its cached skills without reading
 * any `SKILL.md`. Callers that pass no cache get a fresh scan, so a `/name`
 * the user just typed and a composer's skill list always see the truth.
 */
export function discoverSkills(
  workspaceRoot: string,
  homeDir: string,
  workspaceTrusted: boolean,
  options?: { cache?: Map<string, SkillRootCache> },
): Skill[] {
  const workspace = realDirectory(workspaceRoot) ?? workspaceRoot;
  const home = realDirectory(homeDir) ?? homeDir;
  const found = new Map<string, Skill>();
  const seenRoots = new Set<string>();
  for (const root of ROOTS) {
    if (root.scope === "project" && !workspaceTrusted) continue;
    const base = realDirectory(join(root.scope === "project" ? workspace : home, ...root.path));
    // A workspace that is the home folder would list the same root twice.
    if (!base || seenRoots.has(base)) continue;
    seenRoots.add(base);
    const fingerprint = rootFingerprint(base);
    const cached = options?.cache?.get(base);
    if (cached && fingerprint && cached.fingerprint === fingerprint) {
      for (const skill of cached.skills) {
        if (found.size >= MAX_SKILLS || found.has(skill.name.toLowerCase())) continue;
        found.set(skill.name.toLowerCase(), skill);
      }
      continue;
    }
    const scanned = scanRoot(base, root.scope, workspace, home, cached);
    options?.cache?.set(base, scanned);
    for (const skill of scanned.skills) {
      if (found.size >= MAX_SKILLS) break;
      const key = skill.name.toLowerCase();
      if (!found.has(key)) found.set(key, skill);
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Directory mtime/size plus its entry list plus each candidate SKILL.md's
 * mtime/size. Cheap (stats only) and moved by any install, edit or removal.
 */
function rootFingerprint(base: string): string {
  let entries: string[];
  try { entries = readdirSync(base).sort((a, b) => a.localeCompare(b)); } catch { return ""; }
  let dir = "";
  try { const stat = statSync(base); dir = `${stat.mtimeMs}:${stat.size}`; } catch { /* readdir proved it exists */ }
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.startsWith(".")) continue;
    try { const stat = statSync(join(base, entry, "SKILL.md")); files.push(`${entry}=${stat.mtimeMs}:${stat.size}`); } catch { /* not a skill folder */ }
  }
  return `${dir}|${entries.join(",")}|${files.join(";")}`;
}

/** Reads one root's skills, reusing parsed entries whose SKILL.md is unchanged. */
function scanRoot(base: string, scope: SkillScope, workspace: string, home: string, prior?: SkillRootCache): SkillRootCache {
  const fingerprint = rootFingerprint(base);
  const priorByFolder = prior ? new Map(prior.skills.map((skill) => [skill.folder, skill])) : undefined;
  let entries: string[];
  try { entries = readdirSync(base).sort((a, b) => a.localeCompare(b)); } catch { entries = []; }
  const skills: Skill[] = [];
  const fileFingerprints = new Map<string, string>();
  for (const entry of entries) {
    if (entry.startsWith(".")) continue;
    const folder = realDirectory(join(base, entry));
    if (!folder || !inside(base, folder)) continue;
    let file: string;
    try { file = realpathSync(join(folder, "SKILL.md")); } catch { continue; }
    if (!inside(folder, file)) continue;
    let fileFingerprint: string;
    try { const stat = statSync(file); fileFingerprint = `${stat.mtimeMs}:${stat.size}`; } catch { continue; }
    fileFingerprints.set(folder, fileFingerprint);
    // An unchanged SKILL.md keeps its parsed skill; only new or edited files
    // are opened and parsed.
    const priorSkill = priorByFolder?.get(folder);
    const disabled = isSkillDisabled(folder);
    // The marker's mtime/size is not in the SKILL.md fingerprint (toggling a
    // skill must not re-read its head), so a changed marker forces a reparse:
    // when the cached flag disagrees with the marker, fall through to parse
    // and let the fresh entry carry the new state.
    if (priorSkill && prior?.fileFingerprints.get(folder) === fileFingerprint && (priorSkill.disabled ?? false) === disabled) {
      skills.push(priorSkill);
      continue;
    }
    let parsed: ReturnType<typeof parseFrontmatter>;
    try { parsed = parseFrontmatter(head(file)); } catch { continue; }
    const name = parsed?.fields.name?.trim() || entry;
    const description = parsed?.fields.description?.trim().replace(/\s+/g, " ") ?? "";
    if (!parsed || !NAME.test(name) || !description) continue;
    skills.push(Object.freeze({ name, description: description.slice(0, DESCRIPTION_CHARS), scope, folder, label: labelFor(folder, workspace, home), ...(disabled ? { disabled: true } : {}) }));
  }
  return { fingerprint, skills, fileFingerprints };
}

/** The `icon_large` and `icon_small` paths under `interface:` in a Codex `agents/openai.yaml`, large first. */
function interfaceIcons(text: string): string[] {
  const icons: Record<string, string> = {};
  let inInterface = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) { inInterface = /^interface:\s*$/.test(line); continue; }
    const match = inInterface ? /^\s+(icon_large|icon_small):(.*)$/.exec(line) : null;
    if (match) icons[match[1]] = unquote(match[2].replace(/\s+#.*$/, ""));
  }
  return [icons.icon_large, icons.icon_small].filter((path): path is string => Boolean(path));
}

/** A data URL for an image file inside the folder, sniffed from its bytes; null for anything else. */
function imageDataUrl(folder: string, path: string): string | null {
  let file: string;
  try { file = realpathSync(join(folder, path)); } catch { return null; }
  if (!inside(folder, file)) return null;
  try { if (!statSync(file).isFile() || statSync(file).size > ICON_BYTES) return null; } catch { return null; }
  let bytes: Buffer;
  try { bytes = readFileSync(file); } catch { return null; }
  let mime: string | null = null;
  if (bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) mime = "image/png";
  else if (bytes[0] === 0xff && bytes[1] === 0xd8) mime = "image/jpeg";
  else if (bytes.subarray(0, 4).toString("latin1") === "GIF8") mime = "image/gif";
  else if (bytes.length > 12 && bytes.subarray(8, 12).toString("latin1") === "WEBP") mime = "image/webp";
  else if (/\.svg$/i.test(file)) {
    const text = bytes.toString("utf8");
    // An image shows an SVG without the page's colour, so a `currentColor`
    // glyph would draw black; leave it to the generated tile.
    if (text.includes("<svg") && !/currentColor/i.test(text)) mime = "image/svg+xml";
  }
  return mime ? `data:${mime};base64,${bytes.toString("base64")}` : null;
}

/**
 * A skill's own logo, for its thumbnail: the `interface.icon_large` (else
 * `icon_small`) a Codex skill names in `agents/openai.yaml`, else a
 * conventional `assets/icon.png`. Only an image inside the skill's folder and
 * under 256 KB counts; null when there is none.
 */
export function skillIcon(folder: string): string | null {
  const root = realDirectory(folder);
  if (!root) return null;
  let named: string[] = [];
  try { named = interfaceIcons(head(join(root, "agents", "openai.yaml"))); } catch { /* no Codex metadata */ }
  for (const path of [...named, ...ICON_FILES]) {
    const url = imageDataUrl(root, path);
    if (url) return url;
  }
  return null;
}

/**
 * The system-prompt section: names and descriptions only, bounded. Every turn
 * carries it, so it degrades instead of ballooning: full rows while the
 * budget lasts, then names (still loadable by name), then a count when even
 * names would bust it. Order is the discovery order, so the stable prefix a
 * thread already cached is unchanged for the common small catalog.
 */
export function searchSkills(skills: readonly Skill[], query: string, limit = 10): Skill[] {
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1);
  if (!words.length) return [];
  const ranked = skills
    .filter((skill) => !skill.disabled)
    .map((skill) => {
      const name = skill.name.toLowerCase();
      const haystack = `${skill.name} ${skill.description}`.toLowerCase();
      if (!words.every((word) => haystack.includes(word))) return undefined;
      let score = 0;
      for (const word of words) {
        if (name === word) score += 4;
        if (name.includes(word)) score += 2;
        if (skill.description.toLowerCase().includes(word)) score += 1;
      }
      return { skill, score };
    })
    .filter((row): row is { skill: Skill; score: number } => row !== undefined)
    .sort((a, b) => b.score - a.score || a.skill.name.localeCompare(b.skill.name));
  return ranked.slice(0, limit).map((row) => row.skill);
}

export function catalogPrompt(skills: readonly Skill[]): string | undefined {
  const enabled = enabledSkills(skills);
  if (!enabled.length) return undefined;
  skills = enabled;
  const header = [
    "Skills are instructions for particular kinds of task, kept as files. When a request matches a skill's description, load it with the skill tool before you start, then follow it. A loaded skill may name other files in its folder: read them with the same tool's file argument when you need them.",
    "This is the complete list of skills for this turn. It replaces any list of skills you saw earlier.",
  ].join("\n");
  // Reserve room for the overflow note up front so the total never exceeds
  // CATALOG_MAX_CHARS; the note is dropped only if the catalog is tiny.
  const noteReserve = 140;
  const budget = CATALOG_MAX_CHARS - header.length - 2 - noteReserve;
  const described: string[] = [];
  const bareNames: string[] = [];
  let total = 0;
  for (const skill of skills) {
    const full = `- ${skill.name}: ${skill.description.length > CATALOG_DESCRIPTION_CHARS ? `${skill.description.slice(0, CATALOG_DESCRIPTION_CHARS)}…` : skill.description}`;
    if (total + full.length + 1 <= budget) { described.push(full); total += full.length + 1; }
    else bareNames.push(skill.name);
  }
  const bareRows: string[] = [];
  for (const name of bareNames) {
    const row = `- ${name}`;
    if (total + row.length + 1 <= budget) { bareRows.push(row); total += row.length + 1; }
  }
  const hidden = bareNames.length - bareRows.length;
  const lines = [...described, ...bareRows];
  if (hidden > 0) lines.push(`… and ${hidden} more skill${hidden === 1 ? "" : "s"} (omitted for size; search them with skill_search, or remove unused skills in Settings → Extensions).`);
  return [header, lines.join("\n")].join("\n\n");
}

const capped = (text: string) => (text.length > CONTENT_CHARS ? `${text.slice(0, CONTENT_CHARS)}\n… [cut at ${CONTENT_CHARS} characters]` : text);

/** One file from a skill's folder, which it must not leave. */
function readSkillFile(skill: Skill, file: string): { path: string; text: string } {
  const requested = file.trim();
  if (!requested) throw new SkillError("A file name is required.");
  let real: string;
  try { real = realpathSync(isAbsolute(requested) ? requested : join(skill.folder, requested)); } catch { throw new SkillError(`${requested} is not in the ${skill.name} skill.`); }
  if (!inside(skill.folder, real) || real === skill.folder) throw new SkillError(`${requested} is outside the ${skill.name} skill's folder.`);
  if (!statSync(real).isFile()) throw new SkillError(`${requested} is not a file.`);
  const buffer = readFileSync(real);
  if (buffer.subarray(0, 8000).includes(0)) throw new SkillError(`${requested} is a binary file.`);
  return { path: relative(skill.folder, real).split(sep).join("/"), text: buffer.toString("utf8") };
}

/** The skill's instructions: `SKILL.md` without its frontmatter. */
function skillBody(skill: Skill): string {
  const text = readFileSync(join(skill.folder, "SKILL.md"), "utf8");
  const parsed = parseFrontmatter(text);
  return (parsed ? text.slice(parsed.bodyStart) : text).trim();
}

const attribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** The one rendering of loaded skill content, for the tool's result and for a `/name` the user typed. */
export function renderSkill(skill: Skill, content: string, file?: string): string {
  const where = `name="${attribute(skill.name)}" folder="${attribute(skill.label)}"${file ? ` file="${attribute(file)}"` : ""}`;
  return `<skill_content ${where}>\n${capped(content)}\n</skill_content>`;
}

/** Search overflow skills by name and description; only offered past the catalog bound. */
function skillSearchTool(skills: readonly Skill[]): ToolDefinition {
  return {
    schema: {
      name: "skill_search",
      description: "Search installed skills by keyword when the turn's skill list is truncated or a needed skill is missing. Returns matching names and descriptions; load a result with the skill tool.",
      parameters: { type: "object", properties: { query: { type: "string", description: "Keywords to match against skill names and descriptions." } }, required: ["query"] },
    },
    kind: "read",
    concurrencySafe: true,
    replay: "safe",
    validate: (_root, input) => {
      const query = typeof input.query === "string" ? input.query.trim() : "";
      if (!query) return "A search query is required.";
      if (query.length > 200) return "That search query is too long.";
      return undefined;
    },
    run: (_root, input) => {
      const query = typeof input.query === "string" ? input.query.trim() : "";
      const matches = searchSkills(skills, query);
      const text = matches.length
        ? matches.map((skill) => `- ${skill.name}: ${skill.description.length > CATALOG_DESCRIPTION_CHARS ? `${skill.description.slice(0, CATALOG_DESCRIPTION_CHARS)}…` : skill.description}`).join("\n")
        : `No skill matches "${query}". Try different keywords.`;
      return { value: { kind: "read", path: "skill_search", lines: text, offset: 1 } };
    },
  };
}

/** The `skill` tool for one turn, bound to that turn's catalog. */
function skillTool(skills: readonly Skill[]): ToolDefinition {
  const byName = new Map(skills.map((skill) => [skill.name.toLowerCase(), skill]));
  const find = (input: Readonly<Record<string, unknown>>) => byName.get(String(input.name ?? "").trim().toLowerCase());
  return {
    schema: {
      name: "skill",
      description: "Load a skill's instructions by name, from the skills listed in the system prompt. Pass file to read another file from that skill's folder, such as a reference or script it mentions.",
      parameters: { type: "object", properties: { name: { type: "string", description: "The skill's name, exactly as listed." }, file: { type: "string", description: "A path inside the skill's folder. Leave it out to load the instructions." } }, required: ["name"] },
    },
    kind: "read",
    concurrencySafe: true,
    replay: "safe",
    validate: (_root, input) => (find(input) ? undefined : `There is no skill named ${String(input.name ?? "")}. Use a name from the list of skills.`),
    run: (_root, input) => {
      const skill = find(input);
      if (!skill) return { value: { kind: "error", message: `There is no skill named ${String(input.name ?? "")}.` } };
      const file = typeof input.file === "string" && input.file.trim() ? readSkillFile(skill, input.file) : undefined;
      const content = file ? file.text : skillBody(skill);
      return { value: { kind: "read", path: `${skill.label}/${file?.path ?? "SKILL.md"}`, lines: renderSkill(skill, content, file?.path), offset: 1 } };
    },
  };
}

/**
 * The extension that publishes a turn's catalog and its `skill` tool. Both read
 * one discovery per turn: the snapshot hands the same context object to each.
 * The root cache is shared across turns, so a warm host stats roots instead
 * of opening and parsing every `SKILL.md` on every turn.
 */
export function skillsExtension(homeDir: string): Extension {
  const perTurn = new WeakMap<TurnContext, Skill[]>();
  const rootCache = new Map<string, SkillRootCache>();
  const catalog = (context: TurnContext) => {
    let skills = perTurn.get(context);
    if (!skills) perTurn.set(context, (skills = discoverSkills(context.workspaceRoot, homeDir, context.workspaceTrusted, { cache: rootCache })));
    return skills;
  };
  return {
    id: "skills",
    tools: [(context) => {
      // A delegated child's profile has no skill tool, so it must not be told a
      // catalog it cannot load.
      if (context.delegationDepth > 0) return undefined;
      const skills = enabledSkills(catalog(context));
      if (!skills.length) return undefined;
      // The search tool exists only when the catalog overflowed: past the
      // bound, bare names carry no description to match on, so the model
      // needs a way back to the full list without a bigger per-turn prompt.
      const overflow = catalogPrompt(skills)?.includes("skill_search") ?? false;
      return overflow ? [skillTool(skills), skillSearchTool(skills)] : skillTool(skills);
    }],
    prompt: [{ placement: "stable", text: (context) => context.delegationDepth > 0 ? undefined : catalogPrompt(catalog(context)) }],
  };
}

/**
 * A `/name args` the user typed: the transcript shows what they typed, the
 * model gets the skill rendered as the tool would return it, then the request.
 */
export function expandInvocation(workspaceRoot: string, homeDir: string, workspaceTrusted: boolean, invocation: { selector: string; arguments?: string }, text: string): { display: string; content: string } {
  const wanted = invocation.selector.replace(/^\//, "").trim().toLowerCase();
  const skill = enabledSkills(discoverSkills(workspaceRoot, homeDir, workspaceTrusted)).find((candidate) => candidate.name.toLowerCase() === wanted);
  if (!skill) throw new SkillError(`/${invocation.selector.replace(/^\//, "")} is no longer available: the skill list changed. Pick the skill again.`, "skillNotFound");
  const args = (invocation.arguments ?? "").trim();
  const request = [args, text.trim()].filter(Boolean).join("\n\n");
  return {
    display: [`/${skill.name}${args ? ` ${args}` : ""}`, text.trim()].filter(Boolean).join("\n\n"),
    content: `The user invoked the ${skill.name} skill. Follow it for this request.\n\n${renderSkill(skill, skillBody(skill))}${request ? `\n\n${request}` : ""}`,
  };
}
