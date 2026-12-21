import { MAX_IMAGE_COUNT } from "../harness/images.js";

/**
 * Command-line arguments for `glitter`. Pure: no I/O, so it is tested directly.
 */

export type OutputFormat = "text" | "json" | "stream-json";
export type PermissionName = "read-only" | "ask" | "auto" | "full-access";

export type CliArgs = {
  command: "chat" | "models" | "sessions" | "memory-list" | "memory-save" | "memory-delete" | "fork" | "export" | "delete" | "rename" | "pin" | "archive" | "acp" | "help" | "version";
  /** Headless: run one prompt and exit. */
  print: boolean;
  prompt: string;
  outputFormat: OutputFormat;
  model?: string;
  effort?: string;
  mode?: "build" | "plan";
  permission?: PermissionName;
  cwd?: string;
  resume?: string;
  /** Answer a question already pending in the resumed headless thread. */
  answersFile?: string;
  /** Image files and an optional skill for a headless prompt. */
  images?: string[];
  skill?: string;
  continueLast: boolean;
  /** Start the MCP servers configured for this folder and in the home folder. Implies `trust`. */
  mcp: boolean;
  /** Load this folder's AGENTS.md, CLAUDE.md and skills. The app asks first; a terminal run says so here. */
  trust: boolean;
  keychain: boolean;
  verbose: boolean;
  /** The thread a `fork` or `export` command names. */
  target?: string;
  memoryScope?: "global" | "project";
  /** The replacement title for `glitter rename`. */
  title?: string;
  /** `glitter fork --json`: print the new thread id as JSON. */
  json: boolean;
  /** `glitter export --format`; Markdown when unset. */
  format?: "markdown" | "json";
  /** `glitter export --output`: a file to write instead of stdout. */
  output?: string;
  /** `glitter export --force`: replace an existing output file. */
  force: boolean;
  /** `glitter delete --yes`: skip the typed confirmation. */
  yes: boolean;
  /** `glitter pin` / `glitter archive --off`: clear the shared flag. */
  off: boolean;
};

/** CLI permission names and the Harness approval modes they select (the app's labels, kebab-cased). */
export const PERMISSIONS: Record<PermissionName, "denyUnmatched" | "promptUnmatched" | "guarded" | "allowAll"> = {
  "read-only": "denyUnmatched",
  ask: "promptUnmatched",
  auto: "guarded",
  "full-access": "allowAll",
};

export const OUTPUT_FORMATS: readonly OutputFormat[] = ["text", "json", "stream-json"];

export class UsageError extends Error {}

const VALUE_FLAGS: Record<string, keyof CliArgs> = {
  "-m": "model", "--model": "model",
  "--effort": "effort",
  "--mode": "mode",
  "--permission-mode": "permission", "--permissions": "permission",
  "-C": "cwd", "--cwd": "cwd",
  "-r": "resume", "--resume": "resume",
  "--answers-file": "answersFile",
  "--image": "images",
  "--skill": "skill",
  "--output-format": "outputFormat",
  "--format": "format",
  "--output": "output",
};

