import { createHash } from "node:crypto";
import { constants as fsConstants, existsSync, realpathSync, statSync } from "node:fs";
import { chmod, mkdir, mkdtemp, open, readFile, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { Worker } from "node:worker_threads";
import { checklistRows } from "./checklist.js";
import { IgnoreScope } from "./ignore.js";
import { rankSemantic, semanticDocument, SEMANTIC_MAX_FILES, type SemanticDocument } from "./semantic.js";
import { credentialRoots, spawnIsolated, terminateTree } from "../isolation.js";
import { killShell, readShell, startShell } from "./shells.js";
import type { Subject } from "./permission/grants.js";
import type { UserInputIntent } from "../protocol.js";
import type { Asked, Question } from "./questions.js";
import { dangerGuard, gitControlGuard } from "./permission/guards.js";
import type { Extension } from "./registry.js";
import type { ImagePart, ToolSchema } from "./wire.js";
import { ARTIFACT_RECEIPT_MARKER } from "./context.js";

/**
 * The harness's tools. Every path is resolved against the workspace root and
 * must stay inside it after symlinks are followed; the shell runs under the
 * same OS write sandbox and minimal environment as third-party agents, so it
 * never sees provider keys and cannot write outside the workspace and temp.
 */

export type ToolKind = "read" | "edit" | "shell" | "plan" | "mcp" | "delegate" | "browser" | "web";
export type OffsetUnit = "line" | "match" | "file";

/** The truth a tool produced. Frozen by `runTool` before anyone renders it. */
export type ToolValue =
  | { kind: "read"; path: string; lines: string; offset: number; nextOffset?: number }
  | { kind: "list"; path: string; files: string[]; nextOffset?: number; note?: string }
  | { kind: "grep"; path: string; pattern: string; matches: string[]; nextOffset?: number; note?: string }
  /** Ranked files for a natural-language query, with the lines that earned the rank. */
  | { kind: "semantic"; path: string; query: string; hits: Array<{ path: string; score: number; lines: Array<{ line: number; text: string }> }>; scanned: number; nextOffset?: number; note?: string }
  | { kind: "diff"; path: string; oldText: string; newText: string; created?: boolean; replacements?: number }
  | { kind: "terminal"; command: string; stdout: string; exitCode: number; note?: string }
  /** A background shell: what it printed since the last read, and whether it still runs. */
  | { kind: "process"; shellId: string; command: string; output: string; running: boolean; exitCode?: number; missed?: number; started?: boolean; stopped?: boolean }
  | { kind: "plan"; plan: Array<{ content: string; status: string }> }
  /** Questions for the user: the call waits for their answer, which ends the turn. */
  | { kind: "question"; questions: Question[]; intent?: UserInputIntent }
  /** A tool on an external MCP server; the text is the server's own result. */
  | { kind: "mcp"; server: string; tool: string; text: string; isError?: boolean }
  /** A delegated child agent's final reply. */
  | { kind: "task"; childSessionId: string; summary: string; text: string; failed?: boolean; artifactRefs?: string[]; evidenceRefs?: string[] }
  /** Several independent read-only children, each with its own outcome. */
  | { kind: "explore"; results: Array<{ description: string; childSessionId?: string; text: string; failed?: boolean; stopped?: boolean; capped?: boolean; artifactRefs?: string[]; evidenceRefs?: string[] }> }
  /** The browser's current page and a receipt for the requested action. */
  | { kind: "browser"; path: string; text: string }
  /** A fetched page or a search, as text the model reads. */
  | { kind: "web"; url: string; status: number; text: string }
  /** A separate task offered to the user as a new thread; nothing ran. */
  | { kind: "thread"; title: string }
  /** A notebook cell read or edit (D4.21): the cell index it touched, if any. */
  | { kind: "notebook"; path: string; operation: string; cell?: number; cells: number; text?: string }
  | { kind: "error"; message: string };

/** Replayable card state. Pure: no I/O, no clock, no session. */
export type PresentationMeta = {
  kind: ToolValue["kind"];
  path?: string;
  oldText?: string;
  newText?: string;
  command?: string;
  exitCode?: number;
  truncated?: boolean;
  artifactPath?: string;
  /** Notebook cell index + operation, for timeline cards (D4.21). */
  cellIndex?: number;
  operation?: string;
};

export type ContinuationHint = { tool: string; preserveArgs: Record<string, unknown>; instruction: string };

/** How to ask for the next slice. Present only when the result was cut short. */
export type Continuation = {
  truncated: true;
  hasMore: true;
  strategy: "prefix_lines" | "head_tail_lines";
  nextOffset: number;
  offsetUnit: OffsetUnit;
  originalBytes: number;
  returnedBytes: number;
  maxBytes: number;
  continuationHint: ContinuationHint;
};

/**
 * Three channels. `output` is the only text the model reads. `value` is the
 * typed result. `presentation` is what a card can redraw without touching the disk.
 * `display` is the user's view when it must differ from the model's receipt.
 */
export type ToolOutcome = {
  output: string;
  value: ToolValue;
  presentation: PresentationMeta;
  display?: string;
  isError?: boolean;
  exitCode?: number;
  path?: string;
  command?: string;
  plan?: Array<{ content: string; status: string }>;
  /** Set when the call asks the user: the host ends the turn and completes the call from the answer. */
  question?: Asked;
  continuation?: Continuation;
  /** Deferred tools this call makes callable for the rest of the turn, by advertised name. */
  activate?: readonly string[];
  /** Image evidence produced by a tool, sent to the model with its text result. */
  images?: ImagePart[];
};

const READ_LIMIT_LINES = 2000;
const READ_BUDGET = 24 * 1024;
/** Notebook bounds (D4.21): a read pages cells, a write touches one cell. */
const NOTEBOOK_MAX_CELLS = 5000;
const NOTEBOOK_READ_LIMIT = 100;
const NOTEBOOK_OUTPUT_CHARS = 500;
const NOTEBOOK_SOURCE_CHARS = 8000;
const OUTPUT_LIMIT = 30_000;
const LIST_LIMIT = 500;
const GREP_LIMIT = 200;
const GREP_BUDGET = 16 * 1024;
const GREP_FILE_BYTES = 1024 * 1024;
/** A search that runs longer than this is stopped: a pattern that backtracks can take hours on one long line. */
const GREP_TIMEOUT_MS = 20_000;
/** Files handed to the search thread at once; the walk stops reading ahead as soon as the answer is full. */
const GREP_BATCH = 256;
/** Semantic search (D4.8): hits returned per call, and the character budget that pages them. */
const SEMANTIC_LIMIT = 20;
const SEMANTIC_BUDGET = 16 * 1024;
/** A semantic scan past this many bytes read stops with a note; grep's per-file cap is separate. */
const SEMANTIC_MAX_BYTES = 64 * 1024 * 1024;
/** The most one read or edit loads into memory at once. Larger files are searched or sliced with the shell. */
const TEXT_FILE_MAX_BYTES = 8 * 1024 * 1024;
const BASH_BUDGET = 24 * 1024;
const SHELL_CAPTURE_MAX = 8 * 1024 * 1024;
const SHELL_DEFAULT_MS = 120_000;
/** After a shell exits, how long output already in flight may still arrive before its pipes are let go. */
const SHELL_DRAIN_MS = 200;
/** After a timeout or Stop, the most the call waits for the shell to finish, whatever holds its pipes. */
const SHELL_KILL_CEILING_MS = 3_000;
const SHELL_MAX_MS = 600_000;
const ARTIFACT_DIR = join(".glitter", "tool-output");
/**
 * Retention for spilled tool output (D5.1): every spill writes a new file,
 * so the directory is pruned oldest-first after each write. The caps bound
 * scratch growth without a background sweep; the just-written file is
 * never pruned by its own spill.
 */
export const ARTIFACT_MAX_FILES = 200;
export const ARTIFACT_MAX_BYTES = 64 * 1024 * 1024;
/** Directories a listing or search never walks into. */
const SKIP_DIRS = new Set([".git", "node_modules", ".next", "dist", "build", "target", ".venv", "venv", "__pycache__", ".cache", ".turbo", "coverage", ".glitter"]);

/** What a handler produces before it is rendered, packed and possibly saved to an artifact. */
export type ToolProduced = { value: ToolValue; continuation?: Continuation; activate?: readonly string[]; images?: ImagePart[] };

/**
 * One tool, as an extension contributes it. The host reads only these fields:
 * it never branches on a tool's name.
 */
export type ToolDefinition = {
  schema: ToolSchema;
  /** The permission class the host's gate reads. */
  kind: ToolKind;
  /** Only an exact `true` may overlap another call. */
  concurrencySafe?: boolean;
  /**
   * A promise that re-running this call after an interruption has no side
   * effects, so a missing result is safe to retry. Only pure local reads
   * declare it; edits, shell, MCP, delegation and external calls stay
   * outcome-unknown when a crash leaves no result.
   */
  replay?: "safe";
  /** What the call acts on, for guards and thread grants. Called only after `validate` passed. */
  subject?: (root: string, input: Readonly<Record<string, unknown>>) => Subject;
  /** Kept out of the model's tool list until a tool call activates it. */
  deferred?: boolean;
  /** Why the frozen arguments are refused before any approval card, or undefined. May throw a ToolError. */
  validate?: (root: string, input: Readonly<Record<string, unknown>>) => Promise<string | undefined> | string | undefined;
  run: (root: string, input: Readonly<Record<string, unknown>>, signal?: AbortSignal, context?: ToolContext) => Promise<ToolProduced> | ToolProduced;
};

/** What a handler may know about the call beyond its arguments. */
export type ToolContext = {
  /** The thread is in Turbo (`allowAll`): commands run online without sandbox restrictions. */
  fullAccess?: boolean;
  /** The session the call belongs to, for state that outlives the call (background shells). */
  sessionId?: string;
  /** The session's shell state: its working directory and toolchain environment across calls. */
  shellState?: ShellState;
  /** Settings → Agent' protected paths, which the shell's sandbox cannot write. The defaults when absent. */
  protectedPaths?: readonly string[];
  /** A workspace-relative file the user's `Read(…)` rules deny: search skips it. */
  readDenied?: (path: string) => boolean;
  /** How long a search may run before it is stopped. For tests; the default is 20 seconds. */
  searchTimeoutMs?: number;
  /**
   * Merge tool definitions into the running turn's snapshot table. Ours is the
   * one factory whose tools do not exist when the turn starts — lazy-connected
   * MCP servers — so after a search connects them, their definitions publish
   * here and the model can call them on the next step of the same turn.
   * Publishing overwrites a same-named definition; only the publisher's own
   * names may be sent.
   */
  publishTools?: (definitions: readonly ToolDefinition[], beforeName?: string) => void;
};

/** A thread's shell continuity. The host owns one per live session. */
export type ShellState = { cwd?: string; env?: Record<string, string> };

export const BUILTIN_TOOLS: readonly ToolDefinition[] = [
  {
    schema: {
      name: "read_file",
      description: "Read a text file in the workspace. Returns numbered lines. Use offset and limit (in lines) for large files. A truncated result names the offset to pass next.",
      parameters: { type: "object", properties: { path: { type: "string", description: "Path relative to the workspace root." }, offset: { type: "integer", minimum: 1 }, limit: { type: "integer", minimum: 1 } }, required: ["path"] },
    },
    kind: "read",
    concurrencySafe: true,
    replay: "safe",
    validate: (root, input) => {
      if (!str(input.path).trim()) return "A path is required.";
      confine(root, str(input.path));
      return undefined;
    },
    subject: (root, input) => editSubject(root, input),
    run: (root, input) => readTool(root, input),
  },
  {
    schema: {
      name: "list_files",
      description: "List files under a directory of the workspace, optionally filtered by a glob such as **/*.ts. Skips .git, node_modules, build output and what .gitignore excludes (say how many were left out; include_ignored lists them).",
      parameters: { type: "object", properties: { path: { type: "string", description: "Directory relative to the workspace root. Defaults to the root." }, pattern: { type: "string", description: "Glob relative to that directory." }, include_ignored: { type: "boolean", description: "Also list files .gitignore excludes." }, next_offset: { type: "integer", minimum: 0, description: "File index from a previous truncated listing. Pass it to read the next slice." } } },
    },
    kind: "read",
    concurrencySafe: true,
    replay: "safe",
    validate: (root, input) => {
      if (str(input.path).trim()) confine(root, str(input.path));
      return undefined;
    },
    run: (root, input) => listTool(root, input),
  },
  {
    schema: {
      name: "grep",
      description: "Search file contents with a regular expression. Returns path:line: text for each match. Skips binary files, files over 1 MB and what .gitignore excludes, and says how many; include_ignored searches the ignored ones. A truncated result names next_offset; pass that same next_offset to read the next matches.",
      parameters: { type: "object", properties: { pattern: { type: "string" }, path: { type: "string", description: "Directory or file to search. Defaults to the root." }, include: { type: "string", description: "Glob of files to search, such as *.py." }, ignore_case: { type: "boolean" }, include_ignored: { type: "boolean", description: "Also search files .gitignore excludes." }, next_offset: { type: "integer", minimum: 0, description: "Match index from a previous truncated search. Pass it unchanged to read the next slice." } }, required: ["pattern"] },
    },
    kind: "read",
    concurrencySafe: true,
    replay: "safe",
    validate: (root, input) => {
      if (!str(input.pattern).trim()) return "A pattern is required.";
      if (str(input.path).trim()) confine(root, str(input.path));
      return undefined;
    },
    subject: (root, input) => editSubject(root, input),
    run: (root, input, signal, context) => grepTool(root, input, signal, context),
  },
  {
    schema: {
      name: "codebase_search",
      description: "Find files by meaning, not exact text: rank the workspace against a natural-language query (for example \"where is retry logic for failed connections\") and return the best files with the lines that match. Use for a large codebase when the exact strings are unknown; use grep for exact patterns. Skips what .gitignore excludes (say how many were left out; include_ignored lists them).",
      parameters: { type: "object", properties: { query: { type: "string", description: "What to find, in words." }, path: { type: "string", description: "Directory relative to the workspace root. Defaults to the root." }, pattern: { type: "string", description: "Glob relative to that directory, such as **/*.ts." }, include_ignored: { type: "boolean", description: "Also search files .gitignore excludes." }, next_offset: { type: "integer", minimum: 0, description: "Hit index from a previous truncated result. Pass it to read the next slice." } }, required: ["query"] },
    },
    kind: "read",
    concurrencySafe: true,
    replay: "safe",
    validate: (root, input) => {
      if (!str(input.query).trim()) return "A query is required.";
      if (str(input.path).trim()) confine(root, str(input.path));
      return undefined;
    },
    run: (root, input, signal, context) => semanticTool(root, input, signal, context),
  },
  {
    schema: {
      name: "write_file",
      description: "Create or overwrite a file in the workspace with the given content. Prefer edit_file for changes to an existing file.",
      parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] },
    },
    kind: "edit",
    subject: (root, input) => editSubject(root, input),
    validate: (root, input) => {
      if (!str(input.path).trim()) return "A path is required.";
      confine(root, str(input.path));
      if (typeof input.content !== "string") return "content is required and must be a string.";
      return undefined;
    },
    run: (root, input) => writeTool(root, input),
  },
  {
    schema: {
      name: "edit_file",
      description: "Replace an exact string in a file. old_string must match exactly once unless replace_all is true. Read the file first.",
      parameters: { type: "object", properties: { path: { type: "string" }, old_string: { type: "string" }, new_string: { type: "string" }, replace_all: { type: "boolean" } }, required: ["path", "old_string", "new_string"] },
    },
    kind: "edit",
    subject: (root, input) => editSubject(root, input),
    validate: (root, input) => editProblem(root, input),
    run: (root, input) => editTool(root, input),
  },
  {
    schema: {
      name: "multi_edit",
      description: "Make several exact-string replacements in one file, in order, as one change: either every edit applies or none does. Each old_string is matched against the file as the earlier edits left it, and must match exactly once unless replace_all is true. Prefer it to several edit_file calls on the same file.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          edits: {
            type: "array",
            minItems: 1,
            items: { type: "object", properties: { old_string: { type: "string" }, new_string: { type: "string" }, replace_all: { type: "boolean" } }, required: ["old_string", "new_string"] },
          },
        },
        required: ["path", "edits"],
      },
    },
    kind: "edit",
    subject: (root, input) => editSubject(root, input),
    validate: async (root, input) => (await multiEditPlan(root, input)).problem,
    run: (root, input) => multiEditTool(root, input),
  },
  {
    schema: {
      name: "notebook",
      description: "Read or edit a Jupyter notebook (.ipynb) cell by cell, so other cells, outputs and metadata stay unchanged. operation read returns each cell's type, source and a summary of its outputs (use offset/limit to page through cells). insert adds one cell at index (omit index or -1 to append); replace swaps the source of the cell at index; delete removes the cell at index. cell_type is code, markdown or raw (default code). Do not edit notebooks as raw JSON with edit_file or write_file.",
      parameters: { type: "object", properties: { path: { type: "string" }, operation: { type: "string", enum: ["read", "insert", "replace", "delete"] }, index: { type: "integer" }, cell_type: { type: "string", enum: ["code", "markdown", "raw"] }, source: { type: "string" }, offset: { type: "integer" }, limit: { type: "integer" } }, required: ["path", "operation"] },
    },
    kind: "edit",
    subject: (root, input) => editSubject(root, input),
    validate: (root, input) => validateNotebook(root, input),
    run: (root, input) => notebookTool(root, input),
  },
  {
    schema: {
      name: "bash",
      description: "Run a shell command. The working directory and toolchain environment (PATH, virtualenv, pyenv, nvm, cargo and similar roots) persist between calls in this thread; file tools still resolve from the workspace root. Writes outside the workspace and temp are blocked. The command runs without internet access unless you set network: true, which the user may be asked to approve; set it only for commands that must go online (installing packages, fetching, git push or pull). Set run_in_background: true for a command that keeps running, such as a dev server or a watcher: it returns a shell id at once, and bash_output reads what it has printed.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string" },
          timeout_ms: { type: "integer", minimum: 1000, maximum: SHELL_MAX_MS },
          network: { type: "boolean", description: "The command needs the internet." },
          run_in_background: { type: "boolean", description: "Start the command and return without waiting for it to exit." },
        },
        required: ["command"],
      },
    },
    kind: "shell",
    subject: (_root, input) => ({ kind: "command", command: str(input.command), ...(input.network === true ? { network: true } : {}) }),
    validate: (_root, input) => (str(input.command).trim() ? undefined : "A command is required."),
    run: (root, input, signal, context) => input.run_in_background === true ? startBackground(root, input, context) : shellTool(root, input, signal, context),
  },
  {
    schema: {
      name: "bash_output",
      description: "Read what a background shell (started with bash run_in_background: true) has printed since the last read, and whether it is still running.",
      parameters: { type: "object", properties: { shell_id: { type: "string" } }, required: ["shell_id"] },
    },
    // Reading an approved process's output acts on nothing new.
    kind: "read",
    concurrencySafe: true,
    validate: (_root, input) => (str(input.shell_id).trim() ? undefined : "A shell_id is required."),
    run: (_root, input, _signal, context) => {
      const read = readShell(str(input.shell_id), context?.sessionId ?? "");
      return { value: { kind: "process", shellId: read.id, command: read.command, output: read.output, running: read.running, ...(read.exitCode !== undefined ? { exitCode: read.exitCode } : {}), ...(read.missed ? { missed: read.missed } : {}) } };
    },
  },
  {
    schema: {
      name: "kill_shell",
      description: "Stop a background shell this thread started, and return its last output.",
      parameters: { type: "object", properties: { shell_id: { type: "string" } }, required: ["shell_id"] },
    },
    // Stopping the agent's own background process needs no approval.
    kind: "read",
    validate: (_root, input) => (str(input.shell_id).trim() ? undefined : "A shell_id is required."),
    run: async (_root, input, _signal, context) => {
      const read = await killShell(str(input.shell_id), context?.sessionId ?? "");
      return { value: { kind: "process", shellId: read.id, command: read.command, output: read.output, running: false, ...(read.exitCode !== undefined ? { exitCode: read.exitCode } : {}), stopped: true } };
    },
  },
  {
    schema: {
      name: "todo_write",
      description: "Record the plan for this task as a checklist the user can see. Send the whole list each time; status is pending, in_progress or completed.",
      parameters: { type: "object", properties: { todos: { type: "array", items: { type: "object", properties: { content: { type: "string" }, status: { type: "string", enum: ["pending", "in_progress", "completed"] } }, required: ["content", "status"] } } }, required: ["todos"] },
    },
    kind: "plan",
    run: (_root, input) => planTool(input),
  },
];

