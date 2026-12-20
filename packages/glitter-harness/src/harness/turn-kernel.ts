// The host services the turn-engine collaborators share, typed from the host's
// own members so a signature change flows through. HarnessHost builds it once
// (`buildKernel`); a method that moved to a collaborator stays here, pointing
// at that collaborator, so the areas reach each other only through the kernel.
import type { HarnessHost } from "./host.js";

export type TurnKernel = {
  appendBuilderMessage: HarnessHost["appendBuilderMessage"];
  appendLeadMessage: HarnessHost["appendLeadMessage"];
  changed: HarnessHost["changed"];
  readonly delegating: HarnessHost["delegating"];
  readonly emit: HarnessHost["emit"];
  emitItem: HarnessHost["emitItem"];
  endBuilderSession: HarnessHost["endBuilderSession"];
  guardTurn: HarnessHost["guardTurn"];
  readonly homeDir: HarnessHost["homeDir"];
  itemId: HarnessHost["itemId"];
  readonly limits: HarnessHost["limits"];
  mintTurnId: HarnessHost["mintTurnId"];
  pump: HarnessHost["pump"];
  requireLive: HarnessHost["requireLive"];
  resetRepeat: HarnessHost["resetRepeat"];
  resumeSession: HarnessHost["resumeSession"];
  runTurn: HarnessHost["runTurn"];
  readonly sessions: HarnessHost["sessions"];
  readonly shellStates: HarnessHost["shellStates"];
  readonly store: HarnessHost["store"];
  track: HarnessHost["track"];
  updateChecklist: HarnessHost["updateChecklist"];
  userContent: HarnessHost["userContent"];
  workspaceTrusted: HarnessHost["workspaceTrusted"];
};
