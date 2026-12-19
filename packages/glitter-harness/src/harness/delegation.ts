import type { AgentDefinition } from "./agents.js";
import { agentCatalog } from "./agents.js";
import type { Extension, TurnContext } from "./registry.js";
import type { ToolDefinition } from "./tools.js";

/**
 * Delegation: the main agent hands one self-contained task to a child agent.
 * The child gets a narrowed tool profile, its own step budget and a parent approval
 * channel when available. Depth is stamped into the child's session, so a resumed
 * child keeps its place and can never delegate as if it were top-level.
 */

/** Parent is 0; a child of the parent is 1. A leaf at this depth gets no task tool. */
export const MAX_DELEGATION_DEPTH = 2;
/** Enough for a focused task, small enough that a child cannot run away. */
export const MAX_DELEGATED_STEPS = 24;
/** The narrowed tool set a child at depth 1 gets; it includes task, so it can delegate once more. */
export const DELEGATE_PROFILE = "delegate";
/** The leaf profile: the same narrowed set without task. */
export const DELEGATE_LEAF_PROFILE = "delegate-leaf";
/** Read-only children can share the parent's workspace because they cannot write. */
export const DELEGATE_READONLY_PROFILE = "delegate-readonly";
/** Bounds one fan-out call, independently of the host's live-child cap. */
export const MAX_PARALLEL_TASKS = 6;

export type DelegationRequest = {
  description: string;
  prompt: string;
  model?: string;
  /** A custom agent definition name (D4.17): narrows tools, adds its prompt. */
  profile?: string;
};
export type ParallelTask = DelegationRequest;
export type ParallelDelegationResult = {
  description: string;
  childSessionId?: string;
  text: string;
  failed?: boolean;
  stopped?: boolean;
  capped?: boolean;
  artifactRefs?: string[];
  evidenceRefs?: string[];
};

export type DelegationResult = {
  childSessionId: string;
  /** The child's final reply, or why it failed. Bounded by the host. */
  text: string;
  failed?: boolean;
  stopped?: boolean;
  capped?: boolean;
  artifactRefs?: string[];
  evidenceRefs?: string[];
};

export interface Delegator {
  canDelegate(context: TurnContext): boolean;
  delegate(context: TurnContext, request: DelegationRequest, signal?: AbortSignal): Promise<DelegationResult>;
  /** Custom agent definitions for this workspace (D4.17), trusted folders only. */
  listAgents?(context: TurnContext): AgentDefinition[];
  /** Inspect an existing delegated child's transcript without starting a new child. */
  inspectChild?(context: TurnContext, childSessionId: string): Promise<string>;
  /** Optional so a custom delegator can serve only the single-task contract. */
  canParallelExplore?(context: TurnContext): boolean;
  delegateParallel?(context: TurnContext, tasks: ParallelTask[], signal?: AbortSignal): Promise<ParallelDelegationResult[]>;
}

const MAX_DESCRIPTION = 120;
const MAX_PROMPT = 100_000;
const MAX_RESULT = 30_000;

function formatRefs(artifactRefs?: readonly string[], evidenceRefs?: readonly string[]): string {
  const lines: string[] = [];
  if (artifactRefs?.length) lines.push(`Artifacts: ${artifactRefs.join(", ")}`);
  if (evidenceRefs?.length) lines.push(`Evidence: ${evidenceRefs.join(", ")}`);
  return lines.join("\n");
}

