import { useState } from "react";
import {
  HARNESS_DIAGNOSTIC_COMMAND_LENGTH,
  HARNESS_DIAGNOSTIC_EXTENSIONS_FIELD_LENGTH,
  HARNESS_DIAGNOSTIC_RULES_LIMIT,
  harnessDiagnosticProblem,
} from "../lib/harnessDiagnostics";
import type { DiagnosticsSettings } from "../lib/types";
import { Group, Row, SwitchRow } from "./SettingsSection";
import { useSettingsPrefill } from "../lib/settingsPrefill";

/**
 * Settings → Agent: post-edit diagnostics for the built-in agent. Each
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
  // A lesson's draft diagnostic arrives with the file's extension filled in (Differentiation 7.2).
  const prefill = useSettingsPrefill();
  const [extensions, setExtensions] = useState(prefill?.diagnosticExtensions ?? "");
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
    {syncError ? <div className="settings-error" role="alert">
      <p>{syncError}</p>
      {onRetry ? <button type="button" className="text-btn" onClick={onRetry}>Retry applying diagnostics</button> : null}
    </div> : null}
    <Group label="Post-edit diagnostics">
      <SwitchRow setting="diagnostics-enabled" label="Run diagnostics after edits" help="Runs the commands below when a file the agent edited matches their extension." checked={enabled} onChange={(on) => onChange({ ...diagnostics, enabled: on })} />
    </Group>
    {rules.length ? <Group title="Commands" label="Diagnostics rules">
      {rules.map((rule, index) => <Row key={`${rule.extensions.join(",")}:${rule.command}:${index}`} label={<span className="setting-label rule-text">{rule.command}</span>} help={`After editing ${rule.extensions.join(", ")}`}>
        <button type="button" className="ghost-btn small" aria-label={`Remove diagnostics for ${rule.extensions.join(", ")}`} onClick={() => onChange({ ...diagnostics, rules: rules.filter((_, kept) => kept !== index) })}>Remove</button>
      </Row>)}
    </Group> : null}
    <Group title="New command" label="New diagnostics command" footer="Commands run in the workspace sandbox with no network, after the edit. Their output reaches the agent as labelled data, and a failing command never fails the turn.">
      <form className="settings-form" onSubmit={(event) => { event.preventDefault(); add(); }}>
        <div className="settings-form-grid">
          <div className="field"><label htmlFor="diagnostic-extensions">For files ending in</label><input id="diagnostic-extensions" aria-label="File extensions, separated by commas" value={extensions} placeholder=".ts, .tsx" maxLength={HARNESS_DIAGNOSTIC_EXTENSIONS_FIELD_LENGTH} spellCheck={false} disabled={!enabled || full} onChange={(event) => { setExtensions(event.target.value); setProblem(null); }} /></div>
          <div className="field"><label htmlFor="diagnostic-command">Run</label><input id="diagnostic-command" aria-label="Diagnostics command" value={command} placeholder="npm run typecheck" maxLength={HARNESS_DIAGNOSTIC_COMMAND_LENGTH} spellCheck={false} disabled={!enabled || full} onChange={(event) => { setCommand(event.target.value); setProblem(null); }} /></div>
        </div>
        <div className="settings-form-foot">
          {problem ? <p className="settings-error" role="alert">{problem}</p> : full ? <p className="settings-hint" role="status">The list holds {HARNESS_DIAGNOSTIC_RULES_LIMIT} rules. Remove one to add another.</p> : !enabled ? <p className="settings-hint">Turn diagnostics on to add a command.</p> : <span />}
          <button type="submit" className="secondary small" disabled={!enabled || full}>Add rule</button>
        </div>
      </form>
    </Group>
  </>;
}
