/**
 * Who a delegated agent is, read from what it was asked to do. Every child the
 * built-in agent starts arrives with only a task description, so a list of them
 * used to read "Agent, Agent, Agent" under one robot. This gives each a role
 * (what kind of work it does), a short name for the role, an icon and a tint,
 * all derived from the words of its task so they never change between renders.
 *
 * Pure: no React, no store. The icon is a key that `AgentAvatar` draws.
 */

export type AgentRole =
  | "scout" | "reviewer" | "tester" | "debugger" | "builder" | "refactorer"
  | "designer" | "writer" | "researcher" | "planner" | "guard" | "tuner" | "shipper" | "helper";

export type AgentTone = "ember" | "blue" | "violet" | "pink" | "green" | "teal" | "yellow" | "slate";

export type AgentIdentity = {
  role: AgentRole;
  /** The role as a person: "Reviewer", "Tester". */
  name: string;
  /** What it is doing, in a few words: "Composer focus traps". */
  task: string;
  tone: AgentTone;
};

type RoleSpec = { name: string; tone: AgentTone; words: RegExp };

/** Order matters: the first role whose words appear wins, so narrow roles come first. */
const ROLES: Array<[AgentRole, RoleSpec]> = [
  ["guard", { name: "Guard", tone: "slate", words: /\b(secur\w*|vulnerab\w*|secret\w*|auth|authn|authz|authenticat\w*|authori[sz]\w*|permission\w*|sanitiz\w*|xss|csrf|injection|threat\w*)\b/ }],
  ["tester", { name: "Tester", tone: "green", words: /\b(tests?|testing|spec|specs|coverage|e2e|qa|verify|verif\w*|assert\w*|regression\w*|flak\w*)\b/ }],
  ["debugger", { name: "Debugger", tone: "pink", words: /\b(debug\w*|bugs?|fix(es|ing)?|crash\w*|errors?|fails?|failing|failure\w*|broken|diagnos\w*|root cause|repro\w*|stack ?trace)\b/ }],
  ["reviewer", { name: "Reviewer", tone: "blue", words: /\b(review\w*|audit\w*|inspect\w*|critique\w*|check(s|ing)?|assess\w*|lint\w*|evaluat\w*)\b/ }],
  ["tuner", { name: "Tuner", tone: "yellow", words: /\b(perf\w*|optimi[sz]\w*|speed\w*|faster|latency|memory leak|profil\w*|benchmark\w*|slow\w*)\b/ }],
  ["designer", { name: "Designer", tone: "violet", words: /\b(design\w*|ui|ux|css|styles?|styling|layout\w*|theme\w*|icons?|visual\w*|animat\w*|colou?rs?|typograph\w*|a11y|accessib\w*)\b/ }],
  ["refactorer", { name: "Refactorer", tone: "teal", words: /\b(refactor\w*|clean ?up|cleanup|simplif\w*|renam\w*|migrat\w*|extract\w*|split\w*|dedup\w*|restructur\w*|tidy)\b/ }],
  ["writer", { name: "Writer", tone: "ember", words: /\b(docs?|document\w*|readme|changelog|write[- ]?up|summar\w*|explain\w*|comments?|release notes|copy|wording)\b/ }],
  ["researcher", { name: "Researcher", tone: "violet", words: /\b(research\w*|look ?up|compare\w*|comparison|investigat\w*|evaluate options|best practice\w*|web|online|api docs?|library|libraries)\b/ }],
  ["scout", { name: "Scout", tone: "teal", words: /\b(find\w*|search\w*|locat\w*|explor\w*|map(ping)?|trace|tracing|where|scan\w*|survey\w*|list\w*|read\w*|understand\w*|how does|what does)\b/ }],
  ["planner", { name: "Planner", tone: "ember", words: /\b(plan\w*|architect\w*|outline\w*|propos\w*|strateg\w*|roadmap|breakdown|scope)\b/ }],
  ["shipper", { name: "Shipper", tone: "green", words: /\b(release\w*|deploy\w*|publish\w*|ship\w*|build pipeline|ci|bump|version\w*)\b/ }],
  ["builder", { name: "Builder", tone: "blue", words: /\b(build\w*|implement\w*|add|adds|adding|creat\w*|wire|wiring|port|porting|generat\w*|scaffold\w*|integrat\w*|support|make)\b/ }],
];

/**
 * The verb a task opens with says most plainly what the agent does: "Plan the
 * migration" is planning, though it mentions a migration. These verbs decide
 * the role before the topic scan; the two narrow topics (security, tests) still
 * win over them, since "Audit auth for leaks" is a security job first.
 */
