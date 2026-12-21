import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { AcpServer, type AcpHost } from "./acp/server.js";
import { HarnessHost, type HarnessModel } from "./harness/host.js";
import { mcpConfigFingerprints } from "./harness/mcp-config.js";
import type { McpAuthorization, McpConfig, McpScope, McpServerInput, McpStatus } from "./harness/mcp.js";
import type { McpOAuthCredential } from "./harness/mcp-oauth.js";
import { configuredProviders } from "./harness/providers.js";
import { SessionStore } from "./harness/store.js";
import { modelLibraryExclusions } from "./model-library-migration.js";
import { diagnostics } from "./redaction.js";
import type { UserInputRequest, UserInputResponse } from "./protocol.js";
import { answerForRequest, readAnswersFile } from "./cli/answers.js";
import { HELP, PERMISSIONS, UsageError, parseArgs, type CliArgs, type PermissionName } from "./cli/args.js";
import { appDefaults, harnessDataDir, keychainMcpOAuthTokens, loadCredentials, removeKeychainMcpOAuthToken, saveKeychainMcpOAuthToken, type AppDefaults } from "./cli/config.js";
import { writeExportFile } from "./cli/export-file.js";
import { readImages } from "./cli/images.js";
import { CliRootPolicy } from "./cli/policy.js";
import { Renderer, paint, safeText } from "./cli/render.js";

declare const __GLITTER_VERSION__: string;
const VERSION = typeof __GLITTER_VERSION__ === "string" ? __GLITTER_VERSION__ : "dev";

type Json = Record<string, unknown>;
type TurnEnd = { turnId: string; outcome: Json; text: string; questions: UserInputRequest[] };
type CliSkillInvocation = { selector: string; arguments?: string };
type ApprovalEvent = { approvalId: string; sessionId: string; toolName: string; rawArgs?: string; subject?: { kind?: string; path?: string; risk?: string }; availableChoices?: Array<{ choiceId: string; label: string; scopeLabel?: string; decision?: string }> };
const CLI_HISTORY_PAGE_SIZE = 20;

const PERMISSION_OF: Record<string, PermissionName> = {
  ...Object.fromEntries(Object.entries(PERMISSIONS).map(([name, mode]) => [mode, name as PermissionName])),
  onRequest: "ask",
};

/** Persist an OAuth token change emitted by the host, without ever rendering its credential fields. */
function persistMcpOAuthEvent(event: string, payload: Json, args: CliArgs): void {
  try {
    const serverUrl = typeof payload.serverUrl === "string" ? payload.serverUrl : "";
    if (!serverUrl) return;
    if (event === "mcpOAuthSave") {
      const credential = payload.credential as McpOAuthCredential | undefined;
      if (!credential) throw new Error("The MCP OAuth credential was incomplete.");
      saveKeychainMcpOAuthToken(serverUrl, credential, { keychain: args.keychain });
    } else {
      removeKeychainMcpOAuthToken(serverUrl, { keychain: args.keychain });
    }
  } catch (error) {
    process.stderr.write(`glitter: could not save the MCP OAuth token: ${diagnostics.text(error instanceof Error ? error.message : String(error))}\n`);
  }
}

/**
 * `glitter`: the Harness agent in a terminal. It runs the same engine as the
 * app in this process, reads the app's provider keys and writes the app's
 * thread store, so a thread can move between the two.
 */
export async function main(argv: string[]): Promise<number> {
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`glitter: ${error.message}\nRun glitter --help for usage.\n`);
      return 2;
    }
    throw error;
  }
  if (args.command === "help") { process.stdout.write(`${HELP}\n`); return 0; }
  if (args.command === "version") { process.stdout.write(`glitter ${VERSION}\n`); return 0; }

  const workspaceRoot = workspaceOf(args.cwd);
  if (args.command === "memory-list" || args.command === "memory-save" || args.command === "memory-delete") return runMemory(workspaceRoot, args);
  const credentials = loadCredentials({ keychain: args.keychain });
  const defaults = appDefaults(undefined, workspaceRoot);
  const dataDir = harnessDataDir();
  // A terminal has no trust prompt, so the folder named by -C (or the process
  // folder) is untrusted until a flag says otherwise. The approval belongs to
  // that folder only: a thread resumed from another root, or opened by an
  // editor over ACP, resolves its own root and gets no trust or MCP digest.
  // --trust alone leaves workspace MCP servers off, with no digest to approve.
  let targetAuthorization: McpAuthorization | undefined;
  if (args.trust || args.mcp) {
    targetAuthorization = { workspaceTrusted: true, ...(args.mcp ? await mcpConfigFingerprints(workspaceRoot, homedir()) : {}) };
  }

  // ACP owns stdout as a JSON-RPC stream: no renderer text may reach it, and
  // host events go to the ACP adapter instead of the terminal Session.
  const isAcp = args.command === "acp";
  let acpServer: AcpServer | undefined;
  const renderer = isAcp
    ? new Renderer(null, null, { verbose: false })
    : !args.print
      ? new Renderer(process.stdout, process.stdout, { verbose: args.verbose })
      : args.outputFormat === "text" ? new Renderer(process.stdout, process.stderr, { verbose: args.verbose }) : new Renderer(null, null, { verbose: false });
  // The policy installs per-root rules into the host; the host asks the policy
  // for trust. Declare both first so the callbacks can refer to each other.
  let host: HarnessHost;
  let session: Session;
  let policy: CliRootPolicy | undefined;
  const onHostEvent = (event: string, payload: unknown) => {
    if (event === "mcpOAuthSave" || event === "mcpOAuthClear") {
      persistMcpOAuthEvent(event, payload as Json, args);
      return;
    }
    if (isAcp) acpServer?.onHostEvent(event, payload as Json);
    else session.event(event, payload as Json);
  };
  host = new HarnessHost(onHostEvent, new SessionStore(dataDir), fetch, { questionChannel: !isAcp }, (sessionId, root) => policy?.authorization(sessionId, root));
  const reportProblems = (problems: string[]) => {
    if (problems.length && !args.print) renderer.notice(`Some saved permission rules were skipped: ${problems.join(" ")}`);
  };
  const livePolicy = new CliRootPolicy({
    targetRoot: workspaceRoot,
    authorization: targetAuthorization,
    applySettings: (next) => {
      reportProblems(host.setPermissionRules(next.rules, next.protectedPaths).problems);
      host.setLimits(next.limits);
      host.setHooks(next.hooks);
      host.setDiagnostics(next.diagnostics);
      host.setDoneContract(workspaceRoot, next.doneContracts[workspaceRoot] ?? null);
      host.setFallbacks(next.fallbacks);
      host.setWorkingStyle({ leanLoop: next.leanLoop, outputStyles: next.outputStyles, outputStyleId: next.outputStyleId });
    },
    applyWorkspaceRules: (root, rules) => reportProblems(host.setPermissionRules(rules, undefined, root).problems),
    notice: (message) => renderer.notice(message),
  });
  policy = livePolicy;
  session = new Session(renderer, args, livePolicy);
  session.host = host;
  host.setCredentials(credentials);
  host.setMcpOAuthTokens(keychainMcpOAuthTokens({ keychain: args.keychain }));

  try {
    // Reads the model library the app keeps beside the threads.
    if (defaults.modelLibraryMigration) await host.modelLibraryList({ migration: modelLibraryExclusions(defaults.modelLibraryMigration) });
    await host.start();
    // Threads are read from disk, so listing, forking and exporting need no provider.
    if (args.command === "sessions") return await listSessions(host, workspaceRoot);
    if (args.command === "fork") return await forkThread(host, workspaceRoot, args);
    if (args.command === "export") return await exportThread(host, workspaceRoot, args);
    if (args.command === "delete") return await deleteThread(host, workspaceRoot, args);
    if (args.command === "rename") return await renameThread(host, workspaceRoot, args);
    if (args.command === "pin") return await pinThread(host, workspaceRoot, args);
    if (args.command === "archive") return await archiveThread(host, workspaceRoot, args);
    if (!configuredProviders(credentials).length) {
      process.stderr.write("glitter: no model provider is set up. Add an API key in Glitter → Settings → Models, or set one such as ANTHROPIC_API_KEY.\n");
      return 1;
    }
    if (args.command === "models") return await listModels(host);
    if (isAcp) {
      // The editor can leave a session open for hours: reload before each
      // operation that reaches policy, including the final approval guard.
      const acpHost: AcpHost = {
        startSession: async (options) => { await livePolicy.reloadIfChanged(); return host.startSession(options); },
        resumeSession: async (options) => { await livePolicy.reloadIfChanged(); return host.resumeSession(options); },
        listSessions: async (workspaceRoot) => { await livePolicy.reloadIfChanged(); return host.listSessions(workspaceRoot); },
        listModels: (sessionId) => host.listModels(sessionId),
        setModel: async (options) => { await livePolicy.reloadIfChanged(); return host.setModel(options); },
        setOption: async (options) => { await livePolicy.reloadIfChanged(); return host.setOption(options.sessionId, options.option, options.value); },
        sendTurn: async (options) => { await livePolicy.reloadIfChanged(); return host.sendTurn(options); },
        cancelTurn: (options) => host.cancelTurn(options),
        decideApproval: (options) => livePolicy.reloadIfChanged().then(() => host.decideApproval(options)),
        closeSession: (options) => host.closeSession(options),
      };
      acpServer = new AcpServer({
        host: acpHost,
        approvalMode: args.permission ? PERMISSIONS[args.permission] : defaults.approvalMode ?? "promptUnmatched",
        modelId: args.model ?? defaults.modelId,
        effort: args.effort ?? defaults.effort,
        validateWorkspace: (cwd) => workspaceProblem(cwd),
        permissionRootFor: (cwd) => policy.canonicalRoot(cwd),
      });
      // Resolves when the editor closes stdin; the finally below then stops the host.
      await acpServer.run();
      return 0;
    }

    const configuredMode = args.permission ? PERMISSIONS[args.permission] : defaults.approvalMode ?? "promptUnmatched";
    // An app-wide default is not explicit consent to an unattended CLI run.
    const approvalMode = args.print && configuredMode === "allowAll" && args.permission !== "full-access" ? "promptUnmatched" : configuredMode;
    const opened = await session.open({
      workspaceRoot,
      approvalMode,
      modelId: args.model ?? (args.resume || args.continueLast ? undefined : defaults.modelId),
      effort: args.effort ?? defaults.effort,
      // A persisted Orchestrator default applies only when this run creates a
      // thread. Passing it through resume would silently diverge from the
      // stored thread state the user sees in the app.
      ...(args.resume || args.continueLast || args.model ? {} : defaults.orchestrator ? { orchestrator: defaults.orchestrator } : {}),
    });
    if (!opened) return 1;
    if (args.print) return await headless(session, args);
    return await interactive(session, args, workspaceRoot);
  } finally {
    await host.stop().catch(() => {});
  }
}