/** The built-in tools, the guard every call passes, and the system-prompt guidance that names the tools. */
export const BUILTIN_EXTENSION: Extension = {
  id: "builtin",
  tools: BUILTIN_TOOLS,
  // What a delegated child may use. It is the whole built-in set minus the
  // extensions a child must not touch: skills, MCP, questions and plan review.
  // `delegate` can still hand off once more; the leaf profile cannot.
  profiles: {
    delegate: ["read_file", "list_files", "grep", "codebase_search", "write_file", "edit_file", "multi_edit", "notebook", "bash", "bash_output", "kill_shell", "web_fetch?", "web_search?", "browser?", "todo_write", "task"],
    "delegate-leaf": ["read_file", "list_files", "grep", "codebase_search", "write_file", "edit_file", "multi_edit", "notebook", "bash", "bash_output", "kill_shell", "web_fetch?", "web_search?", "browser?", "todo_write"],
    // Parallel exploration can share the parent's workspace because it cannot
    // write: no shell, edits, MCP, questions or further delegation.
    "delegate-readonly": ["read_file", "list_files", "grep", "codebase_search", "todo_write"],
  },
  guards: [dangerGuard, gitControlGuard],
  prompt: [{
    placement: "stable",
    text: "Work methodically: look before you change anything (list_files, grep, read_file), keep edits minimal and in the project's existing style, and verify with the project's own build or tests (bash) when that is practical. Use edit_file for changes to existing files and write_file only for new files or full rewrites; edit notebooks (.ipynb) with the notebook tool, never as raw JSON. For a task with several steps, keep a checklist with todo_write.",
  }],
};

