/**
 * The one normalization contract for the app's saved Harness settings. The
 * desktop persistence path and the terminal CLI both read through these
 * functions, so a fixture that is safe in Settings is safe in `glitter` too.
 * Invalid and duplicate entries are dropped, never widened into a grant; the
 * caller is told what was skipped so a reload can report revoked values.
 */

export type UserHook = { tool: string; command: string; when?: "pre" | "post" };
export type DiagnosticRule = { extensions: string[]; command: string };
export type DiagnosticsSettings = { enabled: boolean; rules: DiagnosticRule[] };

export type HarnessLimits = {
  maxSteps: number;
  maxSubagentSteps: number;
  approvalTtlMs: number;
  retryElapsedMs: number;
};

export const DEFAULT_HARNESS_LIMITS: HarnessLimits = {
  maxSteps: 80,
  maxSubagentSteps: 24,
  approvalTtlMs: 600_000,
  retryElapsedMs: 120_000,
};

export const HARNESS_LIMITS_BOUNDS: Record<keyof HarnessLimits, { min: number; max: number }> = {
  maxSteps: { min: 1, max: 400 },
  maxSubagentSteps: { min: 1, max: 100 },
  approvalTtlMs: { min: 30_000, max: 3_600_000 },
  retryElapsedMs: { min: 0, max: 600_000 },
};

/** Mirrors `RULES_LIMIT` and `RULE_LIMIT` in the native DTO. */
export const HARNESS_RULE_LIMIT = 200;
export const HARNESS_RULE_LENGTH = 300;
const RULE_EFFECTS = ["allow", "deny"] as const;

/** Why the native side would refuse this rule text. Syntax is the harness's answer, not this one's. */
export function harnessRuleProblem(rule: string): string | null {
  const text = rule.trim();
  if (!text) return "Write a rule, such as Bash(npm test).";
  if (new TextEncoder().encode(text).length > HARNESS_RULE_LENGTH) return `A rule is at most ${HARNESS_RULE_LENGTH} bytes.`;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(text)) return "A rule cannot contain control characters.";
  return null;
}

export type SettingsPermissionRule = { effect: "allow" | "deny"; rule: string };

/** Read saved rules. Order is kept, duplicates collapse, and invalid entries are dropped. */
export function normalizeHarnessRules(value: unknown): SettingsPermissionRule[] {
  if (!Array.isArray(value)) return [];
  const out: SettingsPermissionRule[] = [];
  for (const entry of value) {
    const effect = RULE_EFFECTS.find((candidate) => candidate === entry?.effect);
    const rule = typeof entry?.rule === "string" ? entry.rule.trim() : "";
    if (!effect || harnessRuleProblem(rule)) continue;
    if (out.some((kept) => kept.effect === effect && kept.rule === rule)) continue;
    out.push({ effect, rule });
    if (out.length >= HARNESS_RULE_LIMIT) break;
  }
  return out;
}

/** Canonical-root rule lists; a relative or control-character path is never a scope. */
export function normalizeWorkspaceHarnessRules(value: unknown): Record<string, SettingsPermissionRule[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([path, entries]) => {
    if (!path.startsWith("/") || /[\u0000-\u001f\u007f-\u009f]/.test(path)) return [];
    const rules = normalizeHarnessRules(entries);
    return rules.length ? [[path, rules]] : [];
  }));
}

/** Mirrors `PROTECTED_PATH_LIMIT` and `PROTECTED_PATH_LENGTH` in the native DTO. */
export const PROTECTED_PATH_LIMIT = 100;
export const PROTECTED_PATH_LENGTH = 200;

export const DEFAULT_PROTECTED_PATHS: readonly string[] = [
  "AGENTS.md", "CLAUDE.md", ".glitter/**", ".agents/**",
  ".env", ".env.*", ".envrc",
  "*.pem", "*.key", "*.p12", "*.pfx", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519",
];

/** Why a protected-path pattern would be refused, or null. */
export function protectedPathProblem(pattern: string): string | null {
  const text = pattern.trim();
  if (!text) return "Write a path or pattern, such as .env or secrets/**.";
  if (new TextEncoder().encode(text).length > PROTECTED_PATH_LENGTH) return `A pattern is at most ${PROTECTED_PATH_LENGTH} bytes.`;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(text)) return "A pattern cannot contain control characters.";
  if (text.startsWith("/") || text.startsWith("~")) return "A pattern names a path inside the workspace.";
  if (text.split("/").some((part) => part === ".." || part === "." || part === "")) return "A pattern cannot contain empty, . or .. parts.";
  if (/[[\]{}\\"]/.test(text)) return "A pattern may use * and ? only.";
  if (text === "**" || text === "*") return "That would protect every file; use a narrower pattern.";
  return null;
}

/** Saved patterns, valid and unique, in order; undefined (the defaults) when nothing was saved. */
export function normalizeProtectedPaths(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const text = entry.trim();
    if (protectedPathProblem(text) || out.includes(text)) continue;
    out.push(text);
    if (out.length >= PROTECTED_PATH_LIMIT) break;
  }
  return out;
}

