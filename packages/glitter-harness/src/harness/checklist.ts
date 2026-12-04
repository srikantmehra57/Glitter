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