export function delegationExtension(delegator: Delegator): Extension {
  return {
    id: "delegation",
    tools: [
      (context) => (delegator.canDelegate(context) ? taskTool(delegator, context) : undefined),
      (context) => (delegator.canParallelExplore?.(context) ? exploreTool(delegator, context) : undefined),
    ],
    prompt: [
      {
        placement: "stable",
        text: (context) => (context.delegationDepth ?? 0) > 0
          ? "You are a delegated child agent working on one task for the main agent. Complete it and reply with a concise result. You cannot ask the user questions or see the conversation that sent you the task. Tool approvals are requested in the parent thread when a channel is available."
          : "",
      },
      {
        placement: "volatile",
        text: (context) => (delegator.canDelegate(context)
          ? "You can hand a self-contained task to a child agent with the task tool, or pass child_session_id to inspect an earlier delegated child's transcript. The child works in the same workspace under this thread's permission mode, has a smaller tool set and a step limit, and cannot ask the user; give it everything it needs."
          : ""),
      },
      {
        placement: "volatile",
        text: (context) => (delegator.canParallelExplore?.(context)
          ? "For several independent read-only questions, use the explore tool to run them concurrently in separate read-only children. They can search and read files but cannot change anything; a child that needs to write must be a regular sequential task."
          : ""),
      },
    ],
  };
}

function taskTool(delegator: Delegator, context: TurnContext): ToolDefinition {
  const agents = delegator.listAgents?.(context) ?? [];
  const catalog = agentCatalog(agents);
  return {
    schema: {
      name: "task",
      description: `Delegate a self-contained task to a child agent and wait for its result, or pass child_session_id to read an existing delegated child session's transcript. The child works in the same workspace with a narrowed tool set, a step limit and no ability to ask the user. It cannot see this conversation, so include every fact it needs.${catalog ? `\n${catalog}\nPass a listed name as profile to run that custom agent: it only ever narrows the child's tools, never widens them.` : ""}`,
      parameters: {
        type: "object",
        properties: {
          description: { type: "string", description: "A short label for the task, up to 120 characters." },
          prompt: { type: "string", description: "The full task for the child, with any context it needs." },
          model: { type: "string", description: "Optional model id from the model list, for the child only." },
          profile: { type: "string", description: "Optional custom agent name from the catalog above. The child gets that agent's prompt and only the tools it shares with this thread's profile." },
          child_session_id: { type: "string", description: "Read an existing delegated child session's transcript instead of starting a new child." },
        },
        additionalProperties: false,
      },
    },
    kind: "delegate",
    concurrencySafe: false,
    validate: (_root, input) => {
      const childSessionId = typeof input.child_session_id === "string" ? input.child_session_id.trim() : "";
      if (childSessionId) {
        if (input.description !== undefined || input.prompt !== undefined || input.model !== undefined) {
          return "Pass child_session_id alone to inspect a delegated child session, or description and prompt to start a new one.";
        }
        return undefined;
      }
      const description = typeof input.description === "string" ? input.description.trim() : "";
      const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
      if (!description) return "A short description of the task is required.";
      if (description.length > MAX_DESCRIPTION) return `The description is limited to ${MAX_DESCRIPTION} characters.`;
      if (!prompt) return "The task prompt is required.";
      if (prompt.length > MAX_PROMPT) return `The task prompt is limited to ${MAX_PROMPT.toLocaleString("en-US")} characters.`;
      if (input.model !== undefined && (typeof input.model !== "string" || !input.model.trim())) return "The model must be a model id from the list.";
      if (input.profile !== undefined && (typeof input.profile !== "string" || !input.profile.trim())) return "profile must be a custom agent name from the catalog.";
      return undefined;
    },
    run: async (_root, input, signal) => {
      const inspectId = typeof input.child_session_id === "string" ? input.child_session_id.trim() : "";
      if (inspectId) {
        if (!delegator.inspectChild) throw new Error("Child transcript inspection is unavailable.");
        const lines = (await delegator.inspectChild(context, inspectId)).trim().slice(0, MAX_RESULT);
        return { value: { kind: "read", path: inspectId, lines, offset: 1 } };
      }
      const description = String(input.description).trim();
      const prompt = String(input.prompt).trim();
      const model = typeof input.model === "string" && input.model.trim() ? input.model.trim() : undefined;
      const profile = typeof input.profile === "string" && input.profile.trim() ? input.profile.trim() : undefined;
      const result = await delegator.delegate(context, { description, prompt, ...(model ? { model } : {}), ...(profile ? { profile } : {}) }, signal);
      const text = result.text.trim().slice(0, MAX_RESULT);
      const refs = formatRefs(result.artifactRefs, result.evidenceRefs);
      const head = result.stopped ? "The delegated task stopped." : result.failed ? "The delegated task failed." : result.capped ? "The delegated task is incomplete." : "The delegated task finished.";
      return {
        value: {
          kind: "task",
          childSessionId: result.childSessionId,
          summary: description,
          text: [head, `Child session: ${result.childSessionId}`, refs, text].filter(Boolean).join("\n\n"),
          ...(result.failed ? { failed: true } : {}),
          ...(result.artifactRefs?.length ? { artifactRefs: result.artifactRefs } : {}),
          ...(result.evidenceRefs?.length ? { evidenceRefs: result.evidenceRefs } : {}),
        },
      };
    },
  };
}