/** The list in effect: what the user saved, or the defaults. */
export function effectiveProtectedPaths(value: unknown): string[] {
  return normalizeProtectedPaths(value) ?? [...DEFAULT_PROTECTED_PATHS];
}

const clamp = (value: unknown, key: keyof HarnessLimits): number => {
  const { min, max } = HARNESS_LIMITS_BOUNDS[key];
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_HARNESS_LIMITS[key];
  return Math.min(max, Math.max(min, Math.floor(value)));
};

/** Clamp a persisted or typed run-limits document to the desktop DTO's bounds. */
export function normalizeHarnessLimits(value: unknown): HarnessLimits {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return {
    maxSteps: clamp(source.maxSteps, "maxSteps"),
    maxSubagentSteps: clamp(source.maxSubagentSteps, "maxSubagentSteps"),
    approvalTtlMs: clamp(source.approvalTtlMs, "approvalTtlMs"),
    retryElapsedMs: clamp(source.retryElapsedMs, "retryElapsedMs"),
  };
}

/** Mirrors `HOOKS_LIMIT`, `HOOK_TOOL_LIMIT` and `HOOK_COMMAND_LIMIT` in the native DTO. */
export const HARNESS_HOOK_LIMIT = 20;
export const HARNESS_HOOK_TOOL_LENGTH = 120;
export const HARNESS_HOOK_COMMAND_LENGTH = 4096;

/** Normalize the optional timing: absent or unrecognized means a post-tool hook, as before. */
export function normalizeHookWhen(value: unknown): "pre" | "post" {
  return value === "pre" ? "pre" : "post";
}

/** Why the native side would refuse this hook, or null. Newlines and tabs are allowed in a command. */
export function harnessHookProblem(hook: { tool?: unknown; command?: unknown; when?: unknown }): string | null {
  const tool = typeof hook?.tool === "string" ? hook.tool.trim() : "";
  const command = typeof hook?.command === "string" ? hook.command.trim() : "";
  if (hook?.when !== undefined && hook.when !== "pre" && hook.when !== "post") return "Run a hook before or after the tool.";
  if (!tool) return "Name the tool to run after, or * for every tool.";
  if (new TextEncoder().encode(tool).length > HARNESS_HOOK_TOOL_LENGTH) return `A tool name is at most ${HARNESS_HOOK_TOOL_LENGTH} bytes.`;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(tool)) return "A tool name cannot contain control characters.";
  if (!command) return "Write the command to run, such as npm run format.";
  if (new TextEncoder().encode(command).length > HARNESS_HOOK_COMMAND_LENGTH) return `A command is at most ${HARNESS_HOOK_COMMAND_LENGTH} bytes.`;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(command)) return "A command cannot contain control characters.";
  return null;
}

export function normalizeHarnessHooks(value: unknown): UserHook[] {
  if (!Array.isArray(value)) return [];
  const out: UserHook[] = [];
  for (const entry of value) {
    const tool = typeof entry?.tool === "string" ? entry.tool.trim() : "";
    const command = typeof entry?.command === "string" ? entry.command.trim() : "";
    if (harnessHookProblem({ tool, command, when: entry?.when })) continue;
    const when = normalizeHookWhen(entry?.when);
    if (out.some((kept) => kept.tool === tool && kept.command === command && (kept.when ?? "post") === when)) continue;
    out.push(when === "pre" ? { tool, command, when } : { tool, command });
    if (out.length >= HARNESS_HOOK_LIMIT) break;
  }
  return out;
}

/** Mirrors the host's bounds and the native DTO's diagnostic field limits. */
export const HARNESS_DIAGNOSTIC_RULES_LIMIT = 12;
export const HARNESS_DIAGNOSTIC_EXTENSIONS_LIMIT = 10;
export const HARNESS_DIAGNOSTIC_EXTENSION_LENGTH = 16;
export const HARNESS_DIAGNOSTIC_COMMAND_LENGTH = 4096;
export const HARNESS_DIAGNOSTIC_EXTENSIONS_FIELD_LENGTH = HARNESS_DIAGNOSTIC_EXTENSIONS_LIMIT * (HARNESS_DIAGNOSTIC_EXTENSION_LENGTH + 1);