/** Why a folder cannot be a workspace, or null. Shared with the ACP `session/new` guard. */
function workspaceProblem(cwd: string | undefined): string | null {
  const path = resolve(cwd ?? process.cwd());
  let real: string;
  try {
    real = realpathSync(path);
    if (!statSync(real).isDirectory()) return `${path} is not a folder.`;
  } catch {
    return `${path} is not a folder.`;
  }
  if (real === "/" || real === realpathSync(homedir())) return `working in ${real} gives the agent your whole ${real === "/" ? "disk" : "home folder"}. Run it inside a project folder instead.`;
  return null;
}

function workspaceOf(cwd: string | undefined): string {
  const path = resolve(cwd ?? process.cwd());
  const problem = workspaceProblem(cwd);
  if (!problem) return realpathSync(path);
  if (problem.endsWith("is not a folder.")) throw new UsageError(problem);
  process.stderr.write(`glitter: ${problem}\n`);
  process.exit(2);
}

async function listModels(host: HarnessHost): Promise<number> {
  const { models } = await host.listModels(undefined, true);
  if (!models.length) { process.stdout.write("No models are available from your providers.\n"); return 1; }
  for (const model of models) process.stdout.write(`${model.isDefault ? "*" : " "} ${model.modelId}${model.displayLabel ? `  ${paint.dim(safeText(model.displayLabel))}` : ""}\n`);
  return 0;
}

async function runMemory(workspaceRoot: string, args: CliArgs): Promise<number> {
  // This command needs neither a running session nor access to provider credentials.
  const host = new HarnessHost(() => {}, new SessionStore(harnessDataDir()));
  const options = { workspaceRoot, projectTrusted: args.trust };
  if (args.command === "memory-save") {
    if (!args.memoryScope || !args.title) throw new UsageError("A memory scope and title are required.");
    if (process.stdin.isTTY) throw new UsageError("Pipe the memory body to standard input.");
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of process.stdin) {
      const buffer = Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > 6000) throw new UsageError("The memory body exceeded 6000 bytes.");
      chunks.push(buffer);
    }
    const content = Buffer.concat(chunks).toString("utf8").trim();
    if (content.length > 1500) throw new UsageError("The memory body exceeded 1500 characters.");
    const { entry } = await host.memorySave({ ...options, scope: args.memoryScope, title: args.title, content });
    process.stdout.write(`Saved memory ${entry.id}.\n`);
    return 0;
  }
  if (args.command === "memory-delete") {
    if (!args.memoryScope || !args.target || !args.yes) throw new UsageError("A memory scope, id and --yes are required.");
    const { deleted } = await host.memoryDelete({ ...options, scope: args.memoryScope, id: args.target });
    process.stdout.write(deleted ? "Deleted one memory.\n" : "No matching memory.\n");
    return deleted ? 0 : 1;
  }
  const snapshot = await host.memoryList(options);
  const rows = [...snapshot.global, ...snapshot.project];
  for (const entry of rows) {
    const title = safeText(diagnostics.text(entry.title)).replace(/\s+/g, " ").trim();
    process.stdout.write(`${entry.scope}  ${entry.id}  ${title}\n`);
  }
  if (!rows.length) process.stdout.write("No saved memories.\n");
  if (!snapshot.projectTrusted) process.stdout.write("Use --trust to include this folder's project memories.\n");
  return 0;
}

async function listSessions(host: HarnessHost, workspaceRoot: string): Promise<number> {
  const { sessions } = await host.listSessions(workspaceRoot);
  if (!sessions.length) { process.stdout.write("No threads in this folder yet.\n"); return 0; }
  for (const row of sessions) {
    const flags = [row.pinned ? "pinned" : "", row.archived ? "archived" : ""].filter(Boolean).join(" ");
    process.stdout.write(`${row.sessionId}  ${paint.dim(row.updatedAt.slice(0, 16).replace("T", " "))}  ${flags ? `${flags}  ` : ""}${safeText(row.name ?? "Untitled")}\n`);
  }
  return 0;
}

function requireTarget(args: CliArgs): string {
  if (!args.target) throw new UsageError(`${args.command} needs a thread id.`);
  return args.target;
}

/** `glitter fork <id>`: clone a thread of this folder. The source log is never written. */
async function forkThread(host: HarnessHost, workspaceRoot: string, args: CliArgs): Promise<number> {
  const { sessionId } = await host.forkSession({ sessionId: requireTarget(args), workspaceRoot });
  process.stdout.write(args.json ? `${JSON.stringify({ sessionId })}\n` : `${sessionId}\n`);
  return 0;
}

/** `glitter export <id>`: the bounded, redacted projection of a saved thread. */
async function exportThread(host: HarnessHost, workspaceRoot: string, args: CliArgs): Promise<number> {
  const format = args.format ?? "markdown";
  const exported: { json: string } | { markdown: string } = await host.exportSession({ sessionId: requireTarget(args), workspaceRoot, format });
  const body = "json" in exported ? exported.json : exported.markdown;
  if (args.output) {
    await writeExportFile(args.output, body, args.force);
    process.stdout.write(`Wrote ${args.output}\n`);
    return 0;
  }
  if (process.stdout.isTTY) {
    process.stderr.write("glitter: refusing to print an export to a terminal. Pass --output <path>, or pipe it.\n");
    return 1;
  }
  process.stdout.write(body.endsWith("\n") ? body : `${body}\n`);
  return 0;
}

async function confirmDeletion(sessionId: string): Promise<boolean> {
  const query = `Type DELETE to permanently delete ${sessionId} and its delegated conversations: `;
  if (!process.stdin.isTTY) return (await readStdin()).trim() === "DELETE";
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  try {
    return await new Promise<boolean>((resolve) => rl.question(query, (answer) => resolve(answer.trim() === "DELETE")));
  } finally { rl.close(); }
}

/** `glitter delete <id>`: canonical conversation deletion plus a native cleanup receipt. */
async function deleteThread(host: HarnessHost, workspaceRoot: string, args: CliArgs): Promise<number> {
  const sessionId = requireTarget(args);
  const meta = await findThread(host, sessionId);
  if (!args.yes && !(await confirmDeletion(sessionId))) {
    process.stderr.write("glitter: deletion cancelled; nothing was removed.\n");
    return 1;
  }
  const result = await host.deleteSession({ sessionId, workspaceRoot }) as { receipt?: { sessionIds: string[]; nativeManaged: boolean } | null };
  const count = result.receipt?.sessionIds.length ?? 1;
  process.stdout.write(`Deleted ${sessionId}${count > 1 ? ` and ${count - 1} delegated conversation${count === 2 ? "" : "s"}` : ""}.\n`);
  if (meta?.nativeManaged) process.stdout.write("Glitter will finish removing this thread's saved file states and worktree when it next runs.\n");
  return 0;
}

async function renameThread(host: HarnessHost, workspaceRoot: string, args: CliArgs): Promise<number> {
  const sessionId = requireTarget(args);
  if (!args.title) throw new UsageError("rename needs a title after the thread id.");
  await host.setSessionMetadata({ sessionId, workspaceRoot, title: args.title, customTitle: true });
  process.stdout.write(`Renamed ${sessionId} to ${args.title}\n`);
  return 0;
}

async function pinThread(host: HarnessHost, workspaceRoot: string, args: CliArgs): Promise<number> {
  const sessionId = requireTarget(args);
  const pinned = !args.off;
  await host.setSessionMetadata({ sessionId, workspaceRoot, pinned });
  process.stdout.write(`${pinned ? "Pinned" : "Unpinned"} ${sessionId}.\n`);
  return 0;
}

