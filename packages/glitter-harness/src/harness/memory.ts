import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { diagnostics, REDACTED } from "../redaction.js";
import type { Extension, TurnContext } from "./registry.js";
import { harnessDir } from "./store.js";
import type { ToolDefinition } from "./tools.js";

export const MEMORY_SCOPES = ["project", "global"] as const;
export type MemoryScope = (typeof MEMORY_SCOPES)[number];

export const MEMORY_KINDS = ["fact", "preference", "workflow", "decision", "pitfall"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export type MemoryEntry = {
  id: string;
  scope: MemoryScope;
  kind: MemoryKind;
  title: string;
  content: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  lastAccessedAt: string;
  hits: number;
};

export type MemorySnapshot = {
  global: MemoryEntry[];
  project: MemoryEntry[];
  projectRoot?: string;
  projectTrusted: boolean;
  maxEntriesPerScope: number;
};

export type MemorySaveInput = {
  id?: string;
  scope: MemoryScope;
  kind?: MemoryKind;
  title: string;
  content: string;
  tags?: readonly string[];
  workspaceRoot?: string;
};

export type MemoryDeleteInput = {
  scope: MemoryScope;
  id?: string;
  clearAll?: boolean;
  workspaceRoot?: string;
};

export type MemorySearchInput = {
  query?: string;
  scope?: MemoryScope | "all";
  kind?: MemoryKind;
  limit?: number;
  workspaceRoot?: string;
};

export const MAX_ENTRIES_PER_SCOPE = 100;
export const MAX_TITLE_CHARS = 120;
export const MAX_CONTENT_CHARS = 1_500;
export const MAX_TAGS = 8;
export const MAX_TAG_CHARS = 40;
export const MAX_MEMORY_PROMPT_CHARS = 4_000;
export const MAX_PROMPT_ENTRIES_PER_SCOPE = 12;
/** How many threads' last-shown summaries the extension remembers. */
const MAX_SHOWN_THREADS = 256;
export const MAX_SEARCH_RESULTS = 20;

const ENTRY_ID = /^m-[a-z0-9]{4,32}$/;
const FILE_VERSION = 1;
const EXTRA_SECRET_PATTERN = /-----BEGIN[ A-Z]*PRIVATE KEY-----|\b(?:sk-ant-[a-z0-9_-]{8,}|sk-[a-z0-9_-]{12,}|gh[pousr]_[a-z0-9]{16,}|github_pat_[a-z0-9_]{16,}|glpat-[a-z0-9_-]{20,})\b/i;

type StoredMemoryFile = {
  version: number;
  workspaceRoot?: string;
  entries: MemoryEntry[];
};

export class MemoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MemoryError";
  }
}

export function canonicalProjectRoot(workspaceRoot: string): string {
  const trimmed = workspaceRoot.trim();
  if (!trimmed) throw new MemoryError("A workspace root is required for project memory.");
  const resolved = resolve(trimmed);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function projectHash(canonicalRoot: string): string {
  return createHash("sha256").update(canonicalRoot).digest("hex").slice(0, 16);
}

function cleanText(raw: string): string {
  return raw.replace(/\0/g, "").trim();
}

function assertNoSecret(label: string, value: string): void {
  if (!value) return;
  if (
    value.includes(REDACTED)
    || EXTRA_SECRET_PATTERN.test(value)
    || diagnostics.text(value) !== value
  ) {
    throw new MemoryError(`Refused to save ${label} to durable memory because it looks like a secret or credential.`);
  }
}

function normalizeScope(raw: unknown): MemoryScope {
  if (raw === "project" || raw === "global") return raw;
  throw new MemoryError("Memory scope must be \"project\" or \"global\".");
}

function normalizeKind(raw: unknown): MemoryKind {
  if (raw === undefined || raw === "") return "fact";
  if (typeof raw === "string" && (MEMORY_KINDS as readonly string[]).includes(raw)) {
    return raw as MemoryKind;
  }
  throw new MemoryError(`Memory kind must be one of: ${MEMORY_KINDS.join(", ")}.`);
}

function normalizeTitle(raw: unknown): string {
  const title = typeof raw === "string" ? cleanText(raw).replace(/\s+/g, " ") : "";
  if (!title) throw new MemoryError("A short memory title is required.");
  if (title.length > MAX_TITLE_CHARS) {
    throw new MemoryError(`Memory title is limited to ${MAX_TITLE_CHARS} characters.`);
  }
  assertNoSecret("title", title);
  return title;
}

function normalizeContent(raw: unknown): string {
  const content = typeof raw === "string" ? cleanText(raw) : "";
  if (!content) throw new MemoryError("Memory content is required.");
  if (content.length > MAX_CONTENT_CHARS) {
    throw new MemoryError(`Memory content is limited to ${MAX_CONTENT_CHARS} characters.`);
  }
  assertNoSecret("content", content);
  return content;
}

function normalizeTags(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new MemoryError("Memory tags must be an array of strings.");
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") throw new MemoryError("Each memory tag must be a string.");
    const tag = cleanText(item).replace(/\s+/g, "-").toLowerCase();
    if (!tag) continue;
    if (tag.length > MAX_TAG_CHARS) {
      throw new MemoryError(`Each memory tag is limited to ${MAX_TAG_CHARS} characters.`);
    }
    assertNoSecret("tag", tag);
    if (!seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
      if (tags.length >= MAX_TAGS) break;
    }
  }
  return tags;
}

