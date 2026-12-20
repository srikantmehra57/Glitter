import { useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useAppStore } from "../lib/store";
import { lessonTrend } from "../lib/lessons";
import { describeError } from "../lib/errors";
import { relativeTime } from "../lib/format";
import type { MemoryEntry, MemoryKind, MemoryScope } from "../lib/types";
import { Group, Row } from "./SettingsSection";
import { SelectMenu } from "./SelectMenu";

const KIND_OPTIONS: Array<{ value: MemoryKind; label: string }> = [
  { value: "fact", label: "Fact" },
  { value: "preference", label: "Preference" },
  { value: "workflow", label: "Workflow" },
  { value: "decision", label: "Decision" },
  { value: "pitfall", label: "Pitfall" },
];

const SCOPE_LABELS: Record<MemoryScope, string> = {
  project: "Project",
  global: "Global",
};

function MemoryRows({ entries, onDelete }: {
  entries: readonly MemoryEntry[];
  onDelete: (entry: MemoryEntry) => void;
}) {
  return <>
    {entries.map((entry) => {
      const meta = [SCOPE_LABELS[entry.scope], entry.kind, ...entry.tags, relativeTime(entry.updatedAt)].join(" · ");
      return <Row key={entry.id} className="memory-row" label={entry.title} help={<><span>{entry.content}</span><span className="memory-meta">{meta}</span></>}>
        <button type="button" className="icon-btn small danger-hover" aria-label={`Delete memory ${entry.title}`} data-tooltip="Delete" data-tooltip-align="end" onClick={() => onDelete(entry)}>
          <Trash2 size={13} aria-hidden="true" />
        </button>
      </Row>;
    })}
  </>;
}

/**
 * Settings → Agent → Memory: inspect, add, and clear durable cross-session memories
 * stored by the agent across restarts and worktrees.
 */