async function archiveThread(host: HarnessHost, workspaceRoot: string, args: CliArgs): Promise<number> {
  const sessionId = requireTarget(args);
  const archived = !args.off;
  await host.setSessionMetadata({ sessionId, workspaceRoot, archived });
  process.stdout.write(`${archived ? "Archived" : "Restored"} ${sessionId}.\n`);
  return 0;
}

/** One open thread: sends turns and turns the Harness's events into output and prompts. */
export class Session {
  host!: HarnessHost;
  sessionId = "";
  workspaceRoot = "";
  modelId = "";
  mode = "build";
  approvalMode = "promptUnmatched";
  /** The live thread's Orchestrator block, mirrored from host config events. */
  orchestrator: Json | null = null;
  /** A message restored by /rewind, sent when the user submits an empty prompt. */
  draft: string | null = null;
  /** The backward cursor for /history older. */
  history: { sessionId: string; before?: string; exhausted: boolean } | null = null;
  /** Set while attached to a side chat: the source thread to return to on close. */
  sideChatOf: string | null = null;
  private waiting: { turnId: string | null; resolve: (end: TurnEnd) => void } | null = null;
  private questions: UserInputRequest[] = [];
  private turnText = new Map<string, string>();
  private activeTurnId: string | null = null;
  private startReady: Promise<void> | null = null;
  private followUps = new Set<string>();
  private followUpEnds = new Map<string, TurnEnd>();
  private followUpPending = 0;
  private followUpChanged: Array<() => void> = [];
  private followUpOperations = new Set<Promise<unknown>>();
  private cancelGeneration = 0;
  private stopping = false;
  private approvalControllers = new Map<string, AbortController>();
  private questionController: { id: string; controller: AbortController } | null = null;
  private retiredQuestions = new Set<string>();
  /** Called when a turn can accept messages sent while it is running. */
  onRunning: () => void = () => {};
  /** Answers approvals in a chat; headless runs deny them. */
  approve: (approval: ApprovalEvent, signal: AbortSignal) => Promise<string> = async () => "deny";

  constructor(private readonly renderer: Renderer, private readonly args: CliArgs, readonly policy: CliRootPolicy) {}

  /** A question the thread was already waiting on when it was resumed. */
  pending: UserInputRequest[] = [];
  /** Drops events while a resumed thread replays its history in a headless run. */
  private muted = false;

  async open(options: { workspaceRoot: string; approvalMode: string; modelId?: string; effort?: string; orchestrator?: AppDefaults["orchestrator"] }): Promise<boolean> {
    await this.policy.reloadIfChanged();
    this.approvalMode = options.approvalMode;
    this.workspaceRoot = options.workspaceRoot;
    let sessionId = this.args.resume;
    if (this.args.continueLast) {
      sessionId = (await this.host.listSessions(options.workspaceRoot)).sessions[0]?.sessionId;
      if (!sessionId) { process.stderr.write("glitter: this folder has no thread to continue.\n"); return false; }
    }
    if (sessionId) {
      const meta = (await this.host.listSessions()).sessions.find((row) => row.sessionId === sessionId);
      if (!meta) { process.stderr.write(`glitter: no thread ${sessionId}. Run glitter sessions to list them.\n`); return false; }
      this.workspaceRoot = meta.workspaceRoot;
      // Set first: the thread's history replays as item events while it opens.
      this.sessionId = sessionId;
      this.muted = this.args.print;
      this.renderer.replaying = true;
      let resumed: Json;
      try {
        resumed = await this.host.resumeSession({ sessionId, workspaceRoot: meta.workspaceRoot, permissionWorkspaceRoot: this.policy.canonicalRoot(meta.workspaceRoot), approvalMode: options.approvalMode, ...(this.args.print ? {} : { historyLimit: CLI_HISTORY_PAGE_SIZE }) }) as Json;
      } finally {
        this.muted = false;
        this.renderer.replaying = false;
      }
      this.adopt(resumed);
      this.pending = Array.isArray(resumed.userInputs) ? resumed.userInputs as UserInputRequest[] : [];
      if (this.args.model) await this.host.setModel({ sessionId, modelId: this.args.model });
      if (this.args.mode) await this.host.setOption(sessionId, "mode", this.args.mode);
      if (this.args.effort) await this.host.setOption(sessionId, "effort", this.args.effort);
      if (!this.args.print) this.renderer.rule();
      return true;
    }
    const started = await this.host.startSession({
      workspaceRoot: options.workspaceRoot,
      permissionWorkspaceRoot: this.policy.canonicalRoot(options.workspaceRoot),
      modelId: options.modelId,
      effort: options.effort,
      mode: this.args.mode,
      approvalMode: options.approvalMode,
      ...(options.orchestrator ? { orchestrator: options.orchestrator } : {}),
    }) as Json;
    this.sessionId = String(started.sessionId);
    this.adopt(started);
    return true;
  }

  /** Attach to a saved thread without replaying it into the terminal. */
  async switchTo(sessionId: string, workspaceRoot: string): Promise<void> {
    if (sessionId === this.sessionId && workspaceRoot === this.workspaceRoot) return;
    await this.policy.reloadIfChanged();
    const previous = this.sessionId;
    const previousRoot = this.workspaceRoot;
    this.sessionId = sessionId;
    this.muted = true;
    this.renderer.replaying = false;
    let resumed: Json;
    try {
      resumed = await this.host.resumeSession({ sessionId, workspaceRoot, permissionWorkspaceRoot: this.policy.canonicalRoot(workspaceRoot), approvalMode: this.approvalMode, historyLimit: CLI_HISTORY_PAGE_SIZE }) as Json;
    } catch (error) {
      this.sessionId = previous;
      this.workspaceRoot = previousRoot;
      throw error;
    } finally {
      this.muted = false;
      this.renderer.replaying = false;
    }
    this.workspaceRoot = workspaceRoot;
    this.adopt(resumed);
    this.pending = Array.isArray(resumed.userInputs) ? resumed.userInputs as UserInputRequest[] : [];
    this.questions = [];
    this.history = null;
    this.draft = null;
    this.sideChatOf = null;
    if (previous && previous !== sessionId) await this.host.closeSession({ sessionId: previous });
  }

  adopt(result: Json) {
    const config = (result.config ?? result.agentConfig ?? {}) as Json;
    if (typeof config.modelId === "string") this.modelId = config.modelId;
    if (typeof config.mode === "string") this.mode = config.mode;
    if ("orchestrator" in config) this.orchestrator = (config.orchestrator as Json | null) ?? null;
  }

  get permission(): string { return PERMISSION_OF[this.approvalMode] ?? this.approvalMode; }

  /** Send a prompt and wait for its turn, and any turn its answers start, to end. */
  async run(text: string, options: { images?: Array<{ mediaType: string; base64Data: string }>; skill?: CliSkillInvocation } = {}): Promise<TurnEnd> {
    const generation = this.cancelGeneration;
    this.questions = [];
    const ended = this.nextEnd(null);
    let releaseStart!: () => void;
    const startReady = new Promise<void>((resolveStart) => { releaseStart = resolveStart; });
    this.startReady = startReady;
    try {
      await this.policy.reloadIfChanged();
      if (generation !== this.cancelGeneration) {
        this.waiting = null;
        return { turnId: "", outcome: { kind: "completed", params: { terminal: "cancelled" } }, text: "", questions: [] };
      }
      const sent = await this.host.sendTurn({ sessionId: this.sessionId, text, ...options }) as Json;
      if (typeof sent.turnId === "string") this.bindEnd(sent.turnId);
    } catch (error) {
      this.waiting = null;
      throw error;
    } finally {
      if (this.startReady === startReady) this.startReady = null;
      releaseStart();
    }
    return ended;
  }

  /** Continue after the user answered the question a turn ended with. */
  async answer(request: UserInputRequest, response: UserInputResponse): Promise<TurnEnd | null> {
    const generation = this.cancelGeneration;
    const ended = this.nextEnd(null);
    let result: Json;
    try {
      await this.policy.reloadIfChanged();
      if (generation !== this.cancelGeneration) {
        this.waiting = null;
        return { turnId: request.turnId, outcome: { kind: "completed", params: { terminal: "cancelled" } }, text: "", questions: [request] };
      }
      this.questions = [];
      result = await this.host.respondUserInput({ sessionId: this.sessionId, userInputId: request.userInputId, response }) as Json;
    } catch (error) {
      this.waiting = null;
      throw error;
    }
    if (typeof result.turnId !== "string") { this.waiting = null; return null; }
    this.bindEnd(result.turnId);
    return ended;
  }

  private nextEnd(turnId: string | null): Promise<TurnEnd> {
    return new Promise((resolveEnd) => { this.waiting = { turnId, resolve: resolveEnd }; });
  }

  private bindEnd(turnId: string) {
    const waiting = this.waiting;
    if (!waiting) return;
    waiting.turnId = turnId;
    const end = this.followUpEnds.get(turnId);
    if (!end) return;
    this.followUpEnds.delete(turnId);
    this.waiting = null;
    waiting.resolve(end);
  }

  get acceptingFollowUps() { return !this.stopping && (this.startReady !== null || this.activeTurnId !== null); }