export function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = { command: "chat", print: false, prompt: "", outputFormat: "text", continueLast: false, mcp: false, trust: false, keychain: true, verbose: false, json: false, force: false, yes: false, off: false };
  const words: string[] = [];
  let literal = false;
  for (let at = 0; at < argv.length; at += 1) {
    const raw = argv[at];
    if (raw === "--") { words.push(...argv.slice(at + 1)); literal = true; break; }
    const [flag, inline] = raw.startsWith("--") && raw.includes("=") ? [raw.slice(0, raw.indexOf("=")), raw.slice(raw.indexOf("=") + 1)] : [raw, undefined];
    if (flag === "-h" || flag === "--help") { args.command = "help"; continue; }
    if (flag === "-v" || flag === "--version") { args.command = "version"; continue; }
    if (flag === "-p" || flag === "--print") { args.print = true; continue; }
    if (flag === "-c" || flag === "--continue") { args.continueLast = true; continue; }
    if (flag === "--mcp") { args.mcp = true; continue; }
    if (flag === "--trust") { args.trust = true; continue; }
    if (flag === "--no-keychain") { args.keychain = false; continue; }
    if (flag === "--verbose") { args.verbose = true; continue; }
    if (flag === "--json") { args.json = true; continue; }
    if (flag === "--force") { args.force = true; continue; }
    if (flag === "--yes") { args.yes = true; continue; }
    if (flag === "--off") { args.off = true; continue; }
    const key = VALUE_FLAGS[flag];
    if (key) {
      const value = inline ?? argv[at + 1];
      if (value === undefined || (inline === undefined && value.startsWith("-") && value.length > 1)) throw new UsageError(`${flag} needs a value.`);
      if (inline === undefined) at += 1;
      setValue(args, key, flag, value);
      continue;
    }
    if (raw.startsWith("-") && raw.length > 1) throw new UsageError(`Unknown option: ${raw}`);
    words.push(raw);
  }
  // A leading subcommand word, only when nothing else would make it a prompt.
  // Words after `--` are the user's own text, so they never name a command.
  if (args.command === "chat" && !args.print && !literal && words.length) {
    const [first, second, ...rest] = words;
    if (words.length === 1 && (first === "models" || first === "sessions" || first === "acp")) {
      args.command = first;
      words.length = 0;
    } else if (first === "memory") {
      if (args.mcp || args.resume || args.continueLast || args.model || args.permission || args.effort || args.mode) throw new UsageError("Memory commands do not accept chat, provider or MCP options.");
      if (second === "list" && rest.length === 0) {
        args.command = "memory-list";
      } else if (second === "save" || second === "delete") {
        const [scope, value] = rest;
        if (rest.length !== 2 || (scope !== "global" && scope !== "project") || !value.trim()) {
          throw new UsageError(second === "save" ? "Use glitter memory save <global|project> <title> with the body on stdin." : "Use glitter memory delete <global|project> <id> --yes.");
        }
        if (scope === "project" && !args.trust) throw new UsageError("Project memory requires --trust.");
        if (second === "delete" && !args.yes) throw new UsageError("Memory deletion requires --yes.");
        args.memoryScope = scope;
        args.command = second === "save" ? "memory-save" : "memory-delete";
        if (second === "save") args.title = value;
        else args.target = value;
      } else {
        throw new UsageError("Use glitter memory list, memory save or memory delete.");
      }
      words.length = 0;
    } else if (["fork", "export", "delete", "rename", "pin", "archive"].includes(first)) {
      if (!second) throw new UsageError(`${first} needs a thread id. Run glitter sessions to list this folder's threads.`);
      args.command = first as CliArgs["command"];
      args.target = second;
      if (first === "rename") {
        const title = rest.join(" ").trim();
        if (!title) throw new UsageError("rename needs a title after the thread id.");
        args.title = title;
      } else if (rest.length) {
        throw new UsageError(`Unexpected argument: ${rest[0]}`);
      }
      words.length = 0;
    }
  }
  args.prompt = words.join(" ").trim();
  if (args.resume && args.continueLast) throw new UsageError("Use --resume or --continue, not both.");
  if (args.answersFile && (!args.print || args.command !== "chat" || (!args.resume && !args.continueLast) || args.prompt || args.mode || args.model || args.effort || args.images?.length || args.skill)) {
    throw new UsageError("--answers-file requires -p and --resume or --continue, without a prompt, image, skill, model, mode or effort override.");
  }
  if ((args.images?.length || args.skill) && (!args.print || args.command !== "chat")) throw new UsageError("--image and --skill apply only to a headless -p prompt.");
  if (args.outputFormat !== "text" && !args.print) throw new UsageError("--output-format applies only with -p.");
  if (args.json && args.command !== "fork") throw new UsageError("--json applies only to glitter fork.");
  if ((args.format || args.output || args.force) && args.command !== "export") throw new UsageError("--format, --output and --force apply only to glitter export.");
  if (args.yes && args.command !== "delete" && args.command !== "memory-delete") throw new UsageError("--yes applies only to glitter delete or memory delete.");
  if (args.off && args.command !== "pin" && args.command !== "archive") throw new UsageError("--off applies only to glitter pin or glitter archive.");
  return args;
}

