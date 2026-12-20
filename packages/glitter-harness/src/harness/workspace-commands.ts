import { StringDecoder } from "node:string_decoder";
import { terminateTree } from "../isolation.js";
import { diagnostics as diagnosticRedactor } from "../redaction.js";
import { HARNESS_DIAGNOSTIC_COMMAND_LENGTH, HARNESS_DIAGNOSTIC_EXTENSION_LENGTH, HARNESS_DIAGNOSTIC_EXTENSIONS_LIMIT, HARNESS_DIAGNOSTIC_RULES_LIMIT, HARNESS_HOOK_COMMAND_LENGTH, HARNESS_HOOK_LIMIT, HARNESS_HOOK_TOOL_LENGTH, sanitizeStatusLineOutput, statusLineCommandProblem, type DiagnosticRule, type DiagnosticsSettings, type UserHook } from "../settings-policy.js";
import type { ProtectedPaths } from "./permission/protected.js";
import { discoverPluginHooks } from "./plugin-hooks.js";
import { spawnShell } from "./tools.js";

/** A user-configured post-tool hook: a shell command run after a matching tool finishes. */
const HOOK_TIMEOUT_MS = 120_000;
const HOOK_OUTPUT_MAX = 100_000;
/** A bounded slice of hook output goes back to the model; the notice to the user keeps the full summary. */
const HOOK_MODEL_OUTPUT_MAX = 2_000;
const HOOK_MODEL_TOTAL_MAX = 4_000;

/** A user-configured diagnostics rule: a sandbox command run after an edit to a matching file. */
const DIAGNOSTIC_TIMEOUT_MS = 60_000;
const DIAGNOSTIC_OUTPUT_MAX = 100_000;
const DIAGNOSTIC_MODEL_OUTPUT_MAX = 2_000;
const DIAGNOSTIC_MODEL_TOTAL_MAX = 4_000;

/** User-configured composer status-line command: offline sandbox, short timeout, single-line stdout. */
const STATUS_LINE_TIMEOUT_DEFAULT_MS = 3_000;
const STATUS_LINE_TIMEOUT_MIN_MS = 250;
const STATUS_LINE_TIMEOUT_MAX_MS = 5_000;
const STATUS_LINE_CAPTURE_MAX = 4_096;
const VERIFY_COMMAND_LIMIT = 512;
const VERIFY_TIMEOUT_DEFAULT_MS = 60_000;
const VERIFY_TIMEOUT_MIN_MS = 1_000;
const VERIFY_TIMEOUT_MAX_MS = 120_000;
const VERIFY_CAPTURE_MAX = 16_384;

/**
 * The Claude Code PreToolUse JSON contract: a hook may answer
 * `{"decision":"block","reason":"…"}` (also `permissionDecision` spellings) on
 * a clean exit to block with that reason. Returns null for anything else,
 * including output that is not JSON, so a chatty guard that exits 0 allows.
 */
function preHookBlockReason(detail: string): string | null {
  const text = detail.trim();
  if (!text.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const decision = parsed.decision ?? parsed.permissionDecision;
    if (decision !== "block" && decision !== "deny") return null;
    const reason = typeof parsed.reason === "string" ? parsed.reason.trim() : "";
    return reason || "blocked by the hook's JSON verdict.";
  } catch {
    return null;
  }
}

/** Where a hook or diagnostic runs and how it reports, taken from the call's session. */
export type CommandContext = {
  workspaceRoot: string;
  /** A read-only delegated child runs no hooks or diagnostics. */
  readOnly: boolean;
  /** A notice on the visible thread; dropped once that thread has closed. */
  notify: (level: "info" | "warning", message: string) => void;
};

export type WorkspaceCommandsDeps = {
  isStopping: () => boolean;
  /** The agent's shell cannot write these, so neither can a hook. */
  protectedPatterns: () => ProtectedPaths["patterns"];
  homeDir: () => string;
};

/**
 * The user's own commands, run offline in the workspace sandbox: pre- and
 * post-tool hooks, post-edit diagnostics, the composer status line and the
 * Arena's verification command. Each is bounded in time and output and never
 * echoes the command to the model, since it may hold a secret.
 */
export class WorkspaceCommands {
  /** User-configured post-tool hooks (Settings → Agent), run in the workspace sandbox. */
  private userHooks: readonly UserHook[] = [];
  /** User-configured post-edit diagnostics (Settings → Agent), run in the workspace sandbox. */
  private diagnostics: DiagnosticsSettings = { enabled: false, rules: [] };
  private statusCommandAbort: AbortController | null = null;
  private readonly verifyAborts = new Set<AbortController>();

