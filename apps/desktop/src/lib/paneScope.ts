import { createContext, useContext } from "react";
import type { Thread } from "./types";
import { useAppStore } from "./store";

/**
 * The thread a transcript renders (D4.18). Split view's second pane shows a
 * thread other than the selected one; components inside it read that thread
 * through this context. Outside a pane the selected thread is meant.
 */
export const PaneSessionContext = createContext<string | null>(null);

/** The session id this subtree renders: the pane's own, else the selected one. */
export function usePaneSessionId(): string | null {
  const scoped = useContext(PaneSessionContext);
  const selected = useAppStore((state) => state.selectedSessionId);
  return scoped ?? selected;
}

/** The pane's thread from a store state, for use inside selectors. */
export function paneThread(state: { threads: Thread[] }, sessionId: string | null): Thread | undefined {
  return sessionId ? state.threads.find((thread) => thread.sessionId === sessionId) : undefined;
}
