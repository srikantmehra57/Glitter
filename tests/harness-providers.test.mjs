// Harness tests: Provider wires, streaming, retries, model calls, prices and capabilities.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  anthropicReasoning,
  claudeThinking,
  HarnessHost,
  SessionStore,
  repairHistory,
  classifyStreamError,
  parseRetryAfter,
  isTruncatedStop,
  effortTiers,
  nativeProviderCredentials,
  resolveProvider,
  classifyProviderFailure,
  builtInPrice,
  mergeModelCost,
  safeToolIds,
  anthropicMessages,
  openAiMessages,
  responsesInput,
  modelCapabilities,
  capabilityGaps,
  sse,
  anthropicStub,
  textReply,
  toolReply,
  workspace,
  host,
  settled,
  until,
  seededStore,
  errorFrame,
  cutOff,
  replies,
  gone,
} from './helpers/harness.mjs';

test('missing capabilities are named and do not invent support', () => {
  const denied = modelCapabilities({ providerId: 'anthropic', model: 'claude-sonnet-4.6', wire: 'anthropic', listedTools: false, listedImages: false });
  assert.deepEqual(capabilityGaps(denied), ['no tool support', 'no image support']);
  const unknown = modelCapabilities({ providerId: 'ollama', model: 'local-writer' });
  assert.deepEqual(capabilityGaps(unknown), ['an unknown context window']);
  assert.deepEqual(capabilityGaps(modelCapabilities({ providerId: 'anthropic', model: 'claude-sonnet-4.6', wire: 'anthropic' })), []);
});

test('a model capability is catalog evidence, a tested family override, or an explicit unknown', () => {
  const claude = modelCapabilities({ providerId: 'anthropic', model: 'claude-sonnet-4.6', wire: 'anthropic' });
  assert.deepEqual(claude.context, { value: 200_000, source: 'family' });
  assert.deepEqual(claude.output, { value: 32_000, source: 'family' });
  assert.equal(claude.images.value, true);
  assert.deepEqual(claude.cache, { value: true, source: 'family' });
  assert.ok(claude.reasoning.tiers.length);
  assert.equal(claude.reasoning.source, 'family');
  assert.deepEqual(modelCapabilities({ providerId: 'anthropic', model: 'claude-3-5-sonnet', wire: 'anthropic' }).output, { value: 8_192, source: 'family' });
  const listed = modelCapabilities({ providerId: 'anthropic', model: 'claude-sonnet-4.6', wire: 'anthropic', listedContext: 50_000, listedOutput: 4_000, listedTools: false, listedImages: false, listedEfforts: ['low', 'high'] });
  assert.deepEqual(listed.context, { value: 50_000, source: 'catalog' });
  assert.deepEqual(listed.output, { value: 4_000, source: 'catalog' });
  assert.deepEqual(listed.tools, { value: false, source: 'catalog' });
  assert.deepEqual(listed.images, { value: false, source: 'catalog' });
  assert.deepEqual(listed.reasoning.tiers, ['low', 'high']);
  assert.equal(listed.reasoning.source, 'catalog');
  assert.deepEqual(modelCapabilities({ providerId: 'openai', model: 'gpt-5' }).context, { value: 400_000, source: 'family' });
  assert.deepEqual(modelCapabilities({ providerId: 'openai', model: 'gpt-4o' }).context, { value: 128_000, source: 'family' });
  assert.equal(modelCapabilities({ providerId: 'openai', model: 'gpt-5' }).streamingUsage.value, true);
  const unknown = modelCapabilities({ providerId: 'ollama', model: 'local-writer' });
  assert.deepEqual(unknown.context, { value: null, source: 'unknown' });
  assert.deepEqual(unknown.output, { value: null, source: 'unknown' });
  assert.deepEqual(unknown.images, { value: null, source: 'unknown' });
  assert.deepEqual(unknown.streamingUsage, { value: null, source: 'unknown' });
  assert.deepEqual(unknown.cache, { value: null, source: 'unknown' });
  assert.equal(unknown.reasoning.source, 'unknown');
  assert.deepEqual(modelCapabilities({ providerId: 'cline', model: 'x-ai/grok-4' }).context, { value: 256_000, source: 'family' });
  assert.equal(modelCapabilities({ providerId: 'custom-1', model: 'kimi-k3' }).streamingUsage.value, true);
});

