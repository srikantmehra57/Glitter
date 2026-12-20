import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AgentTimeline, WorkingIndicator } from "./AgentTimeline";
import { useAppStore } from "../lib/store";
import { resetStore, seedStore } from "../test/store";
import type { ModelCall, OrchestratorRoute, Thread, TranscriptItem } from "../lib/types";

vi.mock("./AgentPicker", () => ({
  AgentMark: () => <span data-testid="agent-mark" />,
  ModelIcon: () => <span data-testid="model-icon" />,
}));
// Every message renders its text through Markdown once, so counting those renders counts message renders.
const marks = vi.hoisted(() => ({ count: 0 }));
vi.mock("./Markdown", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./Markdown")>();
  return { Markdown: (props: Parameters<typeof actual.Markdown>[0]) => { marks.count += 1; return <actual.Markdown {...props} />; } };
});
vi.mock("./Orb", () => ({ Orb: ({ state, paused, "aria-label": label }: { state: string; paused?: boolean; "aria-label"?: string }) => <span data-testid="thinking-orb" data-state={state} data-paused={paused} data-label={label} /> }));

describe("working status text", () => {
  beforeEach(resetStore);

  it("renders glowing status text without a thinking orb and reflects peak and paused states", () => {
    const view = render(<WorkingIndicator label="Working" />);
    expect(screen.queryByTestId("thinking-orb")).toBeNull();
    expect(view.container.querySelector(".working-wrap")).toHaveClass("active");
    expect(view.container.querySelector(".working-label")).toHaveTextContent("Working");
    view.rerender(<WorkingIndicator label="Working" peak />);
    expect(view.container.querySelector(".working-wrap")).toHaveClass("active", "peak");
    view.rerender(<WorkingIndicator label="Waiting for approval" paused />);
    expect(view.container.querySelector(".working-wrap")).toHaveClass("paused");
    expect(view.container.querySelector(".working-wrap")).not.toHaveClass("active");
  });
});

const item = (partial: Partial<TranscriptItem>): TranscriptItem => ({
  itemId: `i-${Math.random().toString(36).slice(2)}`,
  kind: "toolCall",
  status: "completed",
  ...partial,
});

const thread = (partial: Partial<Thread> = {}): Thread => ({
  sessionId: "s1",
  workspacePath: "/repo",
  title: "Work",
  updatedAt: new Date().toISOString(),
  status: "idle",
  unread: false,
  items: [],
  ...partial,
});

const route = (partial: Partial<OrchestratorRoute> = {}): OrchestratorRoute => ({
  routeId: "r1",
  policyVersion: "policy-1",
  goal: "balanced",
  shape: "lead-guided",
  executedShape: "lead-guided",
  reasonCodes: ["plan"],
  roles: {
    lead: { providerId: "anthropic", modelId: "anthropic/claude-opus-4-1" },
    builder: { providerId: "deepseek", modelId: "deepseek/deepseek-v4" },
    small: { providerId: "deepseek", modelId: "deepseek/deepseek-v4" },
  },
  stages: [{ stage: "lead", providerId: "anthropic", modelId: "anthropic/claude-opus-4-1" }],
  consultCount: 0,
  reviewCount: 0,
  fallbacks: [],
  takeovers: [],
  escalations: [],
  references: {},
  ...partial,
});

const call = (partial: Partial<ModelCall> = {}): ModelCall => ({
  at: Date.now(),
  providerId: "anthropic",
  modelId: "anthropic/claude-opus-4-1",
  inputTokens: 0,
  cachedTokens: 0,
  outputTokens: 0,
  durationMs: 1_000,
  toolCalls: 0,
  ...partial,
});

function mount(t: Thread) {
  seedStore({ threads: [t], selectedSessionId: t.sessionId });
  return render(<AgentTimeline thread={t} />);
}