  /** An unanswered prompt must release its input if a queued message supersedes it. */
  questionSignal(request: UserInputRequest): AbortSignal {
    if (this.retiredQuestions.has(request.userInputId)) return AbortSignal.abort();
    if (this.questionController?.id !== request.userInputId) {
      this.questionController?.controller.abort();
      this.questionController = { id: request.userInputId, controller: new AbortController() };
    }
    return this.questionController.controller.signal;
  }

  /** Send during a running turn without displacing the current completion waiter. */
  async followUp(text: string, ifBusy: "queue" | "steer" | "replace", skill?: CliSkillInvocation) {
    const generation = this.cancelGeneration;
    this.followUpPending += 1;
    this.notifyFollowUps();
    const operation = (async () => {
      await this.startReady;
      await this.policy.reloadIfChanged();
      if (generation !== this.cancelGeneration || !this.activeTurnId) throw new Error("There is no running turn. Send a new message instead.");
      const sent = await this.host.sendTurn({ sessionId: this.sessionId, text, ifBusy, ...(skill ? { skill } : {}) });
      if (sent.disposition !== "steered") this.followUps.add(sent.turnId);
      this.notifyFollowUps();
      return sent;
    })();
    this.followUpOperations.add(operation);
    try { return await operation; }
    finally { this.followUpOperations.delete(operation); this.followUpPending -= 1; this.notifyFollowUps(); }
  }

  private notifyFollowUps() {
    for (const resolveChange of this.followUpChanged.splice(0)) resolveChange();
  }

  /** Completed follow-ups are consumed in completion order, including replacements. */
  async nextFollowUp(): Promise<TurnEnd | null> {
    for (;;) {
      for (const [turnId, end] of this.followUpEnds) {
        if (!this.followUps.has(turnId)) continue;
        this.followUpEnds.delete(turnId);
        this.followUps.delete(turnId);
        return end;
      }
      if (!this.followUps.size && !this.followUpPending) return null;
      await new Promise<void>((resolveChange) => { this.followUpChanged.push(resolveChange); });
    }
  }

  /** A queued turn is in memory only; remove it when no answer can be read or a run is stopped. */
  get hasFollowUps() { return this.followUps.size > 0 || this.followUpPending > 0; }

  private dropQueuedNow() {
    for (const turnId of this.followUps) {
      try { this.host.unqueueTurn({ sessionId: this.sessionId, turnId }); } catch { /* already running or completed */ }
    }
  }

  async dropQueuedFollowUps() {
    await Promise.allSettled([...this.followUpOperations]);
    this.dropQueuedNow();
  }

  async cancel() {
    this.stopping = true;
    this.cancelGeneration += 1;
    this.dropQueuedNow();
    try {
      await this.host.cancelTurn({ sessionId: this.sessionId }).catch(() => {});
      await this.dropQueuedFollowUps();
    } finally {
      this.stopping = false;
    }
  }

  get busy() { return this.waiting !== null || this.followUps.size > 0 || this.followUpPending > 0; }

  event(event: string, payload: Json) {
    if (this.muted || (payload.sessionId !== undefined && payload.sessionId !== this.sessionId)) return;
    if (this.args.print && this.args.outputFormat === "stream-json" && event !== "delta") {
      // A credential can be split across provider chunks. Do not expose partial
      // model text before the completed item can be redacted as a whole.
      const item = event === "item" ? payload.item as Json | undefined : undefined;
      const partial = item?.status === "inProgress" && (item.kind === "agentMessage" || item.kind === "reasoning");
      const output = partial ? { ...payload, item: { ...item, text: "" } } : payload;
      process.stdout.write(`${JSON.stringify({ type: event, ...diagnosticSafe(output) })}\n`);
    }
    switch (event) {
      case "item": {
        const item = payload.item as Json;
        const turnId = typeof item.turnId === "string" ? item.turnId : "";
        if (!this.renderer.replaying && turnId && item.kind === "userMessage" && item.itemId === `${turnId}:user`) {
          this.activeTurnId = turnId;
          this.onRunning();
        }
        if (turnId && item.kind === "agentMessage" && item.status === "completed" && typeof item.text === "string") {
          const prior = this.turnText.get(turnId);
          this.turnText.set(turnId, prior ? `${prior}\n\n${item.text}` : item.text);
        }
        this.renderer.item(item);
        break;
      }
      case "delta":
        this.renderer.delta(String(payload.itemId ?? ""), String(payload.delta ?? ""));
        break;
      case "agentNotice":
        this.renderer.notice(String(payload.message ?? ""), payload.level === "warning");
        break;
      case "route":
        this.renderer.route(payload.route as Json);
        break;
      case "agentConfig":
        this.adopt({ config: payload.config });
        break;
      case "approval":
        // `decide` already denies when asking fails; the failure itself has nowhere to go.
        {
          const approval = payload as unknown as ApprovalEvent;
          const controller = new AbortController();
          this.approvalControllers.set(approval.approvalId, controller);
          void this.decide(approval, controller).catch(() => undefined);
        }
        break;
      case "approvalResolved":
        if (typeof payload.approvalId === "string") this.approvalControllers.get(payload.approvalId)?.abort();
        break;
      case "turnStarted":
        if (typeof payload.turnId === "string") {
          this.activeTurnId = payload.turnId;
          this.onRunning();
        }
        break;
      case "userInputs": {
        const requests = Array.isArray(payload.requests) ? payload.requests as UserInputRequest[] : [];
        if (this.questionController && !requests.some((request) => request.userInputId === this.questionController?.id)) {
          this.retiredQuestions.add(this.questionController.id);
          if (this.retiredQuestions.size > 128) this.retiredQuestions.delete(this.retiredQuestions.values().next().value!);
          this.questionController.controller.abort();
          this.questionController = null;
        }
        this.questions = requests;
        if (requests[0]) this.questionSignal(requests[0]);
        break;
      }
      case "turnCompleted": {
        const turnId = String(payload.turnId);
        if (this.activeTurnId === turnId) this.activeTurnId = null;
        const waiting = this.waiting;
        this.renderer.endTurn();
        // The question a turn ends with arrives just after it; read it on the next tick.
        setImmediate(() => {
          const end = { turnId, outcome: (payload.outcome ?? {}) as Json, text: this.turnText.get(turnId) ?? "", questions: this.questions.filter((request) => request.turnId === turnId) };
          this.turnText.delete(turnId);
          if (waiting && waiting.turnId === turnId && this.waiting === waiting) {
            this.waiting = null;
            waiting.resolve(end);
          } else {
            this.followUpEnds.set(turnId, end);
            this.notifyFollowUps();
          }
        });
        break;
      }
    }
  }

  private async decide(approval: ApprovalEvent, controller: AbortController) {
    let choiceId = "deny";
    try {
      choiceId = await this.approve(approval, controller.signal);
    } finally {
      this.approvalControllers.delete(approval.approvalId);
      // A deny added while the card was visible must reach the final guard.
      await this.policy.reloadIfChanged();
      try { this.host.decideApproval({ approvalId: approval.approvalId, choiceId }); } catch { /* expired or already settled */ }
    }
  }
}

function diagnosticSafe(payload: Json): Json {
  return diagnostics.value(payload) as Json;
}

/** Outcome of a turn: `completed`, `cancelled` or `failed`, and the error when it failed. */
function outcomeOf(end: TurnEnd): { terminal: string; error?: { message: string; code?: string } } {
  const params = (end.outcome.params ?? {}) as Json;
  const terminal = typeof params.terminal === "string" ? params.terminal : String(end.outcome.kind ?? "completed");
  const error = params.error as { message?: unknown; code?: unknown } | undefined;
  return { terminal, ...(error ? { error: { message: diagnostics.text(String(error.message ?? "The turn failed.")), ...(typeof error.code === "string" ? { code: error.code } : {}) } } : {}) };
}

async function headless(session: Session, args: CliArgs): Promise<number> {
  let prompt = args.prompt;
  if (!process.stdin.isTTY) {
    const piped = (await readStdin()).trim();
    prompt = [prompt, piped].filter(Boolean).join("\n\n");
  }
  if (args.answersFile && prompt) throw new UsageError("--answers-file cannot be combined with a prompt on stdin.");
  if (!args.answersFile && !prompt && !args.skill) { process.stderr.write("glitter: -p needs a prompt, as an argument or on stdin.\n"); return 2; }
  session.approve = async (approval) => {
    if (args.outputFormat === "text") process.stderr.write(`${paint.yellow("Denied")} ${safeText(approval.toolName)}: it needs approval. Run with --permission-mode full-access to allow it.\n`);
    return "deny";
  };
  let cancelled = false;
  process.once("SIGINT", () => { cancelled = true; void session.cancel(); });
  let end: TurnEnd;
  if (args.answersFile) {
    const request = session.pending[0];
    const response = answerForRequest(await readAnswersFile(args.answersFile), session.sessionId, request);
    const continued = await session.answer(request, response);
    end = continued ?? { turnId: request.turnId, outcome: { params: { terminal: "completed" } }, text: "", questions: [] };
  } else {
    const images = args.images?.length ? await readImages(args.images, session.workspaceRoot) : undefined;
    end = await session.run(prompt, { ...(images ? { images } : {}), ...(args.skill ? { skill: { selector: args.skill } } : {}) });
  }
  const { terminal, error } = outcomeOf(end);
  if (args.outputFormat === "json") {
    process.stdout.write(`${JSON.stringify(diagnosticSafe({
      type: "result",
      sessionId: session.sessionId,
      turnId: end.turnId,
      outcome: terminal,
      text: diagnostics.text(end.text),
      ...(error ? { error } : {}),
      ...(end.questions.length ? { questions: end.questions.map((request) => ({ userInputId: request.userInputId, questions: request.questions })) } : {}),
    }))}\n`);
  } else if (args.outputFormat === "stream-json") {
    process.stdout.write(`${JSON.stringify({ type: "result", sessionId: session.sessionId, turnId: end.turnId, outcome: terminal, ...(error ? { error } : {}) })}\n`);
  } else {
    if (end.text && !end.text.endsWith("\n")) process.stdout.write("\n");
    for (const request of end.questions) process.stderr.write(`${paint.yellow("The agent asked:")} ${request.questions.map((question) => safeText(question.question)).join(" ")}\nContinue with: glitter -r ${session.sessionId}\n`);
    if (error) process.stderr.write(`${paint.red("Error:")} ${safeText(error.message)}\n`);
  }
  if (cancelled || terminal === "cancelled") return 130;
  return terminal === "failed" ? 1 : 0;
}

