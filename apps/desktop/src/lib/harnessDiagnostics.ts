import type { DiagnosticRule, DiagnosticsSettings } from "./types";

/** Mirrors `MAX_DIAGNOSTIC_RULES`, the extension bounds and `DIAGNOSTIC_COMMAND_LIMIT` in the host and native DTO. */
export const HARNESS_DIAGNOSTIC_RULES_LIMIT = 12;
export const HARNESS_DIAGNOSTIC_EXTENSIONS_LIMIT = 10;
export const HARNESS_DIAGNOSTIC_EXTENSION_LENGTH = 16;
export const HARNESS_DIAGNOSTIC_COMMAND_LENGTH = 4096;
/** The comma-separated extensions field: ten entries of at most 16 bytes plus a separator each. */
export const HARNESS_DIAGNOSTIC_EXTENSIONS_FIELD_LENGTH = HARNESS_DIAGNOSTIC_EXTENSIONS_LIMIT * (HARNESS_DIAGNOSTIC_EXTENSION_LENGTH + 1);

/** Why the native side would refuse this rule, or null. Newlines and tabs are allowed in a command. */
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
 * Read saved diagnostics settings. Enabled only when explicitly turned on;
 * order is kept, duplicates collapse, and anything the native side would
 * refuse is dropped rather than failing the whole settings write.
 */
export function normalizeHarnessDiagnostics(value: unknown): DiagnosticsSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { enabled: false, rules: [] };
  const source = value as Record<string, unknown>;
  if (source.enabled !== true) return { enabled: false, rules: [] };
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
  return { enabled: true, rules };
}
