// The store's workspaces and trust: the workspace dialog and folder picker, add/update/remove/select, thread loading, the list window and the trust prompt.
// One slice of `useAppStore`; the state type and shared helpers live in lib/store.ts.
import type { StoreApi } from "zustand";
import { pickFolder, removeGrant, setWorkspaceTrust, trustPreview, verifyGrants } from "../bridge";
import { describeError } from "../errors";
import { isTauri, uid, workspaceName } from "../format";
import { type Workspace } from "../types";
import {
  type AppStore,
  beginWorkspaceSelection,
  cancelThreadTurns,
  listWorkspaceThreads,
  mirrorWorkspaceTrust,
  persistMemory,
  releaseThreadSessions,
  scheduleMemory,
  switchDraft,
  versions,
} from "../store";

type WorkspaceKeys =
  | "listSince"
  | "showAllWorkspaces"
  | "workspaceDialog"
  | "setWorkspaceDialogOpen"
  | "pickWorkspaceFolder"
  | "addWorkspace"
  | "updateWorkspace"
  | "removeWorkspace"
  | "setListSince"
  | "setShowAllWorkspaces"
  | "trustDialog"
  | "openTrustDialog"
  | "closeTrustDialog"
  | "promptWorkspaceTrust"
  | "confirmTrust"
  | "untrustWorkspace"
  | "selectWorkspace"
  | "loadWorkspaceThreads";