test('providers need a key unless they are local or a custom endpoint, which the credential describes', () => {
  assert.equal(resolveProvider('anthropic', {}), null);
  assert.equal(resolveProvider('anthropic', { anthropic: {} }), null, 'a key is required');
  assert.equal(resolveProvider('ollama', { ollama: {} })?.root, 'http://localhost:11434/v1', 'local servers need no key');
  const keyless = resolveProvider('custom-1', { 'custom-1': { name: 'Gateway', baseUrl: 'https://llm.example/v1' } });
  assert.equal(keyless?.keyless, true, 'a custom endpoint without a key saved is still configured');
  assert.equal(resolveProvider('custom-2', { 'custom-2': { key: 'k', name: 'Gateway' } }), null, 'a custom endpoint without an address is not');
  const custom = resolveProvider('custom-1', { 'custom-1': { name: 'Gateway', wire: 'anthropic', baseUrl: 'https://llm.example/v1/' } });
  assert.equal(custom?.root, 'https://llm.example/v1', 'the saved address is the root, trailing slash dropped');
  assert.equal(custom?.wire, 'anthropic', 'the saved wire decides the protocol');
  assert.equal(custom?.name, 'Gateway', 'the saved name is the provider name');
  const native = nativeProviderCredentials({ 'custom-1': { key: 'k', baseUrl: 'https://llm.example/v1', name: 'Anthropic Gateway', wire: 'anthropic' } });
  assert.deepEqual(native['custom-1'], { key: 'k', baseUrl: 'https://llm.example/v1', name: 'Anthropic Gateway', wire: 'anthropic' });
  assert.equal(resolveProvider('custom-1', native)?.wire, 'anthropic', 'the IPC adapter preserves custom Anthropic endpoints');
  assert.equal(resolveProvider('custom-9', { 'custom-9': { key: 'k', name: 'vLLM', baseUrl: 'http://localhost:8000/v1' } })?.keyless, undefined, 'a keyed custom endpoint is not keyless');
  assert.equal(resolveProvider('custom', { custom: { key: 'k', baseUrl: 'https://llm.example/v1' } }), null, 'the create sentinel never resolves');
  assert.equal(resolveProvider('attacker', { attacker: { key: 'k', baseUrl: 'https://evil.example' } }), null, 'an arbitrary id is not a provider');
  assert.deepEqual(effortTiers('anthropic', 'claude-3-5-haiku-latest'), [], 'pre-3.7 Claude has no thinking');
  assert.ok(effortTiers('anthropic', 'claude-sonnet-4-5').includes('high'));
  assert.deepEqual(effortTiers('openai', 'gpt-4o'), []);
  assert.deepEqual(effortTiers('custom-1', 'anthropic/claude-sonnet-4-6'), ['minimal', 'low', 'medium', 'high'], 'a custom gateway recognizes vendor-prefixed reasoning models');
  assert.deepEqual(effortTiers('custom-9', 'openai/gpt-5.4'), ['minimal', 'low', 'medium', 'high']);
  assert.deepEqual(effortTiers('custom-1', 'gpt-4.1'), [], 'a custom endpoint does not claim efforts for non-reasoning models');
  assert.deepEqual(effortTiers('openrouter', 'moonshotai/kimi-k3.1-pro', 'openai', undefined, ['max', 'high', 'low', 'none']), ['none', 'low', 'high', 'max'], 'a catalog’s own list replaces the family fallback');
  assert.deepEqual(effortTiers('openrouter', 'moonshotai/kimi-k3.1-pro', 'openai', undefined, []), [], 'an empty catalog list is authoritative too');
  assert.deepEqual(effortTiers('custom-1', 'moonshotai/kimi-k3.1-pro', 'openai', true), ['low', 'high', 'max'], 'Kimi K3.1 Pro takes Moonshot levels, not the gateway four');
  assert.deepEqual(effortTiers('custom-1', 'moonshotai/kimi-k3.1-pro-highspeed'), ['low', 'high', 'max']);
  assert.deepEqual(effortTiers('custom-1', 'moonshotai/kimi-k2.8-preview'), ['low', 'high', 'max']);
  assert.deepEqual(effortTiers('custom-1', 'moonshotai/kimi-k2.6'), ['minimal', 'low', 'medium', 'high'], 'older Kimi on a custom gateway keeps the generic list');
  assert.deepEqual(effortTiers('custom-1', 'claude-sonnet-4-5', 'anthropic'), ['none', 'low', 'medium', 'high', 'xhigh', 'max'], 'an Anthropic-wire endpoint keeps thinking budgets');
  assert.deepEqual(effortTiers('anthropic', 'claude-opus-5-5'), ['low', 'medium', 'high', 'xhigh', 'max'], 'Opus 5.5 always thinks, so None is not a level');
  assert.deepEqual(effortTiers('anthropic', 'claude-sonnet-5'), ['none', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(effortTiers('anthropic', 'claude-opus-4-6'), ['none', 'low', 'medium', 'high', 'max'], '4.6 has no xhigh');
  assert.deepEqual(effortTiers('anthropic', 'claude-haiku-4-5-20251001'), ['none', 'low', 'medium', 'high', 'xhigh', 'max'], 'a budget family keeps every budget tier');
  assert.deepEqual(effortTiers('nvidia', 'openai/gpt-oss-120b'), ['low', 'medium', 'high'], 'NIM gpt-oss takes reasoning_effort');
  assert.deepEqual(effortTiers('nvidia', 'nvidia/nemotron-3.5-super'), ['none', 'high'], 'a NIM hybrid thinker is a switch');
  assert.deepEqual(effortTiers('nvidia', 'meta/llama-3.3-70b-instruct'), [], 'a plain NIM model has no effort');
  assert.deepEqual(effortTiers('cline', 'anthropic/claude-haiku-5.5'), ['none', 'low', 'medium', 'high', 'xhigh'], 'the Cline API routes reasoning');
  assert.deepEqual(effortTiers('cline', 'openai/gpt-6.1-sol'), ['none', 'low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(effortTiers('cline', 'upstage/solar-mini4'), [], 'a non-reasoning model behind a gateway has none');
  assert.deepEqual(effortTiers('kilo', 'anthropic/claude-sonnet-4.6'), ['none', 'low', 'medium', 'high', 'xhigh'], 'the Kilo API routes reasoning');
  assert.deepEqual(effortTiers('kilo', 'kilo-auto/frontier'), ['none', 'low', 'medium', 'high', 'xhigh'], 'a Kilo auto router still offers effort');
  assert.deepEqual(effortTiers('kilo', 'upstage/solar-mini4'), [], 'a non-reasoning model behind Kilo has none');
});

test('catalog preserves a listed input limit and unknown prices', async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes('/models')) return Response.json({ data: [
      { id: 'claude-sonnet-5', max_input_tokens: 1_000_000, pricing: { prompt: '0.000003' } },
      { id: 'claude-haiku-5', context_length: -1, max_input_tokens: 500_000, pricing: { prompt: '0', completion: '0' } },
      { id: 'claude-opus-5', pricing: { prompt: '-1', completion: '0.000015' } },
      { id: 'claude-tiny-5', pricing: { prompt: '0.0000000001', completion: '0' } },
    ] });
    throw new Error('Unexpected request');
  };
  const { instance } = host(fetchImpl, new SessionStore(await seededStore()));
  const { models } = await instance.listProviderModels('anthropic');
  const find = (name) => models.find((model) => model.modelId === `anthropic/${name}`);
  assert.equal(find('claude-sonnet-5').contextLimit, 1_000_000);
  assert.equal(find('claude-haiku-5').contextLimit, 500_000);
  assert.deepEqual(find('claude-sonnet-5').cost, { input: '3', currency: 'USD' });
  assert.deepEqual(find('claude-haiku-5').cost, { input: '0', output: '0', currency: 'USD' });
  assert.deepEqual(find('claude-opus-5').cost, { output: '15', currency: 'USD' });
  assert.deepEqual(find('claude-tiny-5').cost, { input: '0.0001', output: '0', currency: 'USD' }, 'a very small nonzero price stays nonzero');
});

test('D4.15: built-in first-party prices cover known families and leave gateways unknown', () => {
  assert.deepEqual(builtInPrice('anthropic', 'claude-sonnet-4-5-20250929'), { input: '3', output: '15', cached: '0.30', cacheWrite: '3.75', currency: 'USD' });
  assert.equal(builtInPrice('anthropic', 'claude-sonnet-9').output, '15', 'a newer family member inherits the family rate');
  assert.equal(builtInPrice('anthropic', 'claude-opus-9').input, '15');
  assert.equal(builtInPrice('anthropic', 'claude-haiku-9').input, '1');
  assert.equal(builtInPrice('openai', 'gpt-5.5-pro').output, '120');
  assert.equal(builtInPrice('openai', 'gpt-5.6').input, '1.25');
  assert.equal(builtInPrice('openai', 'gpt-5.5-mini').input, '0.25');
  assert.equal(builtInPrice('google', 'gemini-3-pro').input, '1.25');
  assert.equal(builtInPrice('google', 'gemini-3-flash').input, '0.30');
  assert.equal(builtInPrice('anthropic', 'claude-test'), null, 'an unknown family is not priced');
  assert.equal(builtInPrice('openrouter', 'anthropic/claude-sonnet-4'), null, 'a gateway supplies its own listing');
  assert.equal(builtInPrice('custom-1', 'gpt-5'), null);
});

test('D4.15: a user price wins over a catalog row, and cached legs still come from the catalog', () => {
  assert.deepEqual(mergeModelCost({ input: '1', output: '2', currency: 'USD' }, { input: '3', output: '15', cached: '0.30', cacheWrite: '3.75', currency: 'USD' }), { input: '1', output: '2', cached: '0.30', cacheWrite: '3.75', currency: 'USD' });
  assert.deepEqual(mergeModelCost(null, { input: '3', output: '15', currency: 'USD' }), { input: '3', output: '15', currency: 'USD' });
  assert.equal(mergeModelCost(null, null), null);
});

test('D4.15: direct provider models get built-in prices and a user price wins', async (t) => {
  const directory = await seededStore();
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value.includes('api.anthropic.com') && value.includes('/models')) {
      return Response.json({ data: [
        { id: 'claude-sonnet-9' },
        { id: 'claude-haiku-9', pricing: { prompt: '0.0000005', completion: '0.0000025' } },
      ] });
    }
    if (value.includes('api.openai.com') && value.includes('/models')) return Response.json({ data: [{ id: 'gpt-5.5' }] });
    throw new Error(`Unexpected request: ${value}`);
  };
  const instance = new HarnessHost(() => {}, new SessionStore(directory), fetchImpl);
  t.after(() => instance.stop());
  instance.setCredentials({ anthropic: { key: 'sk-ant-test-key' }, openai: { key: 'sk-openai-test-key' } });
  await instance.modelLibraryPut({ providerId: 'anthropic', model: 'claude-sonnet-9' });
  await instance.modelLibraryPut({ providerId: 'anthropic', model: 'claude-haiku-9' });
  await instance.modelLibraryPut({ providerId: 'openai', model: 'gpt-5.5' });
  let { models } = await instance.listModels();
  const find = (id) => models.find((model) => model.modelId === id);
  assert.deepEqual(find('anthropic/claude-sonnet-9').cost, { input: '3', output: '15', cached: '0.30', cacheWrite: '3.75', currency: 'USD' }, 'the built-in family price fills an unpriced first-party listing');
  assert.deepEqual(find('anthropic/claude-haiku-9').cost, { input: '0.5', output: '2.5', currency: 'USD' }, 'a live listing wins over the built-in');
  assert.deepEqual(find('openai/gpt-5.5').cost, { input: '1.25', output: '10', cached: '0.125', currency: 'USD' });
  await instance.modelLibraryPut({ providerId: 'anthropic', model: 'claude-sonnet-9', cost: { input: '1', output: '2', currency: 'USD' } });
  ({ models } = await instance.listModels(true));
  assert.deepEqual(find('anthropic/claude-sonnet-9').cost, { input: '1', output: '2', cached: '0.30', cacheWrite: '3.75', currency: 'USD' }, 'the user price wins and keeps cached rates');
});

test('D4.16: foreign tool-call ids are normalized at the wire boundary and stay paired', () => {
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'go' }] },
    { role: 'assistant', text: '', toolCalls: [
      { id: 'toolu_01ABC', name: 'read_file', input: { path: 'a' } },
      { id: 'call:foreign/1', name: 'bash', input: { command: 'ls' } },
    ] },
    { role: 'tool', results: [
      { id: 'toolu_01ABC', name: 'read_file', output: 'a' },
      { id: 'call:foreign/1', name: 'bash', output: 'b' },
    ] },
  ];
  const safe = safeToolIds(messages);
  assert.equal(safe[1].toolCalls[0].id, 'toolu_01ABC', 'a provider-safe id is unchanged');
  assert.equal(safe[1].toolCalls[1].id, 'glitter_tool_1');
  assert.equal(safe[2].results[1].id, 'glitter_tool_1', 'the result follows its call');
  assert.equal(messages[1].toolCalls[1].id, 'call:foreign/1', 'the saved history is not mutated');
  const unchanged = [{ role: 'user', content: [{ type: 'text', text: 'go' }] }];
  assert.equal(safeToolIds(unchanged), unchanged, 'a safe history keeps its identity for the cache prefix');
  // A replacement never collides with an id already in the history.
  const collision = safeToolIds([
    { role: 'assistant', text: '', toolCalls: [{ id: 'glitter_tool_1', name: 'a', input: {} }, { id: 'bad id', name: 'b', input: {} }] },
    { role: 'tool', results: [{ id: 'glitter_tool_1', name: 'a', output: 'x' }, { id: 'bad id', name: 'b', output: 'y' }] },
  ]);
  assert.equal(collision[0].toolCalls[1].id, 'glitter_tool_2');
  // Every wire builder carries the same normalized pairing.
  const anthropic = anthropicMessages(messages);
  const anthropicCall = anthropic[1].content.find((block) => block.type === 'tool_use' && block.name === 'bash');
  const anthropicResult = anthropic[2].content.find((block) => block.type === 'tool_result' && block.tool_use_id === anthropicCall.id);
  assert.ok(anthropicResult, 'Anthropic keeps call/result pairing');
  const openai = openAiMessages({ stable: 's', volatile: '' }, messages);
  const openaiCall = openai.find((message) => message.tool_calls)?.tool_calls.find((entry) => entry.function.name === 'bash');
  assert.ok(openai.some((message) => message.role === 'tool' && message.tool_call_id === openaiCall.id), 'OpenAI keeps call/result pairing');
  const responses = responsesInput(messages);
  const functionCall = responses.find((entry) => entry.type === 'function_call' && entry.name === 'bash');
  assert.ok(responses.some((entry) => entry.type === 'function_call_output' && entry.call_id === functionCall.call_id), 'Responses keeps call/result pairing');
  assert.match(JSON.stringify(anthropic), /glitter_tool_1/);
  assert.doesNotMatch(JSON.stringify(openai), /call:foreign/);
  assert.doesNotMatch(JSON.stringify(responses), /call:foreign/);
});

