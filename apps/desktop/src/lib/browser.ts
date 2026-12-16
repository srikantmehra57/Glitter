import type { BrowserElementBox } from "./types";

export type BrowserViewport = { width: number; height: number };
export type BrowserRect = { left: number; top: number; width: number; height: number };
export type BrowserPoint = { x: number; y: number; scale: number };
export type BrowserOverlayRect = { left: number; top: number; width: number; height: number };

/** Map a DOM element box in browser CSS pixels to a container-relative highlight rectangle inside the letterboxed frame. */
export function browserBoxToOverlay(
  box: BrowserElementBox,
  container: Pick<BrowserRect, "width" | "height">,
  viewport: BrowserViewport,
): BrowserOverlayRect | null {
  if (!(container.width > 0 && container.height > 0 && viewport.width > 0 && viewport.height > 0)) return null;
  if (!(box.width > 0 && box.height > 0)) return null;
  const scale = Math.min(container.width / viewport.width, container.height / viewport.height);
  if (!(scale > 0 && Number.isFinite(scale))) return null;
  const x1 = Math.max(0, Math.min(viewport.width, box.x));
  const y1 = Math.max(0, Math.min(viewport.height, box.y));
  const x2 = Math.max(0, Math.min(viewport.width, box.x + box.width));
  const y2 = Math.max(0, Math.min(viewport.height, box.y + box.height));
  if (x2 <= x1 || y2 <= y1) return null;
  const frameLeft = (container.width - viewport.width * scale) / 2;
  const frameTop = (container.height - viewport.height * scale) / 2;
  return {
    left: Math.round(frameLeft + x1 * scale),
    top: Math.round(frameTop + y1 * scale),
    width: Math.max(4, Math.round((x2 - x1) * scale)),
    height: Math.max(4, Math.round((y2 - y1) * scale)),
  };
}

/** Map a pointer through an object-fit: contain frame into browser CSS pixels. */
export function browserPoint(clientX: number, clientY: number, rect: BrowserRect, viewport: BrowserViewport): BrowserPoint | null {
  if (!(rect.width > 0 && rect.height > 0 && viewport.width > 0 && viewport.height > 0)) return null;
  const scale = Math.min(rect.width / viewport.width, rect.height / viewport.height);
  if (!(scale > 0 && Number.isFinite(scale))) return null;
  const width = viewport.width * scale;
  const height = viewport.height * scale;
  const left = rect.left + (rect.width - width) / 2;
  const top = rect.top + (rect.height - height) / 2;
  const x = (clientX - left) / scale;
  const y = (clientY - top) / scale;
  if (x < 0 || y < 0 || x >= viewport.width || y >= viewport.height) return null;
  return { x: Math.min(viewport.width - 1, Math.floor(x)), y: Math.min(viewport.height - 1, Math.floor(y)), scale };
}

/** The address field accepts a host shorthand, but native IPC receives a full URL. */
export function normalizeBrowserAddress(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Enter a local server or web address.");
  const hostWithPort = /^[^/?:]+:\d+(?:[/?#]|$)/.test(trimmed);
  const candidate = !hostWithPort && /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed) ? trimmed : `http://${trimmed}`;
  const url = new URL(candidate);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Browser supports only http:// and https:// addresses.");
  if (url.username || url.password) throw new Error("Browser addresses cannot contain credentials.");
  return url.href;
}
