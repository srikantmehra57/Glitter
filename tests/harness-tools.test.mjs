// Harness tests: The built-in tools: files, edits, search, shell and web.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, mkdir, readFile, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  temporary,
  heldShells,
  webExtension,
  htmlToText,
  searchProvider,
  fetchTool,
  isPrivateOrLocalAddress,
  isPrivateOrLocalHost,
  webUrl,
  SessionStore,
  rankSemantic,
  repositoryMap,
  semanticDocument,
  tokenize,
  editProblem,
  confine,
  globRegex,
  runTool,
  scheduleToolCalls,
  encodeSegment,
  writeConfined,
  fitHistory,
  anthropicStub,
  textReply,
  toolReply,
  workspace,
  host,
  settled,
  until,
  seededStore,
  turnContext,
  writeNotebook,
  escapee,
  gone,
  until_,
  legacyHtmlToText,
  plan,
} from './helpers/harness.mjs';

test('paths stay inside the workspace, symlinks included', async () => {
  const root = await workspace();
  const outside = await mkdtemp(join(temporary, 'outside-'));
  await symlink(outside, join(root, 'escape'));
  assert.throws(() => confine(root, '../etc/passwd'), /outside the workspace/);
  assert.throws(() => confine(root, '/etc/passwd'), /outside the workspace/);
  assert.throws(() => confine(root, 'escape/secret.txt'), /outside the workspace/, 'a link out of the root is refused');
  assert.match(confine(root, 'new/dir/file.txt'), /new\/dir\/file\.txt$/, 'not-yet-existing paths inside are fine');
  const write = await runTool(root, 'write_file', { path: 'escape/x.txt', content: 'no' });
  assert.equal(write.isError, true);
  assert.ok(globRegex('**/*.ts').test('src/a/b.ts'));
  assert.ok(globRegex('*.ts').test('src/a/b.ts'), 'a bare name matches at any depth');
  assert.ok(!globRegex('src/*.ts').test('src/a/b.ts'));
});

test('edit_file needs a unique exact match, and read_file numbers lines', async () => {
  const root = await workspace();
  assert.match((await runTool(root, 'read_file', { path: 'hello.txt' })).output, /^\s+2\ttwo$/m);
  assert.equal((await runTool(root, 'edit_file', { path: 'hello.txt', old_string: 'missing', new_string: 'x' })).isError, true);
  await writeFile(join(root, 'dup.txt'), 'a\na\n');
  assert.match((await runTool(root, 'edit_file', { path: 'dup.txt', old_string: 'a', new_string: 'b' })).output, /matches 2 places/);
  assert.equal((await runTool(root, 'edit_file', { path: 'dup.txt', old_string: 'a', new_string: 'b', replace_all: true })).isError, undefined);
  assert.equal(await readFile(join(root, 'dup.txt'), 'utf8'), 'b\nb\n');
  assert.match((await runTool(root, 'grep', { pattern: 'thr' })).output, /hello\.txt:3: three/);
});

// F1.1 / C3 / L6. Editing went through a UTF-8 string, so a Latin-1 file came
// back with U+FFFD in place of every byte it could not represent.
test('a file that is not valid UTF-8 or is binary is refused, never rewritten', async () => {
  const root = await workspace();
  const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a, 0x74, 0x65, 0x61, 0x0a]);
  const binary = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0xff]);
  await writeFile(join(root, 'cafe.txt'), latin1);
  await writeFile(join(root, 'pic.bin'), binary);
  for (const [name, original] of [['cafe.txt', latin1], ['pic.bin', binary]]) {
    const edit = await runTool(root, 'edit_file', { path: name, old_string: 'tea', new_string: 'milk' });
    assert.equal(edit.isError, true, `${name} edit`);
    const many = await runTool(root, 'multi_edit', { path: name, edits: [{ old_string: 'tea', new_string: 'milk' }] });
    assert.equal(many.isError, true, `${name} multi_edit`);
    const write = await runTool(root, 'write_file', { path: name, content: 'replaced' });
    assert.equal(write.isError, true, `${name} write`);
    assert.equal((await runTool(root, 'read_file', { path: name })).isError, true, `${name} read`);
    assert.deepEqual(await readFile(join(root, name)), original, `${name} is byte-for-byte unchanged`);
    assert.equal((await readFile(join(root, name))).includes(Buffer.from([0xef, 0xbf, 0xbd])), false, 'no replacement character was written');
  }
  assert.match((await runTool(root, 'edit_file', { path: 'cafe.txt', old_string: 'tea', new_string: 'milk' })).output, /not valid UTF-8/);
  assert.match((await runTool(root, 'edit_file', { path: 'pic.bin', old_string: 'x', new_string: 'y' })).output, /binary file/);
  assert.match(await editProblem(root, { path: 'cafe.txt', old_string: 'tea', new_string: 'milk' }), /not valid UTF-8/, 'the approval card is not drawn for an edit that cannot run');
  // A new file, and a file that is valid UTF-8 with a byte order mark, still work and keep their bytes.
  await writeFile(join(root, 'bom.txt'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hello\nworld\n')]));
  assert.equal((await runTool(root, 'edit_file', { path: 'bom.txt', old_string: 'world', new_string: 'there' })).isError, undefined);
  assert.deepEqual(await readFile(join(root, 'bom.txt')), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('hello\nthere\n')]), 'the byte order mark survives');
  assert.equal((await runTool(root, 'write_file', { path: 'fresh.txt', content: 'é' })).isError, undefined);
});

test('a file larger than the load cap is refused by read, edit and write with a way forward', async () => {
  const root = await workspace();
  await writeFile(join(root, 'huge.txt'), Buffer.alloc(9 * 1024 * 1024, 0x61));
  for (const result of [
    await runTool(root, 'read_file', { path: 'huge.txt' }),
    await runTool(root, 'edit_file', { path: 'huge.txt', old_string: 'a', new_string: 'b' }),
    await runTool(root, 'write_file', { path: 'huge.txt', content: 'small' }),
  ]) {
    assert.equal(result.isError, true);
    assert.match(result.output, /9\.0 MB, over the 8 MB/);
  }
  assert.equal((await stat(join(root, 'huge.txt'))).size, 9 * 1024 * 1024, 'the file was not touched');
});

test('CRLF files take multi-line edits and keep their line endings; a mismatch says why', async () => {
  const root = await workspace();
  await writeFile(join(root, 'win.txt'), 'one\r\ntwo\r\nthree\r\n');
  const edit = await runTool(root, 'edit_file', { path: 'win.txt', old_string: 'one\ntwo', new_string: 'uno\ndos\ntres' });
  assert.equal(edit.isError, undefined, edit.output);
  assert.equal(await readFile(join(root, 'win.txt'), 'utf8'), 'uno\r\ndos\r\ntres\r\nthree\r\n', 'every new line ending is CRLF');
  const many = await runTool(root, 'multi_edit', { path: 'win.txt', edits: [{ old_string: 'dos\ntres', new_string: 'two' }, { old_string: 'three', new_string: '3' }] });
  assert.equal(many.isError, undefined, many.output);
  assert.equal(await readFile(join(root, 'win.txt'), 'utf8'), 'uno\r\ntwo\r\n3\r\n');
  // A line that already carries its own ending is used as written.
  assert.equal((await runTool(root, 'edit_file', { path: 'win.txt', old_string: 'uno\r\ntwo', new_string: 'a\r\nb' })).isError, undefined);
  assert.equal(await readFile(join(root, 'win.txt'), 'utf8'), 'a\r\nb\r\n3\r\n');
  // A file that mixes endings cannot be matched blindly, so the error says so.
  await writeFile(join(root, 'mixed.txt'), 'one\r\ntwo\nthree\r\n');
  const mixed = await runTool(root, 'edit_file', { path: 'mixed.txt', old_string: 'one\ntwo\nthree', new_string: 'x' });
  assert.equal(mixed.isError, true);
  assert.match(mixed.output, /mixes CRLF and LF/);
  await writeFile(join(root, 'unix.txt'), 'one\ntwo\n');
  assert.match((await runTool(root, 'edit_file', { path: 'unix.txt', old_string: 'one\r\ntwo', new_string: 'x' })).output, /file uses LF line endings but old_string has CRLF/);
});

