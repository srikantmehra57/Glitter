// The store's window layout: the settings dialog, dock, sidebar, palette, find bar, image viewer, zoom, trajectory view and title editing.
// One slice of `useAppStore`; the state type and shared helpers live in lib/store.ts.
import type { StoreApi } from "zustand";
import { setInterfaceZoom } from "../bridge";
import { log } from "../logger";
import { DOCK_DEFAULT_WIDTH, normalizeDockWidth, normalizeSidebarWidth } from "../reviewLayout";
import { stepZoom } from "../zoom";
import { type AppStore, message, scheduleMemory } from "../store";

type LayoutKeys =
  | "settingsOpen"
  | "settingsTab"
  | "settingsStack"
  | "trajectoryThreadId"
  | "composerFocus"
  | "titleEditRequest"
  | "requestTitleEdit"
  | "dockOpen"
  | "dockTab"
  | "dockWidth"
  | "zoom"
  | "dockExpanded"
  | "inspectorTab"
  | "sidebarCollapsed"
  | "sidebarWidth"
  | "paletteOpen"
  | "setSidebarCollapsed"
  | "setSidebarWidth"
  | "setPaletteOpen"
  | "findOpen"
  | "findFocus"
  | "setFindOpen"
  | "setInspectorTab"
  | "viewer"
  | "openViewer"
  | "closeViewer"
  | "stepViewer"
  | "openThreadTrajectory"
  | "clearThreadTrajectory"
  | "setSettingsOpen"
  | "setSettingsStack"
  | "setDockOpen"
  | "setDockTab"
  | "setDockWidth"
  | "zoomBy"
  | "setDockExpanded";

export const createLayoutSlice = (set: StoreApi<AppStore>["setState"], get: StoreApi<AppStore>["getState"]): Pick<AppStore, LayoutKeys> => ({
  settingsOpen: false,
  settingsTab: "General",
  settingsStack: [],
  trajectoryThreadId: null,
  composerFocus: 0,
  titleEditRequest: 0,
  requestTitleEdit: () => set({ titleEditRequest: get().titleEditRequest + 1 }),
  dockOpen: true,
  dockTab: "changes",
  dockWidth: DOCK_DEFAULT_WIDTH,
  zoom: 1,
  dockExpanded: false,
  inspectorTab: "changes",
  sidebarCollapsed: false,
  sidebarWidth: null,
  paletteOpen: false,
  setSidebarCollapsed: (collapsed) => { set({ sidebarCollapsed: collapsed }); scheduleMemory(get); },
  setSidebarWidth: (width) => { set({ sidebarWidth: normalizeSidebarWidth(width) }); scheduleMemory(get); },
  setPaletteOpen: (open) => set({ paletteOpen: open }),
  findOpen: false,
  findFocus: 0,
  setFindOpen: (open) => set({ findOpen: open, findFocus: get().findFocus + 1 }),
  setInspectorTab: (tab) => set({ inspectorTab: tab, dockTab: tab }),

  viewer: null,
  openViewer: (images, index = 0) => set({ viewer: images.length ? { images, index: Math.min(Math.max(index, 0), images.length - 1) } : null }),
  closeViewer: () => set({ viewer: null }),
  stepViewer: (delta) => set((state) => state.viewer ? { viewer: { images: state.viewer.images, index: (state.viewer.index + delta + state.viewer.images.length) % state.viewer.images.length } } : {}),
  openThreadTrajectory: (sessionId) => {
    if (!get().threads.some((thread) => thread.sessionId === sessionId)) return;
    set({ settingsOpen: true, settingsTab: "Usage", settingsStack: [], trajectoryThreadId: sessionId });
    scheduleMemory(get);
  },
  clearThreadTrajectory: () => set({ trajectoryThreadId: null }),
  setSettingsOpen: (open, tab, stack) => {
    set({ settingsOpen: open, trajectoryThreadId: null, ...(tab ? { settingsTab: tab, settingsStack: stack ?? [] } : {}) });
    if (tab) scheduleMemory(get);
  },
  setSettingsStack: (stack) => set({ settingsStack: stack }),
  setDockOpen: (open) => { set({ dockOpen: open, ...(open ? { terminalOpen: false, browserOpen: false } : { dockExpanded: false }) }); scheduleMemory(get); },
  setDockTab: (tab) => set({ dockTab: tab, inspectorTab: tab }),
  setDockWidth: (width) => { set({ dockWidth: normalizeDockWidth(width) }); scheduleMemory(get); },
  zoomBy: (direction) => {
    const zoom = direction === 0 ? 1 : stepZoom(get().zoom, direction);
    if (zoom === get().zoom) return;
    set({ zoom });
    scheduleMemory(get);
    void setInterfaceZoom(zoom).catch((error) => log.warn("zoom.failed", { error: message(error) }));
  },
  setDockExpanded: (expanded) => set({ dockExpanded: expanded }),
});
