import { memo, useState } from "react";
import { Check, ChevronRight, Pencil, X } from "lucide-react";
import { openHandoff, setSuggestionState, startSuggestion, usePromptCraft } from "../lib/handoff";
import { useAppStore } from "../lib/store";
import type { ThreadSuggestion } from "../lib/promptCraft";
import { Collapse } from "./Presence";
import { HandoffGlyph } from "./Glyph";
import { Markdown } from "./Markdown";

/**
 * A separate task the agent offered as a new thread (`suggest_thread`). The
 * card shows the title, why it is separate, and the brief the new thread
 * would start with. Start begins it as written; Edit opens the Hand off dialog
 * with the brief, to change it or run it in a worktree; Dismiss folds the card
 * to a line. What the user chose is kept with the thread.
 */
function ThreadSuggestionCardView({ suggestion }: { suggestion: ThreadSuggestion }) {
  // The transcript on screen is the selected thread's, as for the other cards in a run.
  const sessionId = useAppStore((s) => s.selectedSessionId) ?? "";
  const state = useAppStore((s) => s.threads.find((thread) => thread.sessionId === sessionId)?.suggestionStates?.[suggestion.itemId]);
  const startedTitle = useAppStore((s) => (state?.state === "started" ? s.threads.find((thread) => thread.sessionId === state.sessionId)?.title : undefined));
  const startedExists = useAppStore((s) => (state?.state === "started" ? s.threads.some((thread) => thread.sessionId === state.sessionId && !thread.archived) : false));
  const selectThread = useAppStore((s) => s.selectThread);
  const starting = usePromptCraft((craft) => craft.handoff?.suggestionId === suggestion.itemId && craft.handoff.phase === "starting");
  const busy = usePromptCraft((craft) => Boolean(craft.handoff && craft.handoff.phase !== "idle"));
  const [open, setOpen] = useState(false);

  if (state?.state === "dismissed") {
    return (
      <div className="suggestion-line" role="note">
        <HandoffGlyph size={12} aria-hidden="true" />
        <span className="suggestion-line-text">Suggested thread dismissed: <span>{suggestion.title}</span></span>
        <button type="button" className="text-btn" onClick={() => setSuggestionState(sessionId, suggestion.itemId, null)}>Show</button>
      </div>
    );
  }

  const started = state?.state === "started";
  return (
    <section className={`suggestion-card${started ? " started" : ""}`} aria-label={`Suggested thread: ${suggestion.title}`}>
      <div className="suggestion-head">
        <span className="suggestion-kicker">{started ? <><Check size={11} strokeWidth={2.6} aria-hidden="true" />Started thread</> : <><HandoffGlyph size={12} aria-hidden="true" />Suggested thread</>}</span>
        <h3 className="suggestion-title">{suggestion.title}</h3>
        {suggestion.reason ? <p className="suggestion-reason">{suggestion.reason}</p> : null}
      </div>
      <Collapse open={open}>{() => <div className="suggestion-brief"><Markdown>{suggestion.brief}</Markdown></div>}</Collapse>
      <div className="suggestion-foot">
        <button type="button" className="suggestion-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronRight size={12} className="suggestion-chevron" aria-hidden="true" />
          {open ? "Hide brief" : "Show brief"}
        </button>
        <span className="grow" />
        {started ? (
          startedExists
            ? <button type="button" className="ghost-btn small" onClick={() => void selectThread(state.sessionId)} title={startedTitle}>Open thread</button>
            : <span className="suggestion-gone">The thread it started is no longer here</span>
        ) : <>
          <button type="button" className="ghost-btn small" aria-label={`Dismiss ${suggestion.title}`} disabled={starting} onClick={() => setSuggestionState(sessionId, suggestion.itemId, { state: "dismissed" })}><X size={12} aria-hidden="true" />Dismiss</button>
          <button type="button" className="ghost-btn small" disabled={busy} title="Change the brief or run it in a worktree first" onClick={() => void openHandoff({ sessionId, seed: { title: suggestion.title, brief: suggestion.brief, suggestionId: suggestion.itemId } })}><Pencil size={12} aria-hidden="true" />Edit</button>
          <button type="button" className="primary small suggestion-start" disabled={busy} onClick={() => void startSuggestion(sessionId, suggestion)}>{starting ? "Starting…" : "Start thread"}</button>
        </>}
      </div>
    </section>
  );
}

export const ThreadSuggestionCard = memo(ThreadSuggestionCardView);
