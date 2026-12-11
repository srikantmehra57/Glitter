import { useEffect, useLayoutEffect, useRef } from "react";
import { ShieldAlert, MessageCircleQuestion, X } from "lucide-react";
import { useAppStore } from "../lib/store";
import { PaneSessionContext } from "../lib/paneScope";
import { AgentTimeline } from "./AgentTimeline";

/** Within this many pixels of the end, the pane keeps following new output. */
const FOLLOW_SLACK = 48;

/**
 * Split view's other pane (D4.18). It shows a second thread live beside the
 * focused one. Its transcript is inert, so nothing in it can act on a thread
 * that is not focused: a click anywhere moves focus here, which makes this
 * thread the selected one, with its own composer, approvals and dock. Wheel
 * scrolling works without taking focus.
 */
export function SplitPane({ split, closing = false }: { split: { sessionId: string; side: "left" | "right" }; closing?: boolean }) {
  const thread = useAppStore((state) => state.threads.find((item) => item.sessionId === split.sessionId));
  const draft = useAppStore((state) => state.drafts[`thread:${split.sessionId}`]?.text ?? "");
  const focusSplit = useAppStore((state) => state.focusSplit);
  const closeSplit = useAppStore((state) => state.closeSplit);
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);

  // Open at the newest message; afterwards follow output only while the reader
  // is already at the end, so scrolling back to read is never pulled away.
  useLayoutEffect(() => {
    following.current = true;
    const node = scroller.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [split.sessionId]);
  useEffect(() => {
    const node = scroller.current;
    if (node && following.current) node.scrollTop = node.scrollHeight;
  }, [thread?.items]);

  if (!thread) return null;
  const focus = () => {
    void focusSplit().then(() => useAppStore.setState((state) => ({ composerFocus: state.composerFocus + 1 })));
  };
  const approval = Boolean(thread.pendingApproval);
  const question = Boolean(thread.userInputs?.length);
  const waiting = approval ? "Needs approval" : question ? "Needs your answer" : null;
  return (
    <section
      className={`split-pane ${split.side}${closing ? " closing" : ""}`}
      aria-label={`${thread.title}, other pane`}
      inert={closing}
      onPointerDown={(event) => {
        // The close button closes; everything else focuses this pane.
        if ((event.target as HTMLElement).closest(".split-close")) return;
        if (event.button === 0) focus();
      }}
    >
      <header className="split-head">
        <h2 className="split-title" title={thread.title}>{thread.title}</h2>
        {waiting ? (
          <span className="split-waiting">
            {approval ? <ShieldAlert size={12} aria-hidden="true" /> : <MessageCircleQuestion size={12} aria-hidden="true" />}
            {waiting}
          </span>
        ) : thread.status === "running" ? <span className="live-pill"><i aria-hidden="true" />Running</span> : null}
        <span className="grow" />
        <button type="button" className="icon-btn small split-close" aria-label="Close split view" data-tooltip="Close split view" data-tooltip-align="end" onClick={closeSplit}><X size={13} /></button>
      </header>
      <div
        className="conversation split-conversation"
        ref={scroller}
        onScroll={(event) => {
          const node = event.currentTarget;
          following.current = node.scrollHeight - node.scrollTop - node.clientHeight <= FOLLOW_SLACK;
        }}
      >
        <div className="conversation-inner" inert>
          <PaneSessionContext.Provider value={thread.sessionId}>
            <AgentTimeline thread={thread} />
          </PaneSessionContext.Provider>
        </div>
      </div>
      {/* Stands where this thread's composer will be once it is focused. */}
      <button type="button" className="split-composer" onClick={(event) => { if (event.detail === 0) focus(); }} aria-label={`Focus ${thread.title} to reply`}>
        <span className={draft ? "split-draft" : "split-placeholder"}>{waiting ? `${waiting} — click to answer` : draft || "Click to reply in this thread"}</span>
      </button>
    </section>
  );
}
