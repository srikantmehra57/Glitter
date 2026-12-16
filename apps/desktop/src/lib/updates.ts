/**
 * In-app updates (D3.1). The renderer names a channel and nothing else: the
 * native side owns the feed URL, downloads the artifact and verifies its
 * signature, then reports progress here through events.
 */
import { listen } from "@tauri-apps/api/event";
import { bridge } from "./bridge";
import { isTauri } from "./format";

export const UPDATE_CHANNELS = ["stable", "beta"] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

export const UPDATE_CHANNEL_LABELS: Record<UpdateChannel, string> = {
  stable: "Stable",
  beta: "Beta",
};

/** One release a feed announced. */
export type UpdateInfo = {
  version: string;
  currentVersion: string;
  notes?: string | null;
  date?: string | null;
};

export type UpdateCheck = { available: boolean; update?: UpdateInfo };

/** What the native side reports while it downloads and installs. */
export type UpdatePhase = "downloading" | "installing" | "ready" | "failed";

export type UpdateStateEvent = { phase: UpdatePhase; version?: string; message?: string };
export type UpdateProgressEvent = { downloaded: number; total?: number | null };

/** Stable unless the stored value is exactly `beta`. */
export function normalizeUpdateChannel(value: unknown): UpdateChannel {
  return value === "beta" ? "beta" : "stable";
}

/** Download progress as a whole percentage, or null when the size is unknown. */
export function progressPercent(downloaded: number, total?: number | null): number | null {
  if (!total || total <= 0 || !Number.isFinite(total)) return null;
  const ratio = Math.max(0, Math.min(1, downloaded / total));
  return Math.round(ratio * 100);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

/** True when this build can check at all; the preview and browser mock cannot. */
export function updatesSupported(): boolean {
  return isTauri();
}

/** Ask the feed for the newest release. Throws a plain message the caller shows. */
export async function checkForUpdate(channel: UpdateChannel): Promise<UpdateCheck> {
  if (!isTauri()) throw new Error("Updates need the desktop app.");
  return bridge<UpdateCheck>("checkForUpdate", { channel }, { timeoutMs: 30_000 });
}

/** Start the background download-and-install; progress arrives as events. */
export async function installUpdate(channel: UpdateChannel): Promise<void> {
  if (!isTauri()) throw new Error("Updates need the desktop app.");
  await bridge<{ started: boolean }>("installUpdate", { channel }, { timeoutMs: 15_000 });
}

/** Replace this process with the installed build. Only called after "ready". */
export async function relaunchApp(): Promise<void> {
  if (!isTauri()) throw new Error("Updates need the desktop app.");
  await bridge<unknown>("relaunchApp", {});
}

/** Subscribe to download progress and lifecycle changes; resolves to an unsubscribe. */
export async function listenToUpdates(handlers: {
  onProgress?: (event: UpdateProgressEvent) => void;
  onState?: (event: UpdateStateEvent) => void;
}): Promise<() => void> {
  if (!isTauri()) return () => {};
  const off = await Promise.all([
    handlers.onProgress
      ? listen<UpdateProgressEvent>("update:progress", (event) => handlers.onProgress?.(event.payload))
      : Promise.resolve<() => void>(() => {}),
    handlers.onState
      ? listen<UpdateStateEvent>("update:state", (event) => handlers.onState?.(event.payload))
      : Promise.resolve<() => void>(() => {}),
  ]);
  return () => { for (const stop of off) stop(); };
}

/** One sentence for a lifecycle phase, or "" when there is nothing to say. */
export function describePhase(phase: UpdatePhase, details: { version?: string; percent?: number | null; message?: string }): string {
  switch (phase) {
    case "downloading":
      return details.percent != null ? `Downloading ${details.percent}%…` : "Downloading…";
    case "installing":
      return "Installing…";
    case "ready":
      return details.version ? `Glitter ${details.version} is ready. Restart to finish.` : "The update is ready. Restart to finish.";
    case "failed":
      return details.message ? `Update failed: ${details.message}` : "The update failed.";
    default:
      return "";
  }
}
