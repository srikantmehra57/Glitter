import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type WheelEvent } from "react";
import { ArrowLeft, ArrowRight, LoaderCircle, RotateCcw, X } from "lucide-react";
import { BrowserGlyph } from "./Glyph";
import { useShallow } from "zustand/react/shallow";
import { bridge } from "../lib/bridge";
import { browserPoint, normalizeBrowserAddress } from "../lib/browser";
import { describeError } from "../lib/errors";
import { isTauri } from "../lib/format";
import { usePresence } from "../lib/presence";
import { activeWorkspace, currentThread, useAppStore } from "../lib/store";

const SPECIAL_KEYS = new Set(["Enter", "Backspace", "Delete", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", "Escape"]);

/** The same Chromium page the agent controls, rendered as pixels beside the thread. */
export function BrowserPane() {
  const open = useAppStore((state) => state.browserOpen);
  const workspace = useAppStore(activeWorkspace);
  const sessionId = useAppStore((state) => state.selectedSessionId);
  // A thread's page is reachable only after its session is bound natively.
  const viewReady = useAppStore((state) => !state.selectedSessionId || currentThread(state)?.opened === true);
  const preview = useAppStore((state) => state.preview);
  const { state, frame, busy, error, openBrowser, controlBrowser, closeBrowser } = useAppStore(useShallow((store) => ({
    state: store.browserState,
    frame: store.browserFrame,
    busy: store.browserBusy,
    error: store.browserError,
    openBrowser: store.openBrowser,
    controlBrowser: store.controlBrowser,
    closeBrowser: store.closeBrowser,
  })));
  const pane = usePresence(open);
  const viewportRef = useRef<HTMLDivElement>(null);
  const keyboardRef = useRef<HTMLTextAreaElement>(null);
  const [address, setAddress] = useState("");
  const [addressError, setAddressError] = useState("");
  const [addressFocused, setAddressFocused] = useState(false);
  const root = workspace?.path ?? "";
  const grantId = workspace?.grantId ?? null;
  const ready = state?.status === "ready";
  const fixedViewport = state?.fixedViewport === true;
  const blocked = !isTauri() || preview
    ? "Browser control needs the desktop app with a real workspace."
    : !grantId ? "Open a workspace to use Browser." : null;

  useEffect(() => {
    if (!addressFocused) setAddress(state?.url && state.url !== "about:blank" ? state.url : "");
  }, [state?.url, addressFocused]);

  useEffect(() => {
    if (!open || blocked || !grantId || !root || !viewReady) return;
    // Check the thread's page and Chromium availability without launching.
    void controlBrowser({ action: "state" });
  }, [open, blocked, grantId, root, sessionId, viewReady, controlBrowser]);

  useEffect(() => {
    if (!open || blocked || !grantId || !viewReady || !ready) return;
    void controlBrowser({ action: "setStreaming", stream: true });
    return () => {
      // Cleanup uses the captured grant and session: a switch must stop the old
      // page's stream, not accidentally subscribe the newly selected view.
      void bridge("browserControl", { action: "setStreaming", stream: false, grantId, ...(sessionId ? { sessionId } : {}) }).catch(() => {});
    };
  }, [open, blocked, grantId, root, sessionId, viewReady, ready, controlBrowser]);

  useEffect(() => {
    if (!open || !ready || fixedViewport || !viewportRef.current) return;
    const node = viewportRef.current;
    let timer = 0;
    const resize = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const rect = node.getBoundingClientRect();
        if (!(rect.width > 0 && rect.height > 0)) return;
        void controlBrowser({ action: "resize", width: Math.min(2560, Math.max(320, Math.floor(rect.width))), height: Math.min(1600, Math.max(240, Math.floor(rect.height))) });
      }, 160);
    };
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : null;
    observer?.observe(node);
    resize();
    return () => { observer?.disconnect(); window.clearTimeout(timer); };
  }, [open, ready, fixedViewport, root, sessionId, controlBrowser]);

  if (!pane.mounted) return null;
  const go = (event: FormEvent) => {
    event.preventDefault();
    try {
      const url = normalizeBrowserAddress(address);
      setAddressError("");
      void openBrowser(url);
    } catch (cause) {
      setAddressError(describeError("Enter a valid address", cause));
    }
  };
  const point = (event: MouseEvent<HTMLDivElement> | WheelEvent<HTMLDivElement>) => state
    ? browserPoint(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect(), state.viewport)
    : null;
  const click = (event: MouseEvent<HTMLDivElement>) => {
    if (!ready) return;
    keyboardRef.current?.focus({ preventScroll: true });
    const at = point(event);
    if (at) void controlBrowser({ action: "click", x: at.x, y: at.y });
  };
  const wheel = (event: WheelEvent<HTMLDivElement>) => {
    if (!ready) return;
    const at = point(event);
    if (!at) return;
    event.preventDefault();
    void controlBrowser({ action: "scroll", x: at.x, y: at.y, deltaX: Math.round(event.deltaX / at.scale), deltaY: Math.round(event.deltaY / at.scale) });
  };
  const key = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!ready || event.metaKey || event.ctrlKey || event.altKey || event.key === "Tab" || !SPECIAL_KEYS.has(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    void controlBrowser({ action: "key", key: event.key });
  };

  return <aside className={`browser-pane${pane.closing ? " closing" : ""}`} aria-label="Browser" aria-hidden={pane.closing || undefined} inert={pane.closing}>
    <header className="terminal-head browser-head">
      <BrowserGlyph size={14} />
      <span className="terminal-title">Browser</span>
      <span className="terminal-folder" title={state?.url || root}>{state?.title || (root ? workspace?.name : "Browser")}</span>
      {busy ? <LoaderCircle size={13} className="spin" aria-label="Browser is working" /> : null}
      <button type="button" className="icon-btn small" aria-label="Close browser" data-tooltip-align="end" data-tooltip="Close browser" onClick={() => void closeBrowser()}><X size={14} /></button>
    </header>
    <div className="browser-nav">
      <button type="button" className="icon-btn small" aria-label="Go back" data-tooltip="Back" disabled={!ready || busy} onClick={() => void controlBrowser({ action: "back" })}><ArrowLeft size={14} /></button>
      <button type="button" className="icon-btn small" aria-label="Go forward" data-tooltip="Forward" disabled={!ready || busy} onClick={() => void controlBrowser({ action: "forward" })}><ArrowRight size={14} /></button>
      <button type="button" className="icon-btn small" aria-label="Reload page" data-tooltip="Reload" disabled={!ready || busy} onClick={() => void controlBrowser({ action: "reload" })}><RotateCcw size={13} /></button>
      <form className="browser-address" onSubmit={go}>
        <input
          aria-label="Browser address"
          value={address}
          placeholder="http://localhost:3000"
          spellCheck={false}
          disabled={Boolean(blocked) || busy}
          onFocus={() => setAddressFocused(true)}
          onBlur={() => setAddressFocused(false)}
          onChange={(event) => { setAddress(event.target.value); setAddressError(""); }}
        />
        <button type="submit" className="ghost-btn small" disabled={Boolean(blocked) || busy || !address.trim()}>Go</button>
      </form>
    </div>
    {blocked || addressError || error ? <div className="browser-notice" role="status">
      <span>{blocked ?? (addressError || error)}</span>
      {!blocked && error ? <button type="button" className="ghost-btn small" onClick={() => void openBrowser()}>Retry</button> : null}
    </div> : null}
    {blocked ? <div className="browser-empty"><BrowserGlyph size={22} /><p>{blocked}</p></div> : (
      <div ref={viewportRef} className={`browser-viewport${ready ? " ready" : ""}`} onClick={click} onWheel={wheel}>
        {frame && ready ? <img src={`data:${frame.mediaType};base64,${frame.data}`} alt={state.title ? `Current browser page: ${state.title}` : "Current browser page"} draggable={false} /> : (
          <div className="browser-empty">
            {busy ? <LoaderCircle size={22} className="spin" aria-hidden="true" /> : <BrowserGlyph size={22} />}
            <strong>{state?.status === "closed" ? "Browser is closed" : busy ? "Starting Chromium…" : sessionId ? "Open a page in this thread" : "Open a page in this workspace"}</strong>
            <p>Enter a local server or web address above. This fresh browser is separate from your normal browser profile.</p>
            {state?.status === "closed" ? <button type="button" className="secondary" onClick={() => void openBrowser()}>Open Browser</button> : null}
          </div>
        )}
        <textarea
          ref={keyboardRef}
          className="browser-keyboard"
          aria-label="Type into this thread's browser"
          value=""
          disabled={!ready}
          onKeyDown={key}
          onChange={(event) => {
            const text = event.target.value;
            if (text) void controlBrowser({ action: "type", text });
          }}
        />
      </div>
    )}
    {!blocked ? <p className="browser-privacy">Click the page to type or scroll. Agent inspection shares page content and screenshots with the selected model provider.</p> : null}
  </aside>;
}