describe("live status line", () => {
  beforeEach(resetStore);

  it("uses the work rows for live steps and never repeats a compaction as one", () => {
    render(<WorkingIndicator label="Working" live={[
      { id: "c1", kind: "compaction", status: "completed", title: "Compaction", detail: "Context compacted", item: item({ itemId: "c1", kind: "compaction" }) },
      { id: "s1", kind: "command", status: "running", title: "Command", command: "npm test", item: item({ itemId: "s1", status: "inProgress", tool: "bash", commandText: "npm test", args: '{"command":"npm test"}' }) },
    ]} />);
    fireEvent.click(screen.getByRole("button", { name: /^Working/ }));
    expect(screen.queryByText("Compacted context")).toBeNull();
    expect(screen.getByText("npm test")).toBeInTheDocument();
    expect(screen.getByText("npm test").closest(".working-detail")).toHaveAttribute("aria-live", "off");
  });

  it("keeps a streamed thought inside the working row until that row is opened", () => {
    render(<WorkingIndicator label="Thinking" live={[
      { id: "th", kind: "reasoning", status: "running", title: "Planning", detail: "Private chain\n\nShould stay inside the row.", item: item({ itemId: "th", kind: "reasoning", text: "Private chain" }) },
    ]} />);
    expect(screen.queryByText("Private chain")).toBeNull();
    expect(screen.queryByText("Should stay inside the row.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Thinking/ }));
    expect(screen.getByText("Should stay inside the row.").closest(".thought")).not.toBeNull();
  });
});

describe("message editing", () => {
  beforeEach(() => {
    resetStore();
    seedStore({ workspaces: [{ id: "w", path: "/repo", name: "repo", grantId: "g" }], selectedWorkspaceId: "w" });
  });
  const prompts = () => [
    item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "First prompt" }),
    item({ itemId: "a1", kind: "agentMessage", turnId: "t1", text: "First reply" }),
    item({ itemId: "u2", kind: "userMessage", turnId: "t2", text: "Second prompt" }),
  ];



  it("cancels inline editing without touching the composer or sending", async () => {
    const send = vi.fn(async () => true);
    seedStore({ sendPrompt: send, composer: "Keep this draft" });
    mount(thread({ items: prompts() }));
    const user = userEvent.setup();
    await user.click(screen.getAllByRole("button", { name: "Edit and resend" })[1]);
    await user.type(screen.getByRole("textbox", { name: "Edit message" }), " edited{Escape}");
    expect(screen.queryByRole("textbox", { name: "Edit message" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Edit and resend" })[1]).toHaveFocus();
    expect(send).not.toHaveBeenCalled();
    expect(useAppStore.getState().composer).toBe("Keep this draft");
  });


  it("resends an edited message with the original attachments", async () => {
    const send = vi.fn(async () => true);
    const images = [{ name: "a.png", mediaType: "image/png", base64Data: "aW1hZ2U=" }];
    const refs = [{ id: "r", kind: "file" as const, path: "a.ts" }];
    seedStore({ sendPrompt: send });
    mount(thread({ agentId: "harness", items: [item({ itemId: "u", kind: "userMessage", text: "Original", images, refs })] }));
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Edit and resend" }));
    await user.clear(screen.getByRole("textbox", { name: "Edit message" }));
    await user.type(screen.getByRole("textbox", { name: "Edit message" }), "Revised");
    await user.click(screen.getByRole("button", { name: "Resend" }));
    expect(send).toHaveBeenCalledWith({ resetTaskState: true });
    expect(useAppStore.getState().composer).toBe("Revised");
    expect(useAppStore.getState().images).toEqual(images); expect(useAppStore.getState().contextRefs).toEqual(refs);
  });

  it("branches the conversation by forking before the edited turn", async () => {
    const editAndResend = vi.fn(async () => {});
    const images = [{ name: "a.png", mediaType: "image/png", base64Data: "aW1hZ2U=" }];
    seedStore({ editAndResend });
    mount(thread({ agentId: "harness", items: [item({ itemId: "u", kind: "userMessage", turnId: "t1", text: "Original", images })] }));
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Edit and resend" }));
    await user.clear(screen.getByRole("textbox", { name: "Edit message" }));
    await user.type(screen.getByRole("textbox", { name: "Edit message" }), "Revised");
    await user.click(screen.getByRole("button", { name: "Resend" }));
    expect(editAndResend).toHaveBeenCalledWith("s1", "t1", "Revised", images, undefined);
  });

  it("rewinds to a message by forking before its turn", async () => {
    const rewindToMessage = vi.fn(async () => {});
    seedStore({ rewindToMessage });
    mount(thread({ agentId: "harness", items: [item({ itemId: "u", kind: "userMessage", turnId: "t1", text: "Original" })] }));
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "More message actions" }));
    await user.click(screen.getByRole("option", { name: "Rewind to here" }));
    expect(rewindToMessage).toHaveBeenCalledWith("s1", "u");
  });

  it("offers a file-aware rewind only when the turn's files were saved", async () => {
    const rewindToMessage = vi.fn(async () => {});
    seedStore({ rewindToMessage });
    mount(thread({
      agentId: "harness",
      snapshots: { t1: { snapshotId: "snap-1", sessionId: "s1", turnId: "t1", state: "ready", files: ["a.txt"], reason: null, createdAt: 1 } },
      items: [item({ itemId: "u", kind: "userMessage", turnId: "t1", text: "Original" })],
    }));
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "More message actions" }));
    await user.click(screen.getByRole("option", { name: "Rewind and restore files" }));
    expect(rewindToMessage).toHaveBeenCalledWith("s1", "u", { restoreFiles: true });
  });

  it("hides the file-aware rewind when the turn has no saved file state", async () => {
    seedStore({ rewindToMessage: vi.fn() });
    mount(thread({ agentId: "harness", items: [item({ itemId: "u", kind: "userMessage", turnId: "t1", text: "Original" })] }));
    await userEvent.setup().click(screen.getByRole("button", { name: "More message actions" }));
    expect(screen.getByRole("option", { name: "Rewind to here" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Rewind and restore files" })).toBeNull();
  });

  it("offers a file rewind on a tool call whose step was checkpointed", async () => {
    const rewindToStep = vi.fn(async () => true);
    seedStore({ rewindToStep });
    mount(thread({
      snapshots: { t1: { snapshotId: "snap-1", sessionId: "s1", turnId: "t1", state: "ready", files: ["a.txt"], reason: null, createdAt: 1, steps: [{ itemId: "s1:t1:tool:w1", state: "ready", createdAt: 2 }] } },
      items: [item({ itemId: "s1:t1:tool:w1", kind: "toolCall", turnId: "t1", tool: "edit_file", args: JSON.stringify({ path: "a.txt", old_string: "before", new_string: "after" }), visibleOutput: "Updated" })],
    }));
    expect(screen.queryByRole("button", { name: "Rewind files to this tool call" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Edited\s*a\.txt/ }));
    await userEvent.setup().click(screen.getByRole("button", { name: "Rewind files to this tool call" }));
    expect(rewindToStep).toHaveBeenCalledWith("s1", "t1", "s1:t1:tool:w1");
  });

});

describe("AgentTimeline", () => {
  beforeEach(resetStore);

  it("renders user and agent message text", () => {
    mount(thread({
      items: [
        item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "Fix the flaky login test" }),
        item({ itemId: "m1", kind: "agentMessage", turnId: "t1", text: "Found the race in the token refresh" }),
      ],
    }));
    expect(screen.getByText("Fix the flaky login test")).toBeInTheDocument();
    expect(screen.getByText(/Found the race in the token refresh/)).toBeInTheDocument();
  });

  it("shows real message times beside above-opening, inward-aligned tooltips", () => {
    const sentAt = "2026-10-25T00:47:00+05:30";
    const answeredAt = "2026-10-25T00:49:00+05:30";
    const label = (value: string) => new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    mount(thread({
      lastOutcome: "completed",
      lastTurnId: "t1",
      items: [
        item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "Fix the tooltip", recordedAt: sentAt }),
        item({ itemId: "m1", kind: "agentMessage", turnId: "t1", text: "Fixed.", recordedAt: answeredAt }),
      ],
    }));
    const userMessage = screen.getByText("Fix the tooltip").closest(".msg.user") as HTMLElement;
    const agentMessage = screen.getByText("Fixed.").closest(".msg.agent") as HTMLElement;
    const sentTime = within(userMessage).getByText(label(sentAt));
    expect(sentTime).toHaveAttribute("datetime", sentAt);
    expect(sentTime).toHaveClass("msg-time");
    expect(sentTime.closest(".msg-actions")).toBeNull();
    expect(sentTime.closest(".msg-foot")).not.toBeNull();
    expect(within(agentMessage).getByText(label(answeredAt))).toHaveAttribute("datetime", answeredAt);
    expect(within(userMessage).getByRole("button", { name: "Copy message" })).toHaveAttribute("data-tooltip-side", "top");
    expect(within(userMessage).getByRole("button", { name: "Copy message" })).toHaveAttribute("data-tooltip-align", "end");
    expect(within(agentMessage).getByRole("button", { name: "Copy message" })).toHaveAttribute("data-tooltip-align", "end");
  });

  it("gives your message no header and puts its time and actions in a footer below the bubble", () => {
    const sentAt = "2026-10-25T00:47:00+05:30";
    mount(thread({ items: [item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "Ship the redesign", recordedAt: sentAt })] }));
    const userMessage = screen.getByRole("article", { name: "Your message" });
    expect(userMessage.querySelector(".msg-head")).toBeNull();
    expect(within(userMessage).queryByText("You")).toBeNull();

    const bubble = userMessage.querySelector(".bubble") as HTMLElement;
    const footer = userMessage.querySelector(".msg-foot") as HTMLElement;
    expect(footer).not.toBeNull();
    expect(bubble.contains(footer)).toBe(false);
    // The footer follows the bubble in document (and reading) order.
    expect(bubble.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(bubble).queryByRole("group", { name: "Message actions" })).toBeNull();
    expect(within(bubble).queryByRole("time")).toBeNull();
    expect(footer.querySelector("time.msg-time")).toHaveAttribute("datetime", sentAt);

    const actions = within(footer).getByRole("group", { name: "Message actions" });
    expect(within(actions).getByRole("button", { name: "Copy message" })).toBeInTheDocument();
    expect(within(actions).getByRole("button", { name: "Edit and resend" })).toBeInTheDocument();
    expect(within(actions).getByRole("button", { name: "More message actions" })).toBeInTheDocument();
  });

  it("reaches your message's actions by keyboard and hides the footer while editing", async () => {
    mount(thread({ items: [item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "Ship the redesign" })] }));
    const user = userEvent.setup();
    const userMessage = screen.getByRole("article", { name: "Your message" });
    await user.tab();
    expect(within(userMessage).getByRole("button", { name: "Copy message" })).toHaveFocus();
    await user.tab();
    expect(within(userMessage).getByRole("button", { name: "Edit and resend" })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("textbox", { name: "Edit message" })).toHaveFocus();
    expect(userMessage.querySelector(".msg-foot")).toBeNull();
    await user.keyboard("{Escape}");
    expect(userMessage.querySelector(".msg-foot")).not.toBeNull();
    expect(within(userMessage).getByRole("button", { name: "Edit and resend" })).toHaveFocus();
  });

  it("puts no provider mark on a turn, live or settled", () => {
    const items = [
      item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "go" }),
      item({ itemId: "m1", kind: "agentMessage", turnId: "t1", text: "Done." }),
    ];
    for (const agentId of ["harness"] as const) {
      for (const state of [{ status: "running" as const, activeTurnId: "t1" }, { status: "idle" as const, lastTurnId: "t1", lastOutcome: "completed" as const }]) {
        const view = mount(thread({ agentId, items, ...state }));
        expect(document.querySelector(".agent-message-head")).toBeNull();
        expect(screen.queryByTestId("agent-mark")).toBeNull();
        expect(screen.queryByTestId("thinking-orb")).toBeNull();
        view.unmount();
      }
    }
  });

  it("keeps the checklist between its surrounding steps when the trace expands", () => {
    mount(thread({ items: [
      item({ itemId: "u", kind: "userMessage", turnId: "a", text: "Make the change" }),
      item({ kind: "agentMessage", turnId: "a", text: "Inspecting first" }),
      item({ kind: "taskChecklist", turnId: "a", plan: [{ id: "p", text: "Make an edit", status: "completed" }] }),
      item({ kind: "agentMessage", turnId: "a", text: "Checking the change" }),
      item({ kind: "agentMessage", turnId: "a", text: "Finished" }),
    ] }));
    const card = screen.getByRole("region", { name: "Plan" });
    const before = screen.getByText("Inspecting first");
    const after = screen.getByText("Checking the change");
    expect(before.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("stops the plan's working mark once the turn has stopped", () => {
    const plan = [{ id: "p1", text: "Sidebar fixes", status: "inProgress" as const }, { id: "p2", text: "Tooltips", status: "pending" as const }];
    const items = [item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "go" }), item({ itemId: "p", kind: "taskChecklist", turnId: "t1", status: "inProgress", plan }), item({ itemId: "m1", kind: "agentMessage", turnId: "t1", text: "On it" })];
    const view = mount(thread({ status: "running", activeTurnId: "t1", items }));
    expect(document.querySelector(".plan-item.inProgress .plan-mark.active")).not.toBeNull();
    view.unmount();
    mount(thread({ status: "idle", lastTurnId: "t1", lastOutcome: "cancelled", items }));
    expect(document.querySelector(".plan .plan-mark.active")).toBeNull();
    expect(screen.getByText("Sidebar fixes").closest("li")).toHaveClass("pending");
  });

  it("says a turn that ended with plan steps open ended early and offers Continue", async () => {
    const plan = [
      { id: "p1", text: "Read the docs", status: "completed" as const },
      { id: "p2", text: "Redesign the shell", status: "inProgress" as const },
      { id: "p3", text: "Update tests", status: "pending" as const },
    ];
    const items = [
      item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "go" }),
      item({ itemId: "p", kind: "taskChecklist", turnId: "t1", status: "completed", plan }),
      item({ itemId: "m1", kind: "agentMessage", turnId: "t1", text: "Started on it." }),
    ];
    const continueThread = vi.fn(async () => {});
    useAppStore.setState({ continueThread });
    mount(thread({ lastTurnId: "t1", lastOutcome: "completed", items }));
    expect(screen.queryByRole("region", { name: "Done" })).toBeNull();
    const receipt = within(screen.getByRole("region", { name: "Ended early" }));
    expect(receipt.getByText("2 steps left")).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(receipt.getByRole("button", { name: "Continue" }));
    expect(continueThread).toHaveBeenCalledTimes(1);
  });

  it("still says Done when every plan step is complete", () => {
    mount(thread({ lastTurnId: "t1", lastOutcome: "completed", items: [
      item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "go" }),
      item({ itemId: "p", kind: "taskChecklist", turnId: "t1", status: "completed", plan: [{ id: "p1", text: "Edit", status: "completed" }] }),
      item({ itemId: "m1", kind: "agentMessage", turnId: "t1", text: "All done." }),
    ] }));
    expect(screen.getByRole("region", { name: "Done" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  });

  it("offers Copy and Retry on the settled answer only, not on the notes between steps", () => {
    const items = [
      item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "Fix the flaky login test" }),
      item({ itemId: "m1", kind: "agentMessage", turnId: "t1", text: "Reading the guide first" }),
      item({ itemId: "c1", tool: "read_file", turnId: "t1", args: "{}" }),
      item({ itemId: "m2", kind: "agentMessage", turnId: "t1", text: "Found the race" }),
    ];
    const actions = (id: string) => document.querySelector(`[data-item="${id}"] .msg-actions`);
    const view = mount(thread({ agentId: "harness", status: "running", activeTurnId: "t1", items }));
    expect(actions("m1"), "a note between steps").toBeNull();
    expect(actions("m2"), "the newest note of a turn still running").toBeNull();
    view.unmount();
    mount(thread({ agentId: "harness", lastTurnId: "t1", lastOutcome: "completed", items }));
    expect(actions("m1")).toBeNull();
    expect(actions("m2")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Retry last turn" })).toBeInTheDocument();
  });

  it("shows an Undo confirmation for saved files without discarding all uncommitted edits", async () => {
    seedStore({ workspaces: [{ id: "w", path: "/repo", name: "repo", grantId: "g" }], selectedWorkspaceId: "w" });
    mount(thread({
      snapshots: { t1: { snapshotId: "snap-1", sessionId: "s1", turnId: "t1", state: "ready", files: ["src/a.ts", "src/b.ts"], reason: null, createdAt: 1 } },
      lastOutcome: "completed",
      lastTurnId: "t1",
      items: [
        item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "rename both" }),
        item({ itemId: "e1", tool: "edit_file", turnId: "t1", args: JSON.stringify({ path: "src/a.ts", old_string: "x", new_string: "y" }) }),
        item({ itemId: "e2", tool: "write_file", turnId: "t1", args: JSON.stringify({ path: "src/b.ts", content: "new" }) }),
        item({ itemId: "m1", kind: "agentMessage", turnId: "t1", text: "Both files updated." }),
      ],
    }));
    expect(screen.getByText("Changed 2 files")).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    const dialog = useAppStore.getState().confirmDialog;
    expect(dialog?.danger).not.toBe(true);
    expect(dialog?.title).toContain("2 file changes");
    expect(dialog?.body).toContain("nothing is restored");
  });

  it("keeps Review after a completed answer without an edit or usage summary", async () => {
    mount(thread({
      lastOutcome: "completed",
      lastTurnId: "t1",
      items: [
        item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "explain this" }),
        item({ itemId: "m1", kind: "agentMessage", turnId: "t1", text: "Here is the explanation." }),
      ],
    }));
    const done = screen.getByRole("region", { name: "Done" });
    expect(screen.queryByRole("region", { name: "Changed files" })).toBeNull();
    expect(within(done).queryByRole("button", { name: "Undo" })).toBeNull();
    const user = userEvent.setup();
    await user.click(within(done).getByRole("button", { name: "Review" }));
    expect(useAppStore.getState().inspectorTab).toBe("changes");
    expect(useAppStore.getState().dockOpen).toBe(true);
  });

  it("does not offer a destructive fallback for historical turns without snapshots", () => {
    mount(thread({ items: [item({ tool: "edit_file", turnId: "t1", args: '{"path":"src/a.ts"}' })] }));
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Revert files/ })).toBeNull();
    // Undo is simply absent; the strip does not explain why.
    expect(screen.queryByText(/Undo is unavailable|saved file state/)).toBeNull();
  });

  it("shows native snapshot files and Reapply even when a shell made the changes", () => {
    mount(thread({ snapshots: { t1: { snapshotId: "snap-1", sessionId: "s1", turnId: "t1", state: "undone", files: ["shell-created.txt"], reason: null, createdAt: 1 } }, items: [item({ tool: "bash", turnId: "t1", commandText: "create a file" })] }));
    expect(screen.getByText("Changed 1 file")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reapply" })).toBeInTheDocument();
    // The strip itself says the turn is undone, in place of Done.
    expect(within(screen.getByRole("region", { name: "Done" })).getByText("Undone")).toBeInTheDocument();
  });

  it("shows a Harness interruption and leaving it stopped sends nothing", () => {
    mount(thread({
      agentId: "harness",
      lastOutcome: "interrupted",
      lastTurnId: "t1",
      notice: { level: "warning", message: "The previous turn was interrupted before it finished. It was not resumed, and nothing was replayed." },
      items: [
        item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "do it" }),
        item({ itemId: "m1", kind: "agentMessage", turnId: "t1", text: "partial", status: "cancelled" }),
      ],
    }));
    const receipt = screen.getByRole("region", { name: "Interrupted" });
    expect(receipt).toHaveTextContent("was not resumed");
    expect(within(receipt).queryByRole("button", { name: "Undo" })).toBeNull();
    fireEvent.click(within(receipt).getByRole("button", { name: "Leave stopped" }));
    expect(useAppStore.getState().threads[0].recoveryDismissed).toBe(true);
    expect(useAppStore.getState().composer).toBe("");
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Leave stopped" })).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("fills a host that reports no turn usage with the derived step time", () => {
    mount(thread({
      agentId: "harness",
      lastTurnId: "t1",
      lastOutcome: "completed",
      items: [
        item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "go" }),
        item({ itemId: "c1", tool: "bash", turnId: "t1", commandText: "npm test", durationMs: 9000 }),
        item({ itemId: "e1", tool: "edit_file", turnId: "t1", args: JSON.stringify({ path: "src/a.ts" }), durationMs: 1000 }),
      ],
    }));
    expect(screen.getByTitle("Sum of the step times the agent reported")).toHaveTextContent("~10s");
  });

  it("names the route, its calls and the model that ran it, without a single-model cost", () => {
    seedStore({ models: [{ modelId: "anthropic/claude-opus-4-1", providerId: "anthropic", displayLabel: "Claude Opus 4.1" }] });
    mount(thread({
      lastTurnId: "t1",
      lastOutcome: "completed",
      items: [
        item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "go" }),
        item({ itemId: "a1", kind: "agentMessage", turnId: "t1", text: "done" }),
      ],
      turnStats: { turnId: "t1", durationMs: 12_000, inputTokens: 900, outputTokens: 100 },
      routes: { t1: route() },
      turnCalls: [
        call({ routeId: "r1", role: "lead" }),
        call({ routeId: "r1", role: "builder", providerId: "deepseek", modelId: "deepseek/deepseek-v4" }),
      ],
    }));
    const receipt = within(screen.getByRole("region", { name: "Done" }));
    expect(receipt.getByTitle(/Routed as Lead-guided \(balanced\)/)).toHaveTextContent("Lead-guided");
    expect(receipt.getByText("2 calls · 2 models")).toBeInTheDocument();
    expect(receipt.getByText("Claude Opus 4.1")).toBeInTheDocument();
    expect(receipt.queryByText(/^≈/)).toBeNull();
  });

  it("keeps an earlier routed turn's label after a later, unrouted turn finishes", () => {
    mount(thread({
      lastTurnId: "t2",
      lastOutcome: "completed",
      items: [
        item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "one" }),
        item({ itemId: "a1", kind: "agentMessage", turnId: "t1", text: "done one" }),
        item({ itemId: "u2", kind: "userMessage", turnId: "t2", text: "two" }),
        item({ itemId: "a2", kind: "agentMessage", turnId: "t2", text: "done two" }),
      ],
      routes: { t1: route() },
      turnCalls: [],
    }));
    expect(screen.getByTitle(/Routed as Lead-guided/)).toHaveTextContent("Lead-guided");
  });

  it("marks a routed turn that fell back, and why on hover", () => {
    mount(thread({
      lastTurnId: "t1",
      lastOutcome: "completed",
      items: [item({ itemId: "a1", kind: "agentMessage", turnId: "t1", text: "done" })],
      routes: { t1: route({ executedShape: "lead-only", executionFallback: "lead-single-stage", reasonCodes: ["router-unavailable-fallback"] }) },
    }));
    const fact = screen.getByText("Lead-guided · fallback");
    expect(fact).toHaveAttribute("title", expect.stringContaining("The Router was unavailable"));
    expect(fact.getAttribute("title")).toContain("ran as the Lead alone");
  });

  it("shows the staged route facts and handoff documents in the turn", () => {
    mount(thread({
      lastTurnId: "t1",
      lastOutcome: "completed",
      items: [
        item({ itemId: "p1", kind: "orchestratorPlan", status: "completed", turnId: "t1", text: "Goal: Make it fit.\nAcceptance: It fits." }),
        item({ itemId: "a1", kind: "agentMessage", turnId: "t1", text: "done" }),
      ],
      routes: {
        t1: route({
          stages: [
            { stage: "scout", providerId: "anthropic", modelId: "anthropic/claude-haiku-4-5" },
            { stage: "lead-plan", providerId: "anthropic", modelId: "anthropic/claude-opus-4-1" },
            { stage: "builder", providerId: "deepseek", modelId: "deepseek/deepseek-v4" },
            { stage: "consult", providerId: "anthropic", modelId: "anthropic/claude-opus-4-1" },
            { stage: "review", providerId: "anthropic", modelId: "anthropic/claude-opus-4-1" },
          ],
          consultCount: 1,
          reviewCount: 1,
        }),
      },
    }));
    const facts = screen.getByLabelText("Route details");
    expect(facts).toHaveTextContent("Scout · claude-haiku-4-5");
    expect(facts).toHaveTextContent("Lead plan · claude-opus-4-1 → Builder · deepseek-v4");
    expect(facts).toHaveTextContent("Builder asked the Lead · 1 of 2");
    expect(facts).toHaveTextContent("Reviewed by claude-opus-4-1");
    expect(screen.getByText("Lead plan")).toBeInTheDocument();
    expect(screen.getByText(/Make it fit/)).toBeInTheDocument();
  });

  it("shows a Scout context pack as a handoff step", () => {
    mount(thread({
      lastTurnId: "t1",
      lastOutcome: "completed",
      items: [
        item({ itemId: "pack1", kind: "orchestratorContextPack", status: "completed", turnId: "t1", text: "1 file · 1 excerpt\n- hello.txt" }),
        item({ itemId: "a1", kind: "agentMessage", turnId: "t1", text: "done" }),
      ],
      routes: { t1: route({ stages: [{ stage: "scout", providerId: "anthropic", modelId: "anthropic/claude-haiku-4-5" }] }) },
    }));
    expect(screen.getByText("Context pack")).toBeInTheDocument();
  });

  it("marks a floor that raised the per-message shape, and names what was asked for", () => {
    mount(thread({
      lastTurnId: "t1",
      lastOutcome: "completed",
      items: [item({ itemId: "a1", kind: "agentMessage", turnId: "t1", text: "done" })],
      routes: { t1: route({ requestedShape: "direct-small", reasonCodes: ["forced-shape", "floor:high-risk"] }) },
    }));
    const fact = screen.getByText("Lead-guided · floor");
    expect(fact).toHaveAttribute("title", expect.stringContaining("You asked for Small; routed as Lead-guided (balanced)"));
    expect(fact.getAttribute("title")).toContain("A floor raised this message from Small to Lead-guided.");
  });

  it("keeps a clean per-message pick unmarked", () => {
    mount(thread({
      lastTurnId: "t1",
      lastOutcome: "completed",
      items: [item({ itemId: "a1", kind: "agentMessage", turnId: "t1", text: "done" })],
      routes: { t1: route({ requestedShape: "direct-builder", shape: "direct-builder", executedShape: "direct-builder", reasonCodes: ["forced-shape"] }) },
    }));
    const fact = screen.getByText("Builder");
    expect(fact).not.toHaveTextContent("floor");
    expect(fact).toHaveAttribute("title", "Routed as Builder (balanced)");
  });

  it("adds no receipt just to say a snapshot is unavailable", () => {
    mount(thread({ snapshots: { t1: { snapshotId: "snap-1", sessionId: "s1", turnId: "t1", state: "unavailable", files: [], reason: "Overlapping runs shared this workspace. Their changes cannot be separated.", createdAt: 1 } }, items: [item({ tool: "bash", turnId: "t1", commandText: "create a file" })] }));
    expect(screen.queryByText(/Overlapping runs shared/)).toBeNull();
    expect(screen.queryByRole("region", { name: "Done" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(screen.queryByText(/Changed 0 files/)).toBeNull();
  });

  it("keeps a live turn's updates in place as prose, and leaves them there once the turn settles", () => {
    const items = [
      item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "Fix the flaky login test" }),
      item({ itemId: "m1", kind: "agentMessage", turnId: "t1", text: "Reading the guide first" }),
      item({ itemId: "c1", tool: "read_file", turnId: "t1", args: JSON.stringify({ path: "src/a.ts" }), durationMs: 2000 }),
      item({ itemId: "m2", kind: "agentMessage", turnId: "t1", text: "Found the race" }),
    ];
    const live = thread({ status: "running", activeTurnId: "t1", items });
    seedStore({ threads: [live], selectedSessionId: live.sessionId });
    const view = render(<AgentTimeline thread={live} hideActiveTrace />);
    // Every update reads as prose where it was written; none is the answer yet.
    expect(screen.getByText("Reading the guide first").closest(".msg.agent.note")).not.toBeNull();
    expect(screen.getByText("Found the race").closest(".msg.agent.note")).not.toBeNull();
    expect(screen.queryByRole("article", { name: "Agent reply" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Worked for/ })).toBeNull();
    expect(screen.queryByTestId("agent-mark")).toBeNull();
    view.unmount();
    mount(thread({ lastTurnId: "t1", lastOutcome: "completed", items }));
    // Settled, the updates stay put and the last message becomes the answer.
    expect(screen.getByText("Reading the guide first").closest(".msg.agent.note")).not.toBeNull();
    expect(screen.getByText("Found the race").closest("article")).toHaveAccessibleName("Agent reply");
    expect(screen.queryByRole("button", { name: /Worked for/ })).toBeNull();
  });

  it("draws nothing for a whitespace-only message between tool calls", () => {
    const items = [
      item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "How much of the plan is done?" }),
      item({ itemId: "m1", kind: "agentMessage", turnId: "t1", text: "I'll look for the plan." }),
      item({ itemId: "c1", tool: "read_file", turnId: "t1", args: "{}" }),
      item({ itemId: "c2", tool: "read_file", turnId: "t1", args: "{}" }),
      item({ itemId: "m2", kind: "agentMessage", turnId: "t1", text: "\n\n" }),
      item({ itemId: "c3", tool: "read_file", turnId: "t1", args: "{}" }),
      item({ itemId: "c4", tool: "read_file", turnId: "t1", args: "{}" }),
      item({ itemId: "m3", kind: "agentMessage", turnId: "t1", text: "  " }),
    ];
    const view = mount(thread({ status: "running", activeTurnId: "t1", items }));
    expect(document.querySelector('[data-item="m1"]')).not.toBeNull();
    expect(document.querySelector('[data-item="m2"]')).toBeNull();
    expect(document.querySelector('[data-item="m3"]')).toBeNull();
    expect(document.querySelectorAll(".msg.agent.note")).toHaveLength(1);
    view.unmount();
    // Settled, a trailing blank message is not taken for the answer either.
    mount(thread({ lastTurnId: "t1", lastOutcome: "completed", items }));
    expect(document.querySelector('[data-item="m3"]')).toBeNull();
    expect(Array.from(document.querySelectorAll(".msg.agent")).every((node) => node.textContent?.trim())).toBe(true);
  });

  it("adds each update as it lands without redrawing the ones before it", () => {
    const source = (items: TranscriptItem[]) => thread({ status: "running", activeTurnId: "t1", items });
    const first = [
      item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "Fix the flaky login test" }),
      item({ itemId: "m1", kind: "agentMessage", turnId: "t1", text: "Reading the guide first" }),
      item({ itemId: "c1", tool: "read_file", turnId: "t1", args: "{}" }),
      item({ itemId: "m2", kind: "agentMessage", turnId: "t1", text: "Found the race\n\nIt is in the refresh path." }),
      item({ itemId: "c2", tool: "read_file", turnId: "t1", args: "{}" }),
    ];
    const note = (id: string) => document.querySelector(`[data-item="${id}"]`) as HTMLElement;
    const live = source(first);
    seedStore({ threads: [live], selectedSessionId: live.sessionId });
    const view = render(<AgentTimeline thread={live} hideActiveTrace />);
    // An update shows in full with no click; the step in progress is the status line's.
    expect(screen.getByText("It is in the refresh path.")).toBeInTheDocument();
    expect(note("c2")).toBeNull();
    const before = { m1: note("m1"), m2: note("m2") };
    const next = source([...first,
      item({ itemId: "m3", kind: "agentMessage", turnId: "t1", text: "Applying the fix" }),
      item({ itemId: "c3", tool: "edit_file", turnId: "t1", args: JSON.stringify({ path: "src/a.ts" }) }),
    ]);
    seedStore({ threads: [next], selectedSessionId: next.sessionId });
    view.rerender(<AgentTimeline thread={next} hideActiveTrace />);
    expect(screen.getByText("Applying the fix")).toBeInTheDocument();
    expect(note("m1"), "an earlier update keeps its node").toBe(before.m1);
    expect(note("m2"), "an earlier update keeps its node").toBe(before.m2);
  });

  it("labels an in-progress tool call as Running", () => {
    // The live turn's trailing steps fold into the status line, so the
    // in-progress run must be followed by a newer run to render its StepRow.
    mount(thread({
      status: "running",
      activeTurnId: "t2",
      items: [
        item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "run tests" }),
        item({ itemId: "t-cmd", tool: "bash", turnId: "t1", status: "inProgress", args: JSON.stringify({ command: "npm test" }), commandText: "npm test" }),
        item({ itemId: "u2", kind: "userMessage", turnId: "t2", text: "and lint" }),
        item({ itemId: "m2", kind: "agentMessage", turnId: "t2", text: "On it." }),
      ],
    }));
    expect(screen.getAllByText("Running").length).toBeGreaterThan(0);
    expect(screen.getByText("npm test")).toBeInTheDocument();
  });

  it("summarizes a tool group at rest and opens it in place", async () => {
    mount(thread({
      status: "running",
      activeTurnId: "t1",
      items: [
        item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "go" }),
        item({ itemId: "r1", tool: "read_file", turnId: "t1", args: JSON.stringify({ path: "src/a.ts" }) }),
        item({ itemId: "c1", tool: "bash", turnId: "t1", commandText: "npm test" }),
        item({ itemId: "m1", kind: "agentMessage", turnId: "t1", text: "On it." }),
        item({ itemId: "x1", tool: "grep", turnId: "t1", status: "inProgress", args: JSON.stringify({ pattern: "later" }) }),
      ],
    }));
    const head = screen.getByRole("button", { name: /Ran 2 tools/ });
    expect(head).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("src/a.ts")).toBeNull();
    await userEvent.setup().click(head);
    expect(head).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("src/a.ts")).toBeInTheDocument();
    expect(screen.getByText("npm test")).toBeInTheDocument();
  });

  it("badges a failed group and keeps its output folded until opened", async () => {
    mount(thread({
      status: "running",
      activeTurnId: "t1",
      items: [
        item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "go" }),
        item({ itemId: "r1", tool: "read_file", turnId: "t1", args: JSON.stringify({ path: "src/a.ts" }) }),
        item({ itemId: "c1", tool: "bash", turnId: "t1", commandText: "npm test", failureReason: "exit 1" }),
        item({ itemId: "m1", kind: "agentMessage", turnId: "t1", text: "The test failed." }),
        item({ itemId: "x1", tool: "grep", turnId: "t1", status: "inProgress", args: JSON.stringify({ pattern: "later" }) }),
      ],
    }));
    const head = screen.getByRole("button", { name: /Ran 2 tools/ });
    expect(within(head).getByText("1 failure")).toBeInTheDocument();
    expect(head).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("npm test")).toBeNull();
    await userEvent.setup().click(head);
    expect(head).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByText("npm test").length).toBeGreaterThan(0);
  });

  it("marks a context compaction as a seam, not a step in the work list", () => {
    mount(thread({
      lastOutcome: "completed",
      lastTurnId: "t1",
      items: [
        item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "first" }),
        item({ itemId: "k1", kind: "compaction", turnId: "t1", reason: "Older turns were summarised" }),
        item({ itemId: "a1", kind: "agentMessage", turnId: "t1", text: "Carrying on." }),
      ],
    }));
    expect(screen.getByRole("separator", { name: "Context compacted" })).toBeInTheDocument();
    expect(screen.queryByText("Compacted context")).toBeNull();
  });

  it("reviews a turn's changed files in a card, with the rest on request", async () => {
    mount(thread({
      snapshots: { t1: { snapshotId: "snap-1", sessionId: "s1", turnId: "t1", state: "ready", files: ["src/a.ts", "src/lib/b.ts", "test/c.ts", "docs/d.md", "e.txt"], reason: null, createdAt: 1 } },
      lastOutcome: "completed",
      lastTurnId: "t1",
      items: [
        item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "change five files" }),
        item({ itemId: "a1", kind: "agentMessage", turnId: "t1", text: "All five are updated." }),
      ],
    }));
    const card = screen.getByRole("region", { name: "Changed files" });
    expect(within(card).getByText("Changed 5 files")).toBeInTheDocument();
    expect(card.querySelectorAll(".change-row")).toHaveLength(3);
    const user = userEvent.setup();
    await user.click(within(card).getByRole("button", { name: "Show 2 more files" }));
    expect(card.querySelectorAll(".change-row")).toHaveLength(5);
    expect(within(card).getByRole("button", { name: "Show fewer files" })).toHaveAttribute("aria-expanded", "true");
    await user.click(within(screen.getByRole("region", { name: "Done" })).getByRole("button", { name: "Review" }));
    expect(useAppStore.getState().inspectorTab).toBe("changes");
    expect(useAppStore.getState().dockOpen).toBe(true);
  });

  it("a streamed token re-renders only the message being written, not the settled thread", () => {
    const turns = 40;
    const settled: TranscriptItem[] = Array.from({ length: turns }, (_, n) => [
      item({ itemId: `u${n}`, kind: "userMessage", turnId: `t${n}`, text: `question ${n}` }),
      item({ itemId: `a${n}`, kind: "agentMessage", turnId: `t${n}`, text: `answer ${n}` }),
    ]).flat();
    const live = item({ itemId: "live", kind: "agentMessage", turnId: "t-live", status: "inProgress", text: "Working on" });
    const user = item({ itemId: "u-live", kind: "userMessage", turnId: "t-live", text: "go" });
    const make = (text: string) => thread({
      status: "running", activeTurnId: "t-live",
      items: [...settled, user, { ...live, text }],
    });
    const first = make("Working on");
    seedStore({ threads: [first], selectedSessionId: first.sessionId });
    marks.count = 0;
    const { rerender } = render(<AgentTimeline thread={first} />);
    // Each settled turn's question and answer, then the live question and the message being written.
    expect(marks.count).toBe(turns * 2 + 2);

    marks.count = 0;
    const next = make("Working on it, and more");
    seedStore({ threads: [next], selectedSessionId: next.sessionId });
    rerender(<AgentTimeline thread={next} />);
    expect(screen.getByText(/Working on it, and more/)).toBeInTheDocument();
    // Before: every message on screen rendered again for every streamed frame.
    expect(marks.count).toBe(1);

    marks.count = 0;
    for (let frame = 0; frame < 5; frame += 1) {
      const streamed = make(`Working on it, and more ${"…".repeat(frame + 1)}`);
      seedStore({ threads: [streamed], selectedSessionId: streamed.sessionId });
      rerender(<AgentTimeline thread={streamed} />);
    }
    expect(marks.count).toBe(5);
  });

  it("a finished turn's receipt appears for the last run only once, without re-rendering earlier runs", () => {
    const items: TranscriptItem[] = [
      item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "one" }),
      item({ itemId: "e1", tool: "edit_file", turnId: "t1", args: JSON.stringify({ path: "src/a.ts" }) }),
      item({ itemId: "a1", kind: "agentMessage", turnId: "t1", text: "done one" }),
      item({ itemId: "u2", kind: "userMessage", turnId: "t2", text: "two" }),
      item({ itemId: "a2", kind: "agentMessage", turnId: "t2", text: "done two" }),
    ];
    const done = thread({ lastOutcome: "completed", lastTurnId: "t2", items });
    seedStore({ threads: [done], selectedSessionId: done.sessionId });
    render(<AgentTimeline thread={done} />);
    expect(screen.getAllByText("Changed 1 file")).toHaveLength(1);
    expect(screen.queryByText(/Run failed/)).toBeNull();
  });

  it("groups delegated agents by turn and opens each child's read-only transcript", async () => {
    const openChild = vi.fn(async () => {});
    seedStore({ openChild });
    const current = thread({
      items: [
        item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "audit the repo" }),
        item({
          itemId: "child-finished",
          kind: "subagent",
          turnId: "t1",
          role: "delegate",
          readOnly: true,
          childSessionId: "h-child",
          objective: "Audit the repo",
          controlStatus: "resultReady",
          result: { summary: "Audit", text: "All clean.", artifactRefs: [], evidenceRefs: [] },
        }),
        item({ itemId: "interleaved", kind: "toolCall", turnId: "t1", tool: "read_file", args: '{"path":"README.md"}' }),
        item({ itemId: "child-running", kind: "subagent", turnId: "t1", childSessionId: "h-running", objective: "Check test coverage", status: "inProgress" }),
        item({ itemId: "child-failed", kind: "subagent", turnId: "t1", objective: "Review integrations", status: "failed" }),
        item({ itemId: "u2", kind: "userMessage", turnId: "t2", text: "audit the docs" }),
        item({ itemId: "child-later", kind: "subagent", turnId: "t2", objective: "Review docs", status: "cancelled" }),
      ],
    });
    const view = mount(current);
    const regions = screen.getAllByRole("group", { name: "Delegated agents" });
    expect(regions).toHaveLength(2);
    const group = within(regions[0]);
    expect(group.getByText("3 agents")).toBeInTheDocument();
    expect(group.getByText("1 running · 1 done · 1 failed")).toBeInTheDocument();
    expect(group.getAllByRole("listitem")).toHaveLength(3);
    // Each agent is named for its work, and two of a kind are numbered apart.
    expect(group.getByText("Reviewer 1")).toBeInTheDocument();
    expect(group.getByText("Tester")).toBeInTheDocument();
    expect(group.getByText("Reviewer 2")).toBeInTheDocument();
    expect(group.getByText("Audit the repo")).toBeInTheDocument();
    expect(group.getByText("Test coverage")).toBeInTheDocument();
    expect(group.queryByText("Agent")).toBeNull();
    expect(within(regions[1]).getByText("1 stopped")).toBeInTheDocument();
    expect(group.queryByRole("button", { name: /^Transcript for .*Review integrations$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Result" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Follow up" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    const user = userEvent.setup();
    await user.click(group.getByRole("button", { name: /^Transcript for .*Check test coverage$/ }));
    await user.click(group.getByRole("button", { name: /^Transcript for .*Audit the repo$/ }));
    expect(openChild.mock.calls).toEqual([["s1", "child-running"], ["s1", "child-finished"]]);

    // A later stream event updates the same group and keeps its disclosure state.
    await user.click(group.getByText("3 agents"));
    expect(regions[0]).not.toHaveAttribute("open");
    view.rerender(<AgentTimeline thread={{ ...current, items: current.items.map((entry) => (
      entry.itemId === "child-running" ? { ...entry, status: "completed" } : entry
    )) }} />);
    expect(group.getByText("2 done · 1 failed")).toBeInTheDocument();
    expect(regions[0]).not.toHaveAttribute("open");
  });
});

