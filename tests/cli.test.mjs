import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

/**
 * The `glitter` command: argument parsing, the credentials and defaults it
 * shares with the app, terminal safety, and whole runs against a local
 * stand-in for the Anthropic API.
 */

const temporary = await realpath(await mkdtemp(join(tmpdir(), 'glitter-cli-')));
after(() => rm(temporary, { recursive: true, force: true }));

const entry = join(temporary, 'units.ts');
await writeFile(entry, `
export { parseArgs, PERMISSIONS, UsageError } from ${JSON.stringify(resolve('packages/glitter-harness/src/cli/args.ts'))};
export { envCredentials, keychainCredentials, keychainMcpOAuthTokens, loadCredentials, appDefaults, appDataDir, canonicalWorkspaceRoot, safeBaseUrl, normalizeMcpOAuthCredential, saveKeychainMcpOAuthToken, removeKeychainMcpOAuthToken } from ${JSON.stringify(resolve('packages/glitter-harness/src/cli/config.ts'))};
export { CliRootPolicy } from ${JSON.stringify(resolve('packages/glitter-harness/src/cli/policy.ts'))};
export { writeExportFile } from ${JSON.stringify(resolve('packages/glitter-harness/src/cli/export-file.ts'))};
export { normalizeSettingsPolicy, normalizeProtectedPaths } from ${JSON.stringify(resolve('packages/glitter-harness/src/settings-policy.ts'))};
export { settingsFields } from ${JSON.stringify(resolve('apps/desktop/src/lib/settingsPersistence.ts'))};
export { safeText, toolSummary } from ${JSON.stringify(resolve('packages/glitter-harness/src/cli/render.ts'))};
export { Session } from ${JSON.stringify(resolve('packages/glitter-harness/src/cli.ts'))};
export { HarnessHost } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/host.ts'))};
export { SessionStore } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/store.ts'))};
`);
const units = join(temporary, 'units.mjs');
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: units, logLevel: 'silent' });
const { parseArgs, PERMISSIONS, UsageError, envCredentials, keychainCredentials, keychainMcpOAuthTokens, loadCredentials, appDefaults, appDataDir, canonicalWorkspaceRoot, safeBaseUrl, normalizeMcpOAuthCredential, saveKeychainMcpOAuthToken, removeKeychainMcpOAuthToken, CliRootPolicy, writeExportFile, normalizeSettingsPolicy, normalizeProtectedPaths, settingsFields, safeText, toolSummary, HarnessHost, SessionStore, Session } = await import(pathToFileURL(units).href);

const cli = join(temporary, 'cli.mjs');
await build({ entryPoints: [resolve('packages/glitter-harness/src/cli-entry.ts')], bundle: true, platform: 'node', format: 'esm', outfile: cli, logLevel: 'silent', define: { __GLITTER_VERSION__: '"9.9.9-test"' } });

/** The app's model library, as Settings → Models would have saved it. */
await mkdir(join(temporary, 'harness'), { recursive: true });
await writeFile(join(temporary, 'harness', 'models.json'), JSON.stringify([{ providerId: 'anthropic', model: 'claude-test', source: 'user', addedAt: '2026-01-01T00:00:00.000Z' }]));

test('arguments select chat, headless and listing runs', () => {
  assert.deepEqual(
    { ...parseArgs(['-p', 'fix', 'the', 'bug', '--output-format', 'json', '-m', 'anthropic/x']) },
    { command: 'chat', print: true, prompt: 'fix the bug', outputFormat: 'json', model: 'anthropic/x', continueLast: false, mcp: false, trust: false, keychain: true, verbose: false, json: false, force: false, yes: false, off: false },
  );
  assert.equal(parseArgs(['models']).command, 'models');
  assert.equal(parseArgs(['sessions']).command, 'sessions');
  assert.equal(parseArgs(['acp']).command, 'acp');
  assert.equal(parseArgs(['-p', 'acp']).prompt, 'acp', 'a headless prompt is never a subcommand');
  assert.equal(parseArgs(['-p', 'models']).prompt, 'models', 'a headless prompt is never a subcommand');
  assert.equal(parseArgs(['--permission-mode=full-access']).permission, 'full-access');
  assert.equal(parseArgs(['-C', '/tmp/x', '-c']).continueLast, true);
  assert.equal(parseArgs(['--', '-p', 'literal']).prompt, '-p literal');
  assert.equal(parseArgs(['-h']).command, 'help');
  assert.equal(PERMISSIONS.ask, 'promptUnmatched');
  assert.equal(PERMISSIONS['read-only'], 'denyUnmatched');
});

test('fork and export name a thread and keep their own flags', () => {
  const fork = parseArgs(['fork', 'h-one', '--json']);
  assert.equal(fork.command, 'fork');
  assert.equal(fork.target, 'h-one');
  assert.equal(fork.json, true);
  assert.equal(fork.prompt, '');
  const exported = parseArgs(['export', 'h-two', '--format', 'json', '--output', 'out.json', '--force']);
  assert.equal(exported.command, 'export');
  assert.equal(exported.target, 'h-two');
  assert.equal(exported.format, 'json');
  assert.equal(exported.output, 'out.json');
  assert.equal(exported.force, true);
  assert.equal(parseArgs(['export', 'h-two']).format, undefined, 'Markdown is the default');
  const deletion = parseArgs(['delete', 'h-three', '--yes']);
  assert.equal(deletion.command, 'delete');
  assert.equal(deletion.target, 'h-three');
  assert.equal(deletion.yes, true);
  const renamed = parseArgs(['rename', 'h-four', 'A', 'new', 'title']);
  assert.equal(renamed.command, 'rename');
  assert.equal(renamed.target, 'h-four');
  assert.equal(renamed.title, 'A new title');
  assert.equal(parseArgs(['pin', 'h-five', '--off']).off, true);
  assert.equal(parseArgs(['archive', 'h-six']).command, 'archive');
  assert.equal(parseArgs(['--', 'fork', 'h-one']).command, 'chat', 'words after -- are the prompt, never a command');
  assert.equal(parseArgs(['--', 'fork', 'h-one']).prompt, 'fork h-one');
  for (const [argv, reason] of [
    [['fork'], /needs a thread id/],
    [['export'], /needs a thread id/],
    [['fork', 'h-one', 'extra'], /Unexpected argument/],
    [['export', 'h-one', '--format', 'yaml'], /markdown or json/],
    [['sessions', '--json'], /only to glitter fork/],
    [['fork', 'h-one', '--output', 'out.md'], /only to glitter export/],
    [['chat', '--force'], /only to glitter export/],
    [['delete'], /needs a thread id/],
    [['rename', 'h-one'], /needs a title/],
    [['sessions', '--yes'], /only to glitter delete/],
    [['chat', '--off'], /only to glitter pin or glitter archive/],
  ]) assert.throws(() => parseArgs(argv), (error) => error instanceof UsageError && reason.test(error.message), argv.join(' '));
});

test('bad arguments are refused with a reason', () => {
  for (const [argv, reason] of [
    [['--bogus'], /Unknown option/],
    [['-m'], /needs a value/],
    [['-m', '-p'], /needs a value/],
    [['--mode', 'yolo'], /build or plan/],
    [['--permission-mode', 'root'], /read-only/],
    [['--output-format', 'json'], /only with -p/],
    [['-p', '--output-format', 'xml'], /text, json, stream-json/],
    [['-c', '-r', 'h-x'], /not both/],
  ]) assert.throws(() => parseArgs(argv), (error) => error instanceof UsageError && reason.test(error.message), argv.join(' '));
});

test('D3.7.6: answers files only apply to a resumed headless thread', () => {
  assert.equal(parseArgs(['-p', '-r', 'h-one', '--answers-file', 'answer.json']).answersFile, 'answer.json');
  for (const argv of [
    ['--answers-file', 'answer.json'],
    ['-p', '--answers-file', 'answer.json'],
    ['-p', '-r', 'h-one', '--answers-file', 'answer.json', 'another prompt'],
    ['-p', '-r', 'h-one', '--answers-file', 'answer.json', '--mode', 'build'],
  ]) assert.throws(() => parseArgs(argv), UsageError, argv.join(' '));
});

test('D3.7.6: image and skill flags are explicit headless inputs', () => {
  const args = parseArgs(['-p', '--image', 'a.png', '--image=b.jpg', '--skill', 'review', 'Inspect']);
  assert.deepEqual(args.images, ['a.png', 'b.jpg']);
  assert.equal(args.skill, 'review');
  for (const argv of [
    ['--image', 'a.png'],
    ['--skill', 'review'],
    ['-p', '-r', 'h-one', '--answers-file', 'answer.json', '--image', 'a.png'],
    ['-p', '-r', 'h-one', '--answers-file', 'answer.json', '--skill', 'review'],
  ]) assert.throws(() => parseArgs(argv), UsageError, argv.join(' '));
});

function isolatedCliSession(policy, host) {
  const renderer = { replaying: false, endTurn() {}, item() {} };
  const session = new Session(renderer, parseArgs([]), policy);
  session.sessionId = 'h-test-session';
  session.host = host;
  return session;
}

test('D3.7.6: stopping while policy reloads prevents the initial prompt from being sent', async () => {
  const gate = Promise.withResolvers();
  let session;
  let sent = 0;
  session = isolatedCliSession({ reloadIfChanged: () => gate.promise }, {
    cancelTurn: async () => ({ status: 'terminal' }),
    sendTurn: async () => {
      sent += 1;
      setImmediate(() => session.event('turnCompleted', { sessionId: session.sessionId, turnId: 'turn-original', outcome: { kind: 'completed', params: { terminal: 'completed' } } }));
      return { turnId: 'turn-original', disposition: 'started' };
    },
  });
  const running = session.run('Original prompt');
  await session.cancel();
  gate.resolve();
  const end = await running;
  assert.equal(sent, 0, 'a stopped prompt never reaches the host');
  assert.equal(end.outcome.params.terminal, 'cancelled');
});

test('D3.7.6: stopping during policy reload leaves a question unanswered', async () => {
  const gate = Promise.withResolvers();
  let responded = 0;
  const session = isolatedCliSession({ reloadIfChanged: () => gate.promise }, {
    cancelTurn: async () => ({ status: 'terminal' }),
    respondUserInput: async () => { responded += 1; return { status: 'accepted' }; },
  });
  const answering = session.answer({ userInputId: 'question' }, { action: 'cancel' });
  await session.cancel();
  gate.resolve();
  const end = await answering;
  assert.equal(responded, 0, 'the stopped answer does not settle the question');
  assert.equal(end.outcome.params.terminal, 'cancelled');
});

test('D3.7.6: unqueue during an answer does not consume the answer waiter', async () => {
  const gate = Promise.withResolvers();
  const entered = Promise.withResolvers();
  let session;
  session = isolatedCliSession({ reloadIfChanged: async () => {} }, {
    sendTurn: async () => ({ turnId: 'turn-queued', disposition: 'queued' }),
    unqueueTurn: ({ turnId }) => session.event('turnCompleted', { sessionId: session.sessionId, turnId, outcome: { kind: 'unqueued' } }),
    respondUserInput: async () => { entered.resolve(); await gate.promise; return { status: 'accepted' }; },
  });
  session.event('turnStarted', { sessionId: session.sessionId, turnId: 'turn-current' });
  await session.followUp('Later', 'queue');
  const answer = session.answer({ userInputId: 'question' }, { action: 'cancel' });
  await entered.promise;
  await session.dropQueuedFollowUps();
  await new Promise((resolve) => setImmediate(resolve));
  gate.resolve();
  assert.equal(await answer, null);
  const end = await Promise.race([session.nextFollowUp(), new Promise((resolve) => setTimeout(() => resolve('timed out'), 250))]);
  assert.notEqual(end, 'timed out', 'the queued turn still completes');
  assert.equal(end.turnId, 'turn-queued');
  assert.equal(end.outcome.kind, 'unqueued');
});

test('D3.7.6: a queued message is admitted while a steer is still being saved', async () => {
  const gate = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const calls = [];
  const session = isolatedCliSession({ reloadIfChanged: async () => {} }, {
    sendTurn: async (request) => {
      calls.push(request);
      if (request.ifBusy === 'steer') { entered.resolve(); await gate.promise; return { turnId: 'turn-current', disposition: 'steered' }; }
      return { turnId: 'turn-queued', disposition: 'queued' };
    },
  });
  session.event('turnStarted', { sessionId: session.sessionId, turnId: 'turn-current' });
  const steering = session.followUp('Guidance', 'steer');
  await entered.promise;
  const queued = session.followUp('Later', 'queue');
  try {
    const result = await Promise.race([queued, new Promise((resolve) => setTimeout(() => resolve('timed out'), 250))]);
    assert.notEqual(result, 'timed out', 'saving a steer does not block admission of the follow-up');
    assert.equal(result.disposition, 'queued');
    assert.deepEqual(calls.map((call) => call.ifBusy), ['steer', 'queue']);
  } finally {
    gate.resolve();
    await steering;
    await queued.catch(() => {});
  }
});

