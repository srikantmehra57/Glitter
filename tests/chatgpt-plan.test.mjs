import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const temporary = await mkdtemp(join(tmpdir(), 'glitter-chatgpt-'));
after(() => rm(temporary, { recursive: true, force: true }));
const outfile = join(temporary, 'test.mjs');
await build({
  stdin: {
    contents: `
      export { ChatGptAuth } from './packages/glitter-harness/src/harness/chatgpt-auth.ts';
      export { HarnessHost } from './packages/glitter-harness/src/harness/host.ts';
      export { resolveProvider, nativeProviderCredentials } from './packages/glitter-harness/src/harness/providers.ts';
      export { SessionStore } from './packages/glitter-harness/src/harness/store.ts';
      export { isTransientProviderError, streamChat } from './packages/glitter-harness/src/harness/wire.ts';
    `,
    resolveDir: process.cwd(),
  },
  bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent',
});
const { ChatGptAuth, HarnessHost, SessionStore, resolveProvider, nativeProviderCredentials, isTransientProviderError, streamChat } = await import(pathToFileURL(outfile).href);

const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const clientId = 'oaiapp_test_registration';
const scope = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' };
const encode = (part) => Buffer.from(JSON.stringify(part)).toString('base64url');

function idToken(nonce, extra) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${encode({ alg: jwk.alg, kid: jwk.kid })}.${encode({ iss: issuer, aud: clientId, sub: 'user-1', email: 'tester@example.invalid', nonce, iat: now, exp: now + 3600, ...extra })}`;
  return `${body}.${sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url')}`;
}

function setup({ grantedScope = scope, claims = {}, refreshFails = false } = {}) {
  let saved = null;
  let authorize;
  const changed = [];
  const calls = [];
  const native = {
    read: async () => saved,
    write: async (vault) => { saved = structuredClone(vault); },
    openBrowser: async (url) => { authorize = new URL(url); },
    changed: (status, firstPlanUse) => changed.push({ status, firstPlanUse }),
  };
  const fetchImpl = async (url, request) => {
    url = String(url);
    calls.push({ url, body: request.body });
    assert.equal(request.redirect, 'error');
    if (url.endsWith('/jwks.json')) return Response.json({ keys: [jwk] });
    if (url.endsWith('/openid-configuration')) return Response.json({ issuer, revocation_endpoint: `${issuer}/api/accounts/oauth/revoke` });
    if (url.endsWith('/revoke')) {
      assert.equal(request.body.get('token_type_hint'), 'refresh_token');
      assert.equal(request.body.get('token'), 'replacement-secret');
      return new Response(null, { status: 200 });
    }
    assert.equal(url, `${issuer}/api/accounts/oauth/token`);
    assert.equal(request.body.get('client_id'), clientId);
    assert.equal(request.body.get('resource'), resource);
    if (request.body.get('grant_type') === 'refresh_token') {
      assert.equal(request.body.get('refresh_token'), 'first-refresh-secret');
      assert.equal(request.body.has('scope'), false);
      if (refreshFails) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      return Response.json({ token_type: 'Bearer', expires_in: 3600, access_token: 'replacement-access', refresh_token: 'replacement-secret' });
    }
    const params = authorize.searchParams;
    assert.equal(request.body.get('redirect_uri'), params.get('redirect_uri'));
    assert.equal(createHash('sha256').update(request.body.get('code_verifier')).digest('base64url'), params.get('code_challenge'));
    return Response.json({ token_type: 'Bearer', expires_in: 30, scope: grantedScope, access_token: 'first-access-secret', refresh_token: 'first-refresh-secret', id_token: idToken(params.get('nonce'), claims) });
  };
  const auth = new ChatGptAuth(native, fetchImpl);
  return { auth, native, fetchImpl, calls, changed, authorize: () => authorize, vault: () => saved };
}

function callback(authorize, values = {}) {
  const redirect = new URL(authorize.searchParams.get('redirect_uri'));
  redirect.search = new URLSearchParams({ state: authorize.searchParams.get('state'), code: 'test-authorization-code', client_id: clientId, ...values });
  return fetch(redirect);
}

