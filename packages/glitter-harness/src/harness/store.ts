import { createReadStream, existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { appendFile, copyFile, link, mkdir, open, readFile, readdir, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PendingQuestion } from "./questions.js";
import type { ApprovalMode } from "./permission/policy.js";
import type { OrchestratorPlan } from "./orchestrator/handoffs.js";
import type { OrchestratorSettings, RouteRecord } from "./orchestrator/types.js";
import { checklistItem, checklistRows } from "./checklist.js";
import {
  MAX_CONTEXT_EVICTIONS,
  MAX_CONTEXT_PINS,
  MAX_EVICTION_ID_CHARS,
  MAX_PIN_CHARS,
  MAX_PIN_ID_CHARS,
  MAX_TOTAL_PIN_CHARS,
  safePrefixEnd,
  type ContextPin,
} from "./context.js";
import type { ChatMessage, ContentPart, ToolCall } from "./wire.js";
import { TRANSCRIPT_PAGE_MAX, TRANSCRIPT_PAGE_SIZE } from "../protocol.js";

/**
 * Default ceiling for projecting one thread's saved log (D5.1), matching the
 * export cap: a multi-hour thread's JSONL must fail explicitly past this
 * rather than load unbounded into memory on every resume.
 */
export const MAX_LOG_READ_BYTES = 64 * 1024 * 1024;

export type PendingSteer = { itemId: string; text: string; images?: Array<{ mediaType: string; base64Data: string }> };

/** Native restore facts supplied with a send, never a renderer-authored notice. */
export type WorkspaceRestore = { id: string; text: string };

/** Tool observations made during an active Builder session before a pause or restart. */
export type StoredBuilderObservation = {
  path?: string;
  command?: string;
  exitCode?: number;
  oldText?: string;
  newText?: string;
  isError?: boolean;
  output?: string;
};

/** A fresh Builder session for one plan; active until it finishes or a new task replaces it. */
export type BuilderSessionRecord = {
  planId: string;
  plan: OrchestratorPlan;
  messages: ChatMessage[];
  observations?: StoredBuilderObservation[];
};

/** The reconciliation flags a read stamps on tool calls; a fork starts clean. */
const FORK_TRANSIENT_CALL_FLAGS = ["started", "replaySafe", "approvalPending", "approvalState"] as const;
function cleanForkMessage(message: ChatMessage): ChatMessage {
  if (message.role !== "assistant" || !message.toolCalls?.length) return message;
  return {
    ...message,
    toolCalls: message.toolCalls.map((call) => {
      const clean = { ...call };
      for (const flag of FORK_TRANSIENT_CALL_FLAGS) delete clean[flag];
      return clean;
    }),
  };
}

/**
 * The canonical records a fork keeps. Running state (checkpoints, tool-started
 * replay markers), role/delegation state are dropped except an Orchestrator
 * thread's Lead and Builder sessions, which are part of its conversation; the
 * kept records are projected by the normal reader, so compaction, settled
 * steers and tool pairing stay correct. The source must be a settled manual
 * thread.
 */
const FORK_KEEP = new Set<Record_["type"]>(["message", "item", "compaction", "contextEviction", "contextPin", "route", "workspaceRestores", "steer", "steerSettled", "question", "questionSettled", "leadMessage", "leadReset", "builderStart", "builderMessage", "builderEnd"]);
function cleanForkRecord(record: Record_): Record_ {
  if (record.type === "message") return { ...record, message: cleanForkMessage(record.message) };
  if (record.type === "leadMessage" || record.type === "builderMessage") return { ...record, message: cleanForkMessage(record.message) };
  if (record.type === "item") return { ...record, item: record.item.status === "inProgress" ? { ...record.item, status: "cancelled" } : record.item };
  return record;
}

/**
 * The harness owns its sessions, so it keeps them: one append-only JSONL file
 * per session (the model-facing messages and the transcript items the app
 * renders), plus a small index for listing. The native shell points
 * `GLITTER_HARNESS_DIR` at the app's data folder; files are written 0600.
 */

/** What a delegated child was created with. Stamped into its meta and its log; never widened. */
export type DelegationPolicy = {
  parentSessionId: string;
  /** 1 is a child of a top-level thread; the cap lives in delegation.ts. */
  depth: number;
  /** The tool profile the child was created with. */
  profile: string;
  /**
   * A custom agent's narrowed tool list (D4.17), stamped at creation after
   * intersecting the definition with the parent profile. Absent for the
   * built-in profiles, which resolve by name.
   */
  tools?: readonly string[];
  /** The permission mode it inherited, fixed for its life. */
  approvalMode: ApprovalMode;
  /** A child of a Plan-mode thread stays in Plan mode. */
  planMode: boolean;
};

export type SessionMeta = {
  sessionId: string;
  workspaceRoot: string;
  title: string | null;
  /** True when a person, rather than the first-message heuristic, owns the title. */
  customTitle?: boolean;
  pinned?: boolean;
  archived?: boolean;
  order?: number;
  /** The desktop has attached native grant/snapshot state to this thread. */
  nativeManaged?: boolean;
  createdAt: string;
  updatedAt: string;
  modelId?: string;
  effort?: string;
  mode?: string;
  /** Per-thread output style name; absent falls back to the app-wide choice. */
  outputStyleId?: string;
  /** Present only on a thread started with Orchestrator. Role models override `modelId` and `effort`. */
  orchestrator?: OrchestratorSettings;
  /** The manual model and effort to restore when Orchestrator is switched off. */
  manual?: { modelId?: string; effort?: string };
  /** Present only on a delegated child. Hidden from the session list, shown in its parent's log. */
  delegation?: DelegationPolicy;
  /** A temporary side chat: hidden from the session list, read-only, discarded when closed. */
  sideChat?: boolean;
  /**
   * Tokens this session has used so far, as the providers reported them.
   * `promptTokens` is uncached input. Cache reads and writes are disjoint from it.
   */
  usage?: { promptTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number };
};

/** A retryable deletion receipt. `complete` is also the authoritative tombstone. */
export type DeletionReceipt = {
  receiptId: string;
  sessionIds: string[];
  workspaceRoots: string[];
  nativeManaged: boolean;
  state: "pending" | "complete";
  createdAt: string;
};

type DeletionJournal = { version: 1; deletions: DeletionReceipt[] };

/** The durable compaction record's schema version. Records written before it existed carry no version and read as this one. */
export const COMPACTION_RECORD_VERSION = 1;

type Record_ =
  | { type: "message"; message: ChatMessage }
  /** Delivery survives model-history compaction and process restarts. */
  | { type: "workspaceRestores"; ids: string[] }
  | { type: "item"; item: Record<string, unknown> }
  | { type: "toolStarted"; id: string; replay?: "safe" }
  /** Written once, at child creation, so the policy survives even without the index. */
  | { type: "delegation"; delegation: DelegationPolicy }
  /** A turn ended asking the user; `questionSettled` closes it. */
  | { type: "question"; question: PendingQuestion }
  | { type: "questionSettled"; userInputId: string }
  /** Accepted steering is durable before its model-history boundary. */
  | { type: "steer"; steering: PendingSteer }
  | { type: "steerSettled"; itemIds: string[] }
  /** One routed turn's decision and the stages it ran. Durable for the thread's audit trail. */
  | { type: "route"; turnId: string; route: RouteRecord }
  /** The Lead's own session for the thread; reset when its model changes. */
  | { type: "leadMessage"; message: ChatMessage }
  | { type: "leadReset" }
  /** A fresh Builder session for one plan, kept across a user question. */
  | { type: "builderStart"; planId: string; plan: OrchestratorPlan }
  | { type: "builderMessage"; planId: string; message: ChatMessage }
  | { type: "builderEnd"; planId: string }
  /** The model history was compacted: from here on it starts over from these messages. The transcript items stay. */
  | { type: "compaction"; version?: number; messages: ChatMessage[] }
  /** Tool call ids collapsed in the model's request view without altering the saved transcript. */
  | { type: "contextEviction"; callIds: string[] }
  /** Pinned tool outputs or assistant turns preserved across trimming and compaction. */
  | { type: "contextPin"; pins: ContextPin[] }
  /**
   * Enough to reconcile an interruption. A later record for the same turn or
   * call replaces the earlier one. This is not a second transcript.
   */
  | { type: "checkpoint"; checkpoint: Checkpoint };

/** Older journals kept todo_write in model history only. Pair a call with its
 * successful receipt before projecting a card. New journals carry the item
 * itself before the receipt, so that item always wins. */
function legacyChecklistReader() {
  let turnId: string | undefined;
  let canonical = false;
  let openTurnId: string | undefined;
  let recovered: ReturnType<typeof checklistItem> | undefined;
  const pending = new Map<string, ToolCall>();
  return (record: Record_) => {
    const checkpoint = record.type === "checkpoint" && record.checkpoint?.kind === "turn" ? record.checkpoint : undefined;
    if (checkpoint) openTurnId = checkpoint.state === "open" ? checkpoint.turnId : undefined;
    const owner = checkpoint?.turnId ?? (record.type === "item" && record.item.kind === "userMessage" ? record.item.turnId : undefined);
    if (typeof owner === "string" && owner !== turnId) {
      turnId = owner;
      recovered = undefined;
      canonical = false;
      pending.clear();
    }
    if (record.type === "item" && record.item.kind === "taskChecklist" && record.item.turnId === turnId) {
      canonical = true;
      pending.clear();
    }
    if (!turnId || canonical) return;
    if (checkpoint && checkpoint.state !== "open" && recovered) {
      return { ...recovered, status: checkpoint.state === "interrupted" ? "cancelled" : checkpoint.state };
    }
    if (record.type !== "message" && record.type !== "builderMessage" && record.type !== "leadMessage") return;
    const message = record.message;
    if (message.role === "assistant") {
      for (const call of message.toolCalls ?? []) {
        if (call.name === "todo_write") pending.set(call.id, call);
      }
    } else if (message.role === "tool" && pending.size) {
      let update;
      for (const result of message.results) {
        const call = pending.get(result.id);
        pending.delete(result.id);
        if (call && result.name === "todo_write" && !result.isError && result.output?.startsWith("Plan updated (") && Array.isArray(call.input?.todos)) {
          update = checklistItem(turnId, checklistRows(call.input.todos));
        }
      }
      if (update) {
        // Older forks omitted checkpoints. Their work is historical and its
        // terminal outcome is unknown, so retain the rows without a live mark.
        if (openTurnId !== turnId) update.status = "completed";
        recovered = update;
        return update;
      }
    }
  };
}

/** A turn has started, or a later record says how it ended. `open` is the only non-terminal state. */
export type TurnCheckpoint = { kind: "turn"; turnId: string; state: "open" | "completed" | "cancelled" | "failed" | "interrupted" };
/** An approval decision. `pending` means the call had not been decided when the record was written. */
export type ApprovalCheckpoint = { kind: "approval"; turnId: string; callId: string; state: "pending" | "allowed" | "rejected" | "cancelled" | "expired" };
export type Checkpoint = TurnCheckpoint | ApprovalCheckpoint;

const TURN_STATES = new Set<TurnCheckpoint["state"]>(["open", "completed", "cancelled", "failed", "interrupted"]);
const APPROVAL_STATES = new Set<ApprovalCheckpoint["state"]>(["pending", "allowed", "rejected", "cancelled", "expired"]);

const SESSION_ID = /^h-[a-z0-9-]{8,64}$/;
/** Threads whose projected transcript `historyPage` keeps between pages. */
const KEPT_TRANSCRIPTS = 4;

export function harnessDir(): string {
  return process.env.GLITTER_HARNESS_DIR || join(homedir(), ".glitter", "harness");
}

/** How long a writer waits, and the minimum age before checking for a dead index-lock owner. */
const LOCK_WAIT_MS = 5_000;
const LOCK_STALE_MS = 15_000;

/** A stopped or suspended writer still owns its history. Only ESRCH proves it died. */
function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}