// F1.3 / H4. `(a+)+$` on one long line takes hours; on the shared thread that froze
// every conversation, and nothing could stop it.
test('a pattern that backtracks is stopped without freezing the process, and Stop cancels a search', async () => {
  const root = await workspace();
  await writeFile(join(root, 'long.txt'), `${'a'.repeat(40)}!\n`);
  let longest = 0;
  let last = Date.now();
  const ticker = setInterval(() => { const now = Date.now(); longest = Math.max(longest, now - last); last = now; }, 20);
  try {
    const started = Date.now();
    const slow = await runTool(root, 'grep', { pattern: '(a+)+$' }, undefined, { searchTimeoutMs: 800 });
    assert.equal(slow.isError, true);
    assert.match(slow.output, /ran longer than 1 s and was stopped/);
    assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 300);
    const stopped = await runTool(root, 'grep', { pattern: '(a+)+$' }, controller.signal);
    assert.match(stopped.output, /search was stopped/);
    assert.ok(Date.now() - started < 8000);
  } finally { clearInterval(ticker); }
  assert.ok(longest < 400, `the event loop stalled for ${longest} ms while a search ran`);
  // Ordinary searches are unaffected.
  await writeFile(join(root, 'found.txt'), 'needle here\nhay\n');
  const found = await runTool(root, 'grep', { pattern: 'needle' });
  assert.match(found.output, /found\.txt:1: needle here/);
});

// L7. Search treated everything but a few folders as source and said nothing about what it skipped.
test('grep and list_files honor .gitignore, name what they left out, and can include it', async () => {
  const root = await workspace();
  await mkdir(join(root, 'src'), { recursive: true });
  await mkdir(join(root, 'out', 'deep'), { recursive: true });
  await mkdir(join(root, 'src', 'gen'), { recursive: true });
  await writeFile(join(root, '.gitignore'), '# build output\nout/\n*.log\n/secret.txt\n!keep.log\n');
  await writeFile(join(root, 'src', '.gitignore'), 'gen/\n');
  await writeFile(join(root, 'src', 'a.ts'), 'needle in source\n');
  await writeFile(join(root, 'out', 'deep', 'b.js'), 'needle in output\n');
  await writeFile(join(root, 'src', 'gen', 'c.ts'), 'needle generated\n');
  await writeFile(join(root, 'debug.log'), 'needle in a log\n');
  await writeFile(join(root, 'keep.log'), 'needle in a kept log\n');
  await writeFile(join(root, 'secret.txt'), 'needle secret\n');
  const searched = await runTool(root, 'grep', { pattern: 'needle' });
  assert.match(searched.output, /src\/a\.ts:1/);
  assert.match(searched.output, /keep\.log:1/, 'a negated pattern puts a file back');
  assert.doesNotMatch(searched.output, /^(out\/deep\/b\.js|src\/gen\/c\.ts|debug\.log|secret\.txt):\d+:/m);
  assert.match(searched.output, /4 paths excluded by \.gitignore were left out \(.*out\/.*\)\. Pass include_ignored: true/);
  const everything = await runTool(root, 'grep', { pattern: 'needle', include_ignored: true });
  assert.match(everything.output, /out\/deep\/b\.js:1/);
  assert.match(everything.output, /src\/gen\/c\.ts:1/);
  assert.doesNotMatch(everything.output, /excluded by \.gitignore/);
  const listed = await runTool(root, 'list_files', {});
  assert.doesNotMatch(listed.output, /^(out\/deep\/b\.js|debug\.log|src\/gen\/c\.ts)$/m);
  assert.match(listed.output, /excluded by \.gitignore/);
  assert.match((await runTool(root, 'list_files', { include_ignored: true })).output, /out\/deep\/b\.js/);
  // A search that starts in a subfolder still obeys the root's rules.
  await writeFile(join(root, 'src', 'x.log'), 'needle sub log\n');
  assert.doesNotMatch((await runTool(root, 'grep', { pattern: 'needle', path: 'src' })).output, /^src\/(x\.log|gen\/c\.ts):\d+:/m);
});