function isIso(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function parseEntry(raw: unknown, scope: MemoryScope): MemoryEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.id !== "string" || !ENTRY_ID.test(item.id)) return null;
  if (typeof item.title !== "string" || !item.title.trim() || item.title.length > MAX_TITLE_CHARS) return null;
  if (typeof item.content !== "string" || !item.content.trim() || item.content.length > MAX_CONTENT_CHARS) return null;
  const kind: MemoryKind = typeof item.kind === "string" && (MEMORY_KINDS as readonly string[]).includes(item.kind)
    ? (item.kind as MemoryKind)
    : "fact";
  const createdAt = isIso(item.createdAt) ? item.createdAt : new Date().toISOString();
  const updatedAt = isIso(item.updatedAt) ? item.updatedAt : createdAt;
  const lastAccessedAt = isIso(item.lastAccessedAt) ? item.lastAccessedAt : updatedAt;
  const hits = typeof item.hits === "number" && Number.isFinite(item.hits) && item.hits >= 0 ? Math.floor(item.hits) : 0;
  const tags = Array.isArray(item.tags)
    ? item.tags.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0 && tag.length <= MAX_TAG_CHARS).slice(0, MAX_TAGS)
    : [];
  return {
    id: item.id,
    scope,
    kind,
    title: item.title.trim(),
    content: item.content.trim(),
    tags,
    createdAt,
    updatedAt,
    lastAccessedAt,
    hits,
  };
}

function parseStoredFile(contents: string, scope: MemoryScope): StoredMemoryFile {
  const parsed: unknown = JSON.parse(contents);
  if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as { entries?: unknown }).entries)) {
    throw new Error("Invalid memory file shape.");
  }
  const record = parsed as { version?: unknown; workspaceRoot?: unknown; entries: unknown[] };
  const entries: MemoryEntry[] = [];
  const seenIds = new Set<string>();
  for (const raw of record.entries) {
    const entry = parseEntry(raw, scope);
    if (!entry || seenIds.has(entry.id)) continue;
    seenIds.add(entry.id);
    entries.push(entry);
    if (entries.length >= MAX_ENTRIES_PER_SCOPE) break;
  }
  return {
    version: FILE_VERSION,
    ...(typeof record.workspaceRoot === "string" ? { workspaceRoot: record.workspaceRoot } : {}),
    entries,
  };
}

function sortRecent(entries: readonly MemoryEntry[]): MemoryEntry[] {
  return [...entries].sort((a, b) => {
    const timeDiff = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    if (timeDiff !== 0) return timeDiff;
    return a.id.localeCompare(b.id);
  });
}

