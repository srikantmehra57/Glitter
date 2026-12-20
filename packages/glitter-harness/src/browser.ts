import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { chromium, type Browser, type BrowserContext, type ElementHandle, type Page } from "playwright-core";
import { filterChildEnv } from "./isolation.js";
import type { Subject } from "./harness/permission/grants.js";
import type { Extension } from "./harness/registry.js";
import type { ToolDefinition, ToolProduced } from "./harness/tools.js";
import type {
  BrowserConsoleError,
  BrowserErrorMark,
  BrowserControlInput,
  BrowserControlResult,
  BrowserElementInspection,
  BrowserEvent,
  BrowserFrame,
  BrowserImage,
  BrowserNetworkError,
  BrowserState,
  BrowserStateEvent,
  BrowserViewport,
  BrowserVisualBaseline,
  BrowserVisualDiff,
} from "./browser-types.js";
import {
  SENSITIVE_FIELD_PATTERN,
  computeInspectCrop,
  formatElementInspectionText,
  maskSensitiveText,
  sanitizeElementInspection,
  sanitizeNetworkUrl,
} from "./browser-inspect.js";
import {
  MAX_VISUAL_EDGE,
  MAX_VISUAL_IMAGE_BYTES,
  formatPostEditBrowserErrors,
  formatVisualDiffText,
  isUiFilePath,
} from "./browser-visual-format.js";
import { comparePngBuffers } from "./browser-visual.js";
import { BROWSER_PROMPT, BROWSER_TOOL_SCHEMA, browserControlSubject, browserExtensionHooks, browserOrigin, browserResultProduced, browserViewKey, normalizeBrowserUrl, parseBrowserControl } from "./browser-tool.js";
export { BROWSER_ACTIONS } from "./browser-types.js";
export type {
  BrowserAction,
  BrowserConsoleError,
  BrowserControlInput,
  BrowserControlResult,
  BrowserDiffImage,
  BrowserElementBox,
  BrowserElementInspection,
  BrowserEvent,
  BrowserFrame,
  BrowserImage,
  BrowserNetworkError,
  BrowserState,
  BrowserStateEvent,
  BrowserViewport,
  BrowserVisualBaseline,
  BrowserVisualDiff,
  BrowserVisualRegion,
} from "./browser-types.js";
export {
  computeInspectCrop,
  elementDisplayLabel,
  formatElementInspectionText,
  isSensitiveFieldMeta,
  maskSensitiveText,
  sanitizeDomSnippet,
  sanitizeElementInspection,
  sanitizeNetworkUrl,
} from "./browser-inspect.js";
export {
  MAX_VISUAL_EDGE,
  MAX_VISUAL_IMAGE_BYTES,
  formatPostEditBrowserErrors,
  formatVisualDiffPrompt,
  formatVisualDiffText,
  isUiFilePath,
  visualDiffHeadline,
} from "./browser-visual-format.js";
export { comparePngBuffers, decodePng, encodePng } from "./browser-visual.js";
export { browserViewKey, normalizeBrowserUrl, parseBrowserControl } from "./browser-tool.js";