export function harnessDiagnosticProblem(rule: { extensions?: unknown; command?: unknown }): string | null {
  const extensions = (Array.isArray(rule?.extensions) ? rule.extensions : [])
    .filter((extension): extension is string => typeof extension === "string")
    .map((extension) => extension.trim().toLowerCase());
  if (!extensions.length) return "Name at least one file extension, such as .ts.";
  if (extensions.length > HARNESS_DIAGNOSTIC_EXTENSIONS_LIMIT) return `At most ${HARNESS_DIAGNOSTIC_EXTENSIONS_LIMIT} extensions per rule.`;
  for (const extension of extensions) {
    if (!extension.startsWith(".") || extension.length < 2) return "An extension starts with a dot, such as .ts.";
    if (new TextEncoder().encode(extension).length > HARNESS_DIAGNOSTIC_EXTENSION_LENGTH) return `An extension is at most ${HARNESS_DIAGNOSTIC_EXTENSION_LENGTH} bytes.`;
    if (/[\u0000-\u001f\u007f-\u009f]/.test(extension)) return "An extension cannot contain control characters.";
  }
  const command = typeof rule?.command === "string" ? rule.command.trim() : "";
  if (!command) return "Write the command to run, such as npm run typecheck.";
  if (new TextEncoder().encode(command).length > HARNESS_DIAGNOSTIC_COMMAND_LENGTH) return `A command is at most ${HARNESS_DIAGNOSTIC_COMMAND_LENGTH} bytes.`;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(command)) return "A command cannot contain control characters.";
  return null;
}

/**
 * A workspace's Done contract (Differentiation 4.2): what a Build turn that
 * changed files must satisfy before it counts as done. Checks run offline in
 * the workspace sandbox, like Arena verification.
 */
export type DoneContract = {
  enabled: boolean;
  /** Single-line commands that must exit 0. */
  checks: string[];
  /** Most files the turn may change through its edit tools; null for no limit. */
  maxChangedFiles: number | null;
  /** Fail when the turn edited a protected file (after approval). */
  protectedUntouched: boolean;
  /** Fail when the thread's browser logged new console or network errors during the turn. */
  noNewBrowserErrors: boolean;
};

export const DONE_CONTRACT_MAX_CHECKS = 5;
export const DONE_CONTRACT_COMMAND_LIMIT = 512;
export const DONE_CONTRACT_MAX_FILES_LIMIT = 1_000;
export const DISABLED_DONE_CONTRACT: DoneContract = { enabled: false, checks: [], maxChangedFiles: null, protectedUntouched: true, noNewBrowserErrors: false };

/** Why a check command cannot be used, or null. The same rule as Arena verification. */
export function doneCheckProblem(command: string): string | null {
  if (!command) return "Enter a command.";
  if (command.length > DONE_CONTRACT_COMMAND_LIMIT) return `Keep the command under ${DONE_CONTRACT_COMMAND_LIMIT} characters.`;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(command)) return "Use a single line without control characters.";
  return null;
}

/** A contract as the app or CLI stored it, made safe; anything unusable is dropped, never guessed. */
export function normalizeDoneContract(value: unknown): DoneContract {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ...DISABLED_DONE_CONTRACT };
  const source = value as Record<string, unknown>;
  const checks: string[] = [];
  for (const entry of Array.isArray(source.checks) ? source.checks : []) {
    const command = typeof entry === "string" ? entry.trim() : "";
    if (doneCheckProblem(command) || checks.includes(command)) continue;
    checks.push(command);
    if (checks.length >= DONE_CONTRACT_MAX_CHECKS) break;
  }
  const max = source.maxChangedFiles;
  const maxChangedFiles = typeof max === "number" && Number.isInteger(max) && max >= 1 && max <= DONE_CONTRACT_MAX_FILES_LIMIT ? max : null;
  return {
    enabled: source.enabled === true,
    checks,
    maxChangedFiles,
    protectedUntouched: source.protectedUntouched !== false,
    noNewBrowserErrors: source.noNewBrowserErrors === true,
  };
}

/** Most workspaces that keep a Done contract in one settings document. */
export const DONE_CONTRACT_WORKSPACE_LIMIT = 200;

/** Done contracts by canonical workspace root; a relative or control-character path is never a key. */
export function normalizeWorkspaceDoneContracts(value: unknown): Record<string, DoneContract> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value)
    .filter(([path]) => path.startsWith("/") && !/[\u0000-\u001f\u007f-\u009f]/.test(path))
    .slice(0, DONE_CONTRACT_WORKSPACE_LIMIT)
    .map(([path, contract]) => [path, normalizeDoneContract(contract)]));
}