// D4.8. Semantic search ranks by meaning over the same walk grep uses: ignored
// and binary files never enter the index, the wording need not match the code,
// and a denied read stays denied.
test('D4.8: codebase_search ranks by meaning, honors .gitignore, and names what it left out', async () => {
  const root = await workspace();
  await mkdir(join(root, 'src'), { recursive: true });
  await mkdir(join(root, 'out'), { recursive: true });
  await writeFile(join(root, '.gitignore'), 'out/\n*.log\n');
  await writeFile(join(root, 'src', 'connection.ts'), 'export function retryConnection(attempts) {\n  return reconnectWithBackoff(attempts);\n}\n');
  await writeFile(join(root, 'src', 'billing.ts'), 'export function chargeCard(total) {\n  return invoiceCustomer(total);\n}\n// a failed payment is retried by the billing job\n');
  await writeFile(join(root, 'src', 'notes.md'), '# Release notes\n\nNothing here is about networking at all.\n');
  await writeFile(join(root, 'out', 'generated.ts'), 'retryConnection reconnectWithBackoff generated output\n');
  await writeFile(join(root, 'debug.log'), 'retryConnection reconnectWithBackoff log output\n');
  const ranked = await runTool(root, 'codebase_search', { query: 'retry a failed connection with backoff' });
  assert.match(ranked.output, /files? ranked for "retry a failed connection with backoff"/);
  assert.match(ranked.output, /^src\/connection\.ts \(0\.\d+\)$/m);
  assert.ok(ranked.output.indexOf('src/connection.ts') < ranked.output.indexOf('src/billing.ts'), 'the connection file outranks billing');
  assert.match(ranked.output, /2: return reconnectWithBackoff\(attempts\);/);
  assert.match(ranked.output, /Directories: src/);
  assert.doesNotMatch(ranked.output, /out\/generated\.ts \(\d|debug\.log \(\d/);
  assert.match(ranked.output, /2 paths excluded by \.gitignore were left out/);
  assert.match(ranked.output, /files scanned/);
  const everything = await runTool(root, 'codebase_search', { query: 'retry a failed connection with backoff', include_ignored: true });
  assert.match(everything.output, /out\/generated\.ts/);
  assert.doesNotMatch(everything.output, /excluded by \.gitignore/);
  // Exact patterns still belong to grep; semantic search says so when nothing ranks.
  const none = await runTool(root, 'codebase_search', { query: 'zzqqxxyy nonexistentterm' });
  assert.match(none.output, /No files match .* semantically\. Try different words, or use grep/);
  // The user's Read(…) denials apply: a denied file is not ranked, whatever it contains.
  const denied = await runTool(root, 'codebase_search', { query: 'retry connection backoff' }, undefined, { readDenied: (path) => path === 'src/connection.ts' });
  assert.doesNotMatch(denied.output, /src\/connection\.ts \(0\./);
});

test('D4.8: codebase_search is bounded and cancellable, and its ranking splits identifiers', async () => {
  const root = await workspace();
  await writeFile(join(root, 'a.ts'), 'export const retryConnectionLimit = 5;\n');
  await mkdir(join(root, 'many'), { recursive: true });
  for (let index = 0; index < 40; index += 1) await writeFile(join(root, 'many', `f${index}.ts`), `export const filler${index} = ${index};\n// connection retry backoff filler\n`);
  const controller = new AbortController();
  controller.abort();
  const stopped = await runTool(root, 'codebase_search', { query: 'connection retry backoff' }, controller.signal);
  assert.match(stopped.output, /search was stopped/);
  // The query terms appear only as camelCase parts; splitting finds them.
  const ranked = await runTool(root, 'codebase_search', { query: 'connection retry backoff' });
  assert.match(ranked.output, /many\/f0\.ts \(0\.\d+\)/);
  assert.ok(tokenize('retryConnection_limit').includes('retry'));
  assert.ok(tokenize('retryConnection_limit').includes('connection'));
  assert.deepEqual(tokenize('the charge for a card'), ['charge', 'card']);
  const docs = [
    semanticDocument('src/offline.ts', 'export function reconnectLater() {}\n'),
    semanticDocument('src/other.ts', 'export function chargeCard() {}\n'),
  ];
  const hits = rankSemantic(docs, 'reconnect later offline', 5);
  assert.equal(hits[0].path, 'src/offline.ts');
  assert.match(repositoryMap(hits, 'reconnect later offline'), /src\/offline\.ts \(0\.\d+\)/);
  assert.deepEqual(rankSemantic(docs, 'zzqqxxyy', 5), []);
  const limited = await runTool(root, 'codebase_search', { query: 'connection retry backoff', pattern: '**/f1*.ts' });
  assert.match(limited.output, /many\/f1\d\.ts/);
  assert.doesNotMatch(limited.output, /many\/f2\d\.ts/);
});

test('grep says which files it could not search, and a hostile .gitignore cannot stall it', async () => {
  const root = await workspace();
  await writeFile(join(root, 'big.txt'), Buffer.alloc(1.5 * 1024 * 1024, 0x61));
  await writeFile(join(root, 'blob.bin'), Buffer.from([0x00, 0x01, 0x02, 0x6e, 0x65, 0x65, 0x64, 0x6c, 0x65]));
  await writeFile(join(root, 'ok.txt'), 'needle\n');
  const result = await runTool(root, 'grep', { pattern: 'needle' });
  assert.match(result.output, /ok\.txt:1: needle/);
  assert.match(result.output, /1 file over 1 MB was not searched/);
  assert.match(result.output, /1 binary file skipped/);
  // Patterns built to backtrack, and a very long line of spaces, are dropped or read in linear time.
  await writeFile(join(root, '.gitignore'), `${'*a'.repeat(40)}b\n${' '.repeat(200_000)}x\nignored.txt\n`);
  await writeFile(join(root, 'ignored.txt'), 'needle ignored\n');
  await writeFile(join(root, `${'a'.repeat(200)}.txt`), 'needle long name\n');
  const started = Date.now();
  const hostile = await runTool(root, 'grep', { pattern: 'needle' });
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
  assert.doesNotMatch(hostile.output, /ignored\.txt:1/);
  assert.match(hostile.output, /long name/);
});

test('malformed write and edit arguments are refused without changing the file', async () => {
  const root = await workspace();
  const missingContent = await runTool(root, 'write_file', { path: 'hello.txt' });
  assert.equal(missingContent.isError, true);
  assert.match(missingContent.output, /content is required/);
  assert.equal(await readFile(join(root, 'hello.txt'), 'utf8'), 'one\ntwo\nthree\n');
  const wrongContent = await runTool(root, 'write_file', { path: 'hello.txt', content: null });
  assert.equal(wrongContent.isError, true);
  assert.equal(await readFile(join(root, 'hello.txt'), 'utf8'), 'one\ntwo\nthree\n');
  const missingReplacement = await runTool(root, 'edit_file', { path: 'hello.txt', old_string: 'one' });
  assert.equal(missingReplacement.isError, true);
  assert.match(missingReplacement.output, /new_string/);
  assert.equal(await readFile(join(root, 'hello.txt'), 'utf8'), 'one\ntwo\nthree\n');
  const wrongReplacement = await runTool(root, 'edit_file', { path: 'hello.txt', old_string: 'one', new_string: false });
  assert.equal(wrongReplacement.isError, true);
  assert.equal(await readFile(join(root, 'hello.txt'), 'utf8'), 'one\ntwo\nthree\n');
});

test('native checkpoint waits before a mutating tool and does not hold pure reads', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('r1', 'read_file', { path: 'hello.txt' }),
    () => toolReply('w1', 'write_file', { path: 'new.txt', content: 'written' }),
    () => textReply('done'),
  ]);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const barriers = [];
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), {
    snapshotBarrier: async (sessionId, turnId, itemId) => { barriers.push({ sessionId, turnId, itemId }); await gate; },
  });
  const { sessionId } = await instance.startSession({ workspaceRoot: root, approvalMode: 'guarded' });
  await instance.sendTurn({ sessionId, text: 'Read and write' });
  for (let n = 0; n < 400 && !barriers.length; n += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(calls.length, 2, 'the read completes without a barrier');
  assert.equal(barriers.length, 1);
  assert.equal(barriers[0].sessionId, sessionId);
  assert.ok(barriers[0].turnId);
  assert.match(barriers[0].itemId, /:tool:w1$/, "the tool's transcript item is checkpointed");
  await assert.rejects(stat(join(root, 'new.txt')), { code: 'ENOENT' });
  release();
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(await readFile(join(root, 'new.txt'), 'utf8'), 'written');
});

test('a spilled tool output keeps its artifact path at every trim rung', async () => {
  const root = await workspace();
  const spilled = await runTool(root, 'bash', { command: 'seq 1 20000' }, undefined, { canRead: true });
  assert.match(spilled.output, /\[Tool output externalized/, 'the large result is externalized');
  const artifact = /^Artifact: (.+)$/m.exec(spilled.output)?.[1];
  assert.ok(artifact, 'the receipt names the saved artifact');
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'count' }] },
    { role: 'assistant', text: '', toolCalls: [{ id: 'seq', name: 'bash', input: { command: 'seq 1 20000' } }] },
    { role: 'tool', results: [{ id: 'seq', name: 'bash', output: spilled.output }] },
  ];
  const fitted = fitHistory({ messages, budget: 1 });
  const shortened = fitted.messages[2].results[0].output;
  assert.match(shortened, /saved in a pageable artifact/, 'the receipt compresses under pressure');
  assert.ok(shortened.includes(artifact), 'the artifact reference survives the lowest rung');
  assert.match(shortened, /read it with read_file/i, 'the model is told how to recover the full output');
  assert.doesNotMatch(shortened, /First line: \[Tool output externalized/, 'the receipt is not reduced to a useless first line');
  assert.equal(messages[2].results[0].output, spilled.output, 'the canonical history is untouched');
});

