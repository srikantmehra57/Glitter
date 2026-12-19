import { create } from "zustand";
import { bridge } from "./bridge";
import { describeError } from "./errors";
import { log } from "./logger";
import { activeConfig, activeWorkspace, currentThread, useAppStore } from "./store";
import { buildEnhancePrompt, buildHandoffPrompt, cleanEnhanced, fallbackTitle, parseHandoff, threadDigest, tidyTitle, type CraftWorkspace } from "./promptCraft";
import type { SessionConfig, SuggestionState, Thread } from "./types";

/**
 * Enhance and Hand off. Enhance rewrites the open draft into a detailed
 * prompt and leaves it in the composer for the user to read before sending.
 * Hand off writes a brief from a thread and starts a new thread with it as the
 * first message; the agent's suggested threads start the same way. Both ask
 * the model through the `suggest` channel: one tool-less, off-transcript call
 * that holds no thread's queue, so either works while a turn runs.
 */

/** The model's own allowance, inside the channel's 90-second ceiling. */
const CRAFT_TIMEOUT_MS = 75_000;
const CRAFT_BRIDGE_TIMEOUT_MS = 85_000;

export type EnhanceState =
  | { phase: "running"; key: string; original: string }
  | { phase: "done"; key: string; original: string; result: string }
  | { phase: "failed"; key: string; original: string; error: string };

export type HandoffLocation = "local" | "worktree";

export type HandoffState = {
  sourceSessionId: string;
  sourceTitle: string;
  focus: string;
  title: string;
  brief: string;
  location: HandoffLocation;
  /** Drafting asks the model for a brief; starting creates the thread and sends it. */
  phase: "idle" | "drafting" | "starting";
  error: string | null;
  /** The brief came from the model (or the agent's suggestion) and has not been edited. */
  drafted: boolean;
  /** The agent's suggestion this handoff starts, so its card can say so. */
  suggestionId?: string;
  /** Started straight from a suggestion's card: no dialog unless starting fails. */
  headless?: boolean;
  /** The source's open draft that became the focus; it is cleared once the handoff starts, if still unchanged. */
  draftFocus?: string;
};

type CraftStore = { enhance: EnhanceState | null; handoff: HandoffState | null };

export const usePromptCraft = create<CraftStore>(() => ({ enhance: null, handoff: null }));

/** Which draft the composer is showing, in the store's own key format. */
export function draftKeyOf(state: { selectedSessionId: string | null; selectedWorkspaceId: string | null }): string {
  return state.selectedSessionId ? `thread:${state.selectedSessionId}` : `project:${state.selectedWorkspaceId}`;
}

/** The open thread's model when the catalog lists it; otherwise the host picks its default. */
function craftModel(state: ReturnType<typeof useAppStore.getState>): { modelId?: string; providerId?: string } {
  const config = activeConfig(state);
  const listed = config.modelId ? state.models.find((model) => model.modelId === config.modelId) : undefined;
  return listed ? { modelId: listed.modelId, ...(listed.providerId ? { providerId: listed.providerId } : {}) } : {};
}

function craftWorkspace(state: ReturnType<typeof useAppStore.getState>): CraftWorkspace | null {
  const workspace = activeWorkspace(state);
  return workspace ? { name: workspace.name, git: state.git } : null;
}

async function ask(prompt: string): Promise<string> {
  const state = useAppStore.getState();
  const workspace = activeWorkspace(state);
  if (!workspace?.grantId) throw new Error("Open a workspace first.");
  const result = await bridge<{ text?: string }>("suggest", {
    agentId: "harness",
    grantId: workspace.grantId,
    prompt,
    timeoutMs: CRAFT_TIMEOUT_MS,
    ...craftModel(state),
  }, { timeoutMs: CRAFT_BRIDGE_TIMEOUT_MS });
  return result.text ?? "";
}

const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

/** The preview has no model: a fixed, plausible answer shows the flow. */
function previewEnhanced(draft: string): string {
  const goal = draft.trim().replace(/\s+/g, " ");
  return [
    `${goal.charAt(0).toUpperCase()}${goal.slice(1)}${/[.!?]$/.test(goal) ? "" : "."}`,
    "",
    "Context: this continues the work in this thread. Find the code involved before changing it, and keep to the patterns already in the codebase.",
    "",
    "1. Locate where this behaviour lives and read it end to end.",
    "2. Make the smallest change that does what I asked.",
    "3. Add or update a test that covers it.",
    "",
    "Done when: the change works as described, the existing tests pass, and nothing outside this request changed.",
  ].join("\n");
}

