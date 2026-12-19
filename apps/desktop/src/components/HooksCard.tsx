import { useState } from "react";
import { HARNESS_HOOK_COMMAND_LENGTH, HARNESS_HOOK_LIMIT, HARNESS_HOOK_TOOL_LENGTH, harnessHookProblem } from "../lib/harnessHooks";
import type { UserHook } from "../lib/types";
import { Group, Row } from "./SettingsSection";

/**
 * Settings → Agent: hooks for the built-in agent. A post-tool hook runs a
 * shell command in the workspace sandbox after a matching tool finishes; its
 * output is a notice and a failing hook never fails the turn. A pre-tool hook
 * runs before the call executes with the frozen call as JSON on stdin: exit 0
 * allows it, exit 2 or a `{"decision":"block"}` verdict blocks it with the
 * hook's output as the reason.
 */
export function HooksCard({ hooks, onChange, syncError, onRetry }: {
  hooks: UserHook[];
  onChange: (hooks: UserHook[]) => void;
  syncError?: string | null;
  onRetry?: () => void;
}) {
  const [tool, setTool] = useState("");
  const [command, setCommand] = useState("");
  const [when, setWhen] = useState<"pre" | "post">("post");
  const [problem, setProblem] = useState<string | null>(null);
  const full = hooks.length >= HARNESS_HOOK_LIMIT;
  const add = () => {
    const timing = when === "pre" ? { when } : {};
    const next = { tool: tool.trim(), command: command.trim(), ...timing };
    const issue = harnessHookProblem(next);
    if (issue) { setProblem(issue); return; }
    if (hooks.some((hook) => hook.tool === next.tool && hook.command === next.command && (hook.when ?? "post") === when)) { setProblem("That hook is already in the list."); return; }
    if (full) { setProblem(`At most ${HARNESS_HOOK_LIMIT} hooks.`); return; }
    onChange([...hooks, next]);
    setTool("");
    setCommand("");
    setProblem(null);
  };
  const pre = hooks.filter((hook) => hook.when === "pre");
  const post = hooks.filter((hook) => (hook.when ?? "post") === "post");
  const remove = (hook: UserHook) => onChange(hooks.filter((kept) => kept !== hook));
  return <>
    {syncError ? <div className="settings-error" role="alert">
      <p>{syncError}</p>
      {onRetry ? <button type="button" className="text-btn" onClick={onRetry}>Retry applying hooks</button> : null}
    </div> : null}
    {pre.length ? <Group title="Before tools">
      {pre.map((hook, index) => <Row key={`pre:${hook.tool}:${hook.command}:${index}`} label={<span className="setting-label rule-text">{hook.command}</span>} help={hook.tool === "*" ? "Before every tool; exit 2 blocks" : `Before ${hook.tool}; exit 2 blocks`}>
        <button type="button" className="ghost-btn small" aria-label={`Remove hook before ${hook.tool}`} onClick={() => remove(hook)}>Remove</button>
      </Row>)}
    </Group> : null}
    {post.length ? <Group title="After tools">
      {post.map((hook, index) => <Row key={`post:${hook.tool}:${hook.command}:${index}`} label={<span className="setting-label rule-text">{hook.command}</span>} help={hook.tool === "*" ? "After every tool" : `After ${hook.tool}`}>
        <button type="button" className="ghost-btn small" aria-label={`Remove hook after ${hook.tool}`} onClick={() => remove(hook)}>Remove</button>
      </Row>)}
    </Group> : null}
    <Group title="New hook" label="Tool hooks" dataSection="new-hook" footer="Hooks run in the workspace sandbox with no network. A post-tool hook's output is a notice and a failing hook never fails the turn. A pre-tool hook receives the tool call as JSON on stdin: exit 0 allows it, exit 2 blocks it with the output as the reason, and a hook that cannot run blocks instead of waving the call through.">
      <form className="settings-form" onSubmit={(event) => { event.preventDefault(); add(); }}>
        <div className="settings-form-grid">
          <div className="field"><label htmlFor="hook-tool">{when === "pre" ? "Before the tool" : "After the tool"}</label><input id="hook-tool" aria-label={when === "pre" ? "Tool to run a hook before" : "Tool to run a hook after"} value={tool} placeholder="edit_file, or * for any" maxLength={HARNESS_HOOK_TOOL_LENGTH} spellCheck={false} disabled={full} onChange={(event) => { setTool(event.target.value); setProblem(null); }} /></div>
          <div className="field"><label htmlFor="hook-command">Run</label><input id="hook-command" aria-label={when === "pre" ? "Command to run before the tool" : "Command to run after the tool"} value={command} placeholder={when === "pre" ? "exit 2 if the call is unsafe" : "npm run format"} maxLength={HARNESS_HOOK_COMMAND_LENGTH} spellCheck={false} disabled={full} onChange={(event) => { setCommand(event.target.value); setProblem(null); }} /></div>
          <div className="field"><label htmlFor="hook-when">When</label><select id="hook-when" aria-label="Run the hook before or after the tool" value={when} disabled={full} onChange={(event) => { setWhen(event.target.value === "pre" ? "pre" : "post"); setProblem(null); }}><option value="post">After the tool</option><option value="pre">Before the tool</option></select></div>
        </div>
        <div className="settings-form-foot">
          {problem ? <p className="settings-error" role="alert">{problem}</p> : full ? <p className="settings-hint" role="status">The list holds {HARNESS_HOOK_LIMIT} hooks. Remove one to add another.</p> : <span />}
          <button type="submit" className="secondary small" disabled={full}>Add hook</button>
        </div>
      </form>
    </Group>
  </>;
}
