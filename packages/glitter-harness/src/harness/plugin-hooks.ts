import { readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeHarnessHooks, type UserHook } from "../settings-policy.js";

/**
 * Hooks installed from Claude Code plugins (D4.17). The native importer
 * converts a plugin's PreToolUse/PostToolUse `command` hooks into Glitter
 * hooks and writes them, stamped with the installing plugin's id, to
 * `~/.glitter/plugin-hooks.json`. They are user-level like plugin agents:
 * the user installed and enabled the plugin that carries them, so they load
 * in any workspace, under exactly the same sandbox, bounds and trust rules
 * as a hook typed in Settings. A plugin a Claude Code author shipped is
 * not trusted beyond that: the file is re-validated through the same
 * normalization as Settings input, a hand-edited or corrupt file converts
 * to nothing rather than to a widened grant, and turning the plugin off
 * withdraws its entries from the file.
 */

export const PLUGIN_HOOKS_FILE = [".glitter", "plugin-hooks.json"] as const;

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_ENTRIES = 200;

/** The converted, validated plugin hooks on disk, in file order. */
export function discoverPluginHooks(homeDir: string): UserHook[] {
  if (!homeDir) return [];
  let text: string;
  try {
    text = readFileSync(join(homeDir, ...PLUGIN_HOOKS_FILE), "utf8");
  } catch {
    return [];
  }
  if (new TextEncoder().encode(text).length > MAX_FILE_BYTES) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const entries = parsed.slice(0, MAX_ENTRIES).filter((entry) => {
    const plugin = (entry as { plugin?: unknown } | null)?.plugin;
    return typeof plugin === "string" && plugin.trim().length > 0;
  });
  return normalizeHarnessHooks(entries);
}