/** Fill `into` from an index file's text, or throw when any entry is not a valid thread. */
function parseIndex(contents: string, into: Map<string, SessionMeta>): Map<string, SessionMeta> {
  const raw: unknown = JSON.parse(contents);
  if (!Array.isArray(raw)) throw new Error("Expected an array of sessions.");
  for (const meta of raw) {
    if (!meta || typeof meta !== "object" || typeof meta.sessionId !== "string" || !SESSION_ID.test(meta.sessionId)
      || typeof meta.workspaceRoot !== "string" || typeof meta.createdAt !== "string" || typeof meta.updatedAt !== "string"
      || !(meta.title === null || typeof meta.title === "string")
      || (meta.customTitle !== undefined && typeof meta.customTitle !== "boolean")
      || (meta.pinned !== undefined && typeof meta.pinned !== "boolean")
      || (meta.archived !== undefined && typeof meta.archived !== "boolean")
      || (meta.nativeManaged !== undefined && typeof meta.nativeManaged !== "boolean")
      || (meta.order !== undefined && (typeof meta.order !== "number" || !Number.isSafeInteger(meta.order)))
      || into.has(meta.sessionId)) throw new Error("Invalid or duplicate session metadata.");
    into.set(meta.sessionId, meta as SessionMeta);
  }
  return into;
}

/**
 * The index is shared: the app's agent process and the `glitter` CLI both
 * write it. Each process keeps a parsed copy, re-reads it whenever the file
 * changed on disk, and changes it only under a lock file after re-reading, so
 * neither process overwrites threads the other created.
 */
