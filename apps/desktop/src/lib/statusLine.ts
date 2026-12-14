/** The composer's configurable status line: known fields plus an optional sandboxed command. */
import {
  STATUS_LINE_COMMAND_LENGTH,
  STATUS_LINE_OUTPUT_MAX,
  normalizeStatusLineCommand,
  sanitizeStatusLineOutput,
  statusLineCommandProblem,
} from "../../../../packages/glitter-harness/src/settings-policy";

export {
  STATUS_LINE_COMMAND_LENGTH,
  STATUS_LINE_OUTPUT_MAX,
  normalizeStatusLineCommand,
  sanitizeStatusLineOutput,
  statusLineCommandProblem,
};

/** Fields a status line can show, in display order. */
export const STATUS_LINE_FIELDS = ["model", "context", "branch", "cost", "limits"] as const;
export type StatusLineField = (typeof STATUS_LINE_FIELDS)[number];

export const STATUS_LINE_FIELD_LABELS: Record<StatusLineField, string> = {
  model: "Model",
  context: "Context use",
  branch: "Branch",
  cost: "Thread cost",
  limits: "Run limits",
};

/** Shown for a field whose value is not known yet — a placeholder, never an error. */
export const STATUS_LINE_PLACEHOLDER = "—";

export type StatusLineValues = {
  model?: string | null;
  contextPercent?: number | null;
  branch?: string | null;
  cost?: string | null;
  limits?: string | null;
  commandText?: string | null;
};

const FIELD_TEXT: Record<StatusLineField, (values: StatusLineValues) => string> = {
  model: (values) => values.model?.trim() || STATUS_LINE_PLACEHOLDER,
  context: (values) => values.contextPercent == null || !Number.isFinite(values.contextPercent) ? STATUS_LINE_PLACEHOLDER : `${Math.min(100, Math.max(0, Math.round(values.contextPercent)))}% context`,
  branch: (values) => values.branch?.trim() || STATUS_LINE_PLACEHOLDER,
  cost: (values) => values.cost?.trim() || STATUS_LINE_PLACEHOLDER,
  limits: (values) => values.limits?.trim() || STATUS_LINE_PLACEHOLDER,
};

/** Normalize a saved field list: known fields only, in display order, each once. */
export function normalizeStatusLineFields(value: unknown): StatusLineField[] {
  if (!Array.isArray(value)) return [];
  const wanted = new Set(value.filter((entry): entry is StatusLineField => typeof entry === "string" && (STATUS_LINE_FIELDS as readonly string[]).includes(entry)));
  return STATUS_LINE_FIELDS.filter((field) => wanted.has(field));
}

/**
 * Render the enabled fields (and optional command output) joined by " · ". A
 * field or active command with no output yet contributes the placeholder rather
 * than failing the line, so the status row never becomes an error surface.
 * Returns "" when neither any field nor a command is enabled.
 */
export function formatStatusLine(
  fields: readonly StatusLineField[],
  values: StatusLineValues,
  options?: { hasCommand?: boolean },
): string {
  const parts = normalizeStatusLineFields(fields).map((field) => FIELD_TEXT[field](values));
  if (options?.hasCommand) {
    parts.push(sanitizeStatusLineOutput(values.commandText ?? "") || STATUS_LINE_PLACEHOLDER);
  }
  return parts.join(" · ");
}
