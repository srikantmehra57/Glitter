import { useState } from "react";
import { ArrowUpRight, X } from "lucide-react";
import { useAppStore } from "../lib/store";

/**
 * D4.19's suggested next prompt: after a turn completes, one dismissible
 * chip offers the natural follow-up. Clicking it fills the draft (never
 * sends); dismissing hides it for that turn. Deterministic — derived from
 * the finished turn, so it costs no extra model call.
 */
export function NextPromptChip({ turnId, prompt }: { turnId: string; prompt: string }) {
  const [dismissedTurn, setDismissedTurn] = useState<string | null>(null);
  if (dismissedTurn === turnId || !prompt.trim()) return null;
  const fill = () => {
    useAppStore.getState().setComposer(prompt);
    document.getElementById("prompt")?.focus();
  };
  return (
    <div className="next-prompt" role="group" aria-label="Suggested next prompt">
      <span className="next-prompt-label">Next</span>
      <button type="button" className="suggestion" title={prompt} onClick={fill}>
        <ArrowUpRight size={13} className="suggestion-icon" aria-hidden="true" />
        <span className="suggestion-title">{prompt}</span>
      </button>
      <button type="button" className="ghost-btn small" aria-label="Dismiss suggested next prompt" onClick={() => setDismissedTurn(turnId)}>
        <X size={11} aria-hidden="true" />
      </button>
    </div>
  );
}

/** The follow-up a finished turn most likely wants next, or "" when none applies. */
export function nextPromptFor(turn: { lastOutcome?: string; lastUserText?: string; lastReplyText?: string } | undefined): string {
  if (!turn || turn.lastOutcome !== "completed") return "";
  const text = `${turn.lastUserText ?? ""} ${turn.lastReplyText ?? ""}`.trim();
  if (!text) return "Continue";
  if (/\btest(s|ing)?\b/i.test(text)) return "Run the tests and fix anything that fails.";
  if (/\b(commit|committed)\b/i.test(text)) return "Show me the diff and check nothing unintended is included.";
  if (/\b(bug|broken|error|fail)/i.test(text)) return "Reproduce it, find the root cause, and fix it.";
  return "Continue with the next step.";
}
