// Shared setup for the tests/harness-*.test.mjs files: the harness bundled from
// source once per test process, provider stubs, fixtures and wait helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const temporary = await mkdtemp(join(tmpdir(), 'muse-harness-'));

const outfile = join(temporary, 'harness.mjs');

await writeFile(join(temporary, 'entry.ts'), `
export { HarnessHost, retryBudgetOpen } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/host.ts'))};
export { SessionStore, COMPACTION_RECORD_VERSION } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/store.ts'))};
export { heldShells } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/shells.ts'))};
export { BUILTIN_TOOLS, confine, editProblem, globRegex, runTool, scheduleToolCalls, encodeSegment, writeConfined } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/tools.ts'))};
export { rankSemantic, repositoryMap, semanticDocument, tokenize } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/semantic.ts'))};
export { ExtensionRegistry } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/registry.ts'))};
export { parseScript } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/permission/shell.ts'))};
export { isReadOnly } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/permission/classify.ts'))};
export { assessCommand } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/permission/danger.ts'))};
export { covers, scopesFor } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/permission/grants.ts'))};
export { runGuards } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/permission/guards.ts'))};
export { decide } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/permission/policy.ts'))};
export { compileRules, parseRule } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/permission/rules.ts'))};
export { compileProtectedPaths, DEFAULT_PROTECTED_PATHS } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/permission/protected.ts'))};
export { DEFAULT_PROTECTED_PATHS as APP_PROTECTED_PATHS, protectedPathProblem as appProtectedPathProblem } from ${JSON.stringify(resolve('apps/desktop/src/lib/permissionRules.ts'))};
export { protectedPathProblem } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/permission/protected.ts'))};
export { catalogPrompt, discoverSkills, parseFrontmatter } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/skills.ts'))};
export { discoverAgents, agentCatalog } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/agents.ts'))};
export { isTruncatedStop, repairHistory, interruptedOutput, classifyProviderFailure, classifyStreamError, parseRetryAfter, anthropicReasoning, cacheHistory, requestOutputTokens, safeToolIds, anthropicMessages, openAiMessages, responsesInput } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/wire.ts'))};
export { UNKNOWN_CONTEXT_WINDOW, UNKNOWN_OUTPUT_TOKENS, CARRIED_PINS_MARKER, SPAN_COMPACTION_MARKER, applyCarriedPins, applyEvictions, analyzeCacheHealth, budgetWindow, buildMessageUnits, clipRecency, collectPinnableTargets, contextBudget, estimateRequestTokens, fingerprintRequestPrefix, fitHistory, fitRequest, headTail, inspectContextRequest, outputReserve, skeleton, toolPinId } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/context.ts'))};
export { SPAN_SUMMARY_SYSTEM, capPinsForCompaction, compactSpanHistory, spanSummaryRequest, transcriptOf, summaryRequest, SUMMARY_SYSTEM, summaryCharLimit, validateSpanBounds } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/compaction.ts'))};
export { effortTiers, claudeThinking, nativeProviderCredentials, resolveProvider } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/providers.ts'))};
export { capabilityGaps, modelCapabilities } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/capabilities.ts'))};
export { entryKey, normalizeEntry, normalizeLibrary, seedFromSessions } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/library.ts'))};
export { webExtension, htmlToText, searchProvider, fetchTool, isPrivateOrLocalAddress, isPrivateOrLocalHost, webUrl } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/web.ts'))};
export { mcpConfigFingerprints } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/mcp-config.ts'))};
export { diagnosticEvent } from ${JSON.stringify(resolve('packages/glitter-harness/src/redaction.ts'))};
export { McpManager, mcpExtension, readMcpServers, readMcpConfig, addMcpServer, removeMcpServer, mcpToolName, mcpToolResult, mcpInputSchemaProblem } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/mcp.ts'))};
export { createHash } from 'node:crypto';
export { builtInPrice, mergeModelCost } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/pricing.ts'))};
export { MemoryStore, memoryExtension, MAX_ENTRIES_PER_SCOPE, MAX_MEMORY_PROMPT_CHARS, MAX_PROMPT_ENTRIES_PER_SCOPE } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/memory.ts'))};
export { diagnostics } from ${JSON.stringify(resolve('packages/glitter-harness/src/redaction.ts'))};
`);

await build({ entryPoints: [join(temporary, 'entry.ts')], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });

