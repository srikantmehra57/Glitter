import type { UserHook } from "./types";

/** Mirrors `HOOKS_LIMIT`, `HOOK_TOOL_LIMIT` and `HOOK_COMMAND_LIMIT` in the native DTO, so a save is never refused wholesale. */
export const HARNESS_HOOK_LIMIT = 20;
export const HARNESS_HOOK_TOOL_LENGTH = 120;
export const HARNESS_HOOK_COMMAND_LENGTH = 4096;

/** Why the native side would refuse this hook, or null. Newlines and tabs are allowed in a command. */
export function harnessHookProblem(hook: { tool?: unknown; command?: unknown }): string | null {
  const tool = typeof hook?.tool === "string" ? hook.tool.trim() : "";
  const command = typeof hook?.command === "string" ? hook.command.trim() : "";
  if (!tool) return "Name the tool to run after, or * for every tool.";
  if (new TextEncoder().encode(tool).length > HARNESS_HOOK_TOOL_LENGTH) return `A tool name is at most ${HARNESS_HOOK_TOOL_LENGTH} bytes.`;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(tool)) return "A tool name cannot contain control characters.";
  if (!command) return "Write the command to run, such as npm run format.";
  if (new TextEncoder().encode(command).length > HARNESS_HOOK_COMMAND_LENGTH) return `A command is at most ${HARNESS_HOOK_COMMAND_LENGTH} bytes.`;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(command)) return "A command cannot contain control characters.";
  return null;
}

/**
 * Read saved hooks. Order is kept, duplicates collapse, and anything the native
 * side would refuse is dropped rather than failing the whole settings write.
 */
export function normalizeHarnessHooks(value: unknown): UserHook[] {
  if (!Array.isArray(value)) return [];
  const out: UserHook[] = [];
  for (const entry of value) {
    const tool = typeof entry?.tool === "string" ? entry.tool.trim() : "";
    const command = typeof entry?.command === "string" ? entry.command.trim() : "";
    if (harnessHookProblem({ tool, command })) continue;
    if (out.some((kept) => kept.tool === tool && kept.command === command)) continue;
    out.push({ tool, command });
    if (out.length >= HARNESS_HOOK_LIMIT) break;
  }
  return out;
}