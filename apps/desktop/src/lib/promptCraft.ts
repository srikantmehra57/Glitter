import { stepFromItem } from "./agent";
import type { ContextRef, GitSnapshot, PlanItem, TranscriptItem } from "./types";

/**
 * Prompt craft: turning a short draft into a detailed prompt (Enhance), and
 * turning a thread into the brief that starts a new one (Hand off, and the
 * agent's suggested threads). Everything here is pure so the shape of what the
 * model is asked stays testable; the store side lives in `handoff.ts`.
 *
 * Context is what the app already holds: the thread's transcript as loaded,
 * the workspace's git status and the draft's attachments by path. No file is
 * read for it, and nothing here reaches a model on its own.
 */

/** The `suggest` channel caps a prompt at 64,000 characters; stay well inside it. */
export const CRAFT_PROMPT_MAX = 56_000;
/** How much of the thread a digest may spend. The newest turns are kept first. */
export const DIGEST_BUDGET = 22_000;
const DRAFT_MAX = 12_000;
const FOCUS_MAX = 2_000;
const USER_TEXT_MAX = 1_400;
const ANSWER_MAX = 2_400;
const SUMMARY_MAX = 4_000;
const MAX_DIRTY = 30;
const MAX_PATHS_PER_TURN = 10;
const MAX_COMMANDS_PER_TURN = 5;

export type CraftWorkspace = { name: string; git?: GitSnapshot | null };

export type DigestOptions = { budget?: number };

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1).trimEnd()}…`;
}

function oneLine(text: string, max: number): string {
  return clip(text.replace(/\s+/g, " "), max);
}

type Turn = {
  id: string;
  user?: string;
  answer?: string;
  edited: string[];
  read: string[];
  commands: string[];
  failed: string[];
};

/** Group a transcript into turns: what was asked, what was touched, and how it was answered. */
function turnsOf(items: readonly TranscriptItem[]): { turns: Turn[]; summary?: string; plan?: PlanItem[] } {
  const turns: Turn[] = [];
  const byId = new Map<string, Turn>();
  let summary: string | undefined;
  let plan: PlanItem[] | undefined;
  let loose = 0;
  const turnFor = (item: TranscriptItem) => {
    const id = item.turnId ?? (item.kind === "userMessage" ? `loose-${++loose}` : turns[turns.length - 1]?.id ?? `loose-${++loose}`);
    let turn = byId.get(id);
    if (!turn) {
      turn = { id, edited: [], read: [], commands: [], failed: [] };
      byId.set(id, turn);
      turns.push(turn);
    }
    return turn;
  };
  const add = (list: string[], value: string | undefined, max: number) => {
    if (value && !list.includes(value) && list.length < max) list.push(value);
  };
  for (const item of items) {
    if (item.optimistic) continue;
    if (item.kind === "compaction") {
      // A compaction's text is the summary of everything before it.
      if (item.text?.trim()) summary = item.text;
      continue;
    }
    if (item.kind === "taskChecklist") {
      if (item.plan?.length) plan = item.plan;
      continue;
    }
    if (item.kind === "userMessage") {
      const turn = turnFor(item);
      const text = (item.text ?? "").trim();
      const refs = item.refs?.length ? `\n(Attached: ${item.refs.map((ref) => `@${ref.path}`).join(", ")})` : "";
      turn.user = turn.user ? `${turn.user}\n${text}` : `${text}${refs}`;
      continue;
    }
    if (item.kind === "agentMessage") {
      const text = (item.text ?? item.fallbackText ?? "").trim();
      // The turn's last message is its answer; earlier ones were progress notes.
      if (text) turnFor(item).answer = text;
      continue;
    }
    if (item.kind === "toolCall" || item.kind === "userShell") {
      const step = stepFromItem(item);
      const turn = turnFor(item);
      if (step.kind === "edit") add(turn.edited, step.path, MAX_PATHS_PER_TURN);
      else if (step.kind === "read") add(turn.read, step.path, MAX_PATHS_PER_TURN);
      else if (step.kind === "command" && step.command) {
        const exit = item.exitCode != null && item.exitCode !== 0 ? ` (exit ${item.exitCode})` : "";
        add(turn.commands, `${oneLine(step.command, 160)}${exit}`, MAX_COMMANDS_PER_TURN);
      }
      if (step.status === "failed" && step.error) add(turn.failed, oneLine(`${step.path || step.command || item.tool || "tool"}: ${step.error}`, 200), 3);
    }
  }
  return { turns: turns.filter((turn) => turn.user || turn.answer || turn.edited.length || turn.commands.length), summary, plan };
}

function renderTurn(turn: Turn, index: number): string {
  const lines = [`## Turn ${index}`];
  if (turn.user) lines.push(`User: ${clip(turn.user, USER_TEXT_MAX)}`);
  if (turn.edited.length) lines.push(`Edited: ${turn.edited.join(", ")}`);
  if (turn.read.length) lines.push(`Read: ${turn.read.join(", ")}`);
  if (turn.commands.length) lines.push(`Ran: ${turn.commands.join("; ")}`);
  if (turn.failed.length) lines.push(`Failed: ${turn.failed.join("; ")}`);
  if (turn.answer) lines.push(`Agent: ${clip(turn.answer, ANSWER_MAX)}`);
  return lines.join("\n");
}

