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
export { envCredentials, keychainCredentials, keychainMcpOAuthTokens, loadCredentials, appDefaults, appDataDir, canonicalWorkspaceRoot, safeBaseUrl } from ${JSON.stringify(resolve('packages/glitter-harness/src/cli/config.ts'))};
export { CliRootPolicy } from ${JSON.stringify(resolve('packages/glitter-harness/src/cli/policy.ts'))};
export { writeExportFile } from ${JSON.stringify(resolve('packages/glitter-harness/src/cli/export-file.ts'))};
export { normalizeSettingsPolicy, normalizeProtectedPaths } from ${JSON.stringify(resolve('packages/glitter-harness/src/settings-policy.ts'))};
export { settingsFields } from ${JSON.stringify(resolve('apps/desktop/src/lib/settingsPersistence.ts'))};
export { safeText, toolSummary } from ${JSON.stringify(resolve('packages/glitter-harness/src/cli/render.ts'))};
export { HarnessHost } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/host.ts'))};
export { SessionStore } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/store.ts'))};
`);
const units = join(temporary, 'units.mjs');
await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: units, logLevel: 'silent' });
const { parseArgs, PERMISSIONS, UsageError, envCredentials, keychainCredentials, keychainMcpOAuthTokens, loadCredentials, appDefaults, appDataDir, canonicalWorkspaceRoot, safeBaseUrl, CliRootPolicy, writeExportFile, normalizeSettingsPolicy, normalizeProtectedPaths, settingsFields, safeText, toolSummary, HarnessHost, SessionStore } = await import(pathToFileURL(units).href);

const cli = join(temporary, 'cli.mjs');
await build({ entryPoints: [resolve('packages/glitter-harness/src/cli.ts')], bundle: true, platform: 'node', format: 'esm', outfile: cli, logLevel: 'silent', define: { __GLITTER_VERSION__: '"9.9.9-test"' } });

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
  assert.equal(PERMISSIONS.ask, 'onRequest');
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
  };
  const shared = normalizeSettingsPolicy(fixture);
  const desktop = settingsFields(fixture);
  assert.deepEqual(desktop.harnessRules, shared.rules);
  assert.deepEqual(desktop.workspaceHarnessRules, shared.workspaceRules);
  assert.deepEqual(desktop.harnessHooks, shared.hooks);
  assert.deepEqual(desktop.harnessDiagnostics, shared.diagnostics);
  assert.deepEqual(desktop.harnessFallbacks, shared.fallbacks);
  assert.deepEqual(desktop.harnessLimits, shared.limits);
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
    request.on('end', () => {
      if (request.url.startsWith('/v1/models')) {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ data: [{ id: 'claude-test', display_name: 'Claude Test' }] }));
        return;
      }
      requests.push(JSON.parse(body));
      const reply = script[requests.length - 1] ?? text('No more replies.');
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
  const closed = new Promise((done) => child.on('close', done));
  return { child, state, closed, finish: async () => { clearTimeout(timer); return closed; } };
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
