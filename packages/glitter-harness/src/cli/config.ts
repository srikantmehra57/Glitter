import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { PROVIDERS, nativeProviderCredentials, type ProviderCredentials } from "../harness/providers.js";
import { canonicalMcpResourceUrl, nativeMcpOAuthCredentials, safeOAuthUrl, type McpOAuthCredential, type McpOAuthCredentials } from "../harness/mcp-oauth.js";
import { normalizeHarnessLimits, normalizeProtectedPaths, normalizeSettingsPolicy, type DiagnosticsSettings, type HarnessLimits, type SettingsPermissionRule, type SettingsPolicy, type UserHook } from "../settings-policy.js";
import { modelLibraryMigrationFromSettings, type ModelLibraryMigration } from "../model-library-migration.js";

/**
 * What the CLI shares with the app: provider keys from the app's Keychain
 * entry, the app's data folder (so threads appear in both), and the app's
 * defaults. Every read is best-effort: a missing app leaves the CLI usable
 * with environment variables alone.
 */

/** The app's bundle identifier: its Keychain service and its data folder name. */
export const APP_IDENTIFIER = "com.glitter.desktop";
const KEYCHAIN_ACCOUNT = "provider-keys";
const MCP_OAUTH_KEYCHAIN_ACCOUNT = "mcp-oauth-tokens";
/** Bounds mirror the native credential store, so a CLI write cannot create a document the app would refuse. */
const MCP_OAUTH_TOKEN_LIMIT = 16_384;
const MCP_OAUTH_MAX_SERVERS = 64;

export function appDataDir(home = homedir(), platform = process.platform): string {
  if (platform === "darwin") return join(home, "Library", "Application Support", APP_IDENTIFIER);
  return join(process.env.XDG_DATA_HOME || join(home, ".local", "share"), APP_IDENTIFIER);
}

export const settingsFilePath = () => join(appDataDir(), "glitter.json");