export class SessionStore {
  private index: Map<string, SessionMeta> | null = null;
  /** The index file's identity when this process last read or wrote it. */
  private indexStamp = "";
  private deletionCache: DeletionJournal | null = null;
  private deletionStamp = "";
  private writes: Promise<unknown> = Promise.resolve();
  private readonly writers = new Set<string>();
  private readonly writerToken = randomUUID();
  /** True while the index in memory came from the backup because the file on disk was unreadable; the next write replaces the file. */
  private restored = false;
  /** Told when the index had to be restored, so the person sees it instead of finding threads missing. */
  onRepair?: (message: string) => void;
  /**
   * The projected transcript of the threads paged most recently, with the
   * identity of the log it came from. "Load earlier messages" asks for one page
   * at a time; without this every page re-read and re-parsed the whole log.
   */
  private readonly transcripts = new Map<string, { stamp: string; items: Array<Record<string, unknown>> }>();

  constructor(readonly root = harnessDir()) {}

  private get sessionsDir() { return join(this.root, "sessions"); }
  private get indexFile() { return join(this.root, "index.json"); }
  private file(sessionId: string) {
    if (!SESSION_ID.test(sessionId)) throw new Error("Invalid session id.");
    return join(this.sessionsDir, `${sessionId}.jsonl`);
  }

  /** Writes run one at a time, in order, so a record never interleaves with another. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.writes.then(work, work);
    this.writes = run.catch(() => {});
    return run;
  }

  /** Resolves when every write queued so far has finished, so a shutdown does not abandon one. */
  settled(): Promise<void> {
    return this.writes.then(() => undefined, () => undefined);
  }

  private get lockFile() { return `${this.indexFile}.lock`; }
  private get backupFile() { return `${this.indexFile}.bak`; }

  private async fileStamp(path: string): Promise<string> {
    try {
      const info = await stat(path);
      return `${info.ino}:${info.size}:${info.mtimeMs}`;
    } catch {
      return "missing";
    }
  }

  private async stampOf(): Promise<string> {
    return this.fileStamp(this.indexFile);
  }