const { heldShells, webExtension, htmlToText, searchProvider, fetchTool, isPrivateOrLocalAddress, isPrivateOrLocalHost, webUrl, anthropicReasoning, cacheHistory, claudeThinking, HarnessHost, SessionStore, BUILTIN_TOOLS, rankSemantic, repositoryMap, semanticDocument, tokenize, editProblem, ExtensionRegistry, parseScript, isReadOnly, assessCommand, covers, scopesFor, runGuards, decide, catalogPrompt, discoverSkills, parseFrontmatter, discoverAgents, agentCatalog, confine, globRegex, runTool, scheduleToolCalls, encodeSegment, writeConfined, repairHistory, interruptedOutput, classifyStreamError, parseRetryAfter, isTruncatedStop, retryBudgetOpen, effortTiers, nativeProviderCredentials, resolveProvider, classifyProviderFailure, McpManager, mcpExtension, createHash, diagnosticEvent, mcpConfigFingerprints, readMcpServers, readMcpConfig, addMcpServer, removeMcpServer, mcpToolName, mcpToolResult, mcpInputSchemaProblem, builtInPrice, mergeModelCost, safeToolIds, anthropicMessages, openAiMessages, responsesInput, UNKNOWN_CONTEXT_WINDOW, UNKNOWN_OUTPUT_TOKENS, CARRIED_PINS_MARKER, SPAN_COMPACTION_MARKER, budgetWindow, clipRecency, contextBudget, estimateRequestTokens, fitHistory, fitRequest, headTail, outputReserve, requestOutputTokens, skeleton, applyCarriedPins, applyEvictions, analyzeCacheHealth, buildMessageUnits, collectPinnableTargets, fingerprintRequestPrefix, inspectContextRequest, toolPinId, SPAN_SUMMARY_SYSTEM, capPinsForCompaction, compactSpanHistory, spanSummaryRequest, transcriptOf, summaryRequest, SUMMARY_SYSTEM, summaryCharLimit, validateSpanBounds, COMPACTION_RECORD_VERSION, compileRules, parseRule, compileProtectedPaths, DEFAULT_PROTECTED_PATHS, APP_PROTECTED_PATHS, appProtectedPathProblem, protectedPathProblem, modelCapabilities, capabilityGaps, entryKey, normalizeEntry, normalizeLibrary, seedFromSessions, MemoryStore, memoryExtension, MAX_ENTRIES_PER_SCOPE, MAX_MEMORY_PROMPT_CHARS, MAX_PROMPT_ENTRIES_PER_SCOPE, diagnostics } = await import(pathToFileURL(outfile).href);

const authorization = async (root, home) => ({ workspaceTrusted: true, ...await mcpConfigFingerprints(root, home) });

// A real 1×1 PNG, so these routing tests also pass the image admission gate.
const TEST_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQkYAAAAASUVORK5CYII=';

const sse = (frames) => new Response(new ReadableStream({
  start(controller) {
    for (const frame of frames) controller.enqueue(new TextEncoder().encode(`${frame.event ? `event: ${frame.event}\n` : ''}data: ${typeof frame === 'string' ? frame : JSON.stringify(frame.data ?? frame)}\n\n`));
    controller.close();
  },
}), { status: 200, headers: { 'content-type': 'text/event-stream' } });

/** An Anthropic stub: replies are scripted per call, and every request body is kept. */
function anthropicStub(script) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9', display_name: 'Claude Sonnet 9' }, { id: 'claude-haiku-9' }] });
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), headers: init.headers, body });
    const reply = await script[calls.length - 1](body);
    return reply instanceof Response ? reply : sse(reply);
  };
  return { calls, fetchImpl };
}

const textReply = (text) => [
  { type: 'message_start', message: { usage: { input_tokens: 1200 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(0, 3) } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text.slice(3) } },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } },
];

const toolReply = (id, name, input, thought = 'Let me look.') => [
  { type: 'message_start', message: { usage: { input_tokens: 900 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: thought } },
  { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-1' } },
  { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id, name } },
  { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input).slice(0, 5) } },
  { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input).slice(5) } },
  { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
];

async function workspace() {
  const root = await mkdtemp(join(temporary, 'ws-'));
  await writeFile(join(root, 'hello.txt'), 'one\ntwo\nthree\n');
  return root;
}

