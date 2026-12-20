// Correction-to-rule ratchet (Differentiation 7.2): turning a correction the
// user made into a durable lesson, and a local trend of whether repeat stuck
// signals declined after lessons began. Drafts come only from the user's own
// words (or, for a stuck signal, the harness's own description of it), never
// from the model's reply.
import type { LineComment } from "./lineComments";

export type LessonSource = "lineComments" | "resend" | "stuck";
export type LessonKind = "fact" | "preference" | "workflow" | "decision" | "pitfall";

/** One offer per thread: the turn it follows, a draft, and where it stands. */
export type LessonOffer = {
  turnId: string;
  source: LessonSource;
  title: string;
  content: string;
  kind: LessonKind;
  /** A workspace-relative path the correction was about, for a rule or diagnostic draft. */
  path?: string;
  state: "open" | "saved" | "dismissed";
};

/** Per workspace path: when lessons were saved, and each routed turn's stuck-signal count. */
export type LessonLedger = Record<string, { lessons: number[]; stuck: Array<[at: number, count: number]> }>;

export const LESSON_TITLE_LIMIT = 120;
export const LESSON_CONTENT_LIMIT = 2_000;
const LEDGER_ENTRIES = 500;
const TREND_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

const STUCK_PHRASES: Record<string, string> = {
  "repeated-call": "repeated the same tool call",
  "edit-failed-twice": "failed the same edit twice",
  "edit-back-and-forth": "edited a file back and forth",
  "check-failed-twice": "had a check fail twice after edits",
  "no-progress": "stopped making progress",
  "step-limit": "neared the step limit without a passing check",
  "plan-checks-failing": "had the plan's checks still failing near the step limit",
};

const firstLine = (text: string) => text.trim().split("\n").map((line) => line.trim()).find(Boolean) ?? "";
const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

/** A draft from sent line comments: their own text, with the file each was about. */
export function lineCommentLesson(comments: readonly LineComment[]): Omit<LessonOffer, "turnId" | "state"> | undefined {
  const usable = comments.filter((comment) => comment.text.trim());
  if (!usable.length) return undefined;
  const content = usable.map((comment) => `In ${comment.path}: ${comment.text.trim()}`).join("\n");
  return {
    source: "lineComments",
    title: clip(firstLine(usable[0].text), LESSON_TITLE_LIMIT),
    content: clip(content, LESSON_CONTENT_LIMIT),
    kind: "preference",
    path: usable[0].path,
  };
}

/** A draft from an edited and resent message: the revision the user wrote. */
export function resendLesson(text: string): Omit<LessonOffer, "turnId" | "state"> | undefined {
  const title = firstLine(text);
  if (!title) return undefined;
  return { source: "resend", title: clip(title, LESSON_TITLE_LIMIT), content: clip(text.trim(), LESSON_CONTENT_LIMIT), kind: "preference" };
}

/** The distinct stuck-signal codes a route recorded (`stuck:<code>` reason codes). */
export function stuckCodes(reasonCodes: readonly string[] | undefined): string[] {
  return [...new Set((reasonCodes ?? []).filter((code) => code.startsWith("stuck:")).map((code) => code.slice("stuck:".length)))];
}

/** A draft from a stuck loop the Lead's consult resolved: what happened, and room for what fixed it. */
export function stuckLesson(codes: readonly string[]): Omit<LessonOffer, "turnId" | "state"> | undefined {
  if (!codes.length) return undefined;
  const phrases = codes.map((code) => STUCK_PHRASES[code] ?? code.replace(/-/g, " "));
  return {
    source: "stuck",
    title: clip(`The agent ${phrases[0]}`, LESSON_TITLE_LIMIT),
    content: `In this workspace the agent ${phrases.join(", and ")}. What got it unstuck: `,
    kind: "pitfall",
  };
}

/** A deny rule drafted for a path, for the user to check on the rules page. */
export function ruleDraft(path: string | undefined): string | undefined {
  const clean = path?.trim();
  return clean && !/[\u0000-\u001f\u007f-\u009f()]/.test(clean) ? `Edit(${clean})` : undefined;
}

/** The extension a diagnostic for this path would match, or undefined. */
export function extensionOf(path: string | undefined): string | undefined {
  const match = path?.match(/(\.[A-Za-z0-9]{1,12})$/);
  return match ? match[1].toLowerCase() : undefined;
}

/** The ledger as saved, with anything malformed dropped and each list bounded. */
export function normalizeLessonLedger(value: unknown): LessonLedger {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: LessonLedger = {};
  for (const [path, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!path.startsWith("/") || !raw || typeof raw !== "object") continue;
    const entry = raw as { lessons?: unknown; stuck?: unknown };
    const lessons = (Array.isArray(entry.lessons) ? entry.lessons : []).filter((at): at is number => typeof at === "number" && Number.isFinite(at)).slice(-LEDGER_ENTRIES);
    const stuck = (Array.isArray(entry.stuck) ? entry.stuck : []).filter((row): row is [number, number] => Array.isArray(row) && typeof row[0] === "number" && typeof row[1] === "number" && Number.isFinite(row[0]) && row[1] >= 0).slice(-LEDGER_ENTRIES);
    if (lessons.length || stuck.length) out[path] = { lessons, stuck };
  }
  return out;
}

export function recordLesson(ledger: LessonLedger, path: string, at: number): LessonLedger {
  const entry = ledger[path] ?? { lessons: [], stuck: [] };
  return { ...ledger, [path]: { ...entry, lessons: [...entry.lessons, at].slice(-LEDGER_ENTRIES) } };
}

export function recordStuck(ledger: LessonLedger, path: string, at: number, count: number): LessonLedger {
  const entry = ledger[path] ?? { lessons: [], stuck: [] };
  return { ...ledger, [path]: { ...entry, stuck: [...entry.stuck, [at, count] as [number, number]].slice(-LEDGER_ENTRIES) } };
}

/**
 * Stuck signals in the 14 days before a workspace's first lesson against the
 * ones since, or undefined before the first lesson.
 */
export function lessonTrend(ledger: LessonLedger, path: string, now: number): { before: number; since: number; days: number; lessons: number } | undefined {
  const entry = ledger[path];
  const first = entry?.lessons.length ? Math.min(...entry.lessons) : undefined;
  if (!entry || first === undefined) return undefined;
  const sum = (from: number, to: number) => entry.stuck.filter(([at]) => at >= from && at < to).reduce((total, [, count]) => total + count, 0);
  return { before: sum(first - TREND_WINDOW_MS, first), since: sum(first, now + 1), days: Math.max(0, Math.floor((now - first) / (24 * 60 * 60 * 1000))), lessons: entry.lessons.length };
}