export class ToolError extends Error {}

export { SEMANTIC_MAX_FILES };

const str = (value: unknown) => (typeof value === "string" ? value : "");
const int = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : undefined);

/**
 * Resolve a model-supplied path inside the workspace. The nearest existing
 * ancestor is canonicalized, so a symlink inside the workspace that points out
 * of it cannot be used to read or write beyond the root.
 */
export function confine(root: string, raw: string): string {
  const canonicalRoot = realpathSync(root);
  const requested = raw.trim() || ".";
  const target = isAbsolute(requested) ? resolve(requested) : resolve(canonicalRoot, requested);
  let existing = target;
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  const real = join(realpathSync(existing), relative(existing, target));
  const rel = relative(canonicalRoot, real);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new ToolError(`${raw} is outside the workspace.`);
  return real;
}

const display = (root: string, path: string) => relative(realpathSync(root), path) || ".";

/** The file a call reads or edits, as a workspace-relative `/` path, so a grant or rule can name it. */
function editSubject(root: string, input: Readonly<Record<string, unknown>>): Subject {
  return { kind: "path", path: display(root, confine(root, str(input.path))).split(sep).join("/") };
}

/** A glob (`**`, `*`, `?`) as an anchored regular expression over `/`-separated paths. */
export function globRegex(glob: string): RegExp {
  let source = "";
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === "*" && glob[index + 1] === "*") {
      source += glob[index + 2] === "/" ? "(?:.*/)?" : ".*";
      index += glob[index + 2] === "/" ? 2 : 1;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  // A bare name (no slash) matches at any depth, like most tools' include globs.
  return new RegExp(glob.includes("/") ? `^${source}$` : `(?:^|/)${source}$`);
}

/** What a walk left out because the project's `.gitignore` excludes it. */
type Ignored = { count: number; examples: string[] };

/**
 * Visit files in name order. A visitor that returns false stops the whole walk,
 * not just its directory. Resolves false when stopped. With an ignore scope the
 * walk skips what `.gitignore` excludes and records it.
 */
async function walk(dir: string, visit: (path: string) => boolean | Promise<boolean>, ignore?: { scope: IgnoreScope; seen: Ignored; root: string }): Promise<boolean> {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return true; }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const path = join(dir, entry.name);
    const isDirectory = entry.isDirectory();
    if (!isDirectory && !entry.isFile()) continue;
    if (isDirectory && SKIP_DIRS.has(entry.name)) continue;
    if (ignore?.scope.ignores(path, isDirectory)) {
      ignore.seen.count += 1;
      if (ignore.seen.examples.length < 4) ignore.seen.examples.push(`${relative(ignore.root, path).split(sep).join("/")}${isDirectory ? "/" : ""}`);
      continue;
    }
    if (isDirectory) {
      const inner = ignore ? { ...ignore, scope: await ignore.scope.into(path) } : undefined;
      if (!(await walk(path, visit, inner))) return false;
    } else if ((await visit(path)) === false) return false;
  }
  return true;
}

/** A sentence for the model naming what a `.gitignore` kept out of a search or listing, or undefined when nothing. */
function ignoredNote(seen: Ignored): string | undefined {
  return seen.count ? `${seen.count} path${seen.count === 1 ? "" : "s"} excluded by .gitignore were left out (${seen.examples.join(", ")}${seen.count > seen.examples.length ? ", …" : ""}). Pass include_ignored: true to include them.` : undefined;
}

/** Drop a dangling UTF-16 surrogate so a cut never splits a character. */
function safeCut(text: string): string {
  if (!text.length) return text;
  const code = text.charCodeAt(text.length - 1);
  return code >= 0xd800 && code <= 0xdbff ? text.slice(0, -1) : text;
}

/** Whole lines from the start, within a character budget. */
function prefixLines(text: string, budget: number): string {
  if (text.length <= budget) return text;
  const cut = text.lastIndexOf("\n", budget);
  return safeCut(cut > 0 ? text.slice(0, cut) : text.slice(0, budget));
}

/** Whole lines from the end, within a character budget. */
function suffixLines(text: string, budget: number): string {
  if (text.length <= budget) return text;
  const start = text.length - budget;
  const cut = text.indexOf("\n", start);
  const slice = cut >= 0 && cut < text.length - 1 ? text.slice(cut + 1) : text.slice(start);
  const lead = slice.charCodeAt(0);
  return lead >= 0xdc00 && lead <= 0xdfff ? slice.slice(1) : slice;
}

/** 45% head and 55% tail, on line boundaries. The omitted middle is not evidence. */
function headTail(text: string, budget: number): { text: string; omitted: number } {
  if (text.length <= budget) return { text, omitted: 0 };
  const head = prefixLines(text, Math.floor(budget * 0.45));
  const tail = suffixLines(text, Math.max(1, budget - head.length - 2));
  const omitted = Math.max(0, text.length - head.length - tail.length);
  return { text: `${head}\n…\n${tail}`, omitted };
}

function definedArgs(input: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (input[key] !== undefined && input[key] !== "") out[key] = input[key];
  return out;
}

/** The model's prose. Continuation instructions are part of the prose, not a side channel. */
export function render(value: ToolValue, continuation?: Continuation): string {
  let text: string;
  switch (value.kind) {
    case "read":
      text = value.lines;
      break;
    case "list":
      text = value.files.length ? value.files.join("\n") : "No files match.";
      if (value.note) text += `\n${value.note}`;
      break;
    case "grep":
      text = value.matches.length ? value.matches.join("\n") : "No matches.";
      if (value.note) text += `\n${value.note}`;
      break;
    case "semantic": {
      if (!value.hits.length) {
        text = `No files match "${value.query}" semantically. Try different words, or use grep for an exact pattern.`;
      } else {
        const rows: string[] = [];
        for (const hit of value.hits) {
          rows.push(`${hit.path} (${hit.score.toFixed(2)})`);
          for (const { line, text: snippet } of hit.lines) rows.push(`  ${line}: ${snippet}`);
        }
        const dirs = [...new Set(value.hits.map((hit) => hit.path.split("/").slice(0, -1).join("/") || "."))].sort();
        text = `${value.hits.length} file${value.hits.length === 1 ? "" : "s"} ranked for "${value.query}" (local lexical search, not exact matches):\n${rows.join("\n")}`;
        text += `\nDirectories: ${dirs.join(", ")}\n${value.scanned} files scanned.`;
      }
      if (value.note) text += `\n${value.note}`;
      break;
    }
    case "diff":
      if (value.replacements != null) text = `Edited ${value.path}${value.replacements > 1 ? ` (${value.replacements} replacements)` : ""}.`;
      else text = `${value.created ? "Created" : "Overwrote"} ${value.path} (${value.newText.split("\n").length} lines).`;
      break;
    case "terminal":
      text = value.stdout.trimEnd() || "(no output)";
      if (text.length > BASH_BUDGET) {
        const fitted = headTail(text, BASH_BUDGET);
        text = `${fitted.text}\n… output truncated (${fitted.omitted} more characters)`;
      }
      if (value.note) text += value.note;
      break;
    case "plan":
      text = `Plan updated (${value.plan.filter((todo) => todo.status === "completed").length} of ${value.plan.length} done).`;
      break;
    case "question":
      text = "Waiting for the user's answer.";
      break;
    case "mcp":
      text = value.text.trim() || (value.isError ? "The MCP server reported an error." : "(no output)");
      break;
    case "task":
      text = value.text;
      break;
    case "explore":
      text = value.results.map((result) => {
        const status = result.stopped ? "stopped" : result.failed ? "failed" : result.capped ? "incomplete (step limit)" : "finished";
        const refs = [
          ...(result.artifactRefs?.length ? [`Artifacts: ${result.artifactRefs.join(", ")}`] : []),
          ...(result.evidenceRefs?.length ? [`Evidence: ${result.evidenceRefs.join(", ")}`] : []),
        ].join("\n");
        return [`${result.description}: ${status}${result.childSessionId ? ` (child session: ${result.childSessionId})` : ""}`, refs, result.text].filter(Boolean).join("\n");
      }).join("\n\n");
      break;
    case "browser":
    case "web":
      text = value.text;
      break;
    case "thread":
      text = `Offered the user a new thread: ${JSON.stringify(value.title)}. It has not started; the user decides whether to start it. Do not do that task here unless the user asks.`;
      break;
    case "notebook":
      text = value.operation === "read"
        ? value.text ?? `${value.cells} cells.`
        : `${value.operation === "insert" ? "Inserted" : value.operation === "replace" ? "Replaced" : "Deleted"} cell ${value.cell} in ${value.path}; ${value.cells} cells now.`;
      break;
    case "process": {
      const status = value.running ? `Shell ${value.shellId} is running.` : `Shell ${value.shellId} exited with code ${value.exitCode ?? 1}.`;
      if (value.started) {
        text = `Started shell ${value.shellId} in the background: ${value.command}\nRead its output with bash_output({ shell_id: "${value.shellId}" }) and stop it with kill_shell when it is no longer needed.`;
        break;
      }
      let body = value.output.trimEnd();
      if (body.length > BASH_BUDGET) {
        const fitted = headTail(body, BASH_BUDGET);
        body = `${fitted.text}\n… output truncated (${fitted.omitted} more characters)`;
      }
      const missed = value.missed ? `… ${value.missed} earlier characters were dropped before they were read.\n` : "";
      text = `${missed}${body || "(no new output)"}\n\n${value.stopped ? `Stopped shell ${value.shellId}.` : status}`;
      break;
    }
    case "error":
      text = value.message;
      break;
  }
  return continuation ? `${text}\n${continuation.continuationHint.instruction}` : text;
}

/** Card state derived only from the value. Safe to run again on replay. */
export function presentationMeta(value: ToolValue): PresentationMeta {
  switch (value.kind) {
    case "read":
    case "list":
      return { kind: value.kind, path: value.path, ...(value.nextOffset != null ? { truncated: true } : {}) };
    case "grep":
      return { kind: "grep", path: value.path, ...(value.nextOffset != null ? { truncated: true } : {}) };
    case "semantic":
      return { kind: "semantic", path: value.path, ...(value.nextOffset != null ? { truncated: true } : {}) };
    case "diff":
      return { kind: "diff", path: value.path, oldText: value.oldText, newText: value.newText };
    case "terminal":
      return { kind: "terminal", command: value.command, exitCode: value.exitCode };
    case "process":
      return { kind: "terminal", command: value.command, ...(value.exitCode !== undefined ? { exitCode: value.exitCode } : {}) };
    case "plan":
      return { kind: "plan" };
    case "question":
      return { kind: "question" };
    case "mcp":
      return { kind: "mcp", path: `${value.server} › ${value.tool}` };
    case "task":
      return { kind: "task" };
    case "explore":
      return { kind: "explore" };
    case "browser":
      return { kind: "browser", path: value.path };
    case "web":
      return { kind: "web", path: value.url };
    case "notebook":
      return { kind: "notebook", path: value.path, ...(value.cell !== undefined ? { cellIndex: value.cell } : {}), ...(value.operation !== undefined ? { operation: value.operation } : {}) };
    case "thread":
      return { kind: "thread" };
    case "error":
      return { kind: "error" };
  }
}

