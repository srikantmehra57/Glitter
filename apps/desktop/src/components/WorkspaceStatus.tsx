import { CircleCheck, CircleDashed, CircleDot, CirclePause } from "lucide-react";
import type { WorkspaceStatus } from "../lib/types";

export const WORKSPACE_STATUSES = [
  { id: "planned", label: "Planned", Icon: CircleDashed },
  { id: "active", label: "Active", Icon: CircleDot },
  { id: "paused", label: "Paused", Icon: CirclePause },
  { id: "done", label: "Done", Icon: CircleCheck },
] as const satisfies readonly { id: WorkspaceStatus; label: string; Icon: typeof CircleDot }[];

/** Told apart by shape, not colour, so it never reads as a thread's attention or running mark. */
export function WorkspaceStatusMark({ status, size = 13 }: { status?: WorkspaceStatus; size?: number }) {
  const choice = WORKSPACE_STATUSES.find((item) => item.id === status);
  if (!choice) return null;
  return <span className="workspace-status" role="img" aria-label={`Status: ${choice.label}`} title={choice.label}><choice.Icon size={size} aria-hidden="true" /></span>;
}
