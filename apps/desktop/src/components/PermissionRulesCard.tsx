import { useSettingsPrefill } from "../lib/settingsPrefill";
import { useId, useState } from "react";
import { ChevronRight, X } from "lucide-react";
import { DEFAULT_PROTECTED_PATHS, HARNESS_RULE_LENGTH, HARNESS_RULE_LIMIT, PROTECTED_PATH_LENGTH, PROTECTED_PATH_LIMIT, effectiveProtectedPaths, harnessRuleProblem, protectedPathProblem } from "../lib/permissionRules";
import type { PermissionRule, PermissionRuleEffect, Workspace } from "../lib/types";
import { Group, SettingRow } from "./SettingsSection";
import { SelectMenu } from "./SelectMenu";

const EXAMPLES = "Bash(npm test) · Bash(npm run *) · Read(.env) · WebFetch(docs.example.com) · WebSearch · Mcp(github) · Network";

/**
 * Settings → Permissions: the user's own allow and deny lists for the built-in
 * agent. The harness reads the syntax and answers with the rules it could not
 * parse; those are shown here and ignored there, never widened into a grant.
 */
export function PermissionRulesCard({ rules, onChange, workspaces, workspaceRules, onWorkspaceChange, problems, syncError, onRetry }: {
  rules: PermissionRule[];
  onChange: (rules: PermissionRule[]) => void;
  workspaces: Pick<Workspace, "path" | "name">[];
  workspaceRules: Record<string, PermissionRule[]>;
  onWorkspaceChange: (path: string, rules: PermissionRule[]) => void;
  problems: string[];
  syncError?: string | null;
  onRetry?: () => void;
}) {
  const id = useId();
  // A lesson's draft rule opens on its workspace's scope, waiting in the deny list (Differentiation 7.2).
  const draft = useSettingsPrefill()?.rule;
  const [selection, setSelection] = useState(() => (draft && workspaces.some((entry) => entry.path === draft.workspacePath) ? draft.workspacePath : ""));
  const workspace = workspaces.find((entry) => entry.path === selection);
  const scope = workspace?.path ?? "";
  const current = scope ? workspaceRules[scope] ?? [] : rules;
  const change = (next: PermissionRule[]) => scope ? onWorkspaceChange(scope, next) : onChange(next);
  return <>
    <Group label="Rule scope" dataSection="rule-scope">
      <SettingRow label={<label htmlFor={id}>Rules for</label>} help={workspace ? `${workspace.path}, including its worktree threads. Rules for all workspaces still apply.` : "Every thread follows these. Choose a workspace to add rules only there."}>
        <SelectMenu id={id} ariaLabel="Rules for" value={scope} placeholder="All workspaces" options={[
          { value: "", label: "All workspaces", description: "Global rules" },
          ...workspaces.map((entry) => ({ value: entry.path, label: entry.name, description: entry.path })),
        ]} onChange={setSelection} />
      </SettingRow>
    </Group>
    <RuleList effect="allow" title="Always allow" help="Skips the question for the commands, web calls and MCP tools it names. A risky command still asks, and the danger checks still run." placeholder="Bash(npm test)" rules={current} onChange={change} key={`${scope}:allow`} />
    <RuleList effect="deny" title="Never allow" help="Refused in every mode, Turbo included. A deny always wins." placeholder="Edit(.env)" rules={current} onChange={change} key={`${scope}:deny`} initialText={draft && draft.workspacePath === scope ? draft.rule : undefined} />
    {syncError ? <div className="settings-error" role="alert">
      <p>{syncError}</p>
      {onRetry ? <button type="button" className="text-btn" onClick={onRetry}>Retry applying rules</button> : null}
    </div> : null}
    {problems.length ? <div className="settings-error" role="alert">
      <strong>The agent could not use {problems.length === 1 ? "this rule" : `${problems.length} rules`}.</strong>
      <ul>{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>
      <span>They are ignored until you fix them. Nothing was widened to make them work.</span>
    </div> : null}
    <details className="settings-disclosure">
      <summary><ChevronRight size={13} aria-hidden="true" />How to write a rule</summary>
      <p>Write a rule as Tool(pattern): {EXAMPLES}. A path — Edit(.env), Read(.env), Edit(src/**) — is deny-only: edits already run in Ask and Auto, and reads never ask. A Read rule also keeps search out of the file. Network is allow-only. A Bash rule may end in * to cover a command prefix. Edit rules cover built-in edits; commands can still change those files. Rules cannot inspect commands run indirectly by other programs.</p>
    </details>
  </>;
}

function RuleList({ effect, title, help, placeholder, rules, onChange, initialText }: {
  effect: PermissionRuleEffect;
  title: string;
  help: string;
  placeholder: string;
  rules: PermissionRule[];
  onChange: (rules: PermissionRule[]) => void;
  /** A drafted rule waiting to be checked and added. */
  initialText?: string;
}) {
  const id = useId();
  const [text, setText] = useState(initialText ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const mine = rules.filter((entry) => entry.effect === effect);
  const full = rules.length >= HARNESS_RULE_LIMIT;
  const add = () => {
    const rule = text.trim();
    const issue = harnessRuleProblem(rule);
    if (issue) { setProblem(issue); return; }
    if (mine.some((entry) => entry.rule === rule)) { setProblem("That rule is already in this list."); return; }
    if (full) { setProblem(`At most ${HARNESS_RULE_LIMIT} rules across both lists.`); return; }
    onChange([...rules, { effect, rule }]);
    setText("");
    setProblem(null);
  };
  return <Group title={<span className="rule-title"><span className={`rule-effect ${effect}`} aria-hidden="true" />{title}</span>} label={title} footer={help} className="chip-card">
    {mine.length ? <ul className="chip-list">
      {mine.map((entry) => <li key={entry.rule} className="path-chip">
        <code>{entry.rule}</code>
        <button type="button" className="chip-remove" aria-label={`Remove ${entry.rule} from ${title}`} onClick={() => onChange(rules.filter((kept) => !(kept.effect === effect && kept.rule === entry.rule)))}><X size={11} aria-hidden="true" /></button>
      </li>)}
    </ul> : <p className="chip-empty">No rules yet.</p>}
    <form className="chip-form" onSubmit={(event) => { event.preventDefault(); add(); }}>
      <input id={id} aria-label={`Add a rule to ${title}`} value={text} placeholder={placeholder} maxLength={HARNESS_RULE_LENGTH} spellCheck={false} disabled={full} onChange={(event) => { setText(event.target.value); setProblem(null); }} />
      <button type="submit" className="secondary small" aria-label={`Add rule to ${title}`} disabled={full}>Add</button>
    </form>
    {problem ? <p className="settings-error chip-problem" role="alert">{problem}</p> : null}
    {full ? <p className="settings-hint chip-problem" role="status">Both lists hold {HARNESS_RULE_LIMIT} rules. Remove one to add another.</p> : null}
  </Group>;
}

/**
 * Settings → Permissions: files the built-in agent must ask about before each
 * change, in every mode, and that its shell cannot write. `undefined` means
 * the defaults, so a later default reaches everyone who never changed the list.
 */
export function ProtectedPathsCard({ paths, onChange }: { paths: string[] | undefined; onChange: (paths: string[] | undefined) => void }) {
  const id = useId();
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const current = effectiveProtectedPaths(paths);
  const isDefault = current.length === DEFAULT_PROTECTED_PATHS.length && current.every((path, index) => path === DEFAULT_PROTECTED_PATHS[index]);
  const full = current.length >= PROTECTED_PATH_LIMIT;
  const save = (next: string[]) => onChange(next.length === DEFAULT_PROTECTED_PATHS.length && next.every((path, index) => path === DEFAULT_PROTECTED_PATHS[index]) ? undefined : next);
  const add = () => {
    const path = text.trim();
    const issue = protectedPathProblem(path);
    if (issue) { setProblem(issue); return; }
    if (current.includes(path)) { setProblem("That path is already protected."); return; }
    if (full) { setProblem(`At most ${PROTECTED_PATH_LIMIT} protected paths.`); return; }
    save([...current, path]);
    setText("");
    setProblem(null);
  };
  return <Group title="Protected" label="Protected files" className="chip-card"
    action={isDefault ? undefined : <button type="button" className="text-btn" onClick={() => save([...DEFAULT_PROTECTED_PATHS])}>Restore defaults</button>}
    footer="A name such as .env or *.pem matches in any folder; a path with a slash starts at the workspace folder, and folder/** covers everything inside. Files in node_modules aren’t protected. Git’s own files (.git) are always off-limits.">
    <ul className="chip-list">
      {current.map((path) => <li key={path} className="path-chip">
        <code>{path}</code>
        <button type="button" className="chip-remove" aria-label={`Stop protecting ${path}`} onClick={() => save(current.filter((kept) => kept !== path))}><X size={11} aria-hidden="true" /></button>
      </li>)}
    </ul>
    <form className="chip-form" onSubmit={(event) => { event.preventDefault(); add(); }}>
      <input id={id} aria-label="Add a protected path" value={text} placeholder="config/secrets/**" maxLength={PROTECTED_PATH_LENGTH} spellCheck={false} disabled={full} onChange={(event) => { setText(event.target.value); setProblem(null); }} />
      <button type="submit" className="secondary small" disabled={full}>Add path</button>
    </form>
    {problem ? <p className="settings-error chip-problem" role="alert">{problem}</p> : null}
    {full ? <p className="settings-hint chip-problem" role="status">{PROTECTED_PATH_LIMIT} paths are protected. Remove one to add another.</p> : null}
  </Group>;
}
