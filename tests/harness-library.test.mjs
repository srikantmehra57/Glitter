// Harness tests: The model library.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  temporary,
  HarnessHost,
  SessionStore,
  UNKNOWN_OUTPUT_TOKENS,
  entryKey,
  normalizeEntry,
  TEST_PNG,
  sse,
  anthropicStub,
  textReply,
  workspace,
  host,
  settled,
  until,
  seededStore,
} from './helpers/harness.mjs';

test('a saved custom endpoint window reaches the turn even before the library was read', async (t) => {
  const root = await mkdtemp(join(temporary, 'store-'));
  // Written to disk only: nothing in this host has read the library before the turn.
  await writeFile(join(root, 'models.json'), JSON.stringify([{ providerId: 'custom-1', model: 'Ling-3.2-flash', contextWindow: 1_000_000, source: 'user', addedAt: '2026-01-01T00:00:00.000Z' }]));
  const calls = [];
  const fetchImpl = async (url, init) => {
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: 'Ling-3.2-flash' }] });
    calls.push(JSON.parse(init.body));
    return sse([{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }, '[DONE]']);
  };
  const events = [];
  const instance = new HarnessHost((event, payload) => events.push({ event, payload }), new SessionStore(root), fetchImpl);
  instance.setCredentials({ 'custom-1': { key: 'k', baseUrl: 'https://llm.example/v1', name: 'Gateway', wire: 'openai' } });
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: await workspace(), modelId: 'custom-1/Ling-3.2-flash' });
  await instance.sendTurn({ sessionId, text: 'hi' });
  assert.equal((await until(events, ({ event }) => event === 'turnCompleted')).payload.outcome.params.terminal, 'completed');
  assert.equal(events.some(({ event, payload }) => event === 'agentNotice' && /unknown context window|provisional/.test(String(payload.message ?? ''))), false, 'the saved window is used, not the provisional budget');
  assert.ok(calls[0].max_tokens > UNKNOWN_OUTPUT_TOKENS, 'the output reserve comes from the saved 1,000,000-token window');
});

test('the model library is what listModels offers, and a first run seeds it from past threads', async () => {
  const root = await mkdtemp(join(temporary, 'store-'));
  const store = new SessionStore(root);
  await store.create({ sessionId: 'h-seedtest01', workspaceRoot: '/repo', title: 'Past thread', createdAt: '2026-01-01', updatedAt: '2026-01-01', modelId: 'custom-1/glm-5' });
  const { calls, fetchImpl } = anthropicStub([]);
  const instance = new HarnessHost(() => {}, store, fetchImpl);
  instance.setCredentials({ anthropic: { key: 'sk-ant-test-key' }, 'custom-1': { key: 'sk-gw', name: 'Gateway', baseUrl: 'https://gw.example/v1' } });
  const listed = await instance.listModels();
  assert.equal(listed.source, 'library');
  assert.deepEqual(listed.models.map((model) => model.modelId), ['custom-1/glm-5'], 'a past thread\'s model is seeded, nothing else');
  assert.equal(listed.models[0].unavailable, undefined, 'the seeded model\'s provider has a key');
  // The seed is written once; a fresh host does not re-seed over an emptied file.
  const emptied = new HarnessHost(() => {}, new SessionStore(root), fetchImpl);
  await emptied.modelLibraryRemove('custom-1/glm-5');
  const again = new HarnessHost(() => {}, new SessionStore(root), fetchImpl);
  assert.deepEqual((await again.listModels()).models, [], 'an emptied library stays empty');
  assert.ok(calls.length === 0, 'listing the library never calls a provider');
});

