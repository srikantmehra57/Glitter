#!/usr/bin/env node
/**
 * Saved-history benchmark for the harness session store.
 *
 *   node scripts/bench-history.mjs [--turns 400] [--runs 3]
 *
 * Writes a synthetic thread log the way a real turn does (keyed item updates,
 * model messages with tool results, checkpoints), then times what reopening it
 * and paging back through it cost: one `read` (resume) and every
 * `historyPage` from the newest page to the first, as "Load earlier messages"
 * would request them. Prints one JSON line per run and the medians.
 */
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";

const { values } = parseArgs({ options: { turns: { type: "string", default: "400" }, runs: { type: "string", default: "3" } } });
const turns = Number(values.turns);
const runs = Number(values.runs);
const temporary = await mkdtemp(join(tmpdir(), "glitter-history-"));

try {
  const outfile = join(temporary, "store.mjs");
  await build({
    stdin: { contents: 'export { SessionStore } from "./src/harness/store.ts"; export { TRANSCRIPT_PAGE_SIZE } from "./src/protocol.ts";', resolveDir: resolve("packages/glitter-harness"), loader: "ts" },
    bundle: true,
    platform: "node",
    format: "esm",
    outfile,
    logLevel: "silent",
  });
  const { SessionStore, TRANSCRIPT_PAGE_SIZE } = await import(pathToFileURL(outfile).href);

  const output = (turn, call) => `// ${turn}:${call}\n${"export const value = compute(input);\n".repeat(120)}`;
  async function writeThread(store, sessionId) {
    const now = new Date().toISOString();
    await store.create({ sessionId, workspaceRoot: "/tmp/bench", title: "Bench", createdAt: now, updatedAt: now });
    await store.acquire(sessionId);
    for (let turn = 0; turn < turns; turn += 1) {
      const turnId = `turn-${turn}`;
      const records = [];
      const item = (itemId, kind, extra) => records.push({ type: "item", item: { itemId, kind, status: "completed", turnId, ...extra } });
      records.push({ type: "checkpoint", checkpoint: { kind: "turn", turnId, state: "running" } });
      item(`${turnId}:u`, "userMessage", { text: `Change step ${turn} of the plan and run the tests.` });
      records.push({ type: "message", message: { role: "user", content: [{ type: "text", text: `Change step ${turn} of the plan and run the tests.` }] } });
      const calls = [0, 1, 2, 3, 4].map((call) => ({ id: `${turnId}:c${call}`, name: call % 2 ? "read_file" : "bash", arguments: JSON.stringify({ path: `src/file-${call}.ts` }) }));
      records.push({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "Reading the files first." }], toolCalls: calls } });
      for (const call of calls) {
        records.push({ type: "toolStarted", id: call.id });
        // A tool card is written when it starts and again when it finishes.
        records.push({ type: "item", item: { itemId: call.id, kind: "toolCall", status: "inProgress", turnId, tool: call.name, args: call.arguments } });
        item(call.id, "toolCall", { tool: call.name, args: call.arguments, durationMs: 120, visibleOutput: output(turn, call.id).slice(0, 2000) });
      }
      records.push({ type: "message", message: { role: "tool", results: calls.map((call) => ({ id: call.id, name: call.name, output: output(turn, call.id) })) } });
      const answer = `Done with step ${turn}.\n\n## What changed\n\n${"The change keeps state in the store and the component renders it. ".repeat(12)}\n\n\`\`\`ts\nexport const step = ${turn};\n\`\`\``;
      item(`${turnId}:a`, "agentMessage", { text: answer });
      records.push({ type: "message", message: { role: "assistant", content: [{ type: "text", text: answer }] } });
      records.push({ type: "checkpoint", checkpoint: { kind: "turn", turnId, state: "completed" } });
      await store.append(sessionId, records);
    }
  }

  const median = (list) => { const sorted = [...list].sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)]; };
  const results = [];
  for (let run = 0; run < runs; run += 1) {
    const root = join(temporary, `root-${run}`);
    const store = new SessionStore(root);
    const sessionId = "h-benchmark-thread";
    await writeThread(store, sessionId);
    const bytes = (await stat(join(root, "sessions", `${sessionId}.jsonl`))).size;
    // A fresh store, as after a relaunch: nothing about the log is in memory.
    const reader = new SessionStore(root);
    let started = performance.now();
    const { items } = await reader.read(sessionId);
    const readMs = performance.now() - started;
    const pages = [];
    let before = items.length > TRANSCRIPT_PAGE_SIZE ? items[items.length - TRANSCRIPT_PAGE_SIZE].itemId : undefined;
    while (before) {
      started = performance.now();
      const page = await reader.historyPage(sessionId, { before, limit: TRANSCRIPT_PAGE_SIZE });
      pages.push(performance.now() - started);
      before = page.exhausted ? undefined : page.items[0].itemId;
    }
    const result = { turns, mb: +(bytes / 1048576).toFixed(1), items: items.length, readMs: +readMs.toFixed(1), pages: pages.length, firstPageMs: +pages[0].toFixed(1), medianPageMs: +median(pages).toFixed(1), allPagesMs: +pages.reduce((sum, value) => sum + value, 0).toFixed(1) };
    console.log(JSON.stringify(result));
    results.push(result);
  }
  const pick = (key) => median(results.map((result) => result[key]));
  console.log(JSON.stringify({ median: { readMs: pick("readMs"), firstPageMs: pick("firstPageMs"), medianPageMs: pick("medianPageMs"), allPagesMs: pick("allPagesMs") } }));
} finally {
  await rm(temporary, { recursive: true, force: true });
}
