import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Archive, ArchiveRestore, Bell, Clock, CodeXml, Keyboard, ListStart, Mic, Search, Slash, Trash2, X } from "lucide-react";
import { customCommandProblem } from "../lib/composerText";
import { modelFor } from "../lib/effort";
import { describeError } from "../lib/errors";
import { humanizeModelLabel, humanizeProvider, isMacPlatform, relativeTime, shortcutLabel, worktreeRemovalNote } from "../lib/format";
import { FIXED_SHORTCUTS, REMAPPABLE, SHORTCUT_IDS, bindingFor, bindingProblem, chordLabel, chordOf, type ShortcutId, type ShortcutOverrides } from "../lib/shortcuts";
import { currentWorkspace, useAppStore } from "../lib/store";
import { STATUS_LINE_FIELDS, STATUS_LINE_FIELD_LABELS, normalizeStatusLineCommand, normalizeStatusLineFields, statusLineCommandProblem, type StatusLineField } from "../lib/statusLine";
import { EDITOR_CHOICES, EDITOR_LABELS, type CustomCommand, type EditorChoice, type Model } from "../lib/types";
import { AgentMark, ModelIcon } from "./AgentPicker";
import { TerminalGlyph } from "./Glyph";
import { SelectMenu, type SelectMenuOption } from "./SelectMenu";
import { Group, NavRow, Row, SwitchRow } from "./SettingsSection";
import type { SettingsPageProps } from "./SettingsModal";

const modelKey = (model: { modelId: string; providerId?: string }) => JSON.stringify([model.providerId ?? "", model.modelId]);

/** Settings → General: the everyday preferences, with lists one level down. */
export function GeneralPage({ draft, edit, view, push }: SettingsPageProps) {
  if (view === "archived") return <ArchivedThreads />;
  if (view === "commands") return <CustomCommands commands={draft.customCommands ?? []} onChange={(customCommands) => edit({ customCommands })} />;
  if (view === "shortcuts") return <ShortcutsList overrides={draft.shortcutOverrides ?? {}} onChange={(shortcutOverrides) => edit({ shortcutOverrides })} />;
  return <GeneralRoot draft={draft} edit={edit} push={push} />;
}