  constructor(private readonly deps: WorkspaceCommandsDeps) {}

  /** Settings → Agent' tool hooks (pre and post). Replaces the user's own set; invalid entries are dropped. Hooks installed from plugins are discovered at the same moment and stay part of the effective set: they live in their own file, owned by their plugin, and a Settings save must not silently drop them. */
  setHooks(hooks: readonly UserHook[]) {
    const cleaned: UserHook[] = [];
    for (const hook of (Array.isArray(hooks) ? hooks : []).slice(0, 100)) {
      if (cleaned.length >= HARNESS_HOOK_LIMIT) break;
      const tool = typeof hook?.tool === "string" ? hook.tool.trim() : "";
      const command = typeof hook?.command === "string" ? hook.command.trim() : "";
      if (!tool || !command || tool.length > HARNESS_HOOK_TOOL_LENGTH || command.length > HARNESS_HOOK_COMMAND_LENGTH) continue;
      const when: "pre" | "post" = hook.when === "pre" ? "pre" : "post";
      cleaned.push(when === "pre" ? { tool, command, when } : { tool, command });
    }
    const pluginHooks = discoverPluginHooks(this.deps.homeDir());
    this.userHooks = [...cleaned, ...pluginHooks.filter((hook) => !cleaned.some((kept) => kept.tool === hook.tool && kept.command === hook.command && (kept.when ?? "post") === (hook.when ?? "post")))];
    return { applied: true, hooks: this.userHooks.length };
  }

  /** Settings → Agent' post-edit diagnostics. Replaces the set; invalid rules are dropped. */
  setDiagnostics(settings: DiagnosticsSettings) {
    if (!settings || settings.enabled !== true) {
      this.diagnostics = { enabled: false, rules: [] };
      return { applied: true, rules: 0 };
    }
    const rules: DiagnosticRule[] = [];
    for (const rule of (Array.isArray(settings.rules) ? settings.rules : []).slice(0, 100)) {
      if (rules.length >= HARNESS_DIAGNOSTIC_RULES_LIMIT) break;
      const command = typeof rule?.command === "string" ? rule.command.trim() : "";
      const extensions = (Array.isArray(rule?.extensions) ? rule.extensions : [])
        .filter((extension): extension is string => typeof extension === "string")
        .map((extension) => extension.trim().toLowerCase())
        .filter((extension) => extension.startsWith(".") && extension.length <= HARNESS_DIAGNOSTIC_EXTENSION_LENGTH)
        .slice(0, HARNESS_DIAGNOSTIC_EXTENSIONS_LIMIT);
      if (!command || command.length > HARNESS_DIAGNOSTIC_COMMAND_LENGTH || !extensions.length) continue;
      rules.push({ extensions, command });
    }
    this.diagnostics = { enabled: true, rules };
    return { applied: true, rules: rules.length };
  }

  /** Stop a running status-line or verification command; the host is shutting down. */
  abortAll(): void {
    this.statusCommandAbort?.abort();
    this.statusCommandAbort = null;
    for (const controller of this.verifyAborts) controller.abort();
    this.verifyAborts.clear();
  }

  /** Run the user's post-tool hooks for a finished call. Sandboxed, bounded and non-fatal. */
  async runUserHooks(context: CommandContext, call: { name: string }, signal: AbortSignal): Promise<string> {
    if (!this.userHooks.length || context.readOnly) return "";
    const matching = this.userHooks.filter((hook) => (hook.when ?? "post") === "post" && (hook.tool === "*" || hook.tool === call.name));
    const lines: string[] = [];
    let budget = HOOK_MODEL_TOTAL_MAX;
    for (const hook of matching) {
      if (signal.aborted || this.deps.isStopping() || budget <= 0) break;
      const output = await this.runUserHook(context, hook, call.name, signal);
      if (!output) continue;
      const line = `- After ${call.name}: ${output}`.slice(0, budget);
      lines.push(line);
      budget -= line.length;
    }
    return lines.join("\n");
  }

  /** Returns a bounded slice for the model; the command itself is never echoed, since it may hold a secret. */
  private async runUserHook(context: CommandContext, hook: UserHook, toolName: string, signal: AbortSignal): Promise<string> {
    const { text } = await this.runSandboxCommand(context, hook.command, signal,
      { timeoutMs: HOOK_TIMEOUT_MS, outputMax: HOOK_OUTPUT_MAX, modelMax: HOOK_MODEL_OUTPUT_MAX },
      {
        result: (exitCode, summary) => `Hook after ${toolName} exited ${exitCode}: ${summary}`,
        failure: (detail) => `Hook after ${toolName} (${hook.command}) failed: ${detail}`,
      });
    return text;
  }