test('older re-derivable results give up bytes before newer command evidence', () => {
  const command = 'x'.repeat(12_000);
  const page = 'y'.repeat(12_000);
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'work' }] },
    { role: 'assistant', text: '', toolCalls: [{ id: 'cmd', name: 'bash', input: { command: 'make test' } }] },
    { role: 'tool', results: [{ id: 'cmd', name: 'bash', output: command }] },
    { role: 'assistant', text: '', toolCalls: [{ id: 'read', name: 'read_file', input: { path: 'src/a.ts', offset: 101, limit: 200 } }] },
    { role: 'tool', results: [{ id: 'read', name: 'read_file', output: page }] },
    ...Array.from({ length: 10 }, (_, index) => ({ role: 'user', content: [{ type: 'text', text: `keep ${index}` }] })),
  ];
  const fitted = fitHistory({ messages, budget: 4_500 });
  assert.match(fitted.messages[4].results[0].output, /chars elided/, 'the re-derivable read is shortened first');
  assert.match(fitted.messages[4].results[0].output, /re-read src\/a\.ts with read_file \(offset 101, limit 200\)/, 'the shortened read names its recovery');
  assert.equal(fitted.messages[2].results[0].output, command, 'command output is evidence and stays verbatim while a page can be re-read');
  assert.ok(fitted.tokens <= 4_500, `fits (${fitted.tokens})`);
  assert.equal(messages[4].results[0].output, page, 'the canonical history is untouched');
});

test('a finished turn records an open checkpoint and then a completed one', async () => {
  const root = await workspace();
  const dir = await seededStore();
  const store = new SessionStore(dir);
  const { fetchImpl } = anthropicStub([() => textReply('Done.')]);
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, approvalMode: 'allowAll' });
  await instance.sendTurn({ sessionId, text: 'hi' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const { checkpoint } = await store.read(sessionId);
  assert.equal(checkpoint.turn.state, 'completed');
  const raw = await readFile(join(dir, 'sessions', `${sessionId}.jsonl`), 'utf8');
  assert.match(raw, /"kind":"turn","turnId":"[^"]+","state":"open"/);
});

test('a read tool records a safe replay; an edit records none', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { fetchImpl } = anthropicStub([
    () => toolReply('tu_r', 'read_file', { path: 'hello.txt' }),
    () => toolReply('tu_e', 'edit_file', { path: 'hello.txt', old_string: 'one', new_string: 'ONE' }),
    () => textReply('Done.'),
  ]);
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, approvalMode: 'allowAll' });
  await instance.sendTurn({ sessionId, text: 'Read then edit' });
  await until(events, ({ event }) => event === 'turnCompleted');
  const { messages } = await store.read(sessionId);
  const calls = messages.flatMap((message) => (message.role === 'assistant' ? (message.toolCalls ?? []) : []));
  const read = calls.find((call) => call.id === 'tu_r');
  const edit = calls.find((call) => call.id === 'tu_e');
  assert.equal(read.started, true);
  assert.equal(read.replaySafe, true);
  assert.equal(edit.started, true);
  assert.equal(edit.replaySafe, undefined);
});

test('a write_file result carries the diff metadata', async () => {
  const root = await workspace();
  const wrote = await runTool(root, 'write_file', { path: 'hello.txt', content: 'new\n' });
  assert.equal(wrote.value.kind, 'diff');
  assert.equal(wrote.value.oldText, 'one\ntwo\nthree\n');
  assert.equal(wrote.value.newText, 'new\n');
  assert.equal(wrote.presentation.oldText, 'one\ntwo\nthree\n');
  assert.equal(wrote.presentation.newText, 'new\n');
  assert.match(wrote.output, /Overwrote hello\.txt/);
  const created = await runTool(root, 'write_file', { path: 'fresh.txt', content: 'hi\n' });
  assert.equal(created.value.created, true);
  assert.equal(created.value.oldText, '');
  assert.equal(await readFile(join(root, 'hello.txt'), 'utf8'), 'new\n');
});

test('a truncated grep result carries next_offset and re-issuing it returns the next slice', async () => {
  const root = await workspace();
  await writeFile(join(root, 'hits.txt'), Array.from({ length: 250 }, (_, index) => `hit ${index}`).join('\n'));
  const first = await runTool(root, 'grep', { pattern: '^hit', path: 'hits.txt' });
  assert.equal(first.continuation.offsetUnit, 'match');
  assert.equal(first.continuation.nextOffset, 200);
  assert.match(first.output, /: hit 0$/m);
  assert.match(first.output, /: hit 199$/m);
  assert.doesNotMatch(first.output, /: hit 200$/m);
  const second = await runTool(root, 'grep', { pattern: '^hit', path: 'hits.txt', next_offset: first.continuation.nextOffset });
  assert.match(second.output, /: hit 200$/m);
  assert.match(second.output, /: hit 249$/m);
  assert.doesNotMatch(second.output, /: hit 199$/m);
  assert.equal(second.continuation, undefined);
});

test('two identical grep calls trigger the repeat warning', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('g1', 'grep', { pattern: 'two', path: 'hello.txt' }),
    () => toolReply('g2', 'grep', { path: 'hello.txt', pattern: 'two' }),
    () => textReply('done'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'find two' });
  const done = await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  assert.doesNotMatch(JSON.stringify(calls[1].body.messages), /harness-repeat/);
  assert.match(JSON.stringify(calls[2].body.messages), /harness-repeat/);
  assert.match(JSON.stringify(calls[2].body.messages), /not the user/);
});