function continuationOf(partial: Omit<Continuation, "truncated" | "hasMore">): Continuation {
  return { truncated: true, hasMore: true, ...partial };
}

/** Deep key-sort, so `{a:1,b:2}` and `{b:2,a:1}` are the same call. */
export function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) out[key] = canonicalize(source[key]);
    return out;
  }
  return value;
}

/**
 * Observe-and-enrich. The second identical call gets a short note; later
 * thresholds name the tool, the run length and the canonical arguments.
 * The label keeps the note from being read as something the user typed.
 */
export function repeatReminder(name: string, count: number, canonicalArgs: string): string | undefined {
  if (count !== 2 && count !== 5 && count !== 8) return undefined;
  const args = canonicalArgs.length > 500 ? `${canonicalArgs.slice(0, 500)}…` : canonicalArgs;
  if (count === 2) return `[harness-repeat] Note from the harness, not the user: ${name} was just called again with the same arguments. Use the result you have, or change the arguments.`;
  return `[harness-repeat] Note from the harness, not the user: ${name} has run ${count} times in a row with the same arguments. Canonical arguments: ${args}. Stop repeating it. Change the arguments or answer from the results you already have.`;
}

export type ExecutionMode = "concurrent" | "exclusive";

/** Only an exact `true` may overlap another call. Anything else, an unknown tool included, runs alone. */
export function executionMode(definition: ToolDefinition | undefined): ExecutionMode {
  return definition?.concurrencySafe === true ? "concurrent" : "exclusive";
}

/**
 * Bounded rolling pool. Concurrent-safe calls overlap up to `limit`. A call
 * that is not exactly safe waits until the pool is idle, then runs alone.
 * Slots are filled in model order and the returned array is in that same order.
 * After `signal` aborts, calls that have not started receive `onAborted`.
 */
export async function scheduleToolCalls<T>(options: {
  safe: readonly boolean[];
  run: (index: number) => Promise<T>;
  onAborted: (index: number) => T;
  signal?: AbortSignal;
  limit?: number;
}): Promise<T[]> {
  const limit = Math.max(1, options.limit ?? 10);
  const results = new Array<T>(options.safe.length);
  const pending = new Map<number, Promise<void>>();
  let cursor = 0;
  const launch = (index: number) => {
    const tracked = options.run(index).then((value) => { results[index] = value; }).finally(() => pending.delete(index));
    pending.set(index, tracked);
  };
  while (cursor < options.safe.length) {
    if (options.signal?.aborted) break;
    const index = cursor;
    if (options.safe[index] !== true) {
      while (pending.size) await Promise.all([...pending.values()]);
      if (options.signal?.aborted) break;
      cursor += 1;
      launch(index);
      await pending.get(index);
      continue;
    }
    while (pending.size >= limit) await Promise.race(pending.values());
    if (options.signal?.aborted) break;
    cursor += 1;
    launch(index);
  }
  if (options.signal?.aborted) {
    for (let index = cursor; index < options.safe.length; index += 1) results[index] = options.onAborted(index);
  }
  while (pending.size) await Promise.all([...pending.values()]);
  return results;
}

/** One path segment. `[A-Za-z0-9._-]` stay; everything else is `~XXXX`, so a slash cannot survive. */
export function encodeSegment(text: string): string {
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    const char = text[index];
    if (code < 128 && /[A-Za-z0-9._-]/.test(char)) out += char;
    else out += `~${code.toString(16).toUpperCase().padStart(4, "0")}`;
  }
  return out;
}

function artifactName(label: string, body: string): string {
  const hash = createHash("sha256").update(label).update("\0").update(body).digest("hex").slice(0, 20);
  let stem = encodeSegment(label).slice(0, 48);
  if (!stem || stem === "." || stem === "..") stem = "out";
  return `${stem}-${hash}.txt`;
}

async function spill(root: string, source: string, body: string): Promise<string | undefined> {
  try {
    const dir = confine(root, ARTIFACT_DIR);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dirname(dir), 0o700);
    await chmod(dir, 0o700);
    // Saved output is scratch for the model, not a change to the project: keep it out of git status and the review.
    const ignore = join(dir, ".gitignore");
    if (!existsSync(ignore)) await writeFile(ignore, "*\n", { encoding: "utf8", mode: 0o600 });
    const name = artifactName(source, body);
    if (name.includes("/") || name.includes("\\") || name === ".." || name === ".") return undefined;
    const path = join(dir, name);
    const rel = relative(dir, path);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return undefined;
    await writeFile(path, body, { encoding: "utf8", mode: 0o600 });
    await chmod(path, 0o600);
    await pruneArtifacts(root, path).catch(() => {});
    return display(root, path).split(sep).join("/");
  } catch {
    return undefined;
  }
}

/**
 * Delete the oldest artifacts until both caps hold. Only regular files
 * directly inside the artifact directory count — subdirectories and the
 * `.gitignore` sentinel are left alone, as is `keep` (the file this spill
 * just wrote). Failures are swallowed: retention must never fail a tool call.
 */
async function pruneArtifacts(root: string, keep: string): Promise<void> {
  const dir = confine(root, ARTIFACT_DIR);
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files: Array<{ path: string; size: number; mtimeMs: number }> = [];
  for (const entry of entries) {
    if (!entry.isFile() || entry.name === ".gitignore") continue;
    const path = join(dir, entry.name);
    const info = await stat(path).catch(() => null);
    if (info?.isFile()) files.push({ path, size: info.size, mtimeMs: info.mtimeMs });
  }
  files.sort((a, b) => a.mtimeMs - b.mtimeMs || a.path.localeCompare(b.path));
  let total = files.reduce((sum, file) => sum + file.size, 0);
  let prunable = files.filter((file) => file.path !== keep);
  let index = 0;
  while (index < prunable.length && (files.length - index > ARTIFACT_MAX_FILES || total > ARTIFACT_MAX_BYTES)) {
    const victim = prunable[index++];
    await unlink(victim.path).catch(() => {});
    total -= victim.size;
  }
}

function sourceLabel(input: Record<string, unknown>): string {
  if (typeof input.command === "string" && input.command.trim()) return `command=${input.command.slice(0, 180)}`;
  if (typeof input.path === "string" && input.path.trim()) return `path=${input.path}`;
  if (typeof input.pattern === "string") return `pattern=${input.pattern}`;
  return "input";
}

function receipt(tool: string, source: string, artifact: string): string {
  return [
    ARTIFACT_RECEIPT_MARKER,
    `Tool: ${tool}`,
    `Source: ${source}`,
    `Artifact: ${artifact}`,
    "Recover the needed facts from this artifact now, before answering. Search this artifact first with bounded rg/grep when available, then read the relevant ranges with read_file(path, offset, limit).",
    "Do not treat this receipt as evidence.]",
  ].join("\n");
}

/** read_file is how saved output is read back, so it pages instead of saving. */
function spillBody(value: ToolValue): string | undefined {
  if (value.kind === "terminal") return value.stdout;
  if (value.kind === "grep") return value.matches.join("\n");
  if (value.kind === "semantic") return value.hits.flatMap((hit) => [`${hit.path} (${hit.score.toFixed(2)})`, ...hit.lines.map(({ line, text }) => `  ${line}: ${text}`)]).join("\n");
  if (value.kind === "list") return value.files.join("\n");
  return undefined;
}

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * The text of a file, or why it is not text the tools may rewrite. Reading,
 * editing and writing all go through a JavaScript string, so a file that is not
 * valid UTF-8 would come back with "\uFFFD" in place of every byte it cannot
 * represent, and the next save would write those in. Refuse it instead. A byte
 * order mark is kept, so a file that has one is saved with it.
 */
function decodeText(buffer: Buffer, label: string): { text: string } | { problem: string } {
  if (buffer.subarray(0, 8000).includes(0)) return { problem: `${label} is a binary file.` };
  try { return { text: UTF8.decode(buffer) }; } catch {
    return { problem: `${label} is not valid UTF-8 (it may be Latin-1 or another encoding). Saving it through this tool would replace the bytes it cannot represent with \uFFFD, so it is left alone. Convert or edit it with bash, such as iconv.` };
  }
}

function tooLarge(label: string, bytes: number): string {
  return `${label} is ${(bytes / (1024 * 1024)).toFixed(1)} MB, over the ${TEXT_FILE_MAX_BYTES / (1024 * 1024)} MB these tools load at once. Print a range with bash, such as sed -n '1,200p', or search it with grep.`;
}

/** A file the edit and write tools may replace: null when it does not exist, else its text or the reason it is off limits. */
async function loadEditable(path: string, label: string): Promise<{ text: string } | { problem: string } | null> {
  const info = await stat(path).catch(() => null);
  if (!info) return null;
  if (info.isDirectory()) return { problem: `${label} is a directory.` };
  if (info.size > TEXT_FILE_MAX_BYTES) return { problem: tooLarge(label, info.size) };
  const buffer = await readFile(path).catch(() => null);
  return buffer ? decodeText(buffer, label) : null;
}

/**
 * A file with Windows line endings throughout is edited with the strings the
 * model sees, which read as plain newlines. Match them to the file, so the edit
 * lands and the endings survive; a mixed file is left as typed and the error
 * says why a multi-line match may fail.
 */
function matchEndings(before: string, oldText: string, newText: string): { oldText: string; newText: string } {
  const crlf = (before.match(/\r\n/g) ?? []).length;
  if (!crlf || crlf !== (before.match(/\n/g) ?? []).length) return { oldText, newText };
  const toCrlf = (text: string) => (text.includes("\r") ? text : text.replace(/\n/g, "\r\n"));
  return oldText.includes("\n") && !oldText.includes("\r") ? { oldText: toCrlf(oldText), newText: toCrlf(newText) } : { oldText, newText };
}

/** Say why an old_string spanning lines is not found when line endings are the likely cause. */
function endingsHint(before: string, oldText: string): string {
  if (!oldText.includes("\n")) return "";
  const crlf = (before.match(/\r\n/g) ?? []).length;
  const lf = (before.match(/\n/g) ?? []).length - crlf;
  if (crlf && lf) return " The file mixes CRLF and LF line endings, so a match across lines must use each line's own ending.";
  if (!crlf && oldText.includes("\r\n")) return " The file uses LF line endings but old_string has CRLF.";
  return "";
}