test('environment keys and addresses lay over the app keychain', () => {
  const keychain = JSON.stringify({ anthropic: { key: 'kc-anthropic' }, 'custom-1': { key: 'kc-custom', baseUrl: 'https://llm.example/v1', name: 'Mine', wire: 'openai' } });
  const read = () => keychain;
  const merged = loadCredentials({ keychain: true, platform: 'darwin', read, env: { ANTHROPIC_API_KEY: 'env-anthropic', GEMINI_API_KEY: 'env-google', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9999' } });
  assert.deepEqual(merged.anthropic, { key: 'env-anthropic', baseUrl: 'http://127.0.0.1:9999/v1' });
  assert.deepEqual(merged.google, { key: 'env-google' });
  assert.equal(merged['custom-1'].baseUrl, 'https://llm.example/v1', 'a custom endpoint keeps its address');
  assert.deepEqual(loadCredentials({ keychain: false, platform: 'darwin', read, env: {} }), {}, '--no-keychain skips the app entry');
  assert.deepEqual(loadCredentials({ keychain: true, platform: 'linux', read, env: {} }), {}, 'only macOS has the app keychain');
  assert.deepEqual(keychainCredentials(() => Buffer.from(keychain).toString('hex')).anthropic, { key: 'kc-anthropic' }, 'hex output from security is decoded');
  assert.deepEqual(keychainCredentials(() => { throw new Error('not found'); }), {});
  assert.deepEqual(keychainCredentials(() => 'not json'), {});
  assert.throws(() => envCredentials({ OPENAI_BASE_URL: 'http://evil.example/v1' }), /https address/);
  const mcpOAuth = keychainMcpOAuthTokens({
    keychain: true,
    platform: 'darwin',
    read: () => JSON.stringify({
      'https://mcp.example/mcp': { accessToken: 'tok-1', tokenEndpoint: 'https://auth.example/token' },
      'http://insecure.example/mcp': { accessToken: 'tok-2', tokenEndpoint: 'https://auth.example/token' },
    }),
  });
  assert.equal(mcpOAuth['https://mcp.example/mcp'].accessToken, 'tok-1');
  assert.equal(mcpOAuth['http://insecure.example/mcp'], undefined);
  assert.deepEqual(keychainMcpOAuthTokens({ keychain: false, platform: 'darwin', read: () => '{}' }), {});
});

test('D3.7.7: CLI OAuth writes canonicalize, merge with a fresh read, and delete the last entry', () => {
  let stored = JSON.stringify({
    'https://other.example/mcp': { accessToken: 'other-token', tokenEndpoint: 'https://auth.example/token' },
  });
  const calls = [];
  const run = (args) => {
    calls.push(args);
    if (args[0] === 'find-generic-password') return stored;
    if (args[0] === 'add-generic-password') stored = args.at(-1);
    if (args[0] === 'delete-generic-password') stored = '';
    return '';
  };
  const saved = saveKeychainMcpOAuthToken('https://MCP.Example.com:443/v1?ignored=1#fragment', {
    accessToken: '  fresh-access  ',
    refreshToken: 'fresh-refresh',
    tokenEndpoint: 'https://auth.example/token?client=1',
    authorizationServer: 'https://auth.example/',
  }, { keychain: true, platform: 'darwin', read: run, run });
  assert.deepEqual(Object.keys(saved).sort(), ['https://mcp.example.com/v1', 'https://other.example/mcp'], 'the write merges into the freshly read document');
  assert.equal(JSON.parse(stored)['https://mcp.example.com/v1'].accessToken, 'fresh-access');
  assert.equal(JSON.parse(stored)['https://mcp.example.com/v1'].tokenEndpoint, 'https://auth.example/token?client=1');
  assert.equal(calls.some((args) => args[0] === 'add-generic-password' && args.includes('-U')), true, 'security updates an existing generic-password item');
  const afterOther = removeKeychainMcpOAuthToken('https://OTHER.example/mcp#ignored', { keychain: true, platform: 'darwin', read: run, run });
  assert.deepEqual(Object.keys(afterOther), ['https://mcp.example.com/v1']);
  const empty = removeKeychainMcpOAuthToken('https://mcp.example.com/v1', { keychain: true, platform: 'darwin', read: run, run });
  assert.deepEqual(empty, {});
  assert.equal(stored, '', 'removing the last token deletes the keychain entry');
  assert.equal(calls.some((args) => args[0] === 'delete-generic-password'), true);
  assert.throws(() => normalizeMcpOAuthCredential('http://remote.example/mcp', { accessToken: 'x', tokenEndpoint: 'https://auth.example/token' }), /requires https/);
  assert.throws(() => normalizeMcpOAuthCredential('https://mcp.example/mcp', { accessToken: ' ', tokenEndpoint: 'https://auth.example/token' }), /access token/);
});

test('a provider address must be https, or http on this machine', () => {
  assert.equal(safeBaseUrl('https://api.example.com/v1/'), 'https://api.example.com/v1');
  assert.equal(safeBaseUrl('http://localhost:1234/v1'), 'http://localhost:1234/v1');
  assert.equal(safeBaseUrl('http://10.0.0.2/v1'), null);
  assert.equal(safeBaseUrl('https://user:pass@example.com'), null);
  assert.equal(safeBaseUrl('file:///etc/passwd'), null);
});

test('app defaults come from the app settings file, and unusable ones are dropped', async () => {
  const file = join(temporary, 'glitter.json');
  await writeFile(file, JSON.stringify({ settings: { defaultModel: 'anthropic/claude-x', defaultEffort: 'high', defaultApprovalMode: 'guarded', harnessRules: [{ effect: 'deny', rule: 'Read(.env)' }, { effect: 'maybe', rule: 'x' }] } }));
  assert.deepEqual(appDefaults(file), { modelId: 'anthropic/claude-x', effort: 'high', approvalMode: 'guarded', rules: [{ effect: 'deny', rule: 'Read(.env)' }] });
  await writeFile(file, JSON.stringify({ settings: { defaultModel: 'grok-4.7' } }));
  assert.deepEqual(appDefaults(file), { rules: [] }, 'a model id without a provider is from an earlier agent');
  assert.deepEqual(appDefaults(join(temporary, 'missing.json')), { rules: [] });
  await writeFile(file, JSON.stringify({ settings: { harnessLimits: { maxSteps: 12, retryElapsedMs: 0, approvalTtlMs: 'bad' } } }));
  assert.deepEqual(appDefaults(file), { rules: [], limits: { maxSteps: 12, maxSubagentSteps: 24, approvalTtlMs: 600_000, retryElapsedMs: 0 } });
  await writeFile(file, JSON.stringify({ settings: { harnessFallbacks: [' a/b ', 'a/b', 7, '', 'c/d', 'e/f', 'g/h', 'i/j'] } }));
  assert.deepEqual(appDefaults(file).fallbacks, ['a/b', 'c/d', 'e/f', 'g/h', 'i/j'], 'the CLI reads the same bounded chain');
  await writeFile(file, JSON.stringify({ settings: { harnessDiagnostics: { enabled: true, rules: [{ extensions: ['.TS'], command: ' tsc ' }, { extensions: '.ts', command: 'wrong' }] } } }));
  assert.deepEqual(appDefaults(file).diagnostics, { enabled: true, rules: [{ extensions: ['.ts'], command: 'tsc' }] }, 'the CLI reads the same post-edit diagnostics');
  await writeFile(file, JSON.stringify({ settings: { harnessDiagnostics: { enabled: false, rules: [{ extensions: ['.ts'], command: 'tsc' }] } } }));
  assert.equal(appDefaults(file).diagnostics, undefined, 'a disabled diagnostics setting is not applied');
  await writeFile(file, JSON.stringify({ settings: {
    orchestratorEnabled: true,
    orchestratorGoal: 'output',
    orchestratorModels: {
      lead: { modelId: 'anthropic/claude-lead', providerId: 'anthropic' },
      builder: { modelId: 'openai/gpt-builder' },
      small: { modelId: 'x'.repeat(601) },
      router: { modelId: 'google/gemini-router', providerId: 'google' },
    },
  } }));
  assert.deepEqual(appDefaults(file).orchestrator, {
    goal: 'output',
    models: {
      lead: { modelId: 'anthropic/claude-lead', providerId: 'anthropic' },
      builder: { modelId: 'openai/gpt-builder' },
      small: { modelId: 'openai/gpt-builder' },
      router: { modelId: 'google/gemini-router', providerId: 'google' },
    },
  }, 'persisted defaults resolve Small-task from Builder like the app');
  const audited = JSON.parse(await readFile(file, 'utf8'));
  audited.settings.orchestratorModels.auditor = { modelId: ' google/gemini-3-pro ', providerId: 'google' };
  await writeFile(file, JSON.stringify(audited));
  assert.deepEqual(appDefaults(file).orchestrator.models.auditor, { modelId: 'google/gemini-3-pro', providerId: 'google' }, 'the Blind reviewer carries over, with no fallback');
  audited.settings.orchestratorModels.auditor = { modelId: '' };
  await writeFile(file, JSON.stringify(audited));
  assert.equal('auditor' in appDefaults(file).orchestrator.models, false, 'an empty Blind reviewer is dropped, not filled in');
  await disableOrchestrator(file);
  assert.equal(appDefaults(file).orchestrator, undefined, 'a disabled Orchestrator default is never applied implicitly');
  async function disableOrchestrator(path) {
    const parsed = JSON.parse(await readFile(path, 'utf8'));
    parsed.settings.orchestratorEnabled = false;
    await writeFile(path, JSON.stringify(parsed));
  }
  assert.equal(appDataDir('/Users/me', 'darwin'), '/Users/me/Library/Application Support/com.glitter.desktop');
});

test('CLI keeps global and canonical-root rules separate', async () => {
  const file = join(temporary, 'workspace-rules.json');
  const global = { effect: 'deny', rule: 'Bash(git push *)' };
  const local = { effect: 'allow', rule: 'Bash(npm test)' };
  await writeFile(file, JSON.stringify({ settings: { harnessRules: [global], workspaceHarnessRules: { '/repo': [local], '/other': [{ effect: 'deny', rule: 'Read(local.txt)' }] } } }));
  assert.deepEqual(appDefaults(file, '/repo').rules, [global], 'a workspace rule never becomes a global rule');
  assert.deepEqual(appDefaults(file, '/repo').workspaceRules, [local]);
  assert.deepEqual(appDefaults(file, '/repo/subfolder').workspaceRules, [], 'arbitrary nested folders are separate scopes');
  assert.deepEqual(appDefaults(file, '/unrelated').workspaceRules, []);
  assert.deepEqual(appDefaults(file).rules, [global]);
  assert.equal(appDefaults(file).workspaceRules, undefined);
  const worktree = join(temporary, 'worktrees', createHash('sha256').update('/repo').digest('hex').slice(0, 16), 'thread');
  await mkdir(worktree, { recursive: true });
  const canonical = await realpath(worktree);
  assert.equal(canonicalWorkspaceRoot(canonical, file), '/repo', 'app-managed worktrees resolve to their source without reading .git');
  assert.deepEqual(appDefaults(file, canonical).workspaceRules, [local]);
});

test('D3.7.1: CLI trust and rules bind to the canonical root, never to another session root', async () => {
  const file = join(temporary, 'policy-settings.json');
  const global = { effect: 'deny', rule: 'Bash(git push *)' };
  const a = { effect: 'allow', rule: 'Bash(npm test)' };
  const b = { effect: 'deny', rule: 'Read(.env)' };
  await writeFile(file, JSON.stringify({ settings: { harnessRules: [global], workspaceHarnessRules: { '/repo-a': [a], '/repo-b': [b] } } }));
  const installed = [];
  const policy = new CliRootPolicy({
    targetRoot: '/repo-a',
    authorization: { workspaceTrusted: true, configurationDigest: 'digest-a' },
    settingsFile: file,
    applySettings: () => {},
    applyWorkspaceRules: (root, rules) => installed.push([root, rules]),
  });
  assert.deepEqual(policy.authorization('s1', '/repo-a'), { workspaceTrusted: true, configurationDigest: 'digest-a' });
  assert.equal(policy.authorization('s2', '/repo-b'), undefined, 'another root has no trust or MCP digest');
  assert.equal(policy.authorization('s3'), undefined, 'an unknown root starts untrusted');
  assert.deepEqual(installed, [['/repo-a', [a]], ['/repo-b', [b]]], 'each root installs only its own workspace rules');
  const worktree = join(temporary, 'worktrees', createHash('sha256').update('/repo-a').digest('hex').slice(0, 16), 'thread');
  await mkdir(worktree, { recursive: true });
  assert.deepEqual(policy.authorization('s4', await realpath(worktree)), { workspaceTrusted: true, configurationDigest: 'digest-a' }, 'a worktree follows its source root');
  const bare = new CliRootPolicy({ targetRoot: '/repo-a', authorization: undefined, settingsFile: file, applySettings: () => {}, applyWorkspaceRules: (root, rules) => installed.push([root, rules]) });
  assert.equal(bare.authorization('s5', '/repo-a'), undefined, 'no flags means no trust');
});

test('D3.7.2: Settings and the CLI normalize the same fixture identically', () => {
  const fixture = {
    harnessRules: [
      { effect: 'deny', rule: ' Bash(git push *) ' },
      { effect: 'deny', rule: 'Bash(git push *)' },
      { effect: 'maybe', rule: 'Bash(rm *)' },
    ],
    workspaceHarnessRules: { '/repo-a': [{ effect: 'allow', rule: 'Bash(npm test)' }], 'relative': [{ effect: 'deny', rule: 'Read(.env)' }] },
    harnessHooks: [{ tool: 'bash', command: ' npm test ' }, { tool: 'bash', command: 'npm test' }, { tool: '', command: 'nope' }],
    harnessDiagnostics: { enabled: true, rules: [{ extensions: ['.TS', '.ts'], command: ' tsc ' }, { extensions: 'ts', command: 'bad' }] },
    harnessFallbacks: [' a/b ', 'a/b', 7, 'b'.repeat(201), 'c/d'],
    protectedPaths: ['.env', ' .env ', 'bad\u0001path', '/absolute'],
    harnessLimits: { maxSteps: 12, approvalTtlMs: 'bad', retryElapsedMs: 999_999 },
    outputStyles: [{ name: ' Concise ', instructions: ' Keep answers short. ' }, { name: 'concise', instructions: 'A duplicate name is dropped.' }, { name: '', instructions: 'Unnamed is dropped.' }, { name: 'Long', instructions: 'x'.repeat(4001) }],
    outputStyleId: 'CONCISE',
  };
  const shared = normalizeSettingsPolicy(fixture);
  const desktop = settingsFields(fixture);
  assert.deepEqual(desktop.harnessRules, shared.rules);
  assert.deepEqual(desktop.workspaceHarnessRules, shared.workspaceRules);
  assert.deepEqual(desktop.harnessHooks, shared.hooks);
  assert.deepEqual(desktop.harnessDiagnostics, shared.diagnostics);
  assert.deepEqual(desktop.harnessFallbacks, shared.fallbacks);
  assert.deepEqual(desktop.harnessLimits, shared.limits);
  assert.deepEqual(desktop.outputStyles, shared.outputStyles);
  assert.equal(desktop.outputStyleId, shared.outputStyleId);
  assert.deepEqual(shared.outputStyles, [{ name: 'Concise', instructions: 'Keep answers short.' }], 'output styles normalize once');
  assert.equal(shared.outputStyleId, 'Concise', 'the chosen style matches case-insensitively');
  assert.deepEqual(desktop.protectedPaths, normalizeProtectedPaths(fixture.protectedPaths));
  assert.ok(shared.rules.length === 1 && shared.hooks.length === 1 && shared.fallbacks.length === 2, 'invalid and duplicate entries are dropped once');
});

test('disabled diagnostics keep their validated rules through a desktop settings round trip', () => {
  const rules = [{ extensions: ['.ts'], command: 'npm run typecheck' }];
  const saved = settingsFields({ harnessDiagnostics: { enabled: false, rules } });
  assert.deepEqual(settingsFields(saved).harnessDiagnostics, { enabled: false, rules });
});

test('CLI checks the same default settings path it reads', async () => {
  const reads = [];
  const policy = new CliRootPolicy({
    targetRoot: temporary, applySettings() {}, applyWorkspaceRules() {},
    read(file) { reads.push(file); return normalizeSettingsPolicy({}); },
  });
  await Promise.all([policy.reloadIfChanged(), policy.reloadIfChanged()]);
  assert.deepEqual(reads, [join(appDataDir(), 'glitter.json')]);
});

test('D3.7.2: a settings change is reapplied; a malformed one keeps the narrow policy', async () => {
  const file = join(temporary, 'live-policy.json');
  const allow = [{ effect: 'allow', rule: 'Bash(npm test)' }];
  const deny = [{ effect: 'deny', rule: 'Bash(touch denied-by-a-change.txt)' }];
  await writeFile(file, JSON.stringify({ settings: { harnessRules: allow } }));
  const applied = [];
  const notices = [];
  const policy = new CliRootPolicy({
    targetRoot: '/repo-a',
    settingsFile: file,
    applySettings: (next) => applied.push(next.rules),
    applyWorkspaceRules: () => {},
    notice: (message) => notices.push(message),
  });
  assert.deepEqual(applied[0], allow);
  await writeFile(file, JSON.stringify({ settings: { harnessRules: deny, harnessHooks: [{ tool: '', command: 'bad' }] } }));
  await policy.reloadIfChanged();
  assert.deepEqual(applied.at(-1), deny, 'a new deny is live before the next guard');
  assert.match(notices.join(' '), /1 hook skipped/);
  await writeFile(file, '{not json');
  await policy.reloadIfChanged();
  assert.deepEqual(applied.at(-1), deny, 'a malformed update never widens policy');
  assert.match(notices.join(' '), /keeping the previous policy/);
});

test('a settings file that cannot be parsed at startup falls back to the defaults', async () => {
  const file = join(temporary, 'broken-startup.json');
  await writeFile(file, '{ "settings": { "harnessRules": [');
  const applied = [];
  const notices = [];
  const policy = new CliRootPolicy({
    targetRoot: '/repo-a',
    settingsFile: file,
    applySettings: (next) => applied.push(next),
    applyWorkspaceRules: () => {},
    notice: (message) => notices.push(message),
  });
  assert.deepEqual(applied, [normalizeSettingsPolicy({})], 'the command still starts, with nothing granted');
  assert.match(notices.join(' '), /could not be read; using the defaults/);
  const deny = [{ effect: 'deny', rule: 'Bash(touch denied-by-a-repair.txt)' }];
  await writeFile(file, JSON.stringify({ settings: { harnessRules: deny } }));
  await policy.reloadIfChanged();
  assert.deepEqual(applied.at(-1).rules, deny, 'a repaired file is live at the next checkpoint');
});

test('a reload that fails to apply resolves and keeps the previous policy', async () => {
  const file = join(temporary, 'apply-failure.json');
  const allow = [{ effect: 'allow', rule: 'Bash(npm test)' }];
  const deny = [{ effect: 'deny', rule: 'Bash(touch denied-by-a-retry.txt)' }];
  await writeFile(file, JSON.stringify({ settings: { harnessRules: allow } }));
  const applied = [];
  const notices = [];
  let refuse = false;
  const policy = new CliRootPolicy({
    targetRoot: '/repo-a',
    settingsFile: file,
    applySettings: (next) => { if (refuse) throw new Error('the host refused the policy'); applied.push(next.rules); },
    applyWorkspaceRules: () => {},
    notice: (message) => notices.push(message),
  });
  assert.deepEqual(applied[0], allow);
  refuse = true;
  await writeFile(file, JSON.stringify({ settings: { harnessRules: deny } }));
  await assert.doesNotReject(() => policy.reloadIfChanged(), 'an approval waiting on this reload is never left undecided');
  assert.deepEqual(applied.at(-1), allow, 'the previous policy is still the applied one');
  assert.match(notices.join(' '), /could not be applied; keeping the previous policy/);
  refuse = false;
  await writeFile(file, JSON.stringify({ settings: { harnessRules: deny, harnessFallbacks: ['openai/gpt-5'] } }));
  await policy.reloadIfChanged();
  assert.deepEqual(applied.at(-1), deny, 'the chain survives a failed apply');
});

test('a notifier that throws cannot strand a reload', async () => {
  const file = join(temporary, 'notifier-failure.json');
  await writeFile(file, JSON.stringify({ settings: { harnessRules: [{ effect: 'allow', rule: 'Bash(npm test)' }] } }));
  const policy = new CliRootPolicy({
    targetRoot: '/repo-a',
    settingsFile: file,
    applySettings: () => {},
    applyWorkspaceRules: () => {},
    notice: () => { throw new Error('stdout is gone'); },
  });
  await writeFile(file, JSON.stringify({ settings: { harnessRules: [{ effect: 'deny', rule: 'Bash(rm -rf /)' }] } }));
  await assert.doesNotReject(() => policy.reloadIfChanged());
});

test('CLI reads both retired hide keys and the acknowledged migration receipt', async () => {
  const file = join(temporary, 'legacy-models.json');
  await writeFile(file, JSON.stringify({ settings: { hiddenModels: ['harness|openrouter|openrouter/anthropic/hidden'], hiddenProviders: ['harness:openai'] } }));
  const migration = { models: ['openrouter/anthropic/hidden'], providers: ['openai'], acknowledged: false };
  assert.deepEqual(appDefaults(file).modelLibraryMigration, migration);
  await writeFile(file, JSON.stringify({ settings: { modelLibraryMigration: { ...migration, acknowledged: true } } }));
  assert.deepEqual(appDefaults(file).modelLibraryMigration, { ...migration, acknowledged: true });
});

test('terminal output drops escape sequences and control characters', () => {
  assert.equal(safeText('ok\u001b[2J\u001b]0;pwned\u0007 done\r\n\u0000x'), 'ok done\nx');
  assert.equal(safeText('tab\tand\nnewline'), 'tab\tand\nnewline');
  assert.equal(toolSummary({ commandText: 'ls -la' }), '$ ls -la');
  assert.equal(toolSummary({ args: JSON.stringify({ path: 'src/a.ts' }) }), 'src/a.ts');
  assert.equal(toolSummary({ args: 'not json' }), '');
});

test('an export file is private, whole, and never written through a symlink', async () => {
  const directory = await mkdtemp(join(temporary, 'export-file-'));
  const target = join(directory, 'thread.md');
  await writeExportFile(target, 'first\n');
  assert.equal(await readFile(target, 'utf8'), 'first\n');
  assert.equal((await stat(target)).mode & 0o777, 0o600, 'only its owner can read it');
  await assert.rejects(() => writeExportFile(target, 'second\n', false), /already exists/);
  assert.equal(await readFile(target, 'utf8'), 'first\n', 'a refused write leaves the file alone');
  await writeExportFile(target, 'second\n', true);
  assert.equal(await readFile(target, 'utf8'), 'second\n');
  const link = join(directory, 'link.md');
  await symlink(target, link);
  await assert.rejects(() => writeExportFile(link, 'third\n', true), /symbolic link/);
  assert.equal(await readFile(target, 'utf8'), 'second\n', 'the link target is untouched');
  assert.deepEqual((await readdir(directory)).filter((name) => name.endsWith('.tmp')), [], 'no temporary file is left behind');
});

// ─── Whole runs ───────────────────────────────────────────────────────────

test('CLI refuses an app-owned thread without calling the provider, then resumes after close', async (t) => {
  const cwd = await project();
  const directory = await mkdtemp(join(temporary, 'writer-'));
  const app = new HarnessHost(() => {}, new SessionStore(directory));
  t.after(() => app.stop());
  const { sessionId } = await app.startSession({ workspaceRoot: cwd, modelId: 'anthropic/claude-test' });
  const { url, requests } = await provider([text('Handed off.')]);
  const options = { cwd, url, env: { GLITTER_HARNESS_DIR: directory } };
  const refused = await run(['-p', 'Continue', '-r', sessionId], options);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /open in another Glitter process[\s\S]*Close/);
  assert.equal(requests.length, 0);
  await app.closeSession({ sessionId });
  const resumed = await run(['-p', 'Continue', '-r', sessionId], options);
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.match(resumed.stdout, /Handed off/);
  assert.equal(requests.length, 1);
});

test('D3.7.7: memory list shows bounded metadata without a provider and respects workspace trust', async () => {
  assert.equal(parseArgs(['memory', 'list']).command, 'memory-list');
  assert.equal(parseArgs(['--', 'memory', 'list']).prompt, 'memory list');
  assert.throws(() => parseArgs(['memory', 'bogus']), /memory list/);
  const cwd = await project();
  const other = await project();
  const directory = await mkdtemp(join(temporary, 'memory-cli-'));
  const host = new HarnessHost(() => {}, new SessionStore(directory));
  await host.memorySave({ scope: 'global', title: 'Saved workflow', content: 'body not listed' });
  await host.memorySave({ scope: 'project', title: 'Workspace decision', content: 'body not listed', workspaceRoot: cwd, projectTrusted: true });
  const api = await provider([]);
  const env = { GLITTER_HARNESS_DIR: directory, ANTHROPIC_API_KEY: '' };
  const untrusted = await run(['memory', 'list'], { cwd, url: api.url, env });
  assert.equal(untrusted.code, 0, untrusted.stderr);
  assert.match(untrusted.stdout, /global.*Saved workflow/);
  assert.doesNotMatch(untrusted.stdout, /Workspace decision|body not listed/);
  const trusted = await run(['--trust', 'memory', 'list'], { cwd, url: api.url, env });
  assert.equal(trusted.code, 0, trusted.stderr);
  assert.match(trusted.stdout, /project.*Workspace decision/);
  assert.doesNotMatch(trusted.stdout, /body not listed/);
  const switched = await run(['--trust', '-C', other, 'memory', 'list'], { cwd, url: api.url, env });
  assert.equal(switched.code, 0, switched.stderr);
  assert.doesNotMatch(switched.stdout, /Workspace decision/);
  assert.equal(api.requests.length, 0);
});

test('D3.7.7: CLI saves from stdin and deletes one entry only after confirmation', async () => {
  const cwd = await project();
  const directory = await mkdtemp(join(temporary, 'memory-cli-write-'));
  const api = await provider([]);
  const opts = { cwd, url: api.url, env: { GLITTER_HARNESS_DIR: directory, ANTHROPIC_API_KEY: '' } };
  assert.equal(parseArgs(['memory', 'save', 'global', 'Title']).command, 'memory-save');
  assert.throws(() => parseArgs(['memory', 'save', 'global', 'Title', 'body']), /memory save/);
  const refused = await run(['memory', 'save', 'project', 'Project title'], { ...opts, input: 'private body' });
  assert.notEqual(refused.code, 0);
  const saved = await run(['--trust', 'memory', 'save', 'project', 'Project title'], { ...opts, input: 'private body' });
  assert.equal(saved.code, 0, saved.stderr);
  const id = saved.stdout.match(/m-[a-z0-9]{4,32}/)?.[0];
  assert.ok(id);
  assert.doesNotMatch(saved.stdout + saved.stderr, /private body|Project title/);
  assert.notEqual((await run(['--trust', 'memory', 'delete', 'project', id], opts)).code, 0);
  assert.notEqual((await run(['memory', 'delete', 'project', id, '--yes'], opts)).code, 0);
  const listed = await run(['--trust', 'memory', 'list'], opts);
  assert.match(listed.stdout, /Project title/);
  assert.doesNotMatch(listed.stdout, /private body/);
  assert.equal((await run(['--trust', 'memory', 'delete', 'project', id, '--yes'], opts)).code, 0);
  assert.doesNotMatch((await run(['--trust', 'memory', 'list'], opts)).stdout, /Project title/);
  assert.equal(api.requests.length, 0);
});

test('D3.7.3: fork and export run without a provider and leave the source thread alone', async () => {
  const cwd = await project();
  const directory = await mkdtemp(join(temporary, 'fork-export-'));
  const store = new SessionStore(directory);
  const now = new Date().toISOString();
  await store.create({ sessionId: 'h-source-thread', workspaceRoot: cwd, title: 'Export me', createdAt: now, updatedAt: now });
  await store.append('h-source-thread', [
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'hello' }] } },
    { type: 'checkpoint', checkpoint: { kind: 'turn', turnId: 'turn-1', state: 'completed' } },
    { type: 'item', item: { itemId: 'u1', kind: 'userMessage', turnId: 'turn-1', status: 'completed', text: 'hello' } },
    { type: 'item', item: { itemId: 'a1', kind: 'agentMessage', turnId: 'turn-1', status: 'completed', text: 'hi there' } },
  ]);
  const log = join(directory, 'sessions', 'h-source-thread.jsonl');
  const before = await readFile(log);
  const api = await provider([]);
  const env = { GLITTER_HARNESS_DIR: directory, ANTHROPIC_API_KEY: '', ANTHROPIC_BASE_URL: '' };

  const forked = await run(['fork', 'h-source-thread'], { cwd, url: api.url, env });
  assert.equal(forked.code, 0, forked.stderr);
  const newId = forked.stdout.trim();
  assert.match(newId, /^h-[a-z0-9-]{8,64}$/);
  assert.deepEqual(await readFile(log), before, 'the source log is byte-for-byte unchanged');
  const listed = await run(['sessions'], { cwd, url: api.url, env });
  assert.match(listed.stdout, new RegExp(newId), 'the fork is a thread of this folder');
  const usage = await run(['fork'], { cwd, url: api.url, env });
  assert.equal(usage.code, 2, 'a parser error is not a prompt');
  assert.match(usage.stderr, /needs a thread id/);

  const json = join(temporary, 'export.json');
  const exported = await run(['export', 'h-source-thread', '--format', 'json', '--output', json], { cwd, url: api.url, env });
  assert.equal(exported.code, 0, exported.stderr);
  assert.equal(JSON.parse(await readFile(json, 'utf8')).title, 'Export me');
  assert.equal((await stat(json)).mode & 0o777, 0o600);
  const piped = await run(['export', 'h-source-thread'], { cwd, url: api.url, env });
  assert.equal(piped.code, 0, piped.stderr);
  assert.match(piped.stdout, /## You[\s\S]*hello[\s\S]*## Assistant[\s\S]*hi there/);

  const mismatch = await run(['export', 'h-source-thread'], { cwd: await project(), url: api.url, env });
  assert.equal(mismatch.code, 1);
  assert.match(mismatch.stderr, /another workspace/);
  assert.equal(api.requests.length, 0, 'no provider call is made');
});