export function normalizeHarnessDiagnostics(value: unknown): DiagnosticsSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { enabled: false, rules: [] };
  const source = value as Record<string, unknown>;
  if (typeof source.enabled !== "boolean") return { enabled: false, rules: [] };
  const rules: DiagnosticRule[] = [];
  for (const entry of (Array.isArray(source.rules) ? source.rules : []) as Array<Record<string, unknown>>) {
    const extensions = (Array.isArray(entry?.extensions) ? entry.extensions : [])
      .filter((extension): extension is string => typeof extension === "string")
      .map((extension) => extension.trim().toLowerCase());
    const command = typeof entry?.command === "string" ? entry.command.trim() : "";
    if (harnessDiagnosticProblem({ extensions, command })) continue;
    if (rules.some((kept) => kept.command === command && kept.extensions.join(",") === extensions.join(","))) continue;
    rules.push({ extensions, command });
    if (rules.length >= HARNESS_DIAGNOSTIC_RULES_LIMIT) break;
  }
  return { enabled: source.enabled, rules };
}

/** Mirrors `OUTPUT_STYLE_LIMIT`, `OUTPUT_STYLE_NAME_LENGTH` and `OUTPUT_STYLE_INSTRUCTIONS_LENGTH` in the native DTO and the host. */
export const HARNESS_OUTPUT_STYLE_LIMIT = 12;
export const HARNESS_OUTPUT_STYLE_NAME_LENGTH = 60;
export const HARNESS_OUTPUT_STYLE_INSTRUCTIONS_LENGTH = 4_000;

export type OutputStyle = { name: string; instructions: string };

/** Why the native side or the host would refuse this output style, or null. Newlines and tabs are allowed in instructions. */
export function outputStyleProblem(style: { name?: unknown; instructions?: unknown }): string | null {
  const name = typeof style?.name === "string" ? style.name.trim() : "";
  const instructions = typeof style?.instructions === "string" ? style.instructions.trim() : "";
  if (!name) return "Name the output style.";
  if (new TextEncoder().encode(name).length > HARNESS_OUTPUT_STYLE_NAME_LENGTH) return `A name is at most ${HARNESS_OUTPUT_STYLE_NAME_LENGTH} bytes.`;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) return "A name cannot contain control characters.";
  if (!instructions) return "Write the instructions the style adds, such as \"Keep answers under 120 words.\"";
  if (new TextEncoder().encode(instructions).length > HARNESS_OUTPUT_STYLE_INSTRUCTIONS_LENGTH) return `Instructions are at most ${HARNESS_OUTPUT_STYLE_INSTRUCTIONS_LENGTH} bytes.`;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(instructions)) return "Instructions cannot contain control characters.";
  return null;
}

export function normalizeOutputStyles(value: unknown): OutputStyle[] {
  if (!Array.isArray(value)) return [];
  const out: OutputStyle[] = [];
  for (const entry of value) {
    const name = typeof entry?.name === "string" ? entry.name.trim() : "";
    const instructions = typeof entry?.instructions === "string" ? entry.instructions.trim() : "";
    if (outputStyleProblem({ name, instructions })) continue;
    if (out.some((kept) => kept.name.toLowerCase() === name.toLowerCase())) continue;
    out.push({ name, instructions });
    if (out.length >= HARNESS_OUTPUT_STYLE_LIMIT) break;
  }
  return out;
}

export function normalizeOutputStyleId(value: unknown, styles: readonly OutputStyle[]): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const wanted = value.trim().toLowerCase();
  return styles.find((style) => style.name.toLowerCase() === wanted)?.name;
}

/** Mirrors `FALLBACKS_LIMIT` and `FALLBACK_MODEL_LIMIT` in the native DTO. */
export const MAX_FALLBACK_MODELS = 5;
export const FALLBACK_MODEL_LIMIT = 200;

/** Mirrors `STATUS_LINE_COMMAND_LIMIT` in the native DTO. */
export const STATUS_LINE_COMMAND_LENGTH = 512;
export const STATUS_LINE_OUTPUT_MAX = 120;

/** Why a user-configured status-line command would be refused, or null when empty/valid. */
export function statusLineCommandProblem(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string") return "A status command must be text.";
  const command = value.trim();
  if (!command) return null;
  if (new TextEncoder().encode(command).length > STATUS_LINE_COMMAND_LENGTH) {
    return `A status command is at most ${STATUS_LINE_COMMAND_LENGTH} bytes.`;
  }
  if (/[\u0000-\u001f\u007f-\u009f]/.test(command)) {
    return "A status command must be a single line without control characters.";
  }
  return null;
}