async function readTool(root: string, input: Record<string, unknown>): Promise<{ value: ToolValue; continuation?: Continuation }> {
  const path = confine(root, str(input.path));
  const info = await stat(path).catch(() => null);
  if (!info) throw new ToolError(`${str(input.path)} does not exist.`);
  if (info.isDirectory()) throw new ToolError(`${str(input.path)} is a directory. Use list_files.`);
  if (info.size > TEXT_FILE_MAX_BYTES) throw new ToolError(tooLarge(str(input.path), info.size));
  const buffer = await readFile(path);
  const decoded = decodeText(buffer, str(input.path));
  if ("problem" in decoded) throw new ToolError(decoded.problem);
  const lines = decoded.text.split("\n");
  const offset = Math.max(1, int(input.offset) ?? 1);
  const limit = Math.min(READ_LIMIT_LINES, int(input.limit) ?? READ_LIMIT_LINES);
  const shown: string[] = [];
  let bytes = 0;
  for (let index = offset - 1; index < lines.length && shown.length < limit; index += 1) {
    let row = `${String(index + 1).padStart(5)}\t${lines[index]}`;
    // One line past the budget (minified code, a saved log) is cut here. Saving it elsewhere would only hand back a file read_file cannot show either.
    if (row.length > READ_BUDGET) row = `${safeCut(row.slice(0, READ_BUDGET))}… [line ${index + 1} cut: ${lines[index].length} characters in all. Search it with grep, or print a range with bash, such as cut -c.]`;
    if (shown.length > 0 && bytes + row.length + 1 > READ_BUDGET) break;
    shown.push(row);
    bytes += row.length + 1;
    if (bytes >= READ_BUDGET) break;
  }
  const next = offset + shown.length;
  const more = next <= lines.length;
  const label = display(root, path);
  const value: ToolValue = { kind: "read", path: label, lines: shown.join("\n"), offset, ...(more ? { nextOffset: next } : {}) };
  const continuation = more ? continuationOf({
    strategy: "prefix_lines",
    nextOffset: next,
    offsetUnit: "line",
    originalBytes: buffer.length,
    returnedBytes: bytes,
    maxBytes: READ_BUDGET,
    continuationHint: {
      tool: "read_file",
      preserveArgs: { ...definedArgs(input, ["path", "limit"]), offset: next },
      instruction: `… ${lines.length - next + 1} more lines; re-run read_file with offset ${next}.`,
    },
  }) : undefined;
  return { value, continuation };
}

async function listTool(root: string, input: Record<string, unknown>): Promise<{ value: ToolValue; continuation?: Continuation }> {
  const dir = confine(root, str(input.path));
  const pattern = str(input.pattern);
  const matcher = pattern ? globRegex(pattern) : null;
  const skip = Math.max(0, int(input.next_offset) ?? 0);
  const found: string[] = [];
  let seen = 0;
  let truncated = false;
  const ignored: Ignored = { count: 0, examples: [] };
  const workspace = realpathSync(root);
  const scope = input.include_ignored === true ? undefined : { scope: await IgnoreScope.at(workspace, dir), seen: ignored, root: workspace };
  await walk(dir, (path) => {
    const rel = relative(dir, path).split(sep).join("/");
    if (matcher && !matcher.test(rel)) return true;
    seen += 1;
    if (seen <= skip) return true;
    if (found.length >= LIST_LIMIT) { truncated = true; return false; }
    found.push(display(root, path).split(sep).join("/"));
    return true;
  }, scope);
  const label = display(root, dir);
  const nextOffset = skip + found.length;
  const note = ignoredNote(ignored);
  const value: ToolValue = { kind: "list", path: label, files: found, ...(truncated ? { nextOffset } : {}), ...(note ? { note } : {}) };
  const body = found.join("\n");
  const continuation = truncated ? continuationOf({
    strategy: "prefix_lines",
    nextOffset,
    offsetUnit: "file",
    originalBytes: body.length,
    returnedBytes: body.length,
    maxBytes: LIST_LIMIT,
    continuationHint: {
      tool: "list_files",
      preserveArgs: { ...definedArgs(input, ["path", "pattern", "include_ignored"]), next_offset: nextOffset },
      instruction: `… more files remain; re-run list_files with next_offset ${nextOffset}.`,
    },
  }) : undefined;
  return { value, continuation };
}

/**
 * The search runs in a worker thread. A pattern such as `(a+)+$` can take hours
 * on one long line, and on this thread that would freeze every conversation the
 * app has open; in a worker it costs one search, which is stopped at a deadline
 * or when the user presses Stop. The worker is plain script, with no imports
 * but Node's own, so it needs no bundling of its own.
 */