test('D3.7.4: /history pages backward through safe, bounded transcript text', async () => {
  const cwd = await project();
  const directory = await mkdtemp(join(temporary, 'history-pages-'));
  const records = Array.from({ length: 45 }, (_, index) => ({
    type: 'item',
    item: { itemId: `msg-${index + 1}`, kind: 'userMessage', turnId: index === 44 ? 'turn-45\u001b[2J' : `turn-${index + 1}`, status: 'completed', text: index === 44 ? 'message-45 \u001b[2Junsafe' : `message-${index + 1}` },
  }));
  const log = await seedThread(directory, cwd, 'h-history-thread', records, 'History');
  const before = await readFile(log);
  const api = await provider([]);
  const result = await run([], {
    cwd,
    url: api.url,
    env: { GLITTER_HARNESS_DIR: directory },
    input: '/history h-history-thread\n/history older\n/history older\n/exit\n',
  });
  assert.equal(result.code, 0, result.stderr);
  const pages = result.stdout.split('Thread h-history-thread').slice(1);
  assert.equal(pages.length, 3, 'three bounded pages cover the thread');
  assert.match(pages[0], /20 saved entries/);
  assert.match(pages[0], /message-45/);
  assert.match(pages[0], /message-26/);
  assert.doesNotMatch(pages[0], /message-25/);
  assert.match(pages[1], /20 saved entries/);
  assert.match(pages[1], /message-25/);
  assert.match(pages[1], /message-6/);
  assert.doesNotMatch(pages[1], /message-5/);
  assert.match(pages[2], /5 saved entries/);
  assert.match(pages[2], /message-5/);
  assert.match(pages[2], /message-1/);
  assert.match(pages[2], /Beginning of thread/);
  assert.equal(result.stdout.includes('\u001b'), false, 'transcript text cannot move the terminal cursor');
  assert.deepEqual(await readFile(log), before, 'reading history never changes the source log');
  assert.equal(api.requests.length, 0, 'history is read-only and never calls a provider');
});

