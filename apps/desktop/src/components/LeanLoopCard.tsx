import { useMemo } from "react";
import { LEAN_LOOP_LINES } from "../../../../packages/glitter-harness/src/harness/leanLoop";
import { formatDuration, formatTokens } from "../lib/format";
import { mockUsageLedger } from "../lib/mock";
import { useAppStore } from "../lib/store";
import { LEAN_LOOP_MIN_TURNS, leanLoopImpact, type LeanLoopSide } from "../lib/usageLedger";
import { Group, SwitchRow } from "./SettingsSection";

export const LEAN_LOOP_HELP = "Every model starts from the goal, checks the finished work once, and uses the whole step budget. Applies from each thread’s next turn.";

const METRICS: ReadonlyArray<{ key: keyof Omit<LeanLoopSide, "turns">; label: string; format: (value: number) => string }> = [
  { key: "steps", label: "Model steps", format: (value) => String(Math.round(value * 10) / 10) },
  { key: "toolCalls", label: "Tool calls", format: (value) => String(Math.round(value * 10) / 10) },
  { key: "outputTokens", label: "Output tokens", format: (value) => formatTokens(Math.round(value)) },
  { key: "inputTokens", label: "Input tokens", format: (value) => formatTokens(Math.round(value)) },
  { key: "durationMs", label: "Time", format: (value) => formatDuration(value) },
];

/** "−32%", "+8%" or "Same"; a side with nothing to compare against says so. */
export function leanLoopChange(on: number, off: number): string {
  if (off <= 0) return on > 0 ? "New" : "Same";
  const percent = Math.round(((on - off) / off) * 100);
  if (percent === 0) return "Same";
  return `${percent > 0 ? "+" : "−"}${Math.abs(percent)}%`;
}

/**
 * Settings → Agent → Lean Loop: the switch, the instructions every model is
 * given, and what they changed on the user's own recent turns.
 */
export function LeanLoopCard({ enabled, onChange, syncError, onRetry }: {
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  syncError?: string | null;
  onRetry?: () => void;
}) {
  const stored = useAppStore((state) => state.usageLedger);
  const preview = useAppStore((state) => state.preview);
  // The preview has no real turns; it measures the demo ledger the Usage page shows.
  const impact = useMemo(() => leanLoopImpact(preview ? mockUsageLedger() : stored), [preview, stored]);
  const measured = impact.on && impact.off ? { on: impact.on, off: impact.off } : null;
  const needed = (count: number) => Math.max(0, LEAN_LOOP_MIN_TURNS - count);

  return <>
    {syncError ? <div className="settings-error" role="alert">
      <p>{syncError}</p>
      {onRetry ? <button type="button" className="text-btn" onClick={onRetry}>Retry applying Lean Loop</button> : null}
    </div> : null}
    <Group label="Lean Loop">
      <SwitchRow setting="lean-loop" label="Use Lean Loop" help={LEAN_LOOP_HELP} checked={enabled} onChange={onChange} />
    </Group>

    <Group title="What every model is told" label="Lean Loop instructions" footer="Sent to every provider and model, including delegated runs and Orchestrator roles. A project’s AGENTS.md wins where it says otherwise.">
      <ol className={`lean-loop-lines${enabled ? "" : " is-off"}`}>
        {LEAN_LOOP_LINES.map((line) => <li key={line}>{line}</li>)}
      </ol>
    </Group>

    <Group title="Effect on your turns" label="Lean Loop effect" dataSection="lean-loop-effect" footer={measured
      ? `Median per turn over the last two weeks of built-in agent turns. Turns ask for different things, so read this as a guide, not a controlled test.`
      : `Measured from your own built-in agent turns, once each side has ${LEAN_LOOP_MIN_TURNS}. Turns ask for different things, so read it as a guide, not a controlled test.`}>
      {measured ? <div className="lean-loop-effect" data-setting="lean-loop-effect">
        <table className="lean-loop-table">
          <caption className="visually-hidden">Median turn with Lean Loop on and off</caption>
          <thead><tr><th scope="col">Per turn</th><th scope="col">On</th><th scope="col">Off</th><th scope="col">Change</th></tr></thead>
          <tbody>
            {METRICS.map((metric) => <tr key={metric.key}>
              <th scope="row">{metric.label}</th>
              <td>{metric.format(measured.on[metric.key])}</td>
              <td>{metric.format(measured.off[metric.key])}</td>
              <td className="lean-loop-change">{leanLoopChange(measured.on[metric.key], measured.off[metric.key])}</td>
            </tr>)}
            <tr className="lean-loop-count"><th scope="row">Turns measured</th><td>{measured.on.turns}</td><td>{measured.off.turns}</td><td /></tr>
          </tbody>
        </table>
      </div> : <div className="lean-loop-effect is-pending" data-setting="lean-loop-effect">
        <p className="lean-loop-status" role="status">
          {impact.onTurns || impact.offTurns
            ? `${impact.onTurns} ${impact.onTurns === 1 ? "turn" : "turns"} with it on and ${impact.offTurns} with it off so far.${needed(impact.offTurns) ? ` Turn it off for ${needed(impact.offTurns)} more ${needed(impact.offTurns) === 1 ? "turn" : "turns"} to compare.` : needed(impact.onTurns) ? ` ${needed(impact.onTurns)} more with it on to compare.` : ""}`
            : "No turns measured yet."}
        </p>
        <ul className="lean-loop-expect" aria-label="What to expect">
          <li><strong>Fewer steps.</strong> No re-checking verified work or reviewing every tool call.</li>
          <li><strong>Shorter replies.</strong> What was done and found, without the reasoning written out.</li>
          <li><strong>Fewer early stops.</strong> The model plans to the step budget instead of handing back half done.</li>
          <li><strong>Same permissions.</strong> Approvals, the sandbox and protected files work as before.</li>
        </ul>
      </div>}
    </Group>
  </>;
}
