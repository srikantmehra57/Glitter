// The store's Context X-Ray: inspecting the next request, evictions, pins and span compaction.
// One slice of `useAppStore`; the state type and shared helpers live in lib/store.ts.
import type { StoreApi } from "zustand";
import { bridge } from "../bridge";
import { describeError } from "../errors";
import { type ContextInspection } from "../types";
import { type AppStore, currentThread, versions } from "../store";

type ContextXRayKeys =
  | "contextXRayOpen"
  | "contextXRay"
  | "contextXRayLoading"
  | "contextXRayError"
  | "openContextXRay"
  | "refreshContextXRay"
  | "closeContextXRay"
  | "setContextEvictions"
  | "setContextPins"
  | "compactSpan";

export const createContextXRaySlice = (set: StoreApi<AppStore>["setState"], get: StoreApi<AppStore>["getState"]): Pick<AppStore, ContextXRayKeys> => ({
  contextXRayOpen: false,
  contextXRay: null,
  contextXRayLoading: false,
  contextXRayError: null,
  openContextXRay: async () => {
    const thread = currentThread(get());
    if (!thread) return;
    const sessionId = thread.sessionId;
    const version = ++versions.contextXRay;
    set({
      contextXRayOpen: true,
      contextXRayLoading: true,
      contextXRayError: null,
      contextXRay: get().contextXRay?.sessionId === sessionId ? get().contextXRay : null,
    });
    try {
      const inspection = await bridge<ContextInspection>("inspectContext", { agentId: "harness", sessionId });
      if (version !== versions.contextXRay || get().selectedSessionId !== sessionId) return;
      set({ contextXRay: inspection, contextXRayLoading: false });
    } catch (error) {
      if (version !== versions.contextXRay || get().selectedSessionId !== sessionId) return;
      set({ contextXRayLoading: false, contextXRayError: describeError("Could not inspect context", error) });
    }
  },
  refreshContextXRay: async () => {
    const thread = currentThread(get());
    if (!thread || !get().contextXRayOpen) return;
    const sessionId = thread.sessionId;
    const version = ++versions.contextXRay;
    set({ contextXRayLoading: true, contextXRayError: null });
    try {
      const inspection = await bridge<ContextInspection>("inspectContext", { agentId: "harness", sessionId });
      if (version !== versions.contextXRay || get().selectedSessionId !== sessionId) return;
      set({ contextXRay: inspection, contextXRayLoading: false });
    } catch (error) {
      if (version !== versions.contextXRay || get().selectedSessionId !== sessionId) return;
      set({ contextXRayLoading: false, contextXRayError: describeError("Could not inspect context", error) });
    }
  },
  closeContextXRay: () => {
    ++versions.contextXRay;
    set({ contextXRayOpen: false, contextXRayLoading: false, contextXRayError: null });
  },
  setContextEvictions: async (callIds) => {
    const thread = currentThread(get());
    if (!thread) return;
    const sessionId = thread.sessionId;
    const version = ++versions.contextXRay;
    set({ contextXRayLoading: true, contextXRayError: null });
    try {
      const inspection = await bridge<ContextInspection>("setContextEvictions", { agentId: "harness", sessionId, callIds });
      if (version !== versions.contextXRay || get().selectedSessionId !== sessionId) return;
      set({ contextXRay: inspection, contextXRayLoading: false });
    } catch (error) {
      if (version !== versions.contextXRay || get().selectedSessionId !== sessionId) return;
      set({ contextXRayLoading: false, contextXRayError: describeError("Could not update context evictions", error) });
    }
  },
  setContextPins: async (pinIds) => {
    const thread = currentThread(get());
    if (!thread) return;
    const sessionId = thread.sessionId;
    const version = ++versions.contextXRay;
    set({ contextXRayLoading: true, contextXRayError: null });
    try {
      const inspection = await bridge<ContextInspection>("setContextPins", { agentId: "harness", sessionId, pinIds });
      if (version !== versions.contextXRay || get().selectedSessionId !== sessionId) return;
      set({ contextXRay: inspection, contextXRayLoading: false });
    } catch (error) {
      if (version !== versions.contextXRay || get().selectedSessionId !== sessionId) return;
      set({ contextXRayLoading: false, contextXRayError: describeError("Could not update context pins", error) });
    }
  },
  compactSpan: async (startIndex, endIndex, instructions) => {
    const thread = currentThread(get());
    if (!thread || thread.status === "running") return;
    const sessionId = thread.sessionId;
    if (get().preview) {
      await bridge("compactSpan", { agentId: "harness", sessionId, startIndex, endIndex, ...(instructions ? { instructions } : {}) });
      if (get().contextXRayOpen && get().selectedSessionId === sessionId) await get().refreshContextXRay();
      return;
    }
    set({
      contextXRayError: null,
      threads: get().threads.map((item) => item.sessionId === sessionId ? { ...item, notice: { level: "info", message: "Compacting selected span…", key: "compacting" } } : item),
    });
    try {
      await bridge<{ status: string }>("compactSpan", {
        agentId: "harness",
        sessionId,
        startIndex,
        endIndex,
        ...(instructions ? { instructions } : {}),
      });
    } catch (error) {
      set({
        contextXRayError: describeError("Could not compact span", error),
        threads: get().threads.map((item) => item.sessionId === sessionId ? { ...item, ...(item.notice?.key === "compacting" ? { notice: null } : {}) } : item),
      });
    }
  },
});