test('D3.7.4: /export is id-selectable in chat', async () => {
  const cwd = await project();
  const directory = await mkdtemp(join(temporary, 'chat-export-'));
  const log = await seedThread(directory, cwd, 'h-export-thread', savedTurn('turn-1', 'hello', 'hi there'), 'Export me');
  const before = await readFile(log);
  const output = join(temporary, 'chat-export.json');
  const api = await provider([]);
  const result = await run([], {
    cwd,
    url: api.url,
    env: { GLITTER_HARNESS_DIR: directory },
    input: `/export h-export-thread\n/export h-export-thread --format json --output ${output}\n/exit\n`,
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /## You[\s\S]*hello[\s\S]*## Assistant[\s\S]*hi there/);
  assert.equal(JSON.parse(await readFile(output, 'utf8')).title, 'Export me');
  assert.equal((await stat(output)).mode & 0o777, 0o600);
  assert.deepEqual(await readFile(log), before, 'export never changes the source log');
  assert.equal(api.requests.length, 0, 'export never calls a provider');
});

test('D3.7.4: a failed resume keeps the current thread and sends no duplicate turn', async () => {
  const cwd = await project();
  const directory = await mkdtemp(join(temporary, 'resume-current-'));
  const log = await seedThread(directory, cwd, 'h-resume-thread', savedTurn('turn-1', 'first', 'first done'));
  const api = await provider([text('Kept the current thread.')]);
  const result = await run(['--resume', 'h-resume-thread'], {
    cwd,
    url: api.url,
    env: { GLITTER_HARNESS_DIR: directory },
    input: '/resume h-resume-thread\n/resume h-missing\nhello\n/exit\n',
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Already in h-resume-thread/);
  assert.match(result.stdout, /No thread h-missing/);
  assert.match(result.stdout, /Kept the current thread\./);
  assert.equal(api.requests.length, 1, 'only the new prompt reaches the provider');
  const items = await savedItems(log);
  assert.equal(items.filter((item) => item.kind === 'userMessage').length, 2, 'the original and the new message, not a replayed duplicate');
  assert.equal(items.filter((item) => item.kind === 'userMessage' && item.text === 'hello').length, 1);
});

test('D3.7.4: /fork reports provenance, preserves the source and attaches the copy', async () => {
  const cwd = await project();
  const directory = await mkdtemp(join(temporary, 'chat-fork-'));
  const log = await seedThread(directory, cwd, 'h-fork-thread', savedTurn('turn-1', 'first', 'first done'), 'Fork me');
  const before = await readFile(log);
  const workspaceBefore = await readFile(join(cwd, 'hello.txt'));
  const api = await provider([text('Fork reply.')]);
  const result = await run(['--resume', 'h-fork-thread'], {
    cwd,
    url: api.url,
    env: { GLITTER_HARNESS_DIR: directory },
    input: '/fork h-fork-thread\nworld\n/exit\n',
  });
  assert.equal(result.code, 0, result.stderr);
  const forked = result.stdout.match(/Forked h-fork-thread as (h-[a-z0-9-]+)/);
  assert.ok(forked, result.stdout);
  assert.match(result.stdout, /Conversation only; files unchanged/);
  assert.match(result.stdout, /Fork reply\./);
  assert.equal(api.requests.length, 1, 'the copy receives exactly one new turn');
  assert.deepEqual(await readFile(log), before, 'the source log is byte-for-byte unchanged');
  assert.deepEqual(await readFile(join(cwd, 'hello.txt')), workspaceBefore, 'forking restores no files');
  const forkItems = await savedItems(join(directory, 'sessions', `${forked[1]}.jsonl`));
  assert.equal(forkItems.filter((item) => item.kind === 'userMessage').length, 2, 'the copy has the saved message and the one new message');
  assert.equal(forkItems.filter((item) => item.kind === 'userMessage' && item.text === 'world').length, 1);
});

test('D3.7.4: /rewind forks before the selected turn and restores only the conversation', async () => {
  const cwd = await project();
  const directory = await mkdtemp(join(temporary, 'chat-rewind-'));
  await writeFile(join(cwd, 'kept.txt'), 'keep this file\n');
  const log = await seedThread(directory, cwd, 'h-rewind-thread', [
    ...savedTurn('turn-1', 'first', 'first done'),
    ...savedTurn('turn-2', 'second message', 'second done'),
  ], 'Rewind me');
  const before = await readFile(log);
  const api = await provider([text('Second try.')]);
  const result = await run(['--resume', 'h-rewind-thread'], {
    cwd,
    url: api.url,
    env: { GLITTER_HARNESS_DIR: directory },
    input: '/rewind turn-2\n\n/exit\n',
  });
  assert.equal(result.code, 0, result.stderr);
  const rewound = result.stdout.match(/Rewound h-rewind-thread as (h-[a-z0-9-]+) before turn-2/);
  assert.ok(rewound, result.stdout);
  assert.match(result.stdout, /Files unchanged/);
  assert.match(result.stdout, /Draft: second message/);
  assert.match(result.stdout, /Second try\./);
  assert.equal(api.requests.length, 1, 'the restored prompt is sent once');
  const request = JSON.stringify(api.requests[0].messages);
  assert.equal((request.match(/second message/g) ?? []).length, 1, 'the selected message appears once');
  assert.doesNotMatch(request, /second done/, 'the selected turn and everything after it are absent');
  assert.deepEqual(await readFile(log), before, 'the source log is byte-for-byte unchanged');
  assert.equal(await readFile(join(cwd, 'kept.txt'), 'utf8'), 'keep this file\n', 'conversation rewind never restores files');
  const forkLog = join(directory, 'sessions', `${rewound[1]}.jsonl`);
  const forkItems = await savedItems(forkLog);
  assert.equal(forkItems.some((item) => item.kind === 'agentMessage' && item.text === 'second done'), false);
  assert.equal(forkItems.filter((item) => item.kind === 'userMessage' && item.text === 'second message').length, 1, 'the fork has one copy of the resent message');
});

test('D3.7.4: an interactive cross-root resume keeps the thread folder for later commands', async () => {
  const a = await project();
  const b = await project();
  const directory = await mkdtemp(join(temporary, 'resume-folder-'));
  const log = await seedThread(directory, b, 'h-other-folder', savedTurn('turn-1', 'first', 'first done'));
  const before = await readFile(log);
  const api = await provider([]);
  const result = await run(['-C', a, '--resume', 'h-other-folder'], {
    cwd: a,
    url: api.url,
    env: { GLITTER_HARNESS_DIR: directory },
    input: '/status\n/fork h-other-folder\n/exit\n',
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`Folder\\s+${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(result.stdout, /Forked h-other-folder as h-/);
  assert.doesNotMatch(result.stdout, /another workspace/);
  assert.deepEqual(await readFile(log), before, 'the resumed source is not changed');
  assert.equal(api.requests.length, 0);
});

test('D3.7.5: glitter delete confirms, removes descendants and is idempotent', async () => {
  const cwd = await project();
  const directory = await mkdtemp(join(temporary, 'cli-delete-'));
  const parentLog = await seedThread(directory, cwd, 'h-delete-parent', savedTurn('turn-1', 'first', 'first done'), 'Delete me');
  const childStore = new SessionStore(directory);
  const now = new Date().toISOString();
  await childStore.create({
    sessionId: 'h-delete-child', workspaceRoot: cwd, title: 'Child', createdAt: now, updatedAt: now,
    delegation: { parentSessionId: 'h-delete-parent', depth: 1, profile: 'readonly', approvalMode: 'denyUnmatched', planMode: false },
  });
  const childLog = join(directory, 'sessions', 'h-delete-child.jsonl');
  const api = await provider([]);
  const env = { GLITTER_HARNESS_DIR: directory, ANTHROPIC_API_KEY: '', ANTHROPIC_BASE_URL: '' };

  const cancelled = await run(['delete', 'h-delete-parent'], { cwd, url: api.url, env, input: 'no\n' });
  assert.equal(cancelled.code, 1);
  assert.match(cancelled.stderr, /cancelled/);
  assert.equal(existsSync(parentLog), true);
  assert.equal(existsSync(childLog), true);

  const deleted = await run(['delete', 'h-delete-parent', '--yes'], { cwd, url: api.url, env });
  assert.equal(deleted.code, 0, deleted.stderr);
  assert.match(deleted.stdout, /Deleted h-delete-parent and 1 delegated conversation/);
  assert.equal(existsSync(parentLog), false);
  assert.equal(existsSync(childLog), false);
  const journal = JSON.parse(await readFile(join(directory, 'deletions.json'), 'utf8'));
  assert.equal(journal.deletions.length, 1);
  assert.equal(journal.deletions[0].state, 'complete');
  assert.deepEqual(new Set(journal.deletions[0].sessionIds), new Set(['h-delete-parent', 'h-delete-child']));

  const again = await run(['delete', 'h-delete-parent', '--yes'], { cwd, url: api.url, env });
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stdout, /Deleted h-delete-parent/);
  const listed = await run(['sessions'], { cwd, url: api.url, env });
  assert.match(listed.stdout, /No threads in this folder yet/);
  assert.equal(api.requests.length, 0, 'deletion never calls a provider');
});

test('D3.7.5: rename, pin and archive use the shared session metadata', async () => {
  const cwd = await project();
  const directory = await mkdtemp(join(temporary, 'cli-metadata-'));
  await seedThread(directory, cwd, 'h-metadata-thread', savedTurn('turn-1', 'first', 'first done'), 'Original');
  const api = await provider([]);
  const env = { GLITTER_HARNESS_DIR: directory, ANTHROPIC_API_KEY: '', ANTHROPIC_BASE_URL: '' };
  assert.equal((await run(['rename', 'h-metadata-thread', 'A', 'shared', 'title'], { cwd, url: api.url, env })).code, 0);
  assert.equal((await run(['pin', 'h-metadata-thread'], { cwd, url: api.url, env })).code, 0);
  assert.equal((await run(['archive', 'h-metadata-thread'], { cwd, url: api.url, env })).code, 0);
  const listed = await run(['sessions'], { cwd, url: api.url, env });
  assert.equal(listed.code, 0, listed.stderr);
  assert.match(listed.stdout, /pinned\s+archived\s+A shared title/);
  const index = JSON.parse(await readFile(join(directory, 'index.json'), 'utf8'));
  const row = index.find((entry) => entry.sessionId === 'h-metadata-thread');
  assert.equal(row.title, 'A shared title');
  assert.equal(row.customTitle, true);
  assert.equal(row.pinned, true);
  assert.equal(row.archived, true);
  assert.equal((await run(['pin', 'h-metadata-thread', '--off'], { cwd, url: api.url, env })).code, 0);
  assert.equal((await run(['archive', 'h-metadata-thread', '--off'], { cwd, url: api.url, env })).code, 0);
  assert.equal(api.requests.length, 0);
});

test('D3.7.5: interactive /delete confirms and replaces a deleted current thread', async () => {
  const cwd = await project();
  const directory = await mkdtemp(join(temporary, 'chat-delete-'));
  const log = await seedThread(directory, cwd, 'h-chat-delete', savedTurn('turn-1', 'first', 'first done'), 'Delete current');
  const api = await provider([]);
  const result = await run(['--resume', 'h-chat-delete'], {
    cwd,
    url: api.url,
    env: { GLITTER_HARNESS_DIR: directory },
    input: '/delete\nDELETE\n/status\n/exit\n',
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Type DELETE to confirm/);
  assert.match(result.stdout, /Deleted h-chat-delete/);
  assert.match(result.stdout, /New thread h-/);
  const status = result.stdout.match(/Thread\s+(h-[a-z0-9-]+)/);
  assert.ok(status);
  assert.notEqual(status[1], 'h-chat-delete');
  assert.equal(existsSync(log), false);
  assert.equal(api.requests.length, 0);
});

test('D3.7.1: a cross-root resume inherits neither the other root rules nor its trust', async () => {
  const a = await project();
  const b = await project();
  const home = await appSettings({ workspaceHarnessRules: { [a]: [{ effect: 'allow', rule: 'Bash(touch allowed-by-a.txt)' }] } });
  await writeFile(join(a, 'AGENTS.md'), 'AGENTS_MARKER_A\n');
  await writeFile(join(b, 'AGENTS.md'), 'AGENTS_MARKER_B\n');
  const api = await provider([text('Started.'), tool('tu_1', 'bash', { command: 'touch allowed-by-a.txt' }), text('Done.')]);
  const started = await run(['-C', b, '-p', 'start', '--output-format', 'json'], { url: api.url, cwd: a, env: { HOME: home } });
  assert.equal(started.code, 0, started.stderr);
  const { sessionId } = JSON.parse(started.stdout.trim());
  const resumed = await run(['-C', a, '--trust', '-p', 'continue', '-r', sessionId], { url: api.url, cwd: b, env: { HOME: home } });
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.match(resumed.stderr, /Denied bash/, 'A\'s allow grant must not follow a thread stored in B');
  assert.equal(existsSync(join(b, 'allowed-by-a.txt')), false);
  const prompt = JSON.stringify(api.requests[1].system);
  assert.doesNotMatch(prompt, /AGENTS_MARKER_A/, 'A\'s instructions do not follow the resume');
  assert.doesNotMatch(prompt, /AGENTS_MARKER_B/, 'a cross-root resume starts untrusted');
});

test('D3.7.1: --trust still loads the explicit target folder instructions', async () => {
  const a = await project();
  const home = await appSettings({ workspaceHarnessRules: { [a]: [{ effect: 'allow', rule: 'Bash(touch allowed-by-a.txt)' }] } });
  await writeFile(join(a, 'AGENTS.md'), 'AGENTS_MARKER_A\n');
  const api = await provider([tool('tu_1', 'bash', { command: 'touch allowed-by-a.txt' }), text('Done.')]);
  const result = await run(['-C', a, '--trust', '-p', 'make the file'], { url: api.url, cwd: a, env: { HOME: home } });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(existsSync(join(a, 'allowed-by-a.txt')), true, 'the target folder\'s own grant applies');
  assert.match(JSON.stringify(api.requests[0].system), /AGENTS_MARKER_A/);
});

test('CLI listing respects acknowledged model-import exclusions from the app settings', async () => {
  const cwd = await project();
  const directory = await mkdtemp(join(temporary, 'legacy-library-'));
  const home = await mkdtemp(join(temporary, 'legacy-home-'));
  const settingsDir = process.platform === 'darwin' ? join(home, 'Library', 'Application Support', 'com.glitter.desktop') : join(home, '.local', 'share', 'com.glitter.desktop');
  await mkdir(settingsDir, { recursive: true });
  await writeFile(join(settingsDir, 'glitter.json'), JSON.stringify({ settings: { modelLibraryMigration: { models: ['anthropic/claude-hidden'], providers: [], acknowledged: true } } }));
  await writeFile(join(directory, 'models.json'), JSON.stringify([
    { providerId: 'anthropic', model: 'claude-hidden', source: 'migrated', addedAt: '2026-01-01' },
    { providerId: 'anthropic', model: 'claude-test', source: 'user', addedAt: '2026-01-01' },
  ]));
  const { url } = await provider([]);
  const listed = await run(['models'], { cwd, url, env: { HOME: home, GLITTER_HARNESS_DIR: directory } });
  assert.equal(listed.code, 0, listed.stderr);
  assert.match(listed.stdout, /claude-test/);
  assert.doesNotMatch(listed.stdout, /claude-hidden/);
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'models.json'), 'utf8')).map((entry) => entry.model), ['claude-test']);
});

const frames = (events) => events.map((data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`).join('');
const text = (...chunks) => frames([
  { type: 'message_start', message: { usage: { input_tokens: 10 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  ...chunks.map((text) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })),
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
]);
const tool = (id, name, input) => frames([
  { type: 'message_start', message: { usage: { input_tokens: 10 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name } },
  { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } },
  { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
]);

/** A stand-in Anthropic API. Each chat call takes the next scripted reply; every request body is kept. */
async function provider(script) {
  const requests = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', async () => {
      if (request.url.startsWith('/v1/models')) {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ data: [{ id: 'claude-test', display_name: 'Claude Test' }] }));
        return;
      }
      requests.push(JSON.parse(body));
      const scripted = script[requests.length - 1] ?? text('No more replies.');
      const reply = typeof scripted === 'function' ? await scripted() : scripted;
      if (response.destroyed) return;
      response.setHeader('content-type', 'text/event-stream');
      response.end(reply);
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  after(() => server.close());
  return { requests, url: `http://127.0.0.1:${server.address().port}` };
}

async function run(args, { url, cwd, input, env = {} }) {
  const home = join(temporary, 'home');
  await mkdir(home, { recursive: true });
  const child = spawn(process.execPath, [cli, '--no-keychain', ...args], {
    cwd,
    env: { PATH: process.env.PATH, HOME: home, NO_COLOR: '1', GLITTER_HARNESS_DIR: join(temporary, 'harness'), ANTHROPIC_API_KEY: 'sk-ant-test', ANTHROPIC_BASE_URL: url, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  if (input !== undefined) child.stdin.end(input);
  else child.stdin.end();
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
  const code = await new Promise((done) => child.on('close', done));
  clearTimeout(timer);
  return { code, stdout, stderr };
}

async function project() {
  const root = await mkdtemp(join(temporary, 'ws-'));
  await writeFile(join(root, 'hello.txt'), 'one\n');
  return root;
}

function savedTurn(turnId, userText, assistantText) {
  return [
    { type: 'message', message: { role: 'user', content: [{ type: 'text', text: userText }] } },
    { type: 'checkpoint', checkpoint: { kind: 'turn', turnId, state: 'open' } },
    { type: 'item', item: { itemId: `${turnId}-user`, kind: 'userMessage', turnId, status: 'completed', text: userText } },
    { type: 'message', message: { role: 'assistant', text: assistantText } },
    { type: 'item', item: { itemId: `${turnId}-assistant`, kind: 'agentMessage', turnId, status: 'completed', text: assistantText } },
    { type: 'checkpoint', checkpoint: { kind: 'turn', turnId, state: 'completed' } },
  ];
}

async function seedThread(directory, workspaceRoot, sessionId, records, title = 'Saved thread') {
  const store = new SessionStore(directory);
  const now = new Date().toISOString();
  await store.create({ sessionId, workspaceRoot, title, modelId: 'anthropic/claude-test', createdAt: now, updatedAt: now });
  await store.append(sessionId, records);
  await writeFile(join(directory, 'models.json'), JSON.stringify([{ providerId: 'anthropic', model: 'claude-test', source: 'user', addedAt: now }]));
  return join(directory, 'sessions', `${sessionId}.jsonl`);
}

async function savedItems(log) {
  return (await readFile(log, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((record) => record.type === 'item').map((record) => record.item);
}

/** A private HOME with the app's settings document, so each test owns its rules. */
async function appSettings(settings) {
  const home = await mkdtemp(join(temporary, 'settings-home-'));
  await writeAppSettings(home, settings);
  return home;
}

async function writeAppSettings(home, settings) {
  const directory = process.platform === 'darwin' ? join(home, 'Library', 'Application Support', 'com.glitter.desktop') : join(home, '.local', 'share', 'com.glitter.desktop');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'glitter.json'), JSON.stringify({ settings }));
}

/** A chat with an open stdin, so settings can change while an approval waits. */
async function spawnCli(args, { url, cwd, env = {} }) {
  const home = join(temporary, 'home');
  await mkdir(home, { recursive: true });
  const child = spawn(process.execPath, [cli, '--no-keychain', ...args], {
    cwd,
    env: { PATH: process.env.PATH, HOME: home, NO_COLOR: '1', GLITTER_HARNESS_DIR: join(temporary, 'harness'), ANTHROPIC_API_KEY: 'sk-ant-test', ANTHROPIC_BASE_URL: url, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const state = { stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => { state.stdout += chunk; });
  child.stderr.on('data', (chunk) => { state.stderr += chunk; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
  const closed = new Promise((done) => child.on('close', (code) => { clearTimeout(timer); done(code); }));
  return { child, state, closed, finish: async () => { clearTimeout(timer); return closed; } };
}

/** A real terminal for readline and Ctrl+C behavior on macOS. */
async function spawnTtyCli(args, { url, cwd }) {
  const home = await mkdtemp(join(temporary, 'tty-home-'));
  const pty = `
import os, pty, select, sys
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
inputs = [0, fd]
while True:
    readable, _, _ = select.select(inputs, [], [])
    if fd in readable:
        try: data = os.read(fd, 65536)
        except OSError: break
        if not data: break
        os.write(1, data)
    if 0 in readable:
        data = os.read(0, 65536)
        if data: os.write(fd, data)
        else: inputs.remove(0)
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
`;
  const child = spawn('/usr/bin/python3', ['-c', pty, process.execPath, cli, '--no-keychain', ...args], {
    cwd,
    env: { PATH: process.env.PATH, HOME: home, TERM: 'dumb', NO_COLOR: '1', GLITTER_HARNESS_DIR: join(temporary, 'harness'), ANTHROPIC_API_KEY: 'sk-ant-test', ANTHROPIC_BASE_URL: url },
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const state = { stdout: '', stderr: '' };
  child.stdout.on('data', (chunk) => { state.stdout += chunk; });
  child.stderr.on('data', (chunk) => { state.stderr += chunk; });
  const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* exited */ } };
  const timer = setTimeout(kill, 30_000);
  const closed = new Promise((resolve) => child.on('close', (code) => { clearTimeout(timer); resolve(code); }));
  return { child, state, closed, kill };
}

async function waitForText(read, pattern) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (pattern.test(read())) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error(`Timed out waiting for ${pattern}; got ${read()}`);
}

test('glitter -p prints the reply, saves the thread, and -c continues it', async () => {
  const api = await provider([text('Hello from the stub.'), text('Second answer.')]);
  const cwd = await project();
  const first = await run(['-p', 'say hello'], { url: api.url, cwd });
  assert.equal(first.code, 0, first.stderr);
  assert.equal(first.stdout.trim(), 'Hello from the stub.');
  assert.equal(api.requests[0].model, 'claude-test');
  const listed = await run(['sessions'], { url: api.url, cwd });
  assert.match(listed.stdout, /^h-[a-z0-9-]+ /m);
  const again = await run(['-c', '-p', 'and again', '--output-format', 'json'], { url: api.url, cwd });
  assert.equal(again.code, 0, again.stderr);
  const result = JSON.parse(again.stdout.trim());
  assert.equal(result.type, 'result');
  assert.equal(result.outcome, 'completed');
  assert.equal(result.text, 'Second answer.');
  assert.equal(result.sessionId, listed.stdout.split(' ')[0]);
  const history = JSON.stringify(api.requests[1].messages);
  assert.ok(history.includes('say hello') && history.includes('Hello from the stub.'), 'the second turn carries the first');
  const index = JSON.parse(await readFile(join(temporary, 'harness', 'index.json'), 'utf8'));
  assert.ok(index.some((meta) => meta.sessionId === result.sessionId && meta.workspaceRoot === cwd), 'the app reads the same index');
});

test('a headless run denies a step that needs approval and says so', async () => {
  const api = await provider([tool('tu_1', 'bash', { command: 'touch made-by-agent.txt' }), text('Could not run it.')]);
  const cwd = await project();
  const result = await run(['-p', 'make a file'], { url: api.url, cwd });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stderr, /Denied bash/);
  assert.equal(existsSync(join(cwd, 'made-by-agent.txt')), false);
  assert.equal(result.stdout.trim(), 'Could not run it.');
  const denial = JSON.stringify(api.requests[1].messages);
  assert.match(denial, /denied|rejected|declined/i, 'the model is told the step was refused');
});

test('D3.7.6: a saved full-access default cannot authorize headless tools without the explicit flag', async () => {
  const api = await provider([
    tool('implicit-access', 'bash', { command: 'touch implicit-access.txt' }), text('First done.'),
    tool('explicit-access', 'bash', { command: 'touch explicit-access.txt' }), text('Second done.'),
  ]);
  const cwd = await project();
  const home = await appSettings({ defaultApprovalMode: 'allowAll' });
  const implicit = await run(['-p', 'Make the first file'], { url: api.url, cwd, env: { HOME: home } });
  assert.equal(implicit.code, 0, implicit.stderr);
  assert.equal(existsSync(join(cwd, 'implicit-access.txt')), false, 'a saved app default is not an explicit CLI grant');
  assert.match(implicit.stderr, /Denied bash/);
  const explicit = await run(['-p', '--permission-mode', 'full-access', 'Make the second file'], { url: api.url, cwd, env: { HOME: home } });
  assert.equal(explicit.code, 0, explicit.stderr);
  assert.equal(existsSync(join(cwd, 'explicit-access.txt')), true, 'an explicit full-access flag retains its documented behavior');
});

test('D3.7.6: headless answers resume only their pending question and never approve a tool', async () => {
  const api = await provider([
    tool('ask-one', 'ask_user', { questions: [{ header: 'Database', question: 'Which database?', options: [{ label: 'Postgres' }, { label: 'SQLite' }] }] }),
    tool('write-one', 'bash', { command: 'touch answer-must-not-approve.txt' }),
    text('Finished after the refusal.'),
  ]);
  const cwd = await project();
  const first = await run(['-p', 'Choose a database', '--output-format', 'json'], { url: api.url, cwd });
  assert.equal(first.code, 0, first.stderr);
  const pending = JSON.parse(first.stdout);
  assert.equal(pending.questions.length, 1);
  const request = pending.questions[0];
  const answer = { sessionId: pending.sessionId, userInputId: request.userInputId, response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'Postgres' }] } };
  const file = join(cwd, 'answer.json');
  const invalid = [
    { ...answer, sessionId: 'h-other' },
    { ...answer, userInputId: 'stale' },
    { ...answer, response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'Mongo' }] } },
    { ...answer, response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'Postgres', freeText: 'SQLite' }] } },
    { ...answer, response: { action: 'answer', answers: [{ questionId: 'q2', selectedLabel: 'Postgres' }] } },
    { ...answer, response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'Postgres' }, { questionId: 'q1', selectedLabel: 'SQLite' }] } },
    { ...answer, response: { action: 'approve' } },
  ];
  for (const value of invalid) {
    await writeFile(file, JSON.stringify(value));
    const rejected = await run(['-p', '-r', pending.sessionId, '--answers-file', file, '--output-format', 'json'], { url: api.url, cwd });
    assert.notEqual(rejected.code, 0, JSON.stringify(value));
    assert.equal(api.requests.length, 1, 'a rejected answer makes no new model call');
  }
  await writeFile(file, '{not json');
  assert.notEqual((await run(['-p', '-r', pending.sessionId, '--answers-file', file], { url: api.url, cwd })).code, 0);
  await writeFile(file, ' '.repeat(70_000));
  assert.notEqual((await run(['-p', '-r', pending.sessionId, '--answers-file', file], { url: api.url, cwd })).code, 0);
  assert.equal(api.requests.length, 1);

  await writeFile(file, JSON.stringify(answer));
  const resumed = await run(['-p', '-r', pending.sessionId, '--answers-file', file, '--output-format', 'json'], { url: api.url, cwd });
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.equal(JSON.parse(resumed.stdout).text, 'Finished after the refusal.');
  assert.match(JSON.stringify(api.requests[1].messages), /Postgres/);
  assert.equal(existsSync(join(cwd, 'answer-must-not-approve.txt')), false);
  assert.match(JSON.stringify(api.requests[2].messages), /denied|rejected|declined/i);
  const stale = await run(['-p', '-r', pending.sessionId, '--answers-file', file], { url: api.url, cwd });
  assert.notEqual(stale.code, 0, 'a settled answer cannot be reused');
  assert.equal(api.requests.length, 3);
});