export const createWorkspacesSlice = (set: StoreApi<AppStore>["setState"], get: StoreApi<AppStore>["getState"]): Pick<AppStore, WorkspaceKeys> => ({
  listSince: null,
  showAllWorkspaces: false,
  workspaceDialog: null,
  setWorkspaceDialogOpen: (open, workspaceId) => set({ workspaceDialog: open ? { picking: false, workspaceId } : null }),
  pickWorkspaceFolder: async (details) => {
    if (get().workspaceDialog?.picking) return;
    if (get().workspaceDialog) set({ workspaceDialog: { picking: true } });
    try {
      const picked = await pickFolder();
      if (!picked) {
        if (get().workspaceDialog) set({ workspaceDialog: { picking: false } });
        return;
      }
      set({ workspaceDialog: null, error: null });
      await get().addWorkspace(picked.path, picked.grantId, details);
      // A grant that never reached the keyring dies with the process; say so
      // now rather than letting the folder go ungranted at the next launch.
      if (picked.warning) set({ error: `Access to this folder could not be saved: ${picked.warning}` });
    } catch (cause) {
      const error = describeError("Could not open the folder", cause);
      set(get().workspaceDialog ? { workspaceDialog: { picking: false, error } } : { error });
    }
  },

  addWorkspace: async (path, grantId = null, details = {}) => {
    const norm = (value: string) => value.replace(/[/\\]+$/, "");
    let existing = get().workspaces.find((item) => norm(item.path) === norm(path));
    // Stored path may be non-canonical where the picked one is canonical
    // (symlinked parents, /tmp aliases): ask native whether the picked grant
    // covers an existing ungranted entry, and merge instead of duplicating.
    if (!existing && grantId && isTauri()) {
      const candidates = get().workspaces.filter((item) => !item.grantId);
      if (candidates.length) {
        try {
          const verdicts = await verifyGrants(candidates.map((item) => ({ id: grantId, path: item.path })));
          existing = candidates[verdicts.findIndex((verdict) => verdict.ok)];
        } catch { /* fall through to a fresh entry */ }
      }
    }
    // A picker can reopen an existing folder. Only explicit choices replace its
    // display settings, including when a lost grant is restored via an alias.
    const name = details.name?.trim() || existing?.name || workspaceName(path);
    const icon = details.icon ?? existing?.icon;
    const status = details.status ?? existing?.status;
    if (existing) {
      const regrant = grantId && (existing.grantId !== grantId || existing.path !== path);
      if (regrant || name !== existing.name || icon !== existing.icon || status !== existing.status) {
        const updated = { ...existing, name, icon, status, ...(regrant ? { path, grantId } : {}) };
        set({ workspaces: get().workspaces.map((item) => item.id === updated.id ? updated : item) });
        await get().save();
        if (regrant) await mirrorWorkspaceTrust(get().workspaces);
      }
      await get().selectWorkspace(existing.id);
      return;
    }
    const workspace: Workspace = { id: uid(), path, name, icon, status, grantId };
    set({ workspaces: [...get().workspaces, workspace] });
    await get().save();
    await get().selectWorkspace(workspace.id);
  },

  updateWorkspace: async (id, { name, icon, status }) => {
    if (!get().workspaces.some((item) => item.id === id)) return;
    set({ workspaces: get().workspaces.map((item) => item.id === id ? { ...item, name: name?.trim() || workspaceName(item.path), icon, status } : item) });
    await get().save();
  },

  removeWorkspace: (id) => {
    const removed = get().workspaces.find((workspace) => workspace.id === id);
    const removedThreads = get().threads.filter((thread) => removed?.path === thread.workspacePath);
    const stopped = cancelThreadTurns(removedThreads);
    releaseThreadSessions(removedThreads.map((thread) => thread.sessionId), stopped);
    if (removed?.grantId) void removeGrant(removed.grantId).catch(() => {});
    const workspaces = get().workspaces.filter((workspace) => workspace.id !== id);
    const threadMeta = { ...get().threadMeta };
    for (const thread of removedThreads) threadMeta[thread.sessionId] = { ...threadMeta[thread.sessionId], deleted: true, archived: true };
    const browserVisualDiffs = { ...get().browserVisualDiffs };
    if (removed) {
      const prefix = `${removed.path}\u0000`;
      for (const key of Object.keys(browserVisualDiffs)) {
        if (key === removed.path || key.startsWith(prefix)) delete browserVisualDiffs[key];
      }
    }
    const arenaRace = get().arenaRace;
    const clearingArena = arenaRace?.workspaceId === id;
    ++versions.selection;
    set({
      workspaces,
      ...(get().selectedWorkspaceId === id ? switchDraft(get(), workspaces[0]?.id ?? null, null) : {}),
      ...(get().selectedWorkspaceId === id && get().inspectorTab === "visual" ? { inspectorTab: "changes", dockTab: "changes" } : {}),
      ...(clearingArena ? { arenaRace: null, arenaOpen: false, arenaPickedHunks: {} } : {}),
      threads: get().threads.filter((thread) => workspaces.some((workspace) => workspace.path === thread.workspacePath)),
      threadMeta,
      browserVisualDiffs,
    });
    void get().save();
    void persistMemory(get());
    void get().refreshGit();
  },

  setListSince: (value) => set({ listSince: value }),
  setShowAllWorkspaces: (value) => set({ showAllWorkspaces: value }),

  trustDialog: null,
  openTrustDialog: async (workspaceId, prefetched) => {
    const workspace = get().workspaces.find((item) => item.id === workspaceId);
    if (!workspace || !workspace.grantId) return;
    if (prefetched) {
      set({ trustDialog: { workspaceId, loading: false, error: null, preview: prefetched } });
      return;
    }
    set({ trustDialog: { workspaceId, loading: true, error: null, preview: null } });
    try {
      const preview = await trustPreview(workspace.grantId);
      if (get().trustDialog?.workspaceId !== workspaceId) return;
      set({ trustDialog: { workspaceId, loading: false, error: null, preview } });
    } catch (error) {
      if (get().trustDialog?.workspaceId !== workspaceId) return;
      set({ trustDialog: { workspaceId, loading: false, error: describeError("Could not preview trusted content", error), preview: null } });
    }
  },

  closeTrustDialog: () => set({ trustDialog: null }),

  // First-open trust prompt: preview the workspace's skills/rules once. If
  // there's anything to trust, open the dialog with the fetched preview;
  // either way trustPrompted is persisted so cancel never re-asks.
  promptWorkspaceTrust: async (workspaceId) => {
    const workspace = get().workspaces.find((item) => item.id === workspaceId);
    if (!workspace || workspace.trusted === true || workspace.trustPrompted === true || !workspace.grantId || get().preview) return;
    const markPrompted = () => {
      set({ workspaces: get().workspaces.map((item) => item.id === workspaceId ? { ...item, trustPrompted: true } : item) });
      void get().save();
    };
    try {
      const preview = await trustPreview(workspace.grantId);
      markPrompted();
      if (preview.skills.length > 0 || preview.rules) await get().openTrustDialog(workspaceId, preview);
    } catch {
      markPrompted();
    }
  },

  confirmTrust: async () => {
    const dialog = get().trustDialog;
    if (!dialog || !dialog.preview) return;
    const workspace = get().workspaces.find((item) => item.id === dialog.workspaceId);
    if (!workspace) return;
    // The decision counts once the native side holds it; if it cannot, say so and stay untrusted.
    if (workspace.grantId) {
      try { await setWorkspaceTrust(workspace.grantId, true); } catch (error) { set({ error: describeError("Could not trust this workspace", error) }); return; }
    }
    set({ workspaces: get().workspaces.map((item) => item.id === workspace.id ? { ...item, trusted: true } : item), trustDialog: null });
    scheduleMemory(get);
    // Trust lives in the settings document; without a save the next launch
    // runs untrusted again with no dialog to re-trust.
    void get().save();
    // Trusting the selected workspace restarts a running untrusted host.
    if (workspace.id === get().selectedWorkspaceId && get().hostInfo) {
      try { await get().startHost(); } catch (error) { set({ error: describeError("Could not reconnect", error) }); }
    }
  },

  untrustWorkspace: async (workspaceId) => {
    const workspace = get().workspaces.find((item) => item.id === workspaceId);
    if (!workspace?.trusted) return;
    // Untrusting must reach the native record or the agent keeps loading the folder's rules.
    if (workspace.grantId) {
      try { await setWorkspaceTrust(workspace.grantId, false); } catch (error) { set({ error: describeError("Could not stop trusting this workspace", error) }); return; }
    }
    set({ workspaces: get().workspaces.map((item) => item.id === workspaceId ? { ...item, trusted: false } : item) });
    scheduleMemory(get);
    void get().save();
    if (workspaceId === get().selectedWorkspaceId && get().hostInfo) {
      try { await get().startHost(); } catch (error) { set({ error: describeError("Could not reconnect", error) }); }
    }
  },

  selectWorkspace: async (id) => {
    const begun = beginWorkspaceSelection(get, set, id);
    if (!begun) return;
    if (get().preview) { await get().refreshModels(); return; }
    // The listing is applied while its workspace is still the open one. Tying it
    // to the selection *version* dropped it whenever the user did anything else
    // meanwhile (even starting a thread), leaving the sidebar without its threads.
    await listWorkspaceThreads(get, set, begun.workspace, () => get().selectedWorkspaceId === id, false);
    void get().promptWorkspaceTrust(id);
  },

  // Expanding a workspace in the tree fills its thread list without stealing
  // the selection, so several workspaces can stay open side by side.
  loadWorkspaceThreads: async (id) => {
    const workspace = get().workspaces.find((item) => item.id === id);
    if (!workspace || get().preview || !workspace.grantId) return;
    // A background expansion only fills a list, so it stays valid however the
    // selection moves — until the workspace itself is removed.
    await listWorkspaceThreads(get, set, workspace, () => get().workspaces.some((item) => item.id === id), true);
  },
});
