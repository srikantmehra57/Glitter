/**
 * Model families, for the blind audit's cross-vendor rule (Differentiation
 * 4.1). A family is read from the vendor's own model name, after any gateway
 * or provider prefix, so `openrouter/anthropic/claude-…`, `anthropic/claude-…`
 * and a Bedrock `us.anthropic.claude-…` are one family. A name that matches no
 * family, or that also names another family (a distill or a fine-tune such as
 * `deepseek-r1-distill-qwen`), is unknown: the audit cannot prove it differs.
 */

export type ModelFamily = "anthropic" | "openai" | "google" | "xai" | "meta" | "deepseek" | "qwen" | "mistral" | "moonshot" | "zhipu" | "minimax" | "nvidia";

export const MODEL_FAMILY_LABEL: Record<ModelFamily, string> = {
  anthropic: "Claude",
  openai: "OpenAI",
  google: "Gemini",
  xai: "Grok",
  meta: "Llama",
  deepseek: "DeepSeek",
  qwen: "Qwen",
  mistral: "Mistral",
  moonshot: "Kimi",
  zhipu: "GLM",
  minimax: "MiniMax",
  nvidia: "Nemotron",
};

/** How a name starts, per family. Checked in order; the first match is the family. */
const LEADING: ReadonlyArray<readonly [ModelFamily, RegExp]> = [
  ["anthropic", /^claude(?:[-_.:]|$)/],
  ["openai", /^(?:gpt-|chatgpt|o[1-9](?:[-_.:]|$)|codex(?:[-_.:]|$))/],
  ["google", /^(?:gemini|gemma)(?:[-_.:\d]|$)/],
  ["xai", /^grok(?:[-_.:]|$)/],
  ["meta", /^(?:meta-)?(?:llama|muse-)/],
  ["deepseek", /^deepseek/],
  ["qwen", /^(?:qwen|qwq)/],
  ["mistral", /^(?:mistral|mixtral|magistral|codestral|devstral|pixtral|ministral)/],
  ["moonshot", /^(?:kimi|moonshot)/],
  ["zhipu", /^(?:chat)?glm/],
  ["minimax", /^minimax/],
  ["nvidia", /^nemotron/],
];

/** A family's name anywhere in a model name, to catch a model built from two families. */
const ANYWHERE: ReadonlyArray<readonly [ModelFamily, RegExp]> = [
  ["anthropic", /(?:^|[-_.:])claude/],
  ["openai", /(?:^|[-_.:])(?:gpt|chatgpt)(?:[-_.:\d]|$)/],
  ["google", /(?:^|[-_.:])(?:gemini|gemma)/],
  ["xai", /(?:^|[-_.:])grok/],
  ["meta", /(?:^|[-_.:])llama/],
  ["deepseek", /(?:^|[-_.:])deepseek/],
  ["qwen", /(?:^|[-_.:])(?:qwen|qwq)/],
  ["mistral", /(?:^|[-_.:])(?:mistral|mixtral)/],
  ["moonshot", /(?:^|[-_.:])kimi/],
  ["zhipu", /(?:^|[-_.:])glm/],
  ["minimax", /(?:^|[-_.:])minimax/],
  ["nvidia", /(?:^|[-_.:])nemotron/],
];

/** A vendor prefix inside the last path segment, as Bedrock writes it (`us.anthropic.`, `meta.`). */
const DOTTED_VENDOR = /^(?:(?:us|eu|apac|global)\.)?(?:anthropic|openai|google|xai|meta|deepseek|qwen|mistral|moonshot|zhipu|minimax|nvidia|amazon|cohere|ai21)\./;

/** The family of a `provider/model` id, or null when it cannot be told for certain. */
export function modelFamily(modelId: string): ModelFamily | null {
  // The app bundles this module too, on an older library target: no `.at()`.
  const name = modelId.slice(modelId.lastIndexOf("/") + 1).trim().toLowerCase().replace(DOTTED_VENDOR, "");
  if (!name) return null;
  const family = LEADING.find(([, pattern]) => pattern.test(name))?.[0];
  if (!family) return null;
  if (ANYWHERE.some(([other, pattern]) => other !== family && pattern.test(name))) return null;
  return family;
}

/** True only when both families are known and differ. */
export function crossFamily(left: string, right: string): boolean {
  const a = modelFamily(left);
  const b = modelFamily(right);
  return a !== null && b !== null && a !== b;
}

/**
 * Why a Blind reviewer cannot audit this Builder: its family is unknown, or it
 * is the Builder's. Empty when the two are provably different families. The
 * app shows the same words beside its picker.
 */
export function auditorFamilyErrors(auditor: { modelId: string }, builder: { modelId: string }): string[] {
  const family = modelFamily(auditor.modelId);
  if (!family) return [`Blind reviewer ${auditor.modelId} is from a model family Glitter cannot identify, so it cannot show that it differs from the Builder.`];
  const builderFamily = modelFamily(builder.modelId);
  if (!builderFamily) return [`Builder ${builder.modelId} is from a model family Glitter cannot identify, so a Blind reviewer cannot show that it differs.`];
  if (family === builderFamily) return [`The Blind reviewer (${auditor.modelId}) must come from a different model family than the Builder (${builder.modelId}); both are ${MODEL_FAMILY_LABEL[family]}.`];
  return [];
}