/** The Harness session folder. `GLITTER_HARNESS_DIR` wins, as it does for the app's agent process. */
export function harnessDataDir(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env.GLITTER_HARNESS_DIR || join(appDataDir(), "harness");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Environment variables per provider id, first match wins. */
export const PROVIDER_ENV: Record<string, string[]> = {
  anthropic: ["ANTHROPIC_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  google: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  cline: ["CLINE_API_KEY"],
  kilo: ["KILO_API_KEY"],
  meta: ["META_API_KEY"],
  xai: ["XAI_API_KEY"],
  deepseek: ["DEEPSEEK_API_KEY"],
  groq: ["GROQ_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
  nvidia: ["NVIDIA_API_KEY"],
};

/**
 * Address overrides, named as the providers' own SDKs name them. The Anthropic
 * variable is the API host without `/v1`; the OpenAI one includes it.
 */
export const PROVIDER_BASE_ENV: Record<string, { name: string; suffix: string }> = {
  anthropic: { name: "ANTHROPIC_BASE_URL", suffix: "/v1" },
  openai: { name: "OPENAI_BASE_URL", suffix: "" },
};

/** An address a key may be sent to: https anywhere, plain http only to this machine. Mirrors the app's check. */
export function safeBaseUrl(raw: string): string | null {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return null; }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
  if (url.username || url.password) return null;
  return url.toString().replace(/\/+$/, "");
}

/** Keys and addresses from the environment, as credential entries. */
export function envCredentials(env: NodeJS.ProcessEnv): ProviderCredentials {
  const credentials: ProviderCredentials = {};
  for (const [id, names] of Object.entries(PROVIDER_ENV)) {
    const key = names.map((name) => env[name]?.trim()).find(Boolean);
    if (key) credentials[id] = { key };
  }
  for (const [id, { name, suffix }] of Object.entries(PROVIDER_BASE_ENV)) {
    const raw = env[name]?.trim();
    if (!raw) continue;
    const base = safeBaseUrl(raw);
    if (!base) throw new Error(`${name} must be an https address, or http on this machine.`);
    credentials[id] = { ...credentials[id], baseUrl: suffix && !base.endsWith(suffix) ? `${base}${suffix}` : base };
  }
  return credentials;
}

/**
 * The app's saved providers. `security` prints the secret, or its hex form
 * when it holds bytes outside printable ASCII. macOS may ask once whether
 * `security` may read the item; the answer is the user's.
 */
export function keychainCredentials(run: (args: string[]) => string = runSecurity): ProviderCredentials {
  let raw: string;
  try {
    raw = run(["find-generic-password", "-s", APP_IDENTIFIER, "-a", KEYCHAIN_ACCOUNT, "-w"]).trim();
  } catch {
    return {};
  }
  if (/^[0-9a-f]+$/i.test(raw) && raw.length % 2 === 0 && !raw.startsWith("{")) raw = Buffer.from(raw, "hex").toString("utf8");
  try {
    return nativeProviderCredentials(JSON.parse(raw)) ?? {};
  } catch {
    return {};
  }
}

function runSecurity(args: string[]): string {
  return execFileSync("/usr/bin/security", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000 });
}

/** Keychain providers with environment keys laid over them. A custom endpoint keeps its address. */
export function loadCredentials(options: { keychain: boolean; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; read?: (args: string[]) => string }): ProviderCredentials {
  const env = options.env ?? process.env;
  const fromKeychain = options.keychain && (options.platform ?? process.platform) === "darwin" ? keychainCredentials(options.read) : {};
  const merged: ProviderCredentials = { ...fromKeychain };
  for (const [id, credential] of Object.entries(envCredentials(env))) merged[id] = { ...merged[id], ...credential };
  // Registers every key with the redactor, so no error or log can print one.
  return nativeProviderCredentials(merged) ?? {};
}

export function keychainMcpOAuthTokens(options: { keychain: boolean; platform?: NodeJS.Platform; read?: (args: string[]) => string }): McpOAuthCredentials {
  if (!options.keychain || (options.platform ?? process.platform) !== "darwin") return {};
  const run = options.read ?? runSecurity;
  let raw: string;
  try {
    raw = run(["find-generic-password", "-s", APP_IDENTIFIER, "-a", MCP_OAUTH_KEYCHAIN_ACCOUNT, "-w"]).trim();
  } catch {
    return {};
  }
  if (/^[0-9a-f]+$/i.test(raw) && raw.length % 2 === 0 && !raw.startsWith("{")) raw = Buffer.from(raw, "hex").toString("utf8");
  try {
    return nativeMcpOAuthCredentials(JSON.parse(raw));
  } catch {
    return {};
  }
}

/** Known provider names, for messages. */
export function providerName(id: string): string {
  return PROVIDERS.find((provider) => provider.id === id)?.name ?? id;
}

type McpOAuthSecurityRunner = (args: string[]) => string;

function mcpOAuthSecret(value: string | undefined, label: string): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > MCP_OAUTH_TOKEN_LIMIT || /[\u0000-\u001f\u007f]/.test(trimmed)) throw new Error(`Invalid MCP OAuth ${label}.`);
  return trimmed;
}

function mcpOAuthOptional(value: string | undefined, limit: number, label: string): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > limit || /[\u0000-\u001f\u007f]/.test(trimmed)) throw new Error(`Invalid MCP OAuth ${label}.`);
  return trimmed;
}

/**
 * Normalize one credential with the same field bounds and canonical URL rules
 * as the native `mcp_oauth_save` command. The returned object contains only
 * fields the app's keychain reader accepts.
 */