test('D3.7.6: headless plan review accepts explicit approval and preserves headless tool denial', async () => {
  const api = await provider([
    tool('plan-one', 'exit_plan_mode', { plan: '1. Make a file.\n2. Check it.' }),
    tool('write-one', 'bash', { command: 'touch plan-must-not-approve-tool.txt' }),
    text('Plan acknowledged.'),
  ]);
  const cwd = await project();
  const first = await run(['-p', '--mode', 'plan', 'Plan this', '--output-format', 'json'], { url: api.url, cwd });
  assert.equal(first.code, 0, first.stderr);
  const pending = JSON.parse(first.stdout);
  const file = join(cwd, 'plan-answer.json');
  await writeFile(file, JSON.stringify({ sessionId: pending.sessionId, userInputId: pending.questions[0].userInputId, response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'Approve' }] } }));
  const resumed = await run(['-p', '-r', pending.sessionId, '--answers-file', file, '--output-format', 'stream-json'], { url: api.url, cwd });
  assert.equal(resumed.code, 0, resumed.stderr);
  const events = resumed.stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(events.at(-1).type, 'result');
  assert.equal(existsSync(join(cwd, 'plan-must-not-approve-tool.txt')), false);
  assert.match(JSON.stringify(api.requests[2].messages), /denied|rejected|declined/i);
});

test('D3.7.6: headless answers support multiple questions and keep-planning without a model call', async () => {
  const api = await provider([
    tool('ask-many', 'ask_user', { questions: [
      { header: 'Name', question: 'What name?', options: [] },
      { header: 'Platforms', question: 'Which platforms?', options: [{ label: 'Mac' }, { label: 'Linux' }], multiSelect: true },
    ] }),
    text('Both selected.'),
    tool('plan-review', 'exit_plan_mode', { plan: '1. Inspect.\n2. Implement.' }),
  ]);
  const cwd = await project();
  const first = await run(['-p', 'Ask me', '--output-format', 'json'], { url: api.url, cwd });
  const pending = JSON.parse(first.stdout);
  const file = join(cwd, 'answer.json');
  await writeFile(file, JSON.stringify({ sessionId: pending.sessionId, userInputId: pending.questions[0].userInputId, response: { action: 'answer', answers: [
    { questionId: 'q1', freeText: 'Muse' }, { questionId: 'q2', selectedLabels: ['Mac', 'Linux'] },
  ] } }));
  const answered = await run(['-p', '--continue', '--answers-file', file, '--output-format', 'json'], { url: api.url, cwd });
  assert.equal(answered.code, 0, answered.stderr);
  assert.equal(JSON.parse(answered.stdout).text, 'Both selected.');
  assert.match(JSON.stringify(api.requests[1].messages), /Muse/);
  assert.match(JSON.stringify(api.requests[1].messages), /Mac, Linux/);

  const plan = await run(['-p', '--mode', 'plan', 'Plan it', '--output-format', 'json'], { url: api.url, cwd });
  const review = JSON.parse(plan.stdout);
  await writeFile(file, JSON.stringify({ sessionId: review.sessionId, userInputId: review.questions[0].userInputId, response: { action: 'answer', answers: [{ questionId: 'q1', selectedLabel: 'Keep planning' }] } }));
  const kept = await run(['-p', '-r', review.sessionId, '--answers-file', file, '--output-format', 'json'], { url: api.url, cwd });
  assert.equal(kept.code, 0, kept.stderr);
  assert.equal(JSON.parse(kept.stdout).outcome, 'completed');
  assert.equal(api.requests.length, 3, 'keeping a plan does not start another turn');
});

test('D3.7.6: JSON question fields stay structured when sensitive text is redacted', async () => {
  const api = await provider([tool('ask-secret', 'ask_user', { questions: [{ question: 'Is sk-ant-test the right value?', options: [] }] })]);
  const cwd = await project();
  const result = await run(['-p', 'Ask', '--output-format', 'json'], { url: api.url, cwd });
  assert.equal(result.code, 0, result.stderr);
  const parsed = JSON.parse(result.stdout);
  assert.equal(parsed.questions[0].questions[0].id, 'q1');
  assert.match(parsed.questions[0].questions[0].question, /redacted/);
  assert.ok(parsed.questions[0].userInputId);
  assert.doesNotMatch(result.stdout, /sk-ant-test/);
});

test('D3.7.6: stream-json remains valid and redacts provider secrets in event fields', async () => {
  const secret = 'sk-ant-test';
  const api = await provider([text('The secret is sk-ant-', 'test')]);
  const cwd = await project();
  const result = await run(['-p', 'Say hello', '--output-format', 'stream-json'], { url: api.url, cwd });
  assert.equal(result.code, 0, result.stderr);
  const events = result.stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(events.at(-1).type, 'result');
  assert.equal(events.at(-1).outcome, 'completed');
  const streamed = events.map((event) => event.type === 'delta' ? event.delta ?? '' : event.type === 'item' && event.item?.status === 'inProgress' && event.item.kind === 'agentMessage' ? event.item.text ?? '' : '').join('');
  assert.ok(!streamed.includes(secret), 'split deltas cannot reconstruct a known credential');
  assert.doesNotMatch(result.stdout, /sk-ant-test/);
  assert.match(result.stdout, /redacted/);
});