function GeneralRoot({ draft, edit, push }: Pick<SettingsPageProps, "draft" | "edit" | "push">) {
  const s = useAppStore(useShallow((state) => ({
    listSince: state.listSince,
    setListSince: state.setListSince,
    selectWorkspace: state.selectWorkspace,
    archivedCount: state.threads.filter((thread) => thread.archived).length,
  })));
  const commands = draft.customCommands?.length ?? 0;
  const remapped = Object.keys(draft.shortcutOverrides ?? {}).length;
  return <>
    <Group label="Workspace" dataSection="workspace">
      <Row setting="editor" icon={<CodeXml size={16} />} label={<label htmlFor="editor-choice">Open files in</label>} help="Used by Open file in Changes, Files and the task monitor.">
        <SelectMenu id="editor-choice" ariaLabel="Open files in" value={draft.editor ?? "default"} placeholder="System default" options={EDITOR_CHOICES.map((id) => ({ value: id, label: EDITOR_LABELS[id] }))} onChange={(value) => edit({ editor: value as EditorChoice })} />
      </Row>
      <SwitchRow setting="notifications" icon={<Bell size={16} />} label="Notifications" help="When a turn finishes or needs you while you’re elsewhere." checked={draft.notifications !== false} onChange={(on) => edit({ notifications: on })} />
      <SwitchRow setting="terminal" icon={<TerminalGlyph size={16} />} label="Terminal" help="The integrated terminal beside the thread. The agent’s own commands follow your Permissions settings either way." checked={draft.disableTerminal !== true} onChange={(on) => edit({ disableTerminal: !on })} />
    </Group>

    <Group title="Threads" dataSection="threads">
      <Row setting="list-since" icon={<Clock size={16} />} label={<label htmlFor="list-since">Show threads from</label>} help="A shorter window keeps very long histories quick to load.">
        <SelectMenu id="list-since" ariaLabel="Show threads from" value={s.listSince ?? "all"} placeholder="All time"
          options={[{ value: "all", label: "All time" }, { value: "month", label: "Last month" }, { value: "week", label: "Last week" }, { value: "day", label: "Last day" }]}
          onChange={(value) => {
            s.setListSince(value === "all" ? null : value as "day" | "week" | "month");
            const workspace = currentWorkspace(useAppStore.getState());
            if (workspace) void s.selectWorkspace(workspace.id);
          }} />
      </Row>
      <NavRow setting="archived" icon={<Archive size={16} />} label="Archived threads" value={s.archivedCount ? String(s.archivedCount) : "None"} onClick={() => push("archived")} />
    </Group>

    <Group title="Composer" dataSection="composer">
      <SwitchRow setting="suggestions" icon={<ListStart size={16} />} label="Starter suggestions" help="Suggests prompts from file names, the branch and thread titles. Uses your provider, at most once a minute per workspace." checked={draft.suggestionsEnabled === true} onChange={(on) => edit({ suggestionsEnabled: on })} />
      <SwitchRow setting="dictation" icon={<Mic size={16} />} label="Dictation" help="Shows the microphone button in the composer where the platform can listen. Audio stays on this Mac and never goes to a model provider." checked={draft.dictationEnabled !== false} onChange={(on) => edit({ dictationEnabled: on })} />
      <StatusLineRows
        fields={draft.statusLineFields ?? []}
        command={draft.statusLineCommand ?? ""}
        onChange={(statusLineFields) => edit({ statusLineFields })}
        onCommandChange={(statusLineCommand) => edit({ statusLineCommand })}
      />
      {draft.suggestionsEnabled ? <SuggestionModelRow modelId={draft.suggestionsModelId} onChange={(suggestionsModelId) => edit({ suggestionsModelId })} /> : null}
      <NavRow setting="commands" icon={<Slash size={16} />} label="Slash commands" value={commands ? String(commands) : "None"} onClick={() => push("commands")} />
      <NavRow setting="shortcuts" icon={<Keyboard size={16} />} label="Keyboard shortcuts" value={remapped ? `${remapped} changed` : undefined} onClick={() => push("shortcuts")} />
    </Group>
  </>;
}

/** One switch per status-line field plus an optional sandboxed command, under a single heading row. */
function StatusLineRows({
  fields,
  command,
  onChange,
  onCommandChange,
}: {
  fields: StatusLineField[];
  command: string;
  onChange: (fields: StatusLineField[]) => void;
  onCommandChange: (command: string | undefined) => void;
}) {
  const enabled = normalizeStatusLineFields(fields);
  const savedCommand = normalizeStatusLineCommand(command);
  const [commandDraft, setCommandDraft] = useState(command);
  useEffect(() => { setCommandDraft(command); }, [command]);
  const problem = statusLineCommandProblem(commandDraft);
  const toggle = (field: StatusLineField, on: boolean) => onChange(normalizeStatusLineFields(on ? [...enabled, field] : enabled.filter((kept) => kept !== field)));
  const commitCommand = (raw: string) => {
    if (statusLineCommandProblem(raw) !== null) return;
    const next = normalizeStatusLineCommand(raw);
    setCommandDraft(next ?? "");
    if (next !== savedCommand) onCommandChange(next);
  };
  const summary = enabled.length
    ? `${enabled.length + (savedCommand ? 1 : 0)} shown`
    : savedCommand ? "Command" : "Hidden";
  return <>
    <Row setting="status-line" icon={<ListStart size={16} />} label="Status line" help="Known fields shown in the composer's status row. A field with no value yet shows a dash.">
      <span className="settings-hint">{summary}</span>
    </Row>
    {STATUS_LINE_FIELDS.map((field) => <SwitchRow key={field} setting={`status-line-${field}`} label={STATUS_LINE_FIELD_LABELS[field]} checked={enabled.includes(field)} onChange={(on) => toggle(field, on)} />)}
    <Row
      setting="status-line-command"
      className="is-nested"
      label={<label htmlFor="status-line-command">Status command</label>}
      help={problem ? <span className="settings-error" role="alert">{problem}</span> : "Optional shell command run offline in this workspace (3 s timeout, 120-char first line). Failing commands show a dash."}
    >
      <input
        id="status-line-command"
        aria-label="Status command"
        value={commandDraft}
        placeholder="git rev-parse --short HEAD"
        spellCheck={false}
        onChange={(event) => setCommandDraft(event.target.value)}
        onBlur={() => commitCommand(commandDraft)}
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); commitCommand(commandDraft); }
        }}
      />
      {savedCommand || commandDraft.trim() ? (
        <button type="button" className="text-btn" onClick={() => { setCommandDraft(""); if (savedCommand) onCommandChange(undefined); }}>Clear</button>
      ) : null}
    </Row>
  </>;
}