function exploreTool(delegator: Delegator, context: TurnContext): ToolDefinition {
  return {
    schema: {
      name: "explore",
      description: "Run several independent read-only investigations concurrently and wait for all of them. Each child can read and search files but cannot edit, run commands, call MCP tools or ask the user. Use a separate task tool for anything that writes.",
      parameters: {
        type: "object",
        properties: {
          tasks: {
            type: "array",
            description: `The independent questions to investigate, at most ${MAX_PARALLEL_TASKS}.`,
            items: {
              type: "object",
              properties: {
                description: { type: "string", description: "A short label for the investigation, up to 120 characters." },
                prompt: { type: "string", description: "The full question, with any context the child needs." },
                model: { type: "string", description: "Optional model id from the model list, for this child only." },
              },
              required: ["description", "prompt"],
              additionalProperties: false,
            },
          },
        },
        required: ["tasks"],
        additionalProperties: false,
      },
    },
    kind: "delegate",
    // Fan-out is internal; parent writes must wait until all readers settle.
    concurrencySafe: false,
    validate: (_root, input) => {
      if (!Array.isArray(input.tasks) || input.tasks.length === 0) return "At least one investigation is required.";
      if (input.tasks.length > MAX_PARALLEL_TASKS) return `At most ${MAX_PARALLEL_TASKS} investigations can run in parallel.`;
      for (const [index, raw] of input.tasks.entries()) {
        const task = raw as Record<string, unknown>;
        const description = typeof task?.description === "string" ? task.description.trim() : "";
        const prompt = typeof task?.prompt === "string" ? task.prompt.trim() : "";
        if (!description) return `Investigation ${index + 1} needs a short description.`;
        if (description.length > MAX_DESCRIPTION) return `Investigation ${index + 1}'s description is limited to ${MAX_DESCRIPTION} characters.`;
        if (!prompt) return `Investigation ${index + 1} needs a prompt.`;
        if (prompt.length > MAX_PROMPT) return `Investigation ${index + 1}'s prompt is limited to ${MAX_PROMPT.toLocaleString("en-US")} characters.`;
        if (task.model !== undefined && (typeof task.model !== "string" || !task.model.trim())) return `Investigation ${index + 1} has an invalid model id.`;
      }
      return undefined;
    },
    run: async (_root, input, signal) => {
      const tasks = (input.tasks as ParallelTask[]).map((task) => ({
        description: task.description.trim(),
        prompt: task.prompt.trim(),
        ...(typeof task.model === "string" && task.model.trim() ? { model: task.model.trim() } : {}),
      }));
      if (!delegator.delegateParallel) throw new Error("Parallel exploration is unavailable.");
      const results = await delegator.delegateParallel(context, tasks, signal);
      return {
        value: {
          kind: "explore",
          results: results.map((result) => ({
            description: result.description,
            ...(result.childSessionId ? { childSessionId: result.childSessionId } : {}),
            text: result.text.trim().slice(0, MAX_RESULT),
            ...(result.failed ? { failed: true } : {}),
            ...(result.stopped ? { stopped: true } : {}),
            ...(result.capped ? { capped: true } : {}),
            ...(result.artifactRefs?.length ? { artifactRefs: result.artifactRefs } : {}),
            ...(result.evidenceRefs?.length ? { evidenceRefs: result.evidenceRefs } : {}),
          })),
        },
      };
    },
  };
}