function renderPlan(plan: readonly PlanItem[]): string {
  const mark = (status: PlanItem["status"]) => (status === "completed" ? "x" : status === "inProgress" ? "~" : " ");
  return plan.slice(0, 20).map((row) => `- [${mark(row.status)}] ${oneLine(row.text, 160)}`).join("\n");
}

/**
 * The thread as a model can read it within a budget: the compaction summary of
 * older work, every turn that fits in full from the newest back, a one-line
 * entry for each older turn, and the latest checklist. Returns "" for a thread
 * with nothing to say yet.
 */
export function threadDigest(items: readonly TranscriptItem[], options: DigestOptions = {}): string {
  const budget = options.budget ?? DIGEST_BUDGET;
  const { turns, summary, plan } = turnsOf(items);
  if (!turns.length && !summary) return "";
  const head: string[] = [];
  if (summary) head.push(`## Earlier in the thread (summarized)\n${clip(summary, SUMMARY_MAX)}`);
  const tail: string[] = [];
  if (plan?.length) tail.push(`## Latest checklist\n${renderPlan(plan)}`);
  let used = head.join("\n\n").length + tail.join("\n\n").length;
  const full: string[] = [];
  let cut = turns.length;
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const rendered = renderTurn(turns[index], index + 1);
    if (used + rendered.length > budget && full.length) break;
    full.unshift(rendered);
    used += rendered.length + 2;
    cut = index;
  }
  const brief: string[] = [];
  for (let index = 0; index < cut; index += 1) {
    const line = `- Turn ${index + 1}: ${oneLine(turns[index].user ?? turns[index].answer ?? "(work without a message)", 140)}`;
    if (used + line.length > budget) { brief.push(`- …${cut - index} earlier turns left out`); break; }
    brief.push(line);
    used += line.length + 1;
  }
  const older = brief.length ? [`## Older turns\n${brief.join("\n")}`] : [];
  return [...head, ...older, ...full, ...tail].join("\n\n");
}

/** Branch and uncommitted files, the way a developer would describe them. */
export function workspaceFacts(workspace: CraftWorkspace): string {
  const lines = [`Workspace: ${workspace.name}`];
  const git = workspace.git;
  if (git && git.repository !== false) {
    const files = git.files ?? [];
    lines.push(`Branch: ${git.branch || "detached"}${files.length ? ` · ${files.length} uncommitted change${files.length === 1 ? "" : "s"}` : " · clean"}`);
    for (const file of files.slice(0, MAX_DIRTY)) lines.push(`  ${file.status.trim() || "?"} ${file.path}`);
    if (files.length > MAX_DIRTY) lines.push(`  … ${files.length - MAX_DIRTY} more`);
  }
  return lines.join("\n");
}