export function normalizeMcpOAuthCredential(serverUrl: string, credential: McpOAuthCredential): { serverUrl: string; credential: McpOAuthCredential } {
  const key = canonicalMcpResourceUrl(serverUrl);
  let tokenEndpoint: string;
  try {
    tokenEndpoint = safeOAuthUrl(credential.tokenEndpoint);
  } catch {
    throw new Error("Invalid MCP OAuth token endpoint.");
  }
  const accessToken = mcpOAuthSecret(credential.accessToken, "access token");
  if (!accessToken) throw new Error("Invalid MCP OAuth access token.");
  const refreshToken = mcpOAuthOptional(credential.refreshToken, MCP_OAUTH_TOKEN_LIMIT, "refresh token");
  const tokenType = mcpOAuthOptional(credential.tokenType, 64, "token type");
  const scope = mcpOAuthOptional(credential.scope, 2_048, "scope");
  const clientId = mcpOAuthOptional(credential.clientId, 512, "client id");
  const clientSecret = mcpOAuthOptional(credential.clientSecret, MCP_OAUTH_TOKEN_LIMIT, "client secret");
  let authorizationServer: string | undefined;
  if (credential.authorizationServer) {
    try {
      authorizationServer = canonicalMcpResourceUrl(credential.authorizationServer);
    } catch {
      throw new Error("Invalid MCP OAuth authorization server.");
    }
  }
  return {
    serverUrl: key,
    credential: {
      accessToken,
      ...(refreshToken ? { refreshToken } : {}),
      ...(tokenType ? { tokenType } : {}),
      ...(typeof credential.expiresAt === "number" && Number.isFinite(credential.expiresAt) ? { expiresAt: credential.expiresAt } : {}),
      ...(scope ? { scope } : {}),
      ...(clientId ? { clientId } : {}),
      ...(clientSecret ? { clientSecret } : {}),
      tokenEndpoint,
      ...(authorizationServer ? { authorizationServer } : {}),
    },
  };
}

function readKeychainMcpOAuthTokens(run: McpOAuthSecurityRunner): McpOAuthCredentials {
  let raw: string;
  try {
    raw = run(["find-generic-password", "-s", APP_IDENTIFIER, "-a", MCP_OAUTH_KEYCHAIN_ACCOUNT, "-w"]).trim();
  } catch {
    return {};
  }
  if (/^[0-9a-f]+$/i.test(raw) && raw.length % 2 === 0 && !raw.startsWith("{")) raw = Buffer.from(raw, "hex").toString("utf8");
  try {
    return nativeMcpOAuthCredentials(JSON.parse(raw));
  } catch {
    return {};
  }
}

function writeKeychainMcpOAuthTokens(tokens: McpOAuthCredentials, run: McpOAuthSecurityRunner): void {
  if (!Object.keys(tokens).length) {
    try {
      run(["delete-generic-password", "-s", APP_IDENTIFIER, "-a", MCP_OAUTH_KEYCHAIN_ACCOUNT]);
    } catch (error) {
      if (!String(error).includes("could not be found")) throw new Error("Could not clear MCP OAuth tokens from the system credential store.");
    }
    return;
  }
  const raw = JSON.stringify(tokens);
  try {
    run(["add-generic-password", "-U", "-s", APP_IDENTIFIER, "-a", MCP_OAUTH_KEYCHAIN_ACCOUNT, "-w", raw]);
  } catch {
    throw new Error("Could not save the MCP OAuth token in the system credential store.");
  }
}

/**
 * Persist one OAuth credential or its removal with a fresh read-merge-write.
 * A later process therefore cannot erase another server's token by writing a
 * stale snapshot, and an empty document deletes the keychain entry like the
 * native store does.
 */
export function saveKeychainMcpOAuthToken(serverUrl: string, credential: McpOAuthCredential, options: { keychain: boolean; platform?: NodeJS.Platform; read?: McpOAuthSecurityRunner; run?: McpOAuthSecurityRunner } = { keychain: true }): McpOAuthCredentials {
  if (!options.keychain || (options.platform ?? process.platform) !== "darwin") return {};
  const normalized = normalizeMcpOAuthCredential(serverUrl, credential);
  const run = options.run ?? runSecurity;
  const tokens = readKeychainMcpOAuthTokens(options.read ?? run);
  if (!Object.hasOwn(tokens, normalized.serverUrl) && Object.keys(tokens).length >= MCP_OAUTH_MAX_SERVERS) {
    throw new Error("Sign out from an MCP server before connecting another.");
  }
  tokens[normalized.serverUrl] = normalized.credential;
  writeKeychainMcpOAuthTokens(tokens, run);
  return tokens;
}

