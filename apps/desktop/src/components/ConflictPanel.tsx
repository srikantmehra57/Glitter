import { TriangleAlert } from "lucide-react";

/**
 * D4.23: the Changes dock's merge-conflict surface. Lists the conflicted
 * files of an in-progress operation; each can be opened, the whole conflict
 * handed to the agent, or the operation aborted (git restores the
 * pre-operation state). Committing is refused natively while markers remain.
 */
export function ConflictPanel({ operation, conflicted, busy, onOpen, onAbort, onHandToAgent }: {
  operation?: string;
  conflicted: string[];
  busy?: boolean;
  onOpen: (path: string) => void;
  onAbort: () => void;
  onHandToAgent: () => void;
}) {
  if (!conflicted.length) return null;
  const name = operation ? `${operation} in progress` : "Merge in progress";
  return (
    <section className="conflict-panel" aria-label={`Merge conflicts: ${name}`}>
      <p className="conflict-title">
        <TriangleAlert size={13} aria-hidden="true" />
        <span>{name} — {conflicted.length} conflicted {conflicted.length === 1 ? "file" : "files"}</span>
      </p>
      <ul className="conflict-list">
        {conflicted.map((path) => (
          <li key={path}>
            <button type="button" className="text-btn conflict-file" onClick={() => onOpen(path)} title={path}>{path}</button>
          </li>
        ))}
      </ul>
      <div className="conflict-actions">
        <button type="button" className="ghost-btn small" disabled={busy} onClick={onHandToAgent}>Resolve with the agent</button>
        <button type="button" className="ghost-btn small" disabled={busy} onClick={onAbort}>Abort {operation ?? "merge"}</button>
      </div>
      <p className="conflict-note">Resolve each file, then stage it. Commits stay blocked while conflict markers remain.</p>
    </section>
  );
}
