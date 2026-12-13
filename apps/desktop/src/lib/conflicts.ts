/** Merge-conflict hunks in a worktree file, as the diff view lists them. */

export type ConflictChoice = "ours" | "theirs" | "both";

export type ConflictHunk = {
  /** 0-based position among the file's conflict hunks, matching the native resolver. */
  index: number;
  /** Line number (1-based) of the `<<<<<<<` marker in the current file. */
  line: number;
  ours: string[];
  theirs: string[];
  /** Diff3 base lines, when the merge recorded them. */
  base?: string[];
};

/**
 * Parse `<<<<<<<` … `>>>>>>>` hunks (with optional diff3 `|||||||` base).
 * An unterminated hunk is still listed with what was read, so the UI can
 * name it rather than hide it. Mirrors the native parser in `lib.rs`.
 */
export function parseConflictHunks(text: string): ConflictHunk[] {
  const lines = text.split("\n");
  // A trailing newline is not an extra blank line in the file.
  if (lines[lines.length - 1] === "") lines.pop();
  const hunks: ConflictHunk[] = [];
  let current: ConflictHunk | null = null;
  let section: "ours" | "base" | "theirs" = "ours";
  lines.forEach((line, offset) => {
    if (line.startsWith("<<<<<<<")) {
      current = { index: hunks.length, line: offset + 1, ours: [], theirs: [] };
      hunks.push(current);
      section = "ours";
    } else if (current && line.startsWith("|||||||") && section === "ours") {
      current.base = [];
      section = "base";
    } else if (current && line.startsWith("=======")) {
      section = "theirs";
    } else if (current && line.startsWith(">>>>>>>")) {
      current = null;
    } else if (current) {
      if (section === "ours") current.ours.push(line);
      else if (section === "base") (current.base ??= []).push(line);
      else current.theirs.push(line);
    }
  });
  return hunks;
}