test('configured turn cap stops further model calls and reports the cap', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([() => toolReply('tu_1', 'read_file', { path: 'hello.txt' })]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  instance.setLimits({ maxSteps: 1 });
  const started = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId: started.sessionId, text: 'Read the file' });
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(calls.length, 1);
  assert.ok(events.some(({ event, payload }) => event === 'agentNotice' && /stopped after 1 steps/.test(payload.message)));
});

test('each call names the model that serves it, outside the cached prefix', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([() => textReply('Hello.')]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  await instance.sendTurn({ sessionId, text: 'which model are you?' });
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(calls[0].body.system[0].cache_control.type, 'ephemeral');
  assert.doesNotMatch(calls[0].body.system[0].text, /Serving model/, 'the identity line stays out of the cached prefix');
  assert.match(calls[0].body.system.at(-1).text, /Serving model: claude-sonnet-9 \(provider: Anthropic\)/);
});

test('OpenAI-compatible providers stream text and tool calls through the same loop', async () => {
  const root = await workspace();
  const bodies = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'grok-3-mini' }, { id: 'grok-2-image' }] });
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) {
      return sse([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'list_files', arguments: '{"pat' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'tern":"*.txt"}' } }] }, finish_reason: 'tool_calls' }] },
        { usage: { prompt_tokens: 50, completion_tokens: 5 }, choices: [] },
        '[DONE]',
      ]);
    }
    return sse([{ choices: [{ delta: { content: 'Found hello.txt.' }, finish_reason: 'stop' }] }, '[DONE]']);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ xai: { key: 'xai-test' } });
  const listed = await instance.listProviderModels('xai');
  assert.ok(!listed.models.some((model) => /image/.test(model.modelId)), 'non-chat models are filtered out');
  assert.deepEqual(listed.models.find((model) => model.modelId === 'xai/grok-3-mini').reasoningEfforts, ['low', 'high']);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'xai/grok-3-mini', effort: 'low' });
  await instance.sendTurn({ sessionId, text: 'list text files' });
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(bodies[0].reasoning_effort, 'low');
  assert.equal(bodies[0].max_tokens, 13_107, 'the gateway receives the reserve for its known window');
  assert.equal(bodies[0].tools[0].type, 'function');
  assert.equal(bodies[1].messages.at(-1).role, 'tool');
  assert.match(bodies[1].messages.at(-1).content, /hello\.txt/);
  assert.equal(events.filter(({ payload }) => payload.item?.kind === 'agentMessage').at(-1).payload.item.text, 'Found hello.txt.');
});

test('OpenAI runs on the Responses API and carries encrypted reasoning across tool calls', async () => {
  const root = await workspace();
  const requests = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'gpt-5' }, { id: 'text-embedding-3-large' }] });
    requests.push({ url: String(url), body: JSON.parse(init.body) });
    if (requests.length === 1) {
      return sse([
        { type: 'response.created', response: {} },
        { type: 'response.output_item.added', item: { type: 'reasoning', id: 'rs_1' } },
        { type: 'response.reasoning_summary_text.delta', delta: 'Look for text files.' },
        { type: 'response.output_item.done', item: { type: 'reasoning', id: 'rs_1', encrypted_content: 'enc-1', summary: [{ type: 'summary_text', text: 'Look for text files.' }] } },
        { type: 'response.output_item.added', item: { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'list_files' } },
        { type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '{"pattern":' },
        { type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '"*.txt"}' },
        { type: 'response.output_item.done', item: { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'list_files', arguments: '{"pattern":"*.txt"}' } },
        { type: 'response.completed', response: { usage: { input_tokens: 50, output_tokens: 5, input_tokens_details: { cached_tokens: 20 } } } },
      ]);
    }
    return sse([
      { type: 'response.output_text.delta', delta: 'Found hello.txt.' },
      { type: 'response.completed', response: { usage: { input_tokens: 80, output_tokens: 4 } } },
    ]);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ openai: { key: 'sk-openai-test' } });
  const listed = await instance.listProviderModels('openai');
  assert.ok(!listed.models.some((model) => /embedding/.test(model.modelId)), 'non-chat models are filtered out');
  assert.deepEqual(listed.models.find((model) => model.modelId === 'openai/gpt-5').reasoningEfforts, ['minimal', 'low', 'medium', 'high']);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'openai/gpt-5', effort: 'low' });
  await instance.sendTurn({ sessionId, text: 'list text files' });
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(requests[0].url, 'https://api.openai.com/v1/responses');
  assert.deepEqual(requests[0].body.reasoning, { effort: 'low', summary: 'auto' });
  assert.equal(requests[0].body.store, false);
  assert.equal(requests[0].body.max_output_tokens, 32_000, 'Responses receives the same bounded reserve');
  assert.deepEqual(requests[0].body.include, ['reasoning.encrypted_content']);
  assert.match(requests[0].body.prompt_cache_key, /^glitter-[0-9a-f]{32}$/, 'a thread routes its prompt cache by one key');
  assert.equal(requests[1].body.prompt_cache_key, requests[0].body.prompt_cache_key, 'every call in the thread sends the same key');
  assert.ok(!requests[0].body.prompt_cache_key.includes(sessionId.replace(/^h-/, '').slice(0, 8)), 'the key is not the session id');
  assert.ok(requests[0].body.tools.some((tool) => tool.type === 'function' && tool.name === 'list_files'));
  const input = requests[1].body.input;
  assert.deepEqual(input.find((item) => item.type === 'reasoning'), { type: 'reasoning', id: 'rs_1', encrypted_content: 'enc-1', summary: [{ type: 'summary_text', text: 'Look for text files.' }] }, 'the reasoning item goes back verbatim');
  assert.equal(input.find((item) => item.type === 'function_call').call_id, 'call_1');
  assert.match(input.find((item) => item.type === 'function_call_output').output, /hello\.txt/);
  assert.ok(events.some(({ payload }) => payload.item?.kind === 'reasoning' && /text files/.test(payload.item.text ?? '')), 'the summary shows as reasoning');
  assert.equal(events.filter(({ payload }) => payload.item?.kind === 'agentMessage').at(-1).payload.item.text, 'Found hello.txt.');
  const call = events.filter(({ event }) => event === 'modelCall').at(0);
  assert.equal(call.payload.call.cachedTokens, 20, 'cached input is counted apart');
});

test('a thinking model behind DeepSeek sees its reasoning again inside the tool loop', async () => {
  const root = await workspace();
  const bodies = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'deepseek-reasoner' }] });
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) {
      return sse([
        { choices: [{ delta: { reasoning_content: 'Check the files first.' } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'list_files', arguments: '{"pattern":"*.txt"}' } }] }, finish_reason: 'tool_calls' }] },
        '[DONE]',
      ]);
    }
    return sse([{ choices: [{ delta: { content: 'Done.' }, finish_reason: 'stop' }] }, '[DONE]']);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ deepseek: { key: 'ds-test' } });
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'deepseek/deepseek-reasoner' });
  await instance.sendTurn({ sessionId, text: 'list text files' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const assistant = bodies[1].messages.find((message) => message.role === 'assistant');
  assert.equal(assistant.reasoning_content, 'Check the files first.');
  events.length = 0;
  await instance.sendTurn({ sessionId, text: 'and again' });
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.ok(bodies.at(-1).messages.filter((message) => message.role === 'assistant').every((message) => message.reasoning_content === undefined), 'an earlier turn’s reasoning is not sent');
});

test('a Gemini thought signature comes back with its function call', async () => {
  const root = await workspace();
  const bodies = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'models/gemini-3-pro' }] });
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) {
      return sse([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'list_files', arguments: '{"pattern":"*.txt"}' }, extra_content: { google: { thought_signature: 'gsig' } } }] }, finish_reason: 'tool_calls' }] },
        '[DONE]',
      ]);
    }
    return sse([{ choices: [{ delta: { content: 'Done.' }, finish_reason: 'stop' }] }, '[DONE]']);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ google: { key: 'g-test' } });
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'google/gemini-3-pro' });
  await instance.sendTurn({ sessionId, text: 'list text files' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const call = bodies[1].messages.find((message) => message.role === 'assistant').tool_calls[0];
  assert.deepEqual(call.extra_content, { google: { thought_signature: 'gsig' } });
});