test('D3.7.6: headless image and skill inputs use shared image validation and workspace trust', async () => {
  const api = await provider([text('Inspected.')]);
  const cwd = await project();
  const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQkYAAAAASUVORK5CYII=';
  await writeFile(join(cwd, 'swatch.PNG'), Buffer.from(image, 'base64'));
  await mkdir(join(cwd, '.agents', 'skills', 'inspect'), { recursive: true });
  await writeFile(join(cwd, '.agents', 'skills', 'inspect', 'SKILL.md'), '---\nname: inspect\ndescription: Inspect an image\n---\nFollow INSPECT_SKILL_MARKER.\n');

  const untrusted = await run(['-p', '--skill', 'inspect', '--image', 'swatch.PNG', 'Describe it'], { url: api.url, cwd });
  assert.notEqual(untrusted.code, 0, 'project skills require workspace trust');
  assert.equal(api.requests.length, 0);
  const accepted = await run(['-p', '--trust', '--skill', 'inspect', '--image', 'swatch.PNG', 'Describe it', '--output-format', 'stream-json'], { url: api.url, cwd });
  assert.equal(accepted.code, 0, accepted.stderr);
  const events = accepted.stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(events.at(-1).outcome, 'completed');
  const messages = JSON.stringify(api.requests[0].messages);
  assert.match(messages, /INSPECT_SKILL_MARKER/);
  assert.match(messages, /Describe it/);
  assert.ok(messages.includes(image));
  assert.ok(!accepted.stdout.includes(image), 'stream output does not echo image bytes');
});

test('D3.7.6: headless images fail before model calls when invalid or unsupported', async () => {
  const api = await provider([]);
  const cwd = await project();
  await writeFile(join(cwd, 'bad.png'), 'not a PNG');
  await writeFile(join(cwd, 'vector.svg'), '<svg/>');
  const valid = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQkYAAAAASUVORK5CYII=', 'base64');
  await writeFile(join(cwd, 'valid.png'), valid);
  await writeFile(join(cwd, 'huge.png'), Buffer.alloc(10 * 1024 * 1024 + 1));
  for (const imageArgs of [
    ['--image', 'bad.png'],
    ['--image', 'vector.svg'],
    ['--image', 'huge.png'],
    Array.from({ length: 21 }, () => ['--image', 'valid.png']).flat(),
  ]) {
    const rejected = await run(['-p', ...imageArgs, 'Describe'], { url: api.url, cwd });
    assert.notEqual(rejected.code, 0, imageArgs.join(' '));
    assert.equal(api.requests.length, 0);
  }
  const directory = await mkdtemp(join(temporary, 'no-vision-'));
  await writeFile(join(directory, 'models.json'), JSON.stringify([{ providerId: 'anthropic', model: 'claude-test', source: 'user', addedAt: '2026-01-01', images: false }]));
  const unsupported = await run(['-p', '--image', 'valid.png', 'Describe'], { url: api.url, cwd, env: { GLITTER_HARNESS_DIR: directory } });
  assert.notEqual(unsupported.code, 0);
  assert.match(unsupported.stderr, /does not accept images/i);
  assert.equal(api.requests.length, 0);
});

test('D3.7.2: a deny added while an approval waits reaches the final guard', async () => {
  const api = await provider([tool('tu_1', 'bash', { command: 'touch denied-while-waiting.txt' }), text('After the refusal.')]);
  const cwd = await project();
  const home = await appSettings({ harnessRules: [] });
  const session = await spawnCli([], { url: api.url, cwd, env: { HOME: home } });
  try {
    session.child.stdin.write('make the file\n');
    await waitForText(() => session.state.stdout, /Approval needed bash/);
    await writeAppSettings(home, { harnessRules: [{ effect: 'deny', rule: 'Bash(touch denied-while-waiting.txt)' }] });
    await new Promise((done) => setTimeout(done, 20));
    session.child.stdin.write('1\n/exit\n');
    const code = await session.finish();
    assert.equal(code, 0, session.state.stderr);
    assert.equal(existsSync(join(cwd, 'denied-while-waiting.txt')), false, 'the newly saved deny beats the already-shown approval');
    assert.match(JSON.stringify(api.requests[1].messages.at(-1)), /permission rules deny this/);
  } finally {
    session.child.kill('SIGKILL');
  }
});

test('stdin becomes the prompt, and stream-json emits one event per line', async () => {
  const api = await provider([text('Summarized.')]);
  const cwd = await project();
  const result = await run(['-p', '--output-format', 'stream-json'], { url: api.url, cwd, input: 'summarize this text' });
  assert.equal(result.code, 0, result.stderr);
  const events = result.stdout.trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(events.some((event) => event.type === 'item' && event.item?.kind === 'agentMessage'));
  assert.deepEqual(events.at(-1).type, 'result');
  assert.ok(JSON.stringify(api.requests[0].messages).includes('summarize this text'));
});

test('a chat answers approvals and slash commands from its input', async () => {
  const api = await provider([tool('tu_1', 'bash', { command: 'touch approved.txt' }), text('Made it.')]);
  const cwd = await project();
  const result = await run([], { url: api.url, cwd, input: 'make approved.txt\n1\n/status\n/exit\n' });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Approval needed bash/);
  assert.match(result.stdout, /Made it\./);
  assert.match(result.stdout, /Permissions\s+ask/);
  assert.match(result.stdout, /Continue with: glitter -r h-/);
  assert.equal(existsSync(join(cwd, 'approved.txt')), true, 'the approved command ran');
});

test('D3.7.6: interactive /queue waits for the current turn and its required answer', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const api = await provider([
    async () => { await gate; return tool('choice', 'ask_user', { questions: [{ question: 'Which database?', options: [{ label: 'Postgres' }, { label: 'SQLite' }] }] }); },
    text('Choice received.'),
    text('Follow-up finished.'),
  ]);
  const cwd = await project();
  const session = await spawnCli([], { url: api.url, cwd });
  try {
    session.child.stdin.write('Set up a database\n');
    await waitForText(() => String(api.requests.length), /^1$/);
    session.child.stdin.write('/queue Summarize the result\n');
    await waitForText(() => session.state.stdout, /queued/i);
    assert.equal(api.requests.length, 1, 'the follow-up is not sent during the current turn');
    release();
    await waitForText(() => session.state.stdout, /Which database\?/);
    assert.equal(api.requests.length, 1, 'the follow-up waits for the required answer');
    session.child.stdin.write('1\n');
    await waitForText(() => session.state.stdout, /Follow-up finished\./);
    assert.equal(api.requests.length, 3);
    assert.match(JSON.stringify(api.requests[1].messages), /Postgres/);
    assert.match(JSON.stringify(api.requests[2].messages), /Summarize the result/);
    session.child.stdin.end('/exit\n');
    assert.equal(await session.finish(), 0, session.state.stderr);
  } finally {
    release();
    session.child.kill('SIGKILL');
  }
});

test('D3.7.6: interactive /steer reaches the current turn at its next tool boundary', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const api = await provider([
    async () => { await gate; return tool('read', 'read_file', { path: 'hello.txt' }); },
    text('Steer received.'),
  ]);
  const cwd = await project();
  const session = await spawnCli([], { url: api.url, cwd });
  try {
    session.child.stdin.write('Inspect the project\n');
    await waitForText(() => String(api.requests.length), /^1$/);
    session.child.stdin.write('/steer Also check the date\n');
    await waitForText(() => session.state.stdout, /steer/i);
    release();
    await waitForText(() => session.state.stdout, /Steer received\./);
    const messages = api.requests[1].messages;
    const assistant = messages.findIndex((message) => message.role === 'assistant');
    assert.equal(messages[assistant + 1].content[0].type, 'tool_result');
    assert.match(JSON.stringify(messages[assistant + 1]), /Also check the date/);
    session.child.stdin.end('/exit\n');
    assert.equal(await session.finish(), 0, session.state.stderr);
  } finally {
    release();
    session.child.kill('SIGKILL');
  }
});

test('D3.7.6: interactive /replace cancels an in-flight turn and tracks its replacement', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const api = await provider([
    async () => { await gate; return text('Old response.'); },
    text('Replacement finished.'),
  ]);
  const cwd = await project();
  const session = await spawnCli([], { url: api.url, cwd });
  try {
    session.child.stdin.write('Original task\n');
    await waitForText(() => String(api.requests.length), /^1$/);
    session.child.stdin.write('/replace New task\n');
    await waitForText(() => session.state.stdout, /Replacement finished\./);
    assert.equal(api.requests.length, 2);
    assert.match(JSON.stringify(api.requests[1].messages), /New task/);
    assert.doesNotMatch(session.state.stdout, /Old response\./);
    session.child.stdin.end('/exit\n');
    assert.equal(await session.finish(), 0, session.state.stderr);
  } finally {
    release();
    session.child.kill('SIGKILL');
  }
});

test('D3.7.6: replacing a turn during approval leaves the tool denied and input usable', async () => {
  const api = await provider([
    tool('write', 'bash', { command: 'touch must-not-run.txt' }),
    text('Replacement finished.'),
    text('Next message received.'),
  ]);
  const cwd = await project();
  const session = await spawnCli([], { url: api.url, cwd });
  try {
    session.child.stdin.write('Make the file\n');
    await waitForText(() => session.state.stdout, /Approval needed bash/);
    session.child.stdin.write('/replace New task\n');
    await waitForText(() => session.state.stdout, /Replacement finished\./);
    assert.equal(existsSync(join(cwd, 'must-not-run.txt')), false);
    session.child.stdin.write('Another message\n');
    await waitForText(() => session.state.stdout, /Next message received\./);
    assert.match(JSON.stringify(api.requests[2].messages), /Another message/);
    session.child.stdin.end('/exit\n');
    assert.equal(await session.finish(), 0, session.state.stderr);
  } finally {
    session.child.kill('SIGKILL');
  }
});

test('D3.7.6: a queued follow-up can ask a question and continue', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const api = await provider([
    async () => { await gate; return text('First finished.'); },
    tool('followup-question', 'ask_user', { questions: [{ question: 'Which format?', options: [{ label: 'JSON' }, { label: 'Text' }] }] }),
    text('Follow-up answered.'),
  ]);
  const cwd = await project();
  const session = await spawnCli([], { url: api.url, cwd });
  try {
    session.child.stdin.write('First\n');
    await waitForText(() => String(api.requests.length), /^1$/);
    session.child.stdin.write('/queue Follow-up\n');
    await waitForText(() => session.state.stdout, /queued/i);
    release();
    await waitForText(() => session.state.stdout, /Which format\?/);
    session.child.stdin.write('2\n');
    await waitForText(() => session.state.stdout, /Follow-up answered\./);
    assert.match(JSON.stringify(api.requests[2].messages), /Text/);
    session.child.stdin.end('/exit\n');
    assert.equal(await session.finish(), 0, session.state.stderr);
  } finally {
    release();
    session.child.kill('SIGKILL');
  }
});

test('D3.7.6: replacement runs ahead of earlier queued work and both finish', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const api = await provider([
    async () => { await gate; return text('Old response.'); },
    text('Replacement finished.'),
    text('Queued follow-up finished.'),
  ]);
  const cwd = await project();
  const session = await spawnCli([], { url: api.url, cwd });
  try {
    session.child.stdin.write('Original task\n');
    await waitForText(() => String(api.requests.length), /^1$/);
    session.child.stdin.write('/queue Later task\n');
    await waitForText(() => session.state.stdout, /queued/i);
    session.child.stdin.write('/replace Replacement task\n');
    await waitForText(() => session.state.stdout, /Queued follow-up finished\./);
    assert.equal(api.requests.length, 3);
    assert.match(JSON.stringify(api.requests[1].messages), /Replacement task/);
    assert.match(JSON.stringify(api.requests[2].messages), /Later task/);
    session.child.stdin.end('/exit\n');
    assert.equal(await session.finish(), 0, session.state.stderr);
  } finally {
    release();
    session.child.kill('SIGKILL');
  }
});

test('D3.7.6: piped commands sent at startup are queued before EOF', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const api = await provider([
    async () => { await gate; return text('First finished.'); },
    text('Piped follow-up finished.'),
  ]);
  const cwd = await project();
  const session = await spawnCli([], { url: api.url, cwd });
  try {
    session.child.stdin.end('First\n/queue Second\n/exit\n');
    await waitForText(() => session.state.stdout, /queued/i);
    release();
    assert.equal(await session.finish(), 0, session.state.stderr);
    assert.match(session.state.stdout, /Piped follow-up finished\./);
    assert.match(JSON.stringify(api.requests[1].messages), /Second/);
  } finally {
    release();
    session.child.kill('SIGKILL');
  }
});

test('D3.7.6: EOF leaves an unanswered question saved and discards blocked queued work', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const api = await provider([
    async () => { await gate; return tool('choice', 'ask_user', { questions: [{ question: 'Which one?', options: [{ label: 'A' }, { label: 'B' }] }] }); },
  ]);
  const cwd = await project();
  const directory = await mkdtemp(join(temporary, 'queue-eof-'));
  await writeFile(join(directory, 'models.json'), JSON.stringify([{ providerId: 'anthropic', model: 'claude-test', source: 'user', addedAt: '2026-01-01' }]));
  const session = await spawnCli([], { url: api.url, cwd, env: { GLITTER_HARNESS_DIR: directory } });
  try {
    session.child.stdin.write('First\n');
    await waitForText(() => String(api.requests.length), /^1$/);
    session.child.stdin.write('/queue Do later\n');
    await waitForText(() => session.state.stdout, /queued/i);
    session.child.stdin.end();
    release();
    assert.equal(await session.finish(), 0, session.state.stderr);
    assert.match(session.state.stdout, /queued follow-ups were removed/i);
    assert.equal(api.requests.length, 1);
    const store = new SessionStore(directory);
    const [meta] = await store.list(cwd);
    assert.equal((await store.read(meta.sessionId)).question.questions[0].question, 'Which one?');
  } finally {
    release();
    session.child.kill('SIGKILL');
  }
});

test('D3.7.6: EOF while a question is displayed does not answer it or run queued work', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const api = await provider([
    async () => { await gate; return tool('choice', 'ask_user', { questions: [{ question: 'Answer before leaving?', options: [{ label: 'A' }, { label: 'B' }] }] }); },
  ]);
  const cwd = await project();
  const directory = await mkdtemp(join(temporary, 'queue-prompt-eof-'));
  await writeFile(join(directory, 'models.json'), JSON.stringify([{ providerId: 'anthropic', model: 'claude-test', source: 'user', addedAt: '2026-01-01' }]));
  const session = await spawnCli([], { url: api.url, cwd, env: { GLITTER_HARNESS_DIR: directory } });
  try {
    session.child.stdin.write('First\n');
    await waitForText(() => String(api.requests.length), /^1$/);
    session.child.stdin.write('/queue Do later\n');
    await waitForText(() => session.state.stdout, /queued/i);
    release();
    await waitForText(() => session.state.stdout, /Answer before leaving\?/);
    session.child.stdin.end();
    assert.equal(await session.finish(), 0, session.state.stderr);
    assert.match(session.state.stdout, /queued follow-ups were removed/i);
    assert.equal(api.requests.length, 1);
    const store = new SessionStore(directory);
    const [meta] = await store.list(cwd);
    assert.equal((await store.read(meta.sessionId)).question.questions[0].question, 'Answer before leaving?');
  } finally {
    release();
    session.child.kill('SIGKILL');
  }
});