/** One browser page per workspace, or per thread when a session is named. */
type Emit = (event: BrowserEvent, payload: BrowserStateEvent | BrowserFrame | BrowserVisualDiff) => void;
type ConsoleEntry = { seq: number; level: string; text: string; location?: string };
type NetworkErrorEntry = BrowserNetworkError & { seq: number };
type StoredVisualBaseline = {
  id: string;
  url: string;
  title: string;
  viewport: BrowserViewport;
  capturedAt: string;
  png: Buffer;
  image: BrowserImage;
  logSeq: number;
  networkErrorSeq: number;
};
type TurnVisualState = {
  turnId: string;
  baseline: StoredVisualBaseline | null;
  editedFiles: Set<string>;
  reportedLogSeq: number;
  reportedNetworkSeq: number;
  /** Where this turn's errors start, for the Done contract's browser gate. */
  startLogSeq: number;
  startNetworkSeq: number;
};
type View = { root: string; sessionId?: string; key: string };
type Session = {
  context: BrowserContext;
  page: Page;
  view: View;
  viewport: BrowserViewport;
  fixedViewport?: boolean;
  logs: ConsoleEntry[];
  logSeq: number;
  networkErrors: NetworkErrorEntry[];
  networkErrorSeq: number;
  visualBaseline?: StoredVisualBaseline;
  turnVisual?: TurnVisualState;
  lastVisualDiff?: BrowserVisualDiff;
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
const MAX_NETWORK_ERRORS = 40;
const MAX_SNAPSHOT_CHARS = 24_000;
const MAX_RESULT_CHARS = 24_000;
const NAV_TIMEOUT_MS = 20_000;
const ACTION_TIMEOUT_MS = 10_000;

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
      const session: Session = { context, page, view, viewport: size, logs: [], logSeq: 0, networkErrors: [], networkErrorSeq: 0, streaming: false, stateSeq: 0, frameSeq: 0, closing: false };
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
    page.on("requestfailed", (req) => {
      this.networkError(session, {
        method: req.method(),
        url: sanitizeNetworkUrl(req.url()),
        status: 0,
        detail: req.failure()?.errorText || "Request failed",
      });
    });
    page.on("response", (response) => {
      if (response.status() < 400) return;
      this.networkError(session, {
        method: response.request().method(),
        url: sanitizeNetworkUrl(response.url()),
        status: response.status(),
        detail: response.statusText() || `HTTP ${response.status()}`,
      });
    });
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

  private log(session: Session, entry: Omit<ConsoleEntry, "seq">) {
    const seq = ++session.logSeq;
    session.logs.push({ ...entry, seq, text: entry.text.slice(0, 2_000) });
    if (session.logs.length > MAX_LOGS) session.logs.splice(0, session.logs.length - MAX_LOGS);
  }

  private networkError(session: Session, entry: BrowserNetworkError) {
    const seq = ++session.networkErrorSeq;
    session.networkErrors.push({ ...entry, seq });
    if (session.networkErrors.length > MAX_NETWORK_ERRORS) {
      session.networkErrors.splice(0, session.networkErrors.length - MAX_NETWORK_ERRORS);
    }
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

  private async inspectElement(session: Session, request: BrowserControlInput): Promise<Omit<BrowserElementInspection, "consoleErrors" | "networkErrors"> | null> {
    const rawHandle = request.x !== undefined && request.y !== undefined
      ? await session.page.evaluateHandle(({ x, y }) => {
        let el: Element | null = document.elementFromPoint(x, y);
        while (el && el.shadowRoot) {
          const deeper = el.shadowRoot.elementFromPoint(x, y);
          if (!deeper || deeper === el) break;
          el = deeper;
        }
        return el;
      }, { x: request.x, y: request.y })
      : await this.locate(session, request).elementHandle({ timeout: ACTION_TIMEOUT_MS });
    const handle = (rawHandle?.asElement() ?? null) as ElementHandle<Element> | null;
    if (!handle) {
      if (rawHandle) await rawHandle.dispose().catch(() => {});
      return null;
    }
    try {
      return await handle.evaluate((target: Element, sensitivePatternSrc: string): Omit<BrowserElementInspection, "consoleErrors" | "networkErrors"> => {
        const sensitiveRe = new RegExp(sensitivePatternSrc, "i");
        const esc = (value: string) => typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(value)
          : value.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
        const isSensitiveEl = (el: Element): boolean => {
          if (el.hasAttribute("data-sensitive") || el.hasAttribute("data-mask") || el.hasAttribute("data-private")) return true;
          const tag = el.tagName.toLowerCase();
          if (tag === "input" && (el.getAttribute("type") || "").toLowerCase() === "password") return true;
          for (const attr of ["name", "id", "autocomplete", "aria-label", "placeholder"]) {
            const val = el.getAttribute(attr);
            if (val && sensitiveRe.test(val)) return true;
          }
          return false;
        };
        const uniqueCount = (sel: string): number => {
          try { return document.querySelectorAll(sel).length; } catch { return 0; }
        };
        const buildSelector = (el: Element): string => {
          const testId = el.getAttribute("data-testid") || el.getAttribute("data-test-id");
          if (testId) {
            const sel = `[data-testid="${testId.replace(/"/g, '\\"')}"]`;
            if (uniqueCount(sel) === 1) return sel;
          }
          if (el.id && uniqueCount(`#${esc(el.id)}`) === 1) return `#${esc(el.id)}`;
          const parts: string[] = [];
          let cur: Element | null = el;
          for (let depth = 0; cur && cur.nodeType === 1 && depth < 4; depth += 1) {
            const tag = cur.tagName.toLowerCase();
            if (tag === "body" || tag === "html") {
              parts.unshift(tag);
              break;
            }
            if (cur.id && uniqueCount(`#${esc(cur.id)}`) === 1) {
              parts.unshift(`#${esc(cur.id)}`);
              break;
            }
            let seg = tag;
            const classes = [...cur.classList]
              .filter((cls) => cls && cls.length <= 32 && !/^(hover|focus|active|ng-|jsx-|css-|sc-)/.test(cls))
              .slice(0, 2);
            if (classes.length) seg += `.${classes.map(esc).join(".")}`;
            const parent: HTMLElement | null = cur.parentElement;
            if (parent) {
              const sameTag = [...parent.children].filter((child) => child.tagName === cur!.tagName);
              if (sameTag.length > 1) seg += `:nth-of-type(${sameTag.indexOf(cur) + 1})`;
            }
            parts.unshift(seg);
            const joined = parts.join(" > ");
            if (uniqueCount(joined) === 1) return joined;
            cur = parent;
          }
          return parts.join(" > ") || el.tagName.toLowerCase();
        };

        const styleProps = [
          "display", "position", "boxSizing", "width", "height", "margin", "padding",
          "gap", "flexDirection", "alignItems", "justifyContent", "gridTemplateColumns",
          "color", "backgroundColor", "fontFamily", "fontSize", "fontWeight", "lineHeight",
          "borderRadius", "border", "opacity", "zIndex", "overflow",
        ] as const;
        const noiseDefaults = new Set(["none", "normal", "auto", "0px", "rgba(0, 0, 0, 0)", "static", "visible", "content-box", "row", "stretch", "1"]);
        const computed = window.getComputedStyle(target);
        const styles: Record<string, string> = {};
        for (const prop of styleProps) {
          const val = computed[prop];
          if (typeof val !== "string" || !val || noiseDefaults.has(val)) continue;
          if (prop === "border" && val.startsWith("0px ")) continue;
          const kebab = prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
          styles[kebab] = val;
        }

        const skipTags = new Set(["script", "style", "noscript", "template"]);
        const nodeCounter = { count: 0 };
        const serializeNode = (node: Node, depth: number): string => {
          if (nodeCounter.count >= 24) return "";
          if (node.nodeType === 3) return (node.textContent || "").replace(/\s+/g, " ");
          if (node.nodeType !== 1) return "";
          const el = node as Element;
          const tag = el.tagName.toLowerCase();
          if (skipTags.has(tag)) return "";
          nodeCounter.count += 1;
          const sensitive = isSensitiveEl(el);
          const attrs: string[] = [];
          for (const attr of [...el.attributes]) {
            const name = attr.name.toLowerCase();
            if (name.startsWith("on") || name.startsWith("data-glitter-")) continue;
            const val = (name === "value" && sensitive) ? "[masked]" : attr.value;
            attrs.push(val === "" ? attr.name : `${attr.name}="${val.replace(/"/g, "&quot;").slice(0, 120)}"`);
          }
          if (tag === "input" && sensitive && !el.hasAttribute("value") && (el as HTMLInputElement).value) {
            attrs.push('value="[masked]"');
          }
          const open = `<${tag}${attrs.length ? ` ${attrs.join(" ")}` : ""}>`;
          if (["input", "img", "br", "hr", "meta", "link"].includes(tag)) return open;
          if (sensitive && tag === "textarea") return `${open}${(el as HTMLTextAreaElement).value ? "[masked]" : ""}</${tag}>`;
          if (depth >= 4) return `${open}…</${tag}>`;
          const children = [...el.childNodes].map((child) => serializeNode(child, depth + 1)).filter(Boolean).join("");
          return `${open}${children}</${tag}>`;
        };

        const findComponent = (el: Element): { componentHint?: string; sourceHint?: string } => {
          const names: string[] = [];
          let sourceHint: string | undefined;
          const fiberKey = Object.keys(el).find((k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
          if (fiberKey) {
            let fiber = (el as unknown as Record<string, unknown>)[fiberKey] as {
              type?: unknown;
              _debugSource?: { fileName?: string; lineNumber?: number };
              return?: unknown;
            } | null | undefined;
            for (let step = 0; fiber && step < 15 && names.length < 3; step += 1) {
              const type = fiber.type as { displayName?: string; name?: string; render?: { displayName?: string; name?: string } } | string | undefined;
              if (typeof type !== "string" && type) {
                const name = type.displayName || type.name || type.render?.displayName || type.render?.name;
                if (name && !/^(Fragment|Suspense|StrictMode|Provider|Consumer)$/.test(name) && !names.includes(name)) {
                  names.unshift(name);
                }
              }
              if (!sourceHint && fiber._debugSource?.fileName) {
                sourceHint = fiber._debugSource.lineNumber
                  ? `${fiber._debugSource.fileName}:${fiber._debugSource.lineNumber}`
                  : fiber._debugSource.fileName;
              }
              fiber = fiber.return as typeof fiber;
            }
          }
          const vueKey = Object.keys(el).find((k) => k === "__vueParentComponent");
          if (!names.length && vueKey) {
            const comp = (el as unknown as Record<string, unknown>)[vueKey] as { type?: { name?: string; __name?: string; __file?: string } } | undefined;
            const vName = comp?.type?.name || comp?.type?.__name;
            if (vName) names.push(vName);
            if (!sourceHint && comp?.type?.__file) sourceHint = comp.type.__file;
          }
          const dataComponent = el.getAttribute("data-component");
          if (!names.length && dataComponent) names.push(dataComponent);
          const dataSource = el.getAttribute("data-source");
          if (!sourceHint && dataSource) sourceHint = dataSource;
          return {
            ...(names.length ? { componentHint: names.join(" > ") } : {}),
            ...(sourceHint ? { sourceHint } : {}),
          };
        };

        const rect = target.getBoundingClientRect();
        const targetSensitive = isSensitiveEl(target);
        const rawText = targetSensitive
          ? ((target as HTMLInputElement).value ? "[masked]" : "")
          : (target.textContent || "").replace(/\s+/g, " ").trim();
        const accessibleName = target.getAttribute("aria-label")
          || target.getAttribute("alt")
          || target.getAttribute("title")
          || undefined;
        const role = target.getAttribute("role") || undefined;
        const { componentHint, sourceHint } = findComponent(target);
        return {
          url: window.location.href,
          title: document.title,
          tag: target.tagName.toLowerCase(),
          selector: buildSelector(target),
          ...(role ? { role } : {}),
          ...(accessibleName ? { accessibleName } : {}),
          ...(rawText ? { textPreview: rawText } : {}),
          box: {
            x: Math.round(rect.left),
            y: Math.round(rect.top),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          },
          styles,
          domSnippet: serializeNode(target, 0),
          ...(componentHint ? { componentHint } : {}),
          ...(sourceHint ? { sourceHint } : {}),
        };
      }, SENSITIVE_FIELD_PATTERN.source);
    } finally {
      await handle.dispose().catch(() => {});
    }
  }

  private toPublicBaseline(session: Session, baseline: StoredVisualBaseline): BrowserVisualBaseline {
    return {
      id: baseline.id,
      url: baseline.url,
      title: baseline.title,
      viewport: { ...baseline.viewport },
      capturedAt: baseline.capturedAt,
      consoleErrorCount: session.logs.filter((entry) => entry.level === "error" || entry.level === "pageerror").length,
      networkErrorCount: session.networkErrors.length,
    };
  }

  private async captureVisualImages(session: Session): Promise<{ png: Buffer; image: BrowserImage; url: string; title: string; viewport: BrowserViewport }> {
    const viewport = { ...session.viewport };
    if (viewport.width > MAX_VISUAL_EDGE || viewport.height > MAX_VISUAL_EDGE) {
      throw new Error(`Viewport ${viewport.width}×${viewport.height} exceeds the ${MAX_VISUAL_EDGE}px visual diff limit.`);
    }
    const png = await session.page.screenshot({ type: "png", timeout: 4_000 });
    const jpeg = await session.page.screenshot({ type: "jpeg", quality: 76, timeout: 4_000 });
    if (jpeg.length > MAX_VISUAL_IMAGE_BYTES) {
      throw new Error("Viewport screenshot exceeds the 10 MB visual diff limit. Resize the browser and retry.");
    }
    const title = maskSensitiveText((await session.page.title().catch(() => "")).replace(/\s+/g, " ").trim()).slice(0, 160);
    const url = sanitizeNetworkUrl(session.page.url());
    return {
      png,
      image: { type: "image", mediaType: "image/jpeg", data: jpeg.toString("base64") },
      url,
      title,
      viewport,
    };
  }

  private async captureStoredBaseline(session: Session): Promise<StoredVisualBaseline> {
    const logSeq = session.logSeq;
    const networkErrorSeq = session.networkErrorSeq;
    const captured = await this.captureVisualImages(session);
    return {
      id: randomUUID(),
      url: captured.url,
      title: captured.title,
      viewport: captured.viewport,
      capturedAt: new Date().toISOString(),
      png: captured.png,
      image: captured.image,
      logSeq,
      networkErrorSeq,
    };
  }

  private collectErrorsSince(
    session: Session,
    sinceLogSeq: number,
    sinceNetworkSeq: number,
  ): { consoleErrors: BrowserConsoleError[]; networkErrors: BrowserNetworkError[] } {
    const consoleErrors: BrowserConsoleError[] = session.logs
      .filter((entry) => entry.seq > sinceLogSeq && (entry.level === "error" || entry.level === "pageerror"))
      .slice(-10)
      .map((entry) => ({
        level: String(entry.level || "error").slice(0, 24),
        text: maskSensitiveText(entry.text.replace(/\s+/g, " ").trim()).slice(0, 240),
        ...(entry.location ? { location: sanitizeNetworkUrl(entry.location) } : {}),
      }));
    const networkErrors: BrowserNetworkError[] = session.networkErrors
      .filter((entry) => entry.seq > sinceNetworkSeq)
      .slice(-10)
      .map((entry) => ({
        method: String(entry.method || "GET").slice(0, 16),
        url: sanitizeNetworkUrl(entry.url),
        status: Number.isFinite(entry.status) ? Math.max(0, Math.floor(entry.status)) : 0,
        detail: maskSensitiveText(entry.detail.replace(/\s+/g, " ").trim()).slice(0, 160),
      }));
    return { consoleErrors, networkErrors };
  }

  private async computeAndEmitVisualDiff(
    view: View,
    session: Session,
    baseline: StoredVisualBaseline,
    options: { turnId?: string; editedFiles?: string[]; allowReloadFallback?: boolean } = {},
  ): Promise<BrowserVisualDiff> {
    let after = await this.captureVisualImages(session);
    let diff = comparePngBuffers(baseline.png, after.png);
    let errors = this.collectErrorsSince(session, baseline.logSeq, baseline.networkErrorSeq);

    if (
      options.allowReloadFallback
      && diff.changedPixels === 0
      && !diff.dimensionsChanged
      && errors.consoleErrors.length === 0
      && errors.networkErrors.length === 0
      && /^https?:\/\//i.test(session.page.url())
    ) {
      await session.page.reload({ waitUntil: "domcontentloaded", timeout: 6_000 }).catch(() => {});
      await session.page.waitForTimeout(250).catch(() => {});
      if (!session.closing && !session.page.isClosed()) {
        after = await this.captureVisualImages(session);
        diff = comparePngBuffers(baseline.png, after.png);
        errors = this.collectErrorsSince(session, baseline.logSeq, baseline.networkErrorSeq);
      }
    }

    const hasRegression = errors.consoleErrors.length > 0
      || errors.networkErrors.length > 0
      || diff.dimensionsChanged
      || diff.diffPercent >= 0.5;

    const visualDiff: BrowserVisualDiff = {
      id: randomUUID(),
      ...scopeOf(view),
      ...(options.turnId ? { turnId: options.turnId } : {}),
      url: after.url,
      beforeUrl: baseline.url,
      title: after.title,
      viewport: after.viewport,
      beforeViewport: { ...baseline.viewport },
      capturedAt: new Date().toISOString(),
      beforeCapturedAt: baseline.capturedAt,
      editedFiles: [...(options.editedFiles ?? [])],
      width: diff.width,
      height: diff.height,
      dimensionsChanged: diff.dimensionsChanged,
      totalPixels: diff.totalPixels,
      changedPixels: diff.changedPixels,
      diffPercent: diff.diffPercent,
      changedRegions: diff.changedRegions,
      newConsoleErrors: errors.consoleErrors,
      newNetworkErrors: errors.networkErrors,
      hasRegression,
      beforeImage: baseline.image,
      afterImage: after.image,
      ...(diff.diffPng ? { diffImage: { type: "image", mediaType: "image/png", data: diff.diffPng.toString("base64") } } : {}),
    };

    session.lastVisualDiff = visualDiff;
    this.emit("browserVisualDiff", visualDiff);
    return visualDiff;
  }

  onTurnStart(root: string, sessionId: string | undefined, turnId: string): void {
    const key = browserViewKey(root, sessionId);
    const session = this.sessions.get(key);
    if (!session || this.closing || session.closing || session.page.isClosed()) return;
    if (!/^https?:\/\//i.test(session.page.url())) {
      session.turnVisual = undefined;
      return;
    }
    const tracker: TurnVisualState = {
      turnId,
      baseline: null,
      editedFiles: new Set(),
      reportedLogSeq: session.logSeq,
      reportedNetworkSeq: session.networkErrorSeq,
      startLogSeq: session.logSeq,
      startNetworkSeq: session.networkErrorSeq,
    };
    session.turnVisual = tracker;
    void this.enqueue(session.view, async () => {
      if (this.closing || session.closing || session.page.isClosed() || session.turnVisual !== tracker) return;
      const baseline = await this.captureStoredBaseline(session);
      if (session.turnVisual === tracker) {
        tracker.baseline = baseline;
        tracker.reportedLogSeq = baseline.logSeq;
        tracker.reportedNetworkSeq = baseline.networkErrorSeq;
        session.visualBaseline = baseline;
      }
    }).catch(() => {});
  }

  recordUiEdit(root: string, sessionId: string | undefined, turnId: string, path: string): void {
    const session = this.sessions.get(browserViewKey(root, sessionId));
    if (!session || session.closing || !session.turnVisual || session.turnVisual.turnId !== turnId) return;
    if (isUiFilePath(path)) session.turnVisual.editedFiles.add(path);
  }

  onTurnComplete(root: string, sessionId: string | undefined, turnId: string): void {
    const session = this.sessions.get(browserViewKey(root, sessionId));
    const tracker = session?.turnVisual;
    if (!session || !tracker || tracker.turnId !== turnId) return;
    if (tracker.editedFiles.size === 0) {
      session.turnVisual = undefined;
      return;
    }
    const editedFiles = [...tracker.editedFiles];
    void this.enqueue(session.view, async () => {
      try {
        if (this.closing || session.closing || session.page.isClosed() || session.turnVisual !== tracker) return;
        const baseline = tracker.baseline ?? session.visualBaseline;
        if (!baseline) return;
        await session.page.waitForTimeout(350).catch(() => {});
        if (this.closing || session.closing || session.page.isClosed() || session.turnVisual !== tracker) return;
        await this.computeAndEmitVisualDiff(session.view, session, baseline, {
          turnId,
          editedFiles,
          allowReloadFallback: true,
        });
      } finally {
        if (session.turnVisual === tracker) session.turnVisual = undefined;
      }
    }).catch(() => {});
  }

  /**
   * Console and network errors this thread's page logged since its turn began,
   * or since `since`, for the Done contract's browser gate (Differentiation
   * 4.2). Undefined when the page was not being watched for this turn.
   */
  turnErrors(root: string, sessionId: string | undefined, turnId: string, since?: BrowserErrorMark): { consoleErrors: BrowserConsoleError[]; networkErrors: BrowserNetworkError[]; mark: BrowserErrorMark } | undefined {
    const session = this.sessions.get(browserViewKey(root, sessionId));
    const tracker = session?.turnVisual;
    if (!session || session.closing || !tracker || tracker.turnId !== turnId) return undefined;
    const { consoleErrors, networkErrors } = this.collectErrorsSince(session, since?.logSeq ?? tracker.startLogSeq, since?.networkSeq ?? tracker.startNetworkSeq);
    return { consoleErrors, networkErrors, mark: { logSeq: session.logSeq, networkSeq: session.networkErrorSeq } };
  }

  postEditFeedback(root: string, sessionId: string | undefined, turnId: string, path: string): string {
    if (!isUiFilePath(path)) return "";
    const session = this.sessions.get(browserViewKey(root, sessionId));
    const tracker = session?.turnVisual;
    if (!session || session.closing || !tracker || tracker.turnId !== turnId) return "";
    const { consoleErrors, networkErrors } = this.collectErrorsSince(
      session,
      tracker.reportedLogSeq,
      tracker.reportedNetworkSeq,
    );
    tracker.reportedLogSeq = session.logSeq;
    tracker.reportedNetworkSeq = session.networkErrorSeq;
    return formatPostEditBrowserErrors(session.page.url(), consoleErrors, networkErrors);
  }

  private async perform(view: View, session: Session, request: BrowserControlInput, reveal: boolean, agent = false): Promise<BrowserControlResult> {
    const action = request.action;
    let resultText = "";
    let image: BrowserImage | undefined;
    let element: BrowserElementInspection | undefined;
    let visualBaseline: BrowserVisualBaseline | undefined;
    let visualDiff: BrowserVisualDiff | undefined;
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
      case "inspect": {
        const raw = await this.inspectElement(session, request);
        if (!raw) throw new Error("No element was found at that location on the page.");
        const consoleErrors = session.logs.filter((entry) => entry.level === "error" || entry.level === "pageerror");
        element = sanitizeElementInspection({
          ...raw,
          consoleErrors,
          networkErrors: session.networkErrors,
        });
        const crop = computeInspectCrop(element.box, session.viewport);
        if (element.box.width > 0 && element.box.height > 0) {
          await session.page.evaluate(({ box, label }) => {
            document.querySelectorAll("[data-glitter-inspect-overlay]").forEach((node) => node.remove());
            const overlay = document.createElement("div");
            overlay.setAttribute("data-glitter-inspect-overlay", "1");
            Object.assign(overlay.style, {
              position: "fixed",
              left: `${box.x}px`,
              top: `${box.y}px`,
              width: `${box.width}px`,
              height: `${box.height}px`,
              border: "2px solid #2563eb",
              borderRadius: "4px",
              background: "rgba(37, 99, 235, 0.12)",
              pointerEvents: "none",
              zIndex: "2147483647",
              boxSizing: "border-box",
            });
            const badge = document.createElement("div");
            badge.textContent = label;
            Object.assign(badge.style, {
              position: "absolute",
              left: "0",
              top: box.y >= 22 ? "-20px" : "2px",
              padding: "1px 6px",
              borderRadius: "4px",
              background: "#2563eb",
              color: "#ffffff",
              font: "600 11px/16px ui-monospace, SFMono-Regular, monospace",
              whiteSpace: "nowrap",
              pointerEvents: "none",
            });
            overlay.appendChild(badge);
            (document.body ?? document.documentElement)?.appendChild(overlay);
          }, { box: element.box, label: element.selector.slice(0, 40) }).catch(() => {});
        }
        try {
          const bytes = await session.page.screenshot({
            type: "jpeg",
            quality: 82,
            ...(crop ? { clip: crop } : {}),
            timeout: 10_000,
          });
          if (bytes.length <= MAX_IMAGE_BYTES) {
            image = { type: "image", mediaType: "image/jpeg", data: bytes.toString("base64") };
          }
        } finally {
          await session.page.evaluate(() => {
            document.querySelectorAll("[data-glitter-inspect-overlay]").forEach((node) => node.remove());
          }).catch(() => {});
        }
        resultText = formatElementInspectionText(element);
        break;
      }
      case "visualBaseline": {
        const baseline = await this.captureStoredBaseline(session);
        session.visualBaseline = baseline;
        if (session.turnVisual) {
          session.turnVisual.baseline = baseline;
          session.turnVisual.reportedLogSeq = baseline.logSeq;
          session.turnVisual.reportedNetworkSeq = baseline.networkErrorSeq;
        }
        visualBaseline = this.toPublicBaseline(session, baseline);
        resultText = `Visual baseline captured for ${visualBaseline.url} (${visualBaseline.viewport.width}×${visualBaseline.viewport.height}).`;
        break;
      }
      case "visualDiff": {
        const baseline = session.turnVisual?.baseline ?? session.visualBaseline;
        if (!baseline) {
          const captured = await this.captureStoredBaseline(session);
          session.visualBaseline = captured;
          visualBaseline = this.toPublicBaseline(session, captured);
          resultText = `Visual baseline captured for ${visualBaseline.url} (${visualBaseline.viewport.width}×${visualBaseline.viewport.height}). Make UI edits and run visualDiff again to compare.`;
          break;
        }
        visualDiff = await this.computeAndEmitVisualDiff(view, session, baseline, {
          ...(session.turnVisual ? {
            turnId: session.turnVisual.turnId,
            editedFiles: [...session.turnVisual.editedFiles],
          } : {}),
        });
        resultText = formatVisualDiffText(visualDiff);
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
    return {
      state,
      text: resultText,
      ...(image ? { image } : {}),
      ...(element ? { element } : {}),
      ...(visualBaseline ? { visualBaseline } : {}),
      ...(visualDiff ? { visualDiff } : {}),
    };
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
    hooks: browserExtensionHooks(() => browser, visibleSessionId),
    prompt: [{
      placement: "stable",
      text: BROWSER_PROMPT,
    }],
  };
}
