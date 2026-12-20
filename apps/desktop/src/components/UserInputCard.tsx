import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useAppStore } from "../lib/store";
import type { UserInputAnswer, UserInputRequest, UserInputResponse } from "../lib/types";

type UserInputQuestion = UserInputRequest["questions"][number];

type AnswerDraft = { text?: string; labels?: string[]; freeText?: boolean };

/**
 * Waiting state contract: a question card takes focus when it appears and hands
 * it back to whatever had it when the request leaves. Focus that already lives
 * inside the card, or moved away on purpose, is left alone.
 */
export function useWaitingFocus(card: RefObject<HTMLElement | null>, requestId: string, closing: boolean) {
  const opener = useRef<HTMLElement | null>(null);
  const giveBack = (node: HTMLElement | null) => {
    const active = document.activeElement;
    const stranded = active === document.body || !active?.isConnected || (node && active instanceof HTMLElement && node.contains(active));
    if (stranded && opener.current?.isConnected) opener.current.focus();
    opener.current = null;
  };
  useEffect(() => {
    const node = card.current;
    if (!node) return;
    const prior = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!(prior && node.contains(prior))) {
      opener.current = prior;
      node.focus({ preventScroll: true });
    }
    return () => giveBack(node);
    // Each card mounts once per request id (the parent keys them); the exit is
    // driven by the `closing` flag below. `card` is the caller's stable ref.
  }, [requestId, card]);
  useEffect(() => { if (closing) giveBack(card.current); }, [closing, card]);
}

/** Esc inside a field belongs to the field: it must not bubble to the window handler that reads it as "stop the turn". */
export function keepFieldEscape(event: KeyboardEvent<HTMLElement>) {
  if (event.key === "Escape" && event.target !== event.currentTarget) {
    const target = event.target as HTMLElement;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target.isContentEditable) event.stopPropagation();
  }
}

function selectionHint(question: UserInputQuestion): string {
  if (!question.options.length) return "Type your answer";
  if (question.selection.mode !== "multiple") return "Select one answer";
  const min = question.selection.minSelections ?? 1;
  const max = question.selection.maxSelections ?? question.options.length;
  if (min === max) return `Select ${min} ${min === 1 ? "answer" : "answers"}`;
  if (max < question.options.length) return `Select ${min}–${max} answers`;
  return "Select all that apply";
}

