// The store's providers and models: provider status, ChatGPT sign-in, the model library and catalog, model tests and role probes (refreshModels and changeProvider stay in store.ts with the in-flight listing and write queue they own).
// One slice of `useAppStore`; the state type and shared helpers live in lib/store.ts.
import type { StoreApi } from "zustand";
import { type ChatGptStatus } from "../../../../../packages/glitter-harness/src/chatgpt-plan";
import { modelLibraryExclusions } from "../../../../../packages/glitter-harness/src/model-library-migration";
import {
  bridge,
  listProviderModels,
  modelLibraryList,
  modelLibraryPut,
  modelLibraryRemove,
  providerKeysGet,
} from "../bridge";
import { describeError } from "../errors";
import { KEYED_PROVIDER_IDS, withChatGptProvider } from "../providers";
import { type ModelTestResult, type OrchestratorProbeResult } from "../types";
import {
  type AppStore,
  chatGptAction,
  invalidateModelCatalog,
  readModelCatalog,
  updateChatGptStatus,
  versions,
} from "../store";

type ModelKeys =
  | "providerStatus"
  | "providerStatusError"
  | "chatGptStatus"
  | "chatGptBusy"
  | "chatGptError"
  | "modelLibrary"
  | "modelLibraryError"
  | "models"
  | "modelsLoading"
  | "modelsError"
  | "agentModes"
  | "refreshProviders"
  | "refreshChatGpt"
  | "signInChatGpt"
  | "cancelChatGpt"
  | "signOutChatGpt"
  | "refreshModelLibrary"
  | "putModelEntry"
  | "removeModelEntry"
  | "fetchProviderModels"
  | "loadModelCatalog"
  | "testModel"
  | "probeOrchestratorRole";

export const createModelsSlice = (set: StoreApi<AppStore>["setState"], get: StoreApi<AppStore>["getState"]): Pick<AppStore, ModelKeys> => ({
  providerStatus: null,
  providerStatusError: null,
  chatGptStatus: null,
  chatGptBusy: false,
  chatGptError: null,
  modelLibrary: null,
  modelLibraryError: null,
  models: [],
  modelsLoading: false,
  modelsError: null,
  agentModes: {},
  refreshProviders: async () => {
    const version = ++versions.providers;
    try {
      const rows = withChatGptProvider(await providerKeysGet(KEYED_PROVIDER_IDS), get().chatGptStatus);
      if (version === versions.providers) {
        const changed = JSON.stringify(rows) !== JSON.stringify(get().providerStatus);
        set({ providerStatus: rows, providerStatusError: null });
        if (changed) {
          invalidateModelCatalog();
          set({ models: get().models.filter((model) => rows.some((row) => row.id === model.providerId && row.configured)) });
          await get().refreshModels();
        }
      }
    } catch (error) {
      // Pickers fall back to ids alone; the Providers page shows the error.
      if (version === versions.providers) set({ providerStatusError: describeError("Could not read saved providers", error) });
    }
  },

  refreshChatGpt: async () => {
    const revision = versions.chatGpt;
    try {
      const status = await bridge<ChatGptStatus>("chatGptStatus");
      if (revision === versions.chatGpt) updateChatGptStatus(status);
    } catch (error) {
      if (revision === versions.chatGpt) set({ chatGptError: describeError("Could not read ChatGPT accounts", error) });
    }
  },
  signInChatGpt: (accountId, consent = false) => chatGptAction("Could not start ChatGPT sign-in", () => bridge<ChatGptStatus>("chatGptSignIn", { ...(accountId ? { accountId } : {}), consent })),
  cancelChatGpt: () => chatGptAction("Could not cancel ChatGPT sign-in", () => bridge<ChatGptStatus>("chatGptCancel")),
  signOutChatGpt: (accountId) => chatGptAction("Could not sign out of ChatGPT", () => bridge<ChatGptStatus>("chatGptSignOut", { accountId })),

  refreshModelLibrary: async (refreshCatalog = false) => {
    try {
      const state = get();
      const defaults = [state.defaultModel, ...Object.values(state.orchestratorModels ?? {}).map((role) => role?.modelId), state.suggestionsModelId]
        .filter((id): id is string => Boolean(id?.includes("/")));
      const { entries } = await modelLibraryList({ defaults, migration: modelLibraryExclusions(state.modelLibraryMigration) });
      const changed = JSON.stringify(entries) !== JSON.stringify(state.modelLibrary);
      if (refreshCatalog || changed) invalidateModelCatalog();
      set({ modelLibrary: entries, modelLibraryError: null });
      await get().refreshModels(refreshCatalog);
    } catch (error) {
      set({ modelLibraryError: describeError("Could not load the model library", error) });
    }
  },

  putModelEntry: async (entry) => {
    const { entries } = await modelLibraryPut(entry);
    invalidateModelCatalog();
    set({ modelLibrary: entries, modelLibraryError: null });
    await get().refreshModels();
  },

  removeModelEntry: async (modelId) => {
    const { entries } = await modelLibraryRemove(modelId);
    invalidateModelCatalog();
    set({ modelLibrary: entries, modelLibraryError: null, models: get().models.filter((model) => model.modelId !== modelId) });
    // Saved defaults are import sources on startup; clear references so a removed
    // model cannot be silently imported again. Existing threads remain untouched.
    const state = get();
    const orchestratorModels = Object.fromEntries(Object.entries(state.orchestratorModels ?? {}).filter(([, role]) => role?.modelId !== modelId));
    await state.commitSettings({
      ...(state.defaultModel === modelId ? { defaultModel: "", defaultProviderId: undefined } : {}),
      ...(state.suggestionsModelId === modelId ? { suggestionsModelId: undefined } : {}),
      orchestratorModels,
    });
    await get().refreshModels();
  },

  fetchProviderModels: async (providerId, refresh = false) => {
    const { models } = await listProviderModels(providerId, refresh);
    return models;
  },

  loadModelCatalog: async () => {
    return (await readModelCatalog("harness", get().preview, undefined, true)).models;
  },

  testModel: async (_agentId, model) => {
    return bridge<ModelTestResult>("testModel", { agentId: "harness", modelId: model.modelId }, { timeoutMs: 45_000 });
  },

  probeOrchestratorRole: async (role, model, options) => {
    const providerId = model.providerId ?? (model.modelId.includes("/") ? model.modelId.slice(0, model.modelId.indexOf("/")) : "");
    if (!providerId) throw new Error(`${model.modelId} does not name a provider.`);
    return bridge<OrchestratorProbeResult>("orchestratorProbe", { agentId: "harness", role, providerId, modelId: model.modelId, ...(options?.refresh ? { refresh: true } : {}) });
  },
});