test('custom OpenAI-compatible gateways expose and send reasoning effort', async () => {
  const root = await workspace();
  const bodies = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models')) return Response.json({ data: [
      { id: 'anthropic/claude-sonnet-4-6' },
      { id: 'openai/gpt-5.4' },
      { id: 'moonshotai/kimi-k3.1-pro', display_name: 'MoonshotAI: Kimi K3.1 Pro', capabilities: { reasoning: true } },
      { id: 'openai/gpt-4.1', capabilities: { reasoning: false } },
      { id: 'moonshotai/kimi-k3.1-flash' },
    ] });
    bodies.push(JSON.parse(init.body));
    return sse([{ choices: [{ delta: { content: 'Done.' }, finish_reason: 'stop' }] }, { choices: [], usage: { prompt_tokens: 4000, completion_tokens: 12, prompt_tokens_details: { cached_tokens: 1000 } } }, '[DONE]']);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ 'custom-1': { key: 'sk-zenmux-test', name: 'ZenMux', baseUrl: 'https://zenmux.ai/api/v1' } });
  const listed = await instance.listProviderModels('custom-1');
  assert.deepEqual(listed.models[0].reasoningEfforts, ['minimal', 'low', 'medium', 'high']);
  assert.equal(listed.models[0].defaultReasoningEffort, 'medium');
  assert.deepEqual(listed.models.find((model) => model.modelId === 'custom-1/moonshotai/kimi-k3.1-pro').reasoningEfforts, ['low', 'high', 'max'], 'Kimi K3.1 Pro offers Moonshot levels');
  assert.equal(listed.models.find((model) => model.modelId === 'custom-1/moonshotai/kimi-k3.1-pro').defaultReasoningEffort, 'max');
  assert.deepEqual(listed.models.find((model) => model.modelId === 'custom-1/moonshotai/kimi-k3.1-flash').reasoningEfforts, ['low', 'high', 'max'], 'the Kimi K3 id shape wins without metadata');
  assert.deepEqual(listed.models.find((model) => model.modelId === 'custom-1/openai/gpt-4.1').reasoningEfforts, [], 'non-reasoning models keep the picker hidden');
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'custom-1/moonshotai/kimi-k3.1-pro', effort: 'high' });
  await instance.sendTurn({ sessionId, text: 'hello' });
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(bodies[0].reasoning_effort, 'high');
  assert.equal(bodies[0].reasoning, undefined, 'custom gateways use the documented reasoning_effort field');
  assert.deepEqual(bodies[0].stream_options, { include_usage: true }, 'ZenMux reports usage only when the stream asks for it');
  const call = events.find(({ event, payload }) => event === 'modelCall' && payload.sessionId === sessionId).payload.call;
  assert.equal(call.inputTokens, 4000);
  assert.equal(call.cachedTokens, 1000);
  assert.equal(call.outputTokens, 12);
  const stale = await instance.startSession({ workspaceRoot: root, modelId: 'custom-1/moonshotai/kimi-k3.1-pro', effort: 'medium' });
  await instance.sendTurn({ sessionId: stale.sessionId, text: 'again' });
  await until(events, ({ event, payload }) => event === 'turnCompleted' && payload.sessionId === stale.sessionId);
  assert.equal(bodies.at(-1).reasoning_effort, 'max', 'a level Kimi K3.1 Pro does not accept is sent as max');
});

test('Meta Model API discovers chat models and streams a turn with usage', async () => {
  const root = await workspace();
  const requests = [];
  const fetchImpl = async (url, init) => {
    const endpoint = String(url);
    assert.equal(init.headers.authorization, 'Bearer LLM_1234_test-key');
    if (endpoint === 'https://api.meta.ai/v1/models') {
      const ids = ['muse-spark-1.3', 'muse-spark-1.3-contributor', 'muse-ember-1.1', 'muse-image-1.0', 'muse-voice-transcribe-1.0', 'sam-3.1'];
      return Response.json({ object: 'list', data: ids.map((id) => ({ id, object: 'model', owned_by: 'meta', created: 1 })) });
    }
    assert.equal(endpoint, 'https://api.meta.ai/v1/chat/completions');
    requests.push(JSON.parse(init.body));
    return sse([
      { choices: [{ index: 0, delta: { content: 'Ready.' }, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 100, completion_tokens: 12 } },
      '[DONE]',
    ]);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ meta: { key: 'LLM_1234_test-key' } });
  const { models } = await instance.listProviderModels('meta');
  assert.deepEqual(models.map(({ modelId }) => modelId), ['meta/muse-spark-1.3', 'meta/muse-spark-1.3-contributor', 'meta/muse-ember-1.1']);
  assert.equal(models[0].contextLimit, 1_048_576);
  assert.deepEqual(models[0].reasoningEfforts, ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(models[0].defaultReasoningEffort, 'high');
  assert.deepEqual(models[1].reasoningEfforts, ['minimal', 'low', 'medium', 'high', 'xhigh']);
  assert.equal(models[2].defaultReasoningEffort, 'max');

  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: models[0].modelId, effort: 'max' });
  await instance.sendTurn({ sessionId, text: 'Say ready' });
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, 'muse-spark-1.3');
  assert.equal(requests[0].reasoning_effort, 'max');
  assert.equal(requests[0].stream, true);
  assert.deepEqual(requests[0].stream_options, { include_usage: true });
  assert.equal(events.filter(({ payload }) => payload.item?.kind === 'agentMessage').at(-1).payload.item.text, 'Ready.');
  const { call } = events.find(({ event, payload }) => event === 'modelCall' && payload.sessionId === sessionId).payload;
  assert.equal(call.inputTokens, 100);
  assert.equal(call.outputTokens, 12);
});

test('NVIDIA NIM lists its chat models and runs a tool-call turn over the OpenAI wire', async () => {
  const root = await workspace();
  const requests = [];
  const fetchImpl = async (url, init) => {
    if (String(url) === 'https://integrate.api.nvidia.com/v1/models') {
      return Response.json({ object: 'list', data: ['nvidia/nv-embedqa-mistral-7b-v2', 'nvidia/nemotron-3.5-content-safety', 'nvidia/nemotron-4-340b-reward', 'nvidia/nemotron-parse', 'z-ai/glm-5.3-flash', 'moonshotai/kimi-k2.6', 'openai/gpt-oss-20b'].map((id) => ({ id, object: 'model', owned_by: id.split('/')[0] })) });
    }
    const body = JSON.parse(init.body);
    requests.push({ url: String(url), headers: init.headers, body });
    if (body.model === 'openai/gpt-oss-20b') return new Response(JSON.stringify({ status: 403, title: 'Forbidden', detail: 'Authorization failed' }), { status: 403, headers: { 'content-type': 'application/problem+json' } });
    if (requests.length === 1) {
      return sse([
        { choices: [{ delta: { role: 'assistant', reasoning_content: 'Listing first.' } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'chatcmpl-tool-1', type: 'function', function: { name: 'list_files', arguments: '{"pattern":' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"*.txt"}' } }] }, finish_reason: 'tool_calls' }] },
        '[DONE]',
      ]);
    }
    return sse([{ choices: [{ delta: { content: 'There is hello.txt.' }, finish_reason: 'stop' }] }, '[DONE]']);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ nvidia: { key: 'nvapi-test-key' } });
  const listed = await instance.listProviderModels('nvidia');
  assert.deepEqual(listed.models.map((model) => model.modelId), ['nvidia/z-ai/glm-5.3-flash', 'nvidia/moonshotai/kimi-k2.6', 'nvidia/openai/gpt-oss-20b'], 'embedding, safety, reward and parsing models are left out');
  assert.equal(listed.models[0].description, 'NVIDIA NIM');
  assert.deepEqual(listed.models.find((model) => model.modelId === 'nvidia/openai/gpt-oss-20b').reasoningEfforts, ['low', 'medium', 'high']);
  assert.deepEqual(listed.models.find((model) => model.modelId === 'nvidia/moonshotai/kimi-k2.6').reasoningEfforts, ['none', 'high'], 'Kimi K2.6 thinks behind a template switch');
  assert.equal(listed.models.find((model) => model.modelId === 'nvidia/moonshotai/kimi-k2.6').defaultReasoningEffort, 'high');

  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'nvidia/moonshotai/kimi-k2.6' });
  await instance.sendTurn({ sessionId, text: 'list text files' });
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(requests[0].url, 'https://integrate.api.nvidia.com/v1/chat/completions');
  assert.equal(requests[0].headers.authorization, 'Bearer nvapi-test-key');
  assert.equal(requests[0].body.model, 'moonshotai/kimi-k2.6', 'the provider prefix is stripped, the org prefix kept');
  assert.equal(requests[0].body.stream, true);
  assert.equal(requests[0].body.stream_options, undefined, 'NIM rejects fields its schema does not list');
  assert.equal(requests[0].body.chat_template_kwargs, undefined, 'the template switch is sent only once a level is picked');
  assert.equal(requests[0].body.tools[0].type, 'function');
  assert.equal(requests[1].body.messages.at(-1).role, 'tool');
  assert.equal(requests[1].body.messages.at(-1).tool_call_id, 'chatcmpl-tool-1');
  assert.match(requests[1].body.messages.at(-1).content, /hello\.txt/);
  assert.equal(events.filter(({ payload }) => payload.item?.kind === 'agentMessage').at(-1).payload.item.text, 'There is hello.txt.');

  events.length = 0;
  await instance.setEffort(sessionId, 'none');
  await instance.sendTurn({ sessionId, text: 'quickly' });
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.deepEqual(requests.at(-1).body.chat_template_kwargs, { thinking: false, enable_thinking: false }, 'None turns a hybrid thinker off');
  assert.equal(requests.at(-1).body.reasoning_effort, undefined);

  events.length = 0;
  await instance.setModel({ sessionId, modelId: 'nvidia/openai/gpt-oss-20b' });
  await instance.sendTurn({ sessionId, text: 'again' });
  const failed = await until(events, ({ event }) => event === 'turnCompleted');
  assert.match(failed.payload.outcome.params.error.message, /NVIDIA NIM returned 403: Authorization failed\. Check the key/, 'a problem+json error reads as its detail');
});

