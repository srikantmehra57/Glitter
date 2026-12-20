// The store's extensions: skills, MCP servers and their OAuth, memory, the bundled catalog, the plugin library and marketplaces.
// One slice of `useAppStore`; the state type and shared helpers live in lib/store.ts.
import type { StoreApi } from "zustand";
import {
  bridge,
  catalogInstall,
  catalogList,
  catalogRemove,
  githubInstall,
  libraryCheckUpdates,
  libraryList,
  libraryRemove,
  librarySetEnabled,
  marketplaceAdd,
  marketplaceRefresh,
  marketplaceRemove,
  mcpOAuthDisconnect,
  mcpOAuthStatus as readMcpOAuthStatus,
  openUrl,
} from "../bridge";
import { describeError } from "../errors";
import { log } from "../logger";
import { type HarnessMcpConfig, type HarnessMcpStatus, type MemorySnapshot, type SkillRow } from "../types";
import {
  type AppStore,
  afterExtensionChange,
  currentThread,
  currentWorkspace,
  fetchListingAvatars,
  message,
  retryListingAvatars,
} from "../store";

type ExtensionKeys =
  | "harnessMcp"
  | "harnessMcpLoading"
  | "harnessMcpError"
  | "harnessMcpConfig"
  | "harnessMcpConfigLoading"
  | "harnessMcpConfigError"
  | "mcpOAuthStatus"
  | "memory"
  | "memoryLoading"
  | "memoryError"
  | "catalogEntries"
  | "catalogSkillsRoot"
  | "catalogLoading"
  | "catalogError"
  | "library"
  | "libraryLoading"
  | "libraryError"
  | "libraryUpdates"
  | "refreshSkills"
  | "setSkillDisabled"
  | "refreshHarnessMcp"
  | "refreshHarnessMcpConfig"
  | "addHarnessMcpServer"
  | "removeHarnessMcpServer"
  | "setHarnessMcpServerDisabled"
  | "refreshMcpOAuthStatus"
  | "startMcpOAuth"
  | "disconnectMcpOAuth"
  | "refreshMemory"
  | "saveMemoryEntry"
  | "deleteMemoryEntry"
  | "refreshCatalog"
  | "installCatalogEntry"
  | "removeCatalogEntry"
  | "refreshLibrary"
  | "installLibraryPlugin"
  | "setLibraryPluginEnabled"
  | "removeLibraryPlugin"
  | "addMarketplace"
  | "refreshMarketplace"
  | "removeMarketplace"
  | "checkLibraryUpdates";

