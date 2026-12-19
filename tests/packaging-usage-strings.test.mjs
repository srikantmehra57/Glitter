import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/**
 * D4.19 packaging: dictation needs the microphone and speech-recognition
 * usage strings merged into the app's Info.plist. Tauri merges the
 * Info.plist beside tauri.conf.json automatically; this guards the keys so
 * a cleanup cannot silently drop the permission explanations.
 */
const plist = readFileSync(new URL("../apps/desktop/src-tauri/Info.plist", import.meta.url), "utf8");

test("the packaged app declares microphone and speech-recognition usage", () => {
  for (const key of ["NSMicrophoneUsageDescription", "NSSpeechRecognitionUsageDescription"]) {
    assert.ok(plist.includes(`<key>${key}</key>`), `${key} is declared`);
  }
  assert.match(plist, /<key>NSMicrophoneUsageDescription<\/key>\s*<string>[^<]{40,}<\/string>/, "the microphone string explains the use");
  assert.match(plist, /<key>NSSpeechRecognitionUsageDescription<\/key>\s*<string>[^<]{40,}<\/string>/, "the speech string explains the use");
});
