// The store's in-app Browser: its page state and frames, control, visual diffs and the element picker's attachment.
// One slice of `useAppStore`; the state type and shared helpers live in lib/store.ts.
import type { StoreApi } from "zustand";
import { elementDisplayLabel } from "../../../../../packages/glitter-harness/src/browser-inspect";
import { browserViewKey } from "../../../../../packages/glitter-harness/src/browser-types";
import {
  formatVisualDiffPrompt,
  MAX_VISUAL_IMAGE_BYTES,
} from "../../../../../packages/glitter-harness/src/browser-visual-format";
import { bridge } from "../bridge";
import { describeError } from "../errors";
import { uid } from "../format";
import { type BrowserControlResult, type ContextRef } from "../types";
import { type AppStore, activeWorkspace, recordVisualDiff, scheduleMemory } from "../store";

type BrowserKeys =
  | "browserOpen"
  | "browserState"
  | "browserFrame"
  | "browserBusy"
  | "browserError"
  | "browserVisualDiffs"
  | "setBrowserOpen"
  | "openVisualDiff"
  | "dismissVisualDiff"
  | "sendVisualDiffToAgent"
  | "openBrowser"
  | "controlBrowser"
  | "closeBrowser"
  | "attachBrowserElement";

export const createBrowserSlice = (set: StoreApi<AppStore>["setState"], get: StoreApi<AppStore>["getState"]): Pick<AppStore, BrowserKeys> => ({
  browserOpen: false,
  browserState: null,
  browserFrame: null,
  browserBusy: false,
  browserError: null,
  browserVisualDiffs: {},
  setBrowserOpen: (open) => set({ browserOpen: open, ...(open ? { dockOpen: false, dockExpanded: false, terminalOpen: false } : {}) }),
  openVisualDiff: () => set({ dockOpen: true, terminalOpen: false, browserOpen: false, dockTab: "visual", inspectorTab: "visual" }),
  dismissVisualDiff: (viewKey) => {
    const scope = activeWorkspace(get());
    const key = viewKey ?? (scope ? browserViewKey(scope.path, get().selectedSessionId ?? undefined) : "");
    if (!key || !get().browserVisualDiffs[key]) return;
    const next = { ...get().browserVisualDiffs };
    delete next[key];
    set({
      browserVisualDiffs: next,
      ...(get().inspectorTab === "visual" ? { inspectorTab: "changes", dockTab: "changes" } : {}),
    });
  },
  sendVisualDiffToAgent: (diff) => {
    const state = get();
    const prompt = formatVisualDiffPrompt(diff);
    const nextText = state.composer.trim() ? `${state.composer.trimEnd()}\n\n${prompt}` : prompt;
    const deduped = state.images.filter((entry) => !entry.name.startsWith("visual-diff-"));
    const candidates: Array<{ mediaType: string; base64Data: string; name: string }> = diff.diffImage
      ? [
          { mediaType: diff.afterImage.mediaType, base64Data: diff.afterImage.data, name: "visual-diff-after.jpg" },
          { mediaType: diff.diffImage.mediaType, base64Data: diff.diffImage.data, name: "visual-diff-heatmap.png" },
        ]
      : [
          { mediaType: diff.beforeImage.mediaType, base64Data: diff.beforeImage.data, name: "visual-diff-before.jpg" },
          { mediaType: diff.afterImage.mediaType, base64Data: diff.afterImage.data, name: "visual-diff-after.jpg" },
        ];
    const maxEncodedChars = 4 * Math.ceil(MAX_VISUAL_IMAGE_BYTES / 3);
    const valid = candidates.filter((img) => img.base64Data.length > 0 && img.base64Data.length <= maxEncodedChars);
    const room = Math.max(0, 20 - deduped.length);
    const nextImages = [...deduped, ...valid.slice(0, room)];
    set({
      composer: nextText,
      images: nextImages,
      composerFocus: state.composerFocus + 1,
    });
    scheduleMemory(get);
  },
  openBrowser: async (url, viewport) => {
    const scope = activeWorkspace(get());
    const sessionId = get().selectedSessionId ?? undefined;
    get().setBrowserOpen(true);
    if (!scope?.grantId) {
      set({ browserError: "Open a workspace to use Browser." });
      return;
    }
    const root = scope.path;
    const current = () => activeWorkspace(get())?.path === root && (get().selectedSessionId ?? undefined) === sessionId;
    set({ browserBusy: true, browserError: null });
    try {
      const result = await bridge<BrowserControlResult>("browserOpen", { grantId: scope.grantId, ...(sessionId ? { sessionId } : {}), ...(url ? { url } : {}), ...(viewport ?? {}) });
      if (current()) set({ browserState: result.state, browserError: null });
    } catch (error) {
      if (current()) set({ browserError: describeError("Could not open Browser", error) });
    } finally {
      if (current()) set({ browserBusy: false });
    }
  },
  controlBrowser: async (input) => {
    const scope = activeWorkspace(get());
    const sessionId = get().selectedSessionId ?? undefined;
    if (!scope?.grantId) {
      set({ browserError: "Open a workspace to use Browser." });
      return null;
    }
    const root = scope.path;
    const current = () => activeWorkspace(get())?.path === root && (get().selectedSessionId ?? undefined) === sessionId;
    const busy = ["navigate", "back", "forward", "reload"].includes(input.action);
    if (busy) set({ browserBusy: true });
    try {
      const result = await bridge<BrowserControlResult>("browserControl", { ...input, grantId: scope.grantId, ...(sessionId ? { sessionId } : {}) });
      if (current()) set({
        browserState: result.state,
        browserError: result.state.error ?? null,
        ...(result.image && input.action !== "inspect" && input.action !== "visualDiff" && input.action !== "visualBaseline"
          ? { browserFrame: { workspaceRoot: root, ...(sessionId ? { sessionId } : {}), mediaType: result.image.mediaType, data: result.image.data, url: result.state.url, sequence: (get().browserFrame?.sequence ?? 0) + 1 } }
          : {}),
        ...(result.visualDiff ? { browserVisualDiffs: recordVisualDiff(get().browserVisualDiffs, result.visualDiff) } : {}),
      });
      return result;
    } catch (error) {
      if (current()) set({ browserError: describeError("Browser action failed", error) });
      return null;
    } finally {
      if (busy && current()) set({ browserBusy: false });
    }
  },
  closeBrowser: async () => {
    const scope = activeWorkspace(get());
    const root = scope?.path;
    const sessionId = get().selectedSessionId ?? undefined;
    const clearDiff = () => {
      if (!root) return undefined;
      const key = browserViewKey(root, sessionId);
      if (!get().browserVisualDiffs[key]) return undefined;
      const next = { ...get().browserVisualDiffs };
      delete next[key];
      return next;
    };
    if (!scope?.grantId || !root) {
      const nextDiffs = clearDiff();
      get().setBrowserOpen(false);
      set({
        browserState: null,
        browserFrame: null,
        ...(nextDiffs ? { browserVisualDiffs: nextDiffs } : {}),
      });
      return;
    }
    try {
      await bridge<BrowserControlResult>("browserClose", { grantId: scope.grantId, ...(sessionId ? { sessionId } : {}) });
      const nextDiffs = clearDiff();
      if (activeWorkspace(get())?.path === root && (get().selectedSessionId ?? undefined) === sessionId) {
        set({
          browserState: null,
          browserFrame: null,
          browserError: null,
          browserBusy: false,
          ...(nextDiffs ? { browserVisualDiffs: nextDiffs } : {}),
          ...(get().inspectorTab === "visual" ? { inspectorTab: "changes", dockTab: "changes" } : {}),
        });
      }
      get().setBrowserOpen(false);
    } catch (error) {
      if (activeWorkspace(get())?.path === root && (get().selectedSessionId ?? undefined) === sessionId) set({ browserError: describeError("Could not close Browser", error) });
    }
  },
  attachBrowserElement: (element, image) => {
    const label = elementDisplayLabel(element);
    const state = get();
    const filteredRefs = state.contextRefs.filter((ref) => !(ref.kind === "element" && ref.element.selector === element.selector && ref.element.url === element.url));
    const nextRefs: ContextRef[] = [...filteredRefs, { id: uid(), kind: "element", path: label, element }];
    let nextImages = state.images;
    if (image?.data) {
      const slug = element.selector.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || element.tag;
      const imageName = `element-${slug}.jpg`;
      const deduped = state.images.filter((entry) => entry.name !== imageName);
      if (deduped.length < 20) {
        nextImages = [...deduped, { mediaType: image.mediaType, base64Data: image.data, name: imageName }];
      }
    }
    set({
      contextRefs: nextRefs,
      images: nextImages,
      composerFocus: state.composerFocus + 1,
    });
    scheduleMemory(get);
  },
});
