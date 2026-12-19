import { useRef, useState } from "react";
import { Layers, Pin, RefreshCw, TriangleAlert, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { closeDialog, useModalDialog } from "../lib/dialogFocus";
import { formatShare, formatTokens, humanizeModelLabel, humanizeToolName } from "../lib/format";
import { motionReduced, useRetained } from "../lib/presence";
import { currentThread, useAppStore } from "../lib/store";
import type { ContextCacheStatus, ContextMessageEntry } from "../lib/types";

const CACHE_LABELS: Record<ContextCacheStatus, string> = {
  warm: "Warm",
  cold: "Cold",
  shifted: "Prefix shifted",
  unknown: "No calls yet",
};

function messageRoleLabel(entry: ContextMessageEntry): string {
  if (entry.isCompactionSummary) return "Summary";
  if (entry.role === "user") return "You";
  if (entry.role === "assistant") return "Assistant";
  return "Tools";
}

/**
 * Context X-Ray: exact token breakdown of the next request, prompt-cache
 * prefix diagnostics, and non-destructive surgical eviction of heavy tool
 * outputs without modifying the saved transcript.
 */
export function ContextXRayDialog() {
  const s = useAppStore(useShallow((state) => ({
    open: state.contextXRayOpen,
    data: state.contextXRay,
    loading: state.contextXRayLoading,
    error: state.contextXRayError,
    preview: state.preview,
    models: state.models,
    threads: state.threads,
    selectedSessionId: state.selectedSessionId,
    closeContextXRay: state.closeContextXRay,
    refreshContextXRay: state.refreshContextXRay,
    setContextEvictions: state.setContextEvictions,
    setContextPins: state.setContextPins,
    compactSpan: state.compactSpan,
    compactThread: state.compactThread,
  })));
  const thread = currentThread(s);
  const shown = useRetained(s.open ? { sessionId: thread?.sessionId ?? s.data?.sessionId ?? "", title: thread?.title ?? "Context X-Ray" } : null);
  const inspection = useRetained(s.open ? s.data : null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [spanSelection, setSpanSelection] = useState<{ key: string; start?: number; end?: number }>({ key: "" });

  useModalDialog(s.open, dialog);
  if (!shown) return null;

  const dismiss = () => {
    if (dialog.current && motionReduced()) closeDialog(dialog.current);
    s.closeContextXRay();
  };

  const running = thread?.status === "running";
  const currentEvicted = inspection ? inspection.heavyItems.filter((item) => item.evicted).map((item) => item.callId) : [];
  const currentPinned = inspection ? inspection.pinnedItems.map((item) => item.id) : [];
  const recoverableIds = inspection ? inspection.heavyItems.filter((item) => item.recoverable && !item.evicted && !item.pinned).map((item) => item.callId) : [];
  const modelEntry = inspection?.modelId ? s.models.find((item) => item.modelId === inspection.modelId) : undefined;
  const modelLabel = inspection?.modelId ? humanizeModelLabel(inspection.modelId, modelEntry?.displayLabel) : "No model selected";
  const effectiveWindow = inspection ? (inspection.windowTokens ?? (inspection.inputBudget + inspection.outputReserve)) : 0;

  const spanCandidates = inspection && inspection.messages.length >= 2 ? inspection.messages.slice(0, -1) : [];
  const totalRawMessages = inspection?.messages.length ? (inspection.messages[inspection.messages.length - 1].endIndex + 1) : 0;
  const spanKey = `${inspection?.sessionId ?? ""}:${inspection?.messages.length ?? 0}:${totalRawMessages}`;
  const defaultStart = spanCandidates[0]?.index ?? 0;
  const defaultEnd = spanCandidates[spanCandidates.length - 1]?.endIndex ?? 0;
  const maxSpanEnd = spanCandidates[spanCandidates.length - 1]?.endIndex ?? 0;
  const startOptions = spanCandidates.filter((entry) => entry.index < maxSpanEnd);
  const pickedStart = spanSelection.key === spanKey && spanSelection.start !== undefined ? spanSelection.start : defaultStart;
  const effectiveStart = startOptions.some((entry) => entry.index === pickedStart) ? pickedStart : (startOptions[0]?.index ?? defaultStart);
  const endOptions = spanCandidates.filter((entry) => entry.endIndex > effectiveStart);
  const pickedEnd = spanSelection.key === spanKey && spanSelection.end !== undefined ? spanSelection.end : defaultEnd;
  const effectiveEnd = endOptions.some((entry) => entry.endIndex === pickedEnd) ? pickedEnd : (endOptions[endOptions.length - 1]?.endIndex ?? defaultEnd);
  const selectedSpanTokens = spanCandidates
    .filter((entry) => entry.index >= effectiveStart && entry.endIndex <= effectiveEnd)
    .reduce((sum, entry) => sum + entry.tokens, 0);
  const selectedRawCount = effectiveEnd > effectiveStart ? effectiveEnd - effectiveStart + 1 : 0;
  const keptNewerMessages = Math.max(0, totalRawMessages - 1 - effectiveEnd);
  const validSpan = Boolean(inspection?.canCompactSpan && endOptions.length > 0 && effectiveEnd > effectiveStart && keptNewerMessages >= 1);

  const subtitle = inspection
    ? `${modelLabel} · ${formatTokens(inspection.estimatedTotal)} / ${inspection.windowTokens != null ? formatTokens(inspection.windowTokens) : `${formatTokens(effectiveWindow)} provisional`} (${formatShare(inspection.estimatedTotal, effectiveWindow)})`
    : s.loading
      ? "Measuring next request and prefix cache…"
      : "Open a thread to inspect its next request.";

  const toggleEviction = (callId: string, evict: boolean) => {
    const next = evict
      ? [...new Set([...currentEvicted, callId])]
      : currentEvicted.filter((id) => id !== callId);
    void s.setContextEvictions(next);
  };

  const togglePin = (pinId: string, pin: boolean) => {
    const next = pin
      ? [...new Set([...currentPinned, pinId])]
      : currentPinned.filter((id) => id !== pinId);
    void s.setContextPins(next);
  };

  const evictRecoverable = () => {
    if (!recoverableIds.length) return;
    void s.setContextEvictions([...new Set([...currentEvicted, ...recoverableIds])]);
  };

  return (
    <dialog
      ref={dialog}
      className="modal context-xray-dialog"
      aria-labelledby="context-xray-title"
      aria-describedby="context-xray-subtitle"
      aria-hidden={!s.open}
      aria-busy={s.loading || undefined}
      onCancel={(event) => { event.preventDefault(); dismiss(); }}
      onClose={s.closeContextXRay}
      onClick={(event) => { if (event.target === event.currentTarget) dismiss(); }}
    >
      <div className="xray-shell">
        <header className="xray-head">
          <span className="xray-mark" aria-hidden="true"><Layers size={16} /></span>
          <div className="xray-heading">
            <h2 id="context-xray-title">Context X-Ray</h2>
            <p id="context-xray-subtitle" className="xray-subtitle">{subtitle}</p>
          </div>
          <div className="xray-head-actions">
            <button
              type="button"
              className="icon-btn"
              aria-label="Refresh context X-Ray"
              disabled={s.loading || !thread}
              onClick={() => void s.refreshContextXRay()}
            >
              <RefreshCw size={15} className={s.loading ? "spin" : undefined} aria-hidden="true" />
            </button>
            <button type="button" className="icon-btn" aria-label="Close" onClick={dismiss}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="xray-body">
          {s.error ? <div className="xray-error" role="alert">{s.error}</div> : null}

          {inspection ? (
            <>
              <section className="xray-section" aria-label="Next request token breakdown">
                <div className="xray-section-head">
                  <h3>Next request</h3>
                  <div className="xray-budget-meta">
                    <span>Input budget {formatTokens(inspection.inputBudget)}</span>
                    <span>Output reserve {formatTokens(inspection.outputReserve)}</span>
                    {inspection.pinnedCount > 0 ? <span className="xray-pinned-pill">Pinned {formatTokens(inspection.pinnedTokens)}</span> : null}
                    {inspection.savedTokens > 0 ? <span className="xray-saved-pill">Saved {formatTokens(inspection.savedTokens)}</span> : null}
                  </div>
                </div>
                <div className="xray-bar" aria-hidden="true">
                  {inspection.categories.map((category) => (
                    <span
                      key={category.id}
                      data-cat={category.id}
                      style={{ width: `${Math.max(1.5, (category.tokens / Math.max(1, effectiveWindow)) * 100)}%` }}
                      title={`${category.label}: ${category.tokens.toLocaleString("en-US")} tokens`}
                    />
                  ))}
                </div>
                <ul className="xray-cats">
                  {inspection.categories.map((category) => (
                    <li key={category.id} className="xray-cat">
                      <i className="xray-dot" data-cat={category.id} aria-hidden="true" />
                      <span className="xray-cat-name">
                        {category.label}
                        {category.placement === "volatile" ? <em>volatile</em> : null}
                      </span>
                      <span className="xray-cat-val" title={category.tokens.toLocaleString("en-US")}>
                        {formatTokens(category.tokens)} · {formatShare(category.share, 1)}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>

              <section className="xray-section xray-cache" aria-label="Prompt cache health">
                <div className="xray-section-head">
                  <h3>Prompt-cache prefix</h3>
                  <div className="xray-cache-summary">
                    <span className={`xray-cache-pill status-${inspection.cache.status}`}>{CACHE_LABELS[inspection.cache.status]}</span>
                    {inspection.cache.hitRate != null ? <strong>{formatShare(inspection.cache.hitRate, 1)} hit rate</strong> : null}
                    {(inspection.cache.lastCacheReadTokens || inspection.cache.lastCacheWriteTokens) ? (
                      <span className="xray-cache-counts">
                        {formatTokens(inspection.cache.lastCacheReadTokens ?? 0)} read · {formatTokens(inspection.cache.lastCacheWriteTokens ?? 0)} written
                      </span>
                    ) : null}
                  </div>
                </div>
                {inspection.cache.shifts.length ? (
                  <ul className="xray-shifts">
                    {inspection.cache.shifts.map((reason) => <li key={reason}>{reason}</li>)}
                  </ul>
                ) : (
                  <p className="xray-quiet">
                    {inspection.cache.status === "unknown"
                      ? "Prefix diagnostics appear after the first completed model call in this session."
                      : "Prefix stayed stable across recent calls."}
                  </p>
                )}
                {inspection.cache.projectedShift ? (
                  <div className="xray-projected-shift" role="status">
                    <TriangleAlert size={13} aria-hidden="true" />
                    <span>{inspection.cache.projectedShift}</span>
                  </div>
                ) : null}
              </section>

              {inspection.pinnedItems.length > 0 ? (
                <section className="xray-section" aria-label="Pinned across compaction">
                  <div className="xray-section-head">
                    <h3>Pinned across compaction</h3>
                    <span className="xray-section-hint">{inspection.pinnedItems.length} pinned · survives trimming &amp; /compact</span>
                  </div>
                  <ul className="xray-pin-list">
                    {inspection.pinnedItems.map((pin) => (
                      <li key={pin.id} className="xray-pin-row">
                        <Pin size={13} className="xray-pin-icon" aria-hidden="true" />
                        <div className="xray-heavy-main">
                          <div className="xray-heavy-title">
                            <span className="xray-tool-name">{pin.kind === "tool" && pin.tool ? humanizeToolName(pin.tool) : "Assistant"}</span>
                            <span className="xray-tool-label" title={pin.label}>{pin.label}</span>
                          </div>
                          <div className="xray-heavy-meta">
                            <span className="xray-tokens">{formatTokens(pin.tokens)}</span>
                            {pin.carriedOver ? <span className="xray-badge is-pinned">Carried over</span> : null}
                            {pin.truncated ? <span className="xray-badge">Truncated</span> : null}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="ghost-btn small xray-evict-btn"
                          disabled={s.loading || running}
                          aria-label={`Unpin ${pin.label}`}
                          onClick={() => togglePin(pin.id, false)}
                        >
                          Unpin
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              <section className="xray-section" aria-label="Heavy tool outputs">
                <div className="xray-section-head">
                  <h3>Heavy tool outputs</h3>
                  <span className="xray-section-hint">View-only; saved transcript stays intact</span>
                </div>
                {inspection.heavyItems.length ? (
                  <ul className="xray-heavy-list">
                    {inspection.heavyItems.map((item) => (
                      <li key={item.callId} className={`xray-heavy-row${item.evicted ? " is-evicted" : ""}`}>
                        <div className="xray-heavy-main">
                          <div className="xray-heavy-title">
                            <span className="xray-tool-name">{humanizeToolName(item.tool)}</span>
                            <span className="xray-tool-label" title={item.label}>{item.label}</span>
                          </div>
                          <div className="xray-heavy-meta">
                            <span className="xray-tokens" title={`${item.effectiveTokens.toLocaleString("en-US")} effective tokens`}>
                              {item.evicted
                                ? `${formatTokens(item.effectiveTokens)} (was ${formatTokens(item.originalTokens)}, saved ${formatTokens(item.savedTokens)})`
                                : item.rung !== "full"
                                  ? `${formatTokens(item.effectiveTokens)} (${item.rung === "head_tail" ? "trimmed" : "skeleton"} of ${formatTokens(item.originalTokens)})`
                                  : formatTokens(item.originalTokens)}
                            </span>
                            {item.pinned ? <span className="xray-badge is-pinned">Pinned</span> : null}
                            {item.evicted ? <span className="xray-badge is-evicted">Evicted</span> : null}
                            {!item.evicted && item.rung !== "full" ? <span className="xray-badge">Auto-trimmed</span> : null}
                            {item.inCachedPrefix ? <span className="xray-badge is-cached">In cache</span> : null}
                            {item.recoverable ? <span className="xray-badge is-recoverable">Recoverable</span> : null}
                            {item.hasImages ? <span className="xray-badge">Image</span> : null}
                          </div>
                        </div>
                        <div className="xray-heavy-actions">
                          <button
                            type="button"
                            className="ghost-btn small xray-pin-btn"
                            disabled={s.loading || running}
                            aria-label={`${item.pinned ? "Unpin" : "Pin"} ${item.tool} output`}
                            title={running ? "Stop or wait for the current turn before changing pins" : item.pinned ? "Allow trimming and compaction again" : "Preserve verbatim across trimming and compaction"}
                            onClick={() => togglePin(item.pinId, !item.pinned)}
                          >
                            {item.pinned ? "Unpin" : "Pin"}
                          </button>
                          <button
                            type="button"
                            className="ghost-btn small xray-evict-btn"
                            disabled={s.loading || running}
                            aria-label={`${item.evicted ? "Restore" : "Evict"} ${item.tool} output`}
                            title={running ? "Stop or wait for the current turn before editing evictions" : item.evicted ? "Restore full tool output in next request" : "Collapse this tool output in next request"}
                            onClick={() => toggleEviction(item.callId, !item.evicted)}
                          >
                            {item.evicted ? "Restore" : "Evict"}
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="xray-quiet">No large tool outputs in this thread yet.</p>
                )}
              </section>

              {inspection.messages.length > 0 ? (
                <section className="xray-section" aria-label="History spans and assistant pins">
                  <div className="xray-section-head">
                    <h3>History spans &amp; assistant pins</h3>
                    <span className="xray-section-hint">Compact an earlier span inline without losing recent messages</span>
                  </div>
                  {inspection.canCompactSpan && startOptions.length > 0 && endOptions.length > 0 ? (
                    <div className="xray-span-bar">
                      <div className="xray-span-pickers">
                        <label className="xray-span-field">
                          <span>From</span>
                          <select
                            className="xray-span-select"
                            aria-label="Span start message"
                            disabled={s.loading || running}
                            value={effectiveStart}
                            onChange={(event) => {
                              const nextStart = Number(event.target.value);
                              const nextValidEnds = spanCandidates.filter((entry) => entry.endIndex > nextStart);
                              const nextEnd = nextValidEnds.some((entry) => entry.endIndex === effectiveEnd)
                                ? effectiveEnd
                                : (nextValidEnds[nextValidEnds.length - 1]?.endIndex ?? effectiveEnd);
                              setSpanSelection({ key: spanKey, start: nextStart, end: nextEnd });
                            }}
                          >
                            {startOptions.map((entry, idx) => (
                              <option key={entry.index} value={entry.index}>
                                #{idx + 1} · {messageRoleLabel(entry)} · {entry.label}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="xray-span-field">
                          <span>Through</span>
                          <select
                            className="xray-span-select"
                            aria-label="Span end message"
                            disabled={s.loading || running}
                            value={effectiveEnd}
                            onChange={(event) => setSpanSelection({ key: spanKey, start: effectiveStart, end: Number(event.target.value) })}
                          >
                            {endOptions.map((entry) => (
                              <option key={entry.endIndex} value={entry.endIndex}>
                                {messageRoleLabel(entry)} · {entry.label}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <div className="xray-span-actions">
                        <span className="xray-span-meta">
                          {selectedRawCount} msgs ({formatTokens(selectedSpanTokens)}) · keep {keptNewerMessages} newer
                        </span>
                        <button
                          type="button"
                          className="secondary small"
                          disabled={!validSpan || s.loading || running}
                          onClick={() => { if (validSpan) void s.compactSpan(effectiveStart, effectiveEnd); }}
                        >
                          Compact span
                        </button>
                      </div>
                    </div>
                  ) : null}
                  <ul className="xray-msg-list">
                    {inspection.messages.map((entry) => (
                      <li key={`${entry.index}-${entry.endIndex}`} className="xray-msg-row">
                        <span className={`xray-role-badge role-${entry.isCompactionSummary ? "summary" : entry.role}`}>
                          {messageRoleLabel(entry)}
                        </span>
                        <span className="xray-msg-label" title={entry.label}>{entry.label}</span>
                        <span className="xray-msg-meta">
                          <span>{formatTokens(entry.tokens)}</span>
                          {entry.toolCount ? <span className="xray-badge">{entry.toolCount} {entry.toolCount === 1 ? "tool" : "tools"}</span> : null}
                          {entry.isCompactionSummary ? <span className="xray-badge">Compacted</span> : null}
                          {entry.pinned ? <span className="xray-badge is-pinned">Pinned</span> : null}
                        </span>
                        {entry.pinId ? (
                          <button
                            type="button"
                            className="ghost-btn small xray-pin-btn"
                            disabled={s.loading || running}
                            aria-label={`${entry.pinned ? "Unpin" : "Pin"} message ${entry.index + 1}`}
                            onClick={() => togglePin(entry.pinId!, !entry.pinned)}
                          >
                            {entry.pinned ? "Unpin" : "Pin"}
                          </button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </>
          ) : !s.error ? (
            <p className="xray-quiet" role="status">{s.loading ? "Inspecting request context…" : "No context inspection available."}</p>
          ) : null}
        </div>

        <footer className="xray-foot">
          <div className="xray-foot-left">
            <button
              type="button"
              className="secondary small"
              disabled={!recoverableIds.length || s.loading || running}
              title={recoverableIds.length ? "Collapse all recoverable heavy tool outputs (reads, searches, artifacts)" : "No recoverable heavy outputs to evict"}
              onClick={evictRecoverable}
            >
              Evict recoverable
            </button>
            {inspection && inspection.evictedCount > 0 ? (
              <button
                type="button"
                className="ghost-btn small"
                disabled={s.loading || running}
                onClick={() => void s.setContextEvictions([])}
              >
                Restore all
              </button>
            ) : null}
          </div>
          <span className="grow" />
          {!s.preview ? (
            <button
              type="button"
              className="secondary small"
              disabled={!thread || running || s.loading}
              onClick={() => { dismiss(); void s.compactThread(); }}
            >
              Compact now
            </button>
          ) : null}
          <button type="button" className="primary" onClick={dismiss}>Done</button>
        </footer>
      </div>
    </dialog>
  );
}