/** The model that writes starter suggestions; "Cheapest available" leaves the choice to the store. */
function SuggestionModelRow({ modelId, onChange }: { modelId?: string; onChange: (modelId: string | undefined) => void }) {
  const loadModelCatalog = useAppStore((state) => state.loadModelCatalog);
  const [catalog, setCatalog] = useState<{ models: Model[]; loading: boolean; error: string | null }>({ models: [], loading: true, error: null });
  useEffect(() => {
    let live = true;
    void loadModelCatalog("harness").then(
      (models) => { if (live) setCatalog({ models, loading: false, error: null }); },
      (error) => { if (live) setCatalog({ models: [], loading: false, error: describeError("Could not load the built-in agent’s models", error) }); },
    );
    return () => { live = false; };
  }, [loadModelCatalog]);
  const models = catalog.models.filter((model) => !model.unavailable);
  const selected = modelFor(catalog.models, { modelId });
  const options: SelectMenuOption[] = [
    { value: "", label: "Cheapest available", description: "The lowest-cost model in your library" },
    ...models.map((model) => ({
      value: modelKey(model),
      label: humanizeModelLabel(model.modelId, model.displayLabel),
      description: [humanizeProvider(model.providerId), model.cost?.input ? `${model.cost.input}/M in` : ""].filter(Boolean).join(" · "),
      icon: <ModelIcon modelId={model.modelId} providerId={model.providerId} size={18} fallback={<AgentMark size={18} />} />,
    })),
  ];
  const value = modelId ? modelKey(selected ?? { modelId }) : "";
  if (value && !options.some((option) => option.value === value)) {
    options.push({ value, label: humanizeModelLabel(modelId ?? value), description: selected ? "Not in your model library" : "Saved selection · not in the current catalog" });
  }
  const byKey = new Map(models.map((model) => [modelKey(model), model]));
  return <Row setting="suggestions-model" className="is-nested" label={<label htmlFor="suggestions-model">Suggestion model</label>} help={catalog.error ?? undefined}>
    <SelectMenu id="suggestions-model" ariaLabel="Suggestion model" icon={modelId && selected ? <ModelIcon modelId={selected.modelId} providerId={selected.providerId} size={15} fallback={<AgentMark size={15} />} /> : undefined} value={value} placeholder={catalog.loading ? "Loading models…" : "Cheapest available"} options={options} disabled={catalog.loading}
      onChange={(picked) => { const model = byKey.get(picked); if (model) onChange(model.modelId); else if (!picked) onChange(undefined); }} />
  </Row>;
}

