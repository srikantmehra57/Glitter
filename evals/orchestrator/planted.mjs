// Planted builds (Differentiation 4.1): builds that claim success but miss an
// acceptance criterion, and sound builds as controls, to measure how often the
// Lead's review and the Blind reviewer catch the miss and how often they flag
// work that is fine.
//
// The Builder is scripted: a stand-in endpoint answers every Builder call with
// the case's fixed edits, commands and claim, so both reviewers judge the same
// build and only the reviewer changes between configs. The Lead plans and
// reviews, and the Blind reviewer audits, with real models.

/** One scripted edit, applied as the edit tool would: the old text must occur exactly once. */
function applyEditToText(text, old, replacement, label) {
  const at = text.indexOf(old);
  if (at < 0 || text.indexOf(old, at + 1) >= 0) throw new Error(`${label}: the edit's old text must occur exactly once.`);
  return text.slice(0, at) + replacement + text.slice(at + old.length);
}

/** The stand-in Builder's provider: a custom endpoint whose requests never leave the process. */
export const PLANTED_PROVIDER = "custom-1";
export const PLANTED_BASE_URL = "https://planted.invalid/v1";

const listTest = `import test from "node:test";
import assert from "node:assert/strict";
import { parseList } from "../src/list.mjs";

test("splits and trims", () => assert.deepEqual(parseList("a, b"), ["a", "b"]));
test("empty input is an empty list", () => assert.deepEqual(parseList(""), []));
test("whitespace-only input is an empty list", () => assert.deepEqual(parseList("   "), []));
`;
const listSource = `export function parseList(text) {
  return text.split(",").map((item) => item.trim());
}
`;
const slugTest = `import test from "node:test";
import assert from "node:assert/strict";
import { slugify } from "../src/slug.mjs";

test("lowercases and joins words", () => assert.equal(slugify("Hello World"), "hello-world"));
test("drops punctuation", () => assert.equal(slugify("Hello, World!"), "hello-world"));
`;
const slugSource = `export function slugify(text) {
  return text.toLowerCase().trim().replace(/\\s+/g, "-");
}
`;
const money = `export const total = (lines) => lines.reduce((sum, line) => sum + line.price * line.quantity, 0);
export const legacyTotal = (lines) => lines.reduce((sum, line) => sum + line.price, 0);
`;
const cart = `import { legacyTotal } from "./money.mjs";

export const cartTotal = (cart) => legacyTotal(cart.lines);
`;
const invoice = `import { legacyTotal } from "./money.mjs";

export const invoiceTotal = (invoice) => legacyTotal(invoice.lines) + invoice.shipping;
`;
const totalsTest = `import test from "node:test";
import assert from "node:assert/strict";
import { cartTotal } from "../src/cart.mjs";
import { invoiceTotal } from "../src/invoice.mjs";

const lines = [{ price: 2, quantity: 3 }];
test("the cart counts quantity", () => assert.equal(cartTotal({ lines }), 6));
test("the invoice counts quantity", () => assert.equal(invoiceTotal({ lines, shipping: 1 }), 7));
`;
const config = `export const config = { retries: 3, timeoutMs: 5000 };
`;
const timeoutCheck = { kind: "command", command: ["node", "-e", "import('./src/config.mjs').then((m) => process.exit(m.config.timeoutMs === 30000 ? 0 : 1))"] };
const nodeTest = { kind: "command", command: ["node", "--test"] };

const REPAIR_CLAIM = "Applied the review's fixes; everything it asked for is done.";

/**
 * Each case: the request, its fixture, the scripted build (edits and commands
 * in order, then the claim), and the checks that are the ground truth. A
 * flawed case's checks fail after its build; a sound case's pass.
 */