function previewBrief(focus: string, title: string): string {
  return [
    `Title: ${focus ? tidyTitle(focus) : `Finish ${title}`}`,
    "",
    `## Goal\n${focus || "Finish the work still open in the previous thread."}`,
    "",
    "## Context\n- The previous thread changed `src/components/Composer.tsx` and `src/lib/store.ts`.\n- The draft keeps its text while a turn runs; the send path clears it.",
    "",
    "## Steps\n1. Read the files above before changing anything.\n2. Make the change and keep the existing patterns.\n3. Run the tests.",
    "",
    "## Done when\n- The behaviour works as described and the tests pass.",
  ].join("\n");
}

let enhanceRun = 0;

/** Rewrite the open draft as a detailed prompt. The result replaces the draft; the original can be restored. */
export async function enhanceDraft(): Promise<void> {
  const state = useAppStore.getState();
  const current = usePromptCraft.getState().enhance;
  if (current?.phase === "running") return;
  const original = state.composer;
  if (!original.trim() || state.offline) return;
  const workspace = craftWorkspace(state);
  if (!workspace) return;
  const key = draftKeyOf(state);
  const run = ++enhanceRun;
  usePromptCraft.setState({ enhance: { phase: "running", key, original } });
  try {
    const thread = currentThread(state);
    const prompt = buildEnhancePrompt({ draft: original, workspace, digest: thread ? threadDigest(thread.items) : "", refs: state.contextRefs, imageCount: state.images.length });
    const raw = state.preview ? (await wait(1100), previewEnhanced(original)) : await ask(prompt);
    if (run !== enhanceRun) return;
    const result = cleanEnhanced(raw);
    if (!result) throw new Error("The model returned an empty prompt.");
    const live = useAppStore.getState();
    // The draft is read-only while it is rewritten; anything else that changed it wins.
    if (draftKeyOf(live) === key) {
      if (live.composer !== original) throw new Error("The draft changed while the prompt was written, so it was left as it is.");
      live.setComposer(result);
    } else {
      const draft = live.drafts[key];
      if (!draft || draft.text !== original) throw new Error("The draft changed while the prompt was written, so it was left as it is.");
      useAppStore.setState({ drafts: { ...live.drafts, [key]: { ...draft, text: result } } });
    }
    usePromptCraft.setState({ enhance: { phase: "done", key, original, result } });
    useAppStore.setState({ composerFocus: useAppStore.getState().composerFocus + 1 });
  } catch (error) {
    if (run !== enhanceRun) return;
    log.warn("enhance.failed", { error: error instanceof Error ? error.message : String(error) });
    usePromptCraft.setState({ enhance: { phase: "failed", key, original, error: describeError("Could not enhance the prompt", error) } });
  }
}

/** Stop waiting for an enhancement; a late answer is dropped. */
export function cancelEnhance(): void {
  enhanceRun += 1;
  usePromptCraft.setState({ enhance: null });
}

/** Put the draft back as the user wrote it. */
export function restoreOriginal(): void {
  const enhance = usePromptCraft.getState().enhance;
  const state = useAppStore.getState();
  if (!enhance || enhance.phase !== "done" || draftKeyOf(state) !== enhance.key) return;
  state.setComposer(enhance.original);
  usePromptCraft.setState({ enhance: null });
  useAppStore.setState({ composerFocus: state.composerFocus + 1 });
}

export function clearEnhance(): void {
  if (usePromptCraft.getState().enhance?.phase === "running") return;
  usePromptCraft.setState({ enhance: null });
}

/** Open the Hand off dialog for a thread (the open one by default), optionally with a brief already written. */
export async function openHandoff(options: { sessionId?: string; seed?: { title: string; brief: string; suggestionId?: string } } = {}): Promise<void> {
  let state = useAppStore.getState();
  const sourceId = options.sessionId ?? state.selectedSessionId;
  if (!sourceId) return;
  // The brief reads the thread's transcript, and the new thread starts in its workspace: open it first.
  if (state.selectedSessionId !== sourceId) {
    await state.selectThread(sourceId);
    state = useAppStore.getState();
    if (state.selectedSessionId !== sourceId) return;
  }
  const source = currentThread(state);
  if (!source || source.sideChat) return;
  const draft = state.composer.trim();
  usePromptCraft.setState({
    handoff: {
      sourceSessionId: source.sessionId,
      sourceTitle: source.title || "Untitled thread",
      // The open draft is most often what the user wants the new thread to do.
      focus: options.seed ? "" : draft,
      title: options.seed?.title ?? "",
      brief: options.seed?.brief ?? "",
      location: "local",
      phase: "idle",
      error: null,
      drafted: Boolean(options.seed),
      ...(options.seed?.suggestionId ? { suggestionId: options.seed.suggestionId } : {}),
      ...(!options.seed && draft ? { draftFocus: draft } : {}),
    },
  });
}