describe("timeline edit and thought previews", () => {
  beforeEach(resetStore);
  it("shows the completed edit arguments as a diff and opens Changes", () => {
    mount(thread({ items: [
      item({ itemId: "u", kind: "userMessage", turnId: "t", text: "edit" }),
      item({ itemId: "e", turnId: "t", tool: "edit_file", args: JSON.stringify({ path: "src/a.ts", old_string: "const a = 1", new_string: "const a = 2" }), visibleOutput: "Applied" }),
    ] }));
    fireEvent.click(screen.getByRole("button", { name: /Edited\s*src\/a.ts/ }));
    expect(screen.getByLabelText("Edit preview")).toHaveTextContent("- const a = 1");
    expect(screen.getByLabelText("Edit preview")).toHaveTextContent("+ const a = 2");
    fireEvent.click(screen.getByRole("button", { name: "Open in Changes" }));
    expect(useAppStore.getState().inspectorTab).toBe("changes");
    expect(useAppStore.getState().dockOpen).toBe(true);
  });
  it("shows the saved before and after when a write overwrote a file", () => {
    mount(thread({ items: [
      item({
        itemId: "w",
        turnId: "t",
        tool: "write_file",
        args: JSON.stringify({ path: "a.txt", content: "after" }),
        presentation: { kind: "diff", path: "a.txt", oldText: "before", newText: "after" },
      }),
    ] }));
    fireEvent.click(screen.getByRole("button", { name: /Edited\s*a.txt/ }));
    expect(screen.getByLabelText("Edit preview")).toHaveTextContent("- before");
    expect(screen.getByLabelText("Edit preview")).toHaveTextContent("+ after");
  });
  it("keeps failed edits as errors without claiming an applied change", () => {
    mount(thread({ items: [item({ tool: "edit_file", status: "failed", args: JSON.stringify({ old_string: "old", new_string: "new" }), failureReason: "Not found" })] }));
    expect(screen.queryByLabelText("Edit preview")).toBeNull();
    expect(screen.queryByText("Not found")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Edited/ }));
    expect(screen.queryByLabelText("Edit preview")).toBeNull();
    expect(screen.getByText("Not found")).toBeInTheDocument();
  });
  it("shows the first thought line once when expanded", () => {
    mount(thread({ items: [item({ kind: "reasoning", text: "Unique opening line\n\nMore detail" })] }));
    expect(screen.queryByText("More detail")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Thought\s*Unique opening line/ }));
    expect(screen.getAllByText("Unique opening line")).toHaveLength(1);
    expect(document.querySelector(".reasoning .step-summary")).toBeNull();
    expect(screen.getByText("More detail").closest(".thought")).not.toBeNull();
  });

  it("keeps a live turn's thinking inside a closed group, under the answer", async () => {
    mount(thread({
      status: "running",
      activeTurnId: "t1",
      items: [
        item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "go" }),
        item({ itemId: "th1", kind: "reasoning", turnId: "t1", text: "I should read the login test\n\nThe race is in refresh." }),
        item({ itemId: "r1", tool: "read_file", turnId: "t1", args: JSON.stringify({ path: "src/a.ts" }) }),
        item({ itemId: "th2", kind: "reasoning", turnId: "t1", text: "The token refresh races the form." }),
        item({ itemId: "m1", kind: "agentMessage", turnId: "t1", text: "Found the race in the token refresh." }),
      ],
    }));
    const head = screen.getByRole("button", { name: /Ran 1 tool/ });
    expect(head).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("The race is in refresh.")).toBeNull();
    expect(screen.queryByText("The token refresh races the form.")).toBeNull();
    expect(screen.getByText("Found the race in the token refresh.").closest(".msg.agent")).not.toBeNull();
    await userEvent.setup().click(head);
    expect(screen.getByRole("button", { name: /Thought\s*I should read the login test/ })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("The race is in refresh.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Thought\s*I should read the login test/ }));
    expect(screen.getByText("The race is in refresh.").closest(".thought")).not.toBeNull();
    expect(screen.getByText("Found the race in the token refresh.").closest(".msg.agent")).not.toBeNull();
  });

  it("leaves a settled turn's thinking as one line above the answer", () => {
    mount(thread({
      lastTurnId: "t1",
      lastOutcome: "completed",
      items: [
        item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "go" }),
        item({ itemId: "th1", kind: "reasoning", turnId: "t1", text: "First I will look.\n\nDetail that should stay hidden." }),
        item({ itemId: "th2", kind: "reasoning", turnId: "t1", text: "Then I will edit." }),
        item({ itemId: "m1", kind: "agentMessage", turnId: "t1", text: "All set." }),
      ],
    }));
    expect(screen.getByRole("button", { name: /2 thoughts/ })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Detail that should stay hidden.")).toBeNull();
    expect(screen.getByText("All set.").closest(".msg.agent")).not.toBeNull();
  });
});

