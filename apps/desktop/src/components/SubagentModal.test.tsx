import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Presence } from "./Presence";
import { SubagentModal } from "./SubagentModal";
import { useAppStore } from "../lib/store";
import { resetStore, seedStore } from "../test/store";

type ChildView = NonNullable<ReturnType<typeof useAppStore.getState>["childSession"]>;

const child = (patch: Partial<ChildView> = {}): ChildView => ({
  sessionId: "s1",
  childSessionId: "h-child",
  itemId: "sub-1",
  title: "Investigate",
  loading: false,
  error: null,
  result: null,
  items: [
    { itemId: "cu-1", kind: "userMessage", status: "completed", text: "Investigate", turnId: "ct1" },
    { itemId: "ca-1", kind: "agentMessage", status: "completed", text: "Found it.", turnId: "ct1" },
  ],
  ...patch,
});

describe("SubagentModal", () => {
  beforeEach(resetStore);

  it("promotes the child transcript into its own thread from the footer", async () => {
    let finish: (id: string) => void = () => {};
    const forkChildThread = vi.fn(() => new Promise<string | null>((resolve) => { finish = resolve; }));
    seedStore({ childSession: child(), forkChildThread });
    render(<SubagentModal />);
    expect(screen.getByRole("dialog", { name: /Investigate$/ })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Fork to a new thread" }));
    expect(forkChildThread).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Forking…" })).toBeDisabled();
    finish("h-fork");
    await waitFor(() => expect(screen.getByRole("button", { name: "Fork to a new thread" })).not.toBeDisabled());
  });

  it("offers no fork action until the child transcript has loaded", () => {
    seedStore({ childSession: child({ loading: true }), forkChildThread: vi.fn() });
    render(<SubagentModal />);
    expect(screen.queryByRole("button", { name: /Fork/ })).toBeNull();
  });

  it("returns focus to the transcript button when dismissed with reduced motion", async () => {
    function Transcript() {
      const open = useAppStore((store) => Boolean(store.childSession));
      return <>
        <button type="button" onClick={() => seedStore({ childSession: child() })}>Transcript</button>
        <Presence open={open}><SubagentModal /></Presence>
      </>;
    }
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    try {
      render(<Transcript />);
      const trigger = screen.getByRole("button", { name: "Transcript" });
      await userEvent.setup().click(trigger);
      const dialog = screen.getByRole("dialog", { name: /Investigate$/ });
      screen.getByRole("button", { name: "Close child view" }).focus();
      fireEvent(dialog, new Event("cancel", { cancelable: true }));
      expect(dialog).not.toBeInTheDocument();
      await waitFor(() => expect(trigger).toHaveFocus());
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
