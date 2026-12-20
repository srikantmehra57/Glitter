import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type DragEvent as ReactDragEvent } from "react";
import { describeError } from "../lib/errors";
import { useShallow } from "zustand/react/shallow";
import { CHATGPT_PROVIDER_ID } from "../../../../packages/glitter-harness/src/chatgpt-plan";
import { Crosshair, FileText, FileUp, GitBranch, Hammer, Lock, Mic, Play, RotateCcw, Shield, ShieldAlert, Swords, Terminal, TriangleAlert, X } from "lucide-react";
import { AttachGlyph, EnhanceGlyph, HandoffGlyph, MentionGlyph, SendGlyph, StopGlyph } from "./Glyph";
import { cancelEnhance, clearEnhance, draftKeyOf, enhanceDraft, openHandoff, restoreOriginal, usePromptCraft } from "../lib/handoff";
import { shortcutText } from "../lib/commands";
import { AGENT_LABELS, APPROVAL_DESCRIPTIONS, APPROVAL_LABELS, APPROVAL_ORDER, approvalModeForAgent, type ApprovalMode, type ContextRef, type OrchestratorGoal, type Thread, type TranscriptItem } from "../lib/types";
import { defaultTier, isPeak, modelFor, tiersFor } from "../lib/effort";
import { createDictation, dictationSupported, type Dictation } from "../lib/dictation";
import { runStatusLineCommand } from "../lib/bridge";
import { formatStatusLine, normalizeStatusLineCommand } from "../lib/statusLine";
import { contextComposition, formatShare, formatTokens, humanizeModelLabel, isTauri, uid } from "../lib/format";
import { fuzzyScore } from "../lib/fuzzy";
import { listen } from "@tauri-apps/api/event";
import { activeConfig, currentThread, currentWorkspace, inWorktree, useAppStore } from "../lib/store";
import { runBuiltinCommand } from "../lib/commands";
import { estimateUsageCost, formatCost } from "../lib/cost";
import { groupUsage, ledgerSlices } from "../lib/usageLedger";
import { customProviders, isSearchProviderId, providerName } from "../lib/providers";
import { orchestratorFromSettings } from "../lib/orchestrator";
import { ModelPicker, modelKey } from "./ModelPicker";
import { ChatGptUsageLink } from "./ChatGptPlan";
import { EffortPicker } from "./EffortPicker";
import { OutputStylePicker } from "./OutputStylePicker";
import { GoalPicker, type OrchestratorOverride } from "./GoalPicker";
import { SelectMenu } from "./SelectMenu";
import { availableBuiltins, collectCandidates, customCommandInsert, continuationForEnter, currentWord, filterSlashCommands, findUniqueCompletion, indentText, isStopWord, outdentText, slashQuery } from "../lib/composerText";
import { MAX_DROP_FILES, isImageFile, refPathForDrop } from "../lib/drop";
import { EXIT_FAST_MS, usePresence } from "../lib/presence";

function filePath(file: File): string {
  const withPath = file as File & { path?: string };
  return typeof withPath.path === "string" && withPath.path ? withPath.path : file.name;
}

function mentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = before.match(/(^|[\s])@([^\s@]*)$/);
  if (!match || match.index == null) return null;
  return { start: match.index + match[1].length, query: match[2] };
}

function hasFileDrag(event: ReactDragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes("Files");
}

const NO_ITEMS: TranscriptItem[] = [];
const NO_CANDIDATES: string[] = [];
/** The open thread's transcript, read on demand: the composer never subscribes to it. */
const openTranscript = (): TranscriptItem[] => currentThread(useAppStore.getState())?.items ?? NO_ITEMS;

/**
 * The composer re-renders on every keystroke and must not also re-render on every
 * streamed token. Its thread is therefore a projection of the open thread's
 * *settings and status* — values that keep their identity while the transcript
 * grows — plus one boolean about the transcript, so a stream frame changes nothing
 * this component selects.
 */
function pickComposerThread(state: Parameters<typeof currentThread>[0]) {
  const open = currentThread(state);
  if (!open) return null;
  return {
    sessionId: open.sessionId,
    workspacePath: open.workspacePath,
    agentId: open.agentId,
    status: open.status,
    opening: open.opening,
    opened: open.opened,
    configPending: open.configPending,
    snapshotPending: open.snapshotPending,
    rewindPending: open.rewindPending,
    cancelRequested: open.cancelRequested,
    lastOutcome: open.lastOutcome,
    recoveryDismissed: open.recoveryDismissed,
    config: open.config,
    context: open.context,
    usage: open.usage,
    skills: open.skills,
    modes: open.modes,
    queuedTurns: open.queuedTurns,
    approvalFeedback: open.approvalFeedback,
    notice: open.notice,
    configNotice: open.configNotice,
    worktree: open.worktree,
    hasItems: open.items.length > 0,
  };
}