test('F3.3: library imports exclude hidden models and providers without removing explicit additions', async (t) => {
  const directory = await seededStore();
  const entries = [
    { providerId: 'anthropic', model: 'hidden', source: 'migrated', addedAt: '2026-01-01' },
    { providerId: 'openai', model: 'imported', source: 'migrated', addedAt: '2026-01-01' },
    { providerId: 'openai', model: 'chosen', source: 'user', addedAt: '2026-01-01' },
  ];
  await writeFile(join(directory, 'models.json'), JSON.stringify(entries));
  const instance = host(fetch, new SessionStore(directory)).instance;
  t.after(() => instance.stop());
  const options = {
    migration: { models: ['anthropic/hidden'], providers: ['openai'] },
    defaults: ['anthropic/hidden', 'openai/default-hidden', 'anthropic/visible'],
  };
  const result = await instance.modelLibraryList(options);
  assert.deepEqual(result.entries.map((entry) => `${entry.providerId}/${entry.model}`), ['openai/chosen', 'anthropic/visible']);
  assert.equal(result.entries[1].source, 'migrated');
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'models.json'), 'utf8')), result.entries);
  await instance.modelLibraryPut({ providerId: 'anthropic', model: 'hidden' });
  assert.ok((await instance.modelLibraryList(options)).entries.some((entry) => entry.model === 'hidden' && entry.source === 'user'), 'Add model overrides an old exclusion');
});

test('F3.3: imports and explicit additions serialize without losing the explicit choice', async (t) => {
  const store = new SessionStore(await seededStore());
  const instance = host(fetch, store).instance;
  t.after(() => instance.stop());
  await Promise.all([
    instance.modelLibraryList({ migration: { models: ['openai/hidden'], providers: [] }, defaults: ['openai/hidden', 'openai/imported'] }),
    instance.modelLibraryPut({ providerId: 'openai', model: 'hidden' }),
    instance.modelLibraryPut({ providerId: 'openai', model: 'chosen' }),
  ]);
  const { entries } = await instance.modelLibraryList({ migration: { models: ['openai/hidden'], providers: [] } });
  assert.ok(entries.some((entry) => entry.model === 'hidden' && entry.source === 'user'));
  assert.ok(entries.some((entry) => entry.model === 'imported' && entry.source === 'migrated'));
  assert.ok(entries.some((entry) => entry.model === 'chosen' && entry.source === 'user'));
  assert.deepEqual(JSON.parse(await readFile(join(store.root, 'models.json'), 'utf8')), entries);
});

test('F3.3: a failed library migration preserves the in-memory library and can retry', async (t) => {
  const store = new SessionStore(await seededStore());
  const file = join(store.root, 'models.json');
  await writeFile(file, JSON.stringify([{ providerId: 'openai', model: 'hidden', source: 'migrated', addedAt: '2026-01-01' }]));
  const instance = host(fetch, store).instance;
  t.after(() => instance.stop());
  const original = (await instance.modelLibraryList()).entries;
  await rm(file);
  await mkdir(file);
  await assert.rejects(instance.modelLibraryList({ migration: { models: ['openai/hidden'], providers: [] } }));
  assert.deepEqual((await instance.modelLibraryList()).entries, original);
  await rm(file, { recursive: true });
  await writeFile(file, JSON.stringify(original));
  assert.deepEqual((await instance.modelLibraryList({ migration: { models: ['openai/hidden'], providers: [] } })).entries, []);
});

