import { useState } from "react";
import {
  DISABLED_DONE_CONTRACT,
  DONE_CONTRACT_COMMAND_LIMIT,
  DONE_CONTRACT_MAX_CHECKS,
  DONE_CONTRACT_MAX_FILES_LIMIT,
  doneCheckProblem,
  type DoneContract,
} from "../lib/doneContract";
import { Group, Row, SwitchRow } from "./SettingsSection";

/**
 * Settings → Agent: the open workspace's Done contract (Differentiation 4.2).
 * When a Build turn that changed files ends, its checks run in the workspace
 * sandbox; a failure goes back to the agent for up to two more rounds, and the
 * turn's receipt says Done or Not done.
 */
export function DoneContractCard({ workspaceName, contract, onChange, syncError, onRetry }: {
  /** The workspace the contract belongs to, or undefined when none is open. */
  workspaceName: string | undefined;
  contract: DoneContract | undefined;
  onChange: (contract: DoneContract) => void;
  syncError?: string | null;
  onRetry?: () => void;
}) {
  const [command, setCommand] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  if (!workspaceName) {
    return <Group label="Done contract" footer="A Done contract belongs to a workspace. Open one, then come back here to set its checks.">
      <p className="settings-hint">No workspace is open.</p>
    </Group>;
  }
  const current = contract ?? DISABLED_DONE_CONTRACT;
  const enabled = current.enabled;
  const full = current.checks.length >= DONE_CONTRACT_MAX_CHECKS;
  const add = () => {
    const next = command.trim();
    const issue = doneCheckProblem(next);
    if (issue) { setProblem(issue); return; }
    if (current.checks.includes(next)) { setProblem("That check is already in the list."); return; }
    if (full) { setProblem(`At most ${DONE_CONTRACT_MAX_CHECKS} checks.`); return; }
    onChange({ ...current, checks: [...current.checks, next] });
    setCommand("");
    setProblem(null);
  };
  const limit = current.maxChangedFiles;
  return <>
    {syncError ? <div className="settings-error" role="alert">
      <p>{syncError}</p>
      {onRetry ? <button type="button" className="text-btn" onClick={onRetry}>Retry applying Done contracts</button> : null}
    </div> : null}
    <Group label={`Done contract for ${workspaceName}`} footer={`Applies to Build turns in ${workspaceName} that change files. If a check fails, the agent sees the result and gets two more tries; then the turn ends as Not done, with a receipt.`}>
      <SwitchRow setting="done-contract-enabled" label="Check work before it counts as done" help="Runs the checks below when the agent finishes a turn that changed files." checked={enabled} onChange={(on) => onChange({ ...current, enabled: on })} />
      <SwitchRow setting="done-contract-protected" label="Protected files stay untouched" help="Fails the turn if it edited a protected file, even after approval." checked={current.protectedUntouched} disabled={!enabled} onChange={(on) => onChange({ ...current, protectedUntouched: on })} />
      <SwitchRow setting="done-contract-browser" label="No new browser errors" help="Fails the turn if the thread's browser logged new console or network errors during it. A retry counts only what it logged." checked={current.noNewBrowserErrors} disabled={!enabled} onChange={(on) => onChange({ ...current, noNewBrowserErrors: on })} />
      <Row setting="done-contract-max-files" label={<label htmlFor="done-contract-max-files">Most files changed</label>} help="Leave empty for no limit.">
        <span className="limit-input">
          <input
            id="done-contract-max-files"
            type="text"
            inputMode="numeric"
            aria-describedby="done-contract-max-files-bounds"
            placeholder="No limit"
            disabled={!enabled}
            value={limit ?? ""}
            onChange={(event) => {
              const digits = event.target.value.replace(/[^\d]/g, "");
              const value = Number(digits);
              onChange({ ...current, maxChangedFiles: !digits || value < 1 ? null : Math.min(DONE_CONTRACT_MAX_FILES_LIMIT, value) });
            }}
          />
          <span className="limit-unit" id="done-contract-max-files-bounds">files<span className="visually-hidden">, 1 to {DONE_CONTRACT_MAX_FILES_LIMIT}</span></span>
        </span>
      </Row>
    </Group>
    {current.checks.length ? <Group title="Checks" label="Done contract checks">
      {current.checks.map((check, index) => <Row key={`${check}:${index}`} label={<span className="setting-label rule-text">{check}</span>} help="Must exit 0">
        <button type="button" className="ghost-btn small" aria-label={`Remove the check ${check}`} onClick={() => onChange({ ...current, checks: current.checks.filter((_, kept) => kept !== index) })}>Remove</button>
      </Row>)}
    </Group> : null}
    <Group title="New check" label="New Done contract check" footer="Checks run one at a time in the workspace sandbox with no network, like Arena verification. Their output reaches the agent as labelled data.">
      <form className="settings-form" onSubmit={(event) => { event.preventDefault(); add(); }}>
        <div className="field"><label htmlFor="done-contract-command">Command</label><input id="done-contract-command" aria-label="Check command" value={command} placeholder="npm test" maxLength={DONE_CONTRACT_COMMAND_LIMIT} spellCheck={false} disabled={!enabled || full} onChange={(event) => { setCommand(event.target.value); setProblem(null); }} /></div>
        <div className="settings-form-foot">
          {problem ? <p className="settings-error" role="alert">{problem}</p> : full ? <p className="settings-hint" role="status">The list holds {DONE_CONTRACT_MAX_CHECKS} checks. Remove one to add another.</p> : !enabled ? <p className="settings-hint">Turn the contract on to add a check.</p> : <span />}
          <button type="submit" className="secondary small" disabled={!enabled || full}>Add check</button>
        </div>
      </form>
    </Group>
  </>;
}
