import { GENERIC_CONTINUE_PROMPT, HARNESS_CONTINUE_PROMPT } from "../../../../packages/glitter-harness/src/protocol";

export { GENERIC_CONTINUE_PROMPT, HARNESS_CONTINUE_PROMPT };

/** What Continue puts in the composer. A new instruction is whatever the user types instead. */
export function continuationPrompt(agentId: string | undefined, outcome: string | undefined): string {
  return agentId === "harness" && outcome === "interrupted" ? HARNESS_CONTINUE_PROMPT : GENERIC_CONTINUE_PROMPT;
}