test('D3.7.6: replayed history cannot make an idle resumed thread accept a busy command', async () => {
  const api = await provider([]);
  const cwd = await project();
  const directory = await mkdtemp(join(temporary, 'queue-replay-'));
  const history = savedTurn('turn-old', 'Earlier request', 'Earlier reply');
  history.find((record) => record.type === 'item' && record.item.kind === 'userMessage').item.itemId = 'turn-old:user';
  await seedThread(directory, cwd, 'h-idle-thread', history);
  const result = await run(['-r', 'h-idle-thread'], { url: api.url, cwd, env: { GLITTER_HARNESS_DIR: directory }, input: '/queue must not run\n/exit\n' });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /requires a running turn/i);
  assert.equal(api.requests.length, 0);
});

test('D3.7.6: a resumed question can lead to another question before queued work starts', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const api = await provider([
    tool('first-question', 'ask_user', { questions: [{ question: 'First choice?', options: [{ label: 'A' }, { label: 'B' }] }] }),
    async () => { await gate; return tool('second-question', 'ask_user', { questions: [{ question: 'Second choice?', options: [{ label: 'C' }, { label: 'D' }] }] }); },
    text('Both choices received.'),
    text('Queued work finished.'),
  ]);
  const cwd = await project();
  const initial = await run(['-p', 'Ask a question', '--output-format', 'json'], { url: api.url, cwd });
  assert.equal(initial.code, 0, initial.stderr);
  const { sessionId } = JSON.parse(initial.stdout);
  const session = await spawnCli(['-r', sessionId], { url: api.url, cwd });
  try {
    await waitForText(() => session.state.stdout, /First choice\?/);
    session.child.stdin.write('1\n');
    await waitForText(() => String(api.requests.length), /^2$/);
    session.child.stdin.write('/queue Later task\n');
    await waitForText(() => session.state.stdout, /queued/i);
    release();
    await waitForText(() => session.state.stdout, /Second choice\?/);
    assert.equal(api.requests.length, 2, 'queued work waits for the second answer');
    session.child.stdin.write('2\n');
    await waitForText(() => session.state.stdout, /Queued work finished\./);
    assert.match(JSON.stringify(api.requests[2].messages), /D/);
    assert.match(JSON.stringify(api.requests[3].messages), /Later task/);
    session.child.stdin.end('/exit\n');
    assert.equal(await session.finish(), 0, session.state.stderr);
  } finally {
    release();
    session.child.kill('SIGKILL');
  }
});

test('D3.7.6: a terminal can queue and replace while an approval prompt is open', { skip: process.platform !== 'darwin' || !existsSync('/usr/bin/python3') }, async () => {
  const api = await provider([
    tool('write', 'bash', { command: 'touch tty-must-not-run.txt' }),
    text('TTY replacement finished.'),
    text('TTY queued follow-up finished.'),
  ]);
  const cwd = await project();
  const session = await spawnTtyCli([], { url: api.url, cwd });
  try {
    await waitForText(() => session.state.stdout, /›/);
    session.child.stdin.write('Make the file\n');
    await waitForText(() => session.state.stdout, /Approval needed bash/);
    session.child.stdin.write('/queue Later task\n');
    await waitForText(() => session.state.stdout, /Follow-up queued\./);
    session.child.stdin.write('/replace Replacement task\n');
    await waitForText(() => session.state.stdout, /TTY queued follow-up finished\./);
    await waitForText(() => session.state.stdout, /TTY queued follow-up finished\.[\s\S]*›/);
    assert.equal(existsSync(join(cwd, 'tty-must-not-run.txt')), false);
    assert.match(JSON.stringify(api.requests[1].messages), /Replacement task/);
    assert.match(JSON.stringify(api.requests[2].messages), /Later task/);
    session.child.stdin.write('/exit\n');
    assert.equal(await session.closed, 0, session.state.stderr);
  } finally {
    session.kill();
  }
});

test('D3.7.6: terminal input typed before an approval cannot approve it', { skip: process.platform !== 'darwin' || !existsSync('/usr/bin/python3') }, async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const api = await provider([
    async () => { await gate; return tool('write', 'bash', { command: 'touch typed-ahead.txt' }); },
    text('Decision handled.'),
  ]);
  const cwd = await project();
  const session = await spawnTtyCli([], { url: api.url, cwd });
  try {
    await waitForText(() => session.state.stdout, /›/);
    session.child.stdin.write('Make the file\n');
    await waitForText(() => String(api.requests.length), /^1$/);
    session.child.stdin.write('1\n');
    release();
    await waitForText(() => session.state.stdout, /Approval needed bash/);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(existsSync(join(cwd, 'typed-ahead.txt')), false, 'input sent before the prompt is not an approval');
    assert.equal(api.requests.length, 1, 'the tool is still awaiting an explicit decision');
    session.child.stdin.write('4\n');
    await waitForText(() => session.state.stdout, /Decision handled\./);
    await waitForText(() => session.state.stdout, /Decision handled\.[\s\S]*›/);
    assert.equal(existsSync(join(cwd, 'typed-ahead.txt')), false);
    session.child.stdin.write('/exit\n');
    assert.equal(await session.closed, 0, session.state.stderr);
  } finally {
    release();
    session.kill();
  }
});

test('D3.7.6: unfinished terminal input from before an approval cannot approve it', { skip: process.platform !== 'darwin' || !existsSync('/usr/bin/python3') }, async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const api = await provider([
    async () => { await gate; return tool('write', 'bash', { command: 'touch partial-typeahead.txt' }); },
    text('Decision handled.'),
  ]);
  const cwd = await project();
  const session = await spawnTtyCli([], { url: api.url, cwd });
  try {
    await waitForText(() => session.state.stdout, /›/);
    session.child.stdin.write('Make the file\n');
    await waitForText(() => String(api.requests.length), /^1$/);
    const beforeTyped = session.state.stdout.length;
    session.child.stdin.write('1');
    await waitForText(() => session.state.stdout.slice(beforeTyped), /1/);
    release();
    await waitForText(() => session.state.stdout, /Choose 1-/);
    session.child.stdin.write('\n');
    await waitForText(() => session.state.stdout, /Input typed before the approval was ignored/i);
    assert.equal(existsSync(join(cwd, 'partial-typeahead.txt')), false);
    assert.equal(api.requests.length, 1, 'the approval still needs a fresh decision');
    session.child.stdin.write('4\n');
    await waitForText(() => session.state.stdout, /Decision handled\./);
    assert.equal(existsSync(join(cwd, 'partial-typeahead.txt')), false, 'text entered before the prompt was not an approval');
    await waitForText(() => session.state.stdout, /Decision handled\.[\s\S]*›/);
    session.child.stdin.write('/exit\n');
    assert.equal(await session.closed, 0, session.state.stderr);
  } finally {
    release();
    session.kill();
  }
});

test('D3.7.6: terminal Ctrl+C cancels the running turn and drops queued follow-ups', { skip: process.platform !== 'darwin' || !existsSync('/usr/bin/python3') }, async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const api = await provider([async () => { await gate; return text('Old response.'); }]);
  const cwd = await project();
  const session = await spawnTtyCli([], { url: api.url, cwd });
  try {
    await waitForText(() => session.state.stdout, /›/);
    session.child.stdin.write('First task\n');
    await waitForText(() => String(api.requests.length), /^1$/);
    session.child.stdin.write('/queue Later task\n');
    await waitForText(() => session.state.stdout, /Follow-up queued\./);
    session.child.stdin.write('\u0003');
    await waitForText(() => session.state.stdout, /Stopped\./);
    await waitForText(() => session.state.stdout, /Stopped\.[\s\S]*›/);
    session.child.stdin.write('/exit\n');
    assert.equal(await session.closed, 0, session.state.stderr);
    assert.equal(api.requests.length, 1);
    assert.doesNotMatch(session.state.stdout, /Old response\./);
  } finally {
    release();
    session.kill();
  }
});

test('D3.7.6: a queued message superseding a plan review does not leave a stale prompt', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const api = await provider([
    async () => { await gate; return tool('plan-review', 'exit_plan_mode', { plan: '1. Inspect.\n2. Implement.' }); },
    text('Queued plan feedback processed.'),
    text('Next message processed.'),
  ]);
  const cwd = await project();
  const session = await spawnCli(['--mode', 'plan'], { url: api.url, cwd });
  try {
    session.child.stdin.write('Prepare a plan\n');
    await waitForText(() => String(api.requests.length), /^1$/);
    session.child.stdin.write('/queue Please revise the plan\n');
    await waitForText(() => session.state.stdout, /queued/i);
    release();
    await waitForText(() => session.state.stdout, /Queued plan feedback processed\./);
    session.child.stdin.write('Another instruction\n');
    await waitForText(() => session.state.stdout, /Next message processed\./);
    assert.match(JSON.stringify(api.requests[2].messages), /Another instruction/);
    assert.doesNotMatch(session.state.stdout, /no longer pending/i);
    session.child.stdin.end('/exit\n');
    assert.equal(await session.finish(), 0, session.state.stderr);
  } finally {
    release();
    session.child.kill('SIGKILL');
  }
});

test('D3.7.6: interactive and queued skill invocations use trusted structured skills', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const api = await provider([
    async () => { await gate; return text('Skill turn finished.'); },
    text('Queued skill finished.'),
  ]);
  const cwd = await project();
  await mkdir(join(cwd, '.agents', 'skills', 'inspect'), { recursive: true });
  await writeFile(join(cwd, '.agents', 'skills', 'inspect', 'SKILL.md'), '---\nname: inspect\ndescription: Inspect a project\n---\nFollow INTERACTIVE_SKILL_MARKER.\n');
  const untrusted = await run([], { url: api.url, cwd, input: '/skill inspect explain\n/exit\n' });
  assert.match(untrusted.stdout, /not available|no longer available|not found/i);
  assert.equal(api.requests.length, 0, 'an untrusted workspace cannot invoke its skill');
  const session = await spawnCli(['--trust'], { url: api.url, cwd });
  try {
    session.child.stdin.write('/skill inspect Check the project\n');
    await waitForText(() => String(api.requests.length), /^1$/);
    assert.match(JSON.stringify(api.requests[0].messages), /INTERACTIVE_SKILL_MARKER/);
    assert.match(JSON.stringify(api.requests[0].messages), /Check the project/);
    session.child.stdin.write('/queue /skill inspect Review the tests\n');
    await waitForText(() => session.state.stdout, /queued/i);
    release();
    await waitForText(() => session.state.stdout, /Queued skill finished\./);
    assert.match(JSON.stringify(api.requests[1].messages), /INTERACTIVE_SKILL_MARKER/);
    assert.match(JSON.stringify(api.requests[1].messages), /Review the tests/);
    session.child.stdin.end('/exit\n');
    assert.equal(await session.finish(), 0, session.state.stderr);
  } finally {
    release();
    session.child.kill('SIGKILL');
  }
});

test('D3.7.6: a queued turn can itself be steered', async () => {
  let releaseFirst, releaseSecond;
  const first = new Promise((resolve) => { releaseFirst = resolve; });
  const second = new Promise((resolve) => { releaseSecond = resolve; });
  const api = await provider([
    async () => { await first; return text('First finished.'); },
    async () => { await second; return tool('read', 'read_file', { path: 'hello.txt' }); },
    text('Queued turn steered.'),
  ]);
  const cwd = await project();
  const session = await spawnCli([], { url: api.url, cwd });
  try {
    session.child.stdin.write('First\n');
    await waitForText(() => String(api.requests.length), /^1$/);
    session.child.stdin.write('/queue Second\n');
    await waitForText(() => session.state.stdout, /queued/i);
    releaseFirst();
    await waitForText(() => String(api.requests.length), /^2$/);
    session.child.stdin.write('/steer Check the date\n');
    await waitForText(() => session.state.stdout, /Steering sent\./);
    releaseSecond();
    await waitForText(() => session.state.stdout, /Queued turn steered\./);
    assert.match(JSON.stringify(api.requests[2].messages), /Check the date/);
    session.child.stdin.end('/exit\n');
    assert.equal(await session.finish(), 0, session.state.stderr);
  } finally {
    releaseFirst();
    releaseSecond();
    session.child.kill('SIGKILL');
  }
});

test('D3.7.6: queueing during an approval never consumes the approval answer', async () => {
  const api = await provider([
    tool('write', 'bash', { command: 'touch approved-with-queue.txt' }),
    text('Approved task finished.'),
    text('Queued follow-up finished.'),
  ]);
  const cwd = await project();
  const session = await spawnCli([], { url: api.url, cwd });
  try {
    session.child.stdin.write('Make the file\n');
    await waitForText(() => session.state.stdout, /Approval needed bash/);
    session.child.stdin.write('/queue Check the file\n1\n');
    await waitForText(() => session.state.stdout, /Queued follow-up finished\./);
    assert.equal(existsSync(join(cwd, 'approved-with-queue.txt')), true);
    assert.match(JSON.stringify(api.requests[2].messages), /Check the file/);
    session.child.stdin.end('/exit\n');
    assert.equal(await session.finish(), 0, session.state.stderr);
  } finally {
    session.child.kill('SIGKILL');
  }
});

test('D3.7.6: simultaneous tool approvals are answered separately', async () => {
  const twoTools = frames([
    { type: 'message_start', message: { usage: { input_tokens: 10 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'first', name: 'bash' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command: 'touch first-approved.txt' }) } },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'second', name: 'bash' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command: 'touch second-denied.txt' }) } },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
  ]);
  const api = await provider([twoTools, text('Both handled.')]);
  const cwd = await project();
  const session = await spawnCli([], { url: api.url, cwd });
  try {
    session.child.stdin.write('Make two files\n');
    await waitForText(() => session.state.stdout, /Approval needed bash/);
    session.child.stdin.write('1\n4\n');
    await waitForText(() => session.state.stdout, /Both handled\./);
    assert.equal(existsSync(join(cwd, 'first-approved.txt')), true);
    assert.equal(existsSync(join(cwd, 'second-denied.txt')), false);
    assert.equal((session.state.stdout.match(/Approval needed bash/g) ?? []).length, 2);
    session.child.stdin.end('/exit\n');
    assert.equal(await session.finish(), 0, session.state.stderr);
  } finally {
    session.child.kill('SIGKILL');
  }
});

test('D3.7.6: an oversized interactive answer is retried before queued work runs', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const api = await provider([
    async () => { await gate; return tool('choice', 'ask_user', { questions: [{ question: 'Which option?', options: [{ label: 'A' }, { label: 'B' }] }] }); },
    text('Answer received.'),
    text('Queued work finished.'),
  ]);
  const cwd = await project();
  const session = await spawnCli([], { url: api.url, cwd });
  try {
    session.child.stdin.write('First\n');
    await waitForText(() => String(api.requests.length), /^1$/);
    session.child.stdin.write('/queue Later\n');
    await waitForText(() => session.state.stdout, /queued/i);
    release();
    await waitForText(() => session.state.stdout, /Which option\?/);
    session.child.stdin.write(`${'x'.repeat(501)}\n`);
    await waitForText(() => session.state.stdout, /500 characters/i);
    await waitForText(() => String((session.state.stdout.match(/Answer \(/g) ?? []).length), /^2$/);
    assert.equal(api.requests.length, 1, 'an invalid answer does not start work');
    session.child.stdin.write('1\n');
    await waitForText(() => session.state.stdout, /Queued work finished\./);
    assert.match(JSON.stringify(api.requests[1].messages), /The user answered:/);
    session.child.stdin.end('/exit\n');
    assert.equal(await session.finish(), 0, session.state.stderr);
  } finally {
    release();
    session.child.kill('SIGKILL');
  }
});

