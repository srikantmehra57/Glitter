import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BrowserPane } from "./BrowserPane";
import { bridge } from "../lib/bridge";
import { resetStore, seedStore } from "../test/store";
import { useAppStore } from "../lib/store";
import type { BrowserControlResult } from "../lib/types";

vi.mock("../lib/bridge", async (importOriginal) => ({ ...await importOriginal(), bridge: vi.fn() }));

const mockedBridge = vi.mocked(bridge);
const ready = (url: string): BrowserControlResult => ({ state: { status: "ready", url, title: "Fixture", viewport: { width: 800, height: 600 } }, text: "Ready" });
const closed: BrowserControlResult = { state: { status: "closed", url: "", title: "", viewport: { width: 800, height: 600 } }, text: "Closed" };

describe("BrowserPane", () => {
  let url = "http://localhost:3000/";
  beforeEach(() => {
    resetStore();
    url = "http://localhost:3000/";
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    mockedBridge.mockReset();
    mockedBridge.mockImplementation(async (method, params = {}) => {
      if (method === "browserClose") return closed;
      if (method === "browserOpen" && typeof params.url === "string") url = params.url;
      return ready(url);
    });
    seedStore({
      workspaces: [{ id: "w", path: "/repo", name: "repo", grantId: "g" }],
      selectedWorkspaceId: "w",
      preview: false,
      browserOpen: true,
      browserState: ready(url).state,
      browserFrame: { workspaceRoot: "/repo", mediaType: "image/jpeg", data: "aW1n", url, sequence: 1 },
    });
  });
  afterEach(() => {
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  it("starts the live stream only while open and stops it with the captured grant", async () => {
    const view = render(<BrowserPane />);
    await waitFor(() => expect(mockedBridge).toHaveBeenCalledWith("browserControl", { action: "setStreaming", stream: true, grantId: "g" }));
    view.unmount();
    await waitFor(() => expect(mockedBridge).toHaveBeenCalledWith("browserControl", { action: "setStreaming", stream: false, grantId: "g" }));
  });

  it("normalizes the address and opens the typed local URL", async () => {
    render(<BrowserPane />);
    await waitFor(() => expect(useAppStore.getState().browserBusy).toBe(false));
    const input = screen.getByRole("textbox", { name: "Browser address" });
    fireEvent.change(input, { target: { value: "localhost:4321" } });
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    await waitFor(() => expect(mockedBridge).toHaveBeenCalledWith("browserOpen", expect.objectContaining({ url: "http://localhost:4321/", grantId: "g" })));
  });

  it("starts streaming when the first page opens in an already visible pane", async () => {
    seedStore({ browserState: null, browserFrame: null });
    mockedBridge.mockImplementation(async (method, params = {}) => (
      method === "browserControl" && params.action === "state" ? closed : ready(url)
    ));
    render(<BrowserPane />);
    await screen.findByText("Browser is closed");
    const start = { action: "setStreaming", stream: true, grantId: "g" };
    expect(mockedBridge).not.toHaveBeenCalledWith("browserControl", start);
    const input = screen.getByRole("textbox", { name: "Browser address" });
    fireEvent.change(input, { target: { value: "localhost:3000" } });
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    await waitFor(() => expect(mockedBridge).toHaveBeenCalledWith("browserControl", start));
  });

  it("shows Chromium setup instructions when the availability check fails", async () => {
    seedStore({ browserState: null, browserFrame: null });
    const error = "Chromium is unavailable. Install Google Chrome, then restart Glitter.";
    mockedBridge.mockResolvedValue({ state: { ...closed.state, status: "error", error }, text: error });
    render(<BrowserPane />);
    expect(await screen.findByRole("status")).toHaveTextContent(error);
    expect(mockedBridge.mock.calls.some(([, params]) => params?.action === "setStreaming")).toBe(false);
  });

  it("maps pointer input through the rendered frame and forwards keyboard input", async () => {
    const { container } = render(<BrowserPane />);
    const viewport = container.querySelector(".browser-viewport")!;
    viewport.getBoundingClientRect = () => ({ left: 100, top: 50, width: 400, height: 300, right: 500, bottom: 350, x: 100, y: 50, toJSON: () => ({}) }) as DOMRect;
    fireEvent.click(viewport, { clientX: 300, clientY: 200 });
    await waitFor(() => expect(mockedBridge).toHaveBeenCalledWith("browserControl", { action: "click", x: 400, y: 300, grantId: "g" }));
    const keyboard = screen.getByRole("textbox", { name: "Type into this thread's browser" });
    fireEvent.change(keyboard, { target: { value: "Hi" } });
    await waitFor(() => expect(mockedBridge).toHaveBeenCalledWith("browserControl", { action: "type", text: "Hi", grantId: "g" }));
    fireEvent.keyDown(keyboard, { key: "Enter" });
    await waitFor(() => expect(mockedBridge).toHaveBeenCalledWith("browserControl", { action: "key", key: "Enter", grantId: "g" }));
  });

  it("uses the selected thread's page without launching one on a switch", async () => {
    seedStore({
      selectedSessionId: "s1",
      threads: [{ sessionId: "s1", workspacePath: "/repo", title: "Thread", updatedAt: new Date().toISOString(), status: "idle", unread: false, items: [], opened: true }],
    });
    render(<BrowserPane />);
    await waitFor(() => expect(mockedBridge).toHaveBeenCalledWith("browserControl", { action: "state", grantId: "g", sessionId: "s1" }));
    expect(mockedBridge.mock.calls.some(([method, params]) => method === "browserOpen" && params?.sessionId === "s1")).toBe(false);
    await waitFor(() => expect(mockedBridge).toHaveBeenCalledWith("browserControl", { action: "setStreaming", stream: true, grantId: "g", sessionId: "s1" }));
  });

  it("attaches the inspected element and crop when Element Picker is active without clicking the page or overwriting the live frame", async () => {
    const inspectedElement = {
      url: "http://localhost:3000/",
      title: "Fixture",
      tag: "button",
      selector: "[data-testid=\"save-btn\"]",
      role: "button",
      accessibleName: "Save changes",
      box: { x: 350, y: 270, width: 100, height: 60 },
      styles: { display: "inline-flex", "background-color": "rgb(37, 99, 235)" },
      domSnippet: "<button data-testid=\"save-btn\">Save</button>",
      componentHint: "SettingsPanel > SaveButton",
      sourceHint: "src/SettingsPanel.tsx:48",
      consoleErrors: [],
      networkErrors: [],
    };
    mockedBridge.mockImplementation(async (method, params = {}) => {
      if (method === "browserControl" && params.action === "inspect") {
        return {
          ...ready(url),
          text: "@element <[data-testid=\"save-btn\"]>",
          image: { type: "image", mediaType: "image/jpeg", data: "Y3JvcA==" },
          element: inspectedElement,
        };
      }
      return ready(url);
    });
    const beforeFocus = useAppStore.getState().composerFocus;
    const { container } = render(<BrowserPane />);
    const pickBtn = screen.getByRole("button", { name: "Pick element to attach" });
    fireEvent.click(pickBtn);
    expect(pickBtn).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("status")).toHaveTextContent(/Click an element to attach/);

    const viewport = container.querySelector(".browser-viewport")!;
    viewport.getBoundingClientRect = () => ({ left: 100, top: 50, width: 400, height: 300, right: 500, bottom: 350, x: 100, y: 50, toJSON: () => ({}) }) as DOMRect;
    fireEvent.click(viewport, { clientX: 300, clientY: 200 });

    await waitFor(() => expect(mockedBridge).toHaveBeenCalledWith("browserControl", { action: "inspect", x: 400, y: 300, grantId: "g" }));
    expect(mockedBridge.mock.calls.some(([method, params]) => method === "browserControl" && params?.action === "click")).toBe(false);

    await waitFor(() => expect(useAppStore.getState().contextRefs).toHaveLength(1));
    const attached = useAppStore.getState().contextRefs[0];
    expect(attached.kind).toBe("element");
    const imgs = useAppStore.getState().images;
    expect(imgs[imgs.length - 1]?.base64Data).toBe("Y3JvcA==");
    // Live frame stays intact instead of being replaced by the tight element crop.
    expect(useAppStore.getState().browserFrame?.data).toBe("aW1n");
    expect(useAppStore.getState().composerFocus).toBeGreaterThan(beforeFocus);
    expect(pickBtn).toHaveAttribute("aria-pressed", "false");
  });

  it("cancels element picker mode on Escape without forwarding Escape to the browser", async () => {
    render(<BrowserPane />);
    const pickBtn = screen.getByRole("button", { name: "Pick element to attach" });
    fireEvent.click(pickBtn);
    expect(pickBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(pickBtn).toHaveAttribute("aria-pressed", "false");
    expect(mockedBridge.mock.calls.some(([method, params]) => method === "browserControl" && params?.action === "key" && params?.key === "Escape")).toBe(false);
  });

  it("captures a baseline first and opens Visual diff in ReviewDock once a visualDiff is returned", async () => {
    let phase: "baseline" | "diff" = "baseline";
    const diffPayload = {
      id: "vd-pan-1",
      workspaceRoot: "/repo",
      url,
      beforeUrl: url,
      title: "Fixture",
      viewport: { width: 800, height: 600 },
      beforeViewport: { width: 800, height: 600 },
      capturedAt: "2026-12-16T00:01:00.000Z",
      beforeCapturedAt: "2026-12-16T00:00:00.000Z",
      editedFiles: [],
      width: 800,
      height: 600,
      dimensionsChanged: false,
      totalPixels: 480000,
      changedPixels: 1200,
      diffPercent: 0.25,
      changedRegions: [],
      newConsoleErrors: [],
      newNetworkErrors: [],
      hasRegression: false,
      beforeImage: { type: "image" as const, mediaType: "image/jpeg" as const, data: "YmVmb3Jl" },
      afterImage: { type: "image" as const, mediaType: "image/jpeg" as const, data: "YWZ0ZXI=" },
      diffImage: { type: "image" as const, mediaType: "image/png" as const, data: "ZGlmZg==" },
    };
    mockedBridge.mockImplementation(async (_method, params = {}) => {
      if (params.action === "visualDiff") {
        if (phase === "baseline") {
          return {
            ...ready(url),
            text: "Visual baseline captured.",
            visualBaseline: { id: "vb-1", url, title: "Fixture", viewport: { width: 800, height: 600 }, capturedAt: "2026-12-16T00:00:00.000Z", consoleErrorCount: 0, networkErrorCount: 0 },
          };
        }
        return { ...ready(url), text: "Visual diff.", visualDiff: diffPayload };
      }
      return ready(url);
    });
    seedStore({ dockOpen: false });
    render(<BrowserPane />);
    const compareBtn = screen.getByRole("button", { name: "Compare visual diff" });
    fireEvent.click(compareBtn);
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/Visual baseline captured/));
    expect(useAppStore.getState().dockOpen).toBe(false);

    phase = "diff";
    fireEvent.click(compareBtn);
    await waitFor(() => expect(useAppStore.getState().inspectorTab).toBe("visual"));
    expect(useAppStore.getState().dockOpen).toBe(true);
    expect(useAppStore.getState().browserVisualDiffs["/repo"]?.id).toBe("vd-pan-1");
    expect(useAppStore.getState().browserFrame?.data).toBe("aW1n");
  });

  it("closes this thread's browser from its header", async () => {    render(<BrowserPane />);
    fireEvent.click(screen.getByRole("button", { name: "Close browser" }));
    await waitFor(() => expect(useAppStore.getState().browserOpen).toBe(false));
    expect(mockedBridge).toHaveBeenCalledWith("browserClose", { grantId: "g" });
  });

  it("explains when the desktop browser is unavailable", () => {
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    render(<BrowserPane />);
    expect(screen.getAllByText(/needs the desktop app/).length).toBeGreaterThan(0);
    expect(mockedBridge).not.toHaveBeenCalled();
  });
});