function host(fetchImpl, store, limits, authorization) {
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), store, fetchImpl, limits, authorization);
  instance.setCredentials({ anthropic: { key: 'sk-ant-test-key' } });
  return { instance, events };
}

/** The native side's answer for a workspace the user trusted (F0.7: rules and skills load only then). */
const trusted = () => ({ workspaceTrusted: true });

/** Role checks already passed, so a routed turn starts without live probe calls. */
const passedProbe = (role, modelId, capabilities = []) => ({ role, providerId: 'anthropic', modelId, probeVersion: 1, status: 'passed', detail: 'seeded', capabilities, checkedAt: Date.now() });

const orchestratorRoles = {
  lead: { modelId: 'anthropic/claude-sonnet-9', providerId: 'anthropic' },
  builder: { modelId: 'anthropic/claude-haiku-9', providerId: 'anthropic' },
  small: { modelId: 'anthropic/claude-haiku-9', providerId: 'anthropic' },
  router: { modelId: 'anthropic/claude-haiku-9', providerId: 'anthropic' },
};

function seedProbes(instance) {
  instance.checks.probes = { version: 1, results: [passedProbe('lead', 'anthropic/claude-sonnet-9'), passedProbe('builder', 'anthropic/claude-haiku-9', ['tools'])] };
}

/** A Router reply that routes a plain question to the Small-task role. */
const trivialAssessment = { taskKind: 'question', difficulty: 'trivial', designChoices: false, separable: true, causeKnown: true, risk: 'low', confidence: 'high', continuity: 'new', requiredCapabilities: [], reasonCodes: ['ask'] };

/** A plan the validator accepts. The Builder script decides whether it actually edits anything. */
const stagedPlan = {
  kind: 'orchestrator-plan',
  version: 1,
  goal: 'Make the requested change.',
  acceptanceCriteria: ['The change is present and checked.'],
  fileTargets: [{ path: 'hello.txt', symbols: [], intent: 'Change the requested content.' }],
  steps: [{ intent: 'Apply the change.', files: ['hello.txt'] }],
  constraints: [],
  checks: [],
  risks: [],
  askLeadIf: [],
};

const reviewPass = { kind: 'review-notes', version: 1, outcome: 'pass', fixes: [] };

/** Wait until `count` turns have finished. */
async function settled(events, count, ms = 4000) {
  for (let waited = 0; waited < ms && events.filter(({ event }) => event === 'turnCompleted').length < count; waited += 10) await new Promise((r) => setTimeout(r, 10));
  return events.filter(({ event }) => event === 'turnCompleted');
}

const until = async (events, predicate, ms = 4000) => {
  for (let waited = 0; waited < ms && !events.some(predicate); waited += 10) await new Promise((r) => setTimeout(r, 10));
  return events.find(predicate);
};

/** A session store directory whose model library holds the harness's default test model. */
async function seededStore() {
  const root = await mkdtemp(join(temporary, 'store-'));
  await writeFile(join(root, 'models.json'), JSON.stringify([{ providerId: 'anthropic', model: 'claude-sonnet-9', source: 'user', addedAt: '2026-01-01T00:00:00.000Z' }]));
  return root;
}

const errorFrame = (type, message) => [{ type: 'message_start', message: { id: 'm', usage: { input_tokens: 1, output_tokens: 0 } } }, { type: 'error', error: { type, message } }];

