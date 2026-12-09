import { useState } from "react";
import { HARNESS_HOOK_COMMAND_LENGTH, HARNESS_HOOK_LIMIT, HARNESS_HOOK_TOOL_LENGTH, harnessHookProblem } from "../lib/harnessHooks";
import type { UserHook } from "../lib/types";
import { Group, Row } from "./SettingsSection";

/**
 * Settings → Agent: post-tool hooks for the built-in agent. Each runs a
 * shell command in the workspace sandbox after a matching tool finishes; the
 * output is a notice and a failing hook never fails the turn.
 */
export function HooksCard({ hooks, onChange, syncError, onRetry }: {
  hooks: UserHook[];
  onChange: (hooks: UserHook[]) => void;
  syncError?: string | null;
  onRetry?: () => void;
}) {
  const [tool, setTool] = useState("");
  const [command, setCommand] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const full = hooks.length >= HARNESS_HOOK_LIMIT;
  const add = () => {
    const next = { tool: tool.trim(), command: command.trim() };
    const issue = harnessHookProblem(next);
    if (issue) { setProblem(issue); return; }
    if (hooks.some((hook) => hook.tool === next.tool && hook.command === next.command)) { setProblem("That hook is already in the list."); return; }
    if (full) { setProblem(`At most ${HARNESS_HOOK_LIMIT} hooks.`); return; }
    onChange([...hooks, next]);
    setTool("");
    setCommand("");
    setProblem(null);
  };
  return <>
    {syncError ? <div className="settings-error" role="alert">
      <p>{syncError}</p>
      {onRetry ? <button type="button" className="text-btn" onClick={onRetry}>Retry applying hooks</button> : null}
    </div> : null}
    {hooks.length ? <Group title="After tools">
      {hooks.map((hook, index) => <Row key={`${hook.tool}:${hook.command}:${index}`} label={<span className="setting-label rule-text">{hook.command}</span>} help={hook.tool === "*" ? "After every tool" : `After ${hook.tool}`}>
        <button type="button" className="ghost-btn small" aria-label={`Remove hook after ${hook.tool}`} onClick={() => onChange(hooks.filter((_, kept) => kept !== index))}>Remove</button>
      </Row>)}
    </Group> : null}
    <Group title="New hook" label="Post-tool hooks" dataSection="new-hook" footer="Hooks run in the workspace sandbox with no network. Their output is shown as a notice and passed back to the agent, and a failing hook never fails the turn.">
      <form className="settings-form" onSubmit={(event) => { event.preventDefault(); add(); }}>
        <div className="settings-form-grid">
          <div className="field"><label htmlFor="hook-tool">After the tool</label><input id="hook-tool" aria-label="Tool to run a hook after" value={tool} placeholder="edit_file, or * for any" maxLength={HARNESS_HOOK_TOOL_LENGTH} spellCheck={false} disabled={full} onChange={(event) => { setTool(event.target.value); setProblem(null); }} /></div>
          <div className="field"><label htmlFor="hook-command">Run</label><input id="hook-command" aria-label="Command to run after the tool" value={command} placeholder="npm run format" maxLength={HARNESS_HOOK_COMMAND_LENGTH} spellCheck={false} disabled={full} onChange={(event) => { setCommand(event.target.value); setProblem(null); }} /></div>
        </div>
        <div className="settings-form-foot">
          {problem ? <p className="settings-error" role="alert">{problem}</p> : full ? <p className="settings-hint" role="status">The list holds {HARNESS_HOOK_LIMIT} hooks. Remove one to add another.</p> : <span />}
          <button type="submit" className="secondary small" disabled={full}>Add hook</button>
        </div>
      </form>
    </Group>
  </>;
}