describe("transcript history paging", () => {
  beforeEach(resetStore);

  it("offers the earlier page while a cursor exists and asks the store for it", async () => {
    const loadEarlierHistory = vi.fn(async () => {});
    const t = thread({
      historyCursor: "i-2",
      historyExhausted: false,
      items: [item({ itemId: "i-2", kind: "agentMessage", turnId: "t1", text: "two" })],
    });
    seedStore({ threads: [t], selectedSessionId: t.sessionId, loadEarlierHistory });
    render(<AgentTimeline thread={t} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Load earlier messages" }));
    expect(loadEarlierHistory).toHaveBeenCalledWith("s1");
  });

  it("labels a failed page as a retry and hides once the window is complete", () => {
    const failed = thread({
      historyCursor: "i-2",
      historyExhausted: false,
      historyFailed: true,
      items: [item({ itemId: "i-2", kind: "agentMessage", turnId: "t1", text: "two" })],
    });
    seedStore({ threads: [failed], selectedSessionId: failed.sessionId, loadEarlierHistory: vi.fn() });
    const view = render(<AgentTimeline thread={failed} />);
    expect(screen.getByRole("button", { name: "Retry earlier messages" })).toBeInTheDocument();
    view.rerender(<AgentTimeline thread={{ ...failed, historyCursor: null, historyExhausted: true }} />);
    expect(screen.queryByRole("button", { name: /earlier messages/ })).toBeNull();
  });

  it("disables the control while an older page loads", () => {
    const loading = thread({
      historyCursor: "i-2",
      historyExhausted: false,
      historyLoading: true,
      items: [item({ itemId: "i-2", kind: "agentMessage", turnId: "t1", text: "two" })],
    });
    seedStore({ threads: [loading], selectedSessionId: loading.sessionId, loadEarlierHistory: vi.fn() });
    render(<AgentTimeline thread={loading} />);
    expect(screen.getByRole("button", { name: "Loading earlier messages…" })).toBeDisabled();
  });
});

describe("chat polish interactions", () => {
  beforeEach(resetStore);

  it("offers inline copy on expanded thoughts, commands, outputs, and system errors", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    mount(thread({
      lastTurnId: "t1",
      lastOutcome: "failed",
      items: [
        item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "Run checks" }),
        item({ itemId: "r1", kind: "reasoning", turnId: "t1", text: "Check package scripts first." }),
        item({ itemId: "c1", kind: "toolCall", tool: "bash", turnId: "t1", commandText: "npm test", visibleOutput: "28 passed", exitCode: 0, durationMs: 1200 }),
        item({ itemId: "e1", kind: "systemMessage", turnId: "t1", text: "Upstream rate limit exceeded" }),
      ],
    }));

    fireEvent.click(screen.getByRole("button", { name: /Ran 1 tool/ }));
    fireEvent.click(screen.getByRole("button", { name: /Thought\s*Check package scripts first\./ }));
    fireEvent.click(screen.getByRole("button", { name: "Copy reasoning" }));
    expect(writeText).toHaveBeenLastCalledWith("Check package scripts first.");

    fireEvent.click(screen.getByRole("button", { name: /Ran\s*npm test/ }));
    fireEvent.click(screen.getByRole("button", { name: "Copy command" }));
    expect(writeText).toHaveBeenLastCalledWith("npm test");
    fireEvent.click(screen.getByRole("button", { name: "Copy command output" }));
    expect(writeText).toHaveBeenLastCalledWith("28 passed");

    fireEvent.click(screen.getByRole("button", { name: "Copy error message" }));
    expect(writeText).toHaveBeenLastCalledWith("Upstream rate limit exceeded");
  });

  it("renders day separators only when a thread spans multiple calendar days", () => {
    const singleDay = thread({
      items: [
        item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "Morning", recordedAt: "2026-09-21T09:00:00.000Z" }),
        item({ itemId: "u2", kind: "userMessage", turnId: "t2", text: "Noon", recordedAt: "2026-09-21T12:00:00.000Z" }),
      ],
    });
    const { rerender } = mount(singleDay);
    expect(document.querySelectorAll(".run-date")).toHaveLength(0);

    const multiDay = thread({
      items: [
        item({ itemId: "u1", kind: "userMessage", turnId: "t1", text: "Earlier day", recordedAt: "2026-09-19T12:00:00.000Z" }),
        item({ itemId: "u2", kind: "userMessage", turnId: "t2", text: "Later day", recordedAt: "2026-09-21T12:00:00.000Z" }),
      ],
    });
    seedStore({ threads: [multiDay], selectedSessionId: multiDay.sessionId });
    rerender(<AgentTimeline thread={multiDay} />);
    expect(document.querySelectorAll(".run-date")).toHaveLength(2);
  });
});

