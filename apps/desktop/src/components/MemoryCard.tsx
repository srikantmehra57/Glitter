import { useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useAppStore } from "../lib/store";
import { describeError } from "../lib/errors";
import { relativeTime } from "../lib/format";
import type { MemoryEntry, MemoryKind, MemoryScope } from "../lib/types";
import { SectionHead } from "./SettingsSection";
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
  return (
    <ul>
      {entries.map((entry) => {
        const meta = [
          SCOPE_LABELS[entry.scope],
          entry.kind,
          ...entry.tags,
          relativeTime(entry.updatedAt),
        ].join(" · ");
        return (
          <li key={entry.id}>
            <span>
              <strong>{entry.title}</strong>
              <span className="model-meta">{meta}</span>
              <span className="model-meta">{entry.content}</span>
            </span>
            <button
              type="button"
              className="ghost-btn small"
              aria-label={`Delete memory ${entry.title}`}
              onClick={() => onDelete(entry)}
            >
              <Trash2 size={11} aria-hidden="true" />
              Delete
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Settings → Threads: inspect, add, and clear durable cross-session memories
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
  })));

  const workspace = s.workspaces.find((item) => item.id === s.selectedWorkspaceId);
  const projectTrusted = s.memory?.projectTrusted ?? Boolean(workspace?.trusted);
  const [scope, setScope] = useState<MemoryScope>("global");
  const [kind, setKind] = useState<MemoryKind>("fact");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    void s.refreshMemory();
  }, [s.selectedWorkspaceId, workspace?.trusted, s.refreshMemory]);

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

  return (
    <>
      <SectionHead
        title="Durable memory"
        help="Notes the agent keeps across restarts and new threads. API keys and secrets are never stored."
        action={projectEntries.length || globalEntries.length ? (
          <span className="row">
            {projectEntries.length ? (
              <button type="button" className="ghost-btn small" onClick={() => confirmClear("project", projectEntries.length)}>
                <Trash2 size={11} aria-hidden="true" />Clear project
              </button>
            ) : null}
            {globalEntries.length ? (
              <button type="button" className="ghost-btn small" onClick={() => confirmClear("global", globalEntries.length)}>
                <Trash2 size={11} aria-hidden="true" />Clear global
              </button>
            ) : null}
          </span>
        ) : undefined}
      />
      {s.memoryError ? <p className="settings-note danger" role="alert">{s.memoryError}</p> : null}
      <section className="settings-card custom-commands" aria-label="Durable memory">
        {entries.length ? <MemoryRows entries={entries} onDelete={handleDelete} /> : (
          <div className="setting-row">
            <div className="setting-copy">
              <span className="setting-label">{s.memoryLoading ? "Loading memories…" : "No saved memories yet"}</span>
              <span className="field-help">
                {workspace && !projectTrusted
                  ? "This workspace is untrusted, so only global memories load. Add one below or let the agent save durable notes in Build mode."
                  : "Add a note below, or let the agent remember conventions, decisions, and pitfalls across restarts."}
              </span>
            </div>
          </div>
        )}
        <form onSubmit={(event) => { event.preventDefault(); void handleSave(); }}>
          <div className="custom-command-fields">
            <div className="field">
              <label htmlFor="memory-scope">Scope</label>
              <SelectMenu
                id="memory-scope"
                ariaLabel="Memory scope"
                value={scope}
                placeholder="Scope"
                options={scopeOptions}
                onChange={(value) => { setScope(value as MemoryScope); setProblem(null); }}
              />
            </div>
            <div className="field">
              <label htmlFor="memory-kind">Kind</label>
              <SelectMenu
                id="memory-kind"
                ariaLabel="Memory kind"
                value={kind}
                placeholder="Fact"
                options={KIND_OPTIONS}
                onChange={(value) => { setKind(value as MemoryKind); setProblem(null); }}
              />
            </div>
          </div>
          <div className="field">
            <label htmlFor="memory-title">Title</label>
            <input
              id="memory-title"
              value={title}
              placeholder="Run unit tests with pnpm test"
              maxLength={120}
              onChange={(event) => { setTitle(event.target.value); setProblem(null); }}
            />
          </div>
          <div className="field">
            <label htmlFor="memory-content">Note</label>
            <textarea
              id="memory-content"
              rows={2}
              value={content}
              placeholder="Avoid running cargo test and node --test in parallel."
              maxLength={1500}
              onChange={(event) => { setContent(event.target.value); setProblem(null); }}
            />
          </div>
          <div className="custom-command-foot">
            {problem ? <p className="settings-note danger" role="alert">{problem}</p> : <span />}
            <button type="submit" className="secondary small" disabled={saving}>
              {saving ? "Saving…" : "Add memory"}
            </button>
          </div>
        </form>
      </section>
    </>
  );
}