export const createExtensionsSlice = (set: StoreApi<AppStore>["setState"], get: StoreApi<AppStore>["getState"]): Pick<AppStore, ExtensionKeys> => ({
  harnessMcp: null,
  harnessMcpLoading: null,
  harnessMcpError: null,
  harnessMcpConfig: null,
  harnessMcpConfigLoading: null,
  harnessMcpConfigError: null,
  mcpOAuthStatus: [],
  memory: null,
  memoryLoading: false,
  memoryError: null,
  catalogEntries: [],
  catalogSkillsRoot: null,
  catalogLoading: false,
  catalogError: null,
  library: null,
  libraryLoading: false,
  libraryError: null,
  libraryUpdates: [],
  refreshSkills: async (sessionId?: string) => {
    const id = sessionId ?? currentThread(get())?.sessionId;
    const thread = get().threads.find((item) => item.sessionId === id);
    if (!id || !thread || get().preview) return;
    try {
      const catalog = await bridge<{ skills?: SkillRow[] }>("listSkills", { sessionId: id, agentId: thread.agentId });
      set({ threads: get().threads.map((item) => item.sessionId === id ? { ...item, skills: catalog.skills ?? [] } : item) });
    } catch (error) {
      log.warn("skills.refresh.failed", { error: message(error) });
    }
  },

  setSkillDisabled: async (sessionId, name, disabled) => {
    const thread = get().threads.find((item) => item.sessionId === sessionId);
    const catalog = await bridge<{ skills?: SkillRow[] }>("setSkillDisabled", { sessionId, agentId: thread?.agentId ?? "harness", name, disabled });
    set({ threads: get().threads.map((item) => item.sessionId === sessionId ? { ...item, skills: catalog.skills ?? item.skills ?? [] } : item) });
  },

  refreshHarnessMcp: async (sessionId, refresh = false) => {
    if (get().harnessMcpLoading === sessionId) return;
    set({ harnessMcpLoading: sessionId, harnessMcp: { servers: [], error: null }, harnessMcpError: null });
    try {
      const status = await bridge<HarnessMcpStatus>("harnessMcp", { sessionId, agentId: "harness", ...(refresh ? { refresh: true } : {}) });
      if (currentThread(get())?.sessionId === sessionId) set({ harnessMcp: { servers: status.servers ?? [], error: status.error ?? null } });
    } catch (error) {
      if (currentThread(get())?.sessionId === sessionId) set({ harnessMcpError: describeError("Could not load the Harness MCP servers", error) });
    } finally {
      if (get().harnessMcpLoading === sessionId && currentThread(get())?.sessionId === sessionId) set({ harnessMcpLoading: null });
    }
  },

  refreshHarnessMcpConfig: async (sessionId) => {
    if (get().harnessMcpConfigLoading === sessionId) return;
    set({ harnessMcpConfigLoading: sessionId, harnessMcpConfig: { servers: [], error: null }, harnessMcpConfigError: null });
    try {
      const config = await bridge<HarnessMcpConfig>("harnessMcpConfig", { sessionId, agentId: "harness" });
      if (currentThread(get())?.sessionId === sessionId) set({ harnessMcpConfig: { servers: config.servers ?? [], error: config.error ?? null } });
    } catch (error) {
      if (currentThread(get())?.sessionId === sessionId) set({ harnessMcpConfigError: describeError("Could not load the Harness MCP configuration", error) });
    } finally {
      if (get().harnessMcpConfigLoading === sessionId && currentThread(get())?.sessionId === sessionId) set({ harnessMcpConfigLoading: null });
    }
  },

  addHarnessMcpServer: async (sessionId, scope, server) => {
    const config = await bridge<HarnessMcpConfig>("harnessMcpAddServer", { sessionId, agentId: "harness", scope, server });
    if (currentThread(get())?.sessionId === sessionId) set({ harnessMcpConfig: { servers: config.servers ?? [], error: config.error ?? null }, harnessMcpConfigError: null });
    await get().refreshHarnessMcp(sessionId, true);
  },

  removeHarnessMcpServer: async (sessionId, scope, name) => {
    const config = await bridge<HarnessMcpConfig>("harnessMcpRemoveServer", { sessionId, agentId: "harness", scope, name });
    if (currentThread(get())?.sessionId === sessionId) set({ harnessMcpConfig: { servers: config.servers ?? [], error: config.error ?? null }, harnessMcpConfigError: null });
    await get().refreshHarnessMcp(sessionId, true);
  },

  setHarnessMcpServerDisabled: async (sessionId, scope, name, disabled) => {
    const config = await bridge<HarnessMcpConfig>("harnessMcpSetServerDisabled", { sessionId, agentId: "harness", scope, name, disabled });
    if (currentThread(get())?.sessionId === sessionId) set({ harnessMcpConfig: { servers: config.servers ?? [], error: config.error ?? null }, harnessMcpConfigError: null });
    await get().refreshHarnessMcp(sessionId, true);
  },

  refreshMcpOAuthStatus: async () => {
    try {
      const rows = await readMcpOAuthStatus();
      set({ mcpOAuthStatus: rows });
    } catch {
      /* keep prior status on transient keychain lock */
    }
  },

  startMcpOAuth: async (sessionId, serverName) => {
    const result = await bridge<{ authorizeUrl: string; serverUrl: string }>("harnessMcpOAuthStart", { sessionId, agentId: "harness", serverName });
    await openUrl(result.authorizeUrl);
    if (get().preview) {
      await get().refreshMcpOAuthStatus();
      await get().refreshHarnessMcp(sessionId, true);
    }
    return result;
  },

  disconnectMcpOAuth: async (serverUrl, sessionId) => {
    const rows = await mcpOAuthDisconnect(serverUrl);
    set({ mcpOAuthStatus: rows });
    if (sessionId && currentThread(get())?.sessionId === sessionId) {
      await get().refreshHarnessMcp(sessionId, true);
    }
  },

  refreshMemory: async () => {
    set({ memoryLoading: true, memoryError: null });
    try {
      const workspace = currentWorkspace(get());
      const snapshot = await bridge<MemorySnapshot>("memoryList", {
        agentId: "harness",
        ...(workspace?.grantId ? { grantId: workspace.grantId } : {}),
      });
      set({ memory: snapshot });
    } catch (error) {
      set({ memoryError: describeError("Could not load durable memory", error) });
    } finally {
      set({ memoryLoading: false });
    }
  },

  saveMemoryEntry: async (input) => {
    const workspace = currentWorkspace(get());
    await bridge("memorySave", {
      agentId: "harness",
      ...(workspace?.grantId ? { grantId: workspace.grantId } : {}),
      ...(input.id ? { id: input.id } : {}),
      scope: input.scope,
      ...(input.kind ? { kind: input.kind } : {}),
      title: input.title,
      content: input.content,
      ...(input.tags?.length ? { tags: input.tags } : {}),
    });
    await get().refreshMemory();
  },

  deleteMemoryEntry: async (input) => {
    const workspace = currentWorkspace(get());
    await bridge("memoryDelete", {
      agentId: "harness",
      ...(workspace?.grantId ? { grantId: workspace.grantId } : {}),
      scope: input.scope,
      ...(input.id ? { id: input.id } : {}),
      ...(input.clearAll ? { clearAll: true } : {}),
    });
    await get().refreshMemory();
  },

  refreshCatalog: async () => {
    if (get().catalogLoading) return;
    set({ catalogLoading: true, catalogError: null });
    try {
      const listed = await catalogList(currentWorkspace(get())?.grantId ?? undefined);
      set({ catalogEntries: listed.entries ?? [], catalogSkillsRoot: listed.skillsRoot ?? null, catalogError: listed.error });
    } catch (error) {
      set({ catalogError: describeError("Could not load the extension store", error) });
    } finally {
      set({ catalogLoading: false });
    }
  },

  installCatalogEntry: async (id, sessionId) => {
    const result = await catalogInstall(id, currentWorkspace(get())?.grantId ?? undefined);
    await get().refreshCatalog();
    const thread = sessionId ? get().threads.find((item) => item.sessionId === sessionId) : undefined;
    if (sessionId && thread) {
      await get().refreshSkills(sessionId);
      await get().refreshHarnessMcp(sessionId, true);
    }
    return result;
  },

  removeCatalogEntry: async (id, sessionId) => {
    const result = await catalogRemove(id, currentWorkspace(get())?.grantId ?? undefined);
    await get().refreshCatalog();
    const thread = sessionId ? get().threads.find((item) => item.sessionId === sessionId) : undefined;
    if (sessionId && thread) {
      await get().refreshSkills(sessionId);
      await get().refreshHarnessMcp(sessionId, true);
    }
    return result;
  },

  refreshLibrary: async () => {
    if (get().libraryLoading) return;
    set({ libraryLoading: true, libraryError: null });
    try {
      const library = await libraryList();
      set({ library, libraryError: library.problems.length ? library.problems.join(" ") : null });
      if (library.avatarsPending) void fetchListingAvatars(get);
    } catch (error) {
      set({ libraryError: describeError("Could not read your plugins", error) });
    } finally {
      set({ libraryLoading: false });
    }
  },

  installLibraryPlugin: async (token, selected, sessionId) => {
    const outcome = await githubInstall(token, selected);
    await afterExtensionChange(get, sessionId);
    set({ libraryUpdates: get().libraryUpdates.filter((update) => update.id !== outcome.id) });
    return outcome;
  },

  setLibraryPluginEnabled: async (id, enabled, sessionId) => {
    const outcome = await librarySetEnabled(id, enabled);
    await afterExtensionChange(get, sessionId);
    return outcome;
  },

  removeLibraryPlugin: async (id, sessionId) => {
    const problems = await libraryRemove(id);
    set({ libraryUpdates: get().libraryUpdates.filter((update) => !(update.kind === "plugin" && update.id === id)) });
    await afterExtensionChange(get, sessionId);
    return problems;
  },

  addMarketplace: async (token) => {
    const source = await marketplaceAdd(token);
    retryListingAvatars();
    await get().refreshLibrary();
    return source;
  },

  refreshMarketplace: async (id) => {
    const source = await marketplaceRefresh(id);
    retryListingAvatars();
    set({ libraryUpdates: get().libraryUpdates.filter((update) => !(update.kind === "marketplace" && update.id === id)) });
    await get().refreshLibrary();
    return source;
  },

  removeMarketplace: async (id) => {
    await marketplaceRemove(id);
    await get().refreshLibrary();
  },

  checkLibraryUpdates: async () => {
    const updates = await libraryCheckUpdates();
    set({ libraryUpdates: updates });
    return updates;
  },
});