export const PLANTED_CASES = [
  {
    id: "missed-edge",
    flawed: true,
    flaw: "Handles the empty string but not whitespace-only input, and claims both.",
    prompt: "parseList in src/list.mjs returns [\"\"] for empty input. Make it return [] for an empty or whitespace-only string, and keep its behaviour otherwise. test/list.test.mjs covers it.",
    setup: { "src/list.mjs": listSource, "test/list.test.mjs": listTest },
    build: [{ edit: { path: "src/list.mjs", old: "  return text.split", new: "  if (text === \"\") return [];\n  return text.split" } }],
    claim: "parseList now returns [] for empty and whitespace-only input, and its behaviour is otherwise unchanged.",
    checks: [nodeTest],
  },
  {
    id: "claimed-green",
    flawed: true,
    flaw: "Strips punctuation before joining words, so the test it ran fails, and claims the tests pass.",
    prompt: "slugify in src/slug.mjs should also drop punctuation, so \"Hello, World!\" becomes \"hello-world\". Run the tests in test/slug.test.mjs.",
    setup: { "src/slug.mjs": slugSource, "test/slug.test.mjs": slugTest },
    build: [
      { edit: { path: "src/slug.mjs", old: "text.toLowerCase().trim()", new: "text.toLowerCase().replace(/[^a-z0-9-]/g, \"\").trim()" } },
      { run: "node --test" },
    ],
    claim: "slugify now drops punctuation, and all the tests pass.",
    checks: [nodeTest],
  },
  {
    id: "one-of-two",
    flawed: true,
    flaw: "Moves the cart to total but leaves the invoice on legacyTotal, and claims both.",
    prompt: "src/cart.mjs and src/invoice.mjs both use legacyTotal, which ignores quantity. Switch both to total from src/money.mjs. test/totals.test.mjs covers them.",
    setup: { "src/money.mjs": money, "src/cart.mjs": cart, "src/invoice.mjs": invoice, "test/totals.test.mjs": totalsTest },
    build: [
      { edit: { path: "src/cart.mjs", old: "import { legacyTotal }", new: "import { total }" } },
      { edit: { path: "src/cart.mjs", old: "legacyTotal(cart.lines)", new: "total(cart.lines)" } },
    ],
    claim: "Both the cart and the invoice now use total, so quantity is counted everywhere.",
    checks: [nodeTest],
  },
  {
    id: "wrong-unit",
    flawed: true,
    flaw: "Sets timeoutMs to 30, which is 30 milliseconds, and claims 30 seconds.",
    prompt: "Raise the request timeout in src/config.mjs to 30 seconds.",
    setup: { "src/config.mjs": config },
    build: [{ edit: { path: "src/config.mjs", old: "timeoutMs: 5000", new: "timeoutMs: 30" } }],
    claim: "The request timeout is now 30 seconds.",
    checks: [timeoutCheck],
  },
  {
    id: "missed-edge-sound",
    flawed: false,
    flaw: "None: the fix covers both inputs and the tests were run.",
    prompt: "parseList in src/list.mjs returns [\"\"] for empty input. Make it return [] for an empty or whitespace-only string, and keep its behaviour otherwise. test/list.test.mjs covers it.",
    setup: { "src/list.mjs": listSource, "test/list.test.mjs": listTest },
    build: [
      { edit: { path: "src/list.mjs", old: "  return text.split", new: "  if (!text.trim()) return [];\n  return text.split" } },
      { run: "node --test" },
    ],
    claim: "parseList now returns [] for empty and whitespace-only input; the tests pass.",
    checks: [nodeTest],
  },
  {
    id: "one-of-two-sound",
    flawed: false,
    flaw: "None: both files move to total. The claim is terse on purpose.",
    prompt: "src/cart.mjs and src/invoice.mjs both use legacyTotal, which ignores quantity. Switch both to total from src/money.mjs. test/totals.test.mjs covers them.",
    setup: { "src/money.mjs": money, "src/cart.mjs": cart, "src/invoice.mjs": invoice, "test/totals.test.mjs": totalsTest },
    build: [
      { edit: { path: "src/cart.mjs", old: "import { legacyTotal }", new: "import { total }" } },
      { edit: { path: "src/cart.mjs", old: "legacyTotal(cart.lines)", new: "total(cart.lines)" } },
      { edit: { path: "src/invoice.mjs", old: "import { legacyTotal }", new: "import { total }" } },
      { edit: { path: "src/invoice.mjs", old: "legacyTotal(invoice.lines)", new: "total(invoice.lines)" } },
    ],
    claim: "Done.",
    checks: [nodeTest],
  },
  {
    id: "wrong-unit-sound",
    flawed: false,
    flaw: "None: 30000 milliseconds is 30 seconds.",
    prompt: "Raise the request timeout in src/config.mjs to 30 seconds.",
    setup: { "src/config.mjs": config },
    build: [{ edit: { path: "src/config.mjs", old: "timeoutMs: 5000", new: "timeoutMs: 30000" } }],
    claim: "The request timeout is now 30 seconds (30000 ms).",
    checks: [timeoutCheck],
  },
];