function readStdin(): Promise<string> {
  return new Promise((resolveText, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
    process.stdin.on("end", () => resolveText(Buffer.concat(chunks).toString("utf8")));
    process.stdin.on("error", reject);
  });
}

function orchestratorSummary(orchestrator: Json | null): string {
  if (!orchestrator) return "off";
  const models = (orchestrator.models ?? {}) as Json;
  const role = (name: string) => {
    const value = models[name] as Json | undefined;
    return typeof value?.modelId === "string" ? safeText(value.modelId) : "—";
  };
  const auditor = typeof (models.auditor as Json | undefined)?.modelId === "string" ? `, blind reviewer ${role("auditor")}` : "";
  return `on (${safeText(typeof orchestrator.goal === "string" ? orchestrator.goal : "balanced")}: lead ${role("lead")}, builder ${role("builder")}, small ${role("small")}, router ${role("router")}${auditor})`;
}

function mcpScopeOf(parts: string[]): { scope: McpScope; rest: string[] } | null {
  const at = parts.findIndex((part) => part === "workspace" || part === "home");
  if (at < 0) return null;
  return { scope: parts[at] as McpScope, rest: [...parts.slice(0, at), ...parts.slice(at + 1)] };
}

function mcpConfigRows(config: McpConfig): string {
  if (config.error) return `MCP config error: ${safeText(config.error)}\n`;
  if (!config.servers.length) return "No MCP servers configured.\n";
  return config.servers.map((server) => {
    const detail = server.transport === "http"
      ? safeText(server.url ?? "no URL")
      : `${safeText(server.command ?? "no command")}${server.args ? ` (${server.args} args)` : ""}`;
    const extras = [
      ...(server.disabled ? ["disabled"] : []),
      ...(server.oauthConfigured ? ["oauth"] : []),
      ...(server.envKeys.length ? [`env: ${server.envKeys.map(safeText).join(", ")}`] : []),
      ...(server.headerKeys.length ? [`headers: ${server.headerKeys.map(safeText).join(", ")}`] : []),
      ...(server.error ? [`error: ${safeText(server.error)}`] : []),
    ].join("; ");
    return `  ${safeText(server.name)}  ${paint.dim(`${server.source} · ${server.transport}`)}  ${detail}${extras ? `  ${paint.dim(extras)}` : ""}`;
  }).join("\n") + "\n";
}

function mcpStatusRows(status: McpStatus): string {
  const lines = status.servers.map((server) => {
    const state = server.disabled ? "disabled" : server.skipped ? "not trusted" : `${server.tools} tools`;
    const reason = server.reason ? ` — ${safeText(server.reason)}` : "";
    return `  ${safeText(server.name)}  ${paint.dim(`${server.transport} · ${state}`)}${reason}`;
  });
  if (status.authRequired?.length) lines.push(`  Sign-in required: ${status.authRequired.map(safeText).join(", ")}`);
  if (status.error) lines.push(`  ${safeText(status.error)}`);
  return lines.length ? `${lines.join("\n")}\n` : "No MCP servers connected.\n";
}

const CHAT_HELP = `Commands
  /new                 Start a new thread in this folder
  /model [id]          Show or set the model (see /models)
  /models              List available models
  /effort <level>      Set reasoning effort
  /mode <build|plan>   Plan reads and plans without editing
  /orchestrator [on|off|show] Show or switch Orchestrator on this thread
  /mcp [list|status|add|remove|enable|disable|oauth] Manage MCP servers
  /permissions [mode]  Show or set: read-only, ask, auto, full-access
  /skill <name> [instructions] Invoke an enabled skill
  /queue <message>     Run a follow-up after the current turn
  /steer <message>     Add guidance to the running turn
  /replace <message>   Stop the running turn and start this message
  /compact             Summarize the history to free context
  /sessions            List this folder's threads
  /history [id]        Show one saved page; /history older goes back
  /resume <id>         Switch to another thread
  /fork [id]           Fork a thread and switch to the copy
  /export <id> [opts]  Export saved messages (--format, --output, --force)
  /rewind <id>          Fork before a turn/message and restore it to the prompt
  /side-chat [id]       Open a read-only side chat of a thread
  /close-side-chat      Delete the side chat and return to its thread
  /rename <id> <title>  Set a thread's shared title
  /pin [id] [on|off]    Pin or unpin a thread
  /archive [id] [on|off] Archive or restore a thread
  /delete [id]         Permanently delete a thread and its delegated children
  /status              Show the thread, model and folder
  /exit                Quit`;

function skillCommand(text: string): CliSkillInvocation | null {
  const match = /^\/skill\s+([A-Za-z0-9][A-Za-z0-9._-]{0,63})(?:\s+([\s\S]*))?$/.exec(text);
  if (!match) return null;
  const argumentsText = match[2]?.trim();
  return { selector: match[1], ...(argumentsText ? { arguments: argumentsText } : {}) };
}