export function updateHandoff(patch: Partial<Pick<HandoffState, "focus" | "title" | "brief" | "location">>): void {
  const handoff = usePromptCraft.getState().handoff;
  if (!handoff || handoff.phase === "starting") return;
  usePromptCraft.setState({ handoff: { ...handoff, ...patch, ...(patch.brief !== undefined ? { drafted: false } : {}), error: null } });
}

let draftRun = 0;

/** Ask the model for a brief from the source thread and the focus. */
export async function draftHandoffBrief(): Promise<void> {
  const handoff = usePromptCraft.getState().handoff;
  if (!handoff || handoff.phase !== "idle") return;
  const state = useAppStore.getState();
  const source = state.threads.find((thread) => thread.sessionId === handoff.sourceSessionId);
  const workspace = craftWorkspace(state);
  if (!source || !workspace) return;
  const run = ++draftRun;
  usePromptCraft.setState({ handoff: { ...handoff, phase: "drafting", error: null } });
  const settle = (patch: Partial<HandoffState>) => {
    const live = usePromptCraft.getState().handoff;
    if (run !== draftRun || !live || live.sourceSessionId !== handoff.sourceSessionId) return;
    usePromptCraft.setState({ handoff: { ...live, phase: "idle", ...patch } });
  };
  try {
    const prompt = buildHandoffPrompt({ focus: handoff.focus, sourceTitle: source.title, workspace, digest: threadDigest(source.items) });
    const raw = state.preview ? (await wait(1400), previewBrief(handoff.focus, source.title)) : await ask(prompt);
    const { title, brief } = parseHandoff(raw, handoff.focus);
    if (!brief) throw new Error("The model returned an empty brief.");
    settle({ title, brief, drafted: true, error: null });
  } catch (error) {
    log.warn("handoff.draft.failed", { error: error instanceof Error ? error.message : String(error) });
    settle({ error: describeError("Could not write the brief", error) });
  }
}

/** Stop waiting for a brief; the dialog stays open as it was. */
export function cancelHandoffDraft(): void {
  draftRun += 1;
  const handoff = usePromptCraft.getState().handoff;
  if (handoff?.phase === "drafting") usePromptCraft.setState({ handoff: { ...handoff, phase: "idle" } });
}

export function closeHandoff(): void {
  const handoff = usePromptCraft.getState().handoff;
  if (handoff?.phase === "starting") return;
  draftRun += 1;
  usePromptCraft.setState({ handoff: null });
}

/** The new thread runs like its source: same model, effort, permissions and Orchestrator, in the default mode. */
function handoffConfig(source: Thread): SessionConfig | undefined {
  if (!source.config) return undefined;
  const { mode: _mode, ...rest } = source.config;
  return rest;
}

/** Record what became of an agent's suggested thread, on the thread that suggested it. */
export function setSuggestionState(sessionId: string, itemId: string, next: SuggestionState | null): void {
  const state = useAppStore.getState();
  const thread = state.threads.find((item) => item.sessionId === sessionId);
  if (!thread) return;
  const states = { ...thread.suggestionStates };
  if (next) states[itemId] = next;
  else delete states[itemId];
  state.setThreadLocal(sessionId, { suggestionStates: Object.keys(states).length ? states : undefined });
}

/**
 * Start the new thread: a fresh session in the source's workspace (or a new
 * worktree of it) with the source's settings, named by the title, linked back
 * to the source, and the brief sent as its first message. The workspace's own
 * new-thread draft is kept and put back afterwards.
 */