test('ChatGPT sign-in verifies the callback and atomically rotates Keychain credentials', async (t) => {
  const fixture = setup();
  const { auth, native, fetchImpl, calls, changed } = fixture;
  t.after(() => auth.cancel());
  assert.equal((await auth.start()).pending, true);
  const authorize = fixture.authorize();
  assert.equal(authorize.origin + authorize.pathname, `${issuer}/api/accounts/authorize`);
  assert.equal(authorize.searchParams.get('client_id'), 'dynamic_agent_client');
  assert.equal(authorize.searchParams.get('agent_name_hint'), 'Glitter');
  assert.equal(authorize.searchParams.get('scope'), scope);
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
  assert.match(authorize.searchParams.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  assert.equal(fixture.vault().hostId, authorize.searchParams.get('ext_agent_host_id'));
  assert.equal((await callback(authorize, { state: 'incorrect-state' })).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await callback(authorize)).status, 200);
  const status = await auth.status();
  assert.equal(status.pending, false);
  assert.deepEqual(status.accounts, [{ id: status.activeId, label: 'tester@example.invalid', signedIn: true, planEnabled: true }]);
  assert.equal(changed.at(-1).firstPlanUse, true);
  assert.doesNotMatch(JSON.stringify(changed), /first-access|first-refresh|user-1|oaiapp_/);

  assert.deepEqual(await Promise.all([auth.authorization.accessToken(), auth.authorization.accessToken()]), ['replacement-access', 'replacement-access']);
  assert.equal(calls.filter(({ body }) => body?.get('grant_type') === 'refresh_token').length, 1);
  const restored = new ChatGptAuth(native, fetchImpl);
  t.after(() => restored.cancel());
  assert.equal((await restored.status()).activeId, status.activeId);
  assert.equal(await restored.authorization.accessToken(), 'replacement-access');
  const signedOut = await restored.signOut(status.activeId);
  assert.equal(signedOut.activeId, null);
  assert.equal(signedOut.accounts[0].signedIn, false);
  assert.equal(fixture.vault().accounts[0].tokens, undefined);
  await restored.start(status.activeId);
  assert.equal(fixture.authorize().searchParams.get('client_id'), clientId);
  assert.equal(fixture.authorize().searchParams.get('ext_agent_host_id'), fixture.vault().hostId);
  assert.equal(fixture.authorize().searchParams.has('id_token_hint'), false);
});

test('a valid identity needs separate plan consent and a valid ID token', async (t) => {
  const declined = setup({ grantedScope: 'openid profile email' });
  t.after(() => declined.auth.cancel());
  await declined.auth.start();
  assert.equal((await callback(declined.authorize())).status, 200);
  const { activeId, accounts } = await declined.auth.status();
  assert.equal(accounts[0].signedIn, true);
  assert.equal(accounts[0].planEnabled, false);
  assert.equal(declined.auth.authorization, undefined);
  await declined.auth.start(activeId, true);
  assert.equal(declined.authorize().searchParams.get('prompt'), 'consent');
  assert.equal(declined.authorize().searchParams.get('client_id'), clientId);
  assert.equal((await declined.auth.cancel()).activeId, activeId);

  const wrongNonce = setup({ claims: { nonce: 'other-attempt' } });
  t.after(() => wrongNonce.auth.cancel());
  await wrongNonce.auth.start();
  assert.equal((await callback(wrongNonce.authorize())).status, 400);
  assert.deepEqual(wrongNonce.vault().accounts, []);
  assert.equal(wrongNonce.auth.authorization, undefined);
});

test('terminal refresh rejection clears tokens and keeps the account registration', async (t) => {
  const { auth, authorize, vault } = setup({ refreshFails: true });
  t.after(() => auth.cancel());
  await auth.start();
  assert.equal((await callback(authorize())).status, 200);
  await assert.rejects(auth.authorization.accessToken(), { code: 'CHATGPT_AUTH_REQUIRED' });
  assert.equal(auth.authorization, undefined);
  assert.equal(vault().accounts[0].clientId, clientId);
  assert.equal(vault().accounts[0].tokens, undefined);
});

