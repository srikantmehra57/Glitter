// The host services the turn-engine collaborators share, typed from the host's
// own members so a signature change flows through. HarnessHost builds it once
// (`buildKernel`); a method that moved to a collaborator stays here, pointing
// at that collaborator, so the areas reach each other only through the kernel.
import type { HarnessHost } from "./host.js";
import type { ModelCaller } from "./model-caller.js";

export type TurnKernel = {
  accumulateUsage: HarnessHost["accumulateUsage"];
  appendBuilderMessage: HarnessHost["appendBuilderMessage"];
  appendLeadMessage: HarnessHost["appendLeadMessage"];
  cacheKey: HarnessHost["cacheKey"];
  callModel: ModelCaller["callModel"];
  changed: HarnessHost["changed"];
  readonly credentials: HarnessHost["credentials"];
  readonly delegating: HarnessHost["delegating"];
  readonly emit: HarnessHost["emit"];
  emitCall: HarnessHost["emitCall"];
  emitItem: HarnessHost["emitItem"];
  endBuilderSession: HarnessHost["endBuilderSession"];
  readonly fetchImpl: HarnessHost["fetchImpl"];
  guardTurn: HarnessHost["guardTurn"];
  history: HarnessHost["history"];
  historyView: HarnessHost["historyView"];
  readonly homeDir: HarnessHost["homeDir"];
  itemId: HarnessHost["itemId"];
  readonly limits: HarnessHost["limits"];
  mintTurnId: HarnessHost["mintTurnId"];
  readonly models: HarnessHost["models"];
  pump: HarnessHost["pump"];
  readonly registry: HarnessHost["registry"];
  rememberModelId: HarnessHost["rememberModelId"];
  requireLive: HarnessHost["requireLive"];
  resetRepeat: HarnessHost["resetRepeat"];
  resumeSession: HarnessHost["resumeSession"];
  runTurn: HarnessHost["runTurn"];
  servingSystem: HarnessHost["servingSystem"];
  readonly sessions: HarnessHost["sessions"];
  readonly shellStates: HarnessHost["shellStates"];
  readonly store: HarnessHost["store"];
  surface: HarnessHost["surface"];
  systemPrompt: HarnessHost["systemPrompt"];
  track: HarnessHost["track"];
  updateChecklist: HarnessHost["updateChecklist"];
  userContent: HarnessHost["userContent"];
  workspaceTrusted: HarnessHost["workspaceTrusted"];
};
