import { useEffect, useRef } from "react";
import { FolderGit2, GitBranch, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useModalDialog } from "../lib/dialogFocus";
import { cancelHandoffDraft, closeHandoff, draftHandoffBrief, startHandoff, updateHandoff, usePromptCraft, type HandoffLocation } from "../lib/handoff";
import { isMacPlatform } from "../lib/format";
import { useRetained } from "../lib/presence";
import { activeWorkspace, useAppStore } from "../lib/store";
import type { HandoffSource } from "../lib/types";
import { HandoffGlyph } from "./Glyph";
import { Orb } from "./Orb";

/**
 * Hand off: start a new thread from a brief of this one. The user says what
 * the new thread should do (or leaves it to carry on), the model writes the
 * brief from this thread, and the user reads and edits it before it starts.
 * The new thread sees only the brief, so what the brief leaves out is gone.
 */
export function HandoffDialog() {
  const live = usePromptCraft((craft) => (craft.handoff && !craft.handoff.headless ? craft.handoff : null));
  // Drawn from the last state while the dialog animates out.
  const handoff = useRetained(live);
  const open = Boolean(live);
  const node = useRef<HTMLDialogElement>(null);
  const focusField = useRef<HTMLInputElement>(null);
  const briefField = useRef<HTMLTextAreaElement>(null);
  const s = useAppStore(useShallow((state) => ({ git: state.git, workspaces: state.workspaces, selectedWorkspaceId: state.selectedWorkspaceId, threads: state.threads, selectedSessionId: state.selectedSessionId, preview: state.preview })));
  const repository = Boolean(activeWorkspace(s)) && s.git?.repository !== false;

  useModalDialog(open, node);

  // A brief already written (the agent's suggestion) is ready to read; otherwise the focus comes first.
  const seeded = Boolean(handoff?.brief);
  useEffect(() => {
    if (!open) return;
    (seeded ? briefField : focusField).current?.focus();
    // Only on open: a brief arriving later must not take focus from what the user is doing.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- seeded is read at open time only
  }, [open]);

  const drafting = handoff?.phase === "drafting";
  const starting = handoff?.phase === "starting";
  const busy = drafting || starting;
  const hasBrief = Boolean(handoff?.brief.trim());
  const draftedOnce = useRef(false);
  if (handoff?.drafted) draftedOnce.current = true;
  // Arriving drafts land with their text selected at the top, so they read from the start.
  useEffect(() => {
    if (handoff?.drafted && handoff.phase === "idle" && briefField.current) briefField.current.scrollTop = 0;
  }, [handoff?.drafted, handoff?.phase]);

  if (!handoff) return null;
  const cancel = () => {
    if (starting) return;
    if (drafting) cancelHandoffDraft();
    closeHandoff();
  };
  const start = () => { if (hasBrief && !busy) void startHandoff(); };
  const mac = isMacPlatform();
  const startKeys = mac ? "⌘↵" : "Ctrl+Enter";
  const setLocation = (location: HandoffLocation) => updateHandoff({ location });
  const status = drafting ? "Writing the brief from this thread…"
    : starting ? "Starting the new thread…"
    : handoff.drafted && handoff.suggestionId ? "Written by the agent. The new thread sees only this brief."
    : handoff.drafted ? "Written from this thread. The new thread sees only this brief, so edit freely."
    : hasBrief ? "The new thread sees only this brief."
    : "Say what the new thread should do (or leave it empty to carry on), then write the brief — or write it yourself.";

  return <dialog ref={node} className="modal handoff-dialog" aria-labelledby="handoff-title" aria-describedby="handoff-status" aria-hidden={!open} aria-busy={busy || undefined}
    onCancel={(event) => { event.preventDefault(); cancel(); }}
    onClose={cancel}
    onClick={(event) => { if (event.target === event.currentTarget && !busy && !hasBrief) cancel(); }}
    onKeyDown={(event) => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); start(); }
    }}>
    <form className="handoff-form" onSubmit={(event) => { event.preventDefault(); start(); }}>
      <header className="handoff-head">
        <span className="handoff-mark" aria-hidden="true"><HandoffGlyph size={16} /></span>
        <div className="handoff-heading">
          <h2 id="handoff-title">Hand off to a new thread</h2>
          <p className="handoff-source" title={handoff.sourceTitle}>From {handoff.sourceTitle}</p>
        </div>
        <button type="button" className="icon-btn" aria-label="Close" disabled={starting} onClick={cancel}><X size={16} /></button>
      </header>

      <div className="handoff-body">
        <div className="handoff-focus-row">
          <input
            ref={focusField}
            className="handoff-field"
            aria-label="What should the new thread do?"
            placeholder="What should the new thread do?"
            value={handoff.focus}
            maxLength={2000}
            disabled={busy}
            spellCheck
            onChange={(event) => updateHandoff({ focus: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void draftHandoffBrief();
              }
            }}
          />
          {drafting
            ? <button type="button" className="ghost-btn small handoff-draft" onClick={cancelHandoffDraft}>Stop</button>
            : <button type="button" className="secondary small handoff-draft" disabled={starting} onClick={() => void draftHandoffBrief()}>{draftedOnce.current || hasBrief ? "Rewrite brief" : "Write brief"}</button>}
        </div>

        <label className="handoff-label" htmlFor="handoff-name">Thread name</label>
        <input
          id="handoff-name"
          className="handoff-field handoff-name"
          placeholder={drafting ? "Naming…" : "Named from the brief"}
          value={handoff.title}
          maxLength={80}
          disabled={busy}
          onChange={(event) => updateHandoff({ title: event.target.value })}
        />

        <label className="handoff-label" htmlFor="handoff-brief">Brief</label>
        <div className={`handoff-brief-wrap${drafting ? " drafting" : ""}`}>
          <textarea
            id="handoff-brief"
            ref={briefField}
            className="handoff-field handoff-brief"
            placeholder="The brief appears here. It is the new thread's first message."
            value={handoff.brief}
            maxLength={12_000}
            readOnly={busy}
            spellCheck
            onChange={(event) => updateHandoff({ brief: event.target.value })}
          />
          {drafting ? <span className="handoff-drafting" aria-hidden="true"><Orb state="shaping" size={20} /></span> : null}
        </div>
        <p id="handoff-status" className="handoff-status" role="status">{status}</p>
        {handoff.error ? <p className="handoff-error" role="alert">{handoff.error}</p> : null}
      </div>

      <footer className="handoff-foot">
        <div className="segmented handoff-where" role="radiogroup" aria-label="Where the new thread works">
          <button type="button" role="radio" className={handoff.location === "local" ? "active" : undefined} aria-checked={handoff.location === "local"} disabled={busy} onClick={() => setLocation("local")}><FolderGit2 size={13} aria-hidden="true" />Local</button>
          <button type="button" role="radio" className={handoff.location === "worktree" ? "active" : undefined} aria-checked={handoff.location === "worktree"} disabled={busy || !repository} title={repository ? "Its own copy of the workspace on a new branch" : "Needs a Git repository"} onClick={() => setLocation("worktree")}><GitBranch size={13} aria-hidden="true" />Worktree</button>
        </div>
        <span className="grow" />
        <button type="button" className="secondary" disabled={starting} onClick={cancel}>Cancel</button>
        <button type="submit" className="primary handoff-start" disabled={!hasBrief || busy} title={hasBrief ? `Start the thread  ${startKeys}` : "Write or edit a brief first"}>
          {starting ? "Starting…" : "Start thread"}
          {!starting ? <kbd aria-hidden="true">{startKeys}</kbd> : null}
        </button>
      </footer>
    </form>
  </dialog>;
}

/** The header link from a handed-off thread back to the thread it came from. */
export function HandoffSourceChip({ source }: { source: HandoffSource }) {
  const present = useAppStore((state) => state.threads.some((thread) => thread.sessionId === source.sessionId));
  const label = <><HandoffGlyph size={11} aria-hidden="true" />From {source.title}</>;
  if (!present) return <span className="fork-chip handoff-chip" title={`Handed off from ${source.title}, which is no longer here`}>{label}</span>;
  return (
    <button type="button" className="fork-chip handoff-chip" title={`Handed off from ${source.title}. Open it`} onClick={() => void useAppStore.getState().selectThread(source.sessionId)}>
      {label}
    </button>
  );
}
