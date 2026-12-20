import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { appendFile, mkdir, mkdtemp, open, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * The session index is shared by the app's agent process and the `glitter`
 * CLI. Two stores on one folder stand in for the two processes.
 */
const temporary = await mkdtemp(join(tmpdir(), 'glitter-store-'));
after(() => rm(temporary, { recursive: true, force: true }));
const outfile = join(temporary, 'store.mjs');
await build({ entryPoints: [resolve('packages/glitter-harness/src/harness/store.ts')], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
const { SessionStore } = await import(pathToFileURL(outfile).href);

const meta = (sessionId, workspaceRoot = '/repo') => ({ sessionId, workspaceRoot, title: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });

test('a session writer excludes every other store but not readers or other sessions', async () => {
  const root = await mkdtemp(join(temporary, 'writer-'));
  const app = new SessionStore(root);
  const cli = new SessionStore(root);
  const id = 'h-writer-001';
  await app.create(meta(id));
  await app.acquire(id);
  await app.acquire(id);
  const before = await readFile(join(root, 'sessions', `${id}.jsonl`), 'utf8');
  for (const write of [
    () => cli.acquire(id),
    () => cli.append(id, [{ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'foreign' }] } }]),
    () => cli.update(id, { title: 'foreign' }),
    () => cli.create(meta(id)),
    () => cli.remove(id),
    () => cli.appendInterruptedResults(id, [{ id: 'call', name: 'bash', output: 'foreign' }]),
  ]) await assert.rejects(write(), /open in another Glitter process[\s\S]*Close/);
  assert.equal((await cli.list()).length, 1);
  assert.deepEqual((await cli.read(id)).messages, []);
  assert.equal(await readFile(join(root, 'sessions', `${id}.jsonl`), 'utf8'), before);
  assert.equal((await cli.meta(id)).title, null);
  await cli.create(meta('h-independent'));
  await cli.release(id); // A non-owner cannot release the app's writer.
  await assert.rejects(cli.acquire(id), /open in another Glitter process/);
  await app.release(id);
  await cli.acquire(id);
  await cli.update(id, { title: 'now owned' });
  await cli.release(id);
  assert.equal((await app.meta(id)).title, 'now owned');
});

const worker = join(temporary, 'writer.mjs');
await writeFile(worker, `
import { SessionStore } from ${JSON.stringify(pathToFileURL(outfile).href)};
const store = new SessionStore(process.argv[2]);
try {
  await store.acquire(process.argv[3]);
  process.send({ acquired: true });
  process.on('message', async () => {
    await store.release(process.argv[3]);
    process.exit(0);
  });
} catch (error) {
  process.send({ error: error.message });
  process.disconnect();
}
`);

function writerProcess(t, root, id) {
  const child = spawn(process.execPath, [worker, root, id], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const exited = once(child, 'exit');
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await exited; });
  return { child, result: once(child, 'message').then(([message]) => message), exited };
}

test('a real process keeps an old lease while alive and a killed writer can be recovered', async (t) => {
  const root = await mkdtemp(join(temporary, 'killed-writer-'));
  const store = new SessionStore(root);
  const id = 'h-killed-writer';
  await store.create(meta(id));
  const { child, result, exited } = writerProcess(t, root, id);
  assert.deepEqual(await result, { acquired: true });
  const old = new Date(Date.now() - 86_400_000);
  await utimes(join(root, 'sessions', `${id}.jsonl.writer`), old, old);
  await assert.rejects(store.acquire(id), /open in another Glitter process/);
  child.kill('SIGKILL');
  await exited;
  await store.acquire(id);
  await store.append(id, [{ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'recovered' }] } }]);
  await store.release(id);
  assert.equal((await store.read(id)).messages[0].content[0].text, 'recovered');
});