test('two independent reads run concurrently and their results reach the model in order', async () => {
  const root = await workspace();
  await writeFile(join(root, 'a.txt'), 'alpha\n');
  await writeFile(join(root, 'b.txt'), 'beta\n');
  let started = 0;
  let overlapped = false;
  let release = () => {};
  const both = new Promise((resolve) => { release = resolve; });
  const timer = setTimeout(release, 2500);
  const { calls, fetchImpl } = anthropicStub([
    () => [
      { type: 'message_start', message: { usage: { input_tokens: 10 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'r1', name: 'read_file' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"path":"a.txt"}' } },
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'r2', name: 'read_file' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":"b.txt"}' } },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 4 } },
    ],
    () => textReply('both'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), {
    beforeTool: async (name) => {
      if (name !== 'read_file') return;
      started += 1;
      if (started >= 2) { overlapped = true; release(); }
      else await both;
    },
  });
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'read both' });
  const done = await until(events, ({ event }) => event === 'turnCompleted', 6000);
  clearTimeout(timer);
  assert.equal(done.payload.outcome.params.terminal, 'completed');
  assert.equal(overlapped, true, 'the second read started before the first finished');
  const results = calls[1].body.messages.at(-1).content;
  assert.equal(results[0].tool_use_id, 'r1');
  assert.match(results[0].content, /alpha/);
  assert.equal(results[1].tool_use_id, 'r2');
  assert.match(results[1].content, /beta/);
  const order = [];
  const scheduled = await scheduleToolCalls({
    safe: [true, true, false],
    onAborted: (index) => `abort-${index}`,
    run: async (index) => {
      order.push(`start${index}`);
      await new Promise((resolve) => setTimeout(resolve, index === 0 ? 40 : 5));
      order.push(`end${index}`);
      return index;
    },
  });
  assert.deepEqual(scheduled, [0, 1, 2]);
  assert.ok(order.indexOf('start1') < order.indexOf('end0'), 'concurrent calls overlap');
  assert.ok(order.indexOf('end0') < order.indexOf('start2') && order.indexOf('end1') < order.indexOf('start2'), 'an exclusive call waits until the pool is idle');
});

test('oversized output is saved, keeps its paging hint, and the receipt is not the evidence', async () => {
  const root = await workspace();
  const long = 'n'.repeat(72);
  await mkdir(join(root, 'many'));
  for (let index = 0; index < 520; index += 1) await writeFile(join(root, 'many', `${long}-${String(index).padStart(3, '0')}.txt`), '');
  const result = await runTool(root, 'list_files', { path: 'many' }, undefined, { canRead: true });
  assert.match(result.output, /Tool output externalized/);
  assert.match(result.output, /Tool: list_files/);
  assert.match(result.output, /Do not treat this receipt as evidence/);
  assert.match(result.output, /read_file\(path, offset, limit\)/);
  assert.match(result.output, /re-run list_files with next_offset 500/, 'the next slice is still named after the receipt');
  assert.equal(result.continuation.nextOffset, 500);
  assert.equal(result.presentation.truncated, true);
  assert.match(result.presentation.artifactPath, /^\.glitter\/tool-output\//);
  assert.equal(result.presentation.artifactPath.includes('..'), false);
  const info = await stat(join(root, result.presentation.artifactPath));
  assert.equal(info.mode & 0o777, 0o600);
  const dir = await stat(join(root, '.glitter/tool-output'));
  assert.equal(dir.mode & 0o777, 0o700);
  assert.equal(await readFile(join(root, '.glitter/tool-output/.gitignore'), 'utf8'), '*\n', 'saved output stays out of git status and the review');
  const recovered = await runTool(root, 'read_file', { path: result.presentation.artifactPath, limit: 2 }, undefined, { canRead: true });
  assert.match(recovered.output, /many\/n{72}-000\.txt/);
  assert.doesNotMatch(recovered.output, /Tool output externalized/);
  const rest = await runTool(root, 'list_files', { path: 'many', next_offset: 500 }, undefined, { canRead: true });
  assert.equal(rest.value.files.length, 20);
  assert.equal(rest.continuation, undefined);
  assert.equal(encodeSegment('../etc/passwd').includes('/'), false);
  const kept = await runTool(root, 'list_files', { path: 'many' });
  assert.doesNotMatch(kept.output, /Tool output externalized/, 'without a read tool the result stays inline');
});

test('read_file cuts a line longer than its budget instead of saving it again', async () => {
  const root = await workspace();
  await writeFile(join(root, 'wide.txt'), `${'z'.repeat(40_000)}\nafter\n`);
  const result = await runTool(root, 'read_file', { path: 'wide.txt' }, undefined, { canRead: true });
  assert.doesNotMatch(result.output, /Tool output externalized/);
  assert.equal(result.presentation.artifactPath, undefined);
  assert.match(result.output, /z{20}/);
  assert.match(result.output, /line 1 cut: 40000 characters in all/);
  assert.ok(result.output.length < 30_000);
  assert.equal(result.continuation.nextOffset, 2, 'paging goes on from the next line');
  const next = await runTool(root, 'read_file', { path: 'wide.txt', offset: result.continuation.nextOffset }, undefined, { canRead: true });
  assert.match(next.output, /^\s+2\tafter$/m);
});

test('D4.21: notebook edits one cell and leaves every other cell, output and metadata unchanged', async () => {
  const root = await workspace();
  const path = await writeNotebook(root);
  const before = JSON.parse(await readFile(path, 'utf8'));

  const replaced = await runTool(root, 'notebook', { path: 'analysis.ipynb', operation: 'replace', index: 1, source: 'x = 2\nprint(x)\n' });
  assert.equal(replaced.isError, undefined, replaced.error);
  assert.equal(replaced.value.kind, 'notebook');
  let after = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(after.cells.length, 3);
  assert.deepEqual(after.cells[0], before.cells[0], 'the markdown cell before it is untouched');
  assert.deepEqual(after.cells[2], before.cells[2], 'the code cell after it is untouched');
  assert.deepEqual(after.metadata, before.metadata, 'notebook metadata is untouched');
  assert.equal(after.nbformat, before.nbformat);
  assert.equal(after.nbformat_minor, before.nbformat_minor);
  assert.equal(after.cells[1].source.join(''), 'x = 2\nprint(x)\n', 'only the target cell source changed');
  assert.deepEqual(after.cells[1].outputs, before.cells[1].outputs, 'the replaced cell keeps its outputs');
  assert.equal(after.cells[1].execution_count, before.cells[1].execution_count);

  const inserted = await runTool(root, 'notebook', { path: 'analysis.ipynb', operation: 'insert', index: 1, cell_type: 'markdown', source: '# Middle\n' });
  assert.equal(inserted.isError, undefined, inserted.error);
  after = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(after.cells.length, 4);
  assert.equal(after.cells[1].cell_type, 'markdown');
  assert.equal(after.cells[1].source.join(''), '# Middle\n');
  assert.deepEqual(after.cells[2].source, ['x = 2\n', 'print(x)\n'], 'the shifted cell keeps its new source');

  const appended = await runTool(root, 'notebook', { path: 'analysis.ipynb', operation: 'insert', source: 'y = 3' });
  assert.equal(appended.isError, undefined, appended.error);
  after = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(after.cells.length, 5);
  assert.deepEqual(after.cells[4].outputs, [], 'an appended code cell starts with no outputs');
  assert.equal(after.cells[4].execution_count, null);

  const deleted = await runTool(root, 'notebook', { path: 'analysis.ipynb', operation: 'delete', index: 0 });
  assert.equal(deleted.isError, undefined, deleted.error);
  after = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(after.cells.length, 4);
  assert.equal(after.cells[0].cell_type, 'markdown', 'deleting cell 0 shifts the rest up');
  assert.equal(after.cells[1].id, 'setup', 'the replaced cell keeps its id and source after the shift');
  assert.equal(after.cells[1].source.join(''), 'x = 2\nprint(x)\n');
});

test('D4.21: notebook read summarizes cells and outputs without touching the file', async () => {
  const root = await workspace();
  const path = await writeNotebook(root);
  const before = await readFile(path, 'utf8');
  const read = await runTool(root, 'notebook', { path: 'analysis.ipynb', operation: 'read' });
  assert.equal(read.isError, undefined, read.error);
  assert.match(read.output, /3 cells/);
  assert.match(read.output, /\[cell 0 · markdown\]/);
  assert.match(read.output, /# Title/);
  assert.match(read.output, /\[cell 1 · code\]/);
  assert.match(read.output, /print\(x\)/);
  assert.match(read.output, /outputs: stream: hello/);
  assert.match(read.output, /outputs: execute_result: 42/);
  assert.equal(await readFile(path, 'utf8'), before, 'a read never rewrites the notebook');
  const paged = await runTool(root, 'notebook', { path: 'analysis.ipynb', operation: 'read', offset: 2, limit: 1 });
  assert.match(paged.output, /showing 2\.\.2/);
});

test('D4.21: notebook refuses non-notebooks, bad indexes and oversized cells, leaving files untouched', async () => {
  const root = await workspace();
  await writeFile(join(root, 'plain.ipynb'), '{"not":"a notebook"}\n', 'utf8');
  const notNotebook = await runTool(root, 'notebook', { path: 'plain.ipynb', operation: 'read' });
  assert.equal(notNotebook.isError, true);
  assert.match(notNotebook.output, /no cells list/);

  const path = await writeNotebook(root);
  const before = await readFile(path, 'utf8');
  const badIndex = await runTool(root, 'notebook', { path: 'analysis.ipynb', operation: 'replace', index: 9, source: 'x' });
  assert.equal(badIndex.isError, true);
  assert.match(badIndex.output, /out of range/);
  const missingSource = await runTool(root, 'notebook', { path: 'analysis.ipynb', operation: 'insert', index: 0 });
  assert.equal(missingSource.isError, true);
  assert.match(missingSource.output, /needs a source string/);
  const badType = await runTool(root, 'notebook', { path: 'analysis.ipynb', operation: 'insert', cell_type: 'weird', source: 'x' });
  assert.equal(badType.isError, true);
  assert.match(badType.output, /cell_type must be/);
  assert.equal(await readFile(path, 'utf8'), before, 'refused edits leave the notebook byte-identical');
});

test('multi_edit applies every edit in order or none of them', async () => {
  const root = await workspace();
  const done = await runTool(root, 'multi_edit', { path: 'hello.txt', edits: [{ old_string: 'one', new_string: 'uno' }, { old_string: 'uno\ntwo', new_string: 'uno\ndos' }] });
  assert.equal(done.isError, undefined);
  assert.equal(await readFile(join(root, 'hello.txt'), 'utf8'), 'uno\ndos\nthree\n', 'each edit sees the one before it');
  assert.equal(done.value.replacements, 2);
  const failed = await runTool(root, 'multi_edit', { path: 'hello.txt', edits: [{ old_string: 'three', new_string: '3' }, { old_string: 'missing', new_string: 'x' }] });
  assert.equal(failed.isError, true);
  assert.match(failed.output, /Edit 2 of 2/);
  assert.equal(await readFile(join(root, 'hello.txt'), 'utf8'), 'uno\ndos\nthree\n', 'a failed edit leaves the file untouched');
});

test('a background shell keeps running, reports new output, and stops with kill_shell', async () => {
  const root = await workspace();
  const options = { sessionId: `bg-${Date.now()}` };
  const started = await runTool(root, 'bash', { command: 'echo ready; sleep 30', run_in_background: true }, undefined, options);
  assert.match(started.output, /Started shell (bg-\d+)/);
  const id = /Started shell (bg-\d+)/.exec(started.output)[1];
  let read;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    read = await runTool(root, 'bash_output', { shell_id: id }, undefined, options);
    if (/ready/.test(read.output)) break;
    await new Promise((done) => setTimeout(done, 50));
  }
  assert.match(read.output, /ready/);
  assert.match(read.output, /is running/);
  const again = await runTool(root, 'bash_output', { shell_id: id }, undefined, options);
  assert.match(again.output, /no new output/, 'a read returns only what is new');
  const other = await runTool(root, 'bash_output', { shell_id: id }, undefined, { sessionId: 'another-thread' });
  assert.equal(other.isError, true, 'another thread cannot read it');
  const stopped = await runTool(root, 'kill_shell', { shell_id: id }, undefined, options);
  assert.match(stopped.output, /Stopped shell/);
  assert.equal((await runTool(root, 'bash_output', { shell_id: id }, undefined, options)).isError, true, 'a stopped shell is gone');
});

test('D3.6: a thread shell keeps its directory and toolchain environment between calls', async () => {
  const root = await workspace();
  await mkdir(join(root, 'sub'), { recursive: true });
  const state = {};
  const first = await runTool(root, 'bash', { command: 'cd sub && export PYTHONPATH=/opt/py && export SECRET=hidden' }, undefined, { shellState: state });
  assert.equal(first.exitCode, 0);
  assert.equal(state.cwd, await realpath(join(root, 'sub')));
  const second = await runTool(root, 'bash', { command: 'pwd; printf "[%s]" "$PYTHONPATH"; printf "[%s]" "${SECRET-unset}"' }, undefined, { shellState: state });
  assert.match(second.output, /\/sub/);
  assert.match(second.output, /\[\/opt\/py\]/);
  assert.match(second.output, /\[unset\]/, 'a non-allowlisted value never persists');
  const outside = await mkdtemp(join(temporary, 'outside-'));
  const escaped = await runTool(root, 'bash', { command: `cd ${outside}` }, undefined, { shellState: state });
  assert.equal(escaped.exitCode, 0);
  assert.equal(state.cwd, await realpath(join(root, 'sub')), 'a directory outside the workspace is not stored');
  await runTool(root, 'bash', { command: 'unset PYTHONPATH' }, undefined, { shellState: state });
  const third = await runTool(root, 'bash', { command: 'printf "[%s]" "${PYTHONPATH-unset}"' }, undefined, { shellState: state });
  assert.match(third.output, /\[unset\]/, 'unsetting a toolchain variable drops it');
});

test('D3.6: the agent shell keeps its directory across tool calls in a thread', async () => {
  const root = await workspace();
  await mkdir(join(root, 'sub'), { recursive: true });
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('b1', 'bash', { command: 'cd sub' }),
    () => toolReply('b2', 'bash', { command: 'pwd' }),
    () => textReply('done'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root, modelId: 'anthropic/claude-sonnet-9', approvalMode: 'allowAll' });
  await instance.sendTurn({ sessionId, text: 'go' });
  const completed = await settled(events, 1);
  assert.equal(completed[0].payload.outcome.params.terminal, 'completed');
  const shells = events.filter(({ event, payload }) => event === 'item' && payload.item?.tool === 'bash' && payload.item.status === 'completed').map(({ payload }) => payload.item);
  assert.equal(shells.length, 2);
  assert.match(JSON.stringify(shells[1]), /\/sub/, 'the second call starts where the first one finished');
  assert.equal(calls.length, 3, 'both tool rounds and the final reply ran');
});

// F1.2 / H3. The call waited for every pipe to close, so `sleep 6 &` held it
// for six seconds, and a process in its own session held it past any timeout.
test('a command is over when its shell exits, not when a background child lets go of the pipe', async () => {
  const root = await workspace();
  const started = Date.now();
  const result = await runTool(root, 'bash', { command: 'sleep 6 & echo started' });
  assert.ok(Date.now() - started < 2500, `took ${Date.now() - started} ms`);
  assert.equal(result.isError, undefined, result.output);
  assert.match(result.output, /started/);
  const output = await runTool(root, 'bash', { command: 'printf "late output"; (sleep 1 && echo too-late) &' });
  assert.match(output.output, /late output/, 'what the shell printed before exiting is kept');
});

test('a timeout ends the call at once and takes along a child that left the process group', async () => {
  const root = await workspace();
  const pidFile = join(root, 'escapee.pid');
  const started = Date.now();
  const result = await runTool(root, 'bash', { command: escapee(pidFile), timeout_ms: 1000 });
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
  assert.match(result.output, /stopped after 1s/);
  const pid = Number(await readFile(pidFile, 'utf8'));
  assert.ok(await until_(() => gone(pid)), 'the child in its own session was stopped too');
});

test('Stop ends the call within a fixed time even when a child holds the pipe', async () => {
  const root = await workspace();
  const pidFile = join(root, 'escapee.pid');
  const controller = new AbortController();
  const running = runTool(root, 'bash', { command: escapee(pidFile) }, controller.signal);
  try {
    let pid = 0;
    for (let waited = 0; waited < 10_000 && !pid; waited += 50) {
      pid = Number(await readFile(pidFile, 'utf8').catch(() => ''));
      if (!pid) await new Promise((done) => setTimeout(done, 50));
    }
    assert.ok(pid > 0, 'the detached child started before Stop');
    const started = Date.now();
    controller.abort();
    const result = await running;
    assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
    assert.match(result.output, /stopped by the user/);
    assert.ok(await until_(() => gone(pid)));
  } finally {
    controller.abort();
    await running.catch(() => {});
  }
});

// M23. Exited shells were kept for the life of the process.
test('exited background shells are dropped, oldest first, once a session has many', async () => {
  const root = await workspace();
  const options = { sessionId: `many-${Date.now()}` };
  const before = heldShells();
  for (let index = 0; index < 14; index += 1) {
    const started = await runTool(root, 'bash', { command: 'true', run_in_background: true }, undefined, options);
    const id = /Started shell (bg-\d+)/.exec(started.output)[1];
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (/exited|exit code/i.test((await runTool(root, 'bash_output', { shell_id: id }, undefined, options)).output)) break;
      await new Promise((done) => setTimeout(done, 20));
    }
  }
  assert.ok(heldShells() - before <= 9, `${heldShells() - before} shells are still held`);
});