  /**
   * Run the user's pre-tool hooks for a call that permission has allowed but
   * that has not executed yet (D4.17, closing D3.2's pre-tool residual). Each
   * runs sandboxed with no network, like a post hook, and receives the frozen
   * call as JSON on stdin, bounded, so it can inspect the exact input (a
   * Claude Code PreToolUse hook reads the same shape). Exit 0 allows the call.
   * Exit 2 blocks it and stdout becomes the reason shown to the model;
   * `{"decision":"block","reason":…}` on stdout also blocks on a clean exit,
   * which is the Claude Code JSON contract. Any other non-zero exit, a
   * timeout, or a cancelled signal blocks too: a guard that cannot answer
   * does not wave the call through (fail closed). Post hooks stay advisory and
   * never fail the turn; a pre hook is a guard the user asked for, so its
   * failure is the call's failure, reported like a deny. Returns the block
   * reason, or null when the call may run.
   */
  async runPreToolHooks(context: CommandContext, call: { name: string; input: unknown }, signal: AbortSignal): Promise<string | null> {
    if (!this.userHooks.length || context.readOnly) return null;
    const matching = this.userHooks.filter((hook) => hook.when === "pre" && (hook.tool === "*" || hook.tool === call.name));
    if (!matching.length) return null;
    const stdinText = JSON.stringify({ toolName: call.name, toolInput: call.input ?? {} });
    for (const hook of matching) {
      if (signal.aborted || this.deps.isStopping()) return "The turn was cancelled before the tool ran.";
      const { text, exitCode } = await this.runSandboxCommand(context, hook.command, signal,
        { timeoutMs: HOOK_TIMEOUT_MS, outputMax: HOOK_OUTPUT_MAX, modelMax: HOOK_MODEL_OUTPUT_MAX },
        {
          result: () => `Pre-tool hook before ${call.name} finished.`,
          failure: (detail) => `Pre-tool hook before ${call.name} failed: ${detail}`,
        },
        stdinText);
      const detail = text.replace(/ \(exit \d+\)$/, "").trim();
      if (exitCode === 0) {
        const block = preHookBlockReason(detail === "no output" ? "" : detail);
        if (block) return `A pre-tool hook blocked ${call.name}: ${block}`;
        continue;
      }
      if (exitCode === 2) return `A pre-tool hook blocked ${call.name}${detail && detail !== "no output" ? `: ${detail}` : "."}`;
      if (exitCode === 127) return `A pre-tool hook for ${call.name} could not run (${detail || "spawn failure"}), so the call did not run.`;
      return `A pre-tool hook for ${call.name} exited ${exitCode}${detail && detail !== "no output" ? `: ${detail}` : ""}, so the call did not run.`;
    }
    return null;
  }

  /** Run the user's diagnostics for a file an edit just changed. Sandboxed, bounded and non-fatal. */
  async runDiagnostics(context: CommandContext, path: string, signal: AbortSignal): Promise<string> {
    if (!this.diagnostics.enabled || !this.diagnostics.rules.length || context.readOnly) return "";
    const lower = path.toLowerCase();
    const matching = this.diagnostics.rules.filter((rule) => rule.extensions.some((extension) => lower.endsWith(extension)));
    const lines: string[] = [];
    let budget = DIAGNOSTIC_MODEL_TOTAL_MAX;
    for (const rule of matching) {
      if (signal.aborted || this.deps.isStopping() || budget <= 0) break;
      const output = await this.runDiagnosticRule(context, rule, signal);
      if (!output) continue;
      const line = `- Diagnostics for ${rule.extensions.join(", ")}: ${output}`.slice(0, budget);
      lines.push(line);
      budget -= line.length;
    }
    return lines.join("\n");
  }

  /** Returns a bounded slice for the model; the command itself is never echoed, since it may hold a secret. */
  private async runDiagnosticRule(context: CommandContext, rule: DiagnosticRule, signal: AbortSignal): Promise<string> {
    const label = rule.extensions.join(", ");
    const { text } = await this.runSandboxCommand(context, rule.command, signal,
      { timeoutMs: DIAGNOSTIC_TIMEOUT_MS, outputMax: DIAGNOSTIC_OUTPUT_MAX, modelMax: DIAGNOSTIC_MODEL_OUTPUT_MAX },
      {
        result: (exitCode, summary) => `Diagnostics for ${label} exited ${exitCode}: ${summary}`,
        failure: (detail) => `Diagnostics for ${label} failed: ${detail}`,
      });
    return text;
  }