for (const abandonedIndex of [false, true]) test(`two real processes racing for one session produce one writer (${abandonedIndex ? 'abandoned' : 'clean'} index lock)`, async (t) => {
  const root = await mkdtemp(join(temporary, 'writer-race-'));
  const store = new SessionStore(root);
  const id = 'h-racing-writer';
  await store.create(meta(id));
  if (abandonedIndex) {
    const lock = join(root, 'index.json.lock');
    await writeFile(lock, '2147483647');
    const old = new Date(Date.now() - 60_000);
    await utimes(lock, old, old);
  }
  const workers = [writerProcess(t, root, id), writerProcess(t, root, id)];
  const results = await Promise.all(workers.map((worker) => worker.result));
  assert.equal(results.filter((result) => result.acquired).length, 1);
  assert.match(results.find((result) => result.error).error, /open in another Glitter process/);
  const winner = workers[results.findIndex((result) => result.acquired)];
  winner.child.send('release');
  await winner.exited;
  await store.acquire(id);
  await store.release(id);
});

test('index-lock recovery never guesses an unknown owner dead or removes another recovery guard', async () => {
  const root = await mkdtemp(join(temporary, 'index-owner-'));
  const store = new SessionStore(root);
  const lock = join(root, 'index.json.lock');
  const old = new Date(Date.now() - 60_000);
  for (const owner of [String(process.pid), '', 'unreadable']) {
    await writeFile(lock, owner);
    await utimes(lock, old, old);
    await store.recoverIndexLock();
    assert.equal(await readFile(lock, 'utf8'), owner);
  }
  await writeFile(lock, '2147483647');
  await utimes(lock, old, old);
  await mkdir(`${lock}.recovering`);
  await store.recoverIndexLock();
  assert.equal(await readFile(lock, 'utf8'), '2147483647', 'a possibly live recoverer is not displaced');
});

test('an unreadable lease fails closed instead of guessing that a writer died', async () => {
  const root = await mkdtemp(join(temporary, 'unknown-writer-'));
  const store = new SessionStore(root);
  const id = 'h-unknown-writer';
  await store.create(meta(id));
  const lease = join(root, 'sessions', `${id}.jsonl.writer`);
  await writeFile(lease, '{unreadable');
  await assert.rejects(store.acquire(id), /writer lease is unreadable/);
  assert.equal(await readFile(lease, 'utf8'), '{unreadable');
  assert.deepEqual((await store.read(id)).messages, []);
  await assert.rejects(store.acquire('../outside'), /Invalid session id/);
});

test('two processes sharing the index keep each other\'s threads', async () => {
  const root = await mkdtemp(join(temporary, 'shared-'));
  const app = new SessionStore(root);
  const cli = new SessionStore(root);
  await app.create(meta('h-app-00001'));
  await cli.create(meta('h-cli-00001'));
  await app.create(meta('h-app-00002'));
  const seen = (rows) => rows.map((row) => row.sessionId).sort();
  assert.deepEqual(seen(await app.list('/repo')), ['h-app-00001', 'h-app-00002', 'h-cli-00001']);
  assert.deepEqual(seen(await cli.list('/repo')), ['h-app-00001', 'h-app-00002', 'h-cli-00001']);
  await cli.update('h-app-00001', { title: 'Renamed in the terminal' });
  assert.equal((await app.meta('h-app-00001')).title, 'Renamed in the terminal');
  await app.remove('h-cli-00001');
  assert.deepEqual(seen(await cli.list('/repo')), ['h-app-00001', 'h-app-00002']);
});

test('concurrent creates from two stores all land in the index', async () => {
  const root = await mkdtemp(join(temporary, 'race-'));
  const stores = [new SessionStore(root), new SessionStore(root)];
  await Promise.all(Array.from({ length: 12 }, (_, at) => stores[at % 2].create(meta(`h-race-0000${at}`))));
  assert.equal((await new SessionStore(root).list()).length, 12);
});

test('an abandoned lock file is broken instead of blocking forever', async () => {
  const root = await mkdtemp(join(temporary, 'stale-'));
  const store = new SessionStore(root);
  await store.create(meta('h-first-001'));
  const lock = join(root, 'index.json.lock');
  await writeFile(lock, '99999');
  const { utimes } = await import('node:fs/promises');
  const old = new Date(Date.now() - 60_000);
  await utimes(lock, old, old);
  await store.create(meta('h-second-01'));
  assert.equal((await store.list()).length, 2);
});

