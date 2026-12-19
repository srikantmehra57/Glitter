import { useMemo, useState, type KeyboardEvent } from "react";
import { addDays, buildUsageActivity, formatCount, type TelemetryRange, type TokenEconomy } from "../lib/usageChart";
import type { UsageSlice } from "../lib/usageLedger";

export type UsageMetric = "turns" | "tokens";
export const usageAmount = (value: number, metric: UsageMetric, estimated = false) =>
  `${metric === "tokens" && estimated ? "≈" : ""}${metric === "tokens" ? formatCount(value) : value.toLocaleString()} ${metric === "turns" && value === 1 ? "turn" : metric}`;

const shortDate = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });
const periodDate = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" });

function moveBetweenPeriods(event: KeyboardEvent<HTMLButtonElement>, index: number, length: number) {
  let next: number;
  switch (event.key) {
    case "ArrowLeft": next = Math.max(0, index - 1); break;
    case "ArrowRight": next = Math.min(length - 1, index + 1); break;
    case "Home": next = 0; break;
    case "End": next = length - 1; break;
    default: return;
  }
  event.preventDefault();
  const button = event.currentTarget.parentElement?.children[next];
  if (button instanceof HTMLButtonElement) button.focus();
}

export function UsageActivity({ slices, now, range, economy, metric, onMetric }: {
  slices: UsageSlice[];
  now: Date;
  range: TelemetryRange;
  economy: TokenEconomy;
  metric: UsageMetric;
  onMetric: (metric: UsageMetric) => void;
}) {
  const { periods, unit } = useMemo(() => buildUsageActivity(slices, now, range), [slices, now, range]);
  const [inspected, setInspected] = useState<number | null>(null);
  const peak = periods.reduce((max, period) => period[metric] >= max[metric] ? period : max);
  const selected = periods.find((period) => period.from.getTime() === inspected) ?? peak;
  const total = metric === "turns" ? economy.turns : economy.totalTokens;
  const totalLabel = usageAmount(total, metric, economy.estimatedTurns > 0);
  const chartName = `${metric === "turns" ? "Turns" : "Tokens"} per ${unit}`;
  const activeDays = `${economy.activeDays.toLocaleString()} active ${economy.activeDays === 1 ? "day" : "days"}`;

  return (
    <section className="usage-card usage-activity" aria-labelledby="usage-activity-title">
      <div className="usage-section-head">
        <h2 id="usage-activity-title">Activity</h2>
        <div className="usage-segments" role="group" aria-label="Usage metric">
          <button type="button" aria-pressed={metric === "turns"} onClick={() => onMetric("turns")}>Turns</button>
          <button type="button" aria-pressed={metric === "tokens"} onClick={() => onMetric("tokens")}>Tokens</button>
        </div>
      </div>
      <div className="usage-activity-summary">
        <output className="usage-figure" aria-label="Period total">{totalLabel}</output>
        <p className="usage-help">Across {activeDays}</p>
      </div>
      {peak[metric] ? (
        <>
          <div className="usage-chart" role="group" aria-label={chartName} aria-describedby="usage-chart-keys">
            <span className="usage-chart-unit" aria-hidden="true">{unit === "day" ? "Daily totals" : "Weekly totals"}</span>
            <span className="usage-chart-scale" aria-hidden="true">{formatCount(peak[metric])}</span>
            <span id="usage-chart-keys" className="visually-hidden">Use the left and right arrow keys to inspect each {unit}.</span>
            <div className="usage-bars">
              {periods.map((period, index) => {
                const count = period[metric];
                const label = periodDate.formatRange(period.from, period.through);
                const exact = `${metric === "tokens" && period.estimated ? "approximately " : ""}${count.toLocaleString()} ${metric === "turns" && count === 1 ? "turn" : metric}`;
                const inspect = () => setInspected(period.from.getTime());
                return (
                  <button
                    key={period.from.getTime()}
                    type="button"
                    aria-label={`${period === peak ? `Peak ${unit}, ` : ""}${label}, ${exact}`}
                    aria-pressed={period === selected}
                    tabIndex={period === selected ? 0 : -1}
                    onPointerEnter={inspect}
                    onFocus={inspect}
                    onClick={inspect}
                    onKeyDown={(event) => moveBetweenPeriods(event, index, periods.length)}
                  >
                    <span aria-hidden="true" style={{ height: `${(count / peak[metric]) * 100}%` }} />
                  </button>
                );
              })}
            </div>
          </div>
          <div className="usage-chart-axis" aria-hidden="true">
            <span>{shortDate.format(addDays(now, 1 - range))}</span>
            <span>{shortDate.format(now)}</span>
          </div>
          <p className="usage-chart-reading" aria-hidden="true">
            <span>{selected === peak ? `Peak ${unit} · ` : ""}{shortDate.formatRange(selected.from, selected.through)}</span>
            <strong>{usageAmount(selected[metric], metric, selected.estimated)}</strong>
          </p>
        </>
      ) : <p className="usage-help">No token counts were recorded for these turns.</p>}
      {metric === "tokens" && economy.estimatedTurns > 0
        ? <p className="usage-help">≈ includes reply-length estimates for {usageAmount(economy.estimatedTurns, "turns")}.</p>
        : null}
    </section>
  );
}