/** Keep a prompt inside the channel's limit by shortening the digest, never the instructions or the draft. */
function fit(build: (digest: string) => string, digest: string): string {
  let prompt = build(digest);
  let budget = digest.length;
  while (prompt.length > CRAFT_PROMPT_MAX && budget > 0) {
    budget = Math.floor(budget * 0.7);
    prompt = build(budget > 400 ? `${digest.slice(digest.length - budget)}` : "");
  }
  return prompt.length > CRAFT_PROMPT_MAX ? prompt.slice(0, CRAFT_PROMPT_MAX) : prompt;
}

export type EnhanceInput = {
  draft: string;
  workspace: CraftWorkspace;
  /** The open thread's digest; empty for a new thread. */
  digest: string;
  refs?: readonly ContextRef[];
  imageCount?: number;
};

const ENHANCE_RULES = [
  "You rewrite a developer's short request into a clear, detailed prompt for the coding agent that works in their repository.",
  "Your prompt is sent as the developer's message in the same thread, so the agent also sees the conversation below.",
  "",
  "Rules:",
  "- Write in the developer's voice, addressed to the agent (\"Fix…\", \"I want…\").",
  "- Keep the developer's intent, scope and constraints exactly. Do not add features, refactors or requirements they did not ask for.",
  "- Resolve vague references (\"it\", \"that bug\", \"do the same for the others\") into the specific files, symbols, errors and decisions from the context below. Do not retell the conversation.",
  "- Never invent file names, APIs, errors or facts. When something is unknown, tell the agent to find it out (for example \"Find where uploads are retried\").",
  "- Shape it for an agent: one line with the goal, then the context that matters, then numbered steps or requirements when there are several parts, then \"Done when:\" with concrete checks such as tests, a build or visible behaviour.",
  "- Keep slash commands (/name) and @file references exactly as written.",
  "- Match the size of the task: a small fix needs a few lines. Stay under 300 words.",
  "- Reply with the prompt only: no preamble, no explanation, no surrounding quotes or code fence.",
].join("\n");

/** The request that turns a draft into a detailed prompt. */
export function buildEnhancePrompt(input: EnhanceInput): string {
  const attachments = [
    ...(input.refs ?? []).map((ref) => (
      ref.kind === "element" && ref.element
        ? `@element <${ref.element.selector}> (${ref.element.url})${ref.element.componentHint ? ` [${ref.element.componentHint}]` : ""}`
        : `@${ref.path}${ref.kind === "folder" ? " (folder)" : ""}`
    )),
    ...(input.imageCount ? [`${input.imageCount} image${input.imageCount === 1 ? "" : "s"} attached`] : []),
  ];
  return fit((digest) => [
    ENHANCE_RULES,
    "",
    "<workspace>",
    workspaceFacts(input.workspace),
    "</workspace>",
    ...(digest ? ["", "<conversation>", digest, "</conversation>"] : ["", "This is the first message of a new thread."]),
    ...(attachments.length ? ["", "<attached>", attachments.join("\n"), "</attached>"] : []),
    "",
    "<draft>",
    clip(input.draft, DRAFT_MAX),
    "</draft>",
  ].join("\n"), input.digest);
}

export type HandoffInput = {
  /** What the developer wants the new thread to do; empty means "carry on with what is open". */
  focus: string;
  sourceTitle: string;
  workspace: CraftWorkspace;
  digest: string;
};