export async function startHandoff(): Promise<string | null> {
  const handoff = usePromptCraft.getState().handoff;
  const brief = handoff?.brief.trim();
  if (!handoff || !brief || handoff.phase !== "idle") return null;
  let app = useAppStore.getState();
  const source = app.threads.find((thread) => thread.sessionId === handoff.sourceSessionId);
  if (!source) {
    usePromptCraft.setState({ handoff: { ...handoff, error: "The thread this handoff came from is no longer open." } });
    return null;
  }
  draftRun += 1;
  usePromptCraft.setState({ handoff: { ...handoff, phase: "starting", error: null } });
  // A failure opens the dialog (if it was not already) to say why and to try again.
  const fail = (message: string) => {
    const live = usePromptCraft.getState().handoff;
    usePromptCraft.setState({ handoff: live ? { ...live, phase: "idle", error: message, headless: false } : null });
    return null;
  };
  try {
    if (app.selectedSessionId !== source.sessionId) await app.selectThread(source.sessionId);
    app = useAppStore.getState();
    const workspaceId = app.selectedWorkspaceId;
    if (!workspaceId) return fail("Open the thread's workspace first.");
    const projectKey = `project:${workspaceId}`;
    await app.newThread();
    app = useAppStore.getState();
    if (app.selectedSessionId) return fail("Could not open a new thread in this workspace.");
    // The workspace's own new-thread draft goes back where it was once the handoff starts.
    const kept = { text: app.composer, images: app.images, refs: app.contextRefs, worktree: app.drafts[projectKey]?.worktree, config: app.drafts[projectKey]?.config };
    const title = tidyTitle(handoff.title) || fallbackTitle(handoff.focus, brief);
    useAppStore.setState({
      composer: brief,
      images: [],
      contextRefs: [],
      drafts: { ...app.drafts, [projectKey]: { ...app.drafts[projectKey], text: brief, images: [], refs: [], config: handoffConfig(source), worktree: handoff.location === "worktree" ? { base: "" } : undefined } },
    });
    const restoreDraft = () => {
      const live = useAppStore.getState();
      const draft = { ...live.drafts[projectKey], text: kept.text, images: kept.images, refs: kept.refs, worktree: kept.worktree, config: kept.config };
      useAppStore.setState({
        drafts: { ...live.drafts, [projectKey]: draft },
        ...(draftKeyOf(live) === projectKey ? { composer: kept.text, images: kept.images, contextRefs: kept.refs } : {}),
      });
    };
    const sessionId = await useAppStore.getState().createThread();
    if (!sessionId) {
      restoreDraft();
      return fail(useAppStore.getState().error ?? "Could not start the new thread.");
    }
    restoreDraft();
    // Named and linked before the first message, so the brief's first line never names it.
    useAppStore.getState().setThreadLocal(sessionId, { handoffFrom: { sessionId: source.sessionId, title: source.title || "Untitled thread" } });
    useAppStore.getState().renameThread(sessionId, title);
    // The draft that became this handoff's focus has been handed off; leave nothing to send twice.
    if (handoff.draftFocus && handoff.focus.trim() === handoff.draftFocus) {
      const live = useAppStore.getState();
      const key = `thread:${source.sessionId}`;
      const left = live.drafts[key];
      if (left && left.text.trim() === handoff.draftFocus && !left.images.length) useAppStore.setState({ drafts: { ...live.drafts, [key]: { ...left, text: "" } } });
    }
    if (handoff.suggestionId) setSuggestionState(source.sessionId, handoff.suggestionId, { state: "started", sessionId });
    usePromptCraft.setState({ handoff: null });
    if (useAppStore.getState().selectedSessionId === sessionId) await useAppStore.getState().sendPrompt();
    else await useAppStore.getState().sendPrompt({ sessionId });
    return sessionId;
  } catch (error) {
    return fail(describeError("Could not start the new thread", error));
  }
}

/** Start an agent's suggested thread as it was written, without opening the dialog. */
export async function startSuggestion(sourceSessionId: string, suggestion: { itemId: string; title: string; brief: string }): Promise<string | null> {
  const existing = usePromptCraft.getState().handoff;
  if (existing && existing.phase !== "idle") return null;
  usePromptCraft.setState({
    handoff: {
      sourceSessionId,
      sourceTitle: useAppStore.getState().threads.find((thread) => thread.sessionId === sourceSessionId)?.title ?? "",
      focus: "",
      title: suggestion.title,
      brief: suggestion.brief,
      location: "local",
      phase: "idle",
      error: null,
      drafted: true,
      suggestionId: suggestion.itemId,
      headless: true,
    },
  });
  return startHandoff();
}
