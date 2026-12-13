import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { pickFolder } from "../lib/bridge";
import { SettingsPersistence } from "../lib/settingsPersistence";
import { useAppStore } from "../lib/store";
import { resetStore, seedStore } from "../test/store";
import { Sidebar } from "./Sidebar";
import { WorkspaceDialog } from "./WorkspaceDialog";

vi.mock("../lib/bridge", async (original) => ({
  ...(await original<typeof import("../lib/bridge")>()),
  pickFolder: vi.fn(),
}));

const folder = { path: "/work/atlas-app", grantId: "grant" };
const open = () => screen.getByRole("button", { name: "Open workspace" });
const choose = () => screen.getByRole("button", { name: "Choose folder…" });
const name = () => screen.getByRole("textbox", { name: "Workspace name" });

describe("opening a workspace", () => {
  beforeEach(() => {
    resetStore();
    seedStore({ preview: true });
    vi.mocked(pickFolder).mockReset().mockResolvedValue(folder);
  });

  it("collects the display name and icon before picking a folder and saves both with the grant", async () => {
    const user = userEvent.setup();
    let saved: unknown;
    const settings = new SettingsPersistence({
      get: async <T,>() => saved as T,
      set: async (_, value) => { saved = structuredClone(value); },
      save: async () => {},
    });
    seedStore({ save: () => settings.save(useAppStore.getState()) });
    render(<><Sidebar /><WorkspaceDialog /></>);
    await user.click(open());
    expect(name()).toHaveFocus();
    await user.type(name(), "  Atlas  ");
    await user.click(screen.getByRole("radio", { name: "Rocket" }));
    expect(pickFolder).not.toHaveBeenCalled();
    await user.click(choose());
    expect(pickFolder).toHaveBeenCalledTimes(1);
    const toggle = await screen.findByRole("button", { name: "Collapse Atlas" });
    expect(toggle.querySelector(".lucide-rocket")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((await settings.load()).workspaces).toEqual([
      { ...folder, id: useAppStore.getState().selectedWorkspaceId, name: "Atlas", icon: "rocket" },
    ]);
  });

  it("keeps a draft when Finder is cancelled and discards it when the dialog is cancelled", async () => {
    const user = userEvent.setup();
    vi.mocked(pickFolder).mockResolvedValueOnce(null);
    render(<><Sidebar /><WorkspaceDialog /></>);
    await user.click(open());
    await user.type(name(), "Draft");
    await user.click(screen.getByRole("radio", { name: "Globe" }));
    await user.click(choose());
    expect(name()).toHaveValue("Draft");
    expect(screen.getByRole("radio", { name: "Globe" })).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(useAppStore.getState().workspaces).toEqual([]);
    await user.click(open());
    expect(name()).toHaveValue("");
    expect(screen.getByRole("radio", { name: "Folder" })).toBeChecked();
    await user.type(name(), "   {Enter}");
    expect(await screen.findByRole("button", { name: "Collapse atlas-app" })).toBeInTheDocument();
    expect(useAppStore.getState().workspaces[0].icon).toBeUndefined();
  });

  it("shows picker errors inline and lets the user retry with their choices intact", async () => {
    const user = userEvent.setup();
    vi.mocked(pickFolder).mockRejectedValueOnce(new Error("Folder unavailable"));
    render(<><Sidebar /><WorkspaceDialog /></>);
    await user.click(open());
    await user.type(name(), "Atlas");
    await user.click(screen.getByRole("radio", { name: "Book" }));
    await user.click(choose());
    expect(await screen.findByRole("alert")).toHaveTextContent(/Folder unavailable/);
    expect(useAppStore.getState().workspaces).toEqual([]);
    await user.click(choose());
    expect(useAppStore.getState().workspaces).toMatchObject([{ ...folder, name: "Atlas", icon: "book" }]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("saves a status chosen while opening and shows it on the sidebar row", async () => {
    const user = userEvent.setup();
    render(<><Sidebar /><WorkspaceDialog /></>);
    await user.click(open());
    expect(screen.getByRole("radio", { name: "None" })).toBeChecked();
    await user.click(screen.getByRole("radio", { name: "Planned" }));
    await user.click(choose());
    expect(await screen.findByRole("img", { name: "Status: Planned" })).toBeInTheDocument();
    expect(useAppStore.getState().workspaces).toMatchObject([{ ...folder, status: "planned" }]);
    // Opening the same folder again without a choice leaves the status alone.
    await user.click(open());
    await user.click(choose());
    await waitFor(() => expect(useAppStore.getState().workspaceDialog).toBeNull());
    expect(useAppStore.getState().workspaces).toMatchObject([{ status: "planned" }]);
  });

  it("edits the name, icon and status of an existing workspace without picking a folder", async () => {
    const user = userEvent.setup();
    const existing = { id: "a", name: "Atlas", icon: "globe", status: "active" as const, trusted: true, ...folder };
    const other = { id: "b", name: "Other", path: "/work/other", grantId: "g2" };
    const save = vi.fn(async () => {});
    seedStore({ selectedWorkspaceId: "b", workspaces: [existing, other], save });
    render(<><Sidebar /><WorkspaceDialog /></>);
    const edit = async () => {
      await user.click(screen.getByRole("button", { name: /^Actions for (Atlas|Zephyr)$/ }));
      await user.click(screen.getByRole("menuitem", { name: "Edit workspace…" }));
    };
    await edit();
    expect(screen.getByRole("heading", { name: "Edit workspace" })).toBeInTheDocument();
    expect(name()).toHaveValue("Atlas");
    expect(screen.getByRole("radio", { name: "Globe" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Active" })).toBeChecked();

    await user.click(screen.getByRole("radio", { name: "Done" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(useAppStore.getState().workspaces).toEqual([existing, other]);

    await edit();
    expect(screen.getByRole("radio", { name: "Active" })).toBeChecked();
    await user.clear(name());
    await user.type(name(), "Zephyr");
    await user.click(screen.getByRole("radio", { name: "Star" }));
    await user.click(screen.getByRole("radio", { name: "Paused" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(useAppStore.getState().workspaces).toEqual([{ ...existing, name: "Zephyr", icon: "star", status: "paused" }, other]);
    expect(save).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("img", { name: "Status: Paused" })).toBeInTheDocument();

    // A blank name returns to the folder's, and None clears the status.
    await edit();
    await user.clear(name());
    await user.click(screen.getByRole("radio", { name: "None" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(useAppStore.getState().workspaces[0]).toMatchObject({ name: "atlas-app", status: undefined });
    expect(screen.queryByRole("img", { name: /^Status:/ })).toBeNull();
    expect(useAppStore.getState().selectedWorkspaceId).toBe("b");
    expect(pickFolder).not.toHaveBeenCalled();
  });

  it("restores access directly without duplicating or resetting a customized workspace", async () => {
    const user = userEvent.setup();
    const existing = { id: "a", name: "Atlas", icon: "globe", path: folder.path, grantId: null };
    seedStore({ selectedWorkspaceId: existing.id, workspaces: [existing] });
    render(<><Sidebar /><WorkspaceDialog /></>);
    await user.click(screen.getByRole("button", { name: /Glitter lost access/ }));
    await waitFor(() => expect(useAppStore.getState().workspaces).toEqual([{ ...existing, ...folder }]));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