function compactSnippet(text: string, maxChars: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function stampSync(path: string): string {
  try {
    const info = statSync(path);
    return `${info.ino}:${info.size}:${info.mtimeMs}`;
  } catch {
    return "missing";
  }
}

async function stampAsync(path: string): Promise<string> {
  try {
    const info = await stat(path);
    return `${info.ino}:${info.size}:${info.mtimeMs}`;
  } catch {
    return "missing";
  }
}

function scoreEntry(entry: MemoryEntry, terms: readonly string[], nowMs: number): number {
  if (!terms.length) return entry.hits + 1;
  const title = entry.title.toLowerCase();
  const content = entry.content.toLowerCase();
  const tags = entry.tags.map((tag) => tag.toLowerCase());
  let score = 0;
  for (const term of terms) {
    if (!term) continue;
    if (title.includes(term)) score += 6;
    if (tags.some((tag) => tag.includes(term))) score += 5;
    if (content.includes(term)) score += 3;
  }
  if (score === 0) return 0;
  const ageDays = Math.max(0, (nowMs - Date.parse(entry.updatedAt)) / 86_400_000);
  const recencyBonus = Math.max(0, 2 - ageDays * 0.05);
  return score + Math.min(2, entry.hits * 0.1) + recencyBonus;
}

/**
 * Durable cross-session memory store persisted under `<harnessDir>/memory/`.
 * Kept outside workspaces (and invisible to the sandboxed shell) so notes survive
 * restarts, share across git worktrees via canonical project roots, and never
 * leak secrets or corrupt primary state on crash.
 */
export class MemoryStore {
  private readonly caches = new Map<string, { stamp: string; doc: StoredMemoryFile }>();
  private readonly locks = new Map<string, Promise<unknown>>();
  private pending: Promise<unknown> = Promise.resolve();
  private readonly repaired = new Set<string>();
  onRepair?: (message: string) => void;

  constructor(readonly root = harnessDir()) {}

  private get baseDir() { return join(this.root, "memory"); }
  private get globalFile() { return join(this.baseDir, "global.json"); }
  private get projectsDir() { return join(this.baseDir, "projects"); }

  private fileFor(scope: MemoryScope, workspaceRoot?: string): { file: string; projectRoot?: string } {
    if (scope === "global") return { file: this.globalFile };
    const projectRoot = canonicalProjectRoot(workspaceRoot ?? "");
    return {
      file: join(this.projectsDir, `${projectHash(projectRoot)}.json`),
      projectRoot,
    };
  }

  private serial<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const run = previous.then(work, work);
    const tail = run.catch(() => undefined);
    this.locks.set(key, tail);
    this.pending = Promise.all([this.pending, tail]).then(() => undefined, () => undefined);
    void tail.finally(() => {
      if (this.locks.get(key) === tail) this.locks.delete(key);
    });
    return run;
  }

  settled(): Promise<void> {
    return this.pending.then(() => undefined, () => undefined);
  }

  private repairOnce(file: string, scope: MemoryScope, fromBackup: boolean) {
    if (this.repaired.has(file)) return;
    this.repaired.add(file);
    const label = scope === "global" ? "Global memory" : "Project memory";
    this.onRepair?.(
      fromBackup
        ? `${label} file was unreadable and was restored from backup.`
        : `${label} file was unreadable and had to be reset.`,
    );
  }

  private readSync(scope: MemoryScope, workspaceRoot?: string): StoredMemoryFile {
    const { file, projectRoot } = this.fileFor(scope, workspaceRoot);
    const stamp = stampSync(file);
    const cached = this.caches.get(file);
    if (cached && cached.stamp === stamp) return cached.doc;
    if (stamp === "missing" && !existsSync(`${file}.bak`)) {
      const empty: StoredMemoryFile = { version: FILE_VERSION, ...(projectRoot ? { workspaceRoot: projectRoot } : {}), entries: [] };
      this.caches.set(file, { stamp, doc: empty });
      return empty;
    }
    try {
      const doc = parseStoredFile(readFileSync(file, "utf8"), scope);
      this.caches.set(file, { stamp, doc });
      return doc;
    } catch {
      try {
        const doc = parseStoredFile(readFileSync(`${file}.bak`, "utf8"), scope);
        this.repairOnce(file, scope, true);
        this.caches.set(file, { stamp, doc });
        return doc;
      } catch {
        if (stamp !== "missing") this.repairOnce(file, scope, false);
        const empty: StoredMemoryFile = { version: FILE_VERSION, ...(projectRoot ? { workspaceRoot: projectRoot } : {}), entries: [] };
        this.caches.set(file, { stamp, doc: empty });
        return empty;
      }
    }
  }

  private async readAsync(scope: MemoryScope, workspaceRoot?: string): Promise<{ file: string; doc: StoredMemoryFile; restoredFromBackup: boolean; projectRoot?: string }> {
    const { file, projectRoot } = this.fileFor(scope, workspaceRoot);
    const stamp = await stampAsync(file);
    const cached = this.caches.get(file);
    if (cached && cached.stamp === stamp) {
      return { file, doc: cached.doc, restoredFromBackup: false, ...(projectRoot ? { projectRoot } : {}) };
    }
    try {
      const text = await readFile(file, "utf8");
      const doc = parseStoredFile(text, scope);
      this.caches.set(file, { stamp, doc });
      return { file, doc, restoredFromBackup: false, ...(projectRoot ? { projectRoot } : {}) };
    } catch (error) {
      const missingPrimary = (error as NodeJS.ErrnoException).code === "ENOENT";
      try {
        const text = await readFile(`${file}.bak`, "utf8");
        const doc = parseStoredFile(text, scope);
        this.repairOnce(file, scope, true);
        this.caches.set(file, { stamp, doc });
        return { file, doc, restoredFromBackup: true, ...(projectRoot ? { projectRoot } : {}) };
      } catch {
        if (!missingPrimary) this.repairOnce(file, scope, false);
        const empty: StoredMemoryFile = { version: FILE_VERSION, ...(projectRoot ? { workspaceRoot: projectRoot } : {}), entries: [] };
        this.caches.set(file, { stamp, doc: empty });
        return { file, doc: empty, restoredFromBackup: false, ...(projectRoot ? { projectRoot } : {}) };
      }
    }
  }

  private async writeAtomic(file: string, doc: StoredMemoryFile): Promise<void> {
    await mkdir(this.projectsDir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    const serialized = `${JSON.stringify(doc, null, 2)}\n`;
    await writeFile(tmp, serialized, { encoding: "utf8", mode: 0o600 });
    try {
      try {
        await copyFile(file, `${file}.bak`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      await rename(tmp, file);
      const stamp = await stampAsync(file);
      this.caches.set(file, { stamp, doc });
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  listSync(scope: MemoryScope, workspaceRoot?: string): MemoryEntry[] {
    return sortRecent(this.readSync(scope, workspaceRoot).entries);
  }

  async list(options: { workspaceRoot?: string; projectTrusted?: boolean } = {}): Promise<MemorySnapshot> {
    const projectTrusted = options.projectTrusted === true;
    const globalRead = await this.readAsync("global");
    const global = sortRecent(globalRead.doc.entries);
    if (!options.workspaceRoot?.trim()) {
      return { global, project: [], projectTrusted, maxEntriesPerScope: MAX_ENTRIES_PER_SCOPE };
    }
    const projectRoot = canonicalProjectRoot(options.workspaceRoot);
    if (!projectTrusted) {
      return { global, project: [], projectRoot, projectTrusted: false, maxEntriesPerScope: MAX_ENTRIES_PER_SCOPE };
    }
    const projectRead = await this.readAsync("project", projectRoot);
    return {
      global,
      project: sortRecent(projectRead.doc.entries),
      projectRoot,
      projectTrusted: true,
      maxEntriesPerScope: MAX_ENTRIES_PER_SCOPE,
    };
  }

  async save(input: MemorySaveInput): Promise<{ entry: MemoryEntry; created: boolean; evicted: number }> {
    const scope = normalizeScope(input.scope);
    const kind = normalizeKind(input.kind);
    const title = normalizeTitle(input.title);
    const content = normalizeContent(input.content);
    const tags = normalizeTags(input.tags);
    const target = this.fileFor(scope, input.workspaceRoot);
    const requestedId = typeof input.id === "string" && input.id.trim() ? input.id.trim() : undefined;
    if (requestedId && !ENTRY_ID.test(requestedId)) {
      throw new MemoryError("Invalid memory entry id.");
    }

    return this.serial(target.file, async () => {
      const { doc, projectRoot } = await this.readAsync(scope, target.projectRoot);
      const now = new Date().toISOString();
      const entries = [...doc.entries];
      const normalizedTitle = title.toLowerCase();
      const existingIndex = requestedId
        ? entries.findIndex((item) => item.id === requestedId)
        : entries.findIndex((item) => item.title.toLowerCase() === normalizedTitle);

      let created = false;
      let saved: MemoryEntry;
      if (existingIndex >= 0) {
        const previous = entries[existingIndex];
        saved = {
          ...previous,
          scope,
          kind,
          title,
          content,
          tags: tags.length ? tags : previous.tags,
          updatedAt: now,
          lastAccessedAt: now,
        };
        entries[existingIndex] = saved;
      } else {
        created = true;
        saved = {
          id: requestedId ?? `m-${randomUUID().replace(/-/g, "").slice(0, 12)}`,
          scope,
          kind,
          title,
          content,
          tags,
          createdAt: now,
          updatedAt: now,
          lastAccessedAt: now,
          hits: 0,
        };
        entries.push(saved);
      }

      let evicted = 0;
      if (entries.length > MAX_ENTRIES_PER_SCOPE) {
        const ordered = [...entries].sort((a, b) => {
          const accessDiff = Date.parse(a.lastAccessedAt) - Date.parse(b.lastAccessedAt);
          if (accessDiff !== 0) return accessDiff;
          return Date.parse(a.updatedAt) - Date.parse(b.updatedAt);
        });
        while (entries.length > MAX_ENTRIES_PER_SCOPE && ordered.length) {
          const candidate = ordered.shift();
          if (!candidate || candidate.id === saved.id) continue;
          const idx = entries.findIndex((item) => item.id === candidate.id);
          if (idx >= 0) {
            entries.splice(idx, 1);
            evicted += 1;
          }
        }
      }

      await this.writeAtomic(target.file, {
        version: FILE_VERSION,
        ...(projectRoot ? { workspaceRoot: projectRoot } : doc.workspaceRoot ? { workspaceRoot: doc.workspaceRoot } : {}),
        entries,
      });
      return { entry: saved, created, evicted };
    });
  }

  async delete(input: MemoryDeleteInput): Promise<{ deleted: number; scope: MemoryScope; id?: string; clearAll?: boolean }> {
    const scope = normalizeScope(input.scope);
    const target = this.fileFor(scope, input.workspaceRoot);
    const clearAll = input.clearAll === true;
    const id = typeof input.id === "string" ? input.id.trim() : "";
    if (!clearAll && !id) {
      throw new MemoryError("Provide a memory id to delete, or set clearAll to clear a scope.");
    }
    if (!clearAll && !ENTRY_ID.test(id)) {
      throw new MemoryError("Invalid memory entry id.");
    }

    return this.serial(target.file, async () => {
      const { doc, projectRoot } = await this.readAsync(scope, target.projectRoot);
      const next = clearAll ? [] : doc.entries.filter((entry) => entry.id !== id);
      const deleted = doc.entries.length - next.length;
      if (deleted > 0 || clearAll) {
        await this.writeAtomic(target.file, {
          version: FILE_VERSION,
          ...(projectRoot ? { workspaceRoot: projectRoot } : doc.workspaceRoot ? { workspaceRoot: doc.workspaceRoot } : {}),
          entries: next,
        });
      }
      return { deleted, scope, ...(id ? { id } : {}), ...(clearAll ? { clearAll: true } : {}) };
    });
  }

  async search(input: MemorySearchInput & { projectTrusted?: boolean } = {}): Promise<MemoryEntry[]> {
    const scope = input.scope ?? "all";
    const projectTrusted = input.projectTrusted === true;
    const kind = input.kind;
    const limit = Math.min(MAX_SEARCH_RESULTS, Math.max(1, Math.floor(input.limit ?? 10)));
    const terms = cleanText(input.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);

    const pool: MemoryEntry[] = [];
    if (scope === "global" || scope === "all") {
      const globalDoc = await this.readAsync("global");
      pool.push(...globalDoc.doc.entries);
    }
    if ((scope === "project" || scope === "all") && projectTrusted && input.workspaceRoot?.trim()) {
      const projectDoc = await this.readAsync("project", input.workspaceRoot);
      pool.push(...projectDoc.doc.entries);
    }

    const filtered = kind ? pool.filter((entry) => entry.kind === kind) : pool;
    const nowMs = Date.now();
    const ranked = filtered
      .map((entry) => ({ entry, score: scoreEntry(entry, terms, nowMs) }))
      .filter((row) => (terms.length ? row.score > 0 : true))
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return Date.parse(b.entry.updatedAt) - Date.parse(a.entry.updatedAt);
      })
      .slice(0, limit)
      .map((row) => row.entry);

    if (ranked.length && terms.length) {
      await this.recordHits(ranked, input.workspaceRoot);
    }
    return ranked;
  }

  private async recordHits(entries: readonly MemoryEntry[], workspaceRoot?: string): Promise<void> {
    const byScope = new Map<MemoryScope, Set<string>>();
    for (const entry of entries) {
      let ids = byScope.get(entry.scope);
      if (!ids) {
        ids = new Set<string>();
        byScope.set(entry.scope, ids);
      }
      ids.add(entry.id);
    }
    const now = new Date().toISOString();
    for (const [scope, ids] of byScope.entries()) {
      if (scope === "project" && !workspaceRoot?.trim()) continue;
      const target = this.fileFor(scope, workspaceRoot);
      await this.serial(target.file, async () => {
        const { doc, projectRoot } = await this.readAsync(scope, target.projectRoot);
        let changed = false;
        const next = doc.entries.map((item) => {
          if (!ids.has(item.id)) return item;
          changed = true;
          return { ...item, hits: item.hits + 1, lastAccessedAt: now };
        });
        if (changed) {
          await this.writeAtomic(target.file, {
            version: FILE_VERSION,
            ...(projectRoot ? { workspaceRoot: projectRoot } : doc.workspaceRoot ? { workspaceRoot: doc.workspaceRoot } : {}),
            entries: next,
          });
        }
      }).catch(() => undefined);
    }
  }

  promptSummary(options: { workspaceRoot?: string; workspaceTrusted: boolean; writable: boolean; prompt?: string }): string {
    return this.promptSelection(options).text;
  }

  /**
   * The summary, plus what a thread needs to keep it byte-identical on its
   * next turn. Every provider wire puts the system prompt before the
   * conversation, so a summary whose text moves between turns makes the next
   * request re-write the whole conversation's prompt cache instead of reading
   * it. A thread therefore passes back what it was last shown (`prior`), and
   * gets the same text again unless the saved memories changed or this prompt
   * matches a memory that text does not show. Ranking decides which entries
   * make the cut; it does not reorder a summary that already holds them.
   */
  promptSelection(options: { workspaceRoot?: string; workspaceTrusted: boolean; writable: boolean; prompt?: string; prior?: MemoryPromptSelection }): MemoryPromptSelection {
    const globalEntries = this.listSync("global");
    const projectEntries = options.workspaceTrusted && options.workspaceRoot?.trim()
      ? this.listSync("project", options.workspaceRoot)
      : [];
    // Everything the text depends on besides the prompt. Search hits are left
    // out: they only nudge the ranking and change on every `memory_search`.
    const stamp = [
      options.writable ? "w" : "r",
      ...[projectEntries, globalEntries].map((entries) => entries.map((entry) => `${entry.id}@${entry.updatedAt}`).join(",")),
    ].join("|");

    if (!globalEntries.length && !projectEntries.length) {
      const text = options.writable
        ? "Memory: use `memory_save` for durable conventions or preferences (no secrets)."
        : "";
      return { text, ids: [], stamp };
    }

    const header = options.writable
      ? "Durable memory persists across restarts (no secrets). Use `memory_search` to inspect and `memory_save` / `memory_delete` to maintain notes."
      : "Durable memory is read-only here; use `memory_search` to inspect notes.";

    const lines: string[] = [header];
    // Rank against this turn's prompt when one is known: the summary bound is
    // tight (4,000 chars, 12 entries a scope), so entries the user just asked
    // about are worth more than the first ones saved. Same cheap keyword
    // scoring as `memory_search`; no prompt means stored order, as before.
    const promptTerms = (options.prompt ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((term) => term.length > 1).slice(0, 16);
    const nowMs = Date.now();
    const rankForPrompt = (entries: readonly MemoryEntry[]): Array<{ entry: MemoryEntry; score: number }> => {
      if (!promptTerms.length) return entries.map((entry) => ({ entry, score: 0 }));
      return [...entries]
        .map((entry) => ({ entry, score: scoreEntry(entry, promptTerms, nowMs) }))
        .sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          return Date.parse(b.entry.updatedAt) - Date.parse(a.entry.updatedAt);
        });
    };
    const ranked = { project: rankForPrompt(projectEntries), global: rankForPrompt(globalEntries) };

    const prior = options.prior?.stamp === stamp ? options.prior : undefined;
    if (prior) {
      // The entries this prompt would pull in. If the text already shows all
      // of them there is nothing to gain from re-ranking, and a cache to lose.
      const shown = new Set(prior.ids);
      const wanted = [ranked.project, ranked.global].flatMap((rows) => rows.filter((row) => row.score > 0).slice(0, MAX_PROMPT_ENTRIES_PER_SCOPE));
      if (wanted.every((row) => shown.has(row.entry.id))) return prior;
    }

    // Entries the thread was already shown keep their place ahead of the
    // unmatched rest, so a re-rank adds what the prompt asked for and moves
    // as little else as it can.
    const kept = new Set(prior?.ids);
    const ids: string[] = [];
    const appendGroup = (label: string, entries: readonly MemoryEntry[], rows: ReadonlyArray<{ entry: MemoryEntry; score: number }>) => {
      if (!entries.length) return;
      const order = kept.size
        ? [...rows.filter((row) => row.score > 0), ...rows.filter((row) => row.score <= 0 && kept.has(row.entry.id)), ...rows.filter((row) => row.score <= 0 && !kept.has(row.entry.id))]
        : rows;
      const selected = order.slice(0, MAX_PROMPT_ENTRIES_PER_SCOPE).map((row) => row.entry);
      const lineFor = (entry: MemoryEntry) => {
        const tags = entry.tags.length ? ` [${entry.tags.join(", ")}]` : "";
        return `- (${entry.id}, ${entry.kind}${tags}) ${entry.title}: ${compactSnippet(entry.content, 160)}`;
      };
      const groupLines = [`${label} (${entries.length} saved):`, ...selected.map(lineFor)];
      if (entries.length > selected.length) {
        groupLines.push(`- … ${entries.length - selected.length} more; call \`memory_search\` to find them.`);
      }
      const next = [...lines, "", ...groupLines].join("\n");
      if (next.length <= MAX_MEMORY_PROMPT_CHARS) {
        lines.push("", ...groupLines);
        ids.push(...selected.map((entry) => entry.id));
      } else {
        for (const [index, line] of groupLines.entries()) {
          const candidate = [...lines, line].join("\n");
          if (candidate.length > MAX_MEMORY_PROMPT_CHARS - 60) {
            lines.push(`- … remaining memories omitted for prompt budget; call \`memory_search\`.`);
            break;
          }
          lines.push(line);
          // Line 0 is the group label; the entries follow it in order.
          const entry = selected[index - 1];
          if (index > 0 && entry) ids.push(entry.id);
        }
      }
    };

    appendGroup("Project memories", projectEntries, ranked.project);
    appendGroup("Global memories", globalEntries, ranked.global);
    return { text: lines.join("\n").slice(0, MAX_MEMORY_PROMPT_CHARS), ids, stamp };
  }
}

/** A rendered memory summary and what it was built from, so a thread can be handed the same text again. */
export interface MemoryPromptSelection {
  text: string;
  /** The entries the text shows. */
  ids: string[];
  /** The saved memories (and whether they are writable) the text was built from. */
  stamp: string;
}

export function memoryExtension(options: {
  store: MemoryStore;
  projectRootFor?: (context: TurnContext) => string;
  promptFor?: (context: TurnContext) => string | undefined;
  placementFor?: (context: TurnContext) => "stable" | "volatile";
}): Extension {
  const { store } = options;
  const projectRoot = (context: TurnContext) => options.projectRootFor?.(context) ?? context.workspaceRoot;

  const searchTool = (context: TurnContext): ToolDefinition => ({
    schema: {
      name: "memory_search",
      description: "Search durable cross-session memories.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Filter terms (omit to list recent entries)." },
          scope: { type: "string", enum: ["project", "global", "all"], description: "Scope: project, global, or all." },
          kind: { type: "string", enum: [...MEMORY_KINDS], description: "Memory kind filter." },
          limit: { type: "integer", description: `Max results (1-${MAX_SEARCH_RESULTS}).` },
        },
        additionalProperties: false,
      },
    },
    kind: "read",
    concurrencySafe: true,
    validate: (_root, input) => {
      if (input.scope !== undefined && input.scope !== "project" && input.scope !== "global" && input.scope !== "all") {
        return "The scope must be \"project\", \"global\", or \"all\".";
      }
      if (input.kind !== undefined && !(MEMORY_KINDS as readonly string[]).includes(String(input.kind))) {
        return `The kind must be one of: ${MEMORY_KINDS.join(", ")}.`;
      }
      if (input.query !== undefined && (typeof input.query !== "string" || input.query.length > 200)) {
        return "The query must be a string up to 200 characters.";
      }
      if (input.limit !== undefined && (typeof input.limit !== "number" || !Number.isFinite(input.limit) || input.limit < 1)) {
        return `The limit must be a positive number up to ${MAX_SEARCH_RESULTS}.`;
      }
      if (input.scope === "project" && !context.workspaceTrusted) {
        return "This workspace is untrusted, so its project memories cannot be read. Search \"global\" or trust the workspace first.";
      }
      return undefined;
    },
    run: async (_root, input) => {
      const requestedScope = (input.scope === "project" || input.scope === "global" || input.scope === "all") ? input.scope : "all";
      const entries = await store.search({
        query: typeof input.query === "string" ? input.query : "",
        scope: requestedScope,
        kind: typeof input.kind === "string" ? (input.kind as MemoryKind) : undefined,
        limit: typeof input.limit === "number" ? input.limit : 10,
        workspaceRoot: projectRoot(context),
        projectTrusted: context.workspaceTrusted,
      });
      return {
        value: {
          kind: "read",
          path: `memory/${requestedScope}`,
          lines: entries.length
            ? entries.map((entry) => {
                const tagPart = entry.tags.length ? ` [${entry.tags.join(", ")}]` : "";
                return `${entry.id} (${entry.scope}, ${entry.kind}${tagPart}) — ${entry.title}\n${entry.content}\nUpdated: ${entry.updatedAt}`;
              }).join("\n\n")
            : `No matching memories in scope "${requestedScope}".`,
          offset: 1,
        },
      };
    },
  });

  const saveTool = (context: TurnContext): ToolDefinition | undefined => {
    if (context.mode !== "build" || context.delegationDepth > 0) return undefined;
    return {
      schema: {
        name: "memory_save",
        description: "Save or update a durable memory note across restarts (no secrets).",
        parameters: {
          type: "object",
          properties: {
            id: { type: "string", description: "Existing memory id to update." },
            scope: { type: "string", enum: ["project", "global"], description: "project or global." },
            kind: { type: "string", enum: [...MEMORY_KINDS], description: "Category (default fact)." },
            title: { type: "string", description: `Short unique title (max ${MAX_TITLE_CHARS} chars).` },
            content: { type: "string", description: `Note text (max ${MAX_CONTENT_CHARS} chars).` },
            tags: { type: "array", items: { type: "string" }, description: `Up to ${MAX_TAGS} search tags.` },
          },
          required: ["scope", "title", "content"],
          additionalProperties: false,
        },
      },
      kind: "edit",
      subject: () => ({ kind: "none" }),
      validate: (_root, input) => {
        if (input.scope !== "project" && input.scope !== "global") return "The scope must be \"project\" or \"global\".";
        if (input.scope === "project" && !context.workspaceTrusted) {
          return "This workspace is untrusted, so project memories cannot be modified. Save a \"global\" memory or trust the workspace first.";
        }
        try {
          if (input.id !== undefined) {
            const id = typeof input.id === "string" ? input.id.trim() : "";
            if (!ENTRY_ID.test(id)) return "Invalid memory id.";
          }
          normalizeKind(input.kind);
          normalizeTitle(input.title);
          normalizeContent(input.content);
          normalizeTags(input.tags);
          return undefined;
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      },
      run: async (_root, input) => {
        const result = await store.save({
          id: typeof input.id === "string" ? input.id : undefined,
          scope: input.scope as MemoryScope,
          kind: input.kind as MemoryKind | undefined,
          title: String(input.title),
          content: String(input.content),
          tags: Array.isArray(input.tags) ? (input.tags as string[]) : undefined,
          workspaceRoot: input.scope === "project" ? projectRoot(context) : undefined,
        });
        const action = result.created ? "Saved" : "Updated";
        const evictedNote = result.evicted > 0 ? ` Evicted ${result.evicted} oldest entry.` : "";
        return {
          value: {
            kind: "read",
            path: `memory/${result.entry.scope}/${result.entry.id}`,
            lines: `${action} ${result.entry.scope} memory ${result.entry.id} (${result.entry.kind}): ${result.entry.title}${evictedNote}`,
            offset: 1,
          },
        };
      },
    };
  };

  const deleteTool = (context: TurnContext): ToolDefinition | undefined => {
    if (context.mode !== "build" || context.delegationDepth > 0) return undefined;
    return {
      schema: {
        name: "memory_delete",
        description: "Delete a durable memory entry by id.",
        parameters: {
          type: "object",
          properties: {
            scope: { type: "string", enum: ["project", "global"], description: "Target scope." },
            id: { type: "string", description: "Memory entry id (m-...)." },
          },
          required: ["scope", "id"],
          additionalProperties: false,
        },
      },
      kind: "edit",
      subject: () => ({ kind: "none" }),
      validate: (_root, input) => {
        if (input.scope !== "project" && input.scope !== "global") return "The scope must be \"project\" or \"global\".";
        if (input.scope === "project" && !context.workspaceTrusted) {
          return "This workspace is untrusted, so project memories cannot be modified.";
        }
        const id = typeof input.id === "string" ? input.id.trim() : "";
        if (!ENTRY_ID.test(id)) return "A valid memory entry id (m-...) is required.";
        return undefined;
      },
      run: async (_root, input) => {
        const result = await store.delete({
          scope: input.scope as MemoryScope,
          id: String(input.id),
          workspaceRoot: input.scope === "project" ? projectRoot(context) : undefined,
        });
        return {
          value: {
            kind: "read",
            path: `memory/${result.scope}/${result.id ?? ""}`,
            lines: result.deleted > 0
              ? `Deleted ${result.scope} memory ${result.id}.`
              : `No ${result.scope} memory found with id ${result.id}.`,
            offset: 1,
          },
        };
      },
    };
  };

  // What each thread was last shown. The volatile half still sits ahead of the
  // conversation on the wire, so the summary is held still between turns
  // (see `promptSelection`) or every turn would re-write the conversation's
  // prompt cache. Bounded: the oldest thread is forgotten, and only pays one
  // fresh ranking if it comes back.
  const shown = new Map<string, MemoryPromptSelection>();
  const summaryText = (context: TurnContext) => {
    const selection = store.promptSelection({
      workspaceRoot: projectRoot(context),
      workspaceTrusted: context.workspaceTrusted,
      writable: context.mode === "build" && context.delegationDepth === 0,
      prompt: options.promptFor?.(context),
      prior: shown.get(context.sessionId),
    });
    shown.delete(context.sessionId);
    shown.set(context.sessionId, selection);
    if (shown.size > MAX_SHOWN_THREADS) shown.delete(shown.keys().next().value!);
    return selection.text;
  };
  // Placement is decided per turn: ranked against the user prompt the summary
  // can change when the prompt asks about a memory it does not show, so it
  // rides volatile and leaves the cached stable prefix alone; unranked it is
  // the old stable block. Two sections, one always-empty per turn, so
  // `placement` stays a plain literal.
  const stableText = (context: TurnContext) => (options.placementFor?.(context) ?? "stable") === "stable" ? summaryText(context) : undefined;
  const volatileText = (context: TurnContext) => (options.placementFor?.(context) ?? "stable") === "volatile" ? summaryText(context) : undefined;
  return {
    id: "memory",
    tools: [searchTool, saveTool, deleteTool],
    prompt: [
      { placement: "stable", text: stableText },
      { placement: "volatile", text: volatileText },
    ],
  };
}