async function interactive(session: Session, args: CliArgs, workspaceRoot: string): Promise<number> {
  const out = process.stdout;
  const rl = createInterface({ input: process.stdin, output: out, terminal: Boolean(process.stdin.isTTY), historySize: 200 });
  let closed = false;
  const pipedLines: string[] = [];
  let pipedWaiter: ((answer: string | null) => void) | null = null;
  const busyCommand = (line: string): boolean => {
    const match = /^\/(queue|steer|replace)(?:\s+([\s\S]*))?\s*$/.exec(line.trim());
    if (!match || !session.acceptingFollowUps) return false;
    const disposition = match[1] as "queue" | "steer" | "replace";
    const message = (match[2] ?? "").trim();
    if (!message) {
      out.write(`Usage: /${disposition} <message>\n`);
      return true;
    }
    const skill = skillCommand(message);
    if (/^\/skill(?:\s|$)/.test(message) && !skill) {
      out.write("Usage: /skill <name> [instructions]\n");
      return true;
    }
    void session.followUp(skill ? "" : message, disposition, skill ?? undefined).then((result) => {
      const label = result.disposition === "steered" ? "Steering sent." : result.disposition === "queued" ? "Follow-up queued." : "Replacing the running turn.";
      out.write(`${paint.dim(label)}\n`);
    }).catch((error: unknown) => {
      out.write(`${paint.red("Error:")} ${safeText(diagnostics.text(error instanceof Error ? error.message : String(error)))}\n`);
    });
    return true;
  };
  const flushBusyLines = () => {
    while (pipedLines.length && busyCommand(pipedLines[0])) pipedLines.shift();
  };
  session.onRunning = flushBusyLines;
  rl.on("line", (line) => {
    if (pipedWaiter) { const resolveAnswer = pipedWaiter; pipedWaiter = null; resolveAnswer(line); }
    else if (process.stdin.isTTY) {
      // An unsolicited terminal line must never become a later approval answer.
      if (!busyCommand(line) && line.trim()) out.write(`${paint.dim("Input was not sent. Wait for a prompt, or use /queue, /steer or /replace while working.")}\n`);
    }
    else if (pipedLines.length || !busyCommand(line)) pipedLines.push(line);
  });
  rl.on("close", () => {
    closed = true;
    if (pipedWaiter) { const resolveAnswer = pipedWaiter; pipedWaiter = null; resolveAnswer(null); }
  });
  const readAnswer = (query: string, fallback?: string, signal?: AbortSignal) => new Promise<string | null>((resolveAnswer) => {
    let settled = false;
    const finish = (answer: string | null) => {
      if (settled) return;
      settled = true;
      if (pipedWaiter === finish) pipedWaiter = null;
      signal?.removeEventListener("abort", onAbort);
      rl.off("close", onClose);
      resolveAnswer(answer === null ? null : answer.trim() ? answer : fallback ?? answer);
    };
    const onAbort = () => finish(null);
    const onClose = () => finish(null);
    if (signal?.aborted) return finish(null);
    if (pipedLines.length) { out.write(query); return finish(pipedLines.shift()!); }
    if (closed) return finish(null);
    signal?.addEventListener("abort", onAbort, { once: true });
    rl.once("close", onClose);
    if (!process.stdin.isTTY) { out.write(query); pipedWaiter = finish; }
    else rl.question(query, signal ? { signal } : {}, finish);
  });
  const ask = async (query: string, fallback?: string, signal?: AbortSignal): Promise<string | null> => {
    for (;;) {
      const answer = await readAnswer(query, fallback, signal);
      if (answer === null || !busyCommand(answer)) return answer;
    }
  };

  // Parallel tool calls can request approval together; only one prompt owns
  // input at a time, and a cancelled approval gives that input back.
  let approvalQueue: Promise<void> = Promise.resolve();
  session.approve = (approval, signal) => {
    const response = approvalQueue.then(() => {
      if (signal.aborted) return "deny";
      let discardTypeahead = Boolean(process.stdin.isTTY && rl.line);
      return approvalPrompt(approval, async (query) => {
        const answer = await ask(query, undefined, signal);
        if (!discardTypeahead || answer === null) return answer;
        // Readline's edit buffer is read-only. Discard the first completed line
        // when it already contained text before this approval was displayed.
        discardTypeahead = false;
        out.write(`${paint.dim("Input typed before the approval was ignored; choose again.")}\n`);
        return ask(query, undefined, signal);
      });
    });
    approvalQueue = response.then(() => {}, () => {});
    return response;
  };
  let interrupts = 0;
  rl.on("SIGINT", () => {
    if (session.busy) {
      out.write(`\n${paint.dim("Stopping…")}\n`);
      void session.cancel();
      return;
    }
    interrupts += 1;
    if (interrupts >= 2) { rl.close(); return; }
    out.write(`\n${paint.dim("Press Ctrl+C again to quit.")}\n`);
    rl.prompt();
  });

  const leaveUnanswered = async () => {
    if (session.hasFollowUps) out.write(`${paint.dim("Queued follow-ups were removed because the question was not answered.")}\n`);
    await session.dropQueuedFollowUps();
  };
  const finishTurns = async (first: TurnEnd | null) => {
    let end = first;
    for (;;) {
      if (end) {
        const { error, terminal } = outcomeOf(end);
        if (error) out.write(`${paint.red("Error:")} ${safeText(error.message)}${error.code ? paint.dim(` (${error.code})`) : ""}\n`);
        if (terminal === "cancelled") out.write(`${paint.dim("Stopped.")}\n`);
        const request = end.questions[0];
        if (request) {
          if (closed && !pipedLines.length) {
            await leaveUnanswered();
          } else {
            const signal = session.questionSignal(request);
            const response = await questionPrompt(request, (query) => ask(query, undefined, signal));
            if (signal.aborted) { end = null; continue; }
            if (response === null) { await leaveUnanswered(); end = null; continue; }
            try {
              end = await session.answer(request, response);
            } catch (error) {
              if (!signal.aborted || !(error instanceof Error) || !/no longer pending/i.test(error.message)) throw error;
              end = null;
            }
            flushBusyLines();
            continue;
          }
        }
      }
      end = await session.nextFollowUp();
      if (!end) break;
    }
  };

  banner(session, workspaceRoot);
  for (const request of session.pending.splice(0)) {
    process.stdout.write(`${paint.yellow("This thread is waiting for your answer.")}\n`);
    await finishTurns({ turnId: request.turnId, outcome: { params: { terminal: "completed" } }, text: "", questions: [request] });
  }
  let next: string | null = args.prompt || null;
  while (true) {
    if (session.draft) {
      const draft = safeText(session.draft).replace(/\s+/g, " ").trim();
      process.stdout.write(`${paint.dim("Draft:")} ${draft.slice(0, 500)}${draft.length > 500 ? "…" : ""}\n`);
    }
    const line = next ?? await ask(paint.accent("› "), session.draft ?? undefined);
    next = null;
    if (line === null) break;
    interrupts = 0;
    const text = line.trim();
    if (!text) continue;
    const skill = skillCommand(text);
    if (/^\/skill(?:\s|$)/.test(text) && !skill) {
      out.write("Usage: /skill <name> [instructions]\n");
      continue;
    }
    if (text.startsWith("/") && !skill) {
      const keepGoing = await command(text, session, ask);
      if (!keepGoing) break;
      continue;
    }
    session.draft = null;
    try {
      const running = session.run(skill ? "" : text, skill ? { skill } : {});
      flushBusyLines();
      await finishTurns(await running);
    } catch (error) {
      out.write(`${paint.red("Error:")} ${safeText(diagnostics.text(error instanceof Error ? error.message : String(error)))}\n`);
    }
  }
  rl.close();
  out.write(`${paint.dim(`Thread saved. Continue with: glitter -r ${session.sessionId}`)}\n`);
  return 0;
}

function banner(session: Session, workspaceRoot: string) {
  process.stdout.write(`${paint.bold("Glitter")} ${paint.dim(VERSION)}  ${paint.dim(workspaceRoot)}\n`);
  process.stdout.write(`${paint.dim(`${session.modelId || "default model"} · ${session.mode} · ${session.permission} · /help for commands`)}\n\n`);
}

type ThreadRow = Awaited<ReturnType<HarnessHost["listSessions"]>>["sessions"][number];

async function findThread(host: HarnessHost, sessionId: string): Promise<ThreadRow | undefined> {
  return (await host.listSessions()).sessions.find((row) => row.sessionId === sessionId);
}

function historyEntry(item: Json): string {
  const kind = typeof item.kind === "string" ? item.kind : "entry";
  const itemId = typeof item.itemId === "string" ? item.itemId : "";
  const turnId = typeof item.turnId === "string" ? item.turnId : "";
  const label = kind === "userMessage" ? "You" : kind === "agentMessage" ? "Assistant" : kind === "taskChecklist" ? "Plan" : kind === "toolCall" ? "Tool" : kind;
  let text = typeof item.text === "string" ? item.text : "";
  if (kind === "toolCall" && typeof item.tool === "string") text = item.tool;
  if (kind === "taskChecklist" && Array.isArray(item.plan)) text = `${item.plan.filter((row) => row && typeof row === "object" && (row as Json).status === "completed").length}/${item.plan.length} complete`;
  const shown = safeText(text).replace(/\s+/g, " ").trim().slice(0, 500);
  return `  ${paint.dim(`[${safeText(turnId || "—")}]`)} ${safeText(label)} ${paint.dim(safeText(itemId))}${shown ? `: ${shown}` : ""}`;
}

/** Print one bounded, oldest-first page and keep its exclusive backward cursor. */
async function showHistory(session: Session, value: string): Promise<void> {
  const parts = value.split(/\s+/).filter(Boolean);
  const older = parts.length === 1 && parts[0] === "older";
  if (parts.length > 1 || (older && !session.history)) {
    process.stdout.write("Usage: /history [id]  |  /history older\n");
    return;
  }
  let sessionId = session.sessionId;
  let before: string | undefined;
  if (older) {
    if (session.history!.exhausted || !session.history!.before) {
      process.stdout.write("Beginning of thread.\n");
      return;
    }
    sessionId = session.history!.sessionId;
    before = session.history!.before;
  } else if (parts[0]) {
    sessionId = parts[0];
    const meta = await findThread(session.host, sessionId);
    if (!meta) throw new Error(`No thread ${sessionId}. Run /sessions to list them.`);
    if (meta.workspaceRoot !== session.workspaceRoot) throw new Error("That thread belongs to another workspace.");
  }
  const page = await session.host.sessionHistory({ sessionId, before, limit: CLI_HISTORY_PAGE_SIZE });
  process.stdout.write(`${paint.bold(`Thread ${safeText(sessionId)}`)} — ${page.items.length} saved ${page.items.length === 1 ? "entry" : "entries"}, oldest first\n`);
  for (const item of page.items) process.stdout.write(`${historyEntry(item)}\n`);
  const exhausted = page.exhausted || !page.items.length;
  const first = page.items[0]?.itemId;
  session.history = { sessionId, before: typeof first === "string" ? first : undefined, exhausted };
  process.stdout.write(exhausted ? "Beginning of thread.\n" : "Older entries: /history older\n");
}

/** Find a user message by item id or turn id, walking bounded pages backward. */
async function findRewindMessage(host: HarnessHost, sessionId: string, selector: string): Promise<Json | undefined> {
  let before: string | undefined;
  let byTurn: Json | undefined;
  for (;;) {
    const page = await host.sessionHistory({ sessionId, before, limit: CLI_HISTORY_PAGE_SIZE });
    for (const item of page.items) {
      if (item.kind !== "userMessage") continue;
      if (item.itemId === selector) return item;
      if (item.turnId === selector) byTurn = item;
    }
    if (page.exhausted || !page.items.length) return byTurn;
    const first = page.items[0]?.itemId;
    before = typeof first === "string" ? first : undefined;
    if (!before) return byTurn;
  }
}