describe("Done receipts (Differentiation 4.2)", () => {
  beforeEach(resetStore);

  it("closes the turn after its answer, and the answer stays the answer", () => {
    const t = thread({
      lastTurnId: "t1",
      lastOutcome: "completed",
      items: [
        item({ itemId: "u1", kind: "userMessage", text: "Fix it", turnId: "t1" }),
        item({ itemId: "e1", kind: "toolCall", tool: "edit_file", turnId: "t1", args: '{"path":"a.ts"}' }),
        item({ itemId: "a1", kind: "agentMessage", text: "Fixed the bug.", turnId: "t1" }),
        { ...item({ itemId: "t1:done", kind: "doneReceipt", status: "failed", turnId: "t1" }), receipt: { ok: false, rounds: 2, gates: [{ gate: "check", label: "npm test", ok: false, detail: "Exited 1.", output: "1 failing" }], files: [{ path: "a.ts", added: 1, removed: 1 }], markdown: "## Not done: Fix it" } } as TranscriptItem,
      ],
    });
    const view = mount(t);
    const answer = screen.getByRole("article", { name: "Agent reply" });
    const receipt = screen.getByRole("region", { name: "Not done: 1 of 1 check failed" });
    expect(answer).toHaveTextContent("Fixed the bug.");
    expect(answer.compareDocumentPosition(receipt) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(view.container.querySelector(".run")).not.toHaveClass("failed");
    expect(screen.getByRole("region", { name: "Not done" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Done" })).toBeNull();
  });
});

describe("lesson offers (Differentiation 7.2)", () => {
  beforeEach(resetStore);

  const items = [
    item({ itemId: "u1", kind: "userMessage", text: "Use the shared logger.", turnId: "t1" }),
    item({ itemId: "a1", kind: "agentMessage", text: "Switched to the shared logger.", turnId: "t1" }),
  ];
  const offer = { turnId: "t1", source: "lineComments" as const, title: "Use the shared logger.", content: "In src/a.ts: Use the shared logger.", kind: "preference" as const, path: "src/a.ts", state: "open" as const };

  it("appears under the completed turn the correction started", () => {
    const t = thread({ lastTurnId: "t1", lastOutcome: "completed", items });
    seedStore({ lessonOffers: { s1: offer } });
    mount(t);
    expect(screen.getByRole("group", { name: "Keep this correction as a lesson" })).toBeInTheDocument();
  });

  it("waits while that turn is still running", () => {
    const t = thread({ status: "running", activeTurnId: "t1", items });
    seedStore({ lessonOffers: { s1: offer } });
    mount(t);
    expect(screen.queryByRole("group", { name: "Keep this correction as a lesson" })).toBeNull();
  });
});