export function MemoryCard() {
  const s = useAppStore(useShallow((state) => ({
    selectedWorkspaceId: state.selectedWorkspaceId,
    workspaces: state.workspaces,
    memory: state.memory,
    memoryLoading: state.memoryLoading,
    memoryError: state.memoryError,
    refreshMemory: state.refreshMemory,
    saveMemoryEntry: state.saveMemoryEntry,
    deleteMemoryEntry: state.deleteMemoryEntry,
    confirm: state.confirm,
    lessonLedger: state.lessonLedger,
  })));

  const workspace = s.workspaces.find((item) => item.id === s.selectedWorkspaceId);
  const projectTrusted = s.memory?.projectTrusted ?? Boolean(workspace?.trusted);
  const [scope, setScope] = useState<MemoryScope>("global");
  const [kind, setKind] = useState<MemoryKind>("fact");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const refreshMemory = s.refreshMemory;
  useEffect(() => {
    void refreshMemory();
    // Memory is per workspace and only readable once the workspace is trusted.
  }, [s.selectedWorkspaceId, workspace?.trusted, refreshMemory]);

  useEffect(() => {
    if (!projectTrusted && scope === "project") setScope("global");
  }, [projectTrusted, scope]);

  const projectEntries = s.memory?.project ?? [];
  const globalEntries = s.memory?.global ?? [];
  const entries = [...projectEntries, ...globalEntries];

  const handleSave = async () => {
    const trimmedTitle = title.trim();
    const trimmedContent = content.trim();
    if (!trimmedTitle) { setProblem("Enter a short title for this memory."); return; }
    if (!trimmedContent) { setProblem("Enter the note to remember."); return; }
    setSaving(true);
    setProblem(null);
    try {
      await s.saveMemoryEntry({ scope, kind, title: trimmedTitle, content: trimmedContent });
      setTitle("");
      setContent("");
    } catch (error) {
      setProblem(describeError("Could not save memory", error));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = (entry: MemoryEntry) => {
    void s.deleteMemoryEntry({ scope: entry.scope, id: entry.id }).catch((error) => {
      setProblem(describeError("Could not delete memory", error));
    });
  };

  const confirmClear = (targetScope: MemoryScope, count: number) => {
    const label = targetScope === "project" ? `project memories for ${workspace?.name ?? "this workspace"}` : "global memories";
    void s.confirm({
      title: `Clear ${count} ${label}?`,
      body: "These saved notes are removed across future threads and restarts. This cannot be undone.",
      confirmLabel: "Clear all",
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      void s.deleteMemoryEntry({ scope: targetScope, clearAll: true }).catch((error) => {
        setProblem(describeError("Could not clear memories", error));
      });
    });
  };

  const scopeOptions: Array<{ value: MemoryScope; label: string }> = projectTrusted
    ? [{ value: "project", label: "Project (shared across worktrees)" }, { value: "global", label: "Global (all projects)" }]
    : [{ value: "global", label: "Global (all projects)" }];

  const clearActions = projectEntries.length || globalEntries.length ? <>
    {projectEntries.length ? <button type="button" className="text-btn danger-text" onClick={() => confirmClear("project", projectEntries.length)}>Clear project</button> : null}
    {globalEntries.length ? <button type="button" className="text-btn danger-text" onClick={() => confirmClear("global", globalEntries.length)}>Clear global</button> : null}
  </> : undefined;

  // Whether lessons are working: stuck signals before the first one against those since (Differentiation 7.2).
  const trend = workspace ? lessonTrend(s.lessonLedger, workspace.path, Date.now()) : undefined;
  return (
    <>
      {s.memoryError ? <p className="settings-error" role="alert">{s.memoryError}</p> : null}
      {trend && workspace ? <p className="settings-hint lesson-trend" role="note">
        {workspace.name}: {trend.lessons} {trend.lessons === 1 ? "lesson" : "lessons"} saved. Repeat stuck signals: {trend.before} in the 14 days before the first lesson, {trend.since} in the {trend.days} {trend.days === 1 ? "day" : "days"} since. Counted in Orchestrator turns on this Mac; a trend, not a controlled test.
      </p> : null}
      <Group title="Saved" action={clearActions} label="Durable memory" footer="API keys and secrets are never stored.">
        {entries.length ? <MemoryRows entries={entries} onDelete={handleDelete} /> : (
          <div className="settings-empty-row">
            <strong>{s.memoryLoading ? "Loading memories…" : "Nothing saved yet"}</strong>
            <span>
              {workspace && !projectTrusted
                ? "This workspace isn’t trusted, so only global memories load. Add one below, or let the agent save notes as it works."
                : "Add a note below, or let the agent remember conventions, decisions and pitfalls as it works."}
            </span>
          </div>
        )}
      </Group>
      <Group title="New memory" label="Add a memory" dataSection="new-memory">
        <form className="settings-form" onSubmit={(event) => { event.preventDefault(); void handleSave(); }}>
          <div className="settings-form-grid">
            <div className="field">
              <label htmlFor="memory-scope">Scope</label>
              <SelectMenu id="memory-scope" ariaLabel="Memory scope" value={scope} placeholder="Scope" options={scopeOptions} onChange={(value) => { setScope(value as MemoryScope); setProblem(null); }} />
            </div>
            <div className="field">
              <label htmlFor="memory-kind">Kind</label>
              <SelectMenu id="memory-kind" ariaLabel="Memory kind" value={kind} placeholder="Fact" options={KIND_OPTIONS} onChange={(value) => { setKind(value as MemoryKind); setProblem(null); }} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="memory-title">Title</label>
            <input id="memory-title" value={title} placeholder="Run unit tests with pnpm test" maxLength={120} onChange={(event) => { setTitle(event.target.value); setProblem(null); }} />
          </div>
          <div className="field">
            <label htmlFor="memory-content">Note</label>
            <textarea id="memory-content" rows={2} value={content} placeholder="Avoid running cargo test and node --test in parallel." maxLength={1500} onChange={(event) => { setContent(event.target.value); setProblem(null); }} />
          </div>
          <div className="settings-form-foot">
            {problem ? <p className="settings-error" role="alert">{problem}</p> : <span />}
            <button type="submit" className="secondary small" disabled={saving}>{saving ? "Saving…" : "Add memory"}</button>
          </div>
        </form>
      </Group>
    </>
  );
}