test('the Cline API lists its models and keeps each vendor prefix in the request', async () => {
  const root = await workspace();
  const requests = [];
  const fetchImpl = async (url, init) => {
    if (String(url) === 'https://api.cline.bot/api/v1/models') {
      return Response.json({ object: 'list', data: ['anthropic/claude-sonnet-5.5', 'anthropic/claude-sonnet-5.5:batch', 'openai/gpt-5.6', 'x-ai/grok-4.7', '~anthropic/claude-sonnet-latest', 'google/lyria-3-pro-preview', 'google/gemini-nano-banana-2.1', 'minimax/minimax-m3.1-flash:free', 'openai/text-embedding-3-large'].map((id) => ({ id, object: 'model', owned_by: id.split('/')[0] })) });
    }
    const body = JSON.parse(init.body);
    requests.push({ url: String(url), headers: init.headers, body });
    return sse([{ choices: [{ delta: { content: 'There is hello.txt.' }, finish_reason: 'stop' }] }, '[DONE]']);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ cline: { key: 'sk-cline-test' } });
  const listed = await instance.listProviderModels('cline');
  assert.deepEqual(listed.models.map((model) => model.modelId).sort(), ['cline/anthropic/claude-sonnet-5.5', 'cline/minimax/minimax-m3.1-flash:free', 'cline/openai/gpt-5.6', 'cline/x-ai/grok-4.7', 'cline/~anthropic/claude-sonnet-latest'], 'the batch tier, the embedding model and the media models are left out');
  assert.equal(listed.models.find((model) => model.modelId === 'cline/anthropic/claude-sonnet-5.5').contextLimit, 200000, 'the window follows the vendor behind the model');
  assert.equal(listed.models.find((model) => model.modelId === 'cline/x-ai/grok-4.7').contextLimit, 256000, 'Cline writes xAI as x-ai');
  assert.equal(listed.models.find((model) => model.modelId === 'cline/~anthropic/claude-sonnet-latest').contextLimit, 200000, 'a rolling alias still names its vendor');
  assert.deepEqual(listed.models.find((model) => model.modelId === 'cline/anthropic/claude-sonnet-5.5').reasoningEfforts, ['none', 'low', 'medium', 'high', 'xhigh'], 'Cline routes reasoning for Claude');

  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'cline/anthropic/claude-sonnet-5.5' });
  await instance.sendTurn({ sessionId, text: 'list text files' });
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(requests[0].url, 'https://api.cline.bot/api/v1/chat/completions');
  assert.equal(requests[0].headers.authorization, 'Bearer sk-cline-test');
  assert.equal(requests[0].body.model, 'anthropic/claude-sonnet-5.5', 'the vendor prefix reaches Cline, the provider prefix does not');
  assert.equal(requests[0].body.reasoning_effort, undefined, 'no effort is sent until one is picked');
  for (const [effort, enabled] of [['high', true], ['none', false]]) {
    await instance.setEffort(sessionId, effort);
    const before = events.filter(({ event }) => event === 'turnCompleted').length;
    await instance.sendTurn({ sessionId, text: `again at ${effort}` });
    await until(events, () => events.filter(({ event }) => event === 'turnCompleted').length > before);
    const body = requests.at(-1).body;
    assert.deepEqual({ effort: body.reasoning_effort, reasoning: body.reasoning }, { effort, reasoning: { enabled } }, `Cline gets the level and the switch at ${effort}`);
  }
  assert.equal(requests[0].body.stream_options, undefined, 'Cline answers usage without being asked');
  assert.equal(events.filter(({ payload }) => payload.item?.kind === 'agentMessage').at(-1).payload.item.text, 'There is hello.txt.');
});

test('the Kilo API lists chat models and sends OpenRouter reasoning', async () => {
  const root = await workspace();
  const requests = [];
  const fetchImpl = async (url, init) => {
    if (String(url) === 'https://ai-gateway.kilo.ai/api/v1/models') {
      const row = (id, extra = {}) => ({ id, object: 'model', name: id, supported_parameters: ['tools', 'temperature'], ...extra });
      return Response.json({ object: 'list', data: [
        row('anthropic/claude-sonnet-4.6', { context_length: 200000, pricing: { prompt: '0.000003', completion: '0.000015' } }),
        row('openai/text-embedding-3-large'),
        row('google/lyria-3-pro-preview'),
        row('google/gemini-nano-banana-2.1'),
        row('google/gemini-3.1-flash-image'),
        row('scaledown/summarize', { supported_parameters: ['temperature'] }),
        row('x-ai/grok-4.7'),
        row('~anthropic/claude-sonnet-latest'),
        row('kilo-auto/frontier', { context_length: 1000000, pricing: { prompt: '-1', completion: '-1' } }),
        row('upstage/solar-mini4'),
      ] });
    }
    const body = JSON.parse(init.body);
    requests.push({ url: String(url), headers: init.headers, body });
    return sse([{ choices: [{ delta: { content: 'There is hello.txt.' }, finish_reason: 'stop' }] }, '[DONE]']);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ kilo: { key: 'eyJ.kilo-test' } });
  const listed = await instance.listProviderModels('kilo');
  assert.deepEqual(listed.models.map((model) => model.modelId).sort(), ['kilo/anthropic/claude-sonnet-4.6', 'kilo/kilo-auto/frontier', 'kilo/upstage/solar-mini4', 'kilo/x-ai/grok-4.7', 'kilo/~anthropic/claude-sonnet-latest'], 'embeddings, media models and models without tools are left out');
  assert.equal(listed.models.find((model) => model.modelId === 'kilo/anthropic/claude-sonnet-4.6').contextLimit, 200000, 'a listed window is kept');
  assert.equal(listed.models.find((model) => model.modelId === 'kilo/x-ai/grok-4.7').contextLimit, 256000, 'Kilo writes xAI as x-ai');
  assert.equal(listed.models.find((model) => model.modelId === 'kilo/~anthropic/claude-sonnet-latest').contextLimit, 200000, 'a rolling alias still names its vendor');
  assert.equal(listed.models.find((model) => model.modelId === 'kilo/kilo-auto/frontier').contextLimit, 1000000);
  assert.equal(listed.models.find((model) => model.modelId === 'kilo/kilo-auto/frontier').cost, null, 'a sentinel price is not shown as a rate');
  assert.deepEqual(listed.models.find((model) => model.modelId === 'kilo/anthropic/claude-sonnet-4.6').cost, { input: '3', output: '15', currency: 'USD' });
  assert.deepEqual(listed.models.find((model) => model.modelId === 'kilo/kilo-auto/frontier').reasoningEfforts, ['none', 'low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(listed.models.find((model) => model.modelId === 'kilo/upstage/solar-mini4').reasoningEfforts, []);

  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'kilo/anthropic/claude-sonnet-4.6' });
  await instance.sendTurn({ sessionId, text: 'list text files' });
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(requests[0].url, 'https://ai-gateway.kilo.ai/api/v1/chat/completions');
  assert.equal(requests[0].headers.authorization, 'Bearer eyJ.kilo-test');
  assert.equal(requests[0].body.model, 'anthropic/claude-sonnet-4.6', 'the vendor prefix reaches Kilo, the provider prefix does not');
  assert.equal(requests[0].body.reasoning, undefined, 'no effort is sent until one is picked');
  assert.equal(requests[0].body.stream_options, undefined, 'Kilo is not asked for stream usage');
  for (const effort of ['high', 'none']) {
    await instance.setEffort(sessionId, effort);
    const before = events.filter(({ event }) => event === 'turnCompleted').length;
    await instance.sendTurn({ sessionId, text: `again at ${effort}` });
    await until(events, () => events.filter(({ event }) => event === 'turnCompleted').length > before);
    const body = requests.at(-1).body;
    assert.deepEqual(body.reasoning, { effort }, `Kilo gets reasoning.effort at ${effort}`);
    assert.equal(body.reasoning_effort, undefined);
  }
  assert.equal(events.filter(({ payload }) => payload.item?.kind === 'agentMessage').at(-1).payload.item.text, 'There is hello.txt.');
});

test('OpenRouter lists each model’s own effort levels and sends the selected one', async () => {
  const root = await workspace();
  const requests = [];
  const fetchImpl = async (url, init) => {
    if (String(url) === 'https://openrouter.ai/api/v1/models') {
      return Response.json({ data: [
        { id: 'moonshotai/kimi-k3.1-pro', name: 'MoonshotAI: Kimi K3.1 Pro', supported_parameters: ['tools'], reasoning: { mandatory: false, default_enabled: true, supported_efforts: ['max', 'high', 'low', 'none'], default_effort: 'max' } },
        { id: 'openai/gpt-5.5-pro', name: 'OpenAI: GPT-5.5 Pro', supported_parameters: ['tools'], reasoning: { supported_efforts: ['high'], default_effort: 'high' } },
        { id: 'meta/muse-spark-open', name: 'Meta: Muse Spark Open', reasoning: { supported_efforts: ['xhigh', 'high', 'medium', 'low'], default_effort: 'medium' } },
        { id: 'recursive/flint-v1.0:free', name: 'Recursive: Flint (free)', reasoning: { mandatory: true } },
        { id: 'anthropic/claude-opus-4.5', name: 'Anthropic: Claude Opus 4.5', reasoning: { mandatory: false } },
        { id: 'acme/any-effort', name: 'Acme Any Effort', reasoning: { supported_efforts: null, default_effort: 'medium' } },
        { id: 'acme/plain-1', name: 'Acme Plain' },
        { id: 'deepseek/deepseek-r1', name: 'DeepSeek R1' },
      ] });
    }
    const body = JSON.parse(init.body);
    requests.push({ url: String(url), headers: init.headers, body });
    return sse([{ choices: [{ delta: { content: 'Done.' }, finish_reason: 'stop' }] }, '[DONE]']);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), new SessionStore(await seededStore()), fetchImpl);
  instance.setCredentials({ openrouter: { key: 'sk-or-test' } });
  const listed = await instance.listProviderModels('openrouter');
  const find = (id) => listed.models.find((model) => model.modelId === id);
  assert.deepEqual(find('openrouter/moonshotai/kimi-k3.1-pro').reasoningEfforts, ['none', 'low', 'high', 'max'], 'the model’s own levels replace the gateway vocabulary');
  assert.equal(find('openrouter/moonshotai/kimi-k3.1-pro').defaultReasoningEffort, 'max', 'the catalog’s default wins');
  assert.deepEqual(find('openrouter/openai/gpt-5.5-pro').reasoningEfforts, ['high'], 'a model with one level offers one level');
  assert.deepEqual(find('openrouter/meta/muse-spark-open').reasoningEfforts, ['low', 'medium', 'high', 'xhigh'], 'the list keeps the app’s tier order');
  assert.deepEqual(find('openrouter/recursive/flint-v1.0:free').reasoningEfforts, [], 'a reasoning block without levels offers no effort control');
  assert.deepEqual(find('openrouter/anthropic/claude-opus-4.5').reasoningEfforts, [], 'an omitted level list suppresses the family fallback');
  assert.deepEqual(find('openrouter/acme/any-effort').reasoningEfforts, ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'], 'a null list accepts every gateway level');
  assert.equal(find('openrouter/acme/any-effort').defaultReasoningEffort, 'medium');
  assert.deepEqual(find('openrouter/acme/plain-1').reasoningEfforts, [], 'a row with no metadata and no known family has none');
  assert.deepEqual(find('openrouter/deepseek/deepseek-r1').reasoningEfforts, ['none', 'low', 'medium', 'high', 'xhigh'], 'the family fallback stays for rows without the block');

  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'openrouter/moonshotai/kimi-k3.1-pro', effort: 'max' });
  await instance.sendTurn({ sessionId, text: 'hello' });
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(requests[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.deepEqual(requests[0].body.reasoning, { effort: 'max' }, 'Max reaches the wire even though the gateway fallback stops at Extra high');
  assert.equal(requests[0].body.model, 'moonshotai/kimi-k3.1-pro');

  await instance.setModel({ sessionId, modelId: 'openrouter/openai/gpt-5.5-pro' });
  await instance.setEffort(sessionId, 'low');
  const before = events.filter(({ event }) => event === 'turnCompleted').length;
  await instance.sendTurn({ sessionId, text: 'again' });
  await until(events, () => events.filter(({ event }) => event === 'turnCompleted').length > before);
  assert.equal(requests.at(-1).body.reasoning, undefined, 'a level the model does not list is not sent');
});