// F1.7 / M6 / M13. A damaged log line was dropped without a word, and a damaged
// index file made every thread unreachable although a good copy had existed.
const record = (text) => JSON.stringify({ type: 'message', message: { role: 'user', content: [{ type: 'text', text }] } });

test('a long, compacted session projects under a small heap without loading the entire log', async () => {
  const root = await mkdtemp(join(temporary, 'long-read-'));
  const store = new SessionStore(root);
  const id = 'h-long-read-01';
  await store.create(meta(id));
  const log = join(root, 'sessions', `${id}.jsonl`);
  const handle = await open(log, 'w');
  try {
    const old = `${JSON.stringify({ type: 'compaction', messages: [], padding: 'x'.repeat(1024) })}\n`.repeat(256);
    for (let i = 0; i < 240; i += 1) await handle.writeFile(old);
    await handle.writeFile(`${record('kept after compaction')}\n`);
  } finally { await handle.close(); }

  const program = `
    import { SessionStore } from ${JSON.stringify(pathToFileURL(outfile).href)};
    const result = await new SessionStore(process.argv[1]).read(process.argv[2]);
    process.stdout.write(JSON.stringify(result.messages));
  `;
  const child = spawnSync(process.execPath, ['--max-old-space-size=32', '--input-type=module', '-e', program, root, id], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(child.status, 0, `projection failed under 32 MB heap: ${child.stderr?.slice(-1000)}`);
  assert.equal(JSON.parse(child.stdout)[0].content[0].text, 'kept after compaction');
});

test('transcript pages walk backwards by cursor and keep each item\'s last record', async () => {
  const root = await mkdtemp(join(temporary, 'history-'));
  const store = new SessionStore(root);
  const id = 'h-history-001';
  await store.create(meta(id));
  const log = join(root, 'sessions', `${id}.jsonl`);
  const records = Array.from({ length: 7 }, (_, at) => ({ type: 'item', item: { itemId: `i-${at}`, kind: 'agentMessage', status: 'inProgress', text: `t${at}` } }));
  // An item updated later keeps its first position but carries its final state.
  records.push({ type: 'item', item: { itemId: 'i-2', kind: 'agentMessage', status: 'completed', text: 't2 done' } });
  await writeFile(log, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);

  const newest = await store.historyPage(id, { limit: 3 });
  assert.deepEqual(newest.items.map((item) => item.itemId), ['i-4', 'i-5', 'i-6']);
  assert.equal(newest.exhausted, false);

  const older = await store.historyPage(id, { limit: 3, before: 'i-4' });
  assert.deepEqual(older.items.map((item) => item.itemId), ['i-1', 'i-2', 'i-3']);
  assert.equal(older.items.find((item) => item.itemId === 'i-2').status, 'completed', 'the last record for an item wins');
  assert.equal(older.exhausted, false);

  const oldest = await store.historyPage(id, { limit: 3, before: 'i-1' });
  assert.deepEqual(oldest.items.map((item) => item.itemId), ['i-0']);
  assert.equal(oldest.exhausted, true, 'the first page says there is nothing older');
  await assert.rejects(store.historyPage(id, { before: 'i-gone' }), /unavailable/);

  // Pages after the first come from the kept projection; any write to the log replaces it.
  await appendFile(log, `${JSON.stringify({ type: 'item', item: { itemId: 'i-7', kind: 'agentMessage', status: 'completed', text: 't7' } })}\n`);
  await appendFile(log, `${JSON.stringify({ type: 'item', item: { itemId: 'i-5', kind: 'agentMessage', status: 'completed', text: 't5 done' } })}\n`);
  const grown = await store.historyPage(id, { limit: 3 });
  assert.deepEqual(grown.items.map((item) => item.itemId), ['i-5', 'i-6', 'i-7'], 'a page after a write sees it');
  assert.equal(grown.items[0].status, 'completed');
  await store.remove(id);
  assert.deepEqual((await store.historyPage(id, { limit: 3 })).items, [], 'a removed thread has no kept pages');
});

test('read reports unreadable lines, and a torn last line separately, and keeps everything else', async () => {
  const root = await mkdtemp(join(temporary, 'damaged-'));
  const store = new SessionStore(root);
  await store.create(meta('h-damaged-01'));
  const log = join(root, 'sessions', 'h-damaged-01.jsonl');
  await writeFile(log, `${record('one')}\n{not json at all\n${record('two')}\n{"type":"message","message":{"role":"us`);
  const read = await store.read('h-damaged-01');
  assert.deepEqual(read.messages.map((message) => message.content[0].text), ['one', 'two'], 'readable lines survive');
  assert.deepEqual(read.damaged, { lines: 1, tornTail: true });
  await writeFile(log, `${record('one')}\n${record('two')}\n`);
  assert.equal((await store.read('h-damaged-01')).damaged, undefined, 'a clean log reports nothing');
  await writeFile(log, `${record('one')}\n${record('two')}\n{"torn`);
  assert.deepEqual((await store.read('h-damaged-01')).damaged, { lines: 0, tornTail: true }, 'a crash mid-write is its own, milder case');
  await writeFile(log, `${record('one')}\r\n{bad middle\r\n\r\n${record('two')}\r\n{bad tail\r\n\r\n`);
  assert.deepEqual((await store.read('h-damaged-01')).damaged, { lines: 1, tornTail: true }, 'trailing blank lines do not change which unreadable record is last');
});

test('opening a corrupt index repairs it from a current backup without another write', async () => {
  const root = await mkdtemp(join(temporary, 'auto-repair-'));
  const first = new SessionStore(root);
  await first.create(meta('h-repair-one'));
  await first.append('h-repair-one', [{ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'preserved' }] } }]);
  await first.update('h-repair-one', { title: 'Latest title' });
  await first.create(meta('h-repair-two'));
  const index = join(root, 'index.json');
  await writeFile(index, '{broken');
  const notices = [];
  const reopened = new SessionStore(root);
  reopened.onRepair = (notice) => notices.push(notice);
  const rows = await reopened.list();
  assert.deepEqual(rows.map((row) => row.sessionId).sort(), ['h-repair-one', 'h-repair-two']);
  assert.equal(rows.find((row) => row.sessionId === 'h-repair-one').title, 'Latest title');
  assert.equal(JSON.parse(await readFile(index, 'utf8')).length, 2, 'opening repaired the index on disk');
  assert.match(notices.join(' '), /restored from its last good copy/);
  assert.equal((await reopened.read('h-repair-one')).messages[0].content[0].text, 'preserved');
  const again = new SessionStore(root);
  again.onRepair = () => assert.fail('a repaired index should open without another warning');
  assert.equal((await again.list()).length, 2);
});

