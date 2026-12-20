// The store's composer: its draft state, images and context references, attachments from pickers and drops, the draft's worktree, and the read-only file viewer.
// One slice of `useAppStore`; the state type and shared helpers live in lib/store.ts.
import type { StoreApi } from "zustand";
import { relativeToWorkspace } from "../agent";
import { mockWorkspaceFile, readDroppedPaths, readWorkspaceFile } from "../bridge";
import { MAX_DROP_FILES, MAX_IMAGE_BYTES, refPathForDrop } from "../drop";
import { describeError } from "../errors";
import { isTauri, uid } from "../format";
import { type ComposerImage, type ContextRef } from "../types";
import { type AppStore, UNGRANTED_ERROR, activeWorkspace, draftKey, scheduleDraft, scheduleMemory } from "../store";

type ComposerKeys =
  | "composer"
  | "images"
  | "contextRefs"
  | "fileView"
  | "closeFile"
  | "openFile"
  | "attachImages"
  | "attachDroppedPaths"
  | "clearImages"
  | "addContextRefs"
  | "removeContextRef"
  | "setComposer"
  | "setDraftWorktree";

export const createComposerSlice = (set: StoreApi<AppStore>["setState"], get: StoreApi<AppStore>["getState"]): Pick<AppStore, ComposerKeys> => ({
  composer: "",
  images: [],
  contextRefs: [],
  fileView: null,
  closeFile: () => set({ fileView: null }),
  openFile: async (raw) => {
    const workspace = activeWorkspace(get());
    if (!workspace) return;
    const path = relativeToWorkspace(raw, workspace.path);
    set({ dockOpen: true, terminalOpen: false, browserOpen: false, dockTab: "files", inspectorTab: "files" });
    scheduleMemory(get);
    if (!path) { set({ fileView: { path: raw, loading: false, error: "That file is outside this workspace, so it cannot be shown here." } }); return; }
    if (!workspace.grantId && isTauri() && !get().preview) { set({ fileView: { path, loading: false, error: UNGRANTED_ERROR } }); return; }
    const pending = { path, loading: true };
    set({ fileView: pending });
    // The answer belongs to this request only: another file, a closed viewer
    // or a different folder in view all leave it unused.
    const owns = () => get().fileView === pending && (activeWorkspace(get())?.grantId ?? null) === (workspace.grantId ?? null);
    try {
      const file = get().preview ? mockWorkspaceFile(path) : await readWorkspaceFile(workspace.grantId ?? "preview", path);
      if (owns()) set({ fileView: { path, loading: false, file } });
    } catch (error) {
      if (owns()) set({ fileView: { path, loading: false, error: describeError("Could not open the file", error) } });
    }
  },

  attachImages: async (files) => {
    const key = draftKey(get());
    try {
      const selected = Array.from(files);
      if (selected.some((file) => !file.type.startsWith("image/") || file.size === 0)) throw new Error("Choose non-empty image files.");
      if (selected.some((file) => file.size > MAX_IMAGE_BYTES)) throw new Error("Images must be 10 MB or smaller in this client.");
      const images = await Promise.all(selected.map((file) => new Promise<ComposerImage>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const base64Data = String(reader.result ?? "").split(",")[1];
          if (!base64Data) { reject(new Error(`Could not read ${file.name}`)); return; }
          resolve({ mediaType: file.type, base64Data, name: file.name });
        };
        reader.onerror = () => reject(reader.error);
        reader.onabort = () => reject(new Error("Image loading cancelled"));
        reader.readAsDataURL(file);
      })));
      const state = get();
      if (draftKey(state) === key) set({ images: [...state.images, ...images] });
      else {
        const draft = state.drafts[key] ?? { text: "", images: [] };
        set({ drafts: { ...state.drafts, [key]: { ...draft, images: [...draft.images, ...images] } } });
      }
    } catch (error) { set({ error: describeError("Attachment failed", error) }); }
  },

  attachDroppedPaths: async (paths) => {
    const key = draftKey(get());
    const root = activeWorkspace(get())?.path;
    try {
      const candidates = [...new Set(paths.map((path) => path.trim()).filter(Boolean))];
      if (!candidates.length) return;
      const inspected = await readDroppedPaths(candidates);
      const inlined = inspected.filter((file) => file.mediaType && file.base64Data);
      // Missing files (error, no media type, not a dir) are skipped; image
      // failures keep their media type and land as references instead.
      const referenced = inspected.filter((file) => !(file.mediaType && file.base64Data) && (!file.error || file.mediaType || file.isDir));
      const images: ComposerImage[] = inlined.map((file) => ({ mediaType: file.mediaType!, base64Data: file.base64Data!, name: file.name }));
      const refs: ContextRef[] = referenced.map((file) => ({ id: uid(), kind: file.isDir ? "folder" : "file", path: refPathForDrop(file.path, root) }));
      const state = get();
      if (draftKey(state) === key) {
        const seen = new Set(state.contextRefs.map((ref) => ref.path));
        set({ images: [...state.images, ...images], contextRefs: [...state.contextRefs, ...refs.filter((ref) => ref.path && !seen.has(ref.path))] });
      } else {
        const draft = state.drafts[key] ?? { text: "", images: [] };
        const seen = new Set(draft.refs?.map((ref) => ref.path) ?? []);
        set({ drafts: { ...state.drafts, [key]: { ...draft, images: [...draft.images, ...images], refs: [...(draft.refs ?? []), ...refs.filter((ref) => ref.path && !seen.has(ref.path))] } } });
      }
      const notices = inspected.filter((file) => file.error).map((file) => `${file.name}: ${file.error}`);
      if (candidates.length > MAX_DROP_FILES) notices.push(`Only the first ${MAX_DROP_FILES} files were attached.`);
      if (notices.length) set({ error: notices.slice(0, 3).join(" ") + (notices.length > 3 ? ` (+${notices.length - 3} more)` : "") });
      scheduleMemory(get);
    } catch (error) { set({ error: describeError("Attachment failed", error) }); }
  },

  clearImages: () => set({ images: [] }),
  addContextRefs: (refs) => {
    const seen = new Set(get().contextRefs.map((ref) => ref.path));
    const next = refs.filter((ref) => ref.path && !seen.has(ref.path));
    if (!next.length) return;
    set({ contextRefs: [...get().contextRefs, ...next] });
    scheduleMemory(get);
  },
  removeContextRef: (id) => {
    set({ contextRefs: get().contextRefs.filter((ref) => ref.id !== id) });
    scheduleMemory(get);
  },
  setComposer: (value) => { set({ composer: value }); scheduleDraft(get); },
  setDraftWorktree: (worktree) => {
    const id = get().selectedWorkspaceId;
    if (!id) return;
    const key = `project:${id}`;
    const draft = get().drafts[key] ?? { text: "", images: [] };
    set({ drafts: { ...get().drafts, [key]: { ...draft, worktree: worktree ? { base: worktree.base.trim().slice(0, 256) } : undefined } } });
    scheduleMemory(get);
  },
});