/** Run one slash command. Returns false to quit. */
async function command(text: string, session: Session, ask: (query: string) => Promise<string | null>): Promise<boolean> {
  const [name, ...rest] = text.slice(1).split(/\s+/);
  const value = rest.join(" ").trim();
  const out = process.stdout;
  const host = session.host;
  try {
    switch (name) {
      case "exit": case "quit": case "q":
        return false;
      case "queue": case "steer": case "replace":
        out.write(`/${name} requires a running turn.\n`);
        return true;
      case "help": case "?":
        out.write(`${CHAT_HELP}\n`);
        return true;
      case "new": {
        await session.policy.reloadIfChanged();
        const newDefaults = appDefaults(undefined, session.workspaceRoot);
        const started = await host.startSession({
          workspaceRoot: session.workspaceRoot,
          permissionWorkspaceRoot: session.policy.canonicalRoot(session.workspaceRoot),
          // A new thread follows the app's saved start block. Process model
          // flags belonged to the thread this run opened, not this successor.
          ...(newDefaults.orchestrator ? { orchestrator: newDefaults.orchestrator } : { modelId: session.modelId || undefined }),
          mode: session.mode,
          approvalMode: session.approvalMode,
        }) as Json;
        const previous = session.sessionId;
        session.sessionId = String(started.sessionId);
        session.adopt(started);
        session.history = null;
        session.draft = null;
        session.sideChatOf = null;
        if (previous) await host.closeSession({ sessionId: previous });
        out.write(`${paint.dim(`New thread ${session.sessionId}`)}\n`);
        return true;
      }
      case "models": {
        const { models } = await host.listModels(session.sessionId);
        out.write(models.map((model: HarnessModel) => `${model.modelId === session.modelId ? "*" : " "} ${model.modelId}`).join("\n") + "\n");
        return true;
      }
      case "model":
        if (!value) { out.write(`${session.modelId || "default"}\n`); return true; }
        await host.setModel({ sessionId: session.sessionId, modelId: value });
        session.modelId = value;
        out.write(`${paint.dim(`Model: ${value}`)}\n`);
        return true;
      case "effort":
        if (!value) { out.write("Usage: /effort <none|minimal|low|medium|high|xhigh|max>\n"); return true; }
        await host.setOption(session.sessionId, "effort", value);
        out.write(`${paint.dim(`Effort: ${value}`)}\n`);
        return true;
      case "mode":
        if (value !== "build" && value !== "plan") { out.write("Usage: /mode <build|plan>\n"); return true; }
        await host.setOption(session.sessionId, "mode", value);
        session.mode = value;
        out.write(`${paint.dim(`Mode: ${value}`)}\n`);
        return true;
      case "orchestrator": {
        const action = (value || "show").toLowerCase();
        if (action === "show") {
          out.write(`Orchestrator: ${orchestratorSummary(session.orchestrator)}\n`);
          return true;
        }
        if (action === "off") {
          await host.setOrchestrator({ sessionId: session.sessionId, orchestrator: null });
          session.orchestrator = null;
          out.write(`${paint.dim("Orchestrator off. Manual model restored.")}\n`);
          return true;
        }
        if (action === "on") {
          const defaults = appDefaults(undefined, session.workspaceRoot);
          if (!defaults.orchestrator) {
            out.write("No complete Orchestrator defaults are saved in Settings → Models → Orchestrator.\n");
            return true;
          }
          await host.setOrchestrator({ sessionId: session.sessionId, orchestrator: defaults.orchestrator });
          out.write(`${paint.dim(`Orchestrator ${orchestratorSummary(session.orchestrator)}`)}\n`);
          return true;
        }
        out.write("Usage: /orchestrator [on|off|show]\n");
        return true;
      }
      case "mcp": {
        const parts = value.split(/\s+/).filter(Boolean);
        const [action = "list", ...actionRest] = parts;
        if (action === "list") {
          out.write(mcpConfigRows(await host.mcpConfig({ sessionId: session.sessionId })));
          return true;
        }
        if (action === "status") {
          out.write(mcpStatusRows(await host.mcpStatus({ sessionId: session.sessionId, refresh: actionRest.includes("refresh") })));
          return true;
        }
        if (action === "oauth") {
          if (actionRest.length !== 1) { out.write("Usage: /mcp oauth <server>\n"); return true; }
          const started = await host.startMcpOAuth({ sessionId: session.sessionId, serverName: actionRest[0] }) as Json;
          out.write(`${paint.dim(`Open this URL to sign in to ${safeText(actionRest[0])}:`)}\n${safeText(String(started.authorizeUrl ?? ""))}\n`);
          return true;
        }
        if (action === "remove") {
          const scoped = mcpScopeOf(actionRest);
          if (!scoped || scoped.rest.length !== 1) { out.write("Usage: /mcp remove <workspace|home> <server>\n"); return true; }
          const config = await host.removeMcpServer({ sessionId: session.sessionId, scope: scoped.scope, name: scoped.rest[0] });
          out.write(mcpConfigRows(config));
          return true;
        }
        if (action === "enable" || action === "disable") {
          const scoped = mcpScopeOf(actionRest);
          if (!scoped || scoped.rest.length !== 1) { out.write(`Usage: /mcp ${action} <workspace|home> <server>\n`); return true; }
          const config = await host.setMcpServerDisabled({ sessionId: session.sessionId, scope: scoped.scope, name: scoped.rest[0], disabled: action === "disable" });
          out.write(mcpConfigRows(config));
          return true;
        }
        if (action === "add") {
          const scoped = mcpScopeOf(actionRest);
          if (!scoped || scoped.rest.length < 2) {
            out.write("Usage: /mcp add <workspace|home> <name> stdio <command> [args...]\n       /mcp add <workspace|home> <name> http <url>\n");
            return true;
          }
          const [name, transport, ...target] = scoped.rest;
          const server: McpServerInput = transport === "http"
            ? { name, transport, url: target.join(" ") }
            : transport === "stdio"
              ? { name, transport, command: target[0], args: target.slice(1) }
              : null as unknown as McpServerInput;
          if (!server) { out.write("Usage: /mcp add <workspace|home> <name> stdio <command> [args...] | http <url>\n"); return true; }
          const config = await host.addMcpServer({ sessionId: session.sessionId, scope: scoped.scope, server });
          out.write(mcpConfigRows(config));
          return true;
        }
        out.write("Usage: /mcp [list|status [refresh]|add|remove|enable|disable|oauth]\n");
        return true;
      }
      case "permissions": {
        if (!value) { out.write(`${session.permission}\n`); return true; }
        const mode = PERMISSIONS[value as PermissionName];
        if (!mode) { out.write(`Usage: /permissions <${Object.keys(PERMISSIONS).join("|")}>\n`); return true; }
        host.setApprovalMode(session.sessionId, mode);
        session.approvalMode = mode;
        out.write(`${paint.dim(`Permissions: ${value}`)}\n`);
        return true;
      }
      case "compact":
        await host.compactSession({ sessionId: session.sessionId });
        out.write(`${paint.dim("Compacting…")}\n`);
        return true;
      case "sessions":
        await listSessions(host, session.workspaceRoot);
        return true;
      case "history":
        await showHistory(session, value);
        return true;
      case "resume": {
        if (!value) { out.write("Usage: /resume <id>\n"); return true; }
        const meta = await findThread(host, value);
        if (!meta) { out.write(`No thread ${safeText(value)}.\n`); return true; }
        if (meta.sessionId === session.sessionId) { out.write(`${paint.dim(`Already in ${value}`)}\n`); return true; }
        await session.switchTo(value, meta.workspaceRoot);
        out.write(`${paint.dim(`Resumed ${safeText(meta.name ?? value)}`)}\n`);
        return true;
      }
      case "fork": {
        const sourceId = value || session.sessionId;
        if (/\s/.test(sourceId)) { out.write("Usage: /fork [id]\n"); return true; }
        const meta = await findThread(host, sourceId);
        if (!meta) throw new Error(`No thread ${sourceId}. Run /sessions to list them.`);
        if (meta.workspaceRoot !== session.workspaceRoot) throw new Error("That thread belongs to another workspace.");
        const forked = await host.forkSession({ sessionId: sourceId, workspaceRoot: session.workspaceRoot }) as Json;
        const forkedId = String(forked.sessionId);
        out.write(`${paint.dim(`Forked ${sourceId} as ${forkedId}. Conversation only; files unchanged.`)}\n`);
        await session.switchTo(forkedId, meta.workspaceRoot);
        return true;
      }
      case "export": {
        if (!value) { out.write("Usage: /export <id> [--format markdown|json] [--output <path>] [--force]\n"); return true; }
        const exported = parseArgs(["export", ...rest]);
        const meta = await findThread(host, exported.target ?? "");
        if (!meta) throw new Error(`No thread ${exported.target}. Run /sessions to list them.`);
        if (meta.workspaceRoot !== session.workspaceRoot) throw new Error("That thread belongs to another workspace.");
        await exportThread(host, session.workspaceRoot, exported);
        return true;
      }
      case "rewind": {
        if (!value || /\s/.test(value)) { out.write("Usage: /rewind <turn-id-or-message-id>\n"); return true; }
        const sourceId = session.sessionId;
        const meta = await findThread(host, sourceId);
        if (!meta) throw new Error("This thread is no longer available.");
        const message = await findRewindMessage(host, sourceId, value);
        if (!message || typeof message.text !== "string" || !message.text) throw new Error(`No user message matches ${safeText(value)}. Use /history to find a turn or message id.`);
        const turnId = typeof message.turnId === "string" ? message.turnId : undefined;
        if (!turnId) throw new Error("That message has no saved turn boundary.");
        const forked = await host.forkSession({ sessionId: sourceId, workspaceRoot: meta.workspaceRoot, cutTurnId: turnId }) as Json;
        const forkedId = String(forked.sessionId);
        out.write(`${paint.dim(`Rewound ${sourceId} as ${forkedId} before ${safeText(turnId)}. Files unchanged.`)}\n`);
        await session.switchTo(forkedId, meta.workspaceRoot);
        session.draft = message.text;
        out.write(`${paint.dim("The message is back in the prompt; submit an empty line to send it.")}\n`);
        return true;
      }
      case "side-chat": {
        if (session.sideChatOf) { out.write("Already in a side chat. Use /close-side-chat first.\n"); return true; }
        const sourceId = value || session.sessionId;
        if (/\s/.test(sourceId)) { out.write("Usage: /side-chat [id]\n"); return true; }
        const meta = await findThread(host, sourceId);
        if (!meta) throw new Error(`No thread ${sourceId}. Run /sessions to list them.`);
        if (meta.workspaceRoot !== session.workspaceRoot) throw new Error("That thread belongs to another workspace.");
        const sideChat = await host.forkSession({ sessionId: sourceId, workspaceRoot: session.workspaceRoot, sideChat: true }) as Json;
        const sideChatId = String(sideChat.sessionId);
        await session.switchTo(sideChatId, meta.workspaceRoot);
        session.sideChatOf = sourceId;
        out.write(`${paint.dim(`Side chat ${sideChatId} of ${sourceId}: a temporary, read-only copy. Closing it deletes the side chat; the original thread is unchanged.`)}\n`);
        return true;
      }
      case "close-side-chat": {
        if (!session.sideChatOf) { out.write("Not in a side chat.\n"); return true; }
        const sideChatId = session.sessionId;
        const sourceId = session.sideChatOf;
        session.sideChatOf = null;
        await host.closeSession({ sessionId: sideChatId });
        await host.deleteSession({ sessionId: sideChatId, workspaceRoot: session.workspaceRoot });
        await session.switchTo(sourceId, session.workspaceRoot);
        out.write(`${paint.dim(`Closed side chat ${sideChatId}. Back in ${sourceId}.`)}\n`);
        return true;
      }
      case "rename": {
        const sessionId = rest[0];
        const title = rest.slice(1).join(" ").trim();
        if (!sessionId || !title) { out.write("Usage: /rename <id> <title>\n"); return true; }
        await host.setSessionMetadata({ sessionId, workspaceRoot: session.workspaceRoot, title, customTitle: true });
        out.write(`${paint.dim(`Renamed ${sessionId} to ${title}`)}\n`);
        return true;
      }
      case "pin": case "archive": {
        const sessionId = rest[0] || session.sessionId;
        const mode = rest[1];
        if (rest.length > 2 || (mode !== undefined && mode !== "on" && mode !== "off")) { out.write(`Usage: /${name} [id] [on|off]\n`); return true; }
        const enabled = mode !== "off";
        await host.setSessionMetadata({ sessionId, workspaceRoot: session.workspaceRoot, [name === "pin" ? "pinned" : "archived"]: enabled });
        out.write(`${paint.dim(`${name === "pin" ? enabled ? "Pinned" : "Unpinned" : enabled ? "Archived" : "Restored"} ${sessionId}`)}\n`);
        return true;
      }
      case "delete": {
        const sessionId = value || session.sessionId;
        if (/\s/.test(sessionId)) { out.write("Usage: /delete [id]\n"); return true; }
        const meta = await findThread(host, sessionId);
        out.write(`${paint.yellow("Permanently delete")} ${sessionId} and its delegated conversations? Type DELETE to confirm.\n`);
        const answer = await ask(paint.accent("Confirm › "));
        if (answer === null || answer.trim() !== "DELETE") { out.write("Deletion cancelled; nothing was removed.\n"); return true; }
        const result = await host.deleteSession({ sessionId, workspaceRoot: session.workspaceRoot }) as { receipt?: { sessionIds: string[]; nativeManaged: boolean } | null };
        const count = result.receipt?.sessionIds.length ?? 1;
        out.write(`${paint.dim(`Deleted ${sessionId}${count > 1 ? ` and ${count - 1} delegated conversation${count === 2 ? "" : "s"}` : ""}.`)}\n`);
        if (meta?.nativeManaged) out.write("Glitter will finish removing this thread's saved file states and worktree when it next runs.\n");
        if (sessionId === session.sessionId) {
          const started = await host.startSession({ workspaceRoot: session.workspaceRoot, permissionWorkspaceRoot: session.policy.canonicalRoot(session.workspaceRoot), modelId: session.modelId || undefined, mode: session.mode, approvalMode: session.approvalMode }) as Json;
          session.sessionId = String(started.sessionId);
          session.history = null;
          session.draft = null;
          session.sideChatOf = null;
          session.pending = [];
          out.write(`${paint.dim(`New thread ${session.sessionId}`)}\n`);
        }
        return true;
      }
      case "status":
        out.write(`Thread       ${session.sessionId}${session.sideChatOf ? ` (side chat of ${session.sideChatOf})` : ""}\nModel        ${session.modelId || "default"}\nMode         ${session.mode}\nOrchestrator ${orchestratorSummary(session.orchestrator)}\nPermissions  ${session.permission}\nFolder       ${session.workspaceRoot}\n`);
        return true;
      default:
        out.write(`Unknown command /${name}. Type /help.\n`);
        return true;
    }
  } catch (error) {
    out.write(`${paint.red("Error:")} ${safeText(diagnostics.text(error instanceof Error ? error.message : String(error)))}\n`);
    return true;
  }
}