export function removeKeychainMcpOAuthToken(serverUrl: string, options: { keychain: boolean; platform?: NodeJS.Platform; read?: McpOAuthSecurityRunner; run?: McpOAuthSecurityRunner } = { keychain: true }): McpOAuthCredentials {
  if (!options.keychain || (options.platform ?? process.platform) !== "darwin") return {};
  const key = canonicalMcpResourceUrl(serverUrl);
  const run = options.run ?? runSecurity;
  const tokens = readKeychainMcpOAuthTokens(options.read ?? run);
  delete tokens[key];
  writeKeychainMcpOAuthTokens(tokens, run);
  return tokens;
}

export type AppDefaults = {
  modelLibraryMigration?: ModelLibraryMigration;
  modelId?: string;
  effort?: string;
  approvalMode?: string;
  /** Settings → Agent' global rules. Workspace rules are installed separately, by canonical root. */
  rules: SettingsPermissionRule[];
  /** The canonical-root rules for the workspace passed to `appDefaults`; absent when no root was given. */
  workspaceRules?: SettingsPermissionRule[];
  /** Settings → Agent' protected paths; absent means the defaults. */
  protectedPaths?: string[];
  /** Settings → Agent' run limits, normalized to the shared bounds. */
  limits?: HarnessLimits;
  /** Settings → Agent' post-tool hooks; absent means none. */
  hooks?: UserHook[];
  /** Settings → Agent' post-edit diagnostics; absent means disabled. */
  diagnostics?: DiagnosticsSettings;
  /** Settings → Models' fallback chain; absent means none. */
  fallbacks?: string[];
  /**
   * The Orchestrator block a brand-new CLI thread starts with when the app has
   * it enabled. It is deliberately not applied to resumed threads: their own
   * stored Orchestrator/manual state is authoritative.
   */
  orchestrator?: { goal: "cost" | "balanced" | "output"; models: Record<string, { modelId: string; providerId?: string }> };
};

/**
 * The settings root that owns a workspace's rules and trust. An app-managed
 * worktree inherits its source workspace through the native hashed-root layout;
 * no worktree's `.git` file is read to make that decision.
 */
export function canonicalWorkspaceRoot(workspaceRoot: string, file = settingsFilePath()): string {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { settings?: { workspaceHarnessRules?: unknown } };
    const records = parsed.settings?.workspaceHarnessRules;
    if (!records || typeof records !== "object" || Array.isArray(records)) return workspaceRoot;
    const stores = [join(dirname(file), "worktrees"), join(dirname(dirname(file)), "com.musecode.desktop", "worktrees")].flatMap((store) => {
      try { return [realpathSync(store)]; } catch { return []; }
    });
    // Match the native repo_key layout without trusting a worktree's .git file.
    return Object.keys(records).find((root) => stores.some((store) => dirname(workspaceRoot) === join(store, createHash("sha256").update(root).digest("hex").slice(0, 16)))) ?? workspaceRoot;
  } catch {
    return workspaceRoot;
  }
}

const ORCHESTRATOR_GOALS = ["cost", "balanced", "output"] as const;
const ORCHESTRATOR_ROLES = ["lead", "builder", "small", "router", "auditor"] as const;

/**
 * Read the app's Orchestrator start block without importing desktop code into
 * the harness bundle. This mirrors the desktop normalization field for field:
 * malformed roles are dropped, Small-task falls back to Builder, Router falls
 * back to Small-task, the Blind reviewer has no fallback, and an incomplete
 * Lead/Builder pair yields no default. The harness checks the reviewer's family.
 */