const VERB_ROLES: Array<[AgentRole, RegExp]> = [
  ["scout", /^(find|search|locate|explore|map|trace|scan|survey)$/],
  ["reviewer", /^(review|audit|inspect|critique|assess)$/],
  ["debugger", /^(debug|fix|diagnose|reproduce|repro)$/],
  ["builder", /^(build|implement|create|scaffold|generate|wire|port|integrate)$/],
  ["refactorer", /^(refactor|simplify|rename|migrate|extract|split|dedupe|restructure|tidy)$/],
  ["designer", /^(design|redesign|style|restyle|polish|animate)$/],
  ["writer", /^(write|document|summari[sz]e|explain|draft)$/],
  ["researcher", /^(research|investigate|compare)$/],
  ["planner", /^(plan|outline|propose|scope)$/],
  ["tuner", /^(optimi[sz]e|profile|benchmark|speed)$/],
  ["shipper", /^(release|deploy|publish|ship)$/],
];
const NARROW: AgentRole[] = ["guard", "tester"];

const HELPER: RoleSpec = { name: "Helper", tone: "slate", words: /$^/ };

const LEADING_VERB = /^(please\s+)?(go\s+and\s+)?(find|search( for)?|locate|explore|map|trace|scan|survey|list|read|understand|review|audit|inspect|check|assess|evaluate|lint|test|verify|run|debug|fix|diagnose|reproduce|build|implement|add|create|wire( up)?|port|generate|scaffold|integrate|make|refactor|clean( up)?|simplify|rename|migrate|extract|split|design|style|restyle|write|document|summari[sz]e|explain|research|look ?up|compare|investigate|plan|outline|propose|optimi[sz]e|profile|benchmark|secure|release|deploy|publish|ship|update|improve|polish|redo|redesign)\b\s*/i;
const ARTICLE = /^(the|a|an|all|any|every|our|this|these|those)\s+/i;

function capitalize(text: string) {
  return text ? text[0].toUpperCase() + text.slice(1) : text;
}

/** "Audit the composer for focus traps." → "Composer for focus traps". */
export function shortTask(text: string, max = 48): string {
  let task = text.replace(/\s+/g, " ").trim().replace(/[.!?:;]+$/, "");
  const verb = task.match(LEADING_VERB);
  // Keep the verb when only one word would follow it: "Run tests", "Audit the repo".
  const rest = verb ? task.slice(verb[0].length).replace(ARTICLE, "") : "";
  if (verb && /\S\s+\S/.test(rest)) task = rest;
  task = task.replace(ARTICLE, "");
  if (task.length > max) {
    const cut = task.slice(0, max - 1);
    const space = cut.lastIndexOf(" ");
    task = `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:–-]+$/, "")}…`;
  }
  return capitalize(task);
}

/** The role that best fits a task, from its words; Helper when nothing fits. */
export function agentRole(text: string): AgentRole {
  const words = text.toLowerCase();
  for (const [role, spec] of ROLES) if (NARROW.includes(role) && spec.words.test(words)) return role;
  const lead = words.replace(/^\s*(please\s+)?(go\s+and\s+)?/, "").match(/^[a-z]+/)?.[0] ?? "";
  for (const [role, verb] of VERB_ROLES) if (verb.test(lead)) return role;
  for (const [role, spec] of ROLES) if (spec.words.test(words)) return role;
  return "helper";
}

export function roleName(role: AgentRole): string {
  return role === "helper" ? HELPER.name : ROLES.find(([key]) => key === role)?.[1].name ?? HELPER.name;
}

export function roleTone(role: AgentRole): AgentTone {
  return role === "helper" ? HELPER.tone : ROLES.find(([key]) => key === role)?.[1].tone ?? HELPER.tone;
}

/**
 * An agent's identity from its task. `hint` is a role the host already named
 * (a workflow's own label, a spawned role such as "auditor"); it is read the
 * same way as the task, so "auditor" becomes a Reviewer.
 */
export function agentIdentity(task: string, options: { hint?: string } = {}): AgentIdentity {
  const text = task.trim();
  // "delegate" is how the host marks every child; it says nothing about the work.
  const hint = options.hint && options.hint !== "delegate" ? options.hint : "";
  const hinted = hint ? agentRole(hint) : "helper";
  const role = hinted !== "helper" ? hinted : agentRole(text || hint);
  return { role, name: roleName(role), task: text ? shortTask(text) : "", tone: roleTone(role) };
}

/**
 * Names for a group of agents: when two share a role, number them in order
 * ("Scout 1", "Scout 2") so each row can still be told apart and referred to.
 */
export function distinctNames(identities: AgentIdentity[]): string[] {
  const totals = new Map<string, number>();
  for (const identity of identities) totals.set(identity.name, (totals.get(identity.name) ?? 0) + 1);
  const seen = new Map<string, number>();
  return identities.map((identity) => {
    if ((totals.get(identity.name) ?? 0) < 2) return identity.name;
    const index = (seen.get(identity.name) ?? 0) + 1;
    seen.set(identity.name, index);
    return `${identity.name} ${index}`;
  });
}

/** A delegated agent item's identity: its objective, read with the role the host spawned it as. */
export function itemIdentity(item: { objective?: string; role?: string; fallbackText?: string }): AgentIdentity {
  return agentIdentity(item.objective || item.fallbackText?.split("\n").find(Boolean) || "", { hint: item.role });
}