  /** The parsed index, re-read when another process has replaced the file since. */
  private async load(underLock = false): Promise<Map<string, SessionMeta>> {
    if (this.index) {
      const stamp = await this.stampOf();
      if (stamp === this.indexStamp && (stamp !== "missing" || (underLock && this.restored))) return this.index;
    }
    const stamp = await this.stampOf();
    const index = new Map<string, SessionMeta>();
    let contents: string;
    try {
      contents = await readFile(this.indexFile, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`Cannot read the session index at ${this.indexFile}; the session logs have not been changed.`, { cause: error });
      let files: string[];
      try { files = await readdir(this.sessionsDir); }
      catch (directoryError) {
        if ((directoryError as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`Cannot inspect session logs at ${this.sessionsDir}; the session index has not been changed.`, { cause: directoryError });
        files = [];
      }
      if (files.some((file) => file.endsWith(".jsonl"))) {
        // A writer may be between the first log and index, or setting a damaged
        // index aside. Wait for it instead of returning an empty thread list.
        if (!underLock && existsSync(this.lockFile)) return this.locked(() => this.load(true));
        const recovered = await this.recover(`The session index is missing at ${this.indexFile}`);
        if (recovered) { this.indexStamp = stamp; return recovered; }
        throw new Error(`The session index is missing at ${this.indexFile}, but session logs still exist at ${this.sessionsDir}. Restore the index before creating threads.`);
      }
      this.index = index;
      this.indexStamp = "missing";
      this.restored = false;
      return index;
    }
    try {
      parseIndex(contents, index);
    } catch (error) {
      const recovered = await this.recover(`The session index at ${this.indexFile} is corrupt or invalid`);
      if (recovered) { this.indexStamp = stamp; return recovered; }
      throw new Error(`The session index at ${this.indexFile} is corrupt or invalid. It and the session logs have not been changed, and there is no usable backup. Restore the index before creating threads.`, { cause: error });
    }
    this.index = index;
    this.indexStamp = stamp;
    this.restored = false;
    return index;
  }

  /**
   * The last good copy of the index, kept beside it on every write. Used when the
   * index file cannot be read. A stale backup may lack newer threads; their logs
   * are left in place and named in the notice. The damaged file is set aside,
   * never deleted, when the recovered list is saved.
   */
  private async recover(why: string): Promise<Map<string, SessionMeta> | null> {
    let backup: Map<string, SessionMeta>;
    try { backup = parseIndex(await readFile(this.backupFile, "utf8"), new Map()); } catch { return null; }
    this.index = backup;
    this.restored = true;
    let orphans = 0;
    try { orphans = (await readdir(this.sessionsDir)).filter((file) => file.endsWith(".jsonl") && !backup.has(file.slice(0, -6))).length; } catch { /* no logs yet */ }
    this.onRepair?.(`${why}, so the thread list was restored from its last good copy.${orphans ? ` ${orphans} thread${orphans === 1 ? "" : "s"} made since then ${orphans === 1 ? "is" : "are"} not listed; ${orphans === 1 ? "its log is" : "their logs are"} still in ${this.sessionsDir}.` : ""}`);
    return backup;
  }

  /** Hold the cross-process index lock for `work`. Never age out a live writer. */
  private async locked<T>(work: () => Promise<T>): Promise<T> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const candidate = `${this.lockFile}.${randomUUID()}.tmp`;
    await writeFile(candidate, String(process.pid), { mode: 0o600, flag: "wx" });
    try {
      const started = Date.now();
      for (;;) {
        try {
          // Publish an already complete PID; a crash must not leave an empty owner.
          await link(candidate, this.lockFile);
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
          await this.recoverIndexLock();
          if (Date.now() - started > LOCK_WAIT_MS) throw new Error(`Another Glitter process may be holding the session index (${this.lockFile}). Try again. If this persists after quitting every Glitter app and CLI, inspect that lock and its .recovering guard before repairing them.`);
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
      }
      try {
        return await work();
      } finally {
        await rm(this.lockFile, { force: true });
      }
    } finally { await rm(candidate, { force: true }); }
  }

  /**
   * Recovery needs exclusion too: two stale-lock readers must not unlink a
   * replacement live lock using an earlier observation of the dead owner.
   * A crash during recovery leaves this guard behind and fails closed; it is
   * never aged out or guessed dead from an incomplete owner record.
   */
  private async recoverIndexLock(): Promise<void> {
    const age = await stat(this.lockFile).then((info) => Date.now() - info.mtimeMs, () => 0);
    if (age <= LOCK_STALE_MS) return;
    const guard = `${this.lockFile}.recovering`;
    try { await mkdir(guard, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") return; throw error; }
    try {
      const currentAge = await stat(this.lockFile).then((info) => Date.now() - info.mtimeMs, () => 0);
      const pid = Number(await readFile(this.lockFile, "utf8").catch(() => ""));
      if (currentAge > LOCK_STALE_MS && Number.isSafeInteger(pid) && pid > 0 && !processAlive(pid)) {
        await rm(this.lockFile, { force: true });
      }
    } finally { await rmdir(guard); }
  }

  /** Replace the backup atomically so an interrupted copy cannot damage it. */
  private async replaceBackup(source: string): Promise<void> {
    const temporary = `${this.backupFile}.${randomUUID()}.tmp`;
    try {
      await copyFile(source, temporary);
      await rename(temporary, this.backupFile);
    } finally { await rm(temporary, { force: true }); }
  }

  /** Re-read under the lock, apply one change, and write the result. */
  private changeIndex(change: (index: Map<string, SessionMeta>) => void | Promise<void>, scrubBackup = false): Promise<void> {
    return this.locked(async () => {
      const index = new Map(await this.load(true));
      await change(index);
      // The file on disk is only a trusted copy when it was what this process read. A restored index
      // means it was not: keep it aside for inspection and do not let it replace the good backup.
      if (this.restored) {
        try { await rename(this.indexFile, `${this.indexFile}.corrupt-${Date.now()}-${randomUUID()}`); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      } else if (!existsSync(this.backupFile)) {
        // Seed a backup for an older install before its first new-style write.
        await this.replaceBackup(this.indexFile).catch(() => undefined);
      }
      const temporary = `${this.indexFile}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify([...index.values()]), { mode: 0o600 });
      if (scrubBackup) await this.replaceBackup(temporary);
      await rename(temporary, this.indexFile);
      this.index = index;
      this.restored = false;
      this.indexStamp = await this.stampOf();
      // Keep the backup current after the index is committed. If this fails,
      // the prior complete backup remains available and the user is told.
      await this.replaceBackup(this.indexFile).catch(() => this.onRepair?.("The thread list was saved, but its backup could not be updated. Check disk space and permissions."));
    });
  }

  /** Restore under the writer lock as soon as the list is opened, not only after a later change. */
  private async readableIndex(): Promise<Map<string, SessionMeta>> {
    const index = await this.load();
    if (!this.restored) return index;
    await this.changeIndex(() => {});
    return this.load();
  }

  async list(workspaceRoot?: string): Promise<SessionMeta[]> {
    const index = await this.readableIndex();
    const deleted = await this.deletedSessionIds();
    return [...index.values()]
      .filter((meta) => !deleted.has(meta.sessionId))
      .filter((meta) => !workspaceRoot || meta.workspaceRoot === workspaceRoot)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async meta(sessionId: string): Promise<SessionMeta | undefined> {
    if (await this.isDeleted(sessionId)) return undefined;
    return (await this.readableIndex()).get(sessionId);
  }

  private get deletionFile() { return join(this.root, "deletions.json"); }

  private async deletionJournal(): Promise<DeletionJournal> {
    const stamp = await this.fileStamp(this.deletionFile);
    if (this.deletionCache && stamp === this.deletionStamp) return this.deletionCache;
    let raw: string;
    try { raw = await readFile(this.deletionFile, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        const empty: DeletionJournal = { version: 1, deletions: [] };
        this.deletionCache = empty;
        this.deletionStamp = "missing";
        return empty;
      }
      throw error;
    }
    let parsed: DeletionJournal;
    try { parsed = JSON.parse(raw) as DeletionJournal; }
    catch { throw new Error("The thread deletion journal is corrupt; it has not been ignored."); }
    if (parsed.version !== 1 || !Array.isArray(parsed.deletions)) throw new Error("The thread deletion journal is corrupt; it has not been ignored.");
    this.deletionCache = parsed;
    this.deletionStamp = stamp;
    return parsed;
  }

  private async writeDeletionJournal(journal: DeletionJournal): Promise<void> {
    const temporary = `${this.deletionFile}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(journal), { mode: 0o600 });
      await rename(temporary, this.deletionFile);
      this.deletionCache = journal;
      this.deletionStamp = await this.fileStamp(this.deletionFile);
    } finally { await rm(temporary, { force: true }); }
  }

  async beginDeletion(sessionIds: string[], workspaceRoots: string[], nativeManaged: boolean): Promise<DeletionReceipt> {
    return this.locked(async () => {
      const journal = await this.deletionJournal();
      const receipt: DeletionReceipt = { receiptId: `del-${randomUUID()}`, sessionIds: [...new Set(sessionIds)], workspaceRoots: [...new Set(workspaceRoots)], nativeManaged, state: "pending", createdAt: new Date().toISOString() };
      journal.deletions.push(receipt);
      await this.writeDeletionJournal(journal);
      return receipt;
    });
  }

  async completeDeletion(receiptId: string): Promise<DeletionReceipt> {
    return this.locked(async () => {
      const journal = await this.deletionJournal();
      const receipt = journal.deletions.find((entry) => entry.receiptId === receiptId);
      if (!receipt) throw new Error("That thread deletion receipt no longer exists.");
      receipt.state = "complete";
      await this.writeDeletionJournal(journal);
      return receipt;
    });
  }

  async deletionReceipts(): Promise<DeletionReceipt[]> {
    return (await this.deletionJournal()).deletions.filter((receipt) => receipt.state === "complete");
  }

  async deletionReceipt(sessionId: string): Promise<DeletionReceipt | undefined> {
    const deletions = (await this.deletionJournal()).deletions;
    for (let index = deletions.length - 1; index >= 0; index -= 1) if (deletions[index].sessionIds.includes(sessionId)) return deletions[index];
    return undefined;
  }

  async deletedSessionIds(): Promise<Set<string>> {
    return new Set((await this.deletionReceipts()).flatMap((receipt) => receipt.sessionIds));
  }

  async isDeleted(sessionId: string): Promise<boolean> {
    return (await this.deletedSessionIds()).has(sessionId);
  }

  private writerFile(sessionId: string) { return `${this.file(sessionId)}.writer`; }

  /**
   * Acquire before projecting a session, not just before appending: two hosts
   * must never form different model histories from the same starting point.
   * The index lock serializes claim/recovery/release, including dead-owner races.
   */
  acquire(sessionId: string): Promise<boolean> {
    return this.serial(() => this.claimWriter(sessionId));
  }

  private async claimWriter(sessionId: string): Promise<boolean> {
    const path = this.writerFile(sessionId);
    if (this.writers.has(sessionId)) return false;
    return this.locked(async () => {
      let contents: string | undefined;
      try { contents = await readFile(path, "utf8"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      if (contents !== undefined) {
        let owner: unknown;
        try { owner = JSON.parse(contents); } catch { /* refuse an unidentifiable owner */ }
        if (!owner || typeof owner !== "object" || !("pid" in owner) || typeof owner.pid !== "number"
          || !Number.isSafeInteger(owner.pid) || owner.pid <= 0) {
          throw new Error(`This thread's writer lease is unreadable (${path}). Close Glitter and its CLI before repairing it; its history has not been changed.`);
        }
        if (processAlive(owner.pid)) throw new Error("This thread is open in another Glitter process. Close it there (or quit that app or CLI), then reopen it here.");
      }
      await mkdir(this.sessionsDir, { recursive: true, mode: 0o700 });
      const temporary = `${path}.${this.writerToken}.tmp`;
      try {
        // Publish complete ownership atomically, so a crash cannot leave an empty lease.
        await writeFile(temporary, JSON.stringify({ pid: process.pid, token: this.writerToken }), { mode: 0o600 });
        await rename(temporary, path);
      } finally { await rm(temporary, { force: true }); }
      this.writers.add(sessionId);
      return true;
    });
  }

  /** Queued behind all prior writes; a foreign store's release is a no-op. */
  release(sessionId: string): Promise<void> {
    return this.serial(() => this.releaseWriter(sessionId));
  }

  /** Shutdown also retries claims left by an earlier failed close or open. */
  releaseAll(): Promise<void> {
    return this.serial(async () => {
      for (const sessionId of [...this.writers]) await this.releaseWriter(sessionId);
    });
  }

  private async releaseWriter(sessionId: string): Promise<void> {
    const path = this.writerFile(sessionId);
    if (!this.writers.has(sessionId)) return;
    await this.locked(async () => {
      const owner: unknown = JSON.parse(await readFile(path, "utf8"));
      if (!owner || typeof owner !== "object" || !("token" in owner) || owner.token !== this.writerToken) {
        throw new Error("This thread's writer lease changed unexpectedly. Its history has not been changed.");
      }
      await rm(path);
      this.writers.delete(sessionId);
    });
  }

  /** Standalone store mutations also respect an open host's long-lived lease. */
  private async withWriter<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    const acquired = await this.claimWriter(sessionId);
    try { return await work(); }
    finally { if (acquired) await this.releaseWriter(sessionId); }
  }

  create(meta: SessionMeta): Promise<void> {
    return this.serial(() => this.withWriter(meta.sessionId, async () => {
      if (await this.isDeleted(meta.sessionId)) throw new Error("That thread id belongs to a permanently deleted conversation.");
      // The log is created under the lock, after the index is read, so no
      // reader sees a log that its index does not name yet.
      await this.changeIndex(async (index) => {
        await mkdir(this.sessionsDir, { recursive: true, mode: 0o700 });
        await writeFile(this.file(meta.sessionId), "", { mode: 0o600, flag: "a" });
        index.set(meta.sessionId, meta);
      });
    }));
  }

  /**
   * Clone a settled thread's canonical records into a new session, optionally
   * cutting before a turn (`cutTurnId`) or right after one tool call and its
   * tool result (`cutAfterItemId`). The source is never changed. Running state
   * is not copied: an open turn or a pending question refuses the fork,
   * in-progress items become cancelled, and the transient flags a read stamps
   * on tool calls are stripped. The kept records are projected by the normal
   * reader, so compaction, settled steers and tool pairing stay correct up to
   * the cut.
   */
  fork(sourceId: string, meta: SessionMeta, cut?: string | { cutTurnId?: string; cutAfterItemId?: string }): Promise<void> {
    this.file(sourceId);
    this.file(meta.sessionId);
    const cutTurnId = typeof cut === "string" ? cut : cut?.cutTurnId;
    const cutAfterItemId = typeof cut === "object" ? cut?.cutAfterItemId : undefined;
    if (cutTurnId && cutAfterItemId) throw new Error("Choose either a turn or a tool call to branch from.");
    let cutCallId: string | undefined;
    if (cutAfterItemId) {
      const marker = ":tool:";
      const at = cutAfterItemId.lastIndexOf(marker);
      cutCallId = at >= 0 ? cutAfterItemId.slice(at + marker.length) : undefined;
      if (!cutCallId) throw new Error("That tool call cannot be branched from.");
    }
    return this.serial(() => this.withWriter(meta.sessionId, async () => {
      const { question, checkpoint, damaged } = await this.read(sourceId, { requirePresent: true });
      if (damaged) throw new Error("This thread's saved conversation is damaged or unreadable; it cannot be forked.");
      if (question) throw new Error("Finish the pending question before forking this thread.");
      if (checkpoint.turn?.state === "open") throw new Error("Wait for the turn to finish before forking this thread.");
      const kept: Record_[] = [];
      // A turn's user message (and any restore notices) precede its opening
      // checkpoint; hold them so a cut can drop the whole turn, not just its tail.
      let pending: Record_[] = [];
      const flush = () => { for (const record of pending) kept.push(cleanForkRecord(record)); pending = []; };
      let unreadable = 0;
      let badLast = false;
      let foundCut = !cutTurnId && !cutAfterItemId;
      let seenCutItem = false;
      let lastAssistantCalls: ToolCall[] = [];
      const dropCallIds = new Set<string>();
      const toolCallIdOf = (raw: unknown): string | undefined => {
        if (typeof raw !== "string") return undefined;
        const at = raw.lastIndexOf(":tool:");
        return at >= 0 ? raw.slice(at + ":tool:".length) : undefined;
      };
      const recoverChecklist = legacyChecklistReader();
      for await (const line of this.lines(this.file(sourceId))) {
        if (!line.trim()) continue;
        if (badLast) { unreadable += 1; badLast = false; }
        let record: Record_;
        try { record = JSON.parse(line) as Record_; } catch { badLast = true; continue; }
        if (cutTurnId && record.type === "checkpoint" && record.checkpoint?.kind === "turn" && record.checkpoint.state === "open" && record.checkpoint.turnId === cutTurnId) {
          pending = [];
          foundCut = true;
          break;
        }
        if ((record.type === "message" && record.message.role === "user") || record.type === "workspaceRestores") {
          pending.push(record);
          continue;
        }
        flush();
        if (cutAfterItemId && record.type === "message" && record.message.role === "assistant") {
          lastAssistantCalls = record.message.toolCalls ?? [];
        }
        if (cutAfterItemId && record.type === "item" && record.item.itemId === cutAfterItemId && !seenCutItem) {
          seenCutItem = true;
          const idx = lastAssistantCalls.findIndex((call) => call.id === cutCallId);
          if (idx >= 0) {
            for (const sibling of lastAssistantCalls.slice(idx + 1)) dropCallIds.add(sibling.id);
          }
        }
        if (seenCutItem && record.type === "item") {
          const itemCallId = toolCallIdOf(record.item.itemId);
          if (itemCallId && dropCallIds.has(itemCallId)) continue;
        }
        if (cutAfterItemId && seenCutItem && record.type === "message" && record.message.role === "tool" && cutCallId) {
          const hasCut = record.message.results.some((entry) => entry.id === cutCallId);
          if (hasCut) {
            const results = record.message.results.map((entry) => dropCallIds.has(entry.id)
              ? { id: entry.id, name: entry.name, output: "Skipped: branched before this tool call.", isError: true as const }
              : entry);
            const present = new Set(results.map((entry) => entry.id));
            for (const call of lastAssistantCalls) {
              if (!present.has(call.id)) {
                results.push({ id: call.id, name: call.name, output: "Skipped: branched before this tool call.", isError: true as const });
              }
            }
            kept.push(cleanForkRecord({ type: "message", message: { role: "tool", results } }));
            foundCut = true;
            break;
          }
        }
        if (FORK_KEEP.has(record.type)) kept.push(cleanForkRecord(record));
        const checklist = recoverChecklist(record);
        if (checklist) kept.push(cleanForkRecord({ type: "item", item: checklist }));
      }
      if (badLast) unreadable += 1;
      if (unreadable) throw new Error("This thread's saved conversation is damaged or unreadable; it cannot be forked.");
      if (!foundCut) {
        throw new Error(cutAfterItemId
          ? "That tool call is no longer in this thread; it cannot be branched from."
          : "That message is no longer in this thread; it cannot be forked from.");
      }
      flush();
      const filtered = dropCallIds.size
        ? kept.filter((record) => {
          if (record.type !== "item") return true;
          const itemCallId = toolCallIdOf(record.item.itemId);
          return !itemCallId || !dropCallIds.has(itemCallId);
        })
        : kept;
      await this.changeIndex(async (index) => {
        await mkdir(this.sessionsDir, { recursive: true, mode: 0o700 });
        await writeFile(this.file(meta.sessionId), filtered.length ? `${filtered.map((record) => JSON.stringify(record)).join("\n")}\n` : "", { mode: 0o600 });
        index.set(meta.sessionId, meta);
      });
    }));
  }

  update(sessionId: string, patch: Partial<Omit<SessionMeta, "sessionId" | "workspaceRoot" | "createdAt">>): Promise<void> {
    return this.serial(() => this.withWriter(sessionId, async () => {
      if (!(await this.load()).has(sessionId)) return;
      await this.changeIndex((index) => {
        const meta = index.get(sessionId);
        if (meta) index.set(sessionId, { ...meta, ...patch, updatedAt: new Date().toISOString() });
      });
    }));
  }

  /**
   * Append on a fresh line. A crash can leave a torn last line with no trailing
   * newline; appending straight into it would merge two records into one
   * unreadable line and lose both. Heal the boundary first.
   */
  private async appendLines(sessionId: string, payload: string): Promise<void> {
    const path = this.file(sessionId);
    let prefix = "";
    try {
      const handle = await open(path, "r");
      try {
        const { size } = await handle.stat();
        if (size > 0) {
          const last = Buffer.alloc(1);
          await handle.read(last, 0, 1, size - 1);
          if (last[0] !== 0x0a) prefix = "\n";
        }
      } finally {
        await handle.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await appendFile(path, prefix + payload, { mode: 0o600 });
  }

  append(sessionId: string, records: Record_[]): Promise<void> {
    if (!records.length) return Promise.resolve();
    // Tool screenshots belong to the live context, not an ever-growing JSONL
    // log. A resumed turn gets an explicit omission note and can recapture.
    const durable = records.map((record): Record_ => {
      if (record.type !== "message" || record.message.role !== "tool" || !record.message.results.some((result) => result.images?.length)) return record;
      return {
        ...record,
        message: {
          ...record.message,
          results: record.message.results.map((result) => result.images?.length
            ? { ...result, output: `${result.output}\n[Tool image omitted from saved history. Capture a new image if it is needed.]`, images: undefined }
            : result),
        },
      };
    });
    return this.serial(() => this.withWriter(sessionId, async () => {
      await mkdir(this.sessionsDir, { recursive: true, mode: 0o700 });
      await this.appendLines(sessionId, durable.map((record) => `${JSON.stringify(record)}\n`).join(""));
    }));
  }

  /**
   * Settle a crash's unanswered tool calls once. Under the write lock, re-read
   * the tail: if a concurrent resume already recorded these results, skip. The
   * filler says exactly what happened — never started, a safe read, or an
   * unknown outcome — so the canonical history stays model-valid and truthful.
   */
  async appendInterruptedResults(sessionId: string, results: Array<{ id: string; name: string; output: string; isError?: boolean }>): Promise<boolean> {
    if (!results.length) return false;
    return this.serial(() => this.withWriter(sessionId, async () => {
      const { messages } = await this.read(sessionId);
      const last = messages.at(-1);
      const ids = new Set(results.map((result) => result.id));
      if (last?.role !== "assistant" || !last.toolCalls?.some((call) => ids.has(call.id))) return false;
      const message: ChatMessage = { role: "tool", results };
      await this.appendLines(sessionId, `${JSON.stringify({ type: "message", message })}\n`);
      return true;
    }));
  }

  private steerMessage(steer: PendingSteer): ChatMessage {
    const content: ContentPart[] = [];
    if (steer.text.trim()) content.push({ type: "text", text: steer.text });
    for (const image of steer.images ?? []) content.push({ type: "image", mediaType: image.mediaType, data: image.base64Data });
    return { role: "user", content };
  }

  /** Complete log lines, reassembled across stream chunks; a torn tail is yielded as its own line. */
  private async *lines(path: string, maxBytes?: number): AsyncGenerator<string> {
    let fragments: string[] = [];
    let bytes = 0;
    for await (const value of createReadStream(path, { encoding: "utf8" })) {
      const chunk = String(value);
      if (maxBytes !== undefined) {
        bytes += Buffer.byteLength(chunk);
        if (bytes > maxBytes) throw new Error(`This thread is too large to read (over ${Math.floor(maxBytes / (1024 * 1024))} MiB of saved records).`);
      }
      let from = 0;
      for (;;) {
        const end = chunk.indexOf("\n", from);
        if (end < 0) break;
        const last = chunk.slice(from, end);
        yield fragments.length ? [...fragments, last].join("") : last;
        fragments = [];
        from = end + 1;
      }
      if (from < chunk.length) fragments.push(chunk.slice(from));
    }
    if (fragments.length) yield fragments.join("");
  }

  /** Messages for the model and items for the transcript. A torn last line (a crash mid-write) is skipped. */
  async read(sessionId: string, options?: { maxBytes?: number; requirePresent?: boolean }): Promise<{ messages: ChatMessage[]; items: Array<Record<string, unknown>>; workspaceRestoreIds?: string[]; evictedToolIds?: string[]; pinnedContext?: ContextPin[]; steering?: PendingSteer[]; question?: PendingQuestion; delegation?: DelegationPolicy; routes?: Array<{ turnId: string; route: RouteRecord }>; leadMessages?: ChatMessage[]; builder?: BuilderSessionRecord; damaged?: { lines: number; tornTail: boolean }; checkpoint: { turn?: TurnCheckpoint; approvals: ApprovalCheckpoint[] } }> {
    const path = this.file(sessionId);
    if (await this.isDeleted(sessionId)) {
      if (options?.requirePresent) throw new Error("This thread's saved conversation has been deleted.");
      return { messages: [], items: [], checkpoint: { approvals: [] } };
    }
    if (!existsSync(path)) {
      if (options?.requirePresent) throw new Error("This thread's saved conversation is unavailable.");
      return { messages: [], items: [], checkpoint: { approvals: [] } };
    }
    const logIdentity = await this.logStamp(path);
    let question: PendingQuestion | undefined;
    let delegation: DelegationPolicy | undefined;
    const messages: ChatMessage[] = [];
    const workspaceRestoreIds = new Set<string>();
    let evictedToolIds: string[] = [];
    let pinnedContext: ContextPin[] = [];
    const leadMessages: ChatMessage[] = [];
    let builder: BuilderSessionRecord | undefined;
    const builderObservations = new Map<string, StoredBuilderObservation>();
    const items = new Map<string, Record<string, unknown>>();
    const steering = new Map<string, PendingSteer>();
    const routes: Array<{ turnId: string; route: RouteRecord }> = [];
    const started = new Set<string>();
    const safeReplay = new Set<string>();
    let turn: TurnCheckpoint | undefined;
    const approvals = new Map<string, ApprovalCheckpoint>();
    // Keep at most one unparsed record in memory, not the entire JSONL file.
    // Delay classifying a bad line until a later nonblank line proves that it
    // was not the final (possibly torn) record.
    let unreadable = 0;
    let badLast = false;
    const recoverChecklist = legacyChecklistReader();
    const project = (line: string) => {
      if (!line.trim()) return;
      if (badLast) { unreadable += 1; badLast = false; }
      let record: Record_;
      try { record = JSON.parse(line) as Record_; } catch { badLast = true; return; }
      const checklist = recoverChecklist(record);
      if (checklist) items.set(checklist.itemId, checklist);
      if (record.type === "message") messages.push(record.message);
      else if (record.type === "workspaceRestores" && Array.isArray(record.ids)) {
        for (const id of record.ids) if (typeof id === "string") workspaceRestoreIds.add(id);
      }
      else if (record.type === "compaction" && Array.isArray(record.messages)) {
        // A newer schema is reported, not silently applied or dropped: the full
        // pre-compaction history stays, and the reader says an entry was skipped.
        if (record.version !== undefined && record.version !== COMPACTION_RECORD_VERSION) unreadable += 1;
        else {
          messages.splice(0, messages.length, ...record.messages);
          evictedToolIds = [];
        }
      }
      else if (record.type === "contextEviction" && Array.isArray(record.callIds)) {
        const cleaned = new Set<string>();
        for (const id of record.callIds) {
          if (typeof id !== "string") continue;
          const trimmed = id.trim();
          if (!trimmed || trimmed.length > MAX_EVICTION_ID_CHARS || /[\u0000-\u001f\u007f]/.test(trimmed)) continue;
          cleaned.add(trimmed);
          if (cleaned.size >= MAX_CONTEXT_EVICTIONS) break;
        }
        evictedToolIds = [...cleaned];
      }
      else if (record.type === "contextPin" && Array.isArray(record.pins)) {
        const seen = new Set<string>();
        const cleaned: ContextPin[] = [];
        let totalChars = 0;
        for (const raw of record.pins) {
          if (!raw || typeof raw !== "object") continue;
          const id = typeof raw.id === "string" ? raw.id.trim() : "";
          if (!id || id.length > MAX_PIN_ID_CHARS || /[\u0000-\u001f\u007f]/.test(id) || seen.has(id)) continue;
          if (raw.kind !== "tool" && raw.kind !== "assistant") continue;
          if (typeof raw.content !== "string") continue;
          const content = raw.content.length <= MAX_PIN_CHARS
            ? raw.content
            : `${raw.content.slice(0, safePrefixEnd(raw.content, MAX_PIN_CHARS - 64))}\n… [Pinned excerpt truncated at 32,000 chars]`;
          if (totalChars + content.length > MAX_TOTAL_PIN_CHARS) continue;
          const rawLabel = typeof raw.label === "string" ? raw.label.replace(/\s+/g, " ").trim() : "";
          const label = (rawLabel ? rawLabel.slice(0, safePrefixEnd(rawLabel, 120)) : "") || (raw.kind === "tool" ? "Pinned tool" : "Pinned assistant note");
          const tokens = typeof raw.tokens === "number" && Number.isFinite(raw.tokens) && raw.tokens >= 0
            ? Math.floor(raw.tokens)
            : Math.ceil(content.length / 4);
          seen.add(id);
          totalChars += content.length;
          cleaned.push({
            id,
            kind: raw.kind,
            label,
            ...(raw.kind === "tool" && typeof raw.tool === "string" && raw.tool.trim() ? { tool: raw.tool.trim() } : {}),
            ...(raw.kind === "tool" && typeof raw.callId === "string" && raw.callId.trim() ? { callId: raw.callId.trim() } : {}),
            content,
            tokens,
            ...(raw.truncated === true || raw.content.length > MAX_PIN_CHARS ? { truncated: true } : {}),
            ...(typeof raw.carriedOver === "boolean" ? { carriedOver: raw.carriedOver } : {}),
          });
          if (cleaned.length >= MAX_CONTEXT_PINS) break;
        }
        pinnedContext = cleaned;
      }
      else if (record.type === "leadMessage" && record.message) leadMessages.push(record.message);
      else if (record.type === "leadReset") leadMessages.length = 0;
      else if (record.type === "builderStart" && typeof record.planId === "string" && record.plan) {
        builder = { planId: record.planId, plan: record.plan, messages: [] };
        builderObservations.clear();
      }
      else if (record.type === "builderMessage" && builder && record.planId === builder.planId && record.message) builder.messages.push(record.message);
      else if (record.type === "builderEnd" && builder?.planId === record.planId) {
        builder = undefined;
        builderObservations.clear();
      }
      else if (record.type === "steer" && typeof record.steering?.itemId === "string" && typeof record.steering.text === "string") steering.set(record.steering.itemId, record.steering);
      else if (record.type === "steerSettled" && Array.isArray(record.itemIds)) {
        for (const itemId of record.itemIds) {
          const pending = steering.get(itemId);
          if (!pending) continue;
          messages.push(this.steerMessage(pending));
          steering.delete(itemId);
        }
      }
      else if (record.type === "item" && typeof record.item.itemId === "string") {
        items.set(record.item.itemId, record.item);
        if (builder && record.item.kind === "toolCall" && (record.item.status === "completed" || record.item.status === "failed") && record.item.presentation && typeof record.item.presentation === "object" && !Array.isArray(record.item.presentation)) {
          const pres = record.item.presentation as Record<string, unknown>;
          const detail = typeof record.item.failureReason === "string" ? record.item.failureReason : typeof record.item.visibleOutput === "string" ? record.item.visibleOutput : "";
          builderObservations.set(record.item.itemId, {
            ...(typeof pres.path === "string" ? { path: pres.path } : {}),
            ...(typeof pres.command === "string" ? { command: pres.command } : {}),
            ...(typeof pres.exitCode === "number" ? { exitCode: pres.exitCode } : {}),
            ...(typeof pres.oldText === "string" ? { oldText: pres.oldText } : {}),
            ...(typeof pres.newText === "string" ? { newText: pres.newText } : {}),
            ...(record.item.status === "failed" ? { isError: true } : {}),
            ...(detail ? { output: detail.split("\n")[0].slice(0, 300) } : {}),
          });
        }
      }
      else if (record.type === "toolStarted" && typeof record.id === "string") {
        started.add(record.id);
        if (record.replay === "safe") safeReplay.add(record.id);
      }
      else if (record.type === "question" && record.question) question = record.question;
      else if (record.type === "questionSettled" && record.userInputId === question?.userInputId) question = undefined;
      else if (record.type === "delegation" && record.delegation) delegation = record.delegation;
      else if (record.type === "route" && typeof record.turnId === "string" && record.route) routes.push({ turnId: record.turnId, route: record.route });
      else if (record.type === "checkpoint") {
        const checkpoint = record.checkpoint;
        if (checkpoint?.kind === "turn" && typeof checkpoint.turnId === "string" && TURN_STATES.has(checkpoint.state)) turn = checkpoint;
        else if (checkpoint?.kind === "approval" && typeof checkpoint.turnId === "string" && typeof checkpoint.callId === "string" && APPROVAL_STATES.has(checkpoint.state)) approvals.set(checkpoint.callId, checkpoint);
      }
    };
    // Every read is bounded (D5.1): resume, fork, continue, paging and export
    // all project the same log, and an explicit error beats loading an
    // unbounded transcript into memory on relaunch. Callers may pass a
    // smaller cap; none may read past this one.
    for await (const line of this.lines(path, options?.maxBytes ?? MAX_LOG_READ_BYTES)) project(line);
    const tornTail = badLast;
    // A crash mid-tool leaves an assistant message without a result. The marker
    // says the call had started, in every history the thread keeps — the thread's
    // own, the Lead's and the Builder's — so none is told a started call never ran.
    // An approval that never reached toolStarted did not run. Its grant lived only in memory.
    const stamp = (history: ChatMessage[]) => {
      for (const message of history) {
        if (message.role !== "assistant") continue;
        for (const call of message.toolCalls ?? []) {
          if (started.has(call.id)) call.started = true;
          if (safeReplay.has(call.id)) call.replaySafe = true;
          const approval = approvals.get(call.id);
          if (approval && !started.has(call.id)) {
            call.approvalPending = true;
            call.approvalState = approval.state;
          }
        }
      }
    };
    stamp(messages);
    stamp(leadMessages);
    if (builder) {
      stamp(builder.messages);
      if (builderObservations.size) builder.observations = [...builderObservations.values()];
    }
    const projected = [...items.values()];
    await this.keepTranscript(sessionId, path, logIdentity, projected);
    return { messages, items: projected, ...(workspaceRestoreIds.size ? { workspaceRestoreIds: [...workspaceRestoreIds] } : {}), ...(evictedToolIds.length ? { evictedToolIds } : {}), ...(pinnedContext.length ? { pinnedContext } : {}), ...(unreadable || tornTail ? { damaged: { lines: unreadable, tornTail } } : {}), checkpoint: { ...(turn ? { turn } : {}), approvals: [...approvals.values()] }, ...(steering.size ? { steering: [...steering.values()] } : {}), ...(question ? { question } : {}), ...(delegation ? { delegation } : {}), ...(routes.length ? { routes } : {}), ...(leadMessages.length ? { leadMessages } : {}), ...(builder ? { builder } : {}) };
  }

  /**
   * One page of the transcript, newest-first by position. Items are keyed
   * updates, so the page carries each item's last recorded state; `before` is
   * the oldest loaded item id and returns the page immediately older than it.
   * The projection is kept while the log is unchanged (same file, size and
   * modification time), so paging back through an idle thread reads it once.
   */
  async historyPage(sessionId: string, options?: { before?: string; limit?: number }): Promise<{ items: Array<Record<string, unknown>>; exhausted: boolean }> {
    const requested = options?.limit ?? TRANSCRIPT_PAGE_SIZE;
    const limit = Math.min(TRANSCRIPT_PAGE_MAX, Math.max(1, Math.floor(Number.isFinite(requested) ? requested : TRANSCRIPT_PAGE_SIZE)));
    const items = await this.transcript(sessionId);
    const end = options?.before === undefined ? items.length : items.findIndex((item) => item.itemId === options.before);
    if (end < 0) throw new Error("That part of this thread's saved history is unavailable.");
    const start = Math.max(0, end - limit);
    return { items: items.slice(start, end), exhausted: start === 0 };
  }

  /** The log's identity: a write, a rewrite or a replacement each change it. */
  private async logStamp(path: string): Promise<string | null> {
    const info = await stat(path).catch(() => null);
    return info ? `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}` : null;
  }

  /**
   * Keep a thread's projected transcript for `historyPage`, only if no write
   * landed while it was read, so it matches its stamp exactly. A copy, since a
   * reader may replace entries in the array it was handed.
   */
  private async keepTranscript(sessionId: string, path: string, stamp: string | null, items: Array<Record<string, unknown>>) {
    this.transcripts.delete(sessionId);
    if (!stamp || stamp !== await this.logStamp(path)) return;
    this.transcripts.set(sessionId, { stamp, items: items.slice() });
    for (const oldest of this.transcripts.keys()) {
      if (this.transcripts.size <= KEPT_TRANSCRIPTS) break;
      this.transcripts.delete(oldest);
    }
  }

  /** Every transcript item of a thread, from the kept projection while the log is unchanged. */
  private async transcript(sessionId: string): Promise<Array<Record<string, unknown>>> {
    const kept = this.transcripts.get(sessionId);
    // A deleted thread reads as empty, whatever was kept for it.
    if (kept && kept.stamp === await this.logStamp(this.file(sessionId)) && !(await this.isDeleted(sessionId))) {
      this.transcripts.delete(sessionId);
      this.transcripts.set(sessionId, kept);
      return kept.items;
    }
    return (await this.read(sessionId)).items;
  }

  remove(sessionId: string): Promise<void> {
    this.file(sessionId); // Validate before touching the index.
    this.transcripts.delete(sessionId);
    return this.serial(() => this.withWriter(sessionId, async () => {
      await this.changeIndex(async (index) => {
        await rm(this.file(sessionId), { force: true });
        index.delete(sessionId);
      }, true);
    }));
  }
}
