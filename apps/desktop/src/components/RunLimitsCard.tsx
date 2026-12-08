import { useEffect, useRef, useState } from "react";
import { DEFAULT_HARNESS_LIMITS, type HarnessLimits } from "../lib/types";
import { normalizeHarnessLimits } from "../lib/harnessLimits";
import { SectionHead, SettingRow } from "./SettingsSection";

/**
 * One numeric field in the card's own units. Text is authoritative while it
 * is being edited; the value is committed clamped on blur (or Enter), so the
 * saved document always passes the desktop DTO.
 */
function LimitInput({ id, value, min, max, suffix, onCommit }: { id: string; value: number; min: number; max: number; suffix: string; onCommit: (value: number) => void }) {
  const [text, setText] = useState(String(value));
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setText(String(value)); }, [value]);
  const commit = () => {
    focused.current = false;
    const parsed = Number(text);
    const clamped = Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.floor(parsed))) : min;
    setText(String(clamped));
    if (clamped !== value) onCommit(clamped);
  };
  return <span className="limit-input">
    <input
      id={id}
      type="text"
      inputMode="numeric"
      aria-describedby={`${id}-bounds`}
      value={text}
      onFocus={() => { focused.current = true; }}
      onChange={(event) => setText(event.target.value.replace(/[^\d]/g, ""))}
      onBlur={commit}
      onKeyDown={(event) => { if (event.key === "Enter") (event.currentTarget as HTMLInputElement).blur(); }}
    />
    <span className="muted" id={`${id}-bounds`}>{suffix} · {min}–{max}</span>
  </span>;
}

/**
 * Run limits for the built-in agent. Raising them lets a long or unattended
 * run keep going; lowering them stops a stuck run sooner and loses less work.
 * A full queue, an exhausted budget or an offline provider stops a run
 * either way.
 */
export function RunLimitsCard({ limits, onChange, spendCapUsd, onSpendCapChange, syncError, onRetry }: { limits?: HarnessLimits; onChange: (limits: HarnessLimits) => void; spendCapUsd?: number; onSpendCapChange?: (value: number) => void; syncError?: string | null; onRetry?: () => void }) {
  const current = normalizeHarnessLimits(limits ?? DEFAULT_HARNESS_LIMITS);
  return <>
    <SectionHead title="Run limits" help="How far the agent goes before it hands back. Safe defaults; raise them for long or unattended work, lower them to stop a stuck run sooner." />
    <section className="settings-card" aria-label="Run limits">
      <SettingRow label={<label htmlFor="limit-max-steps" className="setting-label">Steps per turn</label>} help="Model round-trips one message may take. The default is 80. A run still making progress (Plan steps, new file changes, a fixed check) gets this many again, up to 1,000; a run that stalls stops with a notice and asks you to continue.">
        <LimitInput id="limit-max-steps" value={current.maxSteps} min={1} max={400} suffix="steps" onCommit={(steps) => onChange({ ...current, maxSteps: steps })} />
      </SettingRow>
      <SettingRow label={<label htmlFor="limit-max-subagent-steps" className="setting-label">Steps per delegated run</label>} help="Model round-trips one delegated task may take. The default is 24.">
        <LimitInput id="limit-max-subagent-steps" value={current.maxSubagentSteps} min={1} max={100} suffix="steps" onCommit={(steps) => onChange({ ...current, maxSubagentSteps: steps })} />
      </SettingRow>
      <SettingRow label={<label htmlFor="limit-approval-ttl" className="setting-label">Auto-deny approvals after</label>} help="A card left unanswered this long refuses its call. The default is 600 seconds.">
        <LimitInput id="limit-approval-ttl" value={Math.round(current.approvalTtlMs / 1000)} min={30} max={3600} suffix="seconds" onCommit={(seconds) => onChange({ ...current, approvalTtlMs: seconds * 1000 })} />
      </SettingRow>
      <SettingRow label={<label htmlFor="limit-retry-elapsed" className="setting-label">Retry a failing provider for</label>} help="Budget for transient provider retries. 0 disables those retries; the agent may still retry after adjusting an incompatible request. The default is 120 seconds.">
        <LimitInput id="limit-retry-elapsed" value={Math.round(current.retryElapsedMs / 1000)} min={0} max={600} suffix="seconds" onCommit={(seconds) => onChange({ ...current, retryElapsedMs: seconds * 1000 })} />
      </SettingRow>
      <SettingRow label={<label htmlFor="limit-spend-cap" className="setting-label">Thread spend cap</label>} help="Stops a thread after its estimated spend reaches this many US dollars, using catalog prices and reported tokens. 0 turns the cap off; unpriced models and the CLI are not counted.">
        <LimitInput id="limit-spend-cap" value={spendCapUsd ?? 0} min={0} max={1000} suffix="USD" onCommit={(value) => onSpendCapChange?.(value)} />
      </SettingRow>
      {syncError ? <div className="setting-row"><span className="field-help" role="alert">{syncError}</span><button type="button" className="ghost-btn small" onClick={onRetry}>Retry</button></div> : null}
    </section>
  </>;
}
