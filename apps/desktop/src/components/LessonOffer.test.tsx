import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LessonOfferLine } from "./LessonOffer";
import { PermissionRulesCard } from "./PermissionRulesCard";
import { DiagnosticsCard } from "./DiagnosticsCard";
import { useAppStore } from "../lib/store";
import { resetStore, seedStore } from "../test/store";
import type { LessonOffer } from "../lib/lessons";
import type { Thread } from "../lib/types";

const thread = (partial: Partial<Thread> = {}): Thread => ({ sessionId: "s1", workspacePath: "/repo", title: "Work", updatedAt: new Date().toISOString(), status: "idle", unread: false, items: [], ...partial });
const offer: LessonOffer = { turnId: "t1", source: "lineComments", title: "Use the shared logger here.", content: "In src/a.ts: Use the shared logger here.", kind: "preference", path: "src/a.ts", state: "open" };

describe("the lesson offer (Differentiation 7.2)", () => {
  beforeEach(() => {
    resetStore();
    seedStore({ threads: [thread()], selectedSessionId: "s1", lessonOffers: { s1: offer } });
  });

  it("saves the edited draft as a project memory only on Save", async () => {
    const saveMemoryEntry = vi.fn(async () => {});
    seedStore({ saveMemoryEntry });
    render(<LessonOfferLine sessionId="s1" offer={offer} />);
    fireEvent.click(screen.getByRole("button", { name: "Save lesson…" }));
    const title = screen.getByRole("textbox", { name: "Title" });
    expect(title).toHaveValue("Use the shared logger here.");
    expect(screen.getByRole("textbox", { name: "What to remember" })).toHaveValue("In src/a.ts: Use the shared logger here.");
    expect(saveMemoryEntry).not.toHaveBeenCalled();
    fireEvent.change(title, { target: { value: "Log through the shared logger" } });
    fireEvent.click(screen.getByRole("button", { name: "Save lesson" }));
    await waitFor(() => expect(saveMemoryEntry).toHaveBeenCalledWith({ scope: "project", kind: "preference", title: "Log through the shared logger", content: "In src/a.ts: Use the shared logger here." }));
    await waitFor(() => expect(useAppStore.getState().lessonOffers.s1.state).toBe("saved"));
    expect(useAppStore.getState().lessonLedger["/repo"].lessons).toHaveLength(1);
  });

  it("drafts a rule on the rules page without adding it", () => {
    render(<LessonOfferLine sessionId="s1" offer={offer} />);
    fireEvent.click(screen.getByRole("button", { name: "Save lesson…" }));
    fireEvent.click(screen.getByRole("button", { name: "Draft a rule for src/a.ts" }));
    const state = useAppStore.getState();
    expect(state).toMatchObject({ settingsOpen: true, settingsTab: "Permissions", settingsStack: ["rules"], settingsPrefill: { rule: { workspacePath: "/repo", rule: "Edit(src/a.ts)" } } });
    expect(state.workspaceHarnessRules ?? {}).toEqual({});
  });

  it("goes away on Not now", () => {
    const view = render(<LessonOfferLine sessionId="s1" offer={offer} />);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(useAppStore.getState().lessonOffers.s1.state).toBe("dismissed");
    view.rerender(<LessonOfferLine sessionId="s1" offer={useAppStore.getState().lessonOffers.s1} />);
    expect(screen.queryByRole("group", { name: "Keep this correction as a lesson" })).toBeNull();
  });
});

describe("where lesson offers come from", () => {
  beforeEach(resetStore);

  it("offers after a routed turn whose stuck loop the Lead resolved, and counts every routed turn", () => {
    const route = (reasonCodes: string[]) => ({ reasonCodes }) as NonNullable<Thread["routes"]>[string];
    seedStore({ threads: [thread({ routes: { t1: route(["stuck:check-failed-twice", "consult:auto:check-failed-twice"]), t2: route(["stuck:no-progress"]), t3: route(["plan"]) } })] });
    const store = useAppStore.getState();
    store.noteTurnStuck("s1", "t1");
    expect(useAppStore.getState().lessonOffers.s1).toMatchObject({ turnId: "t1", source: "stuck", kind: "pitfall", state: "open" });
    useAppStore.setState({ lessonOffers: {} });
    store.noteTurnStuck("s1", "t2");
    store.noteTurnStuck("s1", "t3");
    expect(useAppStore.getState().lessonOffers.s1).toBeUndefined();
    expect(useAppStore.getState().lessonLedger["/repo"].stuck.map(([, count]) => count)).toEqual([1, 1, 0]);
  });

  it("offers after the turn that line comments started", async () => {
    const sendPrompt = vi.fn(async () => {
      useAppStore.setState({ threads: useAppStore.getState().threads.map((item) => ({ ...item, activeTurnId: "t9" })) });
      return true;
    });
    seedStore({ threads: [thread()], selectedSessionId: "s1", sendPrompt, lineComments: { "thread:s1": [{ id: "c1", path: "src/a.ts", line: 3, removed: false, context: "@@", text: "Use the shared logger." }] } });
    await useAppStore.getState().sendLineComments();
    expect(useAppStore.getState().lessonOffers.s1).toMatchObject({ turnId: "t9", source: "lineComments", title: "Use the shared logger.", path: "src/a.ts" });
  });

  it("offers after an edited and resent message, in the fork", async () => {
    const forkThread = vi.fn(async () => "fork1");
    const sendPrompt = vi.fn(async () => {
      useAppStore.setState({ threads: [...useAppStore.getState().threads, thread({ sessionId: "fork1", activeTurnId: "t2" })] });
      return true;
    });
    seedStore({ threads: [thread()], forkThread, sendPrompt });
    await useAppStore.getState().editAndResend("s1", "t1", "Use pnpm, not npm.", [], []);
    expect(useAppStore.getState().lessonOffers.fork1).toMatchObject({ turnId: "t2", source: "resend", title: "Use pnpm, not npm." });
  });
});

describe("Settings drafts from a lesson", () => {
  beforeEach(resetStore);

  it("opens the rules page on the workspace's scope with the rule waiting in Never allow", () => {
    seedStore({ settingsPrefill: { rule: { workspacePath: "/repo", rule: "Edit(src/a.ts)" } } });
    render(<PermissionRulesCard rules={[]} onChange={vi.fn()} workspaces={[{ path: "/repo", name: "repo" }]} workspaceRules={{}} onWorkspaceChange={vi.fn()} problems={[]} />);
    expect(screen.getByRole("textbox", { name: "Add a rule to Never allow" })).toHaveValue("Edit(src/a.ts)");
    expect(screen.getByRole("textbox", { name: "Add a rule to Always allow" })).toHaveValue("");
    expect(useAppStore.getState().settingsPrefill).toBeNull();
  });

  it("fills a diagnostic's extension once", () => {
    seedStore({ settingsPrefill: { diagnosticExtensions: ".ts" } });
    render(<DiagnosticsCard diagnostics={{ enabled: true, rules: [] }} onChange={vi.fn()} />);
    expect(screen.getByRole("textbox", { name: "File extensions, separated by commas" })).toHaveValue(".ts");
    expect(useAppStore.getState().settingsPrefill).toBeNull();
  });
});
