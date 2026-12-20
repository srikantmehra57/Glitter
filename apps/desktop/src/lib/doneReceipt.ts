import type { TranscriptItem } from "./types";

/** One gate on a Done receipt, as the harness reported it (Differentiation 4.2). */
export type DoneGateView = {
  gate: "check" | "maxChangedFiles" | "protectedUntouched" | "browserErrors";
  label: string;
  ok: boolean;
  detail: string;
  durationMs?: number;
  output?: string;
};

export type DoneReceiptView = {
  ok: boolean;
  rounds: number;
  gates: DoneGateView[];
  files: Array<{ path: string; added: number; removed: number }>;
  markdown: string;
};

const GATES = new Set(["check", "maxChangedFiles", "protectedUntouched", "browserErrors"]);
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);

/** A `doneReceipt` item's receipt, read defensively; anything malformed is dropped rather than shown wrong. */
export function doneReceiptOf(item: TranscriptItem): DoneReceiptView | undefined {
  if (item.kind !== "doneReceipt") return undefined;
  const raw = item.receipt;
  if (!isRecord(raw) || typeof raw.ok !== "boolean" || typeof raw.markdown !== "string") return undefined;
  const gates = (Array.isArray(raw.gates) ? raw.gates : []).flatMap((gate): DoneGateView[] => {
    if (!isRecord(gate) || typeof gate.gate !== "string" || !GATES.has(gate.gate) || typeof gate.label !== "string" || typeof gate.ok !== "boolean") return [];
    return [{
      gate: gate.gate as DoneGateView["gate"],
      label: gate.label.slice(0, 600),
      ok: gate.ok,
      detail: typeof gate.detail === "string" ? gate.detail.slice(0, 1_000) : "",
      ...(typeof gate.durationMs === "number" && Number.isFinite(gate.durationMs) ? { durationMs: Math.max(0, gate.durationMs) } : {}),
      ...(typeof gate.output === "string" && gate.output ? { output: gate.output.slice(0, 4_000) } : {}),
    }];
  });
  const files = (Array.isArray(raw.files) ? raw.files : []).flatMap((file) => isRecord(file) && typeof file.path === "string" ? [{ path: file.path.slice(0, 1_000), added: count(file.added), removed: count(file.removed) }] : []);
  return { ok: raw.ok, rounds: count(raw.rounds), gates, files, markdown: raw.markdown.slice(0, 40_000) };
}
