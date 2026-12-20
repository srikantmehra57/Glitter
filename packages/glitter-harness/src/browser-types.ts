/** Browser-safe protocol shared by the Node bridge and the desktop renderer. */
export const BROWSER_ACTIONS = ["open", "navigate", "state", "snapshot", "screenshot", "inspect", "visualBaseline", "visualDiff", "click", "type", "key", "scroll", "back", "forward", "reload", "wait", "console", "resize", "setStreaming", "close"] as const;
export type BrowserAction = (typeof BROWSER_ACTIONS)[number];
export type BrowserViewport = { width: number; height: number };
export type BrowserElementBox = { x: number; y: number; width: number; height: number };
export type BrowserConsoleError = { level: string; text: string; location?: string };
export type BrowserNetworkError = { method: string; url: string; status: number; detail: string };
export type BrowserDiffImage = { type: "image"; mediaType: "image/png"; data: string };
export type BrowserVisualRegion = { x: number; y: number; width: number; height: number; changedPixels: number };
export type BrowserVisualBaseline = {
  id: string;
  url: string;
  title: string;
  viewport: BrowserViewport;
  capturedAt: string;
  consoleErrorCount: number;
  networkErrorCount: number;
};
export type BrowserVisualDiff = {
  id: string;
  workspaceRoot: string;
  sessionId?: string;
  turnId?: string;
  url: string;
  beforeUrl: string;
  title: string;
  viewport: BrowserViewport;
  beforeViewport: BrowserViewport;
  capturedAt: string;
  beforeCapturedAt: string;
  editedFiles: string[];
  width: number;
  height: number;
  dimensionsChanged: boolean;
  totalPixels: number;
  changedPixels: number;
  diffPercent: number;
  changedRegions: BrowserVisualRegion[];
  newConsoleErrors: BrowserConsoleError[];
  newNetworkErrors: BrowserNetworkError[];
  hasRegression: boolean;
  beforeImage: BrowserImage;
  afterImage: BrowserImage;
  diffImage?: BrowserDiffImage;
};
export type BrowserElementInspection = {
  url: string;
  title: string;
  tag: string;
  selector: string;
  role?: string;
  accessibleName?: string;
  textPreview?: string;
  box: BrowserElementBox;
  styles: Record<string, string>;
  domSnippet: string;
  componentHint?: string;
  sourceHint?: string;
  consoleErrors: BrowserConsoleError[];
  networkErrors: BrowserNetworkError[];
};
export type BrowserControlInput = {
  action: BrowserAction;
  url?: string;
  selector?: string;
  ref?: string;
  text?: string;
  key?: string;
  x?: number;
  y?: number;
  deltaX?: number;
  deltaY?: number;
  ms?: number;
  width?: number;
  height?: number;
  stream?: boolean;
};
export type BrowserImage = { type: "image"; mediaType: "image/jpeg"; data: string };
export type BrowserState = {
  status: "ready" | "closed" | "error";
  url: string;
  title: string;
  viewport: BrowserViewport;
  fixedViewport?: boolean;
  error?: string;
};
export type BrowserStateEvent = BrowserState & { workspaceRoot: string; sessionId?: string; reveal?: boolean };
export type BrowserFrame = { workspaceRoot: string; sessionId?: string; mediaType: "image/jpeg"; data: string; url: string; sequence: number };
export type BrowserControlResult = { state: BrowserState; text: string; image?: BrowserImage; element?: BrowserElementInspection; visualBaseline?: BrowserVisualBaseline; visualDiff?: BrowserVisualDiff };
export type BrowserEvent = "browserState" | "browserFrame" | "browserVisualDiff";

/** A thread's page is separate from its workspace's draft page and from other threads'. */
export function browserViewKey(root: string, sessionId?: string | null): string {
  return sessionId ? `${root}\u0000${sessionId}` : root;
}

/** A point in a page's console and network error logs, so a later read returns only what came after. */
export type BrowserErrorMark = { logSeq: number; networkSeq: number };