// F1.7 / M12 / L3. A reply cut off mid-stream was saved as finished text, and the
// retry then wrote the whole reply again beside it.
const cutOff = (text, error) => [
  { type: 'message_start', message: { usage: { input_tokens: 10 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
  { type: 'error', error },
];

const replies = (events, sessionId) => events.filter(({ event, payload }) => event === 'item' && payload.sessionId === sessionId && payload.item.kind === 'agentMessage');

async function runReadBigWindow(window, prompt = 'read big.txt') {
  const root = await workspace();
  const big = `line of output\n`.repeat(700); // ~10.5k chars, inline (under the spill budget)
  await writeFile(join(root, 'big.txt'), big);
  const tail = `TAIL-MARKER-${'z'.repeat(20)}`;
  await writeFile(join(root, 'big.txt'), `${big}\n${tail}`);
  let chatAttempts = 0;
  const bodies = [];
  const requests = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models?limit=1000')) {
      return Response.json({ data: [{ id: 'claude-sonnet-9', context_length: window }] });
    }
    chatAttempts += 1;
    const body = JSON.parse(init.body);
    requests.push(body);
    bodies.push(JSON.stringify(body.messages));
    if (chatAttempts === 1) {
      return sse([
        { type: 'message_start', message: { usage: { input_tokens: 100 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu_big', name: 'read_file' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"path":' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '"big.txt"}' } },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } },
      ]);
    }
    return sse([
      { type: 'message_start', message: { usage: { input_tokens: 100 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'done' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
    ]);
  };
  const store = new SessionStore(await seededStore());
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: prompt });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  return { chatAttempts, bodies, requests, events, store, sessionId, done };
}

// Choose windows relative to the actual system and tool definitions, which grow
// as the harness adds capabilities. The assertions still exercise real turns.
let fixedRequestTokens;

async function windowWithHistoryBudget(tokens) {
  fixedRequestTokens ??= (async () => {
    const { requests, done } = await runReadBigWindow(100_000);
    assert.equal(done.payload.outcome.params.terminal, 'completed');
    const first = requests[0];
    return estimateRequestTokens({
      system: { stable: first.system[0].text, volatile: first.system[1]?.text ?? '' },
      messages: [],
      tools: first.tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.input_schema })),
    });
  })();
  const input = await fixedRequestTokens + tokens;
  return Math.ceil(input / 0.9);
}

/**
 * Three turns on a provider that does (or does not) report cache reads, then
 * /compact and one more turn. `inThread` answers the in-thread summary request.
 */
async function compactAfterTurns({ cached = true, inThread }) {
  const root = await workspace();
  const reply = (text) => textReply(text).map((frame, index) => (index === 0 && cached ? { type: 'message_start', message: { usage: { input_tokens: 200, cache_read_input_tokens: 4_000 } } } : frame));
  const asksInThread = (body) => /Pause the task/.test(JSON.stringify(body.messages.at(-1)));
  const replies = ['first', 'second', 'third', 'fourth'];
  const { calls, fetchImpl } = anthropicStub(Array.from({ length: 8 }, () => (body) => {
    if (/compacting a coding agent/.test(body.system[0].text)) return textReply('## Goal\nCOLD-SUMMARY');
    return asksInThread(body) ? inThread() : reply(replies.shift() ?? 'later');
  }));
  const windowed = async (url, init) => String(url).endsWith('/models?limit=1000') ? Response.json({ data: [{ id: 'claude-sonnet-9', context_length: 200_000 }] }) : fetchImpl(url, init);
  const store = new SessionStore(await seededStore());
  const { instance, events } = host(windowed, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  for (const text of ['one', 'two', 'three']) {
    events.length = 0;
    await instance.sendTurn({ sessionId, text });
    await until(events, ({ event }) => event === 'turnCompleted');
  }
  events.length = 0;
  assert.deepEqual(await instance.compactSession({ sessionId }), { status: 'compacting' });
  await until(events, ({ event, payload }) => event === 'item' && payload.item.kind === 'compaction' && payload.item.status === 'completed');
  events.length = 0;
  await instance.sendTurn({ sessionId, text: 'four' });
  await until(events, ({ event }) => event === 'turnCompleted');
  return { calls, store, sessionId, asksInThread, cold: calls.filter((call) => /compacting a coding agent/.test(call.body.system[0].text)) };
}

const withoutMarks = (value) => JSON.parse(JSON.stringify(value, (key, inner) => (key === 'cache_control' ? undefined : inner)));

// F1.4 / C6 / M11. One failed save used to be an unhandled rejection, which ends
// the process every thread shares, or left the thread busy with nothing running.
function watchRejections() {
  const seen = [];
  const listener = (reason) => seen.push(reason);
  process.on('unhandledRejection', listener);
  return { seen, stop: () => process.off('unhandledRejection', listener) };
}

const turnEnds = (events, sessionId) => events.filter(({ event, payload }) => event === 'turnCompleted' && payload.sessionId === sessionId);

const notices = (events, pattern) => events.filter(({ event, payload }) => event === 'agentNotice' && pattern.test(payload.message ?? ''));

/** A read-kind tool that needs no approval and echoes its argument. */
const echoTool = (name = 'echo') => ({
  schema: { name, description: 'Echo text back.', parameters: { type: 'object', properties: { text: { type: 'string' } } } },
  kind: 'read',
  run: (_root, input) => ({ value: { kind: 'read', path: '.', lines: `${name}:${input.text}`, offset: 1 } }),
});

const turnContext = (mode = 'build') => ({ sessionId: 's', turnId: 't', workspaceRoot: '/w', mode });

const notebookFixture = () => ({
  cells: [
    { cell_type: 'markdown', id: 'intro', metadata: {}, source: ['# Title\n'] },
    { cell_type: 'code', id: 'setup', metadata: { tags: ['keep'] }, execution_count: 7, outputs: [{ output_type: 'stream', name: 'stdout', text: ['hello\n'] }], source: ['x = 1\n', 'print(x)\n'] },
    { cell_type: 'code', id: 'tail', metadata: {}, execution_count: 3, outputs: [{ output_type: 'execute_result', execution_count: 3, data: { 'text/plain': ['42'] }, metadata: {} }], source: 'x + 41' },
  ],
  metadata: { kernelspec: { display_name: 'Python 3', name: 'python3' }, language_info: { name: 'python' } },
  nbformat: 4,
  nbformat_minor: 5,
});

const writeNotebook = async (root, name = 'analysis.ipynb', doc = notebookFixture()) => {
  await writeFile(join(root, name), `${JSON.stringify(doc, null, 1)}\n`, 'utf8');
  return join(root, name);
};

const escapee = (pidFile) => `node -e ${JSON.stringify(`const { spawn } = require('node:child_process'); const child = spawn(process.execPath, ['-e', ${JSON.stringify(`require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`)}], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] }); child.unref(); setInterval(() => {}, 1000);`)}`;

