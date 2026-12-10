import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { filterChildEnv } from "./isolation.js";
import type { Subject } from "./harness/permission/grants.js";
import type { Extension } from "./harness/registry.js";
import type { ToolDefinition, ToolProduced } from "./harness/tools.js";
import type { BrowserAction, BrowserControlInput, BrowserControlResult, BrowserEvent, BrowserFrame, BrowserImage, BrowserState, BrowserStateEvent, BrowserViewport } from "./browser-types.js";
import { BROWSER_PROMPT, BROWSER_TOOL_SCHEMA, browserControlSubject, browserOrigin, browserResultProduced, browserViewKey, normalizeBrowserUrl, parseBrowserControl } from "./browser-tool.js";
export { BROWSER_ACTIONS } from "./browser-types.js";
export type { BrowserAction, BrowserControlInput, BrowserControlResult, BrowserEvent, BrowserFrame, BrowserImage, BrowserState, BrowserStateEvent, BrowserViewport } from "./browser-types.js";
export { browserViewKey, normalizeBrowserUrl, parseBrowserControl } from "./browser-tool.js";

/** One browser page per workspace, or per thread when a session is named. */
type Emit = (event: BrowserEvent, payload: BrowserStateEvent | BrowserFrame) => void;
type ConsoleEntry = { level: string; text: string; location?: string };
type View = { root: string; sessionId?: string; key: string };
type Session = {
  context: BrowserContext;
  page: Page;
  view: View;
  viewport: BrowserViewport;
  fixedViewport?: boolean;
  logs: ConsoleEntry[];
  streaming: boolean;
  stateSeq: number;
  frameSeq: number;
  closing: boolean;
};

const scopeOf = (view: View): { workspaceRoot: string; sessionId?: string } => ({ workspaceRoot: view.root, ...(view.sessionId ? { sessionId: view.sessionId } : {}) });
const viewOf = (root: string, sessionId?: string): View => ({ root, ...(sessionId ? { sessionId } : {}), key: browserViewKey(root, sessionId) });

const DEFAULT_VIEWPORT: BrowserViewport = { width: 1100, height: 760 };
const BROWSER_INSTALL = "Install Google Chrome or run \"npx playwright install chromium\", then restart Glitter.";
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_LOGS = 100;
const MAX_SNAPSHOT_CHARS = 24_000;
const MAX_RESULT_CHARS = 24_000;
const NAV_TIMEOUT_MS = 20_000;
const ACTION_TIMEOUT_MS = 10_000;

const text = (value: unknown) => (typeof value === "string" ? value : "");

function clip(value: string, limit = MAX_RESULT_CHARS): string {
  if (value.length <= limit) return value;
  const head = Math.floor(limit * 0.65);
  return `${value.slice(0, head)}\n… ${value.length - limit} characters omitted …\n${value.slice(value.length - (limit - head - 60))}`;
}

function closedState(): BrowserState {
  return { status: "closed", url: "", title: "", viewport: { ...DEFAULT_VIEWPORT } };
}

