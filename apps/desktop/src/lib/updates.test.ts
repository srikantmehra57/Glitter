import { describe, expect, it } from "vitest";
import { describePhase, formatBytes, normalizeUpdateChannel, progressPercent } from "./updates";

describe("update channel", () => {
  it("accepts only the two published channels", () => {
    expect(normalizeUpdateChannel("beta")).toBe("beta");
    expect(normalizeUpdateChannel("stable")).toBe("stable");
    expect(normalizeUpdateChannel(undefined)).toBe("stable");
    expect(normalizeUpdateChannel("nightly")).toBe("stable");
    expect(normalizeUpdateChannel(2)).toBe("stable");
  });
});

describe("download progress", () => {
  it("reports a whole percentage and refuses a missing size", () => {
    expect(progressPercent(0, 100)).toBe(0);
    expect(progressPercent(50, 100)).toBe(50);
    expect(progressPercent(100, 100)).toBe(100);
    expect(progressPercent(-5, 100)).toBe(0);
    expect(progressPercent(250, 100)).toBe(100);
    expect(progressPercent(10, null)).toBeNull();
    expect(progressPercent(10, undefined)).toBeNull();
    expect(progressPercent(10, 0)).toBeNull();
    expect(progressPercent(10, Number.NaN)).toBeNull();
  });

  it("formats sizes without a wall of digits", () => {
    expect(formatBytes(0)).toBe("0 MB");
    expect(formatBytes(512 * 1024)).toBe("0.5 MB");
    expect(formatBytes(42 * 1024 * 1024)).toBe("42 MB");
  });
});

describe("phase copy", () => {
  it("never shows an empty line for a real phase", () => {
    expect(describePhase("downloading", { percent: 42 })).toBe("Downloading 42%…");
    expect(describePhase("downloading", { percent: null })).toBe("Downloading…");
    expect(describePhase("installing", {})).toBe("Installing…");
    expect(describePhase("ready", { version: "0.2.0" })).toContain("0.2.0");
    expect(describePhase("failed", { message: "offline" })).toBe("Update failed: offline");
    expect(describePhase("failed", {})).toBe("The update failed.");
  });
});