function setValue(args: CliArgs, key: keyof CliArgs, flag: string, value: string) {
  const trimmed = value.trim();
  if (!trimmed) throw new UsageError(`${flag} needs a value.`);
  if (key === "images") {
    (args.images ??= []).push(value);
    if (args.images.length > MAX_IMAGE_COUNT) throw new UsageError(`A request can include at most ${MAX_IMAGE_COUNT} images.`);
  } else if (key === "skill") {
    if (!/^\/?[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(trimmed)) throw new UsageError("--skill needs a skill name.");
    args.skill = trimmed.replace(/^\//, "");
  } else if (key === "mode") {
    if (trimmed !== "build" && trimmed !== "plan") throw new UsageError("--mode must be build or plan.");
    args.mode = trimmed;
  } else if (key === "permission") {
    if (!(trimmed in PERMISSIONS)) throw new UsageError(`--permission-mode must be one of ${Object.keys(PERMISSIONS).join(", ")}.`);
    args.permission = trimmed as PermissionName;
  } else if (key === "outputFormat") {
    if (!(OUTPUT_FORMATS as readonly string[]).includes(trimmed)) throw new UsageError(`--output-format must be one of ${OUTPUT_FORMATS.join(", ")}.`);
    args.outputFormat = trimmed as OutputFormat;
  } else if (key === "format") {
    if (trimmed !== "markdown" && trimmed !== "json") throw new UsageError("--format must be markdown or json.");
    args.format = trimmed;
  } else {
    (args as Record<string, unknown>)[key] = trimmed;
  }
}

export const HELP = `Glitter — the Harness coding agent in your terminal.

Usage
  glitter [options] [prompt]        Chat in this folder. A prompt starts the chat with it.
  glitter -p "prompt" [options]     Run one prompt, print the reply and exit.
  glitter models                    List the models your providers offer.
  glitter sessions                  List this folder's threads.
  glitter memory list [--trust]     List global and optionally project memory titles.
  glitter memory save <scope> <title>   Save a memory. Read its body from stdin.
  glitter memory delete <scope> <id> --yes   Delete one memory. Project scope requires --trust.
  glitter fork <id> [--json]        Fork a thread in this folder and print the new id.
  glitter export <id> [options]     Export a thread's saved messages.
  glitter delete <id> [--yes]       Permanently delete a thread and its delegated children.
  glitter rename <id> <title>       Set a thread's shared title.
  glitter pin <id> [--off]          Pin or unpin a thread.
  glitter archive <id> [--off]      Archive or restore a thread.
  glitter acp                       Serve the Agent Client Protocol over stdio.

Options
  -p, --print                 Run headless. Reads the prompt from stdin when none is given.
      --output-format <fmt>   text (default), json or stream-json. Only with -p.
      --answers-file <path>   Answer a pending question in a resumed headless thread.
      --image <path>          Attach a PNG, JPEG, GIF or WebP to a headless prompt; repeatable.
      --skill <name>          Invoke an enabled skill for a headless prompt.
  -m, --model <provider/id>   Model to use, for example anthropic/claude-sonnet-5-5.
      --effort <level>        Reasoning effort: none, minimal, low, medium, high, xhigh or max.
      --mode <build|plan>     Plan reads and plans without editing. Default: build.
      --permission-mode <m>   read-only, ask (default), auto or full-access.
  -C, --cwd <dir>             Folder to work in. Default: the current folder.
  -c, --continue              Continue the latest thread in this folder.
  -r, --resume <id>           Continue a thread by id.
      --trust                 Trust this folder: load its AGENTS.md, CLAUDE.md and skills.
      --mcp                   Start the MCP servers configured for this folder and your home folder. Implies --trust.
      --no-keychain           Use only provider keys from environment variables.
      --verbose               Show reasoning and full tool output.
      --json                  glitter fork: print the new thread id as JSON.
      --format <fmt>          glitter export: markdown (default) or json.
      --output <path>         glitter export: write a private file instead of printing.
      --force                 glitter export: replace an existing output file.
      --yes                   glitter delete: skip the typed confirmation.
      --off                   glitter pin/archive: clear the shared flag.
  -h, --help                  Show this help.
  -v, --version               Show the version.

Provider keys come from Glitter's Settings → Models (the macOS Keychain).
Environment variables override them: ANTHROPIC_API_KEY, OPENAI_API_KEY,
GEMINI_API_KEY, OPENROUTER_API_KEY, XAI_API_KEY, DEEPSEEK_API_KEY, GROQ_API_KEY,
MISTRAL_API_KEY, NVIDIA_API_KEY, CLINE_API_KEY, KILO_API_KEY and META_API_KEY.

Threads are saved with the app's, so a thread started here opens in Glitter.
In a headless run, a step that needs approval is denied unless
--permission-mode full-access is set.

In a chat, type /help for commands. Ctrl+C stops a running turn; press it
twice at the prompt to quit.`;
