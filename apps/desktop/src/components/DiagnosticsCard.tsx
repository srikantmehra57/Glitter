import { useState } from "react";
import {
  HARNESS_DIAGNOSTIC_COMMAND_LENGTH,
  HARNESS_DIAGNOSTIC_EXTENSIONS_FIELD_LENGTH,
  HARNESS_DIAGNOSTIC_RULES_LIMIT,
  harnessDiagnosticProblem,
} from "../lib/harnessDiagnostics";
import type { DiagnosticsSettings } from "../lib/types";
import { SectionHead, SettingRow } from "./SettingsSection";

/**
 * Settings → Permissions: post-edit diagnostics for the built-in agent. Each
 * command runs in the workspace sandbox after an edit to a matching file; the
 * output is a notice and a labelled block in the tool result the model reads.
 * A failing command never fails the turn.
 */
export function DiagnosticsCard({ diagnostics, onChange, syncError, onRetry }: {
  diagnostics: DiagnosticsSettings;
  onChange: (diagnostics: DiagnosticsSettings) => void;
  syncError?: string | null;
  onRetry?: () => void;
}) {
  const [extensions, setExtensions] = useState("");
  const [command, setCommand] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const rules = diagnostics.rules ?? [];
  const enabled = diagnostics.enabled === true;
  const full = rules.length >= HARNESS_DIAGNOSTIC_RULES_LIMIT;
  const add = () => {
    const nextExtensions = extensions.split(",").map((extension) => extension.trim().toLowerCase()).filter(Boolean);
    const next = { extensions: nextExtensions, command: command.trim() };
    const issue = harnessDiagnosticProblem(next);
    if (issue) { setProblem(issue); return; }
    if (rules.some((rule) => rule.command === next.command && rule.extensions.join(",") === next.extensions.join(","))) { setProblem("That rule is already in the list."); return; }
    if (full) { setProblem(`At most ${HARNESS_DIAGNOSTIC_RULES_LIMIT} rules.`); return; }
    onChange({ ...diagnostics, rules: [...rules, next] });
    setExtensions("");
    setCommand("");
    setProblem(null);
  };
  return <>
    <SectionHead title="Diagnostics" help="Feed compiler and linter errors back after edits, without the agent running them by hand." />
    {syncError ? <div className="settings-note danger" role="alert">
      <p>{syncError}</p>
      {onRetry ? <button type="button" className="text-btn" onClick={onRetry}>Retry applying diagnostics</button> : null}
    </div> : null}
    <section className="settings-card" aria-label="Post-edit diagnostics">
      <SettingRow label={<span id="diagnostics-enabled-label" className="setting-label">Run diagnostics after edits</span>} help="Use the commands below when a file the agent edited matches their extension.">
        <button type="button" role="switch" aria-labelledby="diagnostics-enabled-label" aria-checked={enabled} className="toggle" onClick={() => onChange({ ...diagnostics, enabled: !enabled })}><i /></button>
      </SettingRow>
      <section className="permission-rules" aria-label="Diagnostics rules">
        {rules.length ? <ul>
          {rules.map((rule, index) => <li key={`${rule.extensions.join(",")}:${rule.command}:${index}`}>
            <span><strong>{rule.extensions.join(", ")}</strong> → {rule.command}</span>
            <button type="button" className="ghost-btn small" aria-label={`Remove diagnostics for ${rule.extensions.join(", ")}`} onClick={() => onChange({ ...diagnostics, rules: rules.filter((_, kept) => kept !== index) })}>Remove</button>
          </li>)}
        </ul> : null}
        <form onSubmit={(event) => { event.preventDefault(); add(); }}>
          <div className="permission-rule-form">
            <input aria-label="File extensions, separated by commas" value={extensions} placeholder=".ts, .tsx" maxLength={HARNESS_DIAGNOSTIC_EXTENSIONS_FIELD_LENGTH} spellCheck={false} disabled={!enabled || full} onChange={(event) => { setExtensions(event.target.value); setProblem(null); }} />
            <input aria-label="Diagnostics command" value={command} placeholder="npm run typecheck" maxLength={HARNESS_DIAGNOSTIC_COMMAND_LENGTH} spellCheck={false} disabled={!enabled || full} onChange={(event) => { setCommand(event.target.value); setProblem(null); }} />
            <button type="submit" className="secondary small" disabled={!enabled || full}>Add rule</button>
          </div>
          {problem ? <p className="settings-note danger" role="alert">{problem}</p> : null}
          {full ? <p className="settings-note" role="status">The list holds {HARNESS_DIAGNOSTIC_RULES_LIMIT} rules. Remove one to add another.</p> : null}
        </form>
      </section>
    </section>
    <p className="settings-note">Diagnostics run in the workspace sandbox with no network, after the matching edit finishes. Their output is shown as a notice and passed back to the agent as labelled data; the command itself is not. A failing command never fails the turn. Use a dot-prefixed extension such as .ts or .d.ts.</p>
  </>;
}
