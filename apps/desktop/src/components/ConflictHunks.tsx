import { parseConflictHunks, type ConflictChoice } from "../lib/conflicts";

/**
 * D4.23: per-hunk ours/theirs/both choices for the open conflicted file.
 * The text comes from the bounded workspace read; the write itself is the
 * native resolver's — this component only names the hunks and the choice.
 */
export function ConflictHunks({ path, text, busy, onResolve }: {
  path: string;
  text: string;
  busy?: boolean;
  onResolve: (path: string, hunk: number, choice: ConflictChoice) => void;
}) {
  const hunks = parseConflictHunks(text);
  if (!hunks.length) return null;
  const choose = (hunk: number, choice: ConflictChoice) => onResolve(path, hunk, choice);
  return (
    <ul className="conflict-hunks" aria-label={`Conflict hunks in ${path}`}>
      {hunks.map((hunk) => (
        <li key={hunk.index} className="conflict-hunk-row">
          <span className="conflict-hunk-label">Conflict {hunk.index + 1} · line {hunk.line}</span>
          <span className="conflict-hunk-preview" title={[...hunk.ours, ...hunk.theirs].join("\n")}>
            {hunk.ours[0] ?? ""}{hunk.theirs.length && hunk.ours.length ? "  /  " : ""}{hunk.theirs[0] ?? ""}
          </span>
          <span className="conflict-hunk-actions">
            {(["ours", "theirs", "both"] as ConflictChoice[]).map((choice) => (
              <button key={choice} type="button" className="ghost-btn small" disabled={busy} aria-label={`Keep ${choice} for conflict ${hunk.index + 1} of ${path}`} onClick={() => choose(hunk.index, choice)}>{choice}</button>
            ))}
          </span>
        </li>
      ))}
    </ul>
  );
}