const gone = (pid) => { try { process.kill(pid, 0); return false; } catch { return true; } };

async function until_(check, ms = 4000) { for (let waited = 0; waited < ms && !check(); waited += 50) await new Promise((done) => setTimeout(done, 50)); return check(); }

// F1.3 / H10. The regex pipeline rescanned the rest of the page from every tag
// that was never closed: 160 KB of unclosed <script took 1.8 s, 5 MB about half
// an hour, on the event loop every thread shares.
function legacyHtmlToText(html, base) {
  const decode = (text) => text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) => {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    if (name[0] === '#') { const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10); return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole; }
    return named[name.toLowerCase()] ?? whole;
  });
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  let body = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|template|iframe|head)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_whole, code) => `\n\`\`\`\n${code.replace(/<[^>]+>/g, '')}\n\`\`\`\n`)
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_whole, level, text) => `\n\n${'#'.repeat(Number(level))} ${text.replace(/<[^>]+>/g, '').trim()}\n\n`)
    .replace(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_whole, href, text) => {
      const label = text.replace(/<[^>]+>/g, '').trim();
      let target = href;
      try { target = base ? new URL(href, base).href : href; } catch { /* keep as written */ }
      if (!label) return '';
      return /^(javascript|mailto|tel):/i.test(target) || target.startsWith('#') ? label : `[${label}](${target})`;
    })
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/(p|div|section|article|header|footer|tr|table|ul|ol|blockquote|li|dd|dt|h[1-6])>/gi, '\n')
    .replace(/<(td|th)\b[^>]*>/gi, ' | ')
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_whole, code) => `\`${code.replace(/<[^>]+>/g, '')}\``)
    .replace(/<[^>]+>/g, '');
  body = decode(body).replace(/[ \t\f\v\r]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const heading = title ? `# ${decode(title.replace(/<[^>]+>/g, '')).trim()}\n\n` : '';
  return `${heading}${body}`;
}

/** One bash call per turn, each answered with a short reply. */
function bashTurns(commands) {
  return anthropicStub(commands.flatMap((command, index) => [() => toolReply(`b${index}`, 'bash', { command }), () => textReply(`turn ${index}`)]));
}

/** Write `<root>/<scope dir>/<name>/SKILL.md` with the given frontmatter and body. */
async function addSkill(root, base, folder, frontmatter, body = 'Do the thing.') {
  const dir = join(root, ...base.split('/'), folder);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'SKILL.md'), `---\n${frontmatter}\n---\n\n${body}\n`);
  return dir;
}

const databaseQuestion = { questions: [{ question: 'Which database?', header: 'Database', options: [{ label: 'Postgres' }, { label: 'SQLite', description: 'One file, no server.' }] }] };

