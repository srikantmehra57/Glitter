import { BookOpen, Bug, Compass, FlaskConical, Gauge, Hammer, Map as MapIcon, Palette, PenLine, Rocket, ScanEye, ShieldCheck, Sparkles, WandSparkles, type LucideIcon } from "lucide-react";
import type { CSSProperties } from "react";
import type { AgentIdentity, AgentRole } from "../lib/agentIdentity";
import type { AgentStepStatus } from "../lib/agent";

const ROLE_ICONS: Record<AgentRole, LucideIcon> = {
  scout: Compass,
  reviewer: ScanEye,
  tester: FlaskConical,
  debugger: Bug,
  builder: Hammer,
  refactorer: WandSparkles,
  designer: Palette,
  writer: PenLine,
  researcher: BookOpen,
  planner: MapIcon,
  guard: ShieldCheck,
  tuner: Gauge,
  shipper: Rocket,
  helper: Sparkles,
};

export function RoleIcon({ role, size = 13 }: { role: AgentRole; size?: number }) {
  const Icon = ROLE_ICONS[role];
  return <Icon size={size} aria-hidden="true" />;
}

/**
 * A delegated agent's face: its role's icon in a soft disc of its own tint.
 * While it works, a ring of the seam turns around the disc; a failure adds a
 * danger point; a stopped agent dims. The status is also said in words beside
 * it, so the mark is decoration (`aria-hidden`).
 */
export function AgentAvatar({ identity, status, size = 22 }: { identity: Pick<AgentIdentity, "role" | "tone">; status?: AgentStepStatus | "pending"; size?: number }) {
  return (
    <span className={`agent-avatar tone-${identity.tone}${status ? ` ${status}` : ""}`} style={{ "--avatar-size": `${size}px` } as CSSProperties} aria-hidden="true">
      <RoleIcon role={identity.role} size={Math.round(size * 0.55)} />
    </span>
  );
}

/** Up to four overlapping faces for a card that holds several agents. */
export function AgentStack({ identities, max = 4 }: { identities: Array<Pick<AgentIdentity, "role" | "tone">>; max?: number }) {
  const shown = identities.slice(0, max);
  return (
    <span className="agent-stack" aria-hidden="true">
      {shown.map((identity, index) => <AgentAvatar key={index} identity={identity} size={20} />)}
      {identities.length > max ? <span className="agent-stack-more">+{identities.length - max}</span> : null}
    </span>
  );
}
