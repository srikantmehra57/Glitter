import test from "node:test";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const directory = await mkdtemp(join(tmpdir(), "glitter-web-cancellation-"));
const output = join(directory, "web.mjs");
await build({
  entryPoints: [resolve("packages/glitter-harness/src/harness/web.ts")],
  bundle: true, platform: "node", format: "esm", outfile: output, logLevel: "silent",
});
const { fetchTool, search } = await import(pathToFileURL(output).href);
test.after(async () => { await rm(directory, { recursive: true, force: true }); });

test("already stopped web calls do not invoke their network transport", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return new Response("unexpected"); };
  await assert.rejects(fetchTool({ url: "https://example.test/" }, fetchImpl, controller.signal), /stopped/i);
  for (const id of ["tavily", "brave", "exa"]) {
    await assert.rejects(search({ id, name: id, key: "fixture" }, "query", 3, fetchImpl, controller.signal), /stopped/i);
  }
  assert.equal(calls, 0);
});

test("a stopped fetch does not follow a same-origin redirect", async () => {
  const controller = new AbortController();
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    controller.abort();
    return new Response(null, { status: 302, headers: { location: "/next" } });
  };
  await assert.rejects(fetchTool({ url: "https://example.test/" }, fetchImpl, controller.signal), /stopped/i);
  assert.equal(calls, 1);
});

test("a response arriving after Stop has its unread body cancelled", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const fetchImpl = async () => {
    controller.abort();
    return new Response(new ReadableStream({ cancel() { cancelled = true; } }, { highWaterMark: 0 }));
  };
  await assert.rejects(fetchTool({ url: "https://example.test/" }, fetchImpl, controller.signal), /stopped/i);
  assert.equal(cancelled, true);
});

test("stopping a fetch in flight cancels its transport", async () => {
  const controller = new AbortController();
  let transportAborted = false;
  const fetchImpl = async (_url, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener("abort", () => {
      transportAborted = true;
      reject(new Error("aborted"));
    }, { once: true });
  });
  const pending = fetchTool({ url: "https://example.test/" }, fetchImpl, controller.signal);
  controller.abort();
  await assert.rejects(pending, /stopped/i);
  assert.equal(transportAborted, true);
});

test("stopping during a response body refuses partial content and cancels the reader", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const fetchImpl = async () => new Response(new ReadableStream({
    pull(stream) {
      stream.enqueue(new TextEncoder().encode("partial"));
      controller.abort();
    },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 }));
  await assert.rejects(fetchTool({ url: "https://example.test/" }, fetchImpl, controller.signal), /stopped/i);
  assert.equal(cancelled, true);
});

test("repeated completed and failed fetches do not accumulate abort listeners", async () => {
  const controller = new AbortController();
  const before = getEventListeners(controller.signal, "abort").length;
  for (let index = 0; index < 500; index += 1) {
    if (index % 2) {
      await assert.rejects(fetchTool({ url: "https://example.test/" }, async () => { throw new Error("fixture"); }, controller.signal), /Could not reach/);
    } else {
      await fetchTool({ url: "https://example.test/" }, async () => new Response("ok"), controller.signal);
    }
    assert.equal(getEventListeners(controller.signal, "abort").length, before);
  }
});