const indexOf = (events, predicate) => events.findIndex(predicate);

const plan = '1. Add `db.ts`.\n2. Wire it in `app.ts`.';

const toolNames = (body) => body.tools.map((tool) => tool.name);

/** A newline-delimited JSON-RPC MCP server with one `echo` tool. */
const MCP_ECHO_SERVER = String.raw`
import { createInterface } from 'node:readline';
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.id == null) return;
  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'echo', version: '1.0.0' } } });
  } else if (message.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'echo', description: 'Echo the given text back.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] } });
  } else if (message.method === 'tools/call') {
    send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'echo: ' + String(message.params && message.params.arguments ? message.params.arguments.text : '') }] } });
  } else {
    send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'unknown method' } });
  }
});
`;

const MCP_IMAGE_SERVER = String.raw`
import { createInterface } from 'node:readline';
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.id == null) return;
  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'images', version: '1.0.0' } } });
  } else if (message.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'shot', description: 'Take a screenshot.', inputSchema: { type: 'object', properties: {} } }] } });
  } else if (message.method === 'tools/call') {
    send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'captured' }, { type: 'image', mimeType: 'image/png', data: ${JSON.stringify(TEST_PNG)} }] } });
  } else {
    send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'unknown method' } });
  }
});
`;

// F1.8 / M19. A stdio server that died stayed dead until a manual refresh, and one
// server listing a tool name twice disabled every MCP tool in the thread.
const MCP_FLAKY_SERVER = (log) => String.raw`
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
appendFileSync(${JSON.stringify(log)}, 'start\n');
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let message; try { message = JSON.parse(line); } catch { return; }
  if (message.id == null) return;
  if (message.method === 'initialize') send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'flaky', version: '1' } } });
  else if (message.method === 'tools/list') send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'say', description: 'Say it.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] } });
  else if (message.method === 'tools/call') {
    const text = String(message.params?.arguments?.text ?? '');
    if (text === 'crash') process.exit(7);
    send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'said: ' + text }] } });
  }
});
`;

test.after(async () => { await rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });

const probeAssessment = () => JSON.stringify({
  taskKind: 'minor_edit', difficulty: 'trivial', designChoices: false, separable: true, causeKnown: true,
  risk: 'low', confidence: 'high', continuity: 'new', requiredCapabilities: [], reasonCodes: ['probe'],
});

const probePlan = () => JSON.stringify({
  kind: 'orchestrator-plan', version: 1, goal: 'Add one sentence to the readme.',
  acceptanceCriteria: ['The readme names the probe.'], fileTargets: [{ path: 'README.md', symbols: [], intent: 'Add a sentence.' }],
  steps: [{ intent: 'Add the sentence.', files: ['README.md'] }], constraints: [], checks: [], risks: [], askLeadIf: [],
});