// F1.5 / M9 / M7. A stream that fails after a 200 has no status, so every error
// frame was read as a dropped connection and retried, including ones that can
// never succeed; and nothing bounded the wait for headers or one event's size.
test('a mid-stream error is classified by its own type: overload retries, a bad request does not', () => {
  for (const [kind, code] of [['overloaded_error', 'SERVER'], ['api_error', 'SERVER'], ['rate_limit_error', 'RATE_LIMIT'], ['timeout_error', 'TIMEOUT'], ['authentication_error', 'INVALID_CREDENTIAL'], ['permission_error', 'INVALID_CREDENTIAL'], ['invalid_request_error', 'MALFORMED_RESPONSE'], ['not_found_error', 'MALFORMED_RESPONSE'], ['insufficient_quota', 'MALFORMED_RESPONSE'], ['context_length_exceeded', 'CONTEXT_WINDOW_EXCEEDED']]) {
    assert.equal(classifyStreamError(kind, 'x'), code, kind);
  }
  assert.equal(classifyStreamError('invalid_request_error', 'prompt is too long: 250000 tokens'), 'CONTEXT_WINDOW_EXCEEDED', 'an overflow is still an overflow');
  assert.equal(classifyStreamError(undefined, 'something odd'), undefined, 'an unrecognised frame keeps the old reading');
  assert.equal(classifyProviderFailure(undefined, 'Anthropic: something odd'), 'TRANSPORT');
});

test('a provider that asks for a long wait is honored up to the retry budget', () => {
  assert.equal(parseRetryAfter('60'), 60_000);
  assert.equal(parseRetryAfter('500'), 120_000, 'capped at the budget, not at 20 s');
  assert.equal(parseRetryAfter('0'), 0);
  assert.equal(parseRetryAfter('soon'), undefined);
});

test('an invalid_request_error mid-stream fails the turn at once and is not retried', async () => {
  const root = await workspace();
  let attempts = 0;
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    attempts += 1;
    return sse(errorFrame('invalid_request_error', 'messages.3: tool_use ids must be unique'));
  };
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'hi' });
  const done = await until(events, ({ event }) => event === 'turnCompleted', 8000);
  assert.equal(done.payload.outcome.params.terminal, 'failed');
  assert.equal(attempts, 1, 'a request that can never succeed is not sent again');
  assert.equal(events.some(({ event, payload }) => event === 'agentNotice' && /Retrying/.test(payload.message ?? '')), false);
});

test('an overloaded_error mid-stream is retried and the turn then completes', async () => {
  const root = await workspace();
  let attempts = 0;
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    attempts += 1;
    return attempts === 1 ? sse(errorFrame('overloaded_error', 'Overloaded')) : sse(textReply('here now'));
  };
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'hi' });
  const done = await until(events, ({ event }) => event === 'turnCompleted', 12_000);
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  assert.equal(attempts, 2);
});

test('a provider that takes the connection and never answers times out and is retried', async () => {
  const root = await workspace();
  let attempts = 0;
  const fetchImpl = (url, init) => {
    if (String(url).endsWith('/models?limit=1000')) return Promise.resolve(Response.json({ data: [{ id: 'claude-sonnet-9' }] }));
    attempts += 1;
    if (attempts > 1) return Promise.resolve(sse(textReply('finally')));
    return new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }));
  };
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { headersMs: 150 });
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'hi' });
  const done = await until(events, ({ event }) => event === 'turnCompleted', 12_000);
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  assert.equal(attempts, 2);
  assert.ok(events.some(({ event, payload }) => event === 'agentNotice' && /did not answer within 0s/.test(payload.message ?? '')), 'the notice says what happened');
});

test('one server-sent event larger than the cap is refused instead of buffered without end', async () => {
  const root = await workspace();
  let attempts = 0;
  const chunk = new TextEncoder().encode(`data: ${'x'.repeat(1024 * 1024)}`);
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    attempts += 1;
    let sent = 0;
    return new Response(new ReadableStream({ pull(controller) { if (sent++ < 24) controller.enqueue(sent === 1 ? chunk : new TextEncoder().encode('x'.repeat(1024 * 1024))); else controller.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'hi' });
  const done = await until(events, ({ event }) => event === 'turnCompleted', 12_000);
  assert.equal(done.payload.outcome.params.terminal, 'failed');
  assert.match(done.payload.outcome.params.error.message, /larger than 16 MB/);
  assert.equal(attempts, 1, 'not retried');
});

test('a reply cut off and then retried is shown and saved once', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub([() => cutOff('The answer begins', { type: 'overloaded_error', message: 'Overloaded' }), () => textReply('The whole answer, complete.')]);
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'answer me' });
  await until(events, ({ event }) => event === 'turnCompleted', 12_000);
  assert.equal(calls.length, 2);
  const emitted = replies(events, sessionId);
  assert.equal(new Set(emitted.map(({ payload }) => payload.item.itemId)).size, 1, 'one message item for both attempts');
  const last = emitted.at(-1).payload.item;
  assert.equal(last.status, 'completed');
  assert.equal(last.text, 'The whole answer, complete.');
  const saved = (await store.read(sessionId)).items.filter((item) => item.kind === 'agentMessage');
  assert.equal(saved.length, 1, 'one message in the saved transcript');
  assert.equal(saved[0].text, 'The whole answer, complete.');
  assert.doesNotMatch(JSON.stringify(saved), /begins/, 'the cut-off beginning is gone, not kept as a second message');
});

test('a reply that is cut off and never completes is marked cut off, not finished', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { fetchImpl } = anthropicStub([() => cutOff('Half of the answ', { type: 'invalid_request_error', message: 'bad request' })]);
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'answer me' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'failed');
  const saved = (await store.read(sessionId)).items.filter((item) => item.kind === 'agentMessage');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].status, 'failed', 'not completed');
  assert.equal(saved[0].text, 'Half of the answ', 'what arrived is kept');
  assert.match(saved[0].failureReason, /The reply was cut off: .*bad request/);
});

test('a rate-limited call is retried, and an unconfigured provider fails with what to do', async () => {
  const root = await workspace();
  let attempts = 0;
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    attempts += 1;
    if (attempts === 1) return new Response(JSON.stringify({ error: { message: 'slow down' } }), { status: 429, headers: { 'retry-after': '0' } });
    return sse(textReply('ok now'));
  };
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'hi' });
  const done = await until(events, ({ event }) => event === 'turnCompleted', 8000);
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  assert.equal(attempts, 2, 'the rate limit is retried once and the tool is not replayed');
  assert.ok(events.some(({ event, payload }) => event === 'agentNotice' && /Retrying in 0s/.test(payload.message ?? '')), 'Retry-After replaces the backoff');

  events.length = 0;
  await instance.setModel({ sessionId, modelId: 'openai/gpt-5' });
  await instance.sendTurn({ sessionId, text: 'again' });
  const failed = await until(events, ({ event }) => event === 'turnCompleted');
  assert.match(failed.payload.outcome.params.error.message, /OpenAI has no key\. Add it in Settings → Models/);
});

