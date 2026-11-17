import { useState } from "react";
import { HARNESS_HOOK_COMMAND_LENGTH, HARNESS_HOOK_LIMIT, HARNESS_HOOK_TOOL_LENGTH, harnessHookProblem } from "../lib/harnessHooks";
import type { UserHook } from "../lib/types";
import { SectionHead } from "./SettingsSection";

/**
 * Settings → Permissions: post-tool hooks for the built-in agent. Each runs a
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
    <SectionHead title="Hooks" help="A command run after a matching tool finishes." />
    {syncError ? <div className="settings-note danger" role="alert">
      <p>{syncError}</p>
      {onRetry ? <button type="button" className="text-btn" onClick={onRetry}>Retry applying hooks</button> : null}
    </div> : null}
    <section className="settings-card permission-rules" aria-label="Post-tool hooks">
      {hooks.length ? <ul>
        {hooks.map((hook, index) => <li key={`${hook.tool}:${hook.command}:${index}`}>
          <span><strong>{hook.tool}</strong> → {hook.command}</span>
          <button type="button" className="ghost-btn small" aria-label={`Remove hook after ${hook.tool}`} onClick={() => onChange(hooks.filter((_, kept) => kept !== index))}>Remove</button>
        </li>)}
      </ul> : null}
      <form onSubmit={(event) => { event.preventDefault(); add(); }}>
        <div className="permission-rule-form">
          <input aria-label="Tool to run a hook after" value={tool} placeholder="edit_file (or * for every tool)" maxLength={HARNESS_HOOK_TOOL_LENGTH} spellCheck={false} disabled={full} onChange={(event) => { setTool(event.target.value); setProblem(null); }} />
          <input aria-label="Command to run after the tool" value={command} placeholder="npm run format" maxLength={HARNESS_HOOK_COMMAND_LENGTH} spellCheck={false} disabled={full} onChange={(event) => { setCommand(event.target.value); setProblem(null); }} />
          <button type="submit" className="secondary small" disabled={full}>Add hook</button>
        </div>
        {problem ? <p className="settings-note danger" role="alert">{problem}</p> : null}
        {full ? <p className="settings-note" role="status">The list holds {HARNESS_HOOK_LIMIT} hooks. Remove one to add another.</p> : null}
      </form>
    </section>
    <p className="settings-note">Hooks run in the workspace sandbox with no network, after the tool finishes. Their output is shown as a notice and passed back to the agent; the command itself is not. A failing hook never fails the turn. Use * to run after every tool.</p>
  </>;
}