test('the library round-trips through models.json beside the session store', async () => {
  const store = new SessionStore(await seededStore());
  const { instance } = host(() => { throw new Error('no network'); }, store);
  const added = await instance.modelLibraryPut({ providerId: 'anthropic', model: 'claude-opus-9', displayName: 'Opus 9', efforts: ['low', 'high'], defaultEffort: 'high' });
  assert.ok(added.entries.some((entry) => entryKey(entry) === 'anthropic/claude-opus-9'));
  const file = JSON.parse(await readFile(join(store.root, 'models.json'), 'utf8'));
  assert.ok(file.some((entry) => entry.model === 'claude-opus-9' && entry.source === 'user'));
  assert.equal((await stat(join(store.root, 'models.json'))).mode & 0o777, 0o600, 'the library file is private');
  // Editing keeps the entry's place and added date; the harness rejects an unknown provider.
  const first = added.entries.find((entry) => entryKey(entry) === 'anthropic/claude-opus-9');
  const edited = await instance.modelLibraryPut({ providerId: 'anthropic', model: 'claude-opus-9', displayName: 'Opus 9 (tuned)', contextWindow: 300_000 });
  const kept = edited.entries.find((entry) => entryKey(entry) === 'anthropic/claude-opus-9');
  assert.equal(kept.addedAt, first.addedAt);
  assert.equal(kept.displayName, 'Opus 9 (tuned)');
  await assert.rejects(() => instance.modelLibraryPut({ providerId: 'attacker', model: 'm' }), /not a model provider/);
  await assert.rejects(() => instance.modelLibraryPut({ providerId: 'anthropic', model: '' }), /invalid/i);
  await assert.rejects(() => instance.modelLibraryRemove('anthropic/nope'), /not in the model library/);
  const removed = await instance.modelLibraryRemove('anthropic/claude-opus-9');
  assert.ok(!removed.entries.some((entry) => entryKey(entry) === 'anthropic/claude-opus-9'));
  const fresh = new HarnessHost(() => {}, new SessionStore(store.root), () => { throw new Error('no network'); });
  fresh.setCredentials({ anthropic: { key: 'sk-ant-test-key' } });
  assert.ok(!(await fresh.modelLibraryList()).entries.some((entry) => entryKey(entry) === 'anthropic/claude-opus-9'), 'a fresh host reads the saved library');
});

test('the library\'s own metadata wins: context window, effort levels and image support', async () => {
  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub([
    () => textReply('Done.'),
    () => textReply('Done again.'),
  ]);
  const { instance, events } = host(fetchImpl, store);
  // Overrides replace the seeded entry's catalog- and family-derived values.
  await instance.modelLibraryPut({ providerId: 'anthropic', model: 'claude-sonnet-9', contextWindow: 31_337, efforts: ['low'], images: false });
  const { models } = await instance.listModels();
  const row = models.find((model) => model.modelId === 'anthropic/claude-sonnet-9');
  assert.equal(row.contextLimit, 31_337);
  assert.deepEqual(row.reasoningEfforts, ['low']);
  assert.equal(row.defaultReasoningEffort, 'low');
  const started = await instance.startSession({ workspaceRoot: await workspace(), effort: 'low' });
  await instance.sendTurn({ sessionId: started.sessionId, text: 'hello' });
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(calls[0].body.output_config.effort, 'low');
  const facts = events.find(({ event, payload }) => event === 'sessionFacts' && payload.context?.windowTokens);
  assert.equal(facts.payload.context.windowTokens, 31_337, 'the user\'s window drives the context meter');
  // A level the entry does not list is dropped, and the family fallback does not come back.
  await instance.setModel({ sessionId: started.sessionId, modelId: 'anthropic/claude-sonnet-9' });
  await instance.sendTurn({ sessionId: started.sessionId, text: 'again', reasoningEffort: 'max' });
  await settled(events, 2);
  assert.equal(calls[1].body.output_config?.effort, undefined, 'an effort the entry does not list is not sent');
  // An image to a model the user marked imageless never reaches the provider.
  await assert.rejects(() => instance.sendTurn({ sessionId: started.sessionId, text: 'look', images: [{ mediaType: 'image/png', base64Data: TEST_PNG }] }), /does not accept images/);
  assert.equal(calls.length, 2, 'the rejected image sent nothing');
});