function childEnvironment(): Record<string, string> {
  return Object.fromEntries(Object.entries(filterChildEnv(process.env)).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
}

/**
 * Playwright owns a fresh, non-persistent Chromium context per workspace. No
 * browser profile, cookies, downloads or provider credentials are shared with
 * the user's own browser. Every mutation is serialized with panel input.
 */
export class BrowserManager {
  private browserPromise: Promise<Browser> | null = null;
  private readonly sessions = new Map<string, Session>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly workspaceEpochs = new Map<string, number>();
  private closing = false;

  constructor(private readonly emit: Emit) {}

  currentOrigin(root: string, sessionId?: string): string {
    return browserOrigin(this.sessions.get(browserViewKey(root, sessionId))?.page.url() ?? "");
  }

  subject(root: string, input: Readonly<Record<string, unknown>>, sessionId?: string): Subject {
    return browserControlSubject(input, () => this.currentOrigin(root, sessionId));
  }

  definition(root: string, sessionId?: string): ToolDefinition {
    const epoch = this.workspaceEpochs.get(root);
    return {
      schema: BROWSER_TOOL_SCHEMA,
      kind: "browser",
      concurrencySafe: false,
      subject: (workspace, input) => this.subject(workspace, input, sessionId),
      validate: (_workspace, input) => parseBrowserControl(input).error,
      run: async (_workspace, input, signal) => {
        if (this.workspaceEpochs.get(root) !== epoch) throw new Error("Browser access changed for this workspace.");
        const parsed = parseBrowserControl(input);
        if (!parsed.request) throw new Error(parsed.error ?? "Invalid browser input.");
        const result = await this.control(root, parsed.request, { reveal: true, signal, sessionId });
        return this.produced(result);
      },
    };
  }

  private produced(result: BrowserControlResult): ToolProduced {
    return browserResultProduced(result);
  }

  /** Serialize panel and agent input on one view's page, including stream lifecycle. */
  private enqueue<T>(view: View, work: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(view.key) ?? Promise.resolve();
    const run = previous.then(work, work);
    const tail = run.then(() => undefined, () => undefined);
    this.queues.set(view.key, tail);
    return run.finally(() => {
      if (this.queues.get(view.key) === tail) this.queues.delete(view.key);
    });
  }

  async control(root: string, input: BrowserControlInput, options: { reveal?: boolean; signal?: AbortSignal; sessionId?: string } = {}): Promise<BrowserControlResult> {
    if (!root.trim()) throw new Error("A workspace is required for browser control.");
    const parsed = parseBrowserControl(input as Readonly<Record<string, unknown>>);
    if (!parsed.request) throw new Error(parsed.error ?? "Invalid browser input.");
    const view = viewOf(root, options.sessionId);
    const epoch = this.workspaceEpochs.get(root);
    return this.enqueue(view, async () => {
      if (this.closing) throw new Error("The browser is shutting down.");
      if (this.workspaceEpochs.get(root) !== epoch) throw new Error("Browser access changed for this workspace.");
      if (options.signal?.aborted) throw new Error("The user stopped this turn.");
      return this.controlNow(view, parsed.request!, options.reveal === true, options.signal);
    });
  }

  private async verifyExecutable(path: string) {
    const expected = process.env.GLITTER_BROWSER_SHA256;
    if (!expected) return;
    const actual = createHash("sha256").update(await readFile(path)).digest("hex");
    if (actual !== expected) throw new Error("The browser executable changed since Glitter authorized it. Restart Glitter to use the new browser.");
  }

  private async launch(): Promise<Browser> {
    if (this.browserPromise) return this.browserPromise;
    const native = process.env.GLITTER_NATIVE_BROWSER_CHECK === "1";
    const configured = process.env.GLITTER_BROWSER_BIN?.trim();
    const promise = (async () => {
      const attempts: Array<NonNullable<Parameters<typeof chromium.launch>[0]>> = [];
      if (configured) attempts.push({ executablePath: configured });
      else if (!native) {
        const executablePath = chromium.executablePath();
        if (existsSync(executablePath)) attempts.push({ executablePath });
        attempts.push({ channel: "chrome" }, { channel: "chromium" }, { channel: "msedge" });
      }
      const errors: string[] = [];
      // The harness used for development can itself deny Chromium's sandbox
      // initialization. Only a direct test process may opt into the fallback;
      // the native app always requires Chromium's sandbox.
      const sandboxModes = !native && process.env.GLITTER_BROWSER_ALLOW_UNSANDBOXED === "1" ? [true, false] : [true];
      for (const attempt of attempts) {
        for (const chromiumSandbox of sandboxModes) {
          let browser: Browser | undefined;
          try {
            if (attempt.executablePath) await this.verifyExecutable(attempt.executablePath);
            browser = await chromium.launch({ ...attempt, headless: true, chromiumSandbox, env: childEnvironment(), args: ["--disable-dev-shm-usage"], timeout: 20_000 });
            // Process creation alone is not readiness: sandbox failures often
            // appear only when the first renderer is requested.
            const probe = await browser.newPage();
            await probe.close();
            browser.on("disconnected", () => {
              if (this.browserPromise === promise) this.browserPromise = null;
              for (const [, session] of [...this.sessions]) void this.closeSession(session.view, session);
            });
            return browser;
          } catch (error) {
            await browser?.close().catch(() => {});
            errors.push(error instanceof Error ? error.message.split("\n")[0] : String(error));
          }
        }
      }
      throw new Error(`No compatible Chromium browser could start. ${BROWSER_INSTALL} ${errors.at(-1) ?? ""}`.trim());
    })();
    this.browserPromise = promise;
    promise.catch(() => { if (this.browserPromise === promise) this.browserPromise = null; });
    return promise;
  }

  private async ensureSession(view: View, viewport?: Partial<BrowserViewport>): Promise<{ session: Session; created: boolean }> {
    const existing = this.sessions.get(view.key);
    if (existing && !existing.closing && !existing.page.isClosed()) return { session: existing, created: false };
    const browser = await this.launch();
    const size = { width: viewport?.width ?? DEFAULT_VIEWPORT.width, height: viewport?.height ?? DEFAULT_VIEWPORT.height };
    let context: BrowserContext | null = null;
    try {
      context = await browser.newContext({ viewport: size, deviceScaleFactor: 1, acceptDownloads: false, ignoreHTTPSErrors: false, serviceWorkers: "block" });
      // Requests are fenced before they run, including redirects and subresources.
      // Service workers are off because their requests bypass route interception.
      await context.route("**/*", async (route) => {
        const request = route.request();
        const url = request.url();
        if (request.isNavigationRequest()) {
          if (url === "about:blank" || /^https?:\/\//i.test(url)) return route.continue();
          return route.abort("blockedbyclient");
        }
        if (/^(?:https?|data|blob|about):/i.test(url)) return route.continue();
        return route.abort("blockedbyclient");
      });
      const page = await context.newPage();
      const session: Session = { context, page, view, viewport: size, logs: [], streaming: false, stateSeq: 0, frameSeq: 0, closing: false };
      this.sessions.set(view.key, session);
      this.attachPage(view, session, page);
      return { session, created: true };
    } catch (error) {
      if (context) await context.close().catch(() => {});
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 2_000);
      this.emit("browserState", { ...closedState(), status: "error", error: message, ...scopeOf(view) });
      throw error;
    }
  }

  private attachPage(view: View, session: Session, page: Page) {
    page.setDefaultTimeout(ACTION_TIMEOUT_MS);
    page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);
    page.on("console", (message) => {
      const location = message.location();
      this.log(session, { level: message.type(), text: message.text(), ...(location.url ? { location: `${location.url}:${location.lineNumber}:${location.columnNumber}` } : {}) });
    });
    page.on("pageerror", (error) => this.log(session, { level: "pageerror", text: error.message }));
    page.on("crash", () => this.log(session, { level: "pageerror", text: "The page crashed." }));
    page.on("popup", (popup) => {
      this.log(session, { level: "info", text: "A popup was closed; this browser uses one tab." });
      void popup.close().catch(() => {});
    });
    page.on("framenavigated", (frame) => {
      if (frame !== page.mainFrame()) return;
      const url = frame.url();
      if (url !== "about:blank" && !/^https?:\/\//i.test(url)) {
        this.log(session, { level: "warning", text: `Blocked unsupported navigation to ${url.slice(0, 300)}` });
        void page.goto("about:blank").catch(() => {});
        return;
      }
      void this.publish(view, session);
    });
    page.on("close", () => {
      if (this.sessions.get(view.key) === session) void this.closeSession(view, session);
    });
  }

  private log(session: Session, entry: ConsoleEntry) {
    session.logs.push({ ...entry, text: entry.text.slice(0, 2_000) });
    if (session.logs.length > MAX_LOGS) session.logs.splice(0, session.logs.length - MAX_LOGS);
  }

  private async closeSession(view: View, session: Session) {
    if (session.closing) return;
    session.closing = true;
    this.stopStream(session);
    if (this.sessions.get(view.key) === session) this.sessions.delete(view.key);
    await session.context.close().catch(() => {});
    this.emit("browserState", { ...closedState(), viewport: session.viewport, ...scopeOf(view) });
  }

  private async readState(session: Session): Promise<BrowserState> {
    const title = await session.page.title().catch(() => "");
    return { status: "ready", url: session.page.url(), title, viewport: session.viewport, ...(session.fixedViewport ? { fixedViewport: true } : {}) };
  }

  private async publish(view: View, session: Session, reveal = false): Promise<BrowserState> {
    const sequence = ++session.stateSeq;
    const state = await this.readState(session);
    if (this.sessions.get(view.key) === session && sequence === session.stateSeq && !session.closing) {
      this.emit("browserState", { ...state, ...scopeOf(view), ...(reveal ? { reveal: true } : {}) });
    }
    return state;
  }

  private emitFrame(view: View, session: Session, data: string) {
    session.frameSeq += 1;
    this.emit("browserFrame", { ...scopeOf(view), mediaType: "image/jpeg", data, url: session.page.url(), sequence: session.frameSeq });
  }

  private async startStream(view: View, session: Session) {
    if (session.streaming) {
      const image = await session.page.screenshot({ type: "jpeg", quality: 72 });
      this.emitFrame(view, session, image.toString("base64"));
      return;
    }
    session.streaming = true;
    try {
      await session.page.screencast.start({
        fps: 5,
        quality: 72,
        size: session.viewport,
        onFrame: ({ data }) => {
          // Playwright awaits this callback before acknowledging the frame. At
          // 5 fps the bridge receives only visible-panel frames, never model input.
          if (session.streaming && data.length <= MAX_IMAGE_BYTES) this.emitFrame(view, session, data.toString("base64"));
        },
      });
    } catch (error) {
      session.streaming = false;
      throw error;
    }
  }

  private stopStream(session: Session) {
    if (!session.streaming) return;
    session.streaming = false;
    void session.page.screencast.stop().catch(() => {});
  }

  private async withAbort<T>(view: View, session: Session, work: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return work;
    if (signal.aborted) {
      await this.closeSession(view, session);
      throw new Error("The user stopped this turn.");
    }
    let abort: (() => void) | undefined;
    const cancelled = new Promise<never>((_resolve, reject) => {
      abort = () => {
        void this.closeSession(view, session);
        reject(new Error("The user stopped this turn. The browser action was cancelled."));
      };
      signal.addEventListener("abort", abort, { once: true });
    });
    try { return await Promise.race([work, cancelled]); }
    finally { if (abort) signal.removeEventListener("abort", abort); }
  }

  private locate(session: Session, request: BrowserControlInput) {
    if (request.ref) return session.page.getByRef(request.ref);
    return session.page.locator(request.selector ?? "").first();
  }

  private async controlNow(view: View, request: BrowserControlInput, reveal: boolean, signal?: AbortSignal): Promise<BrowserControlResult> {
    const action = request.action;
    if (action === "state") {
      const session = this.sessions.get(view.key);
      if (session) {
        const state = await this.readState(session);
        return { state, text: `Page: ${state.title}\nURL: ${state.url}\nViewport: ${state.viewport.width} × ${state.viewport.height}` };
      }
      if (process.env.GLITTER_NATIVE_BROWSER_CHECK === "1" && !process.env.GLITTER_BROWSER_BIN) {
        const error = `Chromium is unavailable. ${BROWSER_INSTALL}`;
        return { state: { ...closedState(), status: "error", error }, text: error };
      }
      return { state: closedState(), text: "Browser is closed." };
    }
    if (action === "close") {
      const session = this.sessions.get(view.key);
      if (session) await this.closeSession(view, session);
      else this.emit("browserState", { ...closedState(), ...scopeOf(view) });
      return { state: { ...closedState(), ...(session ? { viewport: session.viewport } : {}) }, text: "Browser closed." };
    }
    // The panel subscribes to an existing page; it must not launch a blank one
    // just to show that this thread has no page yet.
    if (action === "setStreaming") {
      const session = this.sessions.get(view.key);
      if (!session) return { state: closedState(), text: "Browser is closed." };
      return this.withAbort(view, session, this.perform(view, session, request, false), signal);
    }
    const { session, created } = await this.ensureSession(view, { width: request.width, height: request.height });
    return this.withAbort(view, session, this.perform(view, session, request, reveal && created, reveal), signal);
  }

  private async perform(view: View, session: Session, request: BrowserControlInput, reveal: boolean, agent = false): Promise<BrowserControlResult> {
    const action = request.action;
    let resultText = "";
    let image: BrowserImage | undefined;
    switch (action) {
      case "open":
      case "navigate": {
        const response = request.url ? await session.page.goto(normalizeBrowserUrl(request.url), { waitUntil: "domcontentloaded" }) : null;
        const status = response ? ` (HTTP ${response.status()})` : "";
        resultText = request.url ? `${action === "open" ? "Opened" : "Navigated to"} ${session.page.url()}${status}.` : "Browser is ready.";
        break;
      }
      case "snapshot": {
        const snapshot = await session.page.ariaSnapshot({ mode: "ai", boxes: true, timeout: 5_000 });
        resultText = `Page: ${await session.page.title()}\nURL: ${session.page.url()}\n\nAI accessibility snapshot (refs work with click, type and wait):\n${clip(snapshot || "(empty page)", MAX_SNAPSHOT_CHARS)}`;
        break;
      }
      case "screenshot": {
        const bytes = await session.page.screenshot({ type: "jpeg", quality: 78, timeout: 15_000 });
        if (bytes.length > MAX_IMAGE_BYTES) throw new Error("The viewport screenshot is too large. Resize the browser and retry.");
        image = { type: "image", mediaType: "image/jpeg", data: bytes.toString("base64") };
        this.emitFrame(view, session, image.data);
        resultText = `Screenshot captured from ${await session.page.title()} (${session.page.url()}). The image is attached to this tool result.`;
        break;
      }
      case "click":
        if (request.x !== undefined && request.y !== undefined) await session.page.mouse.click(request.x, request.y);
        else await this.locate(session, request).click({ timeout: ACTION_TIMEOUT_MS });
        resultText = `Clicked ${request.ref || request.selector?.trim() || `(${request.x}, ${request.y})`} on ${session.page.url()}.`;
        break;
      case "type":
        if (request.ref || request.selector?.trim()) await this.locate(session, request).fill(request.text ?? "", { timeout: ACTION_TIMEOUT_MS });
        else {
          if (request.x !== undefined && request.y !== undefined) await session.page.mouse.click(request.x, request.y);
          await session.page.keyboard.insertText(request.text ?? "");
        }
        resultText = `Entered text${request.ref || request.selector?.trim() ? ` in ${request.ref || request.selector}` : " at the focused element"} on ${session.page.url()}. The entered text is not repeated here.`;
        break;
      case "key":
        await session.page.keyboard.press(request.key ?? "");
        resultText = `Pressed ${request.key} on ${session.page.url()}.`;
        break;
      case "scroll":
        if (request.x !== undefined && request.y !== undefined) await session.page.mouse.move(request.x, request.y);
        await session.page.mouse.wheel(request.deltaX ?? 0, request.deltaY ?? 0);
        resultText = `Scrolled by ${request.deltaX ?? 0}, ${request.deltaY ?? 0} on ${session.page.url()}.`;
        break;
      case "back": {
        const response = await session.page.goBack({ waitUntil: "domcontentloaded" });
        resultText = response ? `Went back to ${session.page.url()} (HTTP ${response.status()}).` : "There is no earlier page.";
        break;
      }
      case "forward": {
        const response = await session.page.goForward({ waitUntil: "domcontentloaded" });
        resultText = response ? `Went forward to ${session.page.url()} (HTTP ${response.status()}).` : "There is no next page.";
        break;
      }
      case "reload": {
        const response = await session.page.reload({ waitUntil: "domcontentloaded" });
        resultText = `Reloaded ${session.page.url()}${response ? ` (HTTP ${response.status()})` : ""}.`;
        break;
      }
      case "wait":
        if (request.ref || request.selector?.trim()) await this.locate(session, request).waitFor({ state: "visible", timeout: request.ms ?? ACTION_TIMEOUT_MS });
        else await session.page.waitForTimeout(request.ms ?? 500);
        resultText = request.ref || request.selector?.trim() ? `${request.ref || request.selector} is visible.` : `Waited ${request.ms ?? 500} ms.`;
        break;
      case "console":
        resultText = session.logs.length ? session.logs.map((entry) => `[${entry.level}] ${entry.text}${entry.location ? `\n  at ${entry.location}` : ""}`).join("\n") : "No console messages or page errors.";
        resultText = clip(resultText);
        break;
      case "resize": {
        if (session.fixedViewport && !agent) {
          resultText = `Browser viewport is fixed at ${session.viewport.width} × ${session.viewport.height}.`;
          break;
        }
        const wasStreaming = session.streaming;
        if (wasStreaming) this.stopStream(session);
        session.viewport = { width: request.width ?? session.viewport.width, height: request.height ?? session.viewport.height };
        await session.page.setViewportSize(session.viewport);
        if (agent) session.fixedViewport = true;
        if (wasStreaming) await this.startStream(view, session);
        resultText = `Browser viewport resized to ${session.viewport.width} × ${session.viewport.height}.`;
        break;
      }
      case "setStreaming":
        if (request.stream) await this.startStream(view, session);
        else this.stopStream(session);
        resultText = request.stream ? "Live browser view started." : "Live browser view stopped.";
        break;
      default:
        throw new Error(`Unsupported browser action: ${action}`);
    }
    const state = await this.publish(view, session, reveal);
    return { state, text: resultText, ...(image ? { image } : {}) };
  }

  async closeWorkspace(root: string) {
    this.workspaceEpochs.set(root, (this.workspaceEpochs.get(root) ?? 0) + 1);
    const keys = new Set([...this.sessions.keys(), ...this.queues.keys()]);
    await Promise.all([...keys].filter((key) => key === root || key.startsWith(`${root}\u0000`)).map((key) => {
      const view = viewOf(root, key === root ? undefined : key.slice(root.length + 1));
      return this.enqueue(view, async () => {
        const session = this.sessions.get(key);
        if (session) await this.closeSession(view, session);
      });
    }));
  }

  async closeAll() {
    if (this.closing) return;
    this.closing = true;
    const sessions = [...this.sessions.entries()];
    this.sessions.clear();
    for (const [, session] of sessions) {
      session.closing = true;
      this.stopStream(session);
      this.emit("browserState", { ...closedState(), viewport: session.viewport, ...scopeOf(session.view) });
    }
    await Promise.allSettled(sessions.map(([, session]) => session.context.close()));
    if (this.browserPromise) await this.browserPromise.then((browser) => browser.close()).catch(() => {});
    this.browserPromise = null;
  }
}

/** Registered by the real bridge. Tests can use a fake manager without launching Chromium. */
export function browserExtension(browser: BrowserManager, visibleSessionId = (sessionId: string) => sessionId): Extension {
  return {
    id: "browser",
    tools: [(context) => context.delegationDepth > 0 && context.mode !== "build"
      ? undefined : browser.definition(context.workspaceRoot, visibleSessionId(context.sessionId))],
    prompt: [{
      placement: "stable",
      text: BROWSER_PROMPT,
    }],
  };
}