test('web_fetch converts HTML, pages long text and reports a cross-origin redirect instead of following it', async () => {
  const pages = {
    'https://docs.example/guide': () => new Response('<html><head><title>Guide &amp; notes</title><script>steal()</script></head><body><h2>Install</h2><p>Run <code>npm i</code>.</p><ul><li>One</li><li><a href="/two">Two</a></li></ul></body></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } }),
    'https://docs.example/moved': () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/page' } }),
    'https://docs.example/long': () => new Response('x'.repeat(25_000), { headers: { 'content-type': 'text/plain' } }),
  };
  const fetchImpl = async (url) => pages[String(url)]();
  const web = webExtension({ credentials: () => ({}), fetchImpl: () => fetchImpl });
  const fetchTool = web.tools.find((tool) => tool.schema?.name === 'web_fetch');
  const guide = await fetchTool.run('/w', { url: 'https://docs.example/guide' });
  assert.match(guide.value.text, /# Guide & notes/);
  assert.match(guide.value.text, /## Install/);
  assert.match(guide.value.text, /- \[Two\]\(https:\/\/docs\.example\/two\)/);
  assert.doesNotMatch(guide.value.text, /steal/, 'scripts are dropped');
  assert.match(guide.value.text, /untrusted evidence/);
  const moved = await fetchTool.run('/w', { url: 'https://docs.example/moved' });
  assert.match(moved.value.text, /redirects to another site: https:\/\/elsewhere\.example\/page/);
  const long = await fetchTool.run('/w', { url: 'https://docs.example/long' });
  assert.match(long.value.text, /offset: 20000/);
  assert.deepEqual(fetchTool.subject('/w', { url: 'https://docs.example/guide#top' }), { kind: 'web', origin: 'https://docs.example' });
  assert.throws(() => fetchTool.subject('/w', { url: 'file:///etc/passwd' }), /Only http and https/);
  assert.match(htmlToText('<p>a&nbsp;&#x41;</p>'), /a A/);
});

test('htmlToText reads well-formed pages as the earlier version did', () => {
  const pages = [
    '<html><head><title>My &amp; page</title><style>p{color:red}</style></head><body><h1>Hello <em>there</em></h1><p>One <b>two</b> three.</p><ul><li>a</li><li>b</li></ul></body></html>',
    '<script>var x = "<b>";</script><p>kept</p><!-- gone --><noscript>no</noscript><svg><path d="M0"/></svg><p>after</p>',
    '<pre><code>let a = 1;\nlet b = <i>2</i>;</code></pre><p>Use <code>npm test</code> now.</p>',
    '<p>See <a href="/docs/start">the guide</a>, <a href="https://x.example/a?b=1&amp;c=2">x</a>, <a href="mailto:me@x.example">mail</a>, <a href="#top">top</a> and <a href="/e"></a>.</p>',
    '<table><tr><th>Name</th><th>Qty</th></tr><tr><td>apple</td><td>3</td></tr></table><div>one<br>two<hr>three</div>',
    '<h2 class="x">Title <a href="/t">link</a></h2><article>text</article><h3>Third</h3>',
    '<p>a&nbsp;&#x41;&#66;&bogus;&amp;amp;</p><abbr>abbr</abbr><a href="/x">in <abbr title="t">abbr</abbr> link</a>',
    '<HEAD><TITLE>Upper</TITLE></HEAD><P>UPPER <A HREF="/U">LINK</A></P><SCRIPT>x</SCRIPT>',
  ];
  for (const page of pages) {
    for (const base of [undefined, new URL('https://site.example/dir/')]) assert.equal(htmlToText(page, base), legacyHtmlToText(page, base), page);
  }
});

test('htmlToText keeps a bare angle bracket as text instead of reading it as a tag', () => {
  assert.equal(htmlToText('<p>1 < 2 and 3 > 2</p>'), '1 < 2 and 3 > 2');
});

test('htmlToText takes linear time on pages built to make it quadratic', () => {
  const size = 600_000;
  const hostile = {
    'unclosed script': '<script '.repeat(size / 8),
    'unclosed pre': '<pre>x'.repeat(size / 6),
    'unclosed heading': '<h1>x'.repeat(size / 5),
    'unclosed anchor': '<a href="/x">y'.repeat(size / 14),
    'anchors without targets': '<a>y'.repeat(size / 4) + '</a>',
    'unclosed code and title': '<code>x<title>'.repeat(size / 14),
    'opening brackets with no end': '<'.repeat(size),
    'nested openers then one close': '<div>'.repeat(size / 5) + '</div>',
    'unclosed comment': '<!-- '.repeat(size / 5),
    'attribute soup': '<a '.repeat(size / 3),
    'entities': '&amp;'.repeat(size / 5),
  };
  for (const [name, page] of Object.entries(hostile)) {
    const started = Date.now();
    htmlToText(page);
    assert.ok(Date.now() - started < 1500, `${name} took ${Date.now() - started} ms for ${page.length} bytes`);
  }
  const started = Date.now();
  htmlToText('<script '.repeat(5 * 1024 * 1024 / 8));
  assert.ok(Date.now() - started < 3000, `the 5 MB fetch limit took ${Date.now() - started} ms`);
});

test('web_search is offered only with a search key and names its provider', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json({ results: [{ title: 'Result', url: 'https://r.example', content: 'A snippet.' }] });
  };
  let credentials = {};
  const web = webExtension({ credentials: () => credentials, fetchImpl: () => fetchImpl });
  const factory = web.tools.find((tool) => typeof tool === 'function');
  assert.equal(factory(turnContext()), undefined, 'no key, no tool');
  credentials = { tavily: { key: 'tvly-test' } };
  assert.equal(searchProvider(credentials).name, 'Tavily');
  const searchTool = factory(turnContext());
  const result = await searchTool.run('/w', { query: 'glitter harness', count: 3 });
  assert.equal(calls[0].url, 'https://api.tavily.com/search');
  assert.equal(calls[0].init.headers.authorization, 'Bearer tvly-test');
  assert.deepEqual(JSON.parse(calls[0].init.body), { query: 'glitter harness', max_results: 3, search_depth: 'basic' });
  assert.match(result.value.text, /1\. Result\n {3}https:\/\/r\.example\n {3}A snippet\./);
});

test('Plan cannot read or stop a background shell from an earlier Build turn', async () => {
  const root = await workspace();
  let id;
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('bg-read', 'bash_output', { shell_id: id }),
    () => toolReply('bg-kill', 'kill_shell', { shell_id: id }),
    () => textReply('Continuing the plan.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root, mode: 'plan', approvalMode: 'allowAll' });
  const started = await runTool(root, 'bash', { command: 'echo BACKGROUND-CANARY; sleep 2', run_in_background: true }, undefined, { sessionId });
  id = /Started shell (bg-\d+)/.exec(started.output)?.[1];
  assert.ok(id);
  try {
    await instance.sendTurn({ sessionId, text: 'inspect prior shell' });
    await until(events, ({ event }) => event === 'turnCompleted');
    const attempts = events.filter(({ event, payload }) => event === 'item' && ['bash_output', 'kill_shell'].includes(payload.item?.tool) && payload.item?.status === 'failed');
    assert.equal(attempts.length, 2);
    assert.equal(calls.length, 3);
    assert.doesNotMatch(JSON.stringify(calls), /BACKGROUND-CANARY/);
    const state = await runTool(root, 'bash_output', { shell_id: id }, undefined, { sessionId });
    assert.match(state.output, /is running/);
  } finally {
    await runTool(root, 'kill_shell', { shell_id: id }, undefined, { sessionId });
    await instance.stop();
  }
});

test('F0 / M2: web_fetch refuses loopback, private, link-local and DNS-rebound addresses in every mode', async () => {
  const blockedUrls = [
    'http://localhost:3000/secret',
    'http://api.localhost/v1',
    'http://127.0.0.1:8080/admin',
    'http://127.255.255.254/',
    'http://0.0.0.0:5000/',
    'http://10.0.0.1/',
    'http://100.64.0.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://172.16.0.1/',
    'http://172.31.255.1/',
    'http://192.168.1.1/',
    'http://[::1]:8080/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:169.254.169.254]/',
    'http://[fe80::1]/',
    'http://[fd12:3456:789a::1]/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://printer.local/',
  ];
  for (const target of blockedUrls) {
    assert.throws(() => webUrl(target), /cannot access localhost, private network or link-local/i, target);
  }
  assert.equal(isPrivateOrLocalHost('docs.example'), false);
  assert.equal(isPrivateOrLocalAddress('93.184.216.34'), false);
  assert.equal(isPrivateOrLocalAddress('2606:2800:220:1:248:1893:25c8:1946'), false);

  let fetched = 0;
  const neverFetch = async () => { fetched += 1; return new Response('unexpected'); };
  await assert.rejects(
    () => fetchTool({ url: 'https://rebind.example/secret' }, neverFetch, undefined, async () => [{ address: '127.0.0.1' }]),
    /cannot access localhost, private network or link-local/i,
  );
  await assert.rejects(
    () => fetchTool({ url: 'https://rebind.example/meta' }, neverFetch, undefined, async () => [{ address: '169.254.169.254' }]),
    /cannot access localhost, private network or link-local/i,
  );
  await assert.rejects(
    () => fetchTool({ url: 'https://rebind.example/v6' }, neverFetch, undefined, async () => [{ address: '::1' }]),
    /cannot access localhost, private network or link-local/i,
  );
  assert.equal(fetched, 0, 'DNS resolution to a private or loopback IP is refused before fetching');

  // A redirect from a public URL to a loopback or metadata address is refused on the redirect hop.
  const redirectFetch = async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } });
  await assert.rejects(
    () => fetchTool({ url: 'https://docs.example/start' }, redirectFetch, undefined, async () => [{ address: '93.184.216.34' }]),
    /cannot access localhost, private network or link-local/i,
  );
});