function ComposerView({ above, below }: { above?: ReactNode; below?: ReactNode }) {
  const s = useAppStore(useShallow((state) => ({
    booting: state.booting,
    selectedSessionId: state.selectedSessionId,
    workspaces: state.workspaces,
    selectedWorkspaceId: state.selectedWorkspaceId,
    drafts: state.drafts,
    defaultModel: state.defaultModel,
    defaultProviderId: state.defaultProviderId,
    defaultApprovalMode: state.defaultApprovalMode,
    defaultEffort: state.defaultEffort,
    orchestratorEnabled: state.orchestratorEnabled,
    orchestratorGoal: state.orchestratorGoal,
    orchestratorModels: state.orchestratorModels,
    models: state.models,
    agentModes: state.agentModes,
    modelsLoading: state.modelsLoading,
    modelsError: state.modelsError,
    setSettingsOpen: state.setSettingsOpen,
    starting: state.starting,
    submitting: state.submitting,
    preview: state.preview,
    offline: state.offline,
    composer: state.composer,
    images: state.images,
    contextRefs: state.contextRefs,
    git: state.git,
    fileIndex: state.fileIndex,
    providerStatus: state.providerStatus,
    setComposer: state.setComposer,
    handoffWorktree: state.handoffWorktree,
    customCommands: state.customCommands,
    outputStyles: state.outputStyles,
    outputStyleId: state.outputStyleId,
    statusLineFields: state.statusLineFields,
    statusLineCommand: state.statusLineCommand,
    dictationEnabled: state.dictationEnabled,
    harnessLimits: state.harnessLimits,
    addContextRefs: state.addContextRefs,
    attachImages: state.attachImages,
    removeContextRef: state.removeContextRef,
    openViewer: state.openViewer,
    clearImages: state.clearImages,
    unqueueTurn: state.unqueueTurn,
    reclaimApprovalFeedback: state.reclaimApprovalFeedback,
    sendPrompt: state.sendPrompt,
    stopTurn: state.stopTurn,
    refreshDetection: state.refreshDetection,
    refreshModels: state.refreshModels,
    setSessionConfig: state.setSessionConfig,
    compactThread: state.compactThread,
    openContextXRay: state.openContextXRay,
    openArena: state.openArena,
    arenaRunning: state.arenaRace?.status === "running",
    usageLedger: state.usageLedger,
    continueThread: state.continueThread,
    stopRecovery: state.stopRecovery,
    retryLast: state.retryLast,
    startHost: state.startHost,
  })));
  const thread = useAppStore(useShallow(pickComposerThread));
  const workspace = currentWorkspace(s);
  const activeScope = workspace && thread?.workspacePath === workspace.path ? inWorktree(workspace, thread.worktree) : workspace;
  const statusGrantId = activeScope?.grantId ?? null;
  const statusCommand = normalizeStatusLineCommand(s.statusLineCommand);
  const [statusCommandText, setStatusCommandText] = useState<string | null>(null);
  const lastStatusScope = useRef<string>("");
  const threadRunning = thread?.status === "running";
  useEffect(() => {
    if (!statusCommand || !statusGrantId || s.preview) {
      lastStatusScope.current = "";
      setStatusCommandText(null);
      return;
    }
    const scopeKey = `${statusGrantId}\u0000${statusCommand}`;
    const scopeChanged = lastStatusScope.current !== scopeKey;
    if (threadRunning && !scopeChanged) return;
    if (scopeChanged) setStatusCommandText(null);
    lastStatusScope.current = scopeKey;
    let cancelled = false;
    void runStatusLineCommand(statusGrantId, statusCommand).then((result) => {
      if (!cancelled) setStatusCommandText(result.ok && result.text ? result.text : null);
    });
    return () => { cancelled = true; };
  }, [statusCommand, statusGrantId, s.preview, s.git?.branch, s.git?.dirty, thread?.sessionId, threadRunning]);
  // `activeConfig` reads the thread by id; hand it just the fields it uses
  // rather than the (constantly replaced) full thread list.
  const openSessionId = thread?.sessionId;
  const openAgentId = thread?.agentId;
  const openConfig = thread?.config;
  const openThreads = useMemo(() => (openSessionId ? [{ sessionId: openSessionId, agentId: openAgentId, config: openConfig } as Thread] : []), [openSessionId, openAgentId, openConfig]);
  const config = activeConfig({ ...s, threads: openThreads });
  const agentId = "harness" as const;
  const agentName = AGENT_LABELS[agentId];
  const approval = approvalModeForAgent(agentId, config.approvalMode);
  const defaultApproval = approvalModeForAgent(agentId, s.defaultApprovalMode) ?? "onRequest";
  const approvalModes: ApprovalMode[] = approval === "denyUnmatched" ? ["denyUnmatched", ...APPROVAL_ORDER] : [...APPROVAL_ORDER];
  // A draft has no session to report its modes yet; the catalog lists them,
  // so Build/Plan shows before the first message as well as after it.
  const agentModes = thread ? thread.modes : s.agentModes[agentId]?.modes;
  const modeValue = config.mode ?? (thread ? undefined : s.agentModes[agentId]?.defaultMode);
  const models = s.models;
  const model = modelFor(models, config);
  // A live session's own Orchestrator block
  // wins; a draft follows Settings until the model chip switches it either way.
  const settingsOrchestrator = useMemo(
    () => orchestratorFromSettings({ orchestratorGoal: s.orchestratorGoal, orchestratorModels: s.orchestratorModels }),
    [s.orchestratorGoal, s.orchestratorModels],
  );
  const orchestrator = thread ? config.orchestrator ?? null
    : config.orchestrator !== undefined ? config.orchestrator
    : s.orchestratorEnabled ? settingsOrchestrator ?? null
    : null;
  const orchestratorOn = Boolean(orchestrator);
  const chatGptModel = !orchestratorOn && (model?.modelId ?? config.modelId)?.startsWith(`${CHATGPT_PROVIDER_ID}/`);
  const chatGptConnected = s.providerStatus?.some((row) => row.id === CHATGPT_PROVIDER_ID && row.configured);
  const chatGptLimited = thread?.status === "error" && thread.notice?.key === "chatgpt-plan-limit";
  // The next message's requested shape; Auto lets the policy decide. A new
  // thread or mode clears it, and a delivered message returns it to Auto.
  const [override, setOverride] = useState<OrchestratorOverride>("auto");
  useEffect(() => { setOverride("auto"); }, [s.selectedSessionId, orchestratorOn]);
  const customProviderList = useMemo(() => customProviders(s.providerStatus ?? []), [s.providerStatus]);
  // The agent is addressed by its model, the way the picker shows it. Before
  // any model resolves, the connected provider names it; with none connected
  // it is "the agent" — never the code name.
  const connectedProvider = s.providerStatus?.find((row) => row.configured && !isSearchProviderId(row.id));
  const fallbackSpeaker = connectedProvider ? providerName(connectedProvider.id, customProviderList) : "the agent";
  const speaker = model ? humanizeModelLabel(model.modelId, model.displayLabel) : fallbackSpeaker;
  const tiers = tiersFor(model);
  const fallbackTier = defaultTier(model, tiers, s.defaultEffort);
  const peak = isPeak(config.effort ?? fallbackTier, tiers);
  const running = thread?.status === "running";
  const busy = s.starting || s.submitting || thread?.opening || thread?.configPending || !!thread?.snapshotPending || !!thread?.rewindPending;
  const locked = busy || running || !workspace || (!!thread && !thread.opened && !s.preview);
  // Effort choices stay available during an apply: the store merges further
  // picks into a trailing call instead of losing clicks during round-trips.
  const pickerLocked = s.starting || s.submitting || thread?.opening || running || !workspace || (!!thread && !thread.opened && !s.preview) || !!thread?.snapshotPending || !!thread?.rewindPending;
  // Applying a setting locks the controls for a moment. When that is the only
  // lock, they keep their look for that long, so the toolbar does not blink.
  const settling = Boolean(thread?.configPending) && !pickerLocked;
  // A running turn takes a follow-up; the preview keeps the Stop-to-send lock.
  const busySend = Boolean(running && thread && !s.preview);
  const [disposition, setDisposition] = useState<"queue" | "steer" | "replace">("queue");
  const queued = thread?.queuedTurns ?? [];
  const inputDisabled = !workspace || s.starting || s.submitting || s.offline;
  const fileRef = useRef<HTMLInputElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const dictationRef = useRef<Dictation | null>(null);
  const [dictating, setDictating] = useState(false);
  const voiceAvailable = dictationSupported() && s.dictationEnabled !== false;
  useEffect(() => () => { dictationRef.current?.stop(); }, []);
  const toggleDictation = () => {
    if (dictating) { dictationRef.current?.stop(); return; }
    const dictation = createDictation();
    if (!dictation) return;
    dictationRef.current = dictation;
    dictation.onResult = (transcript) => {
      const area = areaRef.current;
      const at = area?.selectionStart ?? useAppStore.getState().composer.length;
      const current = useAppStore.getState().composer;
      const needsSpace = at > 0 && current[at - 1] !== " " && current[at - 1] !== "\n";
      s.setComposer(`${current.slice(0, at)}${needsSpace ? " " : ""}${transcript.trim()}${current.slice(at)}`);
    };
    dictation.onEnd = () => { setDictating(false); dictationRef.current = null; };
    dictation.onError = () => { setDictating(false); dictationRef.current = null; };
    try { dictation.start(); setDictating(true); } catch { dictationRef.current = null; }
  };
  const historyCursor = useRef<{ entries: string[]; index: number; draft: string; value: string } | null>(null);
  useEffect(() => { historyCursor.current = null; }, [s.selectedWorkspaceId, s.selectedSessionId]);
  useEffect(() => {
    if (historyCursor.current?.value !== s.composer) historyCursor.current = null;
  }, [s.composer]);
  const mirrorRef = useRef<HTMLDivElement>(null);
  const mentionTriggerRef = useRef<HTMLButtonElement>(null);
  const mentionMenuRef = useRef<HTMLUListElement>(null);
  const slashMenuRef = useRef<HTMLUListElement>(null);
  const contextControlRef = useRef<HTMLDivElement>(null);
  const dragDepth = useRef(0);
  const [caret, setCaret] = useState(0);
  const [picker, setPicker] = useState(false);
  const [mentionDismissed, setMentionDismissed] = useState(false);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const [ghostDismissed, setGhostDismissed] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  // Enhance belongs to the draft it started from; another thread's run shows nothing here.
  const enhanceState = usePromptCraft((craft) => craft.enhance);
  const enhance = enhanceState?.key === draftKeyOf(s) ? enhanceState : null;
  const enhancing = enhance?.phase === "running";
  const hasText = Boolean(s.composer.trim());
  const canEnhance = hasText && Boolean(workspace) && !inputDisabled;
  useEffect(() => {
    // An enhanced draft that was sent or cleared has nothing left to restore.
    if (enhance?.phase === "done" && !hasText) clearEnhance();
  }, [enhance?.phase, hasText]);
  const empty = !s.composer.trim() && s.images.length === 0 && s.contextRefs.length === 0;
  const canContinue = Boolean(thread && !thread.recoveryDismissed && thread.status !== "running" && (thread.lastOutcome === "failed" || thread.lastOutcome === "cancelled" || thread.lastOutcome === "interrupted"));
  const canStopRecovery = Boolean(thread && !thread.recoveryDismissed && thread.status !== "running" && thread.lastOutcome === "interrupted");
  const modelValue = model ? modelKey(model) : undefined;
  const lockReason = !workspace ? "Open a workspace to enable the composer" : running ? "Stop the current turn to change settings" : busy ? "Please wait…" : thread && !thread.opened ? "Reconnect the thread to change settings" : undefined;
  const busySendTitle = disposition === "steer" ? "Steer the running turn (Enter)" : disposition === "replace" ? "Replace the running turn (Enter)" : "Queue behind the running turn (Enter)";
  const sendTitle = !workspace ? "Open a workspace to start" : busySend ? busySendTitle : running ? "Stop" : empty ? "Type a message or attach context" : "Send (Enter)";
  const mentionListId = useId();
  const slashListId = useId();
  const context = thread?.context;
  const contextPercent = context?.windowTokens && context.usedTokens != null ? Math.min(100, Math.round((context.usedTokens / context.windowTokens) * 100)) : null;
  const composition = context ? contextComposition(context) : null;
  const threadCost = thread?.usage && model ? estimateUsageCost(thread.usage, model.cost) : undefined;
  const todayModels = useMemo(() => {
    const now = Date.now();
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    const groups = groupUsage(ledgerSlices(s.usageLedger).filter((slice) => slice.at >= start.getTime() && slice.at <= now), (slice) => slice.modelId);
    const total = groups.reduce((sum, group) => sum + group.inputTokens + group.outputTokens, 0);
    return groups.filter((group) => group.inputTokens + group.outputTokens > 0).slice(0, 4).map((group, index) => {
      const tokens = group.inputTokens + group.outputTokens;
      const name = group.id.includes("/") ? group.id.slice(group.id.lastIndexOf("/") + 1) : group.id;
      return { id: group.id, label: name, tokens, share: total ? tokens / total : 0, slot: index < 5 ? index + 1 : 0, approx: group.estimatedTurns ? "≈" : "" };
    });
  }, [s.usageLedger]);
  // The host's pressure flag can lag behind (or disagree with) the real numbers, so the
  // warning follows what the user can see: only "blocked" is taken from the host as-is.
  const contextLevel = contextPercent == null ? "" : context?.pressure === "blocked" || contextPercent >= 95 ? "blocked" : contextPercent >= 80 ? "warning" : "";
  const mention = mentionQuery(s.composer, caret);
  const wantsMentions = picker || Boolean(mention && !mentionDismissed);
  const suggestions = useMemo(() => {
    // Nothing to compute (or to re-parse from the transcript) while the menu is closed.
    if (!wantsMentions) return NO_CANDIDATES;
    const files = [
      ...(s.git?.files.map((file) => file.path) ?? []),
      ...openTranscript().map((item) => {
        try { const parsed = item.args ? JSON.parse(item.args) as { path?: string } : {}; return typeof parsed.path === "string" ? parsed.path : ""; }
        catch { return ""; }
      }),
    ].filter(Boolean);
    const referencedPaths = new Set(s.contextRefs.filter((ref) => ref.kind !== "element").map((ref) => ref.path));
    const known = [...new Set(files)].filter((path) => !referencedPaths.has(path));
    const knownPaths = new Set(known);
    const indexed = (s.fileIndex && s.fileIndex.workspaceId === workspace?.id ? s.fileIndex.paths : []).filter((path) => !knownPaths.has(path) && !referencedPaths.has(path));
    const query = mention?.query ?? "";
    // Empty query keeps the recent/git order first; a query fuzzy-ranks the
    // merged recent + workspace index lists together.
    if (!query) return [...known, ...indexed].slice(0, 8);
    return [...known, ...indexed]
      .map((path) => ({ path, score: fuzzyScore(query, path) }))
      .filter((entry): entry is { path: string; score: number } => entry.score != null)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.path)
      .slice(0, 8);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- openTranscript() is read without a dependency; a status change means a turn may have named new files
  }, [wantsMentions, s.git, s.contextRefs, s.fileIndex, workspace?.id, mention?.query, thread?.status]);
  const mentionOpen = suggestions.length > 0 && wantsMentions;

  const slash = slashQuery(s.composer, caret);
  const slashKey = slash ? slash.query : null;
  const sessionSkills = useMemo(() => thread?.skills ?? [], [thread?.skills]);
  const hasThread = Boolean(thread);
  const builtins = useMemo(() => availableBuiltins({ thread: hasThread, live: !s.preview }), [hasThread, s.preview]);
  const slashOptions = useMemo(() => (slashKey == null ? [] : filterSlashCommands(slashKey, sessionSkills, builtins, s.customCommands)), [slashKey, sessionSkills, builtins, s.customCommands]);
  const slashOpen = slash != null && !slashDismissed && slashOptions.length > 0 && !mention && Boolean(workspace);
  // Both popups leave with a short fade, drawing the list they last showed.
  const mentionPop = usePresence(mentionOpen, EXIT_FAST_MS);
  const slashPop = usePresence(slashOpen, EXIT_FAST_MS);
  const lastMentions = useRef(suggestions);
  if (mentionOpen) lastMentions.current = suggestions;
  const lastSlash = useRef(slashOptions);
  if (slashOpen) lastSlash.current = slashOptions;

  const word = useMemo(() => (focused && !ghostDismissed && !inputDisabled ? currentWord(s.composer, caret) : null), [focused, ghostDismissed, inputDisabled, s.composer, caret]);
  const wantsGhostWord = word != null && word.word.length >= 3 && !isStopWord(word.word);
  const candidates = useMemo(() => {
    // Tokenising the last sixty items is only worth doing once a word is actually
    // being completed, and not again for every letter typed after that.
    if (!wantsGhostWord) return NO_CANDIDATES;
    const texts = openTranscript().slice(-60).reverse().map((item) => item.text ?? item.fallbackText ?? "");
    const paths = [...(s.git?.files.map((file) => file.path).reverse() ?? []), ...s.contextRefs.filter((ref) => ref.kind !== "element").map((ref) => ref.path).reverse()];
    return collectCandidates([...texts, ...paths]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a finished turn adds transcript words; openTranscript() reads them without a dependency
  }, [wantsGhostWord, s.git, s.contextRefs, thread?.status, thread?.lastOutcome]);
  const completion = wantsGhostWord && word ? findUniqueCompletion(word.word, candidates) : null;
  const ghostSuffix = completion && word ? completion.slice(word.word.length) : "";
  const showGhost = Boolean(ghostSuffix) && !mentionOpen && !slashOpen;

  useEffect(() => { setMentionIndex(0); }, [mention?.query, suggestions.length, picker]);
  useEffect(() => { setSlashIndex(0); }, [slashKey]);
  useEffect(() => {
    mentionMenuRef.current?.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  }, [mentionIndex, mentionOpen]);
  useEffect(() => {
    slashMenuRef.current?.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  }, [slashIndex, slashOpen]);
  useEffect(() => {
    if (!s.composer && areaRef.current) areaRef.current.style.height = "auto";
  }, [s.composer]);
  const focusRequest = useAppStore((state) => state.composerFocus);
  useEffect(() => { if (focusRequest) areaRef.current?.focus(); }, [focusRequest]);

  useEffect(() => {
    if (!mentionOpen && !slashOpen) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (mentionMenuRef.current?.contains(target) || slashMenuRef.current?.contains(target) || mentionTriggerRef.current?.contains(target)) return;
      setPicker(false);
      setMentionDismissed(true);
      setSlashDismissed(true);
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePointer);
  }, [mentionOpen, slashOpen]);

  // Native OS drops arrive with real paths via the window drag events; the Rust
  // shell inspects them (see attachDroppedPaths). The HTML5 handlers below are
  // the browser/preview fallback, where File objects carry no usable path.
  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    const unlisteners: Array<() => void> = [];
    void (async () => {
      try {
        // Each listener lands in `unlisteners` as it resolves, so a rejection
        // partway through still lets the effect cleanup release the rest.
        unlisteners.push(await listen("tauri://drag-enter", () => { if (!cancelled) setDragging(true); }));
        unlisteners.push(await listen("tauri://drag-leave", () => { if (!cancelled) setDragging(false); }));
        unlisteners.push(await listen<{ paths?: string[] }>("tauri://drag-drop", (event) => {
          if (cancelled) return;
          setDragging(false);
          const paths = event.payload.paths ?? [];
          if (paths.length) void useAppStore.getState().attachDroppedPaths(paths);
        }));
      } catch {
        // Older shells without drag events keep the HTML5 fallback.
      }
    })();
    return () => {
      cancelled = true;
      for (const unlisten of unlisteners) unlisten();
    };
  }, []);

  useEffect(() => {
    if (!contextOpen) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!contextControlRef.current?.contains(event.target as Node)) setContextOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePointer);
  }, [contextOpen]);

  const syncGhostScroll = () => {
    const area = areaRef.current;
    const mirror = mirrorRef.current;
    if (area && mirror) {
      mirror.scrollTop = area.scrollTop;
      mirror.scrollLeft = area.scrollLeft;
    }
  };

  const resize = (el: HTMLTextAreaElement) => {
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
    syncGhostScroll();
  };
  // Enhance replaces the draft without an input event: fit the new text, and
  // put a fresh enhancement's first line in view so it reads from the start.
  const enhancePhase = enhance?.phase;
  useLayoutEffect(() => {
    const el = areaRef.current;
    if (!el || enhancePhase === "running" || enhancePhase === "failed") return;
    resize(el);
    if (enhancePhase === "done") {
      el.setSelectionRange(0, 0);
      el.scrollTop = 0;
      syncGhostScroll();
    }
  }, [enhancePhase]);

  const applyEdit = (next: string, selStart: number, selEnd?: number, restoreFocus = true) => {
    const end = selEnd ?? selStart;
    s.setComposer(next);
    setCaret(selStart);
    requestAnimationFrame(() => {
      const el = areaRef.current;
      if (!el) return;
      el.selectionStart = Math.min(selStart, next.length);
      el.selectionEnd = Math.min(end, next.length);
      resize(el);
      if (restoreFocus) el.focus();
    });
  };

  const addPath = (path: string) => {
    const ref: ContextRef = { id: uid(), kind: path.endsWith("/") ? "folder" : "file", path };
    s.addContextRefs([ref]);
    setPicker(false);
    setMentionDismissed(true);
    if (mention && areaRef.current) {
      const next = `${s.composer.slice(0, mention.start)}${s.composer.slice(caret)}`.replace(/  +/g, " ");
      s.setComposer(next);
      areaRef.current.focus();
    }
  };

  const acceptMention = (index: number) => {
    const path = suggestions[Math.min(Math.max(index, 0), suggestions.length - 1)];
    if (path) addPath(path);
  };

  const acceptSlash = (index: number) => {
    const current = slashQuery(s.composer, caret);
    const command = slashOptions[Math.min(Math.max(index, 0), slashOptions.length - 1)];
    if (!current || !command) return;
    setSlashDismissed(true);
    // Built-ins act at once and leave the draft as it was without the command.
    // Skills stay typed (`/selector args`) so submit invokes them for real;
    // macros expand to their prompt text as before.
    if (command.kind === "custom") {
      // The template lands as plain text with the caret where the user's own words go.
      const insert = customCommandInsert(command.body);
      applyEdit(`${s.composer.slice(0, current.start)}${insert.text}${s.composer.slice(caret)}`, current.start + insert.caret);
      return;
    }
    const opensPicker = command.kind === "builtin" && ["model", "effort", "permissions"].includes(command.name);
    // Updating the draft must not take focus back from the picker it opens.
    if (command.kind === "builtin") applyEdit(`${s.composer.slice(0, current.start)}${s.composer.slice(caret)}`, current.start, undefined, !opensPicker);
    const insert = command.kind === "skill" ? `/${command.name} ` : command.kind === "macro" ? command.prompt : runBuiltinCommand(command.name) ?? "";
    if (command.kind === "builtin" && !insert) return;
    applyEdit(`${s.composer.slice(0, current.start)}${insert}${s.composer.slice(caret)}`, current.start + insert.length);
  };

  const acceptGhost = () => {
    if (!word || !ghostSuffix || !areaRef.current) return;
    applyEdit(s.composer.slice(0, word.end) + ghostSuffix + s.composer.slice(word.end), word.end + ghostSuffix.length);
  };

  const ingestFiles = (files: FileList | File[]) => {
    const list = Array.from(files);
    const capped = list.slice(0, MAX_DROP_FILES);
    const images = capped.filter((file) => isImageFile(file));
    const others = capped.filter((file) => !isImageFile(file));
    if (images.length) void s.attachImages(images);
    if (others.length) {
      const root = workspace?.path;
      s.addContextRefs(others.map((file) => ({ id: uid(), kind: "file", path: refPathForDrop(filePath(file), root) })));
    }
    if (list.length > MAX_DROP_FILES) useAppStore.setState({ error: `Only the first ${MAX_DROP_FILES} files were attached.` });
  };


  const statusText = s.offline ? "Offline — reconnect to send" : s.starting ? "Starting thread…" : thread?.opening ? "Opening thread…" : thread?.configPending ? "Applying thread settings…" : thread?.configNotice ?? null;

  const setOrchestratorMode = (enabled: boolean) => {
    if (!enabled) { void s.setSessionConfig({ orchestrator: null }); return; }
    // Incomplete roles cannot route a turn: the model chip leads to Settings.
    if (!settingsOrchestrator) { s.setSettingsOpen(true, "Models", ["orchestrator"]); return; }
    void s.setSessionConfig({ orchestrator: settingsOrchestrator });
  };
  const chooseGoal = (goal: OrchestratorGoal) => {
    const current = orchestrator ?? settingsOrchestrator;
    if (!current) return;
    void s.setSessionConfig({ orchestrator: { ...current, goal } });
  };
  /** Send with the queued per-message shape, then return the control to Auto. */
  const submit = async (options?: { disposition?: "queue" | "steer" | "replace" }) => {
    // The draft is being rewritten: sending now would send the words it is about to replace.
    if (enhancing) return;
    // A steer joins the running turn, which keeps its route: hold the shape for the next message.
    const shape = orchestratorOn && override !== "auto" && options?.disposition !== "steer" ? override : undefined;
    const sent = await s.sendPrompt({ ...(options?.disposition ? { disposition: options.disposition } : {}), ...(shape ? { shape } : {}) });
    if (sent && shape) setOverride("auto");
    if (sent) clearEnhance();
  };

  return (
    <div className="composer-wrap">
      {above}
      {/* A quiet border pulse follows the running turn. */}
      <div className={`composer-beam ${running ? "active" : ""} ${peak ? "peak" : ""}`}>
        <div
          className={`composer ${running ? "running" : ""} ${!workspace ? "disabled" : ""} ${dragging ? "dragging" : ""}`}
          onDragEnter={(event) => {
            if (isTauri() || !hasFileDrag(event)) return;
            event.preventDefault();
            dragDepth.current += 1;
            setDragging(true);
          }}
          onDragOver={(event) => {
            if (isTauri() || !hasFileDrag(event)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
          }}
          onDragLeave={(event) => {
            if (isTauri() || !hasFileDrag(event)) return;
            event.preventDefault();
            dragDepth.current = Math.max(0, dragDepth.current - 1);
            if (dragDepth.current === 0) setDragging(false);
          }}
          onDrop={(event) => {
            dragDepth.current = 0;
            setDragging(false);
            if (isTauri() || !hasFileDrag(event)) return;
            event.preventDefault();
            if (event.dataTransfer.files.length) ingestFiles(event.dataTransfer.files);
          }}
        >
          <div className="composer-status" role="status">
            {chatGptLimited ? <span className="status-issue"><span>ChatGPT plan usage limit reached</span><ChatGptUsageLink primary /></span>
              : chatGptModel && chatGptConnected ? <span className="status-plan"><span>Using ChatGPT plan</span><ChatGptUsageLink /></span>
                : chatGptModel ? <span className="status-issue"><span>Connect your ChatGPT plan to use this model.</span><button type="button" className="text-btn" onClick={() => s.setSettingsOpen(true, "Models", [`provider:${CHATGPT_PROVIDER_ID}`])}>Open Settings</button></span> : null}
            {!s.booting && (s.modelsError || (!s.modelsLoading && !s.models.length)) ? <span className="status-issue"><span>{s.modelsError || "No models found."}</span><button className="ghost-btn small" onClick={() => void s.refreshModels().catch((error) => useAppStore.setState({ modelsError: describeError("Could not load models", error) }))}>Retry</button></span> : null}
            {canContinue && !thread?.hasItems ? <span className="status-actions">
              <button className="ghost-btn small" onClick={() => void s.continueThread()}><Play size={11} />Continue</button>
              {canStopRecovery ? <button className="ghost-btn small" onClick={() => s.stopRecovery()}>Leave stopped</button> : null}
              <button className="ghost-btn small" onClick={() => void s.retryLast()}><RotateCcw size={11} />Retry last prompt</button>
            </span> : null}
            {thread?.notice && !running && thread.notice.key !== "chatgpt-plan-limit" ? <span className={`status-notice ${thread.notice.level}`}><TriangleAlert size={11} aria-hidden="true" />{thread.notice.message}</span> : null}
            {statusText ? <span>{statusText}</span> : null}
            {(() => {
              const line = formatStatusLine(s.statusLineFields ?? [], {
                model: model ? humanizeModelLabel(model.modelId, model.displayLabel) : null,
                contextPercent,
                branch: s.git?.repository === false ? null : s.git?.branch ?? thread?.worktree?.branch ?? null,
                cost: threadCost != null ? formatCost(threadCost.amount, threadCost.currency) : null,
                limits: s.harnessLimits ? `${s.harnessLimits.maxSteps} steps/turn` : null,
                commandText: statusCommandText,
              }, { hasCommand: Boolean(statusCommand) });
              return line ? <span className="status-line">{line}</span> : null;
            })()}
            {enhance?.phase === "running" ? <span className="status-enhance" aria-live="polite"><EnhanceGlyph size={13} className="enhance-mark live" /><span>Writing a detailed prompt from your draft…</span><button type="button" className="text-btn" onClick={cancelEnhance}>Cancel</button></span>
              : enhance?.phase === "done" ? <span className="status-enhance"><EnhanceGlyph size={13} className="enhance-mark" /><span>Enhanced — read it over, then send.</span><button type="button" className="text-btn" onClick={restoreOriginal}>Restore original</button></span>
                : enhance?.phase === "failed" ? <span className="status-issue"><TriangleAlert size={11} aria-hidden="true" /><span>{enhance.error} Your draft is unchanged.</span><button type="button" className="text-btn" aria-label="Retry enhancing" disabled={!canEnhance} onClick={() => void enhanceDraft()}>Retry</button></span> : null}
          </div>
          {thread?.worktree ? <p className="work-location" title={thread.worktree.path}><GitBranch size={12} aria-hidden="true" />Worktree on <code>{thread.worktree.branch}</code>, started from {thread.worktree.base}. <button type="button" className="text-btn" disabled={running || busy} title="Apply this worktree's changes to the workspace folder" onClick={() => void s.handoffWorktree()}>Apply to Local</button></p> : null}
          {dragging ? (
            <div className="drop-hint" aria-hidden="true">
              <FileUp size={20} />
              <strong>Drop to attach</strong>
              <span>Images attach inline · other files become @references</span>
            </div>
          ) : null}
          {s.contextRefs.length || s.images.length ? <div className="attachments">
            {s.contextRefs.map((ref) => (
              ref.kind === "element" ? (
                <span key={ref.id} className="attachment element-ref" title={`${ref.element.selector} · ${ref.element.url}`}>
                  <Crosshair size={12} aria-hidden="true" />
                  <span>{ref.path}</span>
                  <button type="button" className="attachment-x" aria-label={`Remove element ${ref.path}`} disabled={s.submitting} onClick={() => s.removeContextRef(ref.id)}><X size={11} /></button>
                </span>
              ) : (
                <span key={ref.id} className="attachment" title={ref.path}>
                  <FileText size={12} aria-hidden="true" />
                  <span>{ref.path.split("/").pop()}</span>
                  <button type="button" className="attachment-x" aria-label={`Remove ${ref.path}`} disabled={s.submitting} onClick={() => s.removeContextRef(ref.id)}><X size={11} /></button>
                </span>
              )
            ))}
            {s.images.map((image, index) => (
              <figure key={`${image.name}-${index}`} className="thumb" title={image.name}>
                <button type="button" className="thumb-open" aria-label={`Preview ${image.name}`} onClick={() => s.openViewer(s.images, index)}>
                  <img src={`data:${image.mediaType};base64,${image.base64Data}`} alt={image.name} />
                </button>
                <button type="button" className="thumb-remove" aria-label={`Remove ${image.name}`} disabled={s.submitting} onClick={() => useAppStore.setState((state) => ({ images: state.images.filter((_, i) => i !== index) }))}><X size={11} /></button>
              </figure>
            ))}
            {s.images.length > 1 ? <button type="button" className="ghost-btn small" disabled={s.submitting} onClick={s.clearImages}>Clear images</button> : null}
          </div> : null}
          {queued.length ? <div className="queued-strip" role="list" aria-label="Queued turns">
            {queued.map((entry, index) => (
              <span key={entry.turnId} className="queued-item" role="listitem" title={entry.text}>
                <span className="queued-tag">Queued{queued.length > 1 ? ` ${index + 1}` : ""}</span>
                <span className="queued-text">{entry.text || "(images)"}</span>
                <button type="button" className="attachment-x" aria-label={`Reclaim queued message ${index + 1}`} title="Reclaim before it runs" onClick={() => void s.unqueueTurn(entry.turnId)}><X size={11} /></button>
              </span>
            ))}
          </div> : null}
          {thread?.approvalFeedback?.length ? <div className="feedback-queue" aria-label="Denial feedback" role="status">
            {thread.approvalFeedback.map((entry) => <div key={entry.id}>
              <span>{entry.state === "queued" ? "Feedback queued until this turn finishes" : entry.state === "sending" ? "Sending feedback…" : entry.error ?? "Feedback was not sent"}</span>
              <p>{entry.text}</p>
              {entry.state !== "sending" ? <button type="button" className="ghost-btn small" onClick={() => s.reclaimApprovalFeedback(thread.sessionId, entry.id)}>Move feedback to draft</button> : null}
            </div>)}
          </div> : null}
          <label className="visually-hidden" htmlFor="prompt">Message {agentName}</label>
          <div className={`composer-input${enhancing ? " enhancing" : ""}`}>
            <div ref={mirrorRef} className="ghost-mirror" aria-hidden="true">
              {s.composer.slice(0, caret)}
              {showGhost ? <span className="ghost-suffix">{ghostSuffix}</span> : null}
              {s.composer.slice(caret)}
              {"\u200b"}
            </div>
            <textarea
              id="prompt"
              ref={areaRef}
              // The mention and slash popups are listboxes this field drives:
              // the combobox wiring is what announces them and the active option.
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={mentionOpen || slashOpen}
              aria-controls={mentionOpen ? (slashOpen ? `${mentionListId} ${slashListId}` : mentionListId) : slashOpen ? slashListId : undefined}
              aria-activedescendant={mentionOpen ? `${mentionListId}-${mentionIndex}` : slashOpen ? `${slashListId}-${slashIndex}` : undefined}
              value={s.composer}
              disabled={inputDisabled}
              readOnly={enhancing}
              aria-busy={enhancing || undefined}
              placeholder={!workspace ? "Open a workspace to start" : busySend ? disposition === "steer" ? "Steer the running turn…" : disposition === "replace" ? "Replace the running turn…" : "Queue a follow-up — runs when this turn finishes…" : running ? `${speaker} is working — Stop to send a new message` : thread?.hasItems ? "Ask a follow-up…" : `Ask ${speaker} to plan, edit, or run anything in ${workspace.name}`}
              rows={1}
              onChange={(event) => {
                historyCursor.current = null;
                if (enhance?.phase === "failed") clearEnhance();
                s.setComposer(event.target.value);
                setCaret(event.target.selectionStart);
                setMentionDismissed(false);
                setSlashDismissed(false);
                setGhostDismissed(false);
                resize(event.target);
              }}
              onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
              onClick={(event) => setCaret(event.currentTarget.selectionStart)}
              onKeyUp={(event) => setCaret(event.currentTarget.selectionStart)}
              onScroll={syncGhostScroll}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              onPaste={(event) => {
                const files: File[] = [];
                if (event.clipboardData.files.length) files.push(...Array.from(event.clipboardData.files));
                else {
                  for (const item of Array.from(event.clipboardData.items)) {
                    if (item.kind !== "file") continue;
                    const file = item.getAsFile();
                    if (file) files.push(file);
                  }
                }
                if (files.length) {
                  event.preventDefault();
                  ingestFiles(files);
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  if (mentionOpen) {
                    event.preventDefault();
                    setPicker(false);
                    setMentionDismissed(true);
                    return;
                  }
                  if (slashOpen) {
                    event.preventDefault();
                    setSlashDismissed(true);
                    return;
                  }
                  if (showGhost) {
                    event.preventDefault();
                    setGhostDismissed(true);
                    return;
                  }
                  if (enhancing) {
                    event.preventDefault();
                    cancelEnhance();
                    return;
                  }
                  // Nothing left to dismiss: Esc is the Stop button's shortcut, as its tooltip says.
                  if (running && !thread?.cancelRequested) {
                    event.preventDefault();
                    void s.stopTurn();
                  }
                  return;
                }
                if ((event.key === "ArrowDown" || event.key === "ArrowUp") && (mentionOpen || slashOpen)) {
                  event.preventDefault();
                  const delta = event.key === "ArrowDown" ? 1 : -1;
                  if (mentionOpen) setMentionIndex((index) => (index + delta + suggestions.length) % suggestions.length);
                  else setSlashIndex((index) => (index + delta + slashOptions.length) % slashOptions.length);
                  return;
                }
                if ((event.key === "ArrowUp" || event.key === "ArrowDown") && !wantsMentions && !slashOpen && !contextOpen
                  && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey
                  && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                  const el = event.currentTarget;
                  const up = event.key === "ArrowUp";
                  const boundary = up ? !el.value.slice(0, el.selectionStart).includes("\n") : !el.value.slice(el.selectionEnd).includes("\n");
                  if (boundary && el.selectionStart === el.selectionEnd && workspace) {
                    let cursor = historyCursor.current;
                    if (!cursor && up) {
                      const entries = useAppStore.getState().promptHistory[workspace.id] ?? [];
                      if (entries.length) cursor = { entries, index: entries.length, draft: el.value, value: el.value };
                    }
                    if (cursor) {
                      event.preventDefault();
                      cursor.index = Math.max(0, Math.min(cursor.entries.length, cursor.index + (up ? -1 : 1)));
                      cursor.value = cursor.entries[cursor.index] ?? cursor.draft;
                      historyCursor.current = cursor;
                      setMentionDismissed(true);
                      setSlashDismissed(true);
                      setGhostDismissed(true);
                      applyEdit(cursor.value, up ? 0 : cursor.value.length);
                      return;
                    }
                  }
                }
                if (event.key === "Tab") {
                  if (mentionOpen && suggestions.length) {
                    event.preventDefault();
                    acceptMention(mentionIndex);
                    return;
                  }
                  if (slashOpen && slashOptions.length) {
                    event.preventDefault();
                    acceptSlash(slashIndex);
                    return;
                  }
                  // WCAG 2.1.2 (No Keyboard Trap, Level A). Tab must be able to
                  // leave this field. It is only claimed by explicit editing
                  // gestures — a pending ghost completion, or text that is actually
                  // selected. Otherwise Tab moves focus normally and Send/Stop/attach
                  // stay reachable by keyboard alone. Every Tab-capturing state has
                  // a one-keystroke exit: Escape dismisses the ghost and the popups.
                  const el = event.currentTarget;
                  if (showGhost && word && el.selectionStart === el.selectionEnd && el.selectionStart === word.end) {
                    event.preventDefault();
                    acceptGhost();
                    return;
                  }
                  const hasSelection = el.selectionStart !== el.selectionEnd;
                  if (!hasSelection) return;
                  event.preventDefault();
                  if (event.shiftKey) {
                    const edit = outdentText(el.value, el.selectionStart, el.selectionEnd);
                    applyEdit(edit.text, edit.start, edit.end);
                  } else {
                    const edit = indentText(el.value, el.selectionStart, el.selectionEnd);
                    applyEdit(edit.text, edit.start, edit.end);
                  }
                  return;
                }
                if (event.key === "ArrowRight" && showGhost && word && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey
                  && event.currentTarget.selectionStart === event.currentTarget.selectionEnd && event.currentTarget.selectionStart === word.end) {
                  event.preventDefault();
                  acceptGhost();
                  return;
                }
                if (event.key === "Enter" && event.shiftKey) {
                  event.preventDefault();
                  const el = event.currentTarget;
                  const base = el.value.slice(0, el.selectionStart) + el.value.slice(el.selectionEnd);
                  const edit = continuationForEnter(base, el.selectionStart);
                  applyEdit(edit.text, edit.start, edit.end);
                  return;
                }
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
                  if (mentionOpen && suggestions.length) {
                    event.preventDefault();
                    acceptMention(mentionIndex);
                    return;
                  }
                  if (slashOpen && slashOptions.length) {
                    event.preventDefault();
                    acceptSlash(slashIndex);
                    return;
                  }
                  event.preventDefault();
                  if (!running && !busy) void submit();
                  else if (busySend && !busy) void submit({ disposition });
                }
              }}
            />
          </div>
          {mentionPop.mounted ? (
            <ul ref={mentionMenuRef} id={mentionListId} className={`menu mention-list${mentionPop.closing ? " closing" : ""}`} role="listbox" aria-label="File references">
              <li className="menu-heading">Reference a file</li>
              {lastMentions.current.map((path, index) => (
                <li key={path}>
                  <button
                    type="button"
                    id={`${mentionListId}-${index}`}
                    role="option"
                    aria-selected={index === mentionIndex}
                    className={index === mentionIndex ? "active" : ""}
                    onMouseEnter={() => setMentionIndex(index)}
                    onMouseDown={(event) => { event.preventDefault(); acceptMention(index); }}
                  >
                    <FileText size={13} aria-hidden="true" />
                    <span className="mention-name">{path.split("/").pop()}</span>
                    <span className="mention-path">{path}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {slashPop.mounted ? (
            <ul ref={slashMenuRef} id={slashListId} className={`menu mention-list slash-list${slashPop.closing ? " closing" : ""}`} role="listbox" aria-label="Slash commands">
              <li className="menu-heading">Commands</li>
              {lastSlash.current.map((command, index) => (
                <li key={`${command.kind}:${command.name}`}>
                  <button
                    type="button"
                    id={`${slashListId}-${index}`}
                    role="option"
                    aria-selected={index === slashIndex}
                    className={index === slashIndex ? "active" : ""}
                    onMouseEnter={() => setSlashIndex(index)}
                    onMouseDown={(event) => { event.preventDefault(); acceptSlash(index); }}
                  >
                    <Terminal size={13} aria-hidden="true" />
                    <span className="mention-name">/{command.name}</span>
                    {command.kind === "skill" && command.argumentHint ? <span className="slash-args">{command.argumentHint}</span> : null}
                    <span className="mention-path">{command.kind === "skill" ? `Skill · ${command.hint}` : command.kind === "custom" ? `Custom · ${command.hint}` : command.hint}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <div className={`composer-foot${settling ? " settling" : ""}`}>
            <div className="composer-tools">
            <button className="icon-btn" aria-label="Attach files" data-tooltip-side="top" data-tooltip-align="start" data-tooltip={!workspace ? "Open a workspace to attach files" : "Attach files or images — or drag & drop / paste them"} disabled={!workspace || s.submitting || s.starting} onClick={() => fileRef.current?.click()}><AttachGlyph size={16} /></button>
            <input ref={fileRef} type="file" accept="image/*,*/*" hidden multiple onChange={(event) => {
              if (event.target.files) ingestFiles(event.target.files);
              event.target.value = "";
            }} />
            <button ref={mentionTriggerRef} className="icon-btn" aria-label="Add file reference" data-tooltip-side="top" data-tooltip-align="start" data-tooltip="Reference a file  @" aria-pressed={picker} disabled={!workspace || s.submitting} onClick={() => { setMentionDismissed(false); setPicker((open) => !open); }}><MentionGlyph size={16} /></button>
            {voiceAvailable ? <button type="button" className="icon-btn" aria-label={dictating ? "Stop dictating" : "Dictate a message"} aria-pressed={dictating} data-tooltip-side="top" data-tooltip-align="start" data-tooltip={dictating ? "Stop dictating" : "Dictate with your microphone"} disabled={!workspace || s.submitting || s.starting || inputDisabled} onClick={toggleDictation}><Mic size={16} /></button> : null}
            </div>
            <div className="composer-settings">
            <ModelPicker
              models={models}
              customProviders={customProviderList}
              value={modelValue}
              loading={s.modelsLoading || s.booting}
              disabled={Boolean(pickerLocked)}
              applying={Boolean(thread?.configPending)}
              title={thread?.configPending ? "Applying your last change…" : lockReason}
              onChange={(next) => void s.setSessionConfig({ modelId: next.modelId, providerId: next.providerId })}
              onRescan={async () => { await s.refreshDetection(); await s.refreshModels(true); }}
              onManageModels={() => s.setSettingsOpen(true, "Models")}
              orchestrator={orchestrator}
              orchestratorReady={Boolean(settingsOrchestrator)}
              onOrchestratorChange={setOrchestratorMode}
              onManageOrchestrator={() => s.setSettingsOpen(true, "Models", ["orchestrator"])}
            />
            {/* Orchestrator replaces effort with its goal in the same footprint. */}
            {orchestrator ? (
              <GoalPicker
                goal={orchestrator.goal}
                override={override}
                disabled={Boolean(pickerLocked)}
                applying={Boolean(thread?.configPending)}
                onGoal={chooseGoal}
                onOverride={setOverride}
              />
            ) : (
              <EffortPicker
                key={`${agentId}:${modelValue ?? ""}`}
                value={config.effort}
                tiers={tiers}
                fallback={fallbackTier}
                disabled={Boolean(pickerLocked)}
                applying={Boolean(thread?.configPending)}
                onChange={(effort) => void s.setSessionConfig({ effort })}
              />
            )}
            {agentId === "harness" && (s.outputStyles?.length ?? 0) > 0 ? <OutputStylePicker
              styles={(s.outputStyles ?? []).map((style) => style.name)}
              chosenId={config.outputStyleId}
              fallbackId={s.outputStyleId}
              disabled={Boolean(pickerLocked)}
              applying={Boolean(thread?.configPending)}
              onChange={(outputStyleId) => void s.setSessionConfig({ outputStyleId })}
            /> : null}
            {/* One permission menu for every agent. The app decides for every model. */}
            <div className={`selector-chip${approval === "allowAll" ? " danger" : ""}`} title={lockReason ?? "Permissions"}>
              <SelectMenu
                id="approval"
                icon={approval === "allowAll" ? <ShieldAlert size={13} aria-hidden="true" /> : approval === "guarded" ? <Shield size={13} aria-hidden="true" /> : <Lock size={13} aria-hidden="true" />}
                ariaLabel="Permissions"
                heading="This Conversation"
                headingInfo="Applies to this conversation. Set your default in Settings → Permissions."
                className="approval-select"
                value={approval}
                placeholder="Permissions"
                options={approvalModes.map((mode) => ({
                  value: mode,
                  label: APPROVAL_LABELS[mode],
                  description: APPROVAL_DESCRIPTIONS[mode],
                  icon: mode === "allowAll" ? <ShieldAlert size={15} aria-hidden="true" /> : mode === "guarded" ? <Shield size={15} aria-hidden="true" /> : <Lock size={15} aria-hidden="true" />,
                  ...(mode === defaultApproval ? { tag: "From settings", tagInfo: "Your default permission preset from Settings." } : {}),
                  ...(mode === "allowAll" ? { tone: "danger" as const } : {}),
                }))}
                disabled={locked}
                onChange={(value) => void s.setSessionConfig({ approvalMode: value as ApprovalMode })}
              />
            </div>
            {agentModes?.length ? (
              <div className="selector-chip" title={lockReason ?? `${agentName} mode`}>
                <SelectMenu
                  id="agent-mode"
                  icon={<Hammer size={13} aria-hidden="true" />}
                  ariaLabel={`${agentName} mode`}
                  heading={`${agentName} mode`}
                  value={modeValue}
                  placeholder="Mode"
                  options={agentModes.map((mode) => ({ value: mode.value, label: mode.name ? mode.name.charAt(0).toUpperCase() + mode.name.slice(1) : mode.value, description: mode.description }))}
                  disabled={locked}
                  onChange={(value) => void s.setSessionConfig({ mode: value })}
                />
              </div>
            ) : null}
            </div>
            <div className="composer-actions">
            {showGhost ? <span className="ghost-hint" aria-hidden="true"><kbd>Tab</kbd> to complete</span> : null}
            {!showGhost && !running && !empty && !locked && !s.offline && !enhancing ? <span className="composer-send-hint" aria-hidden="true"><kbd>Enter</kbd> to send</span> : null}
            {busySend && !empty ? <SelectMenu
              id="busy-disposition"
              icon={<Play size={13} aria-hidden="true" />}
              ariaLabel="What to do with this message while a turn runs"
              value={disposition}
              placeholder="Queue"
              options={[
                { value: "queue", label: "Queue next", description: "Run after the current turn finishes" },
                { value: "steer", label: "Steer turn", description: "Fold into the running turn" },
                { value: "replace", label: "Replace turn", description: "Interrupt and start over", tone: "danger" },
              ]}
              onChange={(value) => setDisposition(value as "queue" | "steer" | "replace")}
            /> : null}
            {context && contextPercent != null ? (
              <div ref={contextControlRef} className={`context-control ${contextOpen ? "open" : ""}`}>
                <button
                  type="button"
                  className={`context-meter ${contextLevel}`}
                  aria-label={`Context window: ${contextPercent}% used`}
                  aria-expanded={contextOpen}
                  aria-controls="context-details"
                  onClick={() => setContextOpen((open) => !open)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      setContextOpen(false);
                      event.currentTarget.focus();
                    }
                  }}
                >
                  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><circle cx="8" cy="8" r="6" className="track" /><circle cx="8" cy="8" r="6" className="fill" strokeDasharray={`${(contextPercent / 100) * 37.7} 37.7`} /></svg>
                  <span>{contextPercent}%</span>
                </button>
                <div id="context-details" className={`context-popover ${contextLevel}`} role="tooltip">
                  <div className="context-pop-head"><span>Context window</span><strong>{formatTokens(context.usedTokens ?? 0)}/{formatTokens(context.windowTokens ?? 0)} ({formatShare(context.usedTokens ?? 0, context.windowTokens ?? 0)})</strong></div>
                  <div className="context-bar" aria-hidden="true">
                    {composition?.partitioned ? composition.parts.map((part) => <span key={part.id} data-part={part.id} style={{ width: `${((part.tokens / (context.windowTokens ?? 1)) * 100)}%` }} />) : <span data-part="used" style={{ width: `${contextPercent}%` }} />}
                  </div>
                  {composition?.parts.length ? <ul className="context-parts">
                    {composition.parts.map((part) => <li key={part.id}><i className="context-dot" data-part={part.id} aria-hidden="true" /><span>{part.label}</span><span title={part.tokens.toLocaleString("en-US")}>{composition.partitioned ? formatShare(part.tokens, context.usedTokens ?? 0) : formatTokens(part.tokens)}</span></li>)}
                  </ul> : null}
                  {composition?.hitRate != null || (threadCost != null && model) ? <div className="context-group">
                    {composition?.hitRate != null ? <div className="context-rate"><span>Average cache hit rate</span><strong>{formatShare(composition.hitRate, 1)}</strong></div> : null}
                    {threadCost != null && model ? <div className="context-rate"><span>{threadCost.partial ? "Partial est. cost" : "Est. cost"}</span><strong title={`Estimated from reported usage at ${humanizeModelLabel(model.modelId, model.displayLabel)} rates${threadCost.partial ? "; unpriced tokens are excluded" : ""}`}>{formatCost(threadCost.amount, threadCost.currency)}</strong></div> : null}
                  </div> : null}
                  {todayModels.length ? <div className="context-group">
                    <div className="context-pop-head"><span>Today</span></div>
                    <div className="context-today">
                      {todayModels.map((item) => (
                        <div key={item.id} className="context-today-model">
                          <span className="context-today-name">{item.label}</span>
                          <span className="context-today-meta">{item.approx}{formatTokens(item.tokens)} · {formatShare(item.share, 1)}</span>
                          <span className="context-today-bar" data-slot={item.slot} aria-hidden="true"><span style={{ width: `${Math.min(100, item.share * 100)}%` }} /></span>
                        </div>
                      ))}
                    </div>
                  </div> : null}
                  {contextLevel ? <span className={`context-pressure ${contextLevel}`}><TriangleAlert size={12} aria-hidden="true" />{contextLevel === "blocked" ? "Context limit reached. Compact, or hand off to a new thread with a brief of this one." : "Context is getting full. Older turns may be compacted, or hand off to a new thread."}</span> : null}
                  {thread ? <div className="context-actions">
                    <button type="button" className="ghost-btn small context-inspect" title="Inspect context window, prompt cache, and heavy tool outputs" onClick={() => { setContextOpen(false); void s.openContextXRay(); }}>Inspect</button>
                    {!s.preview ? <button type="button" className="ghost-btn small context-compact" disabled={thread.status === "running"} title={thread.status === "running" ? "Compact when the turn finishes" : "Compact this thread's context now"} onClick={() => { setContextOpen(false); void s.compactThread(); }}>Compact now</button> : null}
                    {contextLevel ? <button type="button" className="ghost-btn small context-handoff" title="Start a new thread from a brief of this one" onClick={() => { setContextOpen(false); void openHandoff(); }}><HandoffGlyph size={12} />Hand off</button> : null}
                  </div> : null}
                </div>
              </div>
            ) : null}
            {workspace ? <button
              type="button"
              className={`icon-btn arena-trigger-btn${s.arenaRunning ? " active" : ""}`}
              aria-label="Race models in worktrees"
              data-tooltip-side="top"
              data-tooltip="Race 2–3 models in isolated worktrees (/race)"
              onClick={() => s.openArena()}
            ><Swords size={15} aria-hidden="true" /></button> : null}
            {workspace || enhancing ? <button
              type="button"
              className={`icon-btn enhance-btn${enhancing ? " live" : ""}`}
              aria-label={enhancing ? "Stop enhancing" : "Enhance prompt"}
              disabled={!enhancing && !canEnhance}
              data-tooltip-side="top"
              data-tooltip={enhancing ? "Stop enhancing  Esc" : `Enhance prompt — rewrite this draft in detail  ${shortcutText("enhance")}`}
              onClick={() => (enhancing ? cancelEnhance() : void enhanceDraft())}
            ><EnhanceGlyph size={16} /></button> : null}
            {running ? <>{busySend && !empty ? <button className="send" disabled={busy || s.offline || enhancing} aria-label={sendTitle} title={sendTitle} onClick={() => void submit({ disposition })}><SendGlyph size={16} /></button> : null}<button className="send stop" aria-label="Stop" title="Stop  Esc" disabled={thread?.cancelRequested} onClick={() => void s.stopTurn()}><StopGlyph size={16} /></button></>
              : <button className={`send${settling && !empty && !s.offline ? " settling" : ""}`} disabled={empty || locked || s.offline || enhancing} aria-label="Send" title={enhancing ? "Wait for the prompt to be written" : sendTitle} onClick={() => void submit()}><SendGlyph size={16} /></button>}
            </div>
          </div>
        </div>
        <span className="beam-ring" aria-hidden="true" />
      </div>
      {below}
    </div>
  );
}

/** Stable content above the composer keeps transcript stream updates outside this memo. */
export const Composer = memo(ComposerView);