  /** The one offline sandbox runner behind pre/post-tool hooks and post-edit diagnostics. Never echoes the command to the model; `exitCode` is 127 when the command could not spawn at all. */
  private async runSandboxCommand(
    context: CommandContext,
    command: string,
    signal: AbortSignal,
    bounds: { timeoutMs: number; outputMax: number; modelMax: number },
    notices: { result: (exitCode: number, summary: string) => string; failure: (detail: string) => string },
    stdinText?: string,
  ): Promise<{ text: string; exitCode: number }> {
    const notify = context.notify;
    let child: ReturnType<typeof spawnShell>["child"] | undefined;
    try {
      child = spawnShell(context.workspaceRoot, command, false, this.deps.protectedPatterns()).child;
      const proc = child;
      proc.stdin.on("error", () => { /* a hook that exits before reading its input is just a hook that exited */ });
      if (stdinText) proc.stdin.end(stdinText); else proc.stdin.end();
      let stdout = "";
      const decoder = new StringDecoder("utf8");
      const take = (chunk: Buffer) => {
        if (stdout.length >= bounds.outputMax) return;
        stdout += decoder.write(chunk);
        if (stdout.length > bounds.outputMax) stdout = stdout.slice(0, bounds.outputMax);
      };
      proc.stdout.on("data", take);
      proc.stderr.on("data", take);
      let endNow: (() => void) | undefined;
      const stop = () => { void terminateTree(proc); const ceiling = setTimeout(() => endNow?.(), 3000); ceiling.unref(); };
      const timer = setTimeout(stop, bounds.timeoutMs);
      timer.unref();
      const abort = () => stop();
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      const exitCode = await new Promise<number>((done) => {
        let finished = false;
        let status = 1;
        let drain: ReturnType<typeof setTimeout> | undefined;
        const finish = (code: number) => {
          if (finished) return;
          finished = true;
          if (drain) clearTimeout(drain);
          proc.stdout.destroy();
          proc.stderr.destroy();
          done(code);
        };
        endNow = () => finish(status);
        proc.on("exit", (code) => { status = code ?? 1; drain = setTimeout(() => finish(status), 200); });
        proc.on("close", (code) => finish(code ?? status));
        proc.on("error", () => finish(127));
      });
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      const raw = stdout.trim();
      const summary = raw ? raw.slice(0, bounds.modelMax) : "no output";
      notify(exitCode === 0 ? "info" : "warning", notices.result(exitCode, summary));
      if (!raw) return { text: exitCode === 0 ? "" : `exited ${exitCode} with no output`, exitCode };
      const cut = raw.length > bounds.modelMax ? " …[cut]" : "";
      return { text: `${summary}${cut}${exitCode === 0 ? "" : ` (exit ${exitCode})`}`, exitCode };
    } catch (error) {
      if (child) void terminateTree(child).catch(() => undefined);
      const detail = error instanceof Error ? error.message : String(error);
      notify("warning", notices.failure(detail));
      return { text: `could not run (${detail.slice(0, 200)})`, exitCode: 127 };
    }
  }

  private async executeSandboxedCommand(
    workspaceRoot: string,
    command: string,
    controller: AbortController,
    options: { timeoutMs: number; captureMax: number; combineStderr: boolean },
  ): Promise<{ exitCode: number; timedOut: boolean; aborted: boolean; output: string }> {
    let child: ReturnType<typeof spawnShell>["child"] | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let killCeiling: ReturnType<typeof setTimeout> | undefined;
    let abortHandler: (() => void) | undefined;
    try {
      child = spawnShell(workspaceRoot, command, false, this.deps.protectedPatterns()).child;
      const proc = child;
      proc.stdin.on("error", () => {});
      proc.stdin.end();
      let output = "";
      const decoder = new StringDecoder("utf8");
      const take = (chunk: Buffer) => {
        if (output.length >= options.captureMax) return;
        output += decoder.write(chunk);
        if (output.length > options.captureMax) output = output.slice(0, options.captureMax);
      };
      proc.stdout.on("data", take);
      proc.stdout.on("error", () => {});
      if (options.combineStderr) proc.stderr.on("data", take);
      else proc.stderr.resume();
      proc.stderr.on("error", () => {});
      let timedOut = false;
      let endNow: (() => void) | undefined;
      const stop = () => {
        void terminateTree(proc);
        if (!killCeiling) {
          killCeiling = setTimeout(() => endNow?.(), 1_000);
          killCeiling.unref();
        }
      };
      timer = setTimeout(() => { timedOut = true; stop(); }, options.timeoutMs);
      timer.unref();
      abortHandler = () => stop();
      controller.signal.addEventListener("abort", abortHandler, { once: true });
      if (controller.signal.aborted) abortHandler();
      const exitCode = await new Promise<number>((done) => {
        let finished = false;
        let status = 1;
        let drain: ReturnType<typeof setTimeout> | undefined;
        const finish = (code: number) => {
          if (finished) return;
          finished = true;
          if (drain) clearTimeout(drain);
          proc.stdout.destroy();
          proc.stderr.destroy();
          done(code);
        };
        endNow = () => finish(status);
        proc.on("exit", (code) => { status = code ?? 1; drain = setTimeout(() => finish(status), 200); });
        proc.on("close", (code) => finish(code ?? status));
        proc.on("error", () => finish(127));
      });
      return {
        exitCode,
        timedOut,
        aborted: controller.signal.aborted,
        output: output + decoder.end(),
      };
    } catch (error) {
      if (child) void terminateTree(child).catch(() => undefined);
      const detail = error instanceof Error ? error.message : String(error);
      return { exitCode: 127, timedOut: false, aborted: controller.signal.aborted, output: detail };
    } finally {
      if (timer) clearTimeout(timer);
      if (killCeiling) clearTimeout(killCeiling);
      if (abortHandler) controller.signal.removeEventListener("abort", abortHandler);
    }
  }