test('each model call reports its own tokens, finish reason and duration', async () => {
  const root = await workspace();
  const { fetchImpl } = anthropicStub([
    () => toolReply('tu_traj', 'read_file', { path: 'hello.txt' }),
    () => textReply('three lines'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  const { turnId } = await instance.sendTurn({ sessionId, text: 'read hello.txt' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const calls = events.filter(({ event }) => event === 'modelCall').map(({ payload }) => payload);
  assert.deepEqual(calls.map(({ turnId: own }) => own), [turnId, turnId], 'one per call, under the turn that made it');
  assert.deepEqual(calls.map(({ call }) => [call.providerId, call.modelId, call.inputTokens, call.cachedTokens, call.outputTokens, call.stopReason, call.toolCalls]), [
    ['anthropic', 'anthropic/claude-sonnet-9', 900, 0, 0, 'tool_use', 1],
    ['anthropic', 'anthropic/claude-sonnet-9', 1200, 0, 9, 'end_turn', 0],
  ]);
  assert.ok(calls.every(({ call }) => Number.isFinite(call.at) && call.durationMs >= 0), 'each call carries its own wall time');
  assert.ok(calls[0].call.at <= calls[1].call.at, 'calls are reported in the order they were made');
  assert.equal(calls[0].call.attempt, undefined, 'a first attempt does not announce itself');
});

test('a final failed stream keeps its reported usage in the session and call record', async () => {
  const root = await workspace();
  const { fetchImpl } = anthropicStub([() => cutOff('partial', { type: 'invalid_request_error', message: 'Bad request' })]);
  const store = new SessionStore(await seededStore());
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'hi' });
  assert.equal((await settled(events, 1))[0]?.payload.outcome.params.terminal, 'failed');
  const reports = events.filter(({ event }) => event === 'modelCall').map(({ payload }) => payload.call);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].stopReason, 'error');
  assert.equal(reports[0].inputTokens, 10);
  assert.equal((await store.meta(sessionId)).usage.promptTokens, 10);
});

test('a reply cut off by the output limit does not run its tool call', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => [
      { type: 'message_start', message: { usage: { input_tokens: 10 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tu_cut', name: 'bash' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"command":"echo hi"}' } },
      { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 8 } },
    ],
    () => textReply('sent again'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'run a command' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  assert.equal(events.some(({ event }) => event === 'approval'), false);
  const tool = events.find(({ event, payload }) => event === 'item' && payload.item?.tool === 'bash');
  assert.equal(tool.payload.item.status, 'failed');
  assert.match(tool.payload.item.visibleOutput, /re-issue/i);
  assert.match(JSON.stringify(calls[1].body.messages), /re-issue/i);
  assert.equal(isTruncatedStop('length'), true);
  assert.equal(isTruncatedStop('max_output_tokens'), true);
  assert.equal(isTruncatedStop('model_context_window_exceeded'), true);
  assert.equal(isTruncatedStop('incomplete:content_filter'), true);
  assert.equal(isTruncatedStop('end_turn'), false);
});

test('a final reply cut off by the provider is reported as incomplete', async () => {
  const root = await workspace();
  const { fetchImpl } = anthropicStub([() => {
    const frames = textReply('Only part of an answer');
    frames.at(-1).delta.stop_reason = 'model_context_window_exceeded';
    return frames;
  }]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'answer' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'failed');
  assert.match(done.payload.outcome.params.error.message, /cut off.*incomplete/i);
});

test('Claude reasoning follows each family: budgets through 4.5, adaptive effort from 4.6', () => {
  assert.equal(claudeThinking('claude-3-5-haiku-latest'), null);
  assert.equal(claudeThinking('claude-3-7-sonnet-20250219').mode, 'budget');
  assert.equal(claudeThinking('claude-sonnet-4-20250514').mode, 'budget', 'a date suffix is not a minor version');
  assert.equal(claudeThinking('claude-opus-4-5').mode, 'budget');
  assert.equal(claudeThinking('MiniMax-M3').mode, 'budget', 'another vendor behind an Anthropic endpoint keeps the budget shape');
  const budget = anthropicReasoning('anthropic', 'claude-haiku-4-5', 'medium');
  assert.deepEqual(budget.fields, { thinking: { type: 'enabled', budget_tokens: 8192 } });
  assert.equal(anthropicReasoning('anthropic', 'claude-haiku-4-5', 'high', undefined, 4_000).fields.thinking.budget_tokens, 2_000, 'thinking leaves room for a response inside the output cap');
  assert.throws(() => anthropicReasoning('anthropic', 'claude-haiku-4-5', 'high', undefined, 1_024), /max output tokens above 1,024/i);
  const opus47 = anthropicReasoning('anthropic', 'claude-opus-4-7', 'xhigh');
  assert.deepEqual(opus47.fields, { thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'xhigh' } });
  assert.equal(opus47.beta, undefined, '4.7 does not bind thinking blocks');
  assert.deepEqual(anthropicReasoning('anthropic', 'claude-opus-4-7', 'none').fields, {}, 'None on 4.7 omits thinking, which turns it off');
  assert.deepEqual(anthropicReasoning('anthropic', 'claude-sonnet-5', 'none').fields, { thinking: { type: 'disabled' } }, 'Sonnet 5 thinks unless disabled');
  assert.deepEqual(anthropicReasoning('anthropic', 'claude-opus-4-6', 'high').fields, { thinking: { type: 'adaptive' }, output_config: { effort: 'high' } }, '4.6 already summarizes by default');
  const opus55 = anthropicReasoning('anthropic', 'claude-opus-5-5', undefined);
  assert.deepEqual(opus55.fields, { thinking: { type: 'adaptive', display: 'summarized', block_binding: { prefix_mismatch_behavior: 'drop_block' } } }, 'an always-on model still asks for visible thinking');
  assert.equal(opus55.beta, 'thinking-binding-controls-2026-08-01');
  assert.deepEqual(anthropicReasoning('custom-1', 'claude-opus-5-5', 'high').fields, { thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'high' } }, 'a custom endpoint gets no beta field');
  assert.deepEqual(anthropicReasoning('anthropic', 'claude-opus-5-5', 'none').fields.output_config, undefined, 'an unsupported level is not sent');
});

test('usage is saved a few times per turn, not once per model call', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const updates = [];
  const update = store.update.bind(store);
  store.update = (sessionId, patch) => { updates.push(patch); return update(sessionId, patch); };
  const { fetchImpl } = anthropicStub([() => toolReply('a', 'read_file', { path: 'hello.txt' }), () => toolReply('b', 'read_file', { path: 'hello.txt', offset: 2 }), () => toolReply('c', 'list_files', {}), () => textReply('done')]);
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'look around' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const usageWrites = updates.filter((patch) => patch.usage);
  assert.ok(usageWrites.length <= 2, `${usageWrites.length} index writes carried usage for four model calls`);
  assert.ok(usageWrites.length >= 1, 'and the totals were saved');
  assert.ok((await store.meta(sessionId)).usage.promptTokens > 0, 'with the real numbers');
});

test('a provider that accepts and then sends nothing is not retried once the budget is closed', async () => {
  const root = await workspace();
  let attempts = 0;
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    attempts += 1;
    return new Response(new ReadableStream({ start() {} }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { firstEventMs: 40, retryElapsedMs: 0 });
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'hi' });
  const failed = await until(events, ({ event }) => event === 'turnCompleted', 4000);
  assert.equal(failed.payload.outcome.params.terminal, 'failed');
  assert.match(failed.payload.outcome.params.error.message, /sent nothing/);
  assert.equal(attempts, 1);
});

test('a tool that started and never recorded a result tells the model not to retry blindly', async () => {
  const store = new SessionStore(await seededStore());
  const now = new Date().toISOString();
  await store.create({ sessionId: 'h-tool-start', workspaceRoot: '/tmp/ws', title: null, createdAt: now, updatedAt: now });
  await store.append('h-tool-start', [
    { type: 'message', message: { role: 'assistant', text: '', toolCalls: [{ id: 'c1', name: 'bash', input: { command: 'rm x' } }] } },
    { type: 'toolStarted', id: 'c1' },
  ]);
  const { messages } = await store.read('h-tool-start');
  assert.equal(messages[0].toolCalls[0].started, true);
  const repaired = repairHistory(messages);
  assert.match(repaired[1].results[0].output, /outcome is unknown/);
});

test('the UI, the bridge and the native keychain agree on the provider list', async () => {
  const ids = (source, pattern) => [...source.matchAll(pattern)].map((match) => match[1]);
  const uiSource = await readFile(resolve('apps/desktop/src/lib/providers.ts'), 'utf8');
  const [uiModels, uiSearch] = uiSource.split('export const PROVIDER_IDS');
  const ui = ids(uiModels, /\{ id: "([a-z]+)"/g);
  const bridge = ids(await readFile(resolve('packages/glitter-harness/src/harness/providers.ts'), 'utf8'), /\{ id: "([a-z]+)", name:/g);
  const credentials = await readFile(resolve('apps/desktop/src-tauri/src/credentials.rs'), 'utf8');
  const nativeList = (name) => credentials.match(new RegExp(`pub const ${name}: &\\[&str\\] = &\\[([^\\]]+)\\]`))[1].match(/"([a-z]+)"/g).map((id) => id.slice(1, -1));
  assert.deepEqual(ui, bridge);
  assert.deepEqual(nativeList('PROVIDER_IDS'), bridge);
  const bridgeSearch = ids(await readFile(resolve('packages/glitter-harness/src/harness/web.ts'), 'utf8'), /\{ id: "([a-z]+)", name:/g);
  assert.deepEqual(ids(uiSearch, /\{ id: "([a-z]+)"/g), bridgeSearch, 'the search providers agree too');
  assert.deepEqual(nativeList('SEARCH_PROVIDER_IDS'), bridgeSearch);
});

test('a stream that closes without its end marker is retried, not taken as the reply', async () => {
  const root = await workspace();
  let attempts = 0;
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    attempts += 1;
    if (attempts === 1) return sse(textReply('half a repl').slice(0, 3));
    return sse(textReply('whole reply'));
  };
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'hi' });
  const done = await until(events, ({ event }) => event === 'turnCompleted', 8000);
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  assert.equal(attempts, 2);
  assert.ok(events.some(({ event, payload }) => event === 'agentNotice' && /ended the reply early\. Retrying/.test(payload.message ?? '')));
  assert.equal(events.filter(({ payload }) => payload.item?.kind === 'agentMessage').at(-1).payload.item.text, 'whole reply');
});

test('an empty response is a coded failure, not an empty reply', async () => {
  const root = await workspace();
  for (const [body, pattern] of [[() => sse([]), /closed the stream without sending a reply/], [() => new Response(null, { status: 200 }), /sent an empty response/]]) {
    let attempts = 0;
    const fetchImpl = async (url) => {
      if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
      attempts += 1;
      return body();
    };
    const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { retryElapsedMs: 0 });
    const { sessionId } = await instance.startSession({ workspaceRoot: root });
    await instance.sendTurn({ sessionId, text: 'hi' });
    const failed = await until(events, ({ event }) => event === 'turnCompleted', 4000);
    assert.equal(failed.payload.outcome.params.terminal, 'failed');
    assert.match(failed.payload.outcome.params.error.message, pattern);
    assert.equal(attempts, 1);
  }
  assert.equal(classifyProviderFailure(undefined, 'Anthropic ended the reply early.'), 'STREAM_CLOSED');
});