function ArchivedThreads() {
  const s = useAppStore(useShallow((state) => ({
    threads: state.threads,
    workspaces: state.workspaces,
    archiveThread: state.archiveThread,
    deleteThread: state.deleteThread,
    confirm: state.confirm,
  })));
  const archived = s.threads.filter((thread) => thread.archived).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const deleteAll = () => {
    const count = archived.length;
    void s.confirm({ title: `Delete ${count} archived thread${count === 1 ? "" : "s"} from Glitter?`, body: ["Their saved conversations and delegated conversations are permanently deleted. This cannot be undone.", worktreeRemovalNote(s.threads, archived.map((thread) => thread.sessionId))].filter(Boolean).join(" "), confirmLabel: "Delete all", danger: true }).then((ok) => {
      if (ok) for (const thread of archived) s.deleteThread(thread.sessionId);
    });
  };
  if (!archived.length) return <Group label="Archived threads"><div className="settings-empty-row"><Archive size={18} aria-hidden="true" /><span>Archived threads will appear here.</span></div></Group>;
  return <Group title={`${archived.length} archived`} action={<button type="button" className="text-btn danger-text" onClick={deleteAll}>Delete all</button>}>
    {archived.map((thread) => {
      const workspace = s.workspaces.find((item) => item.path === thread.workspacePath);
      return <Row key={thread.sessionId} icon={<AgentMark size={22} />} label={thread.title} help={`${workspace?.name ?? thread.workspacePath} · ${relativeTime(thread.updatedAt)}`}>
        <button type="button" className="ghost-btn small" onClick={() => s.archiveThread(thread.sessionId, false)}><ArchiveRestore size={12} aria-hidden="true" />Restore</button>
        <button type="button" className="icon-btn small danger-hover" aria-label={`Delete ${thread.title}`} data-tooltip="Delete" data-tooltip-align="end" onClick={() => {
          void s.confirm({ title: `Delete “${thread.title}” from Glitter?`, body: ["Its saved conversation and delegated conversations are permanently deleted. This cannot be undone.", worktreeRemovalNote(s.threads, [thread.sessionId])].filter(Boolean).join(" "), confirmLabel: "Delete", danger: true }).then((ok) => { if (ok) void s.deleteThread(thread.sessionId); });
        }}><Trash2 size={13} aria-hidden="true" /></button>
      </Row>;
    })}
  </Group>;
}

