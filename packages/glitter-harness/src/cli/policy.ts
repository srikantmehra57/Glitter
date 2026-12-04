import { statSync } from "node:fs";
import type { McpAuthorization } from "../harness/mcp.js";
import { normalizeSettingsPolicy, type SettingsPermissionRule, type SettingsPolicy } from "../settings-policy.js";
import { canonicalWorkspaceRoot, readSettingsPolicy, settingsFilePath } from "./config.js";

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The CLI's trust and rules are bound to a workspace root, never to the
 * process. A thread resumed from another folder, or opened by an editor over
 * ACP, is resolved to its own stored root before any policy is installed: it
 * gets that root's rules and no trust or MCP approval unless those flags named
 * this root explicitly.
 *
 * The settings document is a live input, not a startup snapshot. Before a
 * resume, send or approval the CLI checks its stamp and reapplies the freshly
 * normalized policy. Reloads are serialized, and a file that cannot be read or
 * parsed leaves the previous, narrower policy in force.
 */
export type CliRootPolicyOptions = {
  /** The folder named by `-C`, or the process folder when `-C` is absent. */
  targetRoot: string;
  /** Trust and, when `--mcp` was given, the reviewed digests for the target root. */
  authorization?: McpAuthorization;
  settingsFile?: string;
  /** Apply the global fields of one normalized policy. */
  applySettings: (policy: SettingsPolicy) => void;
  /** Install one canonical root's workspace rules. */
  applyWorkspaceRules: (root: string, rules: SettingsPermissionRule[]) => void;
  notice?: (message: string) => void;
  /** Test seams: supply a policy or a reader instead of the settings file. */
  initial?: SettingsPolicy;
  read?: (file?: string) => SettingsPolicy;
};

export class CliRootPolicy {
  private readonly target: string;
  private readonly settingsFile: string;
  private readonly canonical = new Map<string, string>();
  private readonly roots = new Set<string>();
  private readonly read: (file?: string) => SettingsPolicy;
  private policy: SettingsPolicy;
  private signature: string;
  private stamp: string | null;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly options: CliRootPolicyOptions) {
    this.settingsFile = options.settingsFile ?? settingsFilePath();
    this.stamp = this.stampOf();
    this.target = canonicalWorkspaceRoot(options.targetRoot, this.settingsFile);
    this.read = options.read ?? readSettingsPolicy;
    this.policy = options.initial ?? this.startupPolicy();
    this.signature = JSON.stringify(this.policy);
    this.options.applySettings(this.policy);
  }

  /**
   * A document that cannot be read or parsed at startup grants nothing, so the
   * defaults apply and the command still runs. The next checkpoint reads a
   * repaired file; a file that stays broken is not reread until it changes.
   */
  private startupPolicy(): SettingsPolicy {
    try {
      return this.read(this.settingsFile);
    } catch (error) {
      this.notify(`Harness settings could not be read; using the defaults. ${reason(error)}`);
      return normalizeSettingsPolicy({});
    }
  }

  /** A notifier that throws must not strand a caller that is waiting on a reload. */
  private notify(message: string) {
    try { this.options.notice?.(message); } catch { /* the policy still applies */ }
  }

  canonicalRoot(root: string): string {
    const known = this.canonical.get(root);
    if (known !== undefined) return known;
    const resolved = canonicalWorkspaceRoot(root, this.settingsFile);
    this.canonical.set(root, resolved);
    return resolved;
  }

  private installRoot(canonical: string): void {
    if (this.roots.has(canonical)) return;
    this.roots.add(canonical);
    this.options.applyWorkspaceRules(canonical, this.policy.workspaceRules[canonical] ?? []);
  }

  /** HarnessHost's authorization lookup: called with a session's stored root. */
  authorization(_sessionId: string, root?: string): McpAuthorization | undefined {
    if (!root) return undefined;
    const canonical = this.canonicalRoot(root);
    this.installRoot(canonical);
    if (canonical !== this.target || !this.options.authorization) return undefined;
    return { ...this.options.authorization };
  }

  private stampOf(): string | null {
    try {
      const stat = statSync(this.settingsFile);
      return `${stat.ino}:${stat.ctimeMs}:${stat.mtimeMs}:${stat.size}`;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : null;
    }
  }

  /** Re-read a changed settings document; concurrent callers share one chain. Never rejects. */
  reloadIfChanged(): Promise<void> {
    const run = async () => {
      const stamp = this.stampOf();
      if (stamp !== null && stamp === this.stamp) return;
      this.stamp = stamp;
      let next: SettingsPolicy;
      try {
        next = this.read(this.settingsFile);
      } catch (error) {
        this.notify(`Harness settings could not be reloaded; keeping the previous policy. ${reason(error)}`);
        return;
      }
      const signature = JSON.stringify(next);
      if (signature === this.signature) return;
      try {
        this.options.applySettings(next);
        for (const root of this.roots) this.options.applyWorkspaceRules(root, next.workspaceRules[root] ?? []);
      } catch (error) {
        // The applied policy is only claimed once the host has taken it, so a
        // failed apply leaves this policy and the next checkpoint able to retry.
        this.notify(`Harness settings could not be applied; keeping the previous policy. ${reason(error)}`);
        return;
      }
      this.policy = next;
      this.signature = signature;
      this.notify(`Harness settings reloaded.${next.skipped.length ? ` Skipped: ${next.skipped.join("; ")}.` : ""}`);
    };
    this.queue = this.queue.then(run, run);
    return this.queue;
  }
}