test('a damaged index is restored from the last good copy, said so, and set aside on open', async () => {
  const root = await mkdtemp(join(temporary, 'restore-'));
  const first = new SessionStore(root);
  await first.create(meta('h-restore-01'));
  await first.create(meta('h-restore-02'));
  await first.update('h-restore-02', { title: 'Second' });
  // Damage the file the way a bad disk or an editor might.
  await writeFile(join(root, 'index.json'), '[{"sessionId":"h-restore-01",');
  const messages = [];
  const second = new SessionStore(root);
  second.onRepair = (message) => messages.push(message);
  const listed = await second.list();
  assert.ok(listed.length >= 1, 'threads are listed from the backup');
  assert.ok(listed.some((row) => row.sessionId === 'h-restore-01'));
  assert.equal(messages.length, 1);
  assert.match(messages[0], /restored from its last good copy/);
  // Opening repairs the file and keeps the unreadable one for inspection.
  const names = (await (await import('node:fs/promises')).readdir(root)).sort();
  assert.ok(names.some((name) => name.startsWith('index.json.corrupt-')), 'the damaged file was set aside, not deleted');
  await second.create(meta('h-restore-03'));
  assert.deepEqual((await new SessionStore(root).list()).map((row) => row.sessionId).sort(), ['h-restore-01', 'h-restore-02', 'h-restore-03']);
});