const GREP_WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const fs = require("node:fs");
const { pattern, flags, skip, limit, budget } = workerData;
const regex = new RegExp(pattern, flags);
const hits = [];
let seen = 0, bytes = 0, binary = 0, stopped = false;
parentPort.on("message", (message) => {
  if (message.type === "end") { parentPort.postMessage({ type: "result", hits, truncated: stopped, binary }); return; }
  outer: for (const file of message.files) {
    if (stopped) break;
    let buffer;
    try { buffer = fs.readFileSync(file.path); } catch { continue; }
    if (buffer.subarray(0, 8000).includes(0)) { binary += 1; continue; }
    const lines = buffer.toString("utf8").split("\\n");
    for (let index = 0; index < lines.length; index += 1) {
      if (!regex.test(lines[index])) continue;
      seen += 1;
      if (seen <= skip) continue;
      const row = file.label + ":" + (index + 1) + ": " + lines[index].slice(0, 300);
      if (hits.length >= limit || (hits.length > 0 && bytes + row.length + 1 > budget)) { stopped = true; break outer; }
      hits.push(row);
      bytes += row.length + 1;
    }
  }
  parentPort.postMessage({ type: "batch", stopped });
});
`;

type SearchReply = { type: "batch"; stopped: boolean } | { type: "result"; hits: string[]; truncated: boolean; binary: number };

class SearchWorker {
  private readonly worker: Worker;
  private readonly timer: ReturnType<typeof setTimeout>;
  private waiting?: { resolve: (reply: SearchReply) => void; reject: (error: Error) => void };
  private failure?: Error;
  private closed = false;

  constructor(data: { pattern: string; flags: string; skip: number; limit: number; budget: number }, deadlineMs: number, private readonly signal?: AbortSignal) {
    this.worker = new Worker(GREP_WORKER, { eval: true, workerData: data, resourceLimits: { maxOldGenerationSizeMb: 256 } });
    this.worker.on("message", (reply: SearchReply) => { const next = this.waiting; this.waiting = undefined; next?.resolve(reply); });
    this.worker.on("error", (error: unknown) => this.fail(new ToolError(`The search failed: ${error instanceof Error ? error.message : String(error)}`)));
    this.worker.on("exit", () => { if (!this.closed) this.fail(new ToolError("The search stopped unexpectedly.")); });
    this.timer = setTimeout(() => this.fail(new ToolError(`The search ran longer than ${Math.round(deadlineMs / 1000)} s and was stopped. A pattern that repeats a repeat, such as (a+)+, can take that long on one line: simplify it, or narrow path and include.`)), deadlineMs);
    this.timer.unref();
    signal?.addEventListener("abort", this.stop, { once: true });
    if (signal?.aborted) this.stop();
  }

  private readonly stop = () => this.fail(new ToolError("The search was stopped."));

  private fail(error: Error): void {
    if (this.failure || this.closed) return;
    this.failure = error;
    void this.worker.terminate();
    const next = this.waiting;
    this.waiting = undefined;
    next?.reject(error);
  }

  request(message: { type: "files"; files: Array<{ path: string; label: string }> } | { type: "end" }): Promise<SearchReply> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.waiting = { resolve, reject };
      this.worker.postMessage(message);
    });
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.signal?.removeEventListener("abort", this.stop);
    void this.worker.terminate();
  }
}

async function grepTool(root: string, input: Record<string, unknown>, signal?: AbortSignal, context?: ToolContext): Promise<{ value: ToolValue; continuation?: Continuation }> {
  const flags = input.ignore_case === true ? "i" : "";
  try { new RegExp(str(input.pattern), flags); }
  catch (error) { throw new ToolError(`Invalid pattern: ${error instanceof Error ? error.message : String(error)}`); }
  const base = confine(root, str(input.path));
  const include = str(input.include) ? globRegex(str(input.include)) : null;
  const skip = Math.max(0, int(input.next_offset) ?? 0);
  const info = await stat(base).catch(() => null);
  if (!info) throw new ToolError(`${str(input.path)} does not exist.`);
  const ignored: Ignored = { count: 0, examples: [] };
  let tooLarge = 0;
  const workspace = realpathSync(root);
  const scope = input.include_ignored === true ? undefined : { scope: await IgnoreScope.at(workspace, info.isFile() ? dirname(base) : base), seen: ignored, root: workspace };
  const search = new SearchWorker({ pattern: str(input.pattern), flags, skip, limit: GREP_LIMIT, budget: GREP_BUDGET }, context?.searchTimeoutMs ?? GREP_TIMEOUT_MS, signal);
  let result: Extract<SearchReply, { type: "result" }>;
  try {
    let batch: Array<{ path: string; label: string }> = [];
    let stopped = false;
    const flush = async () => {
      if (!batch.length) return;
      const files = batch;
      batch = [];
      const reply = await search.request({ type: "files", files });
      if (reply.type === "batch" && reply.stopped) stopped = true;
    };
    const visit = async (path: string) => {
      if (include && !include.test(path.split(sep).join("/"))) return true;
      const label = display(root, path).split(sep).join("/");
      // A file the user's Read(…) rules deny is not searched either.
      if (context?.readDenied?.(label)) return true;
      const size = await stat(path).then((entry) => entry.size, () => null);
      if (size === null) return true;
      if (size > GREP_FILE_BYTES) { tooLarge += 1; return true; }
      batch.push({ path, label });
      if (batch.length >= GREP_BATCH) { await flush(); if (stopped) return false; }
      return true;
    };
    if (info.isFile()) await visit(base);
    else await walk(base, visit, scope);
    await flush();
    const reply = await search.request({ type: "end" });
    if (reply.type !== "result") throw new ToolError("The search did not finish.");
    result = reply;
  } finally {
    search.close();
  }
  const label = display(root, base);
  const hits = result.hits;
  const truncated = result.truncated;
  const bytes = hits.reduce((sum, row) => sum + row.length + 1, 0);
  const nextOffset = skip + hits.length;
  const notes = [
    ignoredNote(ignored),
    tooLarge ? `${tooLarge} file${tooLarge === 1 ? "" : "s"} over ${GREP_FILE_BYTES / (1024 * 1024)} MB ${tooLarge === 1 ? "was" : "were"} not searched; print a range with bash instead.` : undefined,
    result.binary ? `${result.binary} binary file${result.binary === 1 ? "" : "s"} skipped.` : undefined,
  ].filter(Boolean).join(" ");
  const value: ToolValue = { kind: "grep", path: label, pattern: str(input.pattern), matches: hits, ...(truncated ? { nextOffset } : {}), ...(notes ? { note: notes } : {}) };
  const continuation = truncated ? continuationOf({
    strategy: "prefix_lines",
    nextOffset,
    offsetUnit: "match",
    originalBytes: bytes,
    returnedBytes: bytes,
    maxBytes: GREP_BUDGET,
    continuationHint: {
      tool: "grep",
      preserveArgs: { ...definedArgs(input, ["pattern", "path", "include", "ignore_case", "include_ignored"]), next_offset: nextOffset },
      instruction: `… stopped after ${hits.length} matches in this slice; re-run grep with next_offset ${nextOffset}.`,
    },
  }) : undefined;
  return { value, continuation };
}

/**
 * Semantic search (D4.8): rank the workspace against a natural-language query.
 * It walks exactly as `grep` and `list_files` do — `confine`, `IgnoreScope`,
 * `readDenied`, the same per-file size cap — and builds the index fresh from
 * what that walk yields, so `.gitignore` and cancellation mean the same thing
 * here as in F1.3. Nothing is persisted and no provider is called; see
 * `semantic.ts` for the ranking and its limits.
 */
async function semanticTool(root: string, input: Record<string, unknown>, signal?: AbortSignal, context?: ToolContext): Promise<{ value: ToolValue; continuation?: Continuation }> {
  const query = str(input.query).trim();
  if (!query) throw new ToolError("A query is required.");
  const base = confine(root, str(input.path));
  const matcher = str(input.pattern) ? globRegex(str(input.pattern)) : null;
  const skip = Math.max(0, int(input.next_offset) ?? 0);
  const info = await stat(base).catch(() => null);
  if (!info) throw new ToolError(`${str(input.path)} does not exist.`);
  const workspace = realpathSync(root);
  const ignored: Ignored = { count: 0, examples: [] };
  const scope = input.include_ignored === true ? undefined : { scope: await IgnoreScope.at(workspace, info.isFile() ? dirname(base) : base), seen: ignored, root: workspace };
  const docs: SemanticDocument[] = [];
  let binary = 0;
  let tooLarge = 0;
  let bytes = 0;
  let capped = false;
  const visit = async (path: string) => {
    if (signal?.aborted) throw new ToolError("The search was stopped.");
    const label = display(root, path).split(sep).join("/");
    if (matcher && !matcher.test(relative(base, path).split(sep).join("/"))) return true;
    // A file the user's Read(…) rules deny is not ranked either.
    if (context?.readDenied?.(label)) return true;
    const size = await stat(path).then((entry) => entry.size, () => null);
    if (size === null) return true;
    if (size > GREP_FILE_BYTES) { tooLarge += 1; return true; }
    if (docs.length >= SEMANTIC_MAX_FILES) { capped = true; return false; }
    let buffer: Buffer;
    try { buffer = await readFile(path); } catch { return true; }
    if (buffer.subarray(0, 8000).includes(0)) { binary += 1; return true; }
    bytes += buffer.length;
    if (bytes > SEMANTIC_MAX_BYTES) { capped = true; return false; }
    let text: string;
    try { text = UTF8.decode(buffer); } catch { return true; }
    docs.push(semanticDocument(label, text));
    return true;
  };
  if (info.isFile()) await visit(base);
  else await walk(base, visit, scope);
  if (signal?.aborted) throw new ToolError("The search was stopped.");
  const ranked = rankSemantic(docs, query, skip + SEMANTIC_LIMIT);
  const hits = ranked.slice(skip);
  const truncated = ranked.length > skip + hits.length;
  const body = hits.flatMap((hit) => [`${hit.path} (${hit.score.toFixed(2)})`, ...hit.lines.map(({ line, text }) => `  ${line}: ${text}`)]).join("\n");
  const notes = [
    ignoredNote(ignored),
    tooLarge ? `${tooLarge} file${tooLarge === 1 ? "" : "s"} over ${GREP_FILE_BYTES / (1024 * 1024)} MB ${tooLarge === 1 ? "was" : "were"} not searched; print a range with bash instead.` : undefined,
    binary ? `${binary} binary file${binary === 1 ? "" : "s"} skipped.` : undefined,
    capped ? `The index stopped at ${SEMANTIC_MAX_FILES} files; narrow the path to search the rest.` : undefined,
  ].filter(Boolean).join(" ");
  const label = display(root, base);
  const nextOffset = skip + hits.length;
  const value: ToolValue = { kind: "semantic", path: label, query, hits, scanned: docs.length, ...(truncated ? { nextOffset } : {}), ...(notes ? { note: notes } : {}) };
  const continuation = truncated ? continuationOf({
    strategy: "prefix_lines",
    nextOffset,
    offsetUnit: "file",
    originalBytes: body.length,
    returnedBytes: body.length,
    maxBytes: SEMANTIC_BUDGET,
    continuationHint: {
      tool: "codebase_search",
      preserveArgs: { ...definedArgs(input, ["query", "path", "pattern", "include_ignored"]), next_offset: nextOffset },
      instruction: `… more ranked files remain; re-run codebase_search with next_offset ${nextOffset}.`,
    },
  }) : undefined;
  return { value, continuation };
}

/**
 * Write UTF-8 text to a confined workspace path without following a final-component
 * symlink planted after `confine()` ran. Re-checks confinement after parent directories
 * exist and opens the target with `O_NOFOLLOW`.
 */
export async function writeConfined(root: string, rawPath: string, expectedPath: string, content: string): Promise<void> {
  await mkdir(dirname(expectedPath), { recursive: true });
  const rechecked = confine(root, rawPath);
  if (rechecked !== expectedPath) throw new ToolError(`${rawPath} changed while it was being written.`);
  const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | (fsConstants.O_NOFOLLOW ?? 0);
  let handle;
  try {
    handle = await open(rechecked, flags, 0o666);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ELOOP" || code === "EFTYPE") throw new ToolError(`${rawPath} changed while it was being written.`);
    throw error;
  }
  try {
    await handle.writeFile(content, "utf8");
  } finally {
    await handle.close().catch(() => {});
  }
}

async function writeTool(root: string, input: Record<string, unknown>): Promise<{ value: ToolValue }> {
  const rawPath = str(input.path);
  const path = confine(root, rawPath);
  if (!rawPath.trim()) throw new ToolError("A path is required.");
  const existing = await loadEditable(path, rawPath);
  if (existing && "problem" in existing) throw new ToolError(existing.problem);
  const existed = existing !== null || existsSync(path);
  const oldText = existing?.text ?? "";
  if (typeof input.content !== "string") throw new ToolError("content is required and must be a string.");
  const newText = input.content;
  await writeConfined(root, rawPath, path, newText);
  return { value: { kind: "diff", path: display(root, path), oldText, newText, created: !existed } };
}

/** Why these exact strings cannot be applied to the file's current text. */
function editProblemText(pathLabel: string, before: string | null, input: Record<string, unknown>): string | undefined {
  if (before == null) return `${pathLabel} does not exist. Use write_file to create it.`;
  if (typeof input.old_string !== "string" || typeof input.new_string !== "string") return "old_string and new_string are required and must be strings.";
  if (!input.old_string) return "old_string is empty. Use write_file to create or replace a whole file.";
  const oldText = matchEndings(before, input.old_string, input.new_string).oldText;
  const count = before.split(oldText).length - 1;
  if (count === 0) return `old_string was not found in ${pathLabel}. Read the file and copy the text exactly, including whitespace.${endingsHint(before, input.old_string)}`;
  if (count > 1 && input.replace_all !== true) return `old_string matches ${count} places in ${pathLabel}. Add surrounding lines to make it unique, or set replace_all.`;
  return undefined;
}

/** Why an edit cannot be applied, or undefined when the frozen strings are safe to run. Reads the file; does not write it. */
export async function editProblem(root: string, input: Record<string, unknown>): Promise<string | undefined> {
  const path = confine(root, str(input.path));
  const loaded = await loadEditable(path, str(input.path));
  if (loaded && "problem" in loaded) return loaded.problem;
  return editProblemText(str(input.path), loaded?.text ?? null, input);
}

/**
 * Parse a tool's arguments once, before anyone is asked to approve them.
 * The returned object is what the approval card shows and what the handler runs.
 * An error means the call is refused without a card.
 */
export async function prepareTool(definition: ToolDefinition, root: string, input: Record<string, unknown>): Promise<{ input: Record<string, unknown>; error?: string }> {
  if (typeof input._unparsed === "string") {
    return { input: Object.freeze({ ...input }), error: "The tool arguments were cut off and are not valid JSON. Re-issue the call with complete arguments." };
  }
  const frozen = Object.freeze({ ...input });
  try {
    const error = await definition.validate?.(root, frozen);
    if (error) return { input: frozen, error };
  } catch (error) {
    return { input: frozen, error: error instanceof Error ? error.message : String(error) };
  }
  return { input: frozen };
}

const MULTI_EDIT_MAX = 100;

/** Apply every edit to the text in memory, or say which one fails and why. Nothing is written. */
async function multiEditPlan(root: string, input: Readonly<Record<string, unknown>>): Promise<{ problem?: string; before?: string; after?: string; count?: number; path?: string }> {
  if (!str(input.path).trim()) return { problem: "A path is required." };
  const path = confine(root, str(input.path));
  const edits = Array.isArray(input.edits) ? input.edits as Array<Record<string, unknown>> : null;
  if (!edits?.length) return { problem: "edits must be a non-empty list of { old_string, new_string }." };
  if (edits.length > MULTI_EDIT_MAX) return { problem: `At most ${MULTI_EDIT_MAX} edits in one call.` };
  const loaded = await loadEditable(path, str(input.path));
  if (loaded && "problem" in loaded) return { problem: loaded.problem };
  const before = loaded?.text ?? null;
  let text = before;
  let count = 0;
  for (const [index, edit] of edits.entries()) {
    const problem = editProblemText(str(input.path), text, edit ?? {});
    if (problem) return { problem: `Edit ${index + 1} of ${edits.length}: ${problem}` };
    const { oldText, newText } = matchEndings(text!, str(edit.old_string), str(edit.new_string));
    count += edit.replace_all === true ? text!.split(oldText).length - 1 : 1;
    text = edit.replace_all === true ? text!.split(oldText).join(newText) : text!.replace(oldText, () => newText);
  }
  return { before: before ?? "", after: text ?? "", count, path };
}

async function multiEditTool(root: string, input: Readonly<Record<string, unknown>>): Promise<{ value: ToolValue }> {
  const plan = await multiEditPlan(root, input);
  if (plan.problem || plan.path == null) throw new ToolError(plan.problem ?? "The edits could not be applied.");
  await writeConfined(root, str(input.path), plan.path, plan.after!);
  return { value: { kind: "diff", path: display(root, plan.path), oldText: plan.before!, newText: plan.after!, replacements: plan.count } };
}

type NotebookCell = { cell_type?: unknown; source?: unknown; metadata?: unknown; outputs?: unknown; execution_count?: unknown; id?: unknown; [key: string]: unknown };
type NotebookDocument = { cells: NotebookCell[]; metadata?: unknown; nbformat?: unknown; nbformat_minor?: unknown; [key: string]: unknown };

function notebookProblem(rawPath: string, text: string): string | undefined {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return `${rawPath} is not valid JSON, so it is not a notebook this tool can edit safely. Leave it to read_file or bash.`; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return `${rawPath} is not a notebook (expected a JSON object with a cells list).`;
  const doc = parsed as NotebookDocument;
  if (!Array.isArray(doc.cells)) return `${rawPath} is not a notebook (no cells list).`;
  if (doc.cells.length > NOTEBOOK_MAX_CELLS) return `${rawPath} has ${doc.cells.length} cells, over the ${NOTEBOOK_MAX_CELLS} this tool loads at once.`;
  for (const [index, cell] of doc.cells.entries()) {
    if (!cell || typeof cell !== "object" || Array.isArray(cell)) return `${rawPath} cell ${index} is not an object, so the notebook is left unchanged.`;
    const type = cell.cell_type;
    if (type !== "code" && type !== "markdown" && type !== "raw") return `${rawPath} cell ${index} has an unknown cell_type, so the notebook is left unchanged.`;
    const source = cell.source;
    if (!(typeof source === "string" || (Array.isArray(source) && source.every((part) => typeof part === "string")))) return `${rawPath} cell ${index} source is neither a string nor a list of strings, so the notebook is left unchanged.`;
  }
  return undefined;
}

async function loadNotebook(root: string, input: Readonly<Record<string, unknown>>): Promise<{ problem?: string; path: string; label: string; text?: string; doc?: NotebookDocument }> {
  const rawPath = str(input.path);
  if (!rawPath.trim()) return { problem: "A path is required.", path: "", label: rawPath };
  const path = confine(root, rawPath);
  const loaded = await loadEditable(path, rawPath);
  if (!loaded) return { problem: `${rawPath} does not exist. Use write_file to create it, or check the path.`, path, label: rawPath };
  if ("problem" in loaded) return { problem: loaded.problem, path, label: rawPath };
  const problem = notebookProblem(rawPath, loaded.text);
  if (problem) return { problem, path, label: rawPath };
  return { path, label: rawPath, text: loaded.text, doc: JSON.parse(loaded.text) as NotebookDocument };
}

function cellText(cell: NotebookCell): string {
  return Array.isArray(cell.source) ? cell.source.join("") : typeof cell.source === "string" ? cell.source : "";
}

function toSourceLines(source: string): string[] {
  if (!source) return [];
  // nbformat line form: lines split after each "\n", so joining reproduces
  // the source exactly and a trailing newline adds no empty element.
  const lines: string[] = [];
  let at = 0;
  while (at < source.length) {
    const end = source.indexOf("\n", at);
    if (end === -1) { lines.push(source.slice(at)); break; }
    lines.push(source.slice(at, end + 1));
    at = end + 1;
  }
  return lines;
}

function summarizeOutputs(cell: NotebookCell): string {
  if (cell.cell_type !== "code" || !Array.isArray(cell.outputs) || !cell.outputs.length) return "";
  const parts: string[] = [];
  for (const entry of cell.outputs as Array<Record<string, unknown>>) {
    if (!entry || typeof entry !== "object") continue;
    const type = typeof entry.output_type === "string" ? entry.output_type : "output";
    let body = "";
    if (type === "stream") body = Array.isArray(entry.text) ? entry.text.join("") : typeof entry.text === "string" ? entry.text : "";
    else if (type === "error") body = [entry.ename, entry.evalue].filter((part) => typeof part === "string" && part).join(": ");
    else {
      const data = entry.data && typeof entry.data === "object" ? entry.data as Record<string, unknown> : null;
      const candidate = data?.["text/plain"];
      body = Array.isArray(candidate) ? candidate.join("") : typeof candidate === "string" ? candidate : "";
    }
    body = body.replace(/\s+/g, " ").trim().slice(0, NOTEBOOK_OUTPUT_CHARS);
    parts.push(body ? `${type}: ${body}` : type);
  }
  return parts.length ? ` outputs: ${parts.join("; ")}` : "";
}

function newCell(cellType: string, source: string): NotebookCell {
  const cell: NotebookCell = { cell_type: cellType, metadata: {}, source: toSourceLines(source) };
  if (cellType === "code") { cell.outputs = []; cell.execution_count = null; }
  return cell;
}

function notebookIndex(input: Readonly<Record<string, unknown>>): number | undefined {
  const value = input.index;
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

function notebookReadPage(doc: NotebookDocument, input: Readonly<Record<string, unknown>>): string {
  const total = doc.cells.length;
  const offsetRaw = typeof input.offset === "number" && Number.isInteger(input.offset) ? input.offset : 0;
  const offset = Math.min(Math.max(offsetRaw, 0), total);
  const limitRaw = typeof input.limit === "number" && Number.isInteger(input.limit) ? input.limit : NOTEBOOK_READ_LIMIT;
  const limit = Math.min(Math.max(limitRaw, 1), NOTEBOOK_READ_LIMIT);
  const end = Math.min(total, offset + limit);
  const lines: string[] = [`${total} cells (showing ${offset}..${end - 1})`];
  for (let index = offset; index < end; index += 1) {
    const cell = doc.cells[index];
    const type = typeof cell.cell_type === "string" ? cell.cell_type : "unknown";
    const source = cellText(cell);
    lines.push(``, `[cell ${index} · ${type}]`);
    lines.push(source ? source.replace(/\n$/, "") : "(empty)");
    const summary = summarizeOutputs(cell);
    if (summary) lines.push(summary.trim());
  }
  if (end < total) lines.push("", `… ${total - end} more cells; re-run notebook with operation read, offset ${end}.`);
  return lines.join("\n");
}

async function validateNotebook(root: string, input: Readonly<Record<string, unknown>>): Promise<string | undefined> {
  const operation = str(input.operation);
  if (!["read", "insert", "replace", "delete"].includes(operation)) return "operation must be read, insert, replace or delete.";
  const loaded = await loadNotebook(root, input);
  if (loaded.problem) return loaded.problem;
  const doc = loaded.doc!;
  const index = notebookIndex(input);
  if (operation === "replace" || operation === "delete") {
    if (index === undefined) return `${operation} needs an integer index.`;
    if (index < 0 || index >= doc.cells.length) return `Cell index ${index} is out of range; the notebook has ${doc.cells.length} cells (0..${doc.cells.length - 1}).`;
  }
  if (operation === "insert" && index !== undefined && index !== -1 && (index < 0 || index > doc.cells.length)) {
    return `Insert index ${index} is out of range; use 0..${doc.cells.length}, or -1 to append.`;
  }
  if (operation === "insert" || operation === "replace") {
    if (typeof input.source !== "string") return `${operation} needs a source string.`;
    if (input.source.length > NOTEBOOK_SOURCE_CHARS) return `Cell source is ${input.source.length} characters, over the ${NOTEBOOK_SOURCE_CHARS} this tool accepts. Split it across cells.`;
    const cellType = input.cell_type === undefined ? "code" : str(input.cell_type);
    if (!["code", "markdown", "raw"].includes(cellType)) return "cell_type must be code, markdown or raw.";
  }
  return undefined;
}

async function notebookTool(root: string, input: Readonly<Record<string, unknown>>): Promise<{ value: ToolValue }> {
  const operation = str(input.operation);
  const loaded = await loadNotebook(root, input);
  if (loaded.problem || !loaded.doc) throw new ToolError(loaded.problem ?? "The notebook could not be loaded.");
  const doc = loaded.doc;
  const label = display(root, loaded.path);
  if (operation === "read") {
    return { value: { kind: "notebook", path: label, operation, cells: doc.cells.length, text: notebookReadPage(doc, input) } };
  }
  // Re-derive the plan from the same guards validate used, so run never lands
  // an edit validate would have refused.
  const problem = await validateNotebook(root, input);
  if (problem) throw new ToolError(problem);
  const index = notebookIndex(input);
  let cell: number | undefined;
  if (operation === "insert") {
    const at = index === undefined || index === -1 ? doc.cells.length : index;
    doc.cells.splice(at, 0, newCell(input.cell_type === undefined ? "code" : str(input.cell_type), str(input.source)));
    cell = at;
  } else if (operation === "replace") {
    const target = doc.cells[index!];
    const keepType = typeof input.cell_type === "string" && input.cell_type ? str(input.cell_type) : typeof target.cell_type === "string" ? target.cell_type : "code";
    const replaced = newCell(keepType, str(input.source));
    // A replace changes source only: the cell keeps its identity, metadata and
    // (for code) its outputs and execution count.
    if (typeof target.id === "string") replaced.id = target.id;
    if (target.metadata && typeof target.metadata === "object") replaced.metadata = target.metadata;
    if (keepType === "code") {
      replaced.outputs = Array.isArray(target.outputs) ? target.outputs : [];
      replaced.execution_count = typeof target.execution_count === "number" ? target.execution_count : null;
    }
    doc.cells[index!] = replaced;
    cell = index;
  } else if (operation === "delete") {
    doc.cells.splice(index!, 1);
    cell = index;
  }
  const after = `${JSON.stringify(doc, null, 1)}\n`;
  await writeConfined(root, str(input.path), loaded.path, after);
  return { value: { kind: "notebook", path: label, operation, cell, cells: doc.cells.length } };
}

async function editTool(root: string, input: Record<string, unknown>): Promise<{ value: ToolValue }> {
  const rawPath = str(input.path);
  const path = confine(root, rawPath);
  const loaded = await loadEditable(path, rawPath);
  if (loaded && "problem" in loaded) throw new ToolError(loaded.problem);
  const before = loaded?.text ?? null;
  const problem = editProblemText(rawPath, before, input);
  if (problem) throw new ToolError(problem);
  const { oldText, newText } = matchEndings(before!, str(input.old_string), str(input.new_string));
  const count = (before ?? "").split(oldText).length - 1;
  const after = input.replace_all === true ? (before ?? "").split(oldText).join(newText) : (before ?? "").replace(oldText, () => newText);
  await writeConfined(root, rawPath, path, after);
  return { value: { kind: "diff", path: display(root, path), oldText: before ?? "", newText: after, replacements: count } };
}

/**
 * Toolchain variables a thread's shell may carry to its next call. Credentials,
 * loader hooks and shell start-up variables are never captured or reapplied.
 */
const SHELL_ENV = [
  "PATH", "VIRTUAL_ENV", "PYTHONPATH", "PYTHONHOME", "PIP_REQUIRE_VIRTUALENV",
  "CONDA_PREFIX", "CONDA_DEFAULT_ENV", "NVM_BIN", "NVM_DIR", "NODE_PATH",
  "GEM_HOME", "GEM_PATH", "BUNDLE_PATH", "GOPATH", "GOBIN", "JAVA_HOME",
  "MAVEN_HOME", "GRADLE_HOME", "CARGO_HOME", "RUSTUP_HOME", "RBENV_ROOT",
  "PYENV_ROOT", "ASDF_DATA_DIR", "MISE_DATA_DIR", "DOTNET_ROOT", "PNPM_HOME",
  "BUN_INSTALL",
] as const;
const SHELL_ENV_SET = new Set<string>(SHELL_ENV);

let shellStateDir: Promise<string> | null = null;
let shellStateSeq = 0;
const shellStateIds = new WeakMap<object, string>();

/** The per-call state file for one live session's shell; null when temp is unavailable. */
function shellMarker(state: ShellState): Promise<string | null> {
  shellStateDir ??= mkdtemp(join(tmpdir(), "glitter-shell-")).catch(() => "");
  let id = shellStateIds.get(state);
  if (!id) {
    id = `state-${++shellStateSeq}`;
    shellStateIds.set(state, id);
  }
  return shellStateDir.then((dir) => dir ? join(dir, `${id}.state`) : null);
}

const shQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/** A stored directory is used only while it is a real directory inside this workspace. */
function validCwd(root: string, candidate?: string): string | undefined {
  if (!candidate || !isAbsolute(candidate)) return undefined;
  try {
    const base = realpathSync(root);
    const real = realpathSync(candidate);
    const rel = relative(base, real);
    return rel.startsWith("..") || isAbsolute(rel) || !statSync(real).isDirectory() ? undefined : real;
  } catch { return undefined; }
}

async function readShellState(marker: string, root: string): Promise<Pick<ShellState, "cwd" | "env"> | null> {
  const raw = await readFile(marker, "utf8").catch(() => null);
  await unlink(marker).catch(() => {});
  if (raw == null) return null;
  const fields = raw.split("\0");
  const cwd = validCwd(root, fields.shift());
  const env: Record<string, string> = {};
  for (const field of fields) {
    const at = field.indexOf("=");
    if (at <= 0) continue;
    const key = field.slice(0, at);
    if (!SHELL_ENV_SET.has(key)) continue;
    env[key] = field.slice(at + 1);
  }
  return { ...(cwd ? { cwd } : {}), ...(Object.keys(env).length ? { env } : {}) };
}

/** Capture the final directory and toolchain env even when the command exits or `set -e` fires. */
function shellWrapper(marker: string | null, command: string): string {
  if (!marker) return command;
  const capture = `printf '%s\\0' "$PWD" ${SHELL_ENV.map((key) => `"${key}=\${${key}-}"`).join(" ")} > ${shQuote(marker)} 2>/dev/null`;
  return `__glitter_capture() { ${capture}; }\ntrap __glitter_capture EXIT\n${command}`;
}

/**
 * The harness shell: the workspace write sandbox, and offline unless the call
 * asked for the network (and was allowed it) or the thread is in Turbo (`allowAll`),
 * which runs commands without sandbox restrictions.
 * An offline sandboxed command cannot read cloud and registry tokens either.
 */
export function spawnShell(root: string, command: string, online: boolean, protectedPaths?: readonly string[], options?: { cwd?: string; env?: Record<string, string>; unsandboxed?: boolean }) {
  const workspace = realpathSync(root);
  const unsandboxed = options?.unsandboxed === true;
  return spawnIsolated("/bin/sh", ["-c", command], {
    workspace,
    cwd: options?.cwd ?? workspace,
    sandbox: !unsandboxed,
    network: online || unsandboxed,
    protectedPaths,
    ...(options?.env ? { extraEnv: options.env } : {}),
    ...(online || unsandboxed ? {} : { denyReadRoots: credentialRoots() }),
  });
}

async function shellTool(root: string, input: Readonly<Record<string, unknown>>, signal?: AbortSignal, context?: ToolContext): Promise<{ value: ToolValue }> {
  const command = str(input.command);
  if (!command.trim()) throw new ToolError("A command is required.");
  const timeout = Math.min(SHELL_MAX_MS, Math.max(1000, int(input.timeout_ms) ?? SHELL_DEFAULT_MS));
  const state = context?.shellState;
  const start = validCwd(root, state?.cwd) ?? realpathSync(root);
  const marker = state ? await shellMarker(state) : null;
  if (marker) await unlink(marker).catch(() => {});
  const unsandboxed = context?.fullAccess === true;
  const { child } = spawnShell(root, shellWrapper(marker, command), input.network === true || unsandboxed, context?.protectedPaths, { cwd: start, ...(state?.env ? { env: state.env } : {}), ...(unsandboxed ? { unsandboxed: true } : {}) });
  child.stdin.end();
  let stdout = "";
  let capped = false;
  // A multi-byte character split across two chunks must not turn into replacement characters.
  const decoder = new StringDecoder("utf8");
  const take = (chunk: Buffer) => {
    if (stdout.length >= SHELL_CAPTURE_MAX) { capped = true; return; }
    stdout += decoder.write(chunk);
    if (stdout.length > SHELL_CAPTURE_MAX) { stdout = stdout.slice(0, SHELL_CAPTURE_MAX); capped = true; }
  };
  child.stdout.on("data", take);
  child.stderr.on("data", take);
  let timedOut = false;
  let endNow: (() => void) | undefined;
  // A call that was told to stop ends within a fixed time even when something
  // that outlived the shell still holds its pipes.
  const stop = () => { void terminateTree(child); const ceiling = setTimeout(() => endNow?.(), SHELL_KILL_CEILING_MS); ceiling.unref(); };
  const timer = setTimeout(() => { timedOut = true; stop(); }, timeout);
  const abort = () => stop();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  // The command is over when the shell exits, not when every pipe has closed:
  // `sleep 60 &` leaves a process holding stdout for a minute.
  const exitCode = await new Promise<number>((done) => {
    let finished = false;
    let status = 1;
    let drain: ReturnType<typeof setTimeout> | undefined;
    const finish = (code: number) => {
      if (finished) return;
      finished = true;
      if (drain) clearTimeout(drain);
      child.stdout.destroy();
      child.stderr.destroy();
      done(code);
    };
    endNow = () => finish(status);
    child.on("exit", (code) => { status = code ?? 1; drain = setTimeout(() => finish(status), SHELL_DRAIN_MS); });
    child.on("close", (code) => finish(code ?? status));
    child.on("error", () => finish(127));
  });
  clearTimeout(timer);
  signal?.removeEventListener("abort", abort);
  if (state && marker) {
    const saved = await readShellState(marker, root);
    if (saved) {
      if (saved.cwd) state.cwd = saved.cwd;
      const env = Object.fromEntries(Object.entries(saved.env ?? {}).filter(([, value]) => value !== ""));
      state.env = Object.keys(env).length ? env : undefined;
    }
  }
  const note = timedOut ? `\n… stopped after ${Math.round(timeout / 1000)}s.` : signal?.aborted ? "\n… stopped by the user." : capped ? "\n… capture stopped; the command kept writing." : "";
  return { value: { kind: "terminal", command, stdout, exitCode, ...(note ? { note } : {}) } };
}

function startBackground(root: string, input: Readonly<Record<string, unknown>>, context?: ToolContext): { value: ToolValue } {
  const command = str(input.command);
  if (!command.trim()) throw new ToolError("A command is required.");
  if (!context?.sessionId) throw new ToolError("Background shells need a thread.");
  const unsandboxed = context.fullAccess === true;
  const online = input.network === true || unsandboxed;
  const start = validCwd(root, context.shellState?.cwd);
  const env = context.shellState?.env;
  const shell = startShell(context.sessionId, command, () => spawnShell(root, command, online, context.protectedPaths, { ...(start ? { cwd: start } : {}), ...(env ? { env } : {}), ...(unsandboxed ? { unsandboxed: true } : {}) }).child);
  return { value: { kind: "process", shellId: shell.id, command, output: "", running: true, started: true } };
}

function planTool(input: Record<string, unknown>): { value: ToolValue } {
  return { value: { kind: "plan", plan: checklistRows(input.todos) } };
}

function failure(message: string): ToolOutcome {
  const value: ToolValue = { kind: "error", message };
  return { output: message, value, presentation: presentationMeta(value), isError: true };
}

function pack(produced: ToolProduced): ToolOutcome {
  const { value, continuation, activate, images } = produced;
  const outcome: ToolOutcome = { output: render(value, continuation), value, presentation: presentationMeta(value), ...(continuation ? { continuation } : {}), ...(activate?.length ? { activate } : {}), ...(images?.length ? { images } : {}) };
  if (value.kind === "terminal") {
    outcome.exitCode = value.exitCode;
    outcome.command = value.command;
    if (value.exitCode !== 0) outcome.isError = true;
  } else if (value.kind === "plan") outcome.plan = value.plan;
  else if (value.kind === "question") outcome.question = { questions: value.questions, ...(value.intent ? { intent: value.intent } : {}) };
  else if (value.kind === "mcp") {
    outcome.path = `${value.server} › ${value.tool}`;
    if (value.isError) outcome.isError = true;
  } else if (value.kind === "task") {
    if (value.failed) outcome.isError = true;
  } else if (value.kind === "explore") {
    // One child failing does not fail the whole investigation; each result
    // carries its own failure state for the model to read.
  } else if (value.kind === "process") {
    outcome.command = value.command;
    if (value.exitCode !== undefined) {
      outcome.exitCode = value.exitCode;
      if (value.exitCode !== 0 && !value.stopped) outcome.isError = true;
    }
  } else if (value.kind === "web") outcome.path = value.url;
  else if (value.kind !== "error" && value.kind !== "thread") outcome.path = value.path;
  return outcome;
}

/**
 * When the turn can read files back, a result past the inline budget is stored
 * in the workspace and the model receives a receipt instead of the bytes.
 * A failed write keeps the inline result.
 */
async function externalize(root: string, name: string, input: Record<string, unknown>, outcome: ToolOutcome, canRead: boolean): Promise<ToolOutcome> {
  const body = spillBody(outcome.value);
  if (!canRead || body == null || body.length <= OUTPUT_LIMIT) return outcome;
  const artifact = await spill(root, sourceLabel(input), body);
  if (!artifact) return outcome;
  const preview = outcome.value.kind === "terminal" ? headTail(body, BASH_BUDGET).text : prefixLines(body, 2_000);
  const note = outcome.value.kind === "terminal" && outcome.value.note ? outcome.value.note : "";
  // The artifact holds this slice only. The next slice still comes from the tool, so the receipt keeps the paging instruction.
  const more = outcome.continuation ? `\n${outcome.continuation.continuationHint.instruction}` : "";
  return {
    ...outcome,
    output: `${receipt(name, sourceLabel(input), artifact)}${note}${more}`,
    display: `${preview}\n\nFull output saved at ${artifact}`,
    presentation: { ...outcome.presentation, truncated: true, artifactPath: artifact },
  };
}

export type RunToolOptions = { canRead?: boolean } & ToolContext;

/** Run one tool. Failures come back as error results the model can read and correct, never as exceptions. */
export async function executeTool(definition: ToolDefinition, root: string, input: Record<string, unknown>, signal?: AbortSignal, options?: RunToolOptions): Promise<ToolOutcome> {
  try {
    const produced = await definition.run(root, input, signal, {
      ...(options?.fullAccess ? { fullAccess: true } : {}),
      ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
      ...(options?.shellState ? { shellState: options.shellState } : {}),
      ...(options?.protectedPaths ? { protectedPaths: options.protectedPaths } : {}),
      ...(options?.readDenied ? { readDenied: options.readDenied } : {}),
      ...(options?.searchTimeoutMs ? { searchTimeoutMs: options.searchTimeoutMs } : {}),
      ...(options?.publishTools ? { publishTools: options.publishTools } : {}),
    });
    if (produced.value.kind === "error") return failure(produced.value.message);
    return await externalize(root, definition.schema.name, input, pack(produced), options?.canRead === true);
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error));
  }
}

/** Run a built-in tool by name, outside any turn. */
export async function runTool(root: string, name: string, input: Record<string, unknown>, signal?: AbortSignal, options?: RunToolOptions): Promise<ToolOutcome> {
  const definition = BUILTIN_TOOLS.find((tool) => tool.schema.name === name);
  return definition ? executeTool(definition, root, input, signal, options) : failure(`Unknown tool: ${name}`);
}