  /** Run a user-configured status-line command offline in the workspace sandbox; failures return `{ ok: false, text: "" }`. */
  async runStatusCommand(input: { workspaceRoot: string; command: string; timeoutMs?: number }): Promise<{ ok: boolean; text: string }> {
    const command = typeof input.command === "string" ? input.command.trim() : "";
    if (this.deps.isStopping() || !input.workspaceRoot || !command || statusLineCommandProblem(command)) {
      return { ok: false, text: "" };
    }
    this.statusCommandAbort?.abort();
    const controller = new AbortController();
    this.statusCommandAbort = controller;
    const timeoutMs = typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs)
      ? Math.min(STATUS_LINE_TIMEOUT_MAX_MS, Math.max(STATUS_LINE_TIMEOUT_MIN_MS, Math.floor(input.timeoutMs)))
      : STATUS_LINE_TIMEOUT_DEFAULT_MS;
    try {
      const result = await this.executeSandboxedCommand(input.workspaceRoot, command, controller, {
        timeoutMs,
        captureMax: STATUS_LINE_CAPTURE_MAX,
        combineStderr: false,
      });
      if (result.timedOut || result.aborted || result.exitCode !== 0) return { ok: false, text: "" };
      const text = sanitizeStatusLineOutput(result.output);
      return text ? { ok: true, text } : { ok: false, text: "" };
    } finally {
      if (this.statusCommandAbort === controller) this.statusCommandAbort = null;
    }
  }

  /** Run a verification command offline inside a workspace or worktree sandbox (Phase 3.1 Worktree Arena). */
  async runVerifyCommand(input: { workspaceRoot: string; command: string; timeoutMs?: number }): Promise<{ ok: boolean; exitCode: number; timedOut: boolean; durationMs: number; output: string }> {
    const startedAt = Date.now();
    const workspaceRoot = typeof input.workspaceRoot === "string" ? input.workspaceRoot.trim() : "";
    const command = typeof input.command === "string" ? input.command.trim() : "";
    if (!workspaceRoot || !command || command.length > VERIFY_COMMAND_LIMIT || /[\u0000-\u001f\u007f-\u009f]/.test(command)) {
      throw new Error("A single-line verification command (at most 512 characters without control characters) and workspace are required.");
    }
    if (this.deps.isStopping()) {
      return { ok: false, exitCode: 1, timedOut: false, durationMs: 0, output: "The agent host is stopping." };
    }
    const timeoutMs = typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs)
      ? Math.min(VERIFY_TIMEOUT_MAX_MS, Math.max(VERIFY_TIMEOUT_MIN_MS, Math.floor(input.timeoutMs)))
      : VERIFY_TIMEOUT_DEFAULT_MS;
    const controller = new AbortController();
    this.verifyAborts.add(controller);
    try {
      const result = await this.executeSandboxedCommand(workspaceRoot, command, controller, {
        timeoutMs,
        captureMax: VERIFY_CAPTURE_MAX,
        combineStderr: true,
      });
      const redacted = diagnosticRedactor.text(result.output).trim();
      const output = result.timedOut && !redacted
        ? `Verification timed out after ${Math.round(timeoutMs / 1000)}s.`
        : redacted;
      return {
        ok: !result.timedOut && !result.aborted && result.exitCode === 0,
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        durationMs: Math.max(0, Date.now() - startedAt),
        output,
      };
    } finally {
      this.verifyAborts.delete(controller);
    }
  }
}
