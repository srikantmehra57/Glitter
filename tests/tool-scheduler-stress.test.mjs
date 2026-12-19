import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const temporary = await mkdtemp(join(tmpdir(), "glitter-scheduler-stress-"));
const output = join(temporary, "tools.mjs");
await build({
  entryPoints: [resolve("packages/glitter-harness/src/harness/tools.ts")],
  bundle: true, platform: "node", format: "esm", outfile: output, logLevel: "silent",
});
const { scheduleToolCalls } = await import(pathToFileURL(output).href);
test.after(async () => { await rm(temporary, { recursive: true, force: true }); });

test("repeated large tool batches stay within the pool and exclusive calls run alone", { timeout: 15000 }, async () => {
  const size = 1000;
  let peak = 0;
  for (let round = 0; round < 20; round += 1) {
    let active = 0;
    let exclusive = false;
    const safe = Array.from({ length: size }, (_, index) => index % 137 !== 0);
    const results = await scheduleToolCalls({
      safe,
      onAborted: () => { throw new Error("The batch was not cancelled."); },
      run: async (index) => {
        assert.equal(exclusive, false, "nothing overlaps an exclusive call");
        if (!safe[index]) {
          assert.equal(active, 0, "exclusive work waits for the pool");
          exclusive = true;
        }
        active += 1;
        peak = Math.max(peak, active);
        assert.ok(active <= 10, "default pool bound");
        await new Promise((done) => setImmediate(done));
        active -= 1;
        if (!safe[index]) exclusive = false;
        return index;
      },
    });
    assert.equal(active, 0);
    assert.deepEqual(results, Array.from({ length: size }, (_, index) => index));
  }
  assert.equal(peak, 10, "the test actually fills the pool");
});

test("cancelling a saturated batch never starts queued work and drains every active call", { timeout: 5000 }, async () => {
  const controller = new AbortController();
  const releases = [];
  const started = [];
  const aborted = [];
  const scheduled = scheduleToolCalls({
    safe: Array(2000).fill(true),
    signal: controller.signal,
    onAborted: (index) => { aborted.push(index); return `cancelled:${index}`; },
    run: async (index) => {
      started.push(index);
      await new Promise((done) => releases.push(done));
      return `completed:${index}`;
    },
  });
  assert.equal(started.length, 10);
  controller.abort();
  for (const release of releases) release();
  const results = await scheduled;
  assert.deepEqual(started, Array.from({ length: 10 }, (_, index) => index));
  assert.equal(aborted.length, 1990);
  assert.deepEqual(results, Array.from({ length: 2000 }, (_, index) => `${index < 10 ? "completed" : "cancelled"}:${index}`));
});