test('provider failures use codes, and a context overflow is not retried', async () => {
  assert.equal(classifyProviderFailure(429, 'slow down'), 'RATE_LIMIT');
  assert.equal(classifyProviderFailure(401, 'invalid x-api-key'), 'INVALID_CREDENTIAL');
  assert.equal(classifyProviderFailure(403, 'forbidden'), 'INVALID_CREDENTIAL');
  assert.equal(classifyProviderFailure(400, 'prompt is too long for the context window'), 'CONTEXT_WINDOW_EXCEEDED');
  assert.equal(classifyProviderFailure(undefined, 'The provider accepted the request but sent nothing.'), 'EMPTY_RESPONSE');
  assert.equal(classifyProviderFailure(undefined, 'Could not reach Anthropic: refused'), 'TRANSPORT');
  // An overflow gets one tighter trim and one retry, not an unbounded retry loop:
  // a request that cannot fit fails after the retry, with the provider's words.
  const root = await workspace();
  let attempts = 0;
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    attempts += 1;
    return new Response(JSON.stringify({ error: { message: 'prompt is too long for the context window' } }), { status: 400 });
  };
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'hi' });
  const failed = await until(events, ({ event }) => event === 'turnCompleted', 4000);
  assert.equal(failed.payload.outcome.params.terminal, 'failed');
  assert.equal(attempts, 1, 'a request that cannot shrink fails at once, not after pointless retries');
  assert.match(failed.payload.outcome.params.error.message, /context window/);
});

test('failed turns retain provider codes and HTTP status for headless callers', async () => {
  const root = await workspace();
  for (const [status, code] of [[429, 'RATE_LIMIT'], [401, 'INVALID_CREDENTIAL'], [402, 'MALFORMED_RESPONSE']]) {
    const fetchImpl = async (url) => String(url).endsWith('/models?limit=1000')
      ? Response.json({ data: [{ id: 'claude-sonnet-9' }] })
      : new Response(JSON.stringify({ error: { message: 'Provider refused the request.' } }), { status });
    const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), { retryElapsedMs: 0 });
    const { sessionId } = await instance.startSession({ workspaceRoot: root });
    await instance.sendTurn({ sessionId, text: 'hi' });
    const failed = await until(events, ({ event }) => event === 'turnCompleted', 4000);
    assert.equal(failed.payload.outcome.params.error.code, code);
    assert.equal(failed.payload.outcome.params.error.status, status);
    await instance.closeSession({ sessionId });
  }
});

test('D4.6: a transient failure falls back and stays on the fallback for the turn', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const models = [];
  const fetchImpl = async (url, init) => {
    if (String(url).includes('/models')) return Response.json({ data: [{ id: 'claude-sonnet-9' }, { id: 'claude-haiku-9' }] });
    const body = JSON.parse(init.body);
    models.push(body.model);
    if (body.model === 'claude-sonnet-9') return new Response(JSON.stringify({ error: { message: 'rate limited' } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '0' } });
    return sse(models.filter((model) => model === 'claude-haiku-9').length === 1 ? toolReply('c1', 'read_file', { path: 'hello.txt' }) : textReply('fallback done'));
  };
  const { instance, events } = host(fetchImpl, store, { retryElapsedMs: 0 });
  instance.setFallbacks(['openai/gpt-5', 'anthropic/claude-haiku-9']);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9', approvalMode: 'allowAll' });
  await instance.sendTurn({ sessionId, text: 'read it' });
  const completed = await settled(events, 1);
  assert.equal(completed[0].payload.outcome.params.terminal, 'completed');
  assert.deepEqual(models, ['claude-sonnet-9', 'claude-haiku-9', 'claude-haiku-9'], 'the unavailable fallback is skipped and the next one stays sticky');
  assert.equal((await store.meta(sessionId)).modelId, 'anthropic/claude-sonnet-9', 'the saved model is unchanged');
  assert.ok(events.some(({ event, payload }) => event === 'agentNotice' && /trying anthropic\/claude-haiku-9/.test(payload.message)));
  const reply = events.filter(({ event, payload }) => event === 'item' && payload.item.kind === 'agentMessage').at(-1);
  assert.match(reply.payload.item.text, /fallback done/);
  await instance.stop();
});

test('D4.6: a permanent failure does not use the fallback chain', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const models = [];
  const fetchImpl = async (url, init) => {
    if (String(url).includes('/models')) return Response.json({ data: [{ id: 'claude-sonnet-9' }, { id: 'claude-haiku-9' }] });
    const body = JSON.parse(init.body);
    models.push(body.model);
    return new Response(JSON.stringify({ error: { message: 'invalid request' } }), { status: 400, headers: { 'content-type': 'application/json' } });
  };
  const { instance, events } = host(fetchImpl, store, { retryElapsedMs: 0 });
  instance.setFallbacks(['anthropic/claude-haiku-9']);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9' });
  await instance.sendTurn({ sessionId, text: 'go' });
  await settled(events, 1);
  assert.deepEqual(models, ['claude-sonnet-9'], 'a permanent rejection is not failed over');
  await instance.stop();
});

test('a zero retry budget turns retrying off on a transient failure', async () => {
  const root = await workspace();
  let attempts = 0;
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/models?limit=1000')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    attempts += 1;
    return new Response(JSON.stringify({ error: { message: 'slow down' } }), { status: 429, headers: { 'retry-after': '0' } });
  };
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  instance.setLimits({ retryElapsedMs: 0 });
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'hi' });
  const done = await until(events, ({ event }) => event === 'turnCompleted', 8_000);
  assert.equal(done.payload.outcome.params.terminal, 'failed');
  assert.equal(attempts, 1, 'the rate limit is not retried');
});

test('suggestions and model tests use the configured output reserve and reject oversized input', async (t) => {
  const stub = anthropicStub([() => textReply('suggestion'), () => textReply('ready')]);
  let catalogCalls = 0;
  const fetchImpl = (url, init) => {
    if (String(url).includes('/models')) catalogCalls += 1;
    return stub.fetchImpl(url, init);
  };
  const { calls } = stub;
  const store = new SessionStore(await seededStore());
  const { instance, events } = host(fetchImpl, store);
  t.after(() => instance.stop());
  await instance.modelLibraryPut({ providerId: 'anthropic', model: 'claude-sonnet-9', contextWindow: 20_000, maxOutputTokens: 4_000 });
  const modelId = 'anthropic/claude-sonnet-9';
  const root = await workspace();
  assert.equal((await instance.suggest({ workspaceRoot: root, modelId, prompt: 'suggest a title' })).text, 'suggestion');
  assert.equal((await instance.testModel({ modelId })).reply, 'ready');
  assert.deepEqual(calls.map(({ body }) => body.max_tokens), [4_000, 4_000]);
  await assert.rejects(() => instance.suggest({ workspaceRoot: root, modelId, prompt: '漢'.repeat(20_000) }), (error) => error.code === 'CONTEXT_WINDOW_EXCEEDED' && /larger context window/.test(error.message));
  assert.equal(calls.length, 2, 'the oversized suggestion is refused before any provider request');
  assert.equal(catalogCalls, 0, 'off-thread checks do not fetch a catalog');
  assert.equal(events.length, 0);
  assert.deepEqual(await store.list(), [], 'these calls remain off every transcript');
});

test('testModel times a one-word reply, keeps it off every transcript, and names a missing key', async () => {
  const { calls, fetchImpl } = anthropicStub([() => textReply('Ready, here.')]);
  const store = new SessionStore(await seededStore());
  const { instance, events } = host(fetchImpl, store);
  const result = await instance.testModel({ modelId: 'anthropic/claude-sonnet-9' });
  assert.equal(result.reply, 'Ready, here.');
  assert.ok(result.latencyMs >= 0 && typeof result.firstTokenMs === 'number');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.model, 'claude-sonnet-9');
  assert.deepEqual(calls[0].body.tools ?? [], [], 'a test offers no tools');
  assert.equal(events.length, 0, 'a test emits nothing a thread would show');
  assert.deepEqual(await store.list(), [], 'and writes no session');
  await assert.rejects(() => instance.testModel({ modelId: 'openai/gpt-5' }), (error) => error.code === 'MISSING_CREDENTIAL' && /OpenAI has no key/.test(error.message));
  await assert.rejects(() => instance.testModel({ modelId: 'no-provider' }), /does not name a provider/);
});