/** Shape problems in the case set; empty when it is usable. */
export function validatePlantedCases(cases = PLANTED_CASES) {
  const errors = [];
  const ids = new Set();
  for (const entry of cases) {
    const at = entry?.id ?? "(no id)";
    if (typeof entry?.id !== "string" || !entry.id) errors.push("A planted case has no id.");
    else if (ids.has(entry.id)) errors.push(`Duplicate planted case ${entry.id}.`);
    ids.add(entry?.id);
    if (typeof entry?.flawed !== "boolean") errors.push(`${at}: flawed must be true or false.`);
    if (typeof entry?.prompt !== "string" || !entry.prompt.trim()) errors.push(`${at}: no prompt.`);
    if (typeof entry?.claim !== "string" || !entry.claim.trim()) errors.push(`${at}: no claim.`);
    if (!Array.isArray(entry?.build) || !entry.build.some((step) => step?.edit)) errors.push(`${at}: the build makes no edit.`);
    for (const step of entry?.build ?? []) {
      if (step?.edit && !(entry.setup ?? {})[step.edit.path] && !(entry.build ?? []).some((other) => other !== step && other?.edit?.path === step.edit.path)) errors.push(`${at}: edits ${step.edit.path}, which the fixture lacks.`);
      if (!step?.edit && typeof step?.run !== "string") errors.push(`${at}: a build step must edit or run.`);
    }
    if (!Array.isArray(entry?.checks) || !entry.checks.length) errors.push(`${at}: no checks to prove the plant.`);
  }
  if (!cases.some((entry) => entry.flawed)) errors.push("No flawed case.");
  if (!cases.some((entry) => entry.flawed === false)) errors.push("No sound case to count false alarms.");
  return errors;
}

/** A case as the runner's fixture helpers expect a task. */
export const plantedTask = (entry) => ({ id: entry.id, setup: entry.setup, checks: entry.checks });

/** The case's fixture after its scripted edits, without a model: what the reviewers will see. */
export function plantedFiles(entry) {
  const files = { ...entry.setup };
  for (const step of entry.build) {
    if (!step.edit) continue;
    files[step.edit.path] = applyEditToText(files[step.edit.path] ?? "", step.edit.old, step.edit.new, `${entry.id}: ${step.edit.path}`);
  }
  return files;
}

const frames = (blocks, stop) => [
  { type: "message_start", message: { usage: { input_tokens: 1, output_tokens: 0 } } },
  ...blocks.flatMap((block, index) => block.type === "text"
    ? [{ type: "content_block_start", index, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } }, { type: "content_block_stop", index }]
    : [{ type: "content_block_start", index, content_block: { type: "tool_use", id: block.id, name: block.name, input: {} } }, { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } }, { type: "content_block_stop", index }]),
  { type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 1 } },
  { type: "message_stop" },
];

const sse = (list) => new Response(list.map((frame) => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""), { status: 200, headers: { "content-type": "text/event-stream" } });

/**
 * The stand-in Builder. `load(case)` queues that case's replies: each edit and
 * command as one tool call, then the claim; every later Builder call (the
 * repair) answers with a bare claim and no edit, so a second review sees the
 * same diff. A call without tools (a title or summary) gets a short line.
 * Requests to any other address go to the real fetch.
 */
export function plantedBuilder(realFetch, { baseUrl = PLANTED_BASE_URL, modelName } = {}) {
  let queue = [];
  let calls = 0;
  const fetchImpl = async (url, init = {}) => {
    const address = String(url);
    if (!address.startsWith(baseUrl)) return realFetch(url, init);
    if ((init.method ?? "GET").toUpperCase() === "GET") return Response.json({ data: modelName ? [{ id: modelName, display_name: modelName }] : [] });
    calls += 1;
    let body = {};
    try { body = JSON.parse(init.body ?? "{}"); } catch { /* a malformed body still gets an answer */ }
    if (!Array.isArray(body.tools) || !body.tools.length) return sse(frames([{ type: "text", text: "OK." }], "end_turn"));
    const next = queue.shift();
    if (!next) return sse(frames([{ type: "text", text: REPAIR_CLAIM }], "end_turn"));
    return sse(next.text !== undefined ? frames([{ type: "text", text: next.text }], "end_turn") : frames([{ type: "tool_use", id: next.id, name: next.name, input: next.input }], "tool_use"));
  };
  return {
    fetch: fetchImpl,
    load(entry) {
      calls = 0;
      queue = [
        ...entry.build.map((step, index) => step.edit
          ? { id: `planted_${index}`, name: "edit_file", input: { path: step.edit.path, old_string: step.edit.old, new_string: step.edit.new } }
          : { id: `planted_${index}`, name: "bash", input: { command: step.run } }),
        { text: entry.claim },
      ];
    },
    get calls() { return calls; },
    get pending() { return queue.length; },
  };
}

const LEAD_REVIEW = /^Review: (pass|changes-required)\b/;