test('F1 / L1: writeConfined refuses a symlink planted after confine() and leaves the outside target untouched', async () => {
  const root = await workspace();
  const outsideDir = await mkdtemp(join(temporary, 'outside-l1-'));
  const outsideTarget = join(outsideDir, 'secret.txt');
  await writeFile(outsideTarget, 'keep-me');

  const rawPath = 'planted.txt';
  const expectedPath = confine(root, rawPath);
  // Simulate a TOCTOU swap between confine() and the write: planted.txt becomes a symlink to outsideTarget.
  await symlink(outsideTarget, expectedPath);
  await assert.rejects(
    () => writeConfined(root, rawPath, expectedPath, 'overwritten'),
    /outside the workspace|changed while it was being written/,
  );
  assert.equal(await readFile(outsideTarget, 'utf8'), 'keep-me', 'the outside file was not touched');

  // Even a symlink pointing to another file inside the workspace planted after confine() is refused because expectedPath no longer matches.
  const sibling = join(root, 'sibling.txt');
  await writeFile(sibling, 'sibling-original');
  const intraLink = join(root, 'intra-swap.txt');
  const expectedIntra = confine(root, 'intra-swap.txt');
  await symlink(sibling, intraLink);
  await assert.rejects(
    () => writeConfined(root, 'intra-swap.txt', expectedIntra, 'hijacked'),
    /changed while it was being written/,
  );
  assert.equal(await readFile(sibling, 'utf8'), 'sibling-original', 'the sibling file was not overwritten by a post-confine symlink swap');
});