function orchestratorDefault(settings: Record<string, unknown>): AppDefaults["orchestrator"] {
  if (settings.orchestratorEnabled !== true) return undefined;
  const rawModels = settings.orchestratorModels;
  if (!rawModels || typeof rawModels !== "object" || Array.isArray(rawModels)) return undefined;
  const clean = (value: unknown, max: number): string | undefined => {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return trimmed && trimmed.length <= max ? trimmed : undefined;
  };
  const assignments: Record<string, { modelId: string; providerId?: string }> = {};
  for (const role of ORCHESTRATOR_ROLES) {
    const entry = (rawModels as Record<string, unknown>)[role];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const modelId = clean(record.modelId, 600);
    if (!modelId) continue;
    const providerId = clean(record.providerId, 200);
    assignments[role] = { modelId, ...(providerId ? { providerId } : {}) };
  }
  const small = assignments.small ?? assignments.builder;
  const router = assignments.router ?? small;
  const models = {
    ...(assignments.lead ? { lead: assignments.lead } : {}),
    ...(assignments.builder ? { builder: assignments.builder } : {}),
    ...(small ? { small } : {}),
    ...(router ? { router } : {}),
    ...(assignments.auditor ? { auditor: assignments.auditor } : {}),
  };
  if (!models.lead || !models.builder) return undefined;
  const goal = ORCHESTRATOR_GOALS.includes(settings.orchestratorGoal as (typeof ORCHESTRATOR_GOALS)[number])
    ? settings.orchestratorGoal as (typeof ORCHESTRATOR_GOALS)[number]
    : "balanced";
  return { goal, models };
}

/** The app's saved defaults from its settings file, normalized exactly like Settings. */
export function appDefaults(file = settingsFilePath(), workspaceRoot?: string): AppDefaults {
  let settings: Record<string, unknown>;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { settings?: unknown };
    settings = parsed.settings && typeof parsed.settings === "object" && !Array.isArray(parsed.settings) ? parsed.settings as Record<string, unknown> : {};
  } catch {
    return { rules: [] };
  }
  const policy = normalizeSettingsPolicy(settings);
  const orchestrator = orchestratorDefault(settings);
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
  const canonical = workspaceRoot ? canonicalWorkspaceRoot(workspaceRoot, file) : undefined;
  const modelId = text(settings.defaultModel);
  const modelLibraryMigration = "modelLibraryMigration" in settings || "hiddenModels" in settings || "hiddenProviders" in settings ? modelLibraryMigrationFromSettings(settings) : undefined;
  return {
    ...(modelLibraryMigration ? { modelLibraryMigration } : {}),
    ...(Array.isArray(settings.protectedPaths) ? { protectedPaths: normalizeProtectedPaths(settings.protectedPaths) } : {}),
    ...(settings.harnessLimits && typeof settings.harnessLimits === "object" ? { limits: normalizeHarnessLimits(settings.harnessLimits) } : {}),
    ...(policy.hooks.length ? { hooks: policy.hooks } : {}),
    ...(policy.diagnostics.enabled ? { diagnostics: policy.diagnostics } : {}),
    ...(policy.fallbacks.length ? { fallbacks: policy.fallbacks } : {}),
    ...(orchestrator ? { orchestrator } : {}),
    // Harness models are `provider/model`. An id saved for an earlier agent has no provider and is ignored.
    ...(modelId?.includes("/") ? { modelId } : {}),
    ...(text(settings.defaultEffort) ? { effort: text(settings.defaultEffort) } : {}),
    ...(text(settings.defaultApprovalMode) ? { approvalMode: text(settings.defaultApprovalMode) } : {}),
    rules: policy.rules,
    ...(canonical ? { workspaceRules: policy.workspaceRules[canonical] ?? [] } : {}),
  };
}

/** Read one settings document into an effective policy; malformed input throws so the last narrow policy stays. */
export function readSettingsPolicy(file = settingsFilePath()): SettingsPolicy {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return normalizeSettingsPolicy({});
    throw error;
  }
  return normalizeSettingsPolicy((JSON.parse(raw) as { settings?: unknown }).settings);
}
