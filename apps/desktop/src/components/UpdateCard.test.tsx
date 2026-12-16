import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { UpdatesCard } from "./UpdateCard";
import { resetStore, seedStore } from "../test/store";
import { useAppStore } from "../lib/store";
import type { Settings } from "../lib/types";

const native = vi.hoisted(() => ({ check: vi.fn(), install: vi.fn(), relaunch: vi.fn() }));
vi.mock("../lib/updates", async (original) => {
  const actual = await original<typeof import("../lib/updates")>();
  return {
    ...actual,
    // These verbs need the desktop window; jsdom is not one.
    updatesSupported: () => true,
    checkForUpdate: native.check,
    installUpdate: native.install,
    relaunchApp: native.relaunch,
    listenToUpdates: async () => () => {},
  };
});

const edit = vi.fn((patch: Partial<Settings>) => useAppStore.setState(patch));
const notify = vi.fn();

describe("Settings → About → Updates", () => {
  beforeEach(() => {
    resetStore();
    seedStore({ settingsOpen: true, preview: true, updateChannel: "stable" });
    for (const fn of [native.check, native.install, native.relaunch, edit, notify]) fn.mockReset();
    native.check.mockResolvedValue({ available: false });
  });

  it("saves the chosen channel", () => {
    render(<UpdatesCard edit={edit} notify={notify} />);
    fireEvent.click(screen.getByRole("radio", { name: "Beta" }));
    expect(edit).toHaveBeenCalledWith({ updateChannel: "beta" });
  });

  it("says so when the build is current", async () => {
    render(<UpdatesCard edit={edit} notify={notify} />);
    fireEvent.click(screen.getByRole("button", { name: "Check now" }));
    await waitFor(() => expect(screen.getByText("You are up to date.")).toBeTruthy());
    expect(native.check).toHaveBeenCalledWith("stable");
    // Nothing downloads without a second, explicit press.
    expect(native.install).not.toHaveBeenCalled();
  });

  it("offers the release and installs only on request", async () => {
    native.check.mockResolvedValue({
      available: true,
      update: { version: "0.3.0", currentVersion: "0.2.0", notes: "Faster cold start." },
    });
    render(<UpdatesCard edit={edit} notify={notify} />);
    fireEvent.click(screen.getByRole("button", { name: "Check now" }));
    await waitFor(() => expect(screen.getByText("Version 0.3.0 is available.")).toBeTruthy());
    expect(screen.getByText("Faster cold start.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Install now" }));
    await waitFor(() => expect(native.install).toHaveBeenCalledWith("stable"));
  });

  it("shows a failed check instead of an error card and stays checkable", async () => {
    // An unrecognized reason keeps its own wording, which is what the row shows.
    native.check.mockRejectedValue(new Error("the feed returned 500"));
    render(<UpdatesCard edit={edit} notify={notify} />);
    fireEvent.click(screen.getByRole("button", { name: "Check now" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/Could not check for updates/));
    expect(screen.getByRole("button", { name: "Check now" })).toBeEnabled();
  });
});
