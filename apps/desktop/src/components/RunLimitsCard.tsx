import { useEffect, useRef, useState } from "react";
import { DEFAULT_HARNESS_LIMITS, type HarnessLimits } from "../lib/types";
import { normalizeHarnessLimits } from "../lib/harnessLimits";
import { Group, Row } from "./SettingsSection";

/**
 * One numeric field in the card's own units. Text is authoritative while it
 * is being edited; the value is committed clamped on blur (or Enter), so the
 * saved document always passes the desktop DTO.
 */
export function LimitInput({ id, value, min, max, prefix, suffix, onCommit }: { id: string; value: number; min: number; max: number; prefix?: string; suffix: string; onCommit: (value: number) => void }) {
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
    {prefix ? <span className="limit-prefix" aria-hidden="true">{prefix}</span> : null}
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
    <span className="limit-unit" id={`${id}-bounds`}>{suffix}<span className="visually-hidden">, {min} to {max}</span></span>
  </span>;
}

/**
 * Run limits for the built-in agent. Raising them lets a long or unattended
 * run keep going; lowering them stops a stuck run sooner and loses less work.
 * A full queue, an exhausted budget or an offline provider stops a run
 * either way.
 */
export function RunLimitsCard({ limits, onChange, syncError, onRetry }: { limits?: HarnessLimits; onChange: (limits: HarnessLimits) => void; syncError?: string | null; onRetry?: () => void }) {
  const current = normalizeHarnessLimits(limits ?? DEFAULT_HARNESS_LIMITS);
  return <>
    <Group label="Run limits" footer="Safe defaults. Raise them for long or unattended work; lower them to stop a stuck run sooner.">
      <Row setting="limit-steps" label={<label htmlFor="limit-max-steps" className="setting-label">Steps per turn</label>} help="Model round-trips one message may take. Default 80; a run still making progress (Plan steps, new file changes, a fixed check) gets this many again, up to 1,000.">
        <LimitInput id="limit-max-steps" value={current.maxSteps} min={1} max={400} suffix="steps" onCommit={(steps) => onChange({ ...current, maxSteps: steps })} />
      </Row>
      <Row setting="limit-subagent" label={<label htmlFor="limit-max-subagent-steps" className="setting-label">Steps per delegated run</label>} help="Model round-trips one delegated task may take. Default 24.">
        <LimitInput id="limit-max-subagent-steps" value={current.maxSubagentSteps} min={1} max={100} suffix="steps" onCommit={(steps) => onChange({ ...current, maxSubagentSteps: steps })} />
      </Row>
      <Row setting="limit-approval" label={<label htmlFor="limit-approval-ttl" className="setting-label">Auto-deny approvals after</label>} help="An unanswered approval refuses its call after this long. Default 600 seconds.">
        <LimitInput id="limit-approval-ttl" value={Math.round(current.approvalTtlMs / 1000)} min={30} max={3600} suffix="sec" onCommit={(seconds) => onChange({ ...current, approvalTtlMs: seconds * 1000 })} />
      </Row>
      <Row setting="limit-retry" label={<label htmlFor="limit-retry-elapsed" className="setting-label">Retry a failing provider for</label>} help="Time spent retrying brief provider errors. 0 turns those retries off. Default 120 seconds.">
        <LimitInput id="limit-retry-elapsed" value={Math.round(current.retryElapsedMs / 1000)} min={0} max={600} suffix="sec" onCommit={(seconds) => onChange({ ...current, retryElapsedMs: seconds * 1000 })} />
      </Row>
    </Group>
    {syncError ? <p className="settings-error" role="alert">{syncError} <button type="button" className="text-btn" onClick={onRetry}>Retry</button></p> : null}
  </>;
}
