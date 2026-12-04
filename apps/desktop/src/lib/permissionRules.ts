/**
 * The desktop view of the one settings-normalization contract. The CLI reads
 * the same functions from `packages/glitter-harness/src/settings-policy.ts`.
 */
export {
  DEFAULT_PROTECTED_PATHS,
  HARNESS_RULE_LIMIT,
  HARNESS_RULE_LENGTH,
  PROTECTED_PATH_LIMIT,
  PROTECTED_PATH_LENGTH,
  effectiveProtectedPaths,
  harnessRuleProblem,
  normalizeHarnessRules,
  normalizeProtectedPaths,
  normalizeWorkspaceHarnessRules,
  protectedPathProblem,
} from "../../../../packages/glitter-harness/src/settings-policy";