/** The request that turns a thread into the brief for a new one. */
export function buildHandoffPrompt(input: HandoffInput): string {
  const focus = clip(input.focus, FOCUS_MAX);
  return fit((digest) => [
    "You write the brief that starts a new thread for a coding agent in the same repository.",
    "The new agent sees none of the conversation below: your brief is its whole context.",
    "",
    focus
      ? `The developer wants the new thread to: ${focus}`
      : "The new thread should carry on with the work that is still open at the end of this conversation.",
    "",
    "Write the brief to the agent, in the developer's voice, in Markdown. Include:",
    "- Goal: what the new thread should do, in one or two sentences.",
    "- Context: only what it needs from here: the relevant files by path, findings, errors, decisions and why they were made, and the state of the work (what is done, what is uncommitted, what failed).",
    "- Steps or requirements, numbered, when there are several.",
    "- Constraints: what to keep or avoid, from the developer's own instructions.",
    "- Done when: concrete checks.",
    "Leave out anything the new task does not need. Never invent files, APIs or facts; say what to find out instead. Stay under 400 words.",
    "",
    "Reply in exactly this format and nothing else:",
    "Title: <an imperative name for the task, at most 8 words>",
    "",
    "<the brief>",
    "",
    "<workspace>",
    workspaceFacts(input.workspace),
    "</workspace>",
    "",
    `<conversation title=${JSON.stringify(input.sourceTitle)}>`,
    digest || "(No messages yet.)",
    "</conversation>",
  ].join("\n"), input.digest);
}

/** Drop a wrapping code fence, a "Here is…" lead-in or wrapping quotes from a model's prompt. */
export function cleanEnhanced(text: string): string {
  let out = text.replace(/\r\n/g, "\n").trim();
  const fence = out.match(/^```[\w-]*\n([\s\S]*?)\n```$/);
  if (fence) out = fence[1].trim();
  out = out.replace(/^(?:(?:here(?:'s| is)|sure[,!]?|okay[,!]?)[^\n]{0,80}?(?:prompt|version|rewrite)[^\n]{0,40}:|(?:enhanced|improved|rewritten|detailed) prompt\s*:)\s*\n+/i, "").trim();
  if (out.length > 1 && /^["“]/.test(out) && /["”]$/.test(out) && !out.slice(1, -1).includes("\"")) out = out.slice(1, -1).trim();
  return out;
}

const TITLE_MAX = 80;

/** A usable thread title: one line, no Markdown marks, at most 80 characters. */
export function tidyTitle(text: string): string {
  const line = text.split("\n").find((entry) => entry.trim())?.trim() ?? "";
  // Heading marks, emphasis, quotes and a closing period are the model's, not the title's.
  return oneLine(line.replace(/^#+\s*/, "").replace(/^[\s*_`"“]+/, "").replace(/[\s*_`"”.:]+$/, ""), TITLE_MAX);
}

/** A title for a brief when the model gave none: the focus, else the brief's first line. */
export function fallbackTitle(focus: string, brief: string): string {
  return tidyTitle(focus) || tidyTitle(brief.replace(/^(?:#+\s*)?goal\s*:?\s*/i, "")) || "Handoff";
}

/** Split a handoff reply into its title and brief. A reply without a title line is all brief. */
export function parseHandoff(text: string, focus = ""): { title: string; brief: string } {
  const cleaned = cleanEnhanced(text);
  const match = cleaned.match(/^\s*(?:\*\*)?title(?:\*\*)?\s*:(?:\*\*)?\s*(.+)\n+([\s\S]*)$/i);
  const brief = (match ? match[2] : cleaned).trim();
  const title = match ? tidyTitle(match[1]) : "";
  return { title: title || fallbackTitle(focus, brief), brief };
}

export type ThreadSuggestion = { itemId: string; title: string; brief: string; reason?: string };

/** The agent's `suggest_thread` call as a card can draw it, or null for anything else. */
export function threadSuggestionOf(item: TranscriptItem): ThreadSuggestion | null {
  if (item.kind !== "toolCall" || item.tool !== "suggest_thread" || !item.args) return null;
  // A refused suggestion (a validation error) is not a card: it stays an ordinary failed step.
  if (item.failureReason || item.status === "failed" || item.status === "error") return null;
  let parsed: unknown;
  try { parsed = JSON.parse(item.args); } catch { return null; }
  if (!parsed || typeof parsed !== "object") return null;
  const { title, brief, reason } = parsed as Record<string, unknown>;
  if (typeof title !== "string" || !title.trim() || typeof brief !== "string" || !brief.trim()) return null;
  return {
    itemId: item.itemId,
    title: tidyTitle(title),
    brief: brief.trim(),
    ...(typeof reason === "string" && reason.trim() ? { reason: oneLine(reason, 240) } : {}),
  };
}