test('ChatGPT inference uses the fixed Responses route and stops on plan limits', async () => {
  assert.deepEqual(nativeProviderCredentials({ chatgpt: { key: 'forged' } }), {});
  assert.equal(resolveProvider('chatgpt', { chatgpt: { key: 'forged' } }), null);
  const authorization = { id: 'account', signal: new AbortController().signal, accessToken: async () => 'plan-bearer' };
  const provider = resolveProvider('chatgpt', { chatgpt: { chatGpt: authorization, baseUrl: 'https://elsewhere.invalid' } });
  const frames = (...items) => new Response(items.map((item) => `data: ${JSON.stringify(item)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream', 'x-request-id': 'req-plan' } });
  const completed = { type: 'response.completed', response: {} };
  const collect = async (response) => {
    const events = [];
    const fetchImpl = async (url, request) => {
      assert.equal(url, `${resource}/responses`);
      assert.equal(request.redirect, 'error');
      assert.equal(request.headers.authorization, 'Bearer plan-bearer');
      const body = JSON.parse(request.body);
      assert.equal(body.store, false);
      assert.equal(body.stream, true);
      assert.equal(body.instructions, 'Help the user.');
      assert.equal(body.max_output_tokens, undefined);
      assert.equal(body.tools, undefined);
      assert.equal(body.input[0].type, 'additional_tools');
      assert.equal(body.input[0].tools[0].name, 'read_file');
      for (const event of body.input) assert.notEqual(event.type, 'reasoning');
      return response;
    };
    for await (const event of streamChat({
      provider, modelId: 'chatgpt/test-model', system: { stable: 'Help the user.', volatile: '' },
      messages: [{ role: 'assistant', text: 'Earlier reply', thinking: [{ id: 'rs_1', signature: 'other-account', text: '' }] }, { role: 'user', content: [{ type: 'text', text: 'Read a file.' }] }],
      tools: [{ name: 'read_file', description: 'Read a file', parameters: { type: 'object' } }], fetchImpl,
    })) events.push(event);
    return events;
  };
  const call = { type: 'response.output_item.done', item: { type: 'function_call', call_id: 'call-1', name: 'read_file', arguments: '{}' } };
  const events = await collect(frames(call, completed));
  assert.equal(events.at(-1).message.toolCalls[0].name, 'read_file');
  const error = { code: 'subscription_sharing_usage_limit_exceeded' };
  for (const response of [frames({ type: 'response.failed', response: { error } }), Response.json({ error }, { status: 429 })]) {
    await assert.rejects(collect(response), (cause) => cause.code === 'CHATGPT_PLAN_LIMIT' && !isTransientProviderError(cause));
  }
  await assert.rejects(collect(frames({ type: 'response.incomplete', response: {} })), /incomplete/);
});

test('the Harness uses the selected account catalog and replays local tool results on plan turns', { timeout: 10_000 }, async (t) => {
  const workspaceRoot = await mkdtemp(join(temporary, 'workspace-'));
  await writeFile(join(workspaceRoot, 'readme.txt'), 'Local file');
  const { promise: done, resolve } = Promise.withResolvers();
  const bodies = [];
  const model = { slug: 'plan-test', display_name: 'Plan test', visibility: 'list', context_window: 200_000 };
  const reply = (...items) => new Response(items.map((item) => `data: ${JSON.stringify(item)}\n\n`).join(''));
  const completed = { type: 'response.completed', response: {} };
  const fetchImpl = async (url, request) => {
    if (url === `${resource}/models`) return Response.json({ models: request.headers.authorization === 'Bearer account-one' ? [model, { slug: 'hidden-model', visibility: 'hidden' }] : [] });
    assert.equal(url, `${resource}/responses`);
    assert.equal(request.headers.authorization, 'Bearer account-one');
    bodies.push(JSON.parse(request.body));
    if (bodies.length === 1) return reply({ type: 'response.output_item.done', item: { type: 'function_call', call_id: 'call-1', name: 'list_files', arguments: '{}' } }, completed);
    return reply({ type: 'response.output_text.delta', delta: 'Found the test file.' }, completed);
  };
  const host = new HarnessHost((event, payload) => { if (event === 'turnCompleted') resolve(payload); }, new SessionStore(join(temporary, 'plan-sessions')), fetchImpl);
  t.after(() => host.stop());
  const connect = (id) => host.setCredentials({ chatgpt: { chatGpt: { id, signal: new AbortController().signal, accessToken: async () => id } } });
  connect('account-one');
  const { models } = await host.listProviderModels('chatgpt');
  assert.deepEqual(models.map(({ modelId, displayLabel }) => [modelId, displayLabel]), [['chatgpt/plan-test', 'Plan test']]);
  await host.modelLibraryPut({ providerId: 'chatgpt', model: 'plan-test' });
  assert.deepEqual((await host.listModels()).models.map(({ modelId }) => modelId), ['chatgpt/plan-test']);
  const { sessionId } = await host.startSession({ workspaceRoot, modelId: 'chatgpt/plan-test' });
  await host.sendTurn({ sessionId, text: 'List the files in this workspace.' });
  assert.equal((await done).outcome.params.terminal, 'completed');
  assert.ok(bodies[0].input[0].tools.some((tool) => tool.name === 'list_files'));
  assert.match(bodies[1].input.find((item) => item.type === 'function_call_output').output, /readme\.txt/);
  connect('account-two');
  assert.deepEqual((await host.listModels()).models, []);
  assert.equal((await host.modelLibraryList()).entries[0].model, 'plan-test');
});