/** Prompt templates offered in the slash menu. Each change saves at once. */
function CustomCommands({ commands, onChange }: { commands: CustomCommand[]; onChange: (commands: CustomCommand[]) => void }) {
  const [form, setForm] = useState<CustomCommand>({ name: "", description: "", body: "" });
  const [problem, setProblem] = useState<string | null>(null);
  const add = () => {
    const next = { name: form.name.trim().replace(/^\//, ""), description: form.description.trim(), body: form.body };
    const issue = customCommandProblem(next, commands);
    setProblem(issue);
    if (issue) return;
    onChange([...commands, next]);
    setForm({ name: "", description: "", body: "" });
  };
  return <>
    {commands.length ? <Group title="Your commands">
      {commands.map((command) => <Row key={command.name} label={<span className="setting-label command-name">/{command.name}</span>} help={command.description || undefined}>
        <button type="button" className="ghost-btn small" aria-label={`Remove /${command.name}`} onClick={() => onChange(commands.filter((entry) => entry.name !== command.name))}>Remove</button>
      </Row>)}
    </Group> : null}
    <Group title="New command" className="settings-form-card" dataSection="new-command">
      <form className="settings-form" aria-label="Custom commands" onSubmit={(event) => { event.preventDefault(); add(); }}>
        <div className="settings-form-grid">
          <div className="field"><label htmlFor="custom-command-name">Name</label><input id="custom-command-name" value={form.name} placeholder="standup" maxLength={33} spellCheck={false} onChange={(event) => setForm({ ...form, name: event.target.value })} /></div>
          <div className="field"><label htmlFor="custom-command-description">Description (optional)</label><input id="custom-command-description" value={form.description} placeholder="Summarize yesterday’s work" maxLength={120} onChange={(event) => setForm({ ...form, description: event.target.value })} /></div>
        </div>
        <div className="field"><label htmlFor="custom-command-body">Prompt</label><textarea id="custom-command-body" rows={3} value={form.body} placeholder="Summarize the commits since $ARGUMENTS as a standup update." maxLength={8000} onChange={(event) => setForm({ ...form, body: event.target.value })} /></div>
        <div className="settings-form-foot">
          {problem ? <p className="settings-error" role="alert">{problem}</p> : <span />}
          <button type="submit" className="secondary small">Add command</button>
        </div>
      </form>
    </Group>
  </>;
}

const SHORTCUT_GROUPS = ["General", "Threads", "Composer", "Approvals"] as const;
/** "⇧] / ⇧[" becomes "⌘⇧] / ⌘⇧[": every alternative gets the platform modifier. */
const shortcutChord = (keys: string) => keys.split(" / ").map((key) => shortcutLabel(key)).join(" / ");

/**
 * Every shortcut, grouped. Rebindable ones take a new chord on the next key
 * press after Change; the rest are listed for reference. A change saves at once.
 */
function ShortcutsList({ overrides, onChange }: { overrides: ShortcutOverrides; onChange: (overrides: ShortcutOverrides) => void }) {
  const [capturing, setCapturing] = useState<ShortcutId | null>(null);
  const [problem, setProblem] = useState<{ id: ShortcutId; text: string } | null>(null);
  const [filter, setFilter] = useState("");
  const mac = isMacPlatform();
  const needle = filter.trim().toLowerCase();
  const bind = (id: ShortcutId, chord: string) => {
    const issue = chord === REMAPPABLE[id].chord ? null : bindingProblem(id, chord, overrides);
    if (issue) { setProblem({ id, text: issue }); return; }
    const next = { ...overrides };
    if (chord === REMAPPABLE[id].chord) delete next[id]; else next[id] = chord;
    onChange(next);
    setProblem(null);
    setCapturing(null);
  };
  const reset = (id: ShortcutId) => {
    // Going back to the default can collide with a chord another action was moved onto.
    const issue = bindingProblem(id, REMAPPABLE[id].chord, overrides);
    if (issue) { setProblem({ id, text: issue }); return; }
    const next = { ...overrides };
    delete next[id];
    onChange(next);
    setProblem(null);
  };
  const matches = (label: string, keys: string, group: string) => !needle || label.toLowerCase().includes(needle) || keys.toLowerCase().includes(needle) || group.toLowerCase().includes(needle);
  const groups = SHORTCUT_GROUPS.map((group) => ({
    group,
    remappable: SHORTCUT_IDS.filter((id) => REMAPPABLE[id].group === group && matches(REMAPPABLE[id].label, bindingFor(id, overrides), group)),
    fixed: FIXED_SHORTCUTS.filter((shortcut) => shortcut.group === group && matches(shortcut.label, shortcut.keys, group)),
  })).filter(({ remappable, fixed }) => remappable.length || fixed.length);
  return <>
    <div className="settings-toolbar">
      <div className="search-field">
        <Search size={13} aria-hidden="true" />
        <input aria-label="Filter shortcuts" placeholder="Filter by action or key" value={filter} onChange={(event) => setFilter(event.target.value)} />
        {filter ? <button type="button" className="search-clear" aria-label="Clear shortcut filter" onClick={() => setFilter("")}><X size={12} aria-hidden="true" /></button> : null}
      </div>
      {Object.keys(overrides).length ? <button type="button" className="ghost-btn small" onClick={() => { onChange({}); setProblem(null); setCapturing(null); }}>Reset all</button> : null}
    </div>
    {groups.map(({ group, remappable, fixed }) => <Group key={group} title={group} label={`${group} shortcuts`}>
      {remappable.map((id) => <Row key={id} setting={`shortcut-${id}`} className="shortcut-row" label={REMAPPABLE[id].label} help={problem?.id === id ? <span className="settings-error" role="alert">{problem.text}</span> : undefined}>
        {capturing === id
          ? <button type="button" className="shortcut-capture" autoFocus aria-label={`Press the new shortcut for ${REMAPPABLE[id].label}`} onBlur={() => setCapturing(null)} onKeyDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
              if (event.key === "Escape") { setCapturing(null); setProblem(null); return; }
              const chord = chordOf(event.nativeEvent);
              if (chord) bind(id, chord);
            }}>Press keys…</button>
          : <>
              {overrides[id] ? <button type="button" className="text-btn" aria-label={`Reset ${REMAPPABLE[id].label} to its default`} onClick={() => reset(id)}>Reset</button> : null}
              <button type="button" className="shortcut-key" aria-label={`Change the shortcut for ${REMAPPABLE[id].label}`} data-tooltip="Change" onClick={() => { setProblem(null); setCapturing(id); }}><kbd>{chordLabel(bindingFor(id, overrides), mac)}</kbd></button>
            </>}
      </Row>)}
      {fixed.map((shortcut) => <Row key={`${shortcut.label}${shortcut.keys}`} className="shortcut-row is-fixed" label={shortcut.label}><kbd>{shortcut.plain ? shortcut.keys : shortcutChord(shortcut.keys)}</kbd></Row>)}
    </Group>)}
    {!groups.length ? <p className="settings-empty-line" role="status">No shortcuts match “{filter.trim()}”.</p> : null}
  </>;
}