export function normalizeStatusLineCommand(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const command = value.trim();
  return command && statusLineCommandProblem(command) === null ? command : undefined;
}

/** First non-empty single line of command output with terminal controls stripped and length capped. */
export function sanitizeStatusLineOutput(raw: string): string {
  if (typeof raw !== "string" || !raw) return "";
  const noAnsi = raw
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "");
  for (const line of noAnsi.split(/\r\n|\n|\r/)) {
    const cleaned = line
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) continue;
    const chars = Array.from(cleaned);
    return chars.length > STATUS_LINE_OUTPUT_MAX
      ? `${chars.slice(0, STATUS_LINE_OUTPUT_MAX - 1).join("")}…`
      : cleaned;
  }
  return "";
}

export function normalizeHarnessFallbacks(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const models: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const id = entry.trim();
    if (!id || id.length > FALLBACK_MODEL_LIMIT || seen.has(id)) continue;
    seen.add(id);
    models.push(id);
    if (models.length >= MAX_FALLBACK_MODELS) break;
  }
  return models;
}

export type SettingsPolicy = {
  rules: SettingsPermissionRule[];
  workspaceRules: Record<string, SettingsPermissionRule[]>;
  protectedPaths: string[];
  limits: HarnessLimits;
  hooks: UserHook[];
  diagnostics: DiagnosticsSettings;
  /** Done contracts by canonical workspace root (Differentiation 4.2). */
  doneContracts: Record<string, DoneContract>;
  fallbacks: string[];
  /** Lean Loop, the working style every model gets. On unless the settings turn it off. */
  leanLoop: boolean;
  /** Named output styles; the chosen one's instructions join every prompt. */
  outputStyles: OutputStyle[];
  /** The chosen style's name, or undefined for none. */
  outputStyleId?: string;
  /** Human-readable reasons an entry was dropped, for a reload notice. */
  skipped: string[];
};

function skipped(raw: unknown, kept: number, label: string): string | null {
  return Array.isArray(raw) && raw.length > kept ? `${raw.length - kept} ${label} skipped` : null;
}

/** Normalize the Harness fields of one settings document into an applicable policy. */
export function normalizeSettingsPolicy(raw: unknown): SettingsPolicy {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const rules = normalizeHarnessRules(source.harnessRules);
  const workspaceRules = normalizeWorkspaceHarnessRules(source.workspaceHarnessRules);
  const savedProtectedPaths = normalizeProtectedPaths(source.protectedPaths);
  const protectedPaths = savedProtectedPaths ?? [...DEFAULT_PROTECTED_PATHS];
  const limits = normalizeHarnessLimits(source.harnessLimits);
  const hooks = normalizeHarnessHooks(source.harnessHooks);
  const diagnostics = normalizeHarnessDiagnostics(source.harnessDiagnostics);
  const fallbacks = normalizeHarnessFallbacks(source.harnessFallbacks);
  const outputStyles = normalizeOutputStyles(source.outputStyles);
  const savedScopes = source.workspaceHarnessRules && typeof source.workspaceHarnessRules === "object" && !Array.isArray(source.workspaceHarnessRules) ? Object.keys(source.workspaceHarnessRules).length : 0;
  return {
    rules,
    workspaceRules,
    protectedPaths,
    limits,
    hooks,
    diagnostics,
    doneContracts: normalizeWorkspaceDoneContracts(source.workspaceDoneContracts),
    fallbacks,
    leanLoop: source.leanLoop !== false,
    outputStyles,
    outputStyleId: normalizeOutputStyleId(source.outputStyleId, outputStyles),
    skipped: [
      skipped(source.harnessRules, rules.length, "rule"),
      savedScopes > Object.keys(workspaceRules).length ? `${savedScopes - Object.keys(workspaceRules).length} workspace rule scope(s) skipped` : null,
      skipped(source.protectedPaths, savedProtectedPaths?.length ?? 0, "protected path"),
      skipped(source.harnessHooks, hooks.length, "hook"),
      skipped(source.harnessDiagnostics && (source.harnessDiagnostics as Record<string, unknown>).enabled === true ? (source.harnessDiagnostics as Record<string, unknown>).rules : undefined, diagnostics.rules.length, "diagnostics rule"),
      skipped(source.harnessFallbacks, fallbacks.length, "fallback id"),
      skipped(source.outputStyles, outputStyles.length, "output style"),
    ].filter((reason): reason is string => reason !== null),
  };
}