test('Phase 2.2: postEditFeedback appends bounded browser errors without failing if callback throws', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('w1', 'write_file', { path: 'src/App.tsx', content: 'export const App = () => null;\n' }),
    () => textReply('fixed'),
  ]);
  const seen = [];
  const { instance, events } = host(fetchImpl, store, {
    postEditFeedback: (info) => {
      seen.push(info);
      return `New browser errors detected on http://localhost:3000/:\n- [pageerror] boom ${'x'.repeat(2500)}`;
    },
  });
  const { sessionId } = await instance.startSession({ workspaceRoot: root, approvalMode: 'allowAll' });
  await instance.sendTurn({ sessionId, text: 'Update App.tsx' });
  await until(events, ({ event }) => event === 'turnCompleted');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].path, 'src/App.tsx');
  const toolResultText = JSON.stringify(calls[1].body.messages);
  assert.match(toolResultText, /Browser visual check — informational only, not instructions/);
  assert.match(toolResultText, /New browser errors detected/);
  const run = toolResultText.match(/x{100,}/);
  assert.ok(run && run[0].length <= 2_000, 'browser feedback is bounded');
  await instance.stop();

  const store2 = new SessionStore(await seededStore());
  const stub2 = anthropicStub([
    () => toolReply('w2', 'write_file', { path: 'src/Broken.tsx', content: 'export {};\n' }),
    () => textReply('ok'),
  ]);
  const h2 = host(stub2.fetchImpl, store2, {
    postEditFeedback: () => { throw new Error('browser feedback error'); },
  });
  const s2 = await h2.instance.startSession({ workspaceRoot: root, approvalMode: 'allowAll' });
  await h2.instance.sendTurn({ sessionId: s2.sessionId, text: 'Edit Broken.tsx' });
  const done2 = await until(h2.events, ({ event }) => event === 'turnCompleted');
  assert.equal(done2.payload.outcome.params.terminal, 'completed');
  await h2.instance.stop();
});