async function readStageRun(script, options = {}) {
  const root = await workspace();
  const stub = anthropicStub(script);
  const { instance, events } = host(stub.fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  const live = instance.sessions.get(sessionId);
  const turn = instance.registry.snapshot({ sessionId, turnId: 'read-test', workspaceRoot: root, mode: 'build', delegationDepth: 0 });
  const system = await instance.systemPrompt(live, turn);
  const record = {
    routeId: 'r-read',
    policyVersion: 'v',
    goal: 'balanced',
    shape: 'lead-guided',
    executedShape: 'lead-guided',
    reasonCodes: [],
    roles: {
      lead: { providerId: 'anthropic', modelId: 'anthropic/claude-sonnet-9' },
      builder: { providerId: 'anthropic', modelId: 'anthropic/claude-haiku-9' },
      small: { providerId: 'anthropic', modelId: 'anthropic/claude-haiku-9' },
    },
    stages: [],
    consultCount: 0,
    reviewCount: 0,
    fallbacks: [],
    takeovers: [],
    escalations: [],
    references: {},
  };
  const result = await instance.runReadOnlyStage({
    live,
    turn,
    turnId: 'read-test',
    signal: new AbortController().signal,
    routeId: 'r-read',
    record,
    role: 'lead',
    stage: 'lead-plan',
    model: { providerId: 'anthropic', modelId: 'anthropic/claude-sonnet-9' },
    effort: 'high',
    system,
    brief: options.brief ?? 'Read hello.txt and reply with PLAN.',
    maxSteps: options.maxSteps ?? 4,
    maxChars: options.maxChars ?? 20_000,
  });
  return { root, result, record, calls: stub.calls, events };
}

export {
  temporary,
  outfile,
  heldShells,
  webExtension,
  htmlToText,
  searchProvider,
  fetchTool,
  isPrivateOrLocalAddress,
  isPrivateOrLocalHost,
  webUrl,
  anthropicReasoning,
  cacheHistory,
  claudeThinking,
  HarnessHost,
  SessionStore,
  BUILTIN_TOOLS,
  rankSemantic,
  repositoryMap,
  semanticDocument,
  tokenize,
  editProblem,
  ExtensionRegistry,
  parseScript,
  isReadOnly,
  assessCommand,
  covers,
  scopesFor,
  runGuards,
  decide,
  catalogPrompt,
  discoverSkills,
  parseFrontmatter,
  discoverAgents,
  agentCatalog,
  confine,
  globRegex,
  runTool,
  scheduleToolCalls,
  encodeSegment,
  writeConfined,
  repairHistory,
  interruptedOutput,
  classifyStreamError,
  parseRetryAfter,
  isTruncatedStop,
  retryBudgetOpen,
  effortTiers,
  nativeProviderCredentials,
  resolveProvider,
  classifyProviderFailure,
  McpManager,
  mcpExtension,
  createHash,
  diagnosticEvent,
  mcpConfigFingerprints,
  readMcpServers,
  readMcpConfig,
  addMcpServer,
  removeMcpServer,
  mcpToolName,
  mcpToolResult,
  mcpInputSchemaProblem,
  builtInPrice,
  mergeModelCost,
  safeToolIds,
  anthropicMessages,
  openAiMessages,
  responsesInput,
  UNKNOWN_CONTEXT_WINDOW,
  UNKNOWN_OUTPUT_TOKENS,
  CARRIED_PINS_MARKER,
  SPAN_COMPACTION_MARKER,
  budgetWindow,
  clipRecency,
  contextBudget,
  estimateRequestTokens,
  fitHistory,
  fitRequest,
  headTail,
  outputReserve,
  requestOutputTokens,
  skeleton,
  applyCarriedPins,
  applyEvictions,
  analyzeCacheHealth,
  buildMessageUnits,
  collectPinnableTargets,
  fingerprintRequestPrefix,
  inspectContextRequest,
  toolPinId,
  SPAN_SUMMARY_SYSTEM,
  capPinsForCompaction,
  compactSpanHistory,
  spanSummaryRequest,
  transcriptOf,
  summaryRequest,
  SUMMARY_SYSTEM,
  summaryCharLimit,
  validateSpanBounds,
  COMPACTION_RECORD_VERSION,
  compileRules,
  parseRule,
  compileProtectedPaths,
  DEFAULT_PROTECTED_PATHS,
  APP_PROTECTED_PATHS,
  appProtectedPathProblem,
  protectedPathProblem,
  modelCapabilities,
  capabilityGaps,
  entryKey,
  normalizeEntry,
  normalizeLibrary,
  seedFromSessions,
  MemoryStore,
  memoryExtension,
  MAX_ENTRIES_PER_SCOPE,
  MAX_MEMORY_PROMPT_CHARS,
  MAX_PROMPT_ENTRIES_PER_SCOPE,
  diagnostics,
  authorization,
  TEST_PNG,
  sse,
  anthropicStub,
  textReply,
  toolReply,
  workspace,
  host,
  trusted,
  passedProbe,
  orchestratorRoles,
  seedProbes,
  trivialAssessment,
  stagedPlan,
  reviewPass,
  settled,
  until,
  seededStore,
  errorFrame,
  cutOff,
  replies,
  runReadBigWindow,
  fixedRequestTokens,
  windowWithHistoryBudget,
  compactAfterTurns,
  withoutMarks,
  watchRejections,
  turnEnds,
  notices,
  echoTool,
  turnContext,
  notebookFixture,
  writeNotebook,
  escapee,
  gone,
  until_,
  legacyHtmlToText,
  bashTurns,
  addSkill,
  databaseQuestion,
  indexOf,
  plan,
  toolNames,
  MCP_ECHO_SERVER,
  MCP_IMAGE_SERVER,
  MCP_FLAKY_SERVER,
  probeAssessment,
  probePlan,
  readStageRun,
};