test('a cached store notices a missing index and two stores can repair it concurrently', async () => {
  const root = await mkdtemp(join(temporary, 'repair-race-'));
  const app = new SessionStore(root);
  await app.create(meta('h-repair-race'));
  const cli = new SessionStore(root);
  assert.equal((await app.list()).length, 1);
  await rm(join(root, 'index.json'));
  const [appRows, cliRows] = await Promise.all([app.list(), cli.list()]);
  assert.equal(appRows.length, 1);
  assert.equal(cliRows.length, 1);
  await cli.create(meta('h-after-repair'));
  assert.deepEqual((await app.list()).map((row) => row.sessionId).sort(), ['h-after-repair', 'h-repair-race']);
});

test('a reader waits for an index writer rather than treating its temporary gap as an empty list', async () => {
  const root = await mkdtemp(join(temporary, 'repair-gap-'));
  const first = new SessionStore(root);
  await first.create(meta('h-repair-gap'));
  const index = join(root, 'index.json');
  const lock = `${index}.lock`;
  await writeFile(lock, String(process.pid));
  await rename(index, `${index}.pending`);
  const second = new SessionStore(root);
  let finished = false;
  const listing = second.list().then((rows) => { finished = true; return rows; });
  await new Promise((resolve) => setTimeout(resolve, 60));
  try { assert.equal(finished, false, 'a live writer is still repairing the index'); }
  finally {
    await rename(`${index}.pending`, index);
    await rm(lock);
  }
  assert.deepEqual((await listing).map((row) => row.sessionId), ['h-repair-gap']);
});

test('a failed index repair keeps the backup and log available for retry', async () => {
  const root = await mkdtemp(join(temporary, 'repair-failed-'));
  const first = new SessionStore(root);
  await first.create(meta('h-repair-failed'));
  await first.append('h-repair-failed', [{ type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'safe' }] } }]);
  const index = join(root, 'index.json');
  await writeFile(index, '{broken');
  const obstacle = `${index}.${process.pid}.tmp`;
  await mkdir(obstacle);
  await assert.rejects(new SessionStore(root).list());
  assert.equal(JSON.parse(await readFile(`${index}.bak`, 'utf8')).length, 1);
  await rm(obstacle, { recursive: true });
  const reopened = new SessionStore(root);
  assert.equal((await reopened.list()).length, 1);
  assert.equal((await reopened.read('h-repair-failed')).messages[0].content[0].text, 'safe');
});

test('an index with no usable backup still stops with an explicit error and changes nothing', async () => {
  const root = await mkdtemp(join(temporary, 'norestore-'));
  const store = new SessionStore(root);
  await store.create(meta('h-nobak-0001'));
  await writeFile(join(root, 'index.json'), 'garbage');
  await writeFile(join(root, 'index.json.bak'), 'also garbage');
  await assert.rejects(new SessionStore(root).list(), /corrupt or invalid[\s\S]*no usable backup/);
  assert.equal(await (await import('node:fs/promises')).readFile(join(root, 'index.json'), 'utf8'), 'garbage');
});

test('a missing index with logs still present is restored from the backup and counts what it cannot list', async () => {
  const root = await mkdtemp(join(temporary, 'missing-'));
  const first = new SessionStore(root);
  await first.create(meta('h-missing-01'));
  await first.update('h-missing-01', { title: 'kept' });
  const staleBackup = await readFile(join(root, 'index.json.bak'));
  await first.create(meta('h-missing-02'));
  const fs = await import('node:fs/promises');
  await fs.writeFile(join(root, 'index.json.bak'), staleBackup);
  await fs.rm(join(root, 'index.json'));
  await fs.writeFile(join(root, 'sessions', 'h-orphan-0001.jsonl'), '');
  const messages = [];
  const second = new SessionStore(root);
  second.onRepair = (message) => messages.push(message);
  assert.ok((await second.list()).length >= 1);
  // A stale backup may still lack the newest thread; its log and the stray log are both named.
  assert.match(messages[0], /index is missing[\s\S]*2 threads made since then are not listed/);
});
