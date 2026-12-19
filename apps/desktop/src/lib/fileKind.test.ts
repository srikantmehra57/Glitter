import { describe, expect, it } from "vitest";
import { fileKind } from "./fileKind";

describe("fileKind", () => {
  it.each([
    ["src/App.tsx", "code"],
    ["apps/desktop/src-tauri/src/lib.rs", "code"],
    ["index.html", "markup"],
    ["src/styles.css", "style"],
    ["data/rows.json", "data"],
    ["config.yaml", "data"],
    ["Cargo.toml", "config"],
    ["package.json", "config"],
    ["docs/DESIGN.md", "doc"],
    ["README", "doc"],
    ["LICENSE.txt", "doc"],
    ["notes.txt", "text"],
    ["icon.svg", "image"],
    ["clip.mov", "video"],
    ["chime.wav", "audio"],
    ["build.tar.gz", "archive"],
    ["scripts/release.sh", "shell"],
    ["Makefile", "shell"],
    ["package-lock.json", "lock"],
    ["Cargo.lock", "lock"],
    [".env.local", "key"],
    ["cert.pem", "key"],
    ["report.csv", "sheet"],
    ["src/lib/store.test.ts", "test"],
    ["e2e/app.spec.tsx", "test"],
    ["Dockerfile", "config"],
    ["no-extension", "text"],
    ["C:\\work\\main.py", "code"],
  ])("%s → %s", (path, kind) => {
    expect(fileKind(path)).toBe(kind);
  });
});
