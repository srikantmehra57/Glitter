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
  ask: HarnessHost["ask"];
  cacheKey: HarnessHost["cacheKey"];
  callModel: ModelCaller["callModel"];
  changed: HarnessHost["changed"];
  readonly checks: HarnessHost["checks"];
  commandContext: HarnessHost["commandContext"];
  readonly commands: HarnessHost["commands"];
  readonly credentials: HarnessHost["credentials"];
  currentAttachments: HarnessHost["currentAttachments"];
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
  hook: HarnessHost["hook"];
  itemId: HarnessHost["itemId"];
  itemPresentation: HarnessHost["itemPresentation"];
  readonly limits: HarnessHost["limits"];
  markStarted: HarnessHost["markStarted"];
  mintTurnId: HarnessHost["mintTurnId"];
  readonly models: HarnessHost["models"];
  orchestratorProbe: HarnessHost["orchestratorProbe"];
  readonly protected: HarnessHost["protected"];
  pump: HarnessHost["pump"];
  readonly registry: HarnessHost["registry"];
  rememberModelId: HarnessHost["rememberModelId"];
  requireLive: HarnessHost["requireLive"];
  resetRepeat: HarnessHost["resetRepeat"];
  resumeSession: HarnessHost["resumeSession"];
  readonly rules: HarnessHost["rules"];
  runTurn: HarnessHost["runTurn"];
  scopedRules: HarnessHost["scopedRules"];
  servingSystem: HarnessHost["servingSystem"];
  readonly sessions: HarnessHost["sessions"];
  shellState: HarnessHost["shellState"];
  readonly shellStates: HarnessHost["shellStates"];
  readonly store: HarnessHost["store"];
  streamAuxiliaryChat: ModelCaller["streamAuxiliaryChat"];
  surface: HarnessHost["surface"];
  systemPrompt: HarnessHost["systemPrompt"];
  toolBase: HarnessHost["toolBase"];
  toolItemId: HarnessHost["toolItemId"];
  track: HarnessHost["track"];
  readonly tuning: HarnessHost["tuning"];
  updateChecklist: HarnessHost["updateChecklist"];
  userContent: HarnessHost["userContent"];
  userText: HarnessHost["userText"];
  withRepeat: HarnessHost["withRepeat"];
  workspaceTrusted: HarnessHost["workspaceTrusted"];
};
