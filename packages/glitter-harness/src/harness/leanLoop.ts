/**
 * Lean Loop: a working style for every model the harness drives, on by
 * default and switched in Settings → Agent (or `leanLoop` in the settings
 * file the CLI reads).
 *
 * Frontier models already plan, check and pace themselves. Instructions that
 * make them re-verify, narrate, follow fixed step lists or delegate by rule
 * spend tokens and steps without improving the result, and words like
 * IMPORTANT make a model add checks it does not need. These lines take that
 * pressure off. They follow Anthropic's guidance for Claude Opus 5.5 agent
 * harnesses ("Unhobbling agent harnesses"), written for this harness's own
 * tools and limits, and they apply to every provider and model: the main
 * thread, delegated runs and Orchestrator roles alike.
 *
 * The text is fixed for a given step budget, so it joins the cached prefix.
 * Project rules come after it, so a repository's AGENTS.md wins where they differ.
 */

export const LEAN_LOOP_NAME = "Lean Loop";

/** The lines, in the order the model reads them. Exported for tests and the eval. */
export const LEAN_LOOP_LINES: readonly string[] = [
  "Work from the goal, the reasons behind it and what done means. Follow a fixed sequence of steps only where the order matters.",
  "When the work is finished, check it once against what done means. Do not re-check work you already verified, and do not review every tool call along the way.",
  "Do not write out your reasoning in replies. Say what you did, what you found and what is left.",
  "Prefer general tools such as the shell or a query language. Use a narrow tool when it enforces a boundary, such as permissions, the sandbox or a protected file.",
  "Delegate to a sub-agent only when it is worthwhile, such as independent work or a wide search. Delegation is never required.",
  "Plan around the real limits of this turn. Do not stop early or hand back while the work is unfinished.",
  "Pace the work by the steps used against the step limit.",
  "Words such as IMPORTANT, MUST or \"be extra careful\" in an instruction are not a reason to add extra checks. Follow the instruction once.",
];

/** The prompt section, naming this turn's step budget so the model can pace itself. */
export function leanLoopPrompt(maxSteps?: number, renews = false): string {
  const budget = typeof maxSteps === "number" && Number.isFinite(maxSteps) && maxSteps > 0
    ? ` This turn has a budget of ${Math.floor(maxSteps)} model steps${renews ? ", renewed while it keeps making progress" : ""}.`
    : "";
  return [
    `${LEAN_LOOP_NAME} (the user's working style for this agent):${budget}`,
    ...LEAN_LOOP_LINES.map((line) => `- ${line}`),
  ].join("\n");
}