export function UserInputCard({ request, disabled, closing = false }: { request: UserInputRequest; disabled: boolean; closing?: boolean; agentName?: string }) {
  const respond = useAppStore((state) => state.respondUserInput);
  const [drafts, setDrafts] = useState<Record<string, AnswerDraft>>({});
  // Several questions are asked one at a time: the card shows the current one,
  // and the last step sends every answer together.
  const [step, setStep] = useState(0);
  // Which way the reader last moved, so the next question slides in from that side.
  const [moved, setMoved] = useState<"next" | "back" | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [error, setError] = useState("");
  const card = useRef<HTMLElement>(null);
  const customField = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();
  const questions = request.questions;
  const count = questions.length;
  const index = Math.min(step, Math.max(0, count - 1));
  const last = index >= count - 1;
  const edit = (id: string, patch: AnswerDraft) => {
    setError("");
    setDrafts((current) => ({ ...current, [id]: { ...current[id], ...patch } }));
  };
  const send = (response: UserInputResponse) => {
    setError("");
    void respond(request.sessionId, request.userInputId, response);
  };
  useWaitingFocus(card, request.userInputId, closing);

  /** The answer to one question, or why it is not ready yet. */
  const answerFor = (question: UserInputQuestion): UserInputAnswer | string => {
    const draft = drafts[question.id] ?? {};
    const name = question.header || question.question;
    if (draft.freeText || !question.options.length) {
      if (!draft.text?.trim()) return `Enter an answer for ${name}.`;
      return { questionId: question.id, freeText: draft.text.trim() };
    }
    const labels = draft.labels ?? [];
    const multiple = question.selection.mode === "multiple";
    const min = multiple ? question.selection.minSelections ?? 1 : 1;
    const max = multiple ? question.selection.maxSelections ?? question.options.length : 1;
    if (labels.length < min || labels.length > max) return `Choose ${min === max ? min : `${min}–${max}`} option(s) for ${name}.`;
    return multiple ? { questionId: question.id, selectedLabels: labels } : { questionId: question.id, selectedLabel: labels[0] };
  };

  // Moving between questions keeps focus in the card, on the new question's first control.
  const focusQuestion = () => globalThis.requestAnimationFrame?.(() => card.current?.querySelector<HTMLElement>(".question input, .question textarea")?.focus({ preventScroll: true }));
  const focusCustom = () => globalThis.requestAnimationFrame?.(() => customField.current?.focus({ preventScroll: true }));
  const go = (next: number) => { setError(""); setMoved(next > index ? "next" : "back"); setStep(next); focusQuestion(); };

  const advance = () => {
    const answer = answerFor(questions[index]);
    if (typeof answer === "string") { setError(answer); return; }
    if (!last) { go(index + 1); return; }
    const answers: UserInputAnswer[] = [];
    for (let at = 0; at < count; at += 1) {
      const result = answerFor(questions[at]);
      if (typeof result === "string") { setStep(at); setError(result); return; }
      answers.push(result);
    }
    send({ action: "answer", answers });
  };

  const question = questions[index];
  const draft = question ? drafts[question.id] ?? {} : {};
  const hasOptions = Boolean(question?.options.length);
  const customActive = Boolean(question && (draft.freeText || !hasOptions));
  const multiple = question?.selection.mode === "multiple";

  const pickOption = (label: string, checked?: boolean) => {
    if (!question) return;
    if (multiple) {
      const current = draft.labels ?? [];
      const include = checked ?? !current.includes(label);
      const next = include ? (current.includes(label) ? current : [...current, label]) : current.filter((item) => item !== label);
      edit(question.id, { freeText: false, labels: next });
    } else {
      edit(question.id, { freeText: false, labels: [label] });
    }
  };

  const chooseCustom = () => {
    if (!question) return;
    edit(question.id, { freeText: true });
    focusCustom();
  };

  const onCardKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    keepFieldEscape(event);
    if (disabled || closing || collapsed || !question) return;
    const target = event.target as HTMLElement | null;
    const inTextField = target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && target.type !== "radio" && target.type !== "checkbox");
    if (inTextField) return;
    if (!event.metaKey && !event.ctrlKey && !event.altKey && /^[1-9]$/.test(event.key) && hasOptions) {
      const slot = Number(event.key) - 1;
      if (slot < question.options.length) {
        event.preventDefault();
        pickOption(question.options[slot].label);
      } else if (slot === question.options.length) {
        event.preventDefault();
        chooseCustom();
      }
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !(target instanceof HTMLButtonElement)) {
      event.preventDefault();
      advance();
    }
  };

  const promptText = question ? `${question.header ? `${question.header}: ` : ""}${question.question}` : "";

  return (
    <section
      ref={card}
      className={`question-card${collapsed ? " collapsed" : ""}${closing ? " closing" : ""}`}
      role="alertdialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={onCardKeyDown}
    >
      <header className="question-head">
        <span id={titleId} className="question-kicker">
          Question{count > 1 ? ` ${index + 1} of ${count}` : ""}
        </span>
        {collapsed && promptText ? <span className="question-collapsed-preview">{promptText}</span> : null}
        <button
          type="button"
          className="icon-btn small question-collapse"
          aria-label={collapsed ? "Expand question" : "Collapse question"}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
        >
          {collapsed ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
        </button>
      </header>
      {!collapsed ? (
        <fieldset disabled={disabled || closing} className="settings-fields question-form">
          {question ? (
            <fieldset className={`question${moved ? ` step-${moved}` : ""}`} key={question.id}>
              <legend>{question.header ? `${question.header}: ` : ""}{question.question}</legend>
              <p className="question-hint">{selectionHint(question)}</p>
              {hasOptions ? (
                <div className="question-options">
                  {question.options.map((option, optionIndex) => {
                    const selected = !customActive && (draft.labels?.includes(option.label) ?? false);
                    return (
                      <label className={`question-option${selected ? " selected" : ""}`} key={option.label}>
                        <input
                          type={multiple ? "checkbox" : "radio"}
                          name={`${request.userInputId}:${question.id}`}
                          checked={selected}
                          onChange={(event) => pickOption(option.label, event.target.checked)}
                        />
                        <span className="question-option-copy">
                          <strong>{option.label}</strong>
                          {option.description ? <small>{option.description}</small> : null}
                          {option.preview ? <pre>{option.preview.content}</pre> : null}
                        </span>
                        {optionIndex < 9 ? <kbd className="question-key" aria-hidden="true">{optionIndex + 1}</kbd> : null}
                      </label>
                    );
                  })}
                  <label className={`question-option question-option-custom${customActive ? " selected" : ""}`}>
                    <input
                      type={multiple ? "checkbox" : "radio"}
                      name={`${request.userInputId}:${question.id}`}
                      checked={customActive}
                      onChange={(event) => {
                        if (event.target.checked) chooseCustom();
                        else edit(question.id, { freeText: false });
                      }}
                    />
                    <span className="question-option-copy">
                      <strong>Type your own answer…</strong>
                      {customActive ? (
                        <textarea
                          ref={customField}
                          className="question-custom-input"
                          aria-label={`Answer: ${question.question}`}
                          placeholder="Type your own answer…"
                          rows={2}
                          maxLength={500}
                          value={draft.text ?? ""}
                          onChange={(event) => edit(question.id, { freeText: true, text: event.target.value })}
                          onKeyDown={(event) => {
                            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                              event.preventDefault();
                              advance();
                            }
                          }}
                        />
                      ) : null}
                    </span>
                    {question.options.length < 9 ? <kbd className="question-key" aria-hidden="true">{question.options.length + 1}</kbd> : null}
                  </label>
                </div>
              ) : (
                <textarea
                  ref={customField}
                  className="question-custom-input standalone"
                  aria-label={`Answer: ${question.question}`}
                  placeholder="Type your own answer…"
                  rows={2}
                  maxLength={500}
                  value={draft.text ?? ""}
                  onChange={(event) => edit(question.id, { text: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                      event.preventDefault();
                      advance();
                    }
                  }}
                />
              )}
            </fieldset>
          ) : null}
          {error ? <p className="question-error" role="alert">{error}</p> : null}
          <footer className="question-footer">
            <button type="button" className="text-btn question-dismiss" onClick={() => send({ action: "cancel" })}>Dismiss</button>
            <span className="grow" />
            <div className="question-actions">
              {index > 0 ? <button type="button" className="secondary" onClick={() => go(index - 1)}>Back</button> : null}
              <button type="button" className="primary question-submit" onClick={advance}>{last ? "Submit" : "Next"}</button>
            </div>
          </footer>
        </fieldset>
      ) : null}
    </section>
  );
}
