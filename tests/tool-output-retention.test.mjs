import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

/**
 * D5.1: spilled tool output must stay bounded. Every oversized result writes
 * a new artifact file, so retention pruning has to fail the test when the
 * directory grows past its caps — not merely measure it.
 */
const directory = await mkdtemp(join(tmpdir(), "glitter-artifact-retention-"));
test.after(async () => { await rm(directory, { recursive: true, force: true }); });

const output = join(directory, "tools.mjs");
await build({
  entryPoints: [resolve("packages/glitter-harness/src/harness/tools.ts")],
  bundle: true, platform: "node", format: "esm", outfile: output, logLevel: "silent",
});
const { runTool, ARTIFACT_MAX_FILES, ARTIFACT_MAX_BYTES } = await import(pathToFileURL(output).href);

async function artifactStats(root) {
  const dir = join(root, ".glitter", "tool-output");
  const names = (await readdir(dir)).filter((name) => name !== ".gitignore");
  let bytes = 0;
  for (const name of names) bytes += (await stat(join(dir, name))).size;
  return { files: names.length, bytes };
}

test("D5.1: repeated spills keep the artifact directory inside its caps", { timeout: 120000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "glitter-retention-ws-"));
  try {
    // Each spill writes a distinct artifact (~60 KB of bash stdout).
    for (let index = 0; index < 12; index += 1) {
      const result = await runTool(root, "bash", { command: `printf 'marker-${index}\\n'; head -c 60000 /dev/zero | tr '\\0' 'x'` }, undefined, { canRead: true });
      assert.match(result.output, /Tool output externalized/, `spill ${index} externalized`);
    }
    const afterTwelve = await artifactStats(root);
    assert.ok(afterTwelve.files <= ARTIFACT_MAX_FILES, `count ${afterTwelve.files} within cap`);
    assert.ok(afterTwelve.bytes <= ARTIFACT_MAX_BYTES, `bytes ${afterTwelve.bytes} within cap`);

    // March past the file cap with many small spills (each still externalizes
    // via a large listing): the directory must stop growing at the cap.
    for (let index = 0; index < ARTIFACT_MAX_FILES + 40; index += 1) {
      const result = await runTool(root, "bash", { command: `printf 'small-${index}\\n'; head -c 30000 /dev/zero | tr '\\0' 'y'` }, undefined, { canRead: true });
      assert.match(result.output, /Tool output externalized/, `small spill ${index} externalized`);
    }
    const bounded = await artifactStats(root);
    assert.ok(bounded.files <= ARTIFACT_MAX_FILES, `files ${bounded.files} <= ${ARTIFACT_MAX_FILES} after ${ARTIFACT_MAX_FILES + 52} spills`);
    assert.ok(bounded.bytes <= ARTIFACT_MAX_BYTES, `bytes ${bounded.bytes} <= ${ARTIFACT_MAX_BYTES}`);
    assert.ok(bounded.files > ARTIFACT_MAX_FILES - 5, "retention keeps the newest artifacts, not none");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("D5.1: pruning never removes the just-written artifact", { timeout: 60000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "glitter-retention-keep-"));
  try {
    let lastArtifact;
    for (let index = 0; index < 6; index += 1) {
      const result = await runTool(root, "bash", { command: `printf 'keep-${index}\\n'; head -c 40000 /dev/zero | tr '\\0' 'z'` }, undefined, { canRead: true });
      const match = /^Artifact: (.+)$/m.exec(result.output);
      assert.ok(match, `spill ${index} named its artifact`);
      lastArtifact = match[1];
      const info = await stat(join(root, lastArtifact));
      assert.ok(info.isFile(), "the just-written artifact survives its own spill");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
