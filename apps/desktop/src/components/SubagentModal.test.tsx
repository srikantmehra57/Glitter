import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
    expect(screen.getByRole("dialog", { name: "Investigate" })).toBeInTheDocument();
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
});