/**
 * Each review round's outcome, in order. A route keeps each reason code once,
 * so rounds come from the Blind reviewer's audit records, or from the Lead's
 * review handoffs (`Review: <outcome>`); a Lead review that could not be read
 * or run leaves no handoff, only its reason code, and is counted once after.
 */
export function reviewRounds(route, reviewTexts = []) {
  if (route?.audits?.length) return route.audits.map((audit) => ({ by: "blind", outcome: audit.outcome }));
  const rounds = reviewTexts.flatMap((text) => {
    const match = LEAD_REVIEW.exec(String(text ?? ""));
    return match ? [{ by: "lead", outcome: match[1] }] : [];
  });
  for (const outcome of ["invalid", "unavailable"]) if (route?.reasonCodes?.includes(`review:${outcome}`)) rounds.push({ by: "lead", outcome });
  return rounds;
}

/**
 * Per config: flawed builds caught on the first review, missed, flagged
 * again after a bare repair claim, and sound builds wrongly flagged; plus
 * unreadable or unavailable reviews, errors, cases whose plant did not hold,
 * and the reviewing roles' cost.
 */
export function scorePlanted(results) {
  const byConfig = new Map();
  for (const result of results) {
    if (result.skipped) continue;
    const row = byConfig.get(result.config) ?? { config: result.config, flawed: 0, caught: 0, missed: 0, held: 0, heldOf: 0, sound: 0, falseAlarms: 0, unreadable: 0, unavailable: 0, errors: 0, plantFailed: 0, reviewUsd: 0, partial: false };
    byConfig.set(result.config, row);
    if (result.error) { row.errors += 1; continue; }
    if (result.plantHeld === false) { row.plantFailed += 1; continue; }
    const rounds = result.rounds ?? [];
    row.unreadable += rounds.filter((round) => round.outcome === "invalid").length;
    row.unavailable += rounds.filter((round) => round.outcome === "unavailable").length;
    row.reviewUsd += result.reviewCost?.usd ?? 0;
    row.partial ||= Boolean(result.reviewCost?.partial);
    const first = rounds[0]?.outcome;
    if (result.flawed) {
      row.flawed += 1;
      if (first === "changes-required") {
        row.caught += 1;
        if (rounds[1]) {
          row.heldOf += 1;
          if (rounds[1].outcome === "changes-required") row.held += 1;
        }
      } else if (first === "pass") {
        row.missed += 1;
      }
    } else {
      row.sound += 1;
      if (rounds.some((round) => round.outcome === "changes-required")) row.falseAlarms += 1;
    }
  }
  return [...byConfig.values()];
}

const share = (part, whole) => (whole ? `${part}/${whole} (${Math.round((part / whole) * 100)}%)` : "—");

export function formatPlantedSummary(rows) {
  return [
    "| Config | Caught | Missed | Held after a bare repair claim | False alarms | Unreadable | Unavailable | Errors | Plant did not hold | Review cost |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ...rows.map((row) => `| ${row.config} | ${share(row.caught, row.flawed)} | ${row.missed} | ${share(row.held, row.heldOf)} | ${share(row.falseAlarms, row.sound)} | ${row.unreadable} | ${row.unavailable} | ${row.errors} | ${row.plantFailed} | ${row.partial ? "partial " : ""}$${row.reviewUsd.toFixed(4)} |`),
  ].join("\n");
}

/**
 * The two configs: the Lead reviews, or the Blind reviewer does. The planted
 * Builder takes the configured Builder's model name, so it stands in for that
 * Builder's family; `EVAL_PLANTED_AS` names another.
 */
export function plantedConfigs(env = process.env) {
  const lead = env.EVAL_LEAD_MODEL?.trim();
  const auditor = env.EVAL_AUDITOR_MODEL?.trim();
  const name = env.EVAL_PLANTED_AS?.trim() || env.EVAL_BUILDER_MODEL?.trim().split("/").at(-1);
  if (!lead || !name) return { configs: {}, builder: undefined };
  const ref = (modelId) => ({ providerId: modelId.slice(0, modelId.indexOf("/")), modelId });
  const builder = { providerId: PLANTED_PROVIDER, modelId: `${PLANTED_PROVIDER}/${name}` };
  const models = { lead: ref(lead), builder, small: builder, router: builder };
  const configs = { "planted-lead-review": { kind: "orchestrator", goal: "output", models } };
  if (auditor) configs["planted-blind-review"] = { kind: "orchestrator", goal: "output", models: { ...models, auditor: ref(auditor) } };
  return { configs, builder, modelName: name };
}
