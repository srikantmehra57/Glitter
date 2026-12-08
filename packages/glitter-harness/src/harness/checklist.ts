/** todo_write replaces the full list. One transcript id keeps every revision
 * at the first update's position in the journal, including on replay or fork. */
export function checklistItem(turnId: string, todos: Array<{ content: string; status: string }>) {
  return {
    itemId: `${turnId}:checklist`,
    kind: "taskChecklist",
    turnId,
    status: "inProgress",
    plan: todos.map((row, index) => ({
      id: `plan-${index}`,
      text: row.content,
      status: row.status === "in_progress" ? "inProgress" : row.status,
    })),
  };
}

export function checklistRows(todos: unknown): Array<{ content: string; status: string }> {
  if (!Array.isArray(todos)) return [];
  return todos.flatMap((row: unknown) => {
    if (!row || typeof row !== "object" || !("content" in row) || typeof row.content !== "string" || !row.content) return [];
    const status = "status" in row && (row.status === "in_progress" || row.status === "completed") ? row.status : "pending";
    return [{ content: row.content, status }];
  });
}

/** How many times one turn is sent back to finish its open checklist steps. */
export const CHECKLIST_NUDGES = 3;

export const CHECKLIST_NOTE = "[harness-checklist]";

/** A user-role message the harness wrote, which is not the user's words. */
export function isChecklistNote(text: string): boolean {
  return text.trimStart().startsWith(CHECKLIST_NOTE);
}

/** The note a turn gets when it tries to end with checklist steps still open. */
export function checklistReminder(open: string[]): string {
  const shown = open.slice(0, 12).map((text) => `- ${text.length > 200 ? `${text.slice(0, 200)}…` : text}`);
  if (open.length > shown.length) shown.push(`- …and ${open.length - shown.length} more`);
  return [
    `${CHECKLIST_NOTE} Note from the harness, not the user: your checklist still has ${open.length} unfinished step${open.length === 1 ? "" : "s"}:`,
    ...shown,
    "Continue with the next step now. If a step is already done, mark it completed with todo_write. If a step should not be done, remove it with todo_write and say why. If you cannot go on without the user, say what you need in one short reply without tool calls and the turn will end.",
  ].join("\n");
}

/** Plan progress as one number: a started step counts 1, a completed one 2, so either move raises it. */
export function checklistProgress(plan: ReadonlyArray<{ status: string }>): number {
  return plan.reduce((sum, row) => sum + (row.status === "completed" ? 2 : row.status === "inProgress" ? 1 : 0), 0);
}