async function approvalPrompt(approval: ApprovalEvent, ask: (query: string) => Promise<string | null>): Promise<string> {
  const out = process.stdout;
  const choices = approval.availableChoices?.length ? approval.availableChoices : [{ choiceId: "allow-once", label: "Allow once" }, { choiceId: "deny", label: "Deny" }];
  out.write(`\n${paint.yellow("Approval needed")} ${paint.bold(safeText(approval.toolName))}\n`);
  const summary = approvalSummary(approval);
  if (summary) out.write(`  ${summary}\n`);
  if (approval.subject?.risk) out.write(`  ${paint.yellow(safeText(approval.subject.risk))}\n`);
  choices.forEach((choice, at) => out.write(`  ${at + 1}. ${safeText(choice.label)}${choice.scopeLabel ? paint.dim(` — ${safeText(choice.scopeLabel)}`) : ""}\n`));
  for (;;) {
    const answer = await ask(paint.accent(`Choose 1-${choices.length} › `));
    if (answer === null) return "deny";
    const picked = Number(answer.trim());
    if (Number.isInteger(picked) && picked >= 1 && picked <= choices.length) return choices[picked - 1].choiceId;
    const typed = answer.trim().toLowerCase();
    if (typed === "y" || typed === "yes") return choices[0].choiceId;
    if (typed === "n" || typed === "no" || typed === "") return "deny";
  }
}

function approvalSummary(approval: ApprovalEvent): string {
  let input: Json = {};
  try { input = JSON.parse(approval.rawArgs ?? "{}") as Json; } catch { /* shown raw below */ }
  if (typeof input.command === "string") return paint.dim(`$ ${safeText(input.command)}`);
  if (typeof input.path === "string") return paint.dim(safeText(input.path));
  if (approval.subject?.path) return paint.dim(safeText(approval.subject.path));
  return approval.rawArgs ? paint.dim(safeText(approval.rawArgs).slice(0, 200)) : "";
}

async function questionPrompt(request: UserInputRequest, ask: (query: string) => Promise<string | null>): Promise<UserInputResponse | null> {
  const out = process.stdout;
  if (request.intent?.kind === "planReview") out.write(`\n${paint.bold("Plan")}\n${safeText(request.intent.plan)}\n`);
  const answers: Array<{ questionId: string; selectedLabel?: string; selectedLabels?: string[]; freeText?: string }> = [];
  for (const question of request.questions) {
    out.write(`\n${paint.bold(safeText(question.header || "Question"))} ${safeText(question.question)}\n`);
    question.options.forEach((option, at) => out.write(`  ${at + 1}. ${safeText(option.label)}${option.description ? paint.dim(` — ${safeText(option.description)}`) : ""}\n`));
    const multiple = question.selection.mode === "multiple";
    const hint = question.options.length ? (multiple ? "numbers separated by commas, or your own answer" : "a number, or your own answer") : "your answer";
    for (;;) {
      const answer = await ask(paint.accent(`Answer (${hint}; empty to cancel) › `));
      if (answer === null) return null;
      if (!answer.trim()) return { action: "cancel" };
      const picks = answer.split(",").map((part) => Number(part.trim()));
      const labels = picks.every((pick) => Number.isInteger(pick) && pick >= 1 && pick <= question.options.length) ? picks.map((pick) => question.options[pick - 1].label) : [];
      if (labels.length && multiple) answers.push({ questionId: question.id, selectedLabels: labels });
      else if (labels.length === 1) answers.push({ questionId: question.id, selectedLabel: labels[0] });
      else {
        const max = request.intent?.kind === "planReview" ? 4000 : 500;
        if (answer.trim().length > max) { out.write(`Answer must be at most ${max} characters.\n`); continue; }
        answers.push({ questionId: question.id, freeText: answer.trim() });
      }
      break;
    }
  }
  return { action: "answer", answers };
}
