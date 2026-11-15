import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const directory = await mkdtemp(join(tmpdir(), "glitter-framing-stress-"));
const output = join(directory, "framing.mjs");
await build({
  entryPoints: [resolve("packages/glitter-harness/src/framing.ts")],
  bundle: true, platform: "node", format: "esm", outfile: output, logLevel: "silent",
});
const { LineFrames } = await import(pathToFileURL(output).href);
test.after(async () => { await rm(directory, { recursive: true, force: true }); });

test("many fragmented frames release their buffered bytes and stay inside the frame limit", { timeout: 15000 }, () => {
  const limit = 64 * 1024;
  const reader = new LineFrames(limit);
  const frame = Buffer.from(`${"a".repeat(8190)}é\n`);
  const parts = [frame.subarray(0, 8191), frame.subarray(8191, 8192), frame.subarray(8192)];
  let delivered = 0;
  for (let iteration = 0; iteration < 6000; iteration += 1) {
    for (const part of parts) {
      reader.push(part, (line) => {
        assert.equal(line.length, 8191);
        assert.ok(line.endsWith("é"));
        delivered += 1;
      });
      assert.ok(reader.buffer.length <= limit, "the retained allocation is bounded by one frame");
      assert.ok(reader.size <= limit, "the accumulated frame is bounded");
    }
    assert.equal(reader.size, 0);
    assert.equal(reader.buffer.length, 0, "a completed frame retains no previous buffer");
  }
  assert.equal(delivered, 6000);
});

test("an oversized fragmented frame drops its buffer and remains closed", () => {
  const limit = 64 * 1024;
  const reader = new LineFrames(limit);
  const chunk = Buffer.alloc(4096, 120);
  for (let index = 0; index < limit / chunk.length; index += 1) reader.push(chunk, () => assert.fail("unterminated frame"));
  assert.equal(reader.size, limit);
  assert.throws(() => reader.push(Buffer.from("x"), () => assert.fail("oversized frame")), /byte limit/);
  assert.equal(reader.size, 0);
  assert.equal(reader.buffer.length, 0);
  assert.throws(() => reader.push(Buffer.from("ok\n"), () => assert.fail("closed reader")), /closed/);
});
