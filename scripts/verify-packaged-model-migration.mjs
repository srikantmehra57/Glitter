#!/usr/bin/env node
// Verify the bundled CLI against disposable pre-upgrade settings and model data.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

assert.equal(process.platform, 'darwin', 'This check requires a macOS bundle.');
assert.equal(process.argv.length, 3, 'Usage: node scripts/verify-packaged-model-migration.mjs /path/to/Glitter.app');
const app = resolve(process.argv[2]);
const temporary = await realpath(await mkdtemp(join(tmpdir(), 'glitter-packaged-migration-')));
const home = join(temporary, 'home');
const data = join(home, 'Library', 'Application Support', 'com.glitter.desktop');
const harnessDir = join(data, 'harness');
const settingsFile = join(data, 'glitter.json');
const libraryFile = join(harnessDir, 'models.json');

const model = (providerId, id, source = 'migrated') => ({ providerId, model: id, source, addedAt: '2026-01-01T00:00:00Z' });
const visible = model('openai', 'gpt-fixture-visible');
const hiddenModel = model('openai', 'gpt-fixture-hidden');
const hiddenProvider = model('anthropic', 'claude-fixture-hidden');
const explicit = { ...model('anthropic', 'claude-fixture-explicit', 'user'), displayName: 'Manually added' };
const staleLibrary = [visible, hiddenModel, hiddenProvider, explicit];
const expected = [visible, explicit];
const ids = (rows) => rows.map((row) => `${row.providerId}/${row.model}`).sort();
const catalogs = new Map([
  ['/openai/v1/models', [visible, hiddenModel]],
  ['/anthropic/v1/models', [hiddenProvider, explicit]],
]);
const requested = new Set();
const server = createServer((req, res) => {
  const route = req.url.split('?')[0];
  const rows = catalogs.get(route);
  if (req.method !== 'GET' || !rows) {
    res.writeHead(404).end();
    return;
  }
  requested.add(route);
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ data: rows.map(({ model: id }) => ({ id })) }));
});

const cli = promisify(execFile);
async function listedModels(base) {
  requested.clear();
  const { stdout } = await cli(
    join(app, 'Contents/MacOS/glitter-node'),
    [join(app, 'Contents/Resources/glitter-harness/cli.js'), '--no-keychain', 'models'],
    {
      cwd: temporary,
      env: {
        PATH: '/usr/bin:/bin', HOME: home, NO_COLOR: '1',
        OPENAI_API_KEY: 'fixture-openai-key', OPENAI_BASE_URL: `${base}/openai/v1`,
        ANTHROPIC_API_KEY: 'fixture-anthropic-key', ANTHROPIC_BASE_URL: `${base}/anthropic`,
      },
      timeout: 15_000,
    },
  );
  assert.deepEqual(requested, new Set(catalogs.keys()), 'Both catalogs must be reachable in every run.');
  return stdout.trim().split('\n').map((line) => line.trim().replace(/^\*\s+/, '').split(/\s+/, 1)[0]).sort();
}
const put = (path, value) => writeFile(path, JSON.stringify(value), { mode: 0o600 });
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));

try {
  await mkdir(harnessDir, { recursive: true });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  await put(libraryFile, staleLibrary);
  assert.deepEqual(await listedModels(base), ids(staleLibrary), 'The control must list the rows that migration can exclude.');

  const legacy = { settings: { hiddenModels: ['harness|openai|gpt-fixture-hidden'], hiddenProviders: ['harness:anthropic'] } };
  await put(settingsFile, legacy);
  assert.deepEqual(await listedModels(base), ids(expected));
  assert.deepEqual(await readJson(libraryFile), expected, 'The exclusions must update the saved library without changing surviving entries.');
  assert.deepEqual(await readJson(settingsFile), legacy, 'The CLI must not acknowledge the desktop notice.');
  console.log('PASS: bundled CLI read legacy hide settings, filtered both automatic imports, and preserved the explicit addition.');

  // Recreate the stale imports to make sure this run applies the receipt
  // itself rather than inheriting a library that was already filtered.
  await put(libraryFile, staleLibrary);
  const acknowledged = { settings: { modelLibraryMigration: {
    models: ids([hiddenModel]), providers: [hiddenProvider.providerId], acknowledged: true,
  } } };
  await put(settingsFile, acknowledged);
  assert.deepEqual(await listedModels(base), ids(expected));
  assert.deepEqual(await readJson(libraryFile), expected);
  assert.deepEqual(await readJson(settingsFile), acknowledged);
  console.log('PASS: a fresh bundled CLI still applied the exclusions from an acknowledged migration receipt.');
  console.log('Not covered: the desktop upgrade and its one-time notice.');
} finally {
  if (server.listening) {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
  await rm(temporary, { recursive: true, force: true });
}