test('glitter acp streams complete replies and stays usable after an unoffered approval choice', async () => {
  // Put the invalid decision first: the remaining prompts use the same process and session.
  const cases = [
    { file: 'unoffered.txt', choice: null, status: 'failed' },
    { file: 'approved.txt', choice: 'allow_once', status: 'completed' },
    { file: 'denied.txt', choice: 'reject_once', status: 'failed' },
  ];
  const chunks = ['Hello from ', 'ACP.'];
  const api = await provider(cases.flatMap(({ file }, index) => [
    tool(`tu_${index}`, 'bash', { command: `touch ${file}` }),
    text(...chunks),
  ]));
  const cwd = await project();
  const home = join(temporary, 'home');
  await mkdir(home, { recursive: true });
  const child = spawn(process.execPath, [cli, '--no-keychain', 'acp', '--permission-mode=ask', '-m', 'anthropic/claude-test'], {
    cwd,
    env: { PATH: process.env.PATH, HOME: home, NO_COLOR: '1', GLITTER_HARNESS_DIR: join(temporary, 'harness'), ANTHROPIC_API_KEY: 'sk-ant-test', ANTHROPIC_BASE_URL: api.url },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const stream = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const updates = [];
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const waitFor = async (predicate) => {
    for (;;) {
      const next = await stream.next();
      if (next.done) throw new Error(`ACP stdout closed before the expected frame. ${stderr}`);
      const line = JSON.parse(next.value);
      assert.equal(line.jsonrpc, '2.0');
      if (line.method === 'session/update') updates.push(line.params);
      if (predicate(line)) return line;
    }
  };
  const closed = new Promise((done) => child.on('close', done));
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
  try {
    send({ id: 1, method: 'initialize', params: { protocolVersion: 1 } });
    const init = await waitFor((line) => line.id === 1);
    assert.equal(init.result.protocolVersion, 1);
    send({ id: 2, method: 'session/new', params: { cwd, mcpServers: [] } });
    const opened = await waitFor((line) => line.id === 2);
    const { sessionId } = opened.result;
    assert.ok(sessionId);
    for (const [index, { file, choice, status }] of cases.entries()) {
      const promptId = 3 + index;
      const first = updates.length;
      const command = `touch ${file}`;
      const target = join(cwd, file);
      send({ id: promptId, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text: `Make ${file}` }] } });
      const request = await waitFor((line) => line.method === 'session/request_permission');
      assert.equal(request.params.sessionId, sessionId);
      assert.equal(request.params.toolCall.rawInput.command, command);
      assert.equal(existsSync(target), false, 'the tool is still waiting for approval');
      const started = updates.slice(first).find(({ update }) => update.sessionUpdate === 'tool_call');
      assert.ok(started, 'the editor knows the tool call before it is asked');
      assert.equal(started.sessionId, sessionId);
      const { toolCallId } = started.update;
      assert.equal(request.params.toolCall.toolCallId, toolCallId, 'the request updates the existing call');
      assert.equal(request.params.toolCall.status, 'pending');

      let optionId = '_unoffered-option';
      if (choice) {
        const option = request.params.options.find(({ kind }) => kind === choice);
        assert.ok(option);
        optionId = option.optionId;
      } else {
        assert.ok(!request.params.options.some((option) => option.optionId === optionId));
      }
      send({ id: request.id, result: { outcome: { outcome: 'selected', optionId } } });
      const reply = await waitFor((line) => line.id === promptId);
      assert.deepEqual(reply.result, { stopReason: 'end_turn' });
      assert.equal(existsSync(target), choice === 'allow_once');
      const turn = updates.slice(first).map(({ update }) => update);
      assert.deepEqual(turn.filter(({ sessionUpdate }) => sessionUpdate.startsWith('tool_call')).map((update) => [update.sessionUpdate, update.toolCallId, update.status]), [
        ['tool_call', toolCallId, 'in_progress'],
        ['tool_call_update', toolCallId, status],
      ]);
      assert.deepEqual(turn.filter(({ sessionUpdate }) => sessionUpdate === 'agent_message_chunk').map(({ content }) => content.text), chunks);
      if (status === 'failed') {
        assert.match(JSON.stringify(api.requests[2 * index + 1].messages.at(-1)), /The user denied this tool call/);
      }
    }
    assert.equal(api.requests.length, 2 * cases.length);
  } finally {
    child.stdin.end();
    await closed;
    clearTimeout(timer);
  }
  assert.equal(await closed, 0, stderr);
});

test('D3.7.8: glitter acp reopens a saved thread with session/list and session/load replay', async () => {
  const api = await provider([text('Saved answer.')]);
  const cwd = await project();
  const directory = join(temporary, 'chat-acp-reopen');
  const home = join(temporary, 'home-acp-reopen');
  await mkdir(home, { recursive: true });
  const spawnAcp = () => {
    const child = spawn(process.execPath, [cli, '--no-keychain', 'acp', '--permission-mode=ask', '-m', 'anthropic/claude-test'], {
      cwd,
      env: { PATH: process.env.PATH, HOME: home, NO_COLOR: '1', GLITTER_HARNESS_DIR: directory, ANTHROPIC_API_KEY: 'sk-ant-test', ANTHROPIC_BASE_URL: api.url },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stream = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    const updates = [];
    const waitFor = async (predicate) => {
      for (;;) {
        const next = await stream.next();
        if (next.done) throw new Error(`ACP stdout closed before the expected frame. ${stderr}`);
        const line = JSON.parse(next.value);
        assert.equal(line.jsonrpc, '2.0');
        if (line.method === 'session/update') updates.push(line.params);
        if (predicate(line)) return line;
      }
    };
    const closed = new Promise((done) => child.on('close', done));
    return { child, send, waitFor, updates, closed, stderr: () => stderr };
  };

  // First process: create a thread and answer one prompt.
  const first = spawnAcp();
  const firstTimer = setTimeout(() => first.child.kill('SIGKILL'), 30_000);
  let sessionId;
  try {
    first.send({ id: 1, method: 'initialize', params: { protocolVersion: 1 } });
    await first.waitFor((line) => line.id === 1);
    first.send({ id: 2, method: 'session/new', params: { cwd, mcpServers: [] } });
    const opened = await first.waitFor((line) => line.id === 2);
    sessionId = opened.result.sessionId;
    assert.ok(sessionId);
    assert.ok(opened.result.configOptions.some((option) => option.id === 'model'));
    first.send({ id: 3, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text: 'Say something.' }] } });
    const reply = await first.waitFor((line) => line.id === 3);
    assert.deepEqual(reply.result, { stopReason: 'end_turn' });
  } finally {
    first.child.stdin.end();
    await first.closed;
    clearTimeout(firstTimer);
  }
  assert.equal(await first.closed, 0, first.stderr());

  // Second process: list finds the saved thread, load replays it before replying.
  const second = spawnAcp();
  const secondTimer = setTimeout(() => second.child.kill('SIGKILL'), 30_000);
  try {
    second.send({ id: 1, method: 'initialize', params: { protocolVersion: 1 } });
    const init = await second.waitFor((line) => line.id === 1);
    assert.equal(init.result.agentCapabilities.loadSession, true);
    second.send({ id: 2, method: 'session/list', params: { cwd } });
    const listing = await second.waitFor((line) => line.id === 2);
    assert.deepEqual(listing.result.sessions.map((row) => row.sessionId), [sessionId]);
    assert.equal(listing.result.sessions[0].cwd, cwd);
    second.send({ id: 3, method: 'session/list', params: { cwd: '/' } });
    const refused = await second.waitFor((line) => line.id === 3);
    assert.match(refused.error.message, /whole disk|filesystem root|never run in your home/i);
    const replayStart = second.updates.length;
    second.send({ id: 4, method: 'session/load', params: { sessionId, cwd } });
    const loaded = await second.waitFor((line) => line.id === 4);
    assert.ok(loaded.result.configOptions.some((option) => option.id === 'model'));
    const replayed = second.updates.slice(replayStart).filter(({ update }) => update.sessionUpdate === 'agent_message_chunk').map(({ update }) => update.content.text).join('');
    assert.match(replayed, /Saved answer\./);
    // Cross-root load fails closed: the host refuses a thread bound to another workspace.
    second.send({ id: 5, method: 'session/load', params: { sessionId, cwd: join(cwd, '..') } });
    const wrongRoot = await second.waitFor((line) => line.id === 5);
    assert.match(wrongRoot.error.message, /another workspace|filesystem root|home folder/i);
  } finally {
    second.child.stdin.end();
    await second.closed;
    clearTimeout(secondTimer);
  }
  assert.equal(await second.closed, 0, second.stderr());
});

test('D3.7.9: /side-chat opens a read-only copy, /close-side-chat deletes it and returns to the source', async () => {
  const cwd = await project();
  const directory = await mkdtemp(join(temporary, 'chat-side-chat-'));
  const log = await seedThread(directory, cwd, 'h-side-source', savedTurn('turn-1', 'first question', 'first answer'), 'Side chat source');
  const before = await readFile(log);
  const scribble = join(cwd, 'side-scribble.txt');
  const api = await provider([
    text('Read from the side chat.'),
    tool('toolu-side', 'write_file', { path: scribble, contents: 'should not land\n' }),
    text('Write was refused in the side chat.'),
  ]);
  const result = await run([], {
    cwd,
    url: api.url,
    env: { GLITTER_HARNESS_DIR: directory },
    input: '/resume h-side-source\n/side-chat\n/status\nWhat does a side chat see?\nPlease write the file.\n/close-side-chat\n/status\nWhere am I?\n/exit\n',
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Side chat (h-[a-z0-9-]+) of h-side-source: a temporary, read-only copy/);
  assert.match(result.stdout, /Thread\s+h-[a-z0-9-]+ \(side chat of h-side-source\)/);
  assert.match(result.stdout, /Read from the side chat/);
  assert.match(result.stdout, /Write was refused in the side chat|side chat.*refused|refused.*side chat/is);
  assert.equal(existsSync(scribble), false, 'a side chat cannot edit files');
  const sideChat = result.stdout.match(/Side chat (h-[a-z0-9-]+) of h-side-source/)?.[1];
  assert.ok(sideChat);
  assert.match(result.stdout, new RegExp(`Closed side chat ${sideChat}\\. Back in h-side-source\\.`));
  assert.match(result.stdout, /Thread\s+h-side-source\n/);
  assert.match(result.stdout, /No more replies\./);
  assert.equal(api.requests.length, 4, 'the source turn, the side-chat question and the refused write round trip, plus the final source prompt');
  assert.deepEqual((await readFile(log)).subarray(0, before.length), before, 'the side chat left the source log untouched; only the final source prompt appends to it');
  assert.equal(existsSync(join(directory, 'sessions', `${sideChat}.jsonl`)), false, 'closing deletes the side chat log');
  const index = JSON.parse(await readFile(join(directory, 'index.json'), 'utf8'));
  assert.equal(index.some((row) => row.sessionId === sideChat), false, 'closing removes the side chat from the index');
  assert.equal(index.some((row) => row.sessionId === 'h-side-source'), true, 'the source thread survives');
});

test('D3.7.7: interactive /mcp adds, disables, enables and removes scoped servers without returning secrets', async () => {
  const cwd = await project();
  const directory = await mkdtemp(join(temporary, 'chat-mcp-'));
  const api = await provider([text('MCP controls ready.')]);
  const result = await run([], {
    cwd,
    url: api.url,
    env: { GLITTER_HARNESS_DIR: directory },
    input: '/model anthropic/claude-test\n/mcp add workspace demo stdio node server.mjs --flag\n/mcp list\n/mcp disable workspace demo\n/mcp status refresh\n/mcp enable workspace demo\n/mcp remove workspace demo\n/mcp list\nReady?\n/exit\n',
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /demo\s+workspace · stdio\s+node \(2 args\)/);
  assert.match(result.stdout, /demo\s+workspace · stdio\s+node \(2 args\)\s+disabled/);
  assert.match(result.stdout, /No MCP servers connected\./, 'status refresh honors the disabled marker without connecting the server');
  assert.match(result.stdout, /No MCP servers configured\./);
  assert.match(result.stdout, /MCP controls ready\./);
  assert.deepEqual(JSON.parse(await readFile(join(cwd, '.glitter', 'mcp.json'), 'utf8')).mcpServers, {}, 'removing the only server leaves an empty scoped config document');
  assert.equal(api.requests.length, 1);
});

test('D3.7.7: /orchestrator uses persisted defaults and restoring it returns the manual model', async () => {
  const cwd = await project();
  const home = await appSettings({
    orchestratorEnabled: true,
    orchestratorGoal: 'cost',
    orchestratorModels: {
      lead: { modelId: 'anthropic/claude-lead', providerId: 'anthropic' },
      builder: { modelId: 'anthropic/claude-builder', providerId: 'anthropic' },
    },
  });
  const directory = await mkdtemp(join(temporary, 'chat-orchestrator-'));
  const api = await provider([text('Manual model restored.'), text('New default thread.')]);
  const result = await run([], {
    cwd,
    url: api.url,
    env: { HOME: home, GLITTER_HARNESS_DIR: directory },
    input: '/status\n/model anthropic/claude-test\n/orchestrator off\n/model anthropic/claude-test\n/orchestrator on\n/status\nHow do you answer?\n/orchestrator off\n/status\n/new\n/status\n/exit\n',
  });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Orchestrator on \(cost: lead anthropic\/claude-lead, builder anthropic\/claude-builder, small anthropic\/claude-builder, router anthropic\/claude-builder\)/);
  assert.match(result.stdout, /Orchestrator off\. Manual model restored\./);
  assert.match(result.stdout, /Manual model restored\./);
  assert.match(result.stdout, /Orchestrator off\. Manual model restored\./);
  const statuses = [...result.stdout.matchAll(/^Model\s+(.+)$/gm)].map((match) => match[1].trim());
  assert.deepEqual(statuses, ['anthropic/claude-lead', 'anthropic/claude-lead', 'anthropic/claude-test', 'anthropic/claude-lead']);
  assert.equal(api.requests.length > 1, true, 'the routed Orchestrator prompt reaches provider-backed role calls, while status/control lines themselves are local');
  const index = JSON.parse(await readFile(join(directory, 'index.json'), 'utf8'));
  assert.equal(index.length, 2, 'the toggled thread and its /new successor are both persisted');
  assert.equal(index[0].orchestrator, undefined, 'switching off removes the stored Orchestrator block');
  assert.equal(index[0].manual, undefined, 'switching off clears the stashed manual pick');
  assert.equal(index[1].orchestrator.roles.lead.modelId, 'anthropic/claude-lead', 'a new thread starts from the persisted default');
  assert.equal(index[1].orchestrator.goal, 'cost');
});

test('without a provider, or in the home folder, the CLI explains and stops', async () => {
  const cwd = await project();
  const bare = await run(['-p', 'hi'], { url: 'http://127.0.0.1:1', cwd, env: { ANTHROPIC_API_KEY: '', ANTHROPIC_BASE_URL: '' } });
  assert.equal(bare.code, 1);
  assert.match(bare.stderr, /no model provider is set up/);
  const home = await run(['-p', 'hi'], { url: 'http://127.0.0.1:1', cwd: join(temporary, 'home') });
  assert.equal(home.code, 2);
  assert.match(home.stderr, /whole home folder/);
  const version = await run(['--version'], { url: 'http://127.0.0.1:1', cwd });
  assert.equal(version.stdout.trim(), 'glitter 9.9.9-test');
});