test('the library normalizes the output cap: a positive integer, null, or unset', () => {
  assert.equal(normalizeEntry({ providerId: 'anthropic', model: 'm', source: 'user', maxOutputTokens: 32_000 }).maxOutputTokens, 32_000);
  assert.equal(normalizeEntry({ providerId: 'anthropic', model: 'm', source: 'user', maxOutputTokens: null }).maxOutputTokens, null);
  assert.equal(normalizeEntry({ providerId: 'anthropic', model: 'm', source: 'user', maxOutputTokens: 0 }).maxOutputTokens, undefined, 'zero is not a cap');
  assert.equal(normalizeEntry({ providerId: 'anthropic', model: 'm', source: 'user', maxOutputTokens: 100_000_001 }).maxOutputTokens, undefined, 'past the bound drops');
  assert.equal(normalizeEntry({ providerId: 'anthropic', model: 'm', source: 'user' }).maxOutputTokens, undefined, 'unset stays unset');
});

test('the library marks its own default, and the suggestion listing is scoped, cached and fresh on demand', async () => {
  let modelRequests = 0;
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/models?limit=1000')) {
      modelRequests += 1;
      return Response.json({ data: [{ id: 'claude-haiku-9' }, { id: 'claude-sonnet-9', display_name: 'Claude Sonnet 9' }] });
    }
    throw new Error('Unexpected request');
  };
  const store = new SessionStore(await seededStore());
  const instance = new HarnessHost(() => {}, store, fetchImpl);
  instance.setCredentials({ anthropic: { key: 'sk-ant-test-key' } });
  await instance.modelLibraryPut({ providerId: 'anthropic', model: 'claude-haiku-9' });
  const listed = await instance.listModels();
  assert.equal(listed.models.find((model) => model.isDefault)?.modelId, 'anthropic/claude-sonnet-9', 'the default is the newest mainstream model in the library');
  assert.equal(listed.models.find((model) => model.modelId === 'anthropic/claude-sonnet-9').unavailable, undefined, 'a listed model needs no unavailable flag');
  // The suggestion listing fetches one provider, caches, and refreshes on demand.
  // Counts are relative: the library's own metadata refresh shares the /models endpoint.
  const beforeSuggestions = modelRequests;
  const first = await instance.listProviderModels('anthropic');
  assert.equal(first.models.length, 2);
  assert.equal(modelRequests, beforeSuggestions + 1, 'the suggestion listing fetches the provider once');
  await instance.listProviderModels('anthropic');
  assert.equal(modelRequests, beforeSuggestions + 1, 'the second suggestion call is served from the cache');
  const fresh = await instance.listProviderModels('anthropic', true);
  assert.equal(fresh.models.length, 2);
  assert.equal(modelRequests, beforeSuggestions + 2, 'refresh bypasses the cache');
  await assert.rejects(() => instance.listProviderModels('openai'), /has no key/);
});

test('listModels only queries providers referenced by the model library and skips network on an empty library', async (t) => {
  const store = new SessionStore(await mkdtemp(join(temporary, 'scoped-models-')));
  const fetched = [];
  const fetchImpl = async (url) => {
    fetched.push(String(url));
    if (String(url).includes('api.anthropic.com')) return Response.json({ data: [{ id: 'claude-sonnet-9' }] });
    throw new Error(`Unreferenced provider should not have been fetched: ${url}`);
  };
  const instance = new HarnessHost(() => {}, store, fetchImpl);
  t.after(() => instance.stop());
  instance.setCredentials({
    anthropic: { key: 'sk-ant-test' },
    openai: { key: 'sk-openai-test' },
    ollama: { baseUrl: 'http://127.0.0.1:11434/v1' },
  });
  // Empty library makes zero provider network requests.
  assert.deepEqual((await instance.listModels()).models, []);
  assert.equal(fetched.length, 0, 'empty library skips network calls');
  // Adding an Anthropic model fetches only Anthropic, never OpenAI or Ollama.
  await instance.modelLibraryPut({ providerId: 'anthropic', model: 'claude-sonnet-9' });
  const listed = await instance.listModels();
  assert.deepEqual(listed.models.map((m) => m.modelId), ['anthropic/claude-sonnet-9']);
  assert.equal(fetched.length, 1);
  assert.match(fetched[0], /api\.anthropic\.com/);
});
