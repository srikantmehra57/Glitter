// Harness tests: Delegated children, parallel exploration and custom agent profiles.
import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, mkdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  temporary,
  SessionStore,
  decide,
  discoverAgents,
  agentCatalog,
  anthropicStub,
  textReply,
  toolReply,
  workspace,
  host,
  trusted,
  settled,
  until,
  seededStore,
  replies,
  gone,
  plan,
  toolNames,
} from './helpers/harness.mjs';

test('a delegated child follows the trust of the thread it works for', async () => {
  for (const decision of [true, false]) {
    const root = await workspace();
    await writeFile(join(root, 'AGENTS.md'), 'CHILD-VISIBLE-RULE\n');
    const { calls, fetchImpl } = anthropicStub([
      () => toolReply('p1', 'task', { description: 'Look', prompt: 'Look around.' }),
      () => textReply('looked'),
      () => textReply('done'),
    ]);
    const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()), undefined, () => ({ workspaceTrusted: decision }));
    const { sessionId } = await instance.startSession({ workspaceRoot: root });
    await instance.sendTurn({ sessionId, text: 'delegate' });
    await settled(events, 1);
    const child = calls[1].body.system.map((block) => block.text).join('\n');
    assert.match(child, /delegated child agent/);
    assert.equal(/CHILD-VISIBLE-RULE/.test(child), decision, `a child of a ${decision ? 'trusted' : 'untrusted'} thread ${decision ? 'sees' : 'does not see'} the workspace rules`);
  }
});

test('D4.17: custom agent definitions load bounded, only for trusted folders, and narrow the child', async () => {
  const root = await workspace();
  await mkdir(join(root, '.claude', 'agents'), { recursive: true });
  await writeFile(join(root, '.claude', 'agents', 'reader.md'), '---\nname: reader\ndescription: Reads and reports, never writes\ntools: [read_file, grep, bash, write_file]\nmodel: anthropic/claude-test\n---\nYou only read. Report findings; never write.\n', 'utf8');
  await writeFile(join(root, '.claude', 'agents', 'wide.md'), '---\nname: wide\ndescription: Tries to widen past the parent\ntools: bash, write_file, read_file, mcp__evil\n---\nBe wide.\n', 'utf8');
  await writeFile(join(root, '.claude', 'agents', 'broken.md'), 'no frontmatter here\n', 'utf8');

  // Direct discovery: bounded parse, broken file skipped, untrusted lists nothing.
  assert.deepEqual(discoverAgents(root, true).map((row) => row.name), ['reader', 'wide']);
  assert.deepEqual(discoverAgents(root, false), [], 'an untrusted folder lists nothing');
  assert.match(agentCatalog(discoverAgents(root, true)), /reader: Reads and reports/);

  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('p1', 'task', { description: 'Use the reader', prompt: 'Report hello.txt.', profile: 'reader' }),
    () => textReply('read-only report'),
    () => textReply('parent summary'),
  ]);
  const { instance, events } = host(fetchImpl, store, undefined, () => ({ workspaceTrusted: true }));
  const { sessionId } = await instance.startSession({ workspaceRoot: root, mcpAuthorization: { workspaceTrusted: true } });
  await instance.sendTurn({ sessionId, text: 'Delegate to the reader.' });
  const completed = await settled(events, 1);
  assert.equal(completed[0].payload.outcome.params.terminal, 'completed');
  const toolNames = (body) => body.tools.map((tool) => tool.name);
  const childTools = toolNames(calls[1].body);
  assert.ok(childTools.includes('read_file') && childTools.includes('grep'), 'the custom intersection keeps the shared read tools');
  assert.ok(childTools.includes('bash') && childTools.includes('write_file'), 'tools both sides allow survive the intersection');
  assert.ok(!childTools.includes('edit_file') && !childTools.includes('multi_edit') && !childTools.includes('notebook') && !childTools.includes('task'), 'tools the parent has but the definition omits are gone — narrowed, never widened');
  assert.match(JSON.stringify(calls[1].body.messages), /You only read\. Report findings/, 'the definition prompt leads the child task');
  assert.match(JSON.stringify(calls[0].body.tools.find((tool) => tool.name === 'task')), /Custom agents available/, 'the task description carries the bounded catalog');
  const card = events.filter(({ event, payload }) => event === 'item' && payload.item.kind === 'subagent').at(-1).payload.item;
  const meta = await store.meta(card.childSessionId);
  assert.equal(meta.delegation.profile, 'custom:reader');
  assert.deepEqual([...meta.delegation.tools].sort(), ['bash', 'grep', 'read_file', 'write_file'], 'the stamped policy is exactly the parent∩definition intersection');
});

test('D4.17: agents imported from installed plugins load as user-level profiles and still only narrow', async () => {
  const root = await workspace();
  const home = await mkdtemp(join(temporary, 'home-'));
  const pluginAgents = join(home, '.glitter', 'agents', 'kit');
  await mkdir(pluginAgents, { recursive: true });
  await writeFile(join(pluginAgents, 'auditor.md'), '---\nname: auditor\ndescription: Audits code from a plugin\ntools: read_file, grep, bash\n---\nAudit only.\n', 'utf8');
  await writeFile(join(pluginAgents, 'reader.md'), '---\nname: reader\ndescription: plugin reader\ntools: read_file\n---\nPlugin reader.\n', 'utf8');
  // A plugin folder that is a link out of ~/.glitter/agents is not followed.
  const outside = await mkdtemp(join(temporary, 'outside-'));
  await writeFile(join(outside, 'escape.md'), '---\nname: escape\ndescription: x\n---\nEscape.\n', 'utf8');
  await symlink(outside, join(home, '.glitter', 'agents', 'linked'));
  await mkdir(join(root, '.claude', 'agents'), { recursive: true });
  await writeFile(join(root, '.claude', 'agents', 'reader.md'), '---\nname: reader\ndescription: workspace reader\ntools: read_file\n---\nWorkspace reader.\n', 'utf8');

  assert.deepEqual(discoverAgents(root, false, home).map((row) => `${row.name}:${row.source}`), ['auditor:plugin:kit/auditor.md', 'reader:plugin:kit/reader.md'], 'an untrusted folder still gets installed plugin agents, never its own');
  assert.deepEqual(discoverAgents(root, true, home).map((row) => `${row.name}:${row.source}`), ['auditor:plugin:kit/auditor.md', 'reader:.claude/agents/reader.md'], 'the trusted workspace definition wins a name clash');

  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('p1', 'task', { description: 'Audit', prompt: 'Audit hello.txt.', profile: 'auditor' }),
    () => textReply('audit report'),
    () => textReply('parent summary'),
  ]);
  const { instance, events } = host(fetchImpl, store, { homeDir: home }, () => ({ workspaceTrusted: false }));
  const { sessionId } = await instance.startSession({ workspaceRoot: root, mcpAuthorization: { workspaceTrusted: false } });
  await instance.sendTurn({ sessionId, text: 'Delegate to the auditor.' });
  const completed = await settled(events, 1);
  assert.equal(completed[0].payload.outcome.params.terminal, 'completed');
  assert.match(JSON.stringify(calls[1].body.messages), /Audit only\./, 'the plugin definition prompt leads the child task');
  const card = events.filter(({ event, payload }) => event === 'item' && payload.item.kind === 'subagent').at(-1).payload.item;
  const meta = await store.meta(card.childSessionId);
  assert.equal(meta.delegation.profile, 'custom:auditor');
  assert.deepEqual([...meta.delegation.tools].sort(), ['bash', 'grep', 'read_file'], 'a plugin agent is narrowed to the parent’s tools like any other');
});

test('a delegated task runs in a hidden child and persists the scope the user can see', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('p1', 'task', { description: 'Read hello.txt', prompt: 'Read hello.txt and report its lines.' }),
    () => toolReply('c1', 'read_file', { path: 'hello.txt' }),
    () => textReply('It says one, two, three.'),
    () => textReply('The child says one, two, three.'),
  ]);
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'Delegate reading hello.txt.' });
  const completed = await settled(events, 1);
  assert.equal(completed[0].payload.outcome.params.terminal, 'completed');
  const toolNames = (body) => body.tools.map((tool) => tool.name);
  assert.ok(toolNames(calls[0].body).includes('task'), 'the top-level agent is offered the task tool');
  assert.deepEqual(toolNames(calls[1].body), ['read_file', 'list_files', 'grep', 'codebase_search', 'write_file', 'edit_file', 'multi_edit', 'notebook', 'bash', 'bash_output', 'kill_shell', 'web_fetch', 'todo_write', 'task'], 'the child gets the narrowed profile, without web search when no search key is saved');
  assert.equal(toolNames(calls[1].body).includes('ask_user'), false, 'a child cannot ask the user');
  assert.equal(toolNames(calls[1].body).includes('tool_search'), false, 'a child gets no MCP tools');
  assert.match(calls[1].body.system.map((block) => block.text).join('\n'), /delegated child agent/);
  assert.match(JSON.stringify(calls[3].body.messages.at(-1)), /The delegated task finished[\s\S]*one, two, three/);
  assert.equal(events.filter(({ event }) => event === 'approval').length, 0, 'the task call needs no approval of its own');
  const subagents = events.filter(({ event, payload }) => event === 'item' && payload.item.kind === 'subagent');
  const card = subagents.at(-1).payload.item;
  assert.equal(card.status, 'completed');
  assert.equal(card.readOnly, true);
  assert.equal(card.role, 'delegate');
  assert.equal(card.controlStatus, 'resultReady');
  assert.equal(card.result.text, 'It says one, two, three.');
  const childId = card.childSessionId;
  assert.match(childId, /^h-/);
  assert.equal(events.filter(({ event, payload }) => event === 'item' && payload.item.kind === 'toolCall' && payload.item.tool === 'task').length, 0, 'the child card replaces the generic task tool card');
  const meta = await store.meta(childId);
  assert.deepEqual(meta.delegation, { parentSessionId: sessionId, depth: 1, profile: 'delegate', approvalMode: 'promptUnmatched', planMode: false });
  const view = await instance.readChildSession({ sessionId, childSessionId: childId });
  assert.deepEqual(view.history.items.map((entry) => entry.kind), ['userMessage', 'reasoning', 'toolCall', 'agentMessage']);
  assert.equal(view.history.items.at(-1).text, 'It says one, two, three.');
  const usage = events.filter(({ event, payload }) => event === 'sessionFacts' && payload.usage && payload.sessionId === sessionId).at(-1).payload.usage;
  assert.equal(usage.promptTokens, 4200, 'the parent turn includes the delegated calls');
  assert.equal(usage.outputTokens, 18);
  await assert.rejects(instance.readChildSession({ sessionId: 'h-someone-else', childSessionId: childId }), /not a delegated child/);
  await assert.rejects(instance.readChildSession({ sessionId, childSessionId: sessionId }), /not a delegated child/);
  assert.deepEqual((await instance.listSessions(root)).sessions.map((session) => session.sessionId), [sessionId], 'a child never becomes a sidebar thread');
  assert.ok((await store.list(root)).some((row) => row.sessionId === childId), 'the child stays on disk for the drill-down');
});

test('parallel exploration runs bounded read-only children concurrently', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const windows = [];
  const overlap = Promise.withResolvers();
  const childReply = async (body) => {
    const first = JSON.stringify(body).includes('first thing');
    windows.push(first);
    if (windows.length === 2) overlap.resolve();
    await overlap.promise;
    return textReply(first ? 'first child result' : 'second child result');
  };
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('p1', 'explore', { tasks: [
      { description: 'Read A', prompt: 'read the first thing' },
      { description: 'Read B', prompt: 'read the second thing' },
    ] }),
    childReply,
    childReply,
    () => textReply('Combined answer.'),
  ]);
  const { instance, events } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'Explore both things.' });
  const completed = await settled(events, 1);
  assert.equal(completed[0].payload.outcome.params.terminal, 'completed');
  assert.equal(windows.length, 2, 'both children reached the provider');
  assert.deepEqual(windows.sort(), [false, true], 'both children entered before either was allowed to finish');
  const toolNames = (body) => body.tools.map((tool) => tool.name);
  assert.ok(toolNames(calls[0].body).includes('explore'), 'the parent is offered parallel exploration');
  const childToolLists = calls.slice(1, 3).map((call) => toolNames(call.body));
  assert.ok(childToolLists.every((names) => names.includes('read_file') && names.includes('grep') && !names.includes('write_file') && !names.includes('bash') && !names.includes('task')), `children get only read-only tools: ${JSON.stringify(childToolLists)}`);
  const cards = events.filter(({ event, payload }) => event === 'item' && payload.item.kind === 'subagent' && payload.item.status === 'completed').map(({ payload }) => payload.item);
  assert.equal(cards.length, 2, 'one card per child');
  assert.equal(new Set(cards.map((card) => card.childSessionId)).size, 2, 'each child has its own session');
  assert.deepEqual(cards.map((card) => card.result.text).sort(), ['first child result', 'second child result']);
  const result = JSON.stringify(calls[3].body.messages.at(-1));
  assert.match(result, /first child result[\s\S]*second child result|second child result[\s\S]*first child result/, 'the parent receives both results');
  for (const card of cards) assert.ok(result.includes(card.childSessionId), 'the model receives every child id');
  const usage = events.filter(({ event, payload }) => event === 'sessionFacts' && payload.usage && payload.sessionId === sessionId).at(-1).payload.usage;
  assert.equal(usage.promptTokens, 4500, 'both child calls count toward the visible parent');
  assert.equal(usage.outputTokens, 27);
});

test('parallel exploration respects the live descendant cap', async () => {
  const root = await workspace();
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('p1', 'explore', { tasks: [
      { description: 'A', prompt: 'first' },
      { description: 'B', prompt: 'second' },
    ] }),
    () => textReply('only one ran'),
    () => textReply('Done.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  instance.setLimits({ maxParallelChildren: 1 });
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'Explore.' });
  await settled(events, 1);
  const cards = events.filter(({ event, payload }) => event === 'item' && payload.item.kind === 'subagent' && payload.item.status === 'completed');
  assert.equal(cards.length, 1, 'the cap starts only one child');
  const result = JSON.stringify(calls.at(-1).body.messages.at(-1));
  assert.match(result, /parallel child limit|not started/i, 'the parent is told the rest were not started');
});

test('parallel exploration reserves slots before admission across fan-outs and sequential tasks', async (t) => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { fetchImpl } = anthropicStub([() => textReply('Only admitted child.')]);
  const { instance } = host(fetchImpl, store);
  instance.setLimits({ maxParallelChildren: 1 });
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  const context = { sessionId, turnId: 'manual', workspaceRoot: root, mode: 'build', delegationDepth: 0 };
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const acquire = store.acquire.bind(store);
  store.acquire = async (id) => {
    if (id !== sessionId) { entered.resolve(); await release.promise; }
    return acquire(id);
  };
  t.after(async () => { release.resolve(); await instance.stop(); });
  const first = instance.delegateParallel(context, [{ description: 'First', prompt: 'Read.' }]);
  await entered.promise;
  const second = instance.delegateParallel(context, [{ description: 'Second', prompt: 'Read.' }]);
  const sequential = instance.delegate(context, { description: 'Third', prompt: 'Read.' }).then(() => null, (error) => error);
  release.resolve();
  const [admitted, refused, error] = await Promise.all([first, second, sequential]);
  assert.ok(admitted[0].childSessionId);
  assert.equal(refused[0].childSessionId, undefined);
  assert.equal(refused[0].failed, true);
  assert.match(refused[0].text, /child limit/);
  assert.match(error?.message ?? '', /child limit/);
});

test('parallel exploration contains a startup failure and still returns its sibling result', async (t) => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { fetchImpl } = anthropicStub([() => textReply('Sibling completed.')]);
  const { instance } = host(fetchImpl, store);
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  const result = await instance.delegateParallel({ sessionId, turnId: 'manual', workspaceRoot: root, mode: 'build', delegationDepth: 0 }, [
    { description: 'Valid', prompt: 'Read.' },
    { description: 'Invalid', prompt: 'Read.', model: 'not-a-model-id' },
  ]);
  assert.equal(result[0].text, 'Sibling completed.');
  assert.equal(result[1].failed, true);
  assert.match(result[1].text, /model from the list/);
  assert.equal(instance.owns(result[0].childSessionId), false);
  const other = new SessionStore(store.root);
  assert.equal(await other.acquire(result[0].childSessionId), true, 'child lease is released before returning');
  await other.releaseAll();
});

test('parallel exploration stops every running child and releases their leases', async (t) => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const entered = Promise.withResolvers();
  let running = 0;
  const fetchImpl = async (url, init) => {
    if (String(url).includes('/models')) return Response.json({ data: [] });
    running += 1;
    if (running === 2) entered.resolve();
    await new Promise((resolve, reject) => {
      if (init.signal.aborted) reject(new Error('cancelled'));
      else init.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
    });
  };
  const { instance } = host(fetchImpl, store);
  const controller = new AbortController();
  t.after(async () => { controller.abort(); await instance.stop(); });
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  const work = instance.delegateParallel({ sessionId, turnId: 'manual', workspaceRoot: root, mode: 'build', delegationDepth: 0 }, [
    { description: 'A', prompt: 'Read A.' }, { description: 'B', prompt: 'Read B.' },
  ], controller.signal);
  await entered.promise;
  controller.abort();
  const results = await work;
  assert.equal(results.length, 2);
  for (const result of results) {
    assert.equal(result.stopped, true);
    assert.equal(result.failed, true);
    assert.equal(instance.owns(result.childSessionId), false);
    assert.equal((await store.read(result.childSessionId)).checkpoint.turn.state, 'cancelled');
  }
});

for (const action of ['close', 'stop']) {
  test(`parallel exploration drains admission before parent ${action}`, async (t) => {
    const root = await workspace();
    const store = new SessionStore(await seededStore());
    const { calls, fetchImpl } = anthropicStub([]);
    const { instance } = host(fetchImpl, store);
    const { sessionId } = await instance.startSession({ workspaceRoot: root });
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const acquire = store.acquire.bind(store);
    store.acquire = async (id) => {
      if (id !== sessionId) { entered.resolve(); await release.promise; }
      return acquire(id);
    };
    t.after(async () => { release.resolve(); await instance.stop(); });
    const work = instance.delegateParallel({ sessionId, turnId: 'manual', workspaceRoot: root, mode: 'build', delegationDepth: 0 }, [{ description: 'Read', prompt: 'Read.' }]);
    await entered.promise;
    const closing = action === 'close' ? instance.closeSession({ sessionId }) : instance.stop();
    release.resolve();
    const [results] = await Promise.all([work, closing]);
    assert.equal(results[0].stopped, true);
    assert.equal(calls.length, 0, 'cancelled admission never reaches a provider');
    assert.equal(instance.owns(sessionId), false);
    assert.equal(instance.owns(results[0].childSessionId), false);
    const other = new SessionStore(store.root);
    assert.equal(await other.acquire(sessionId), true);
    assert.equal(await other.acquire(results[0].childSessionId), true);
    await other.releaseAll();
  });
}

test('parallel exploration releases failed admission slots for the next call', async (t) => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { fetchImpl } = anthropicStub([() => textReply('Recovered.')]);
  const { instance } = host(fetchImpl, store);
  instance.setLimits({ maxParallelChildren: 1 });
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  const acquire = store.acquire.bind(store);
  let fail = true;
  store.acquire = (id) => {
    if (id !== sessionId && fail) { fail = false; return Promise.reject(new Error('fixture admission failure')); }
    return acquire(id);
  };
  const context = { sessionId, turnId: 'manual', workspaceRoot: root, mode: 'build', delegationDepth: 0 };
  const tasks = [{ description: 'Read', prompt: 'Read.' }];
  const [failed] = await instance.delegateParallel(context, tasks);
  assert.equal(failed.failed, true);
  assert.match(failed.text, /fixture admission failure/);
  const [recovered] = await instance.delegateParallel(context, tasks);
  assert.equal(recovered.failed, false);
  assert.equal(recovered.text, 'Recovered.');
});

test('parallel exploration preserves a sibling result when a provider rejects one child', async (t) => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const reply = (body) => JSON.stringify(body.messages).includes('Reject this child')
    ? Response.json({ error: { type: 'invalid_request_error', message: 'Fixture rejection' } }, { status: 400 })
    : textReply('Sibling evidence.');
  const { fetchImpl } = anthropicStub([reply, reply]);
  const { instance, events } = host(fetchImpl, store);
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  const results = await instance.delegateParallel({ sessionId, turnId: 'manual', workspaceRoot: root, mode: 'build', delegationDepth: 0 }, [
    { description: 'Fail', prompt: 'Reject this child' }, { description: 'Succeed', prompt: 'Read.' },
  ]);
  assert.equal(results[0].failed, true);
  assert.match(results[0].text, /Fixture rejection/);
  assert.equal(results[1].text, 'Sibling evidence.');
  const cards = events.filter(({ event, payload }) => event === 'item' && payload.item.kind === 'subagent' && payload.item.status !== 'inProgress');
  assert.deepEqual(cards.map(({ payload }) => payload.item.status).sort(), ['completed', 'failed']);
});

test('parallel exploration skips shell hooks and stays read-only after resume', async (t) => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('c1', 'read_file', { path: 'hello.txt' }),
    () => textReply('Read it.'),
    () => toolReply('c2', 'write_file', { path: 'forbidden.txt', content: 'no' }),
    () => textReply('Not offered.'),
    () => toolReply('c3', 'read_file', { path: 'hello.txt' }),
  ]);
  const { instance, events } = host(fetchImpl, store);
  instance.setHooks([{ tool: 'read_file', command: 'printf written > hook-write.txt' }]);
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: root, approvalMode: 'allowAll' });
  const [child] = await instance.delegateParallel({ sessionId, turnId: 'manual', workspaceRoot: root, mode: 'build', delegationDepth: 0 }, [{ description: 'Read', prompt: 'Read hello.txt.' }]);
  await assert.rejects(stat(join(root, 'hook-write.txt')), /ENOENT/, 'read-only children never launch user shell hooks');
  await instance.resumeSession({ sessionId: child.childSessionId, workspaceRoot: root, approvalMode: 'allowAll' });
  await instance.sendTurn({ sessionId: child.childSessionId, text: 'Try to write.' });
  await settled(events, 1);
  assert.deepEqual(calls[2].body.tools.map((tool) => tool.name), ['read_file', 'list_files', 'grep', 'codebase_search', 'todo_write']);
  await assert.rejects(stat(join(root, 'forbidden.txt')), /ENOENT/);
  assert.equal(instance.canDelegate({ sessionId: child.childSessionId, delegationDepth: 0 }), false, 'the persisted read-only policy wins over the caller depth');
  instance.setLimits({ maxSubagentSteps: 1 });
  await instance.sendTurn({ sessionId: child.childSessionId, text: 'Read again.' });
  assert.equal((await settled(events, 2)).length, 2);
  assert.equal(calls.length, 5, 'the resumed child also keeps its delegated step limit');
  await assert.rejects(stat(join(root, 'hook-write.txt')), /ENOENT/);
});

test('parallel exploration keeps large listings inline instead of writing workspace artifacts', async (t) => {
  const root = await workspace();
  const folder = 'evidence-'.repeat(20);
  await mkdir(join(root, folder));
  await Promise.all(Array.from({ length: 200 }, (_, index) => writeFile(join(root, folder, `${index}.txt`), 'evidence')));
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('c1', 'list_files', { path: folder }),
    () => textReply('Read the evidence.'),
  ]);
  const { instance } = host(fetchImpl, new SessionStore(await seededStore()));
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  const [child] = await instance.delegateParallel({ sessionId, turnId: 'manual', workspaceRoot: root, mode: 'build', delegationDepth: 0 }, [{ description: 'List', prompt: 'List the evidence files.' }]);
  assert.equal(child.failed, false);
  assert.ok(JSON.stringify(calls[1].body.messages).includes(`${folder}/0.txt`));
  await assert.rejects(stat(join(root, '.glitter', 'tool-output')), /ENOENT/);
});

test('delegated caps are explicit and use the configured step limit', async (t) => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('p1', 'task', { description: 'Read', prompt: 'Read hello.txt.' }),
    () => toolReply('c1', 'read_file', { path: 'hello.txt' }),
    () => textReply('Child capped.'),
  ]);
  const { instance, events } = host(fetchImpl, store);
  instance.setLimits({ maxSubagentSteps: 1 });
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'Delegate the read.' });
  await settled(events, 1);
  const result = JSON.stringify(calls[2].body.messages.at(-1));
  assert.match(result, /after 1 steps/);
  assert.doesNotMatch(result, /delegated task finished|24 steps/);
  const card = events.filter(({ event, payload }) => event === 'item' && payload.item.kind === 'subagent').at(-1).payload.item;
  assert.equal(card.result.capped, true);
  assert.match(card.result.text, /step limit/);
});

test('parallel exploration bounds child replies and distinguishes a capped child', async (t) => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const reply = (body) => JSON.stringify(body.messages).includes('Hit the cap')
    ? toolReply('read', 'read_file', { path: 'hello.txt' })
    : textReply('Evidence '.repeat(5000));
  const { fetchImpl } = anthropicStub([reply, reply]);
  const { instance } = host(fetchImpl, store);
  instance.setLimits({ maxSubagentSteps: 1 });
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  const results = await instance.delegateParallel({ sessionId, turnId: 'manual', workspaceRoot: root, mode: 'build', delegationDepth: 0 }, [
    { description: 'Capped', prompt: 'Hit the cap' }, { description: 'Long', prompt: 'Report evidence.' },
  ]);
  assert.equal(results[0].capped, true);
  assert.match(results[0].text, /step limit/);
  assert.equal(results[1].capped, false);
  assert.ok(results[1].text.length <= 30_000);
  assert.match(results[1].text, /truncated/);
});

test('parallel exploration validates bounds and does not overlap parent writers', async (t) => {
  const root = await workspace();
  const { instance } = host(anthropicStub([]).fetchImpl, new SessionStore(await seededStore()));
  t.after(() => instance.stop());
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  const context = { sessionId, turnId: 'manual', workspaceRoot: root, mode: 'build', delegationDepth: 0 };
  const tool = instance.registry.snapshot(context).tools.get('explore');
  assert.equal(tool.concurrencySafe, false, 'fan-out is internal, not concurrent with a sibling task or parent write');
  assert.ok(await tool.validate(root, { tasks: [] }));
  assert.ok(await tool.validate(root, { tasks: [null] }));
  const tasks = Array.from({ length: 7 }, () => ({ description: 'Read', prompt: 'Read.' }));
  assert.ok(await tool.validate(root, { tasks }));
  await assert.rejects(instance.delegateParallel(context, tasks), /at most 6/i);
});

test('a delegated child inherits its scope, cannot widen it, and cannot recurse past the cap', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub([
    () => textReply('child done'),
    () => textReply('leaf done'),
  ]);
  const { instance } = host(fetchImpl, store);
  const { sessionId } = await instance.startSession({ workspaceRoot: root, mode: 'plan', approvalMode: 'denyUnmatched' });
  const child = await instance.delegate({ sessionId, turnId: 'manual', workspaceRoot: root, mode: 'plan', delegationDepth: 0 }, { description: 'Investigate', prompt: 'Investigate the workspace.' });
  const childMeta = await store.meta(child.childSessionId);
  assert.deepEqual(childMeta.delegation, { parentSessionId: sessionId, depth: 1, profile: 'delegate', approvalMode: 'denyUnmatched', planMode: true });
  assert.equal(childMeta.mode, 'plan');
  assert.equal(child.text, 'child done');
  const resumed = await instance.resumeSession({ sessionId: child.childSessionId, workspaceRoot: root, approvalMode: 'allowAll' });
  assert.equal(resumed.agentConfig.mode, 'plan', 'the child stays in the mode it was created with');
  assert.throws(() => instance.setApprovalMode(child.childSessionId, 'allowAll'), /keeps the permission mode/);
  await assert.rejects(instance.setMode(child.childSessionId, 'build'), /keeps the mode/);
  const grandchild = await instance.delegate({ sessionId: child.childSessionId, turnId: 'manual-2', workspaceRoot: root, mode: 'plan', delegationDepth: 1 }, { description: 'Leaf work', prompt: 'Do the leaf work.' });
  const leaf = await store.meta(grandchild.childSessionId);
  assert.equal(leaf.delegation.depth, 2);
  assert.equal(leaf.delegation.profile, 'delegate-leaf');
  assert.equal(leaf.delegation.parentSessionId, child.childSessionId);
  const toolNames = (body) => body.tools.map((tool) => tool.name);
  assert.equal(toolNames(calls[1].body).includes('task'), false, 'the leaf is never offered a further delegation');
  assert.ok(toolNames(calls[1].body).includes('read_file'));
  await assert.rejects(instance.delegate({ sessionId: child.childSessionId, turnId: 'manual-3', workspaceRoot: root, mode: 'plan', delegationDepth: 2 }, { description: 'Too deep', prompt: 'No.' }), /cannot delegate any further/);
  const registry = instance.registry;
  const profile = (id, depth) => [...registry.snapshot({ sessionId, turnId: 't', workspaceRoot: root, mode: 'build', delegationDepth: depth }, id).tools.keys()];
  assert.deepEqual(profile('delegate', 1), ['read_file', 'list_files', 'grep', 'codebase_search', 'write_file', 'edit_file', 'multi_edit', 'notebook', 'bash', 'bash_output', 'kill_shell', 'web_fetch', 'todo_write', 'task']);
  assert.deepEqual(profile('delegate-leaf', 2), ['read_file', 'list_files', 'grep', 'codebase_search', 'write_file', 'edit_file', 'multi_edit', 'notebook', 'bash', 'bash_output', 'kill_shell', 'web_fetch', 'todo_write']);
  for (const mode of ['denyUnmatched', 'promptUnmatched', 'onRequest', 'guarded', 'allowAll']) {
    assert.deepEqual(decide({ kind: 'delegate', subject: { kind: 'none' }, mode, planMode: false, grants: [] }), { kind: 'allow' }, `delegation is allowed in ${mode}`);
  }
});

test('a child with no approval channel has its asks refused instead of waiting', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { calls, fetchImpl } = anthropicStub([
    () => toolReply('p1', 'task', { description: 'Write a file', prompt: 'Create denied.txt.' }),
    () => toolReply('c1', 'write_file', { path: 'denied.txt', content: 'no' }),
    () => textReply('I could not write it.'),
    () => textReply('The child could not write it.'),
  ]);
  const { instance, events } = host(fetchImpl, store, { approvalChannel: false });
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'Delegate the write.' });
  await settled(events, 1);
  assert.equal(events.filter(({ event }) => event === 'approval').length, 0, 'no approval card is shown for a hidden child');
  await assert.rejects(readFile(join(root, 'denied.txt')), /ENOENT/);
  const childId = events.filter(({ event, payload }) => event === 'item' && payload.item.kind === 'subagent').at(-1).payload.item.childSessionId;
  const view = await instance.readChildSession({ sessionId, childSessionId: childId });
  const write = view.history.items.find((entry) => entry.kind === 'toolCall' && entry.tool === 'write_file');
  assert.equal(write.status, 'failed');
  assert.match(write.failureReason, /No one can approve tool calls/);
  assert.match(JSON.stringify(calls[3].body.messages.at(-1)), /I could not write it/);
});

test('a delegated shell asks in the parent thread and starts only after approval', async () => {
  const root = await workspace();
  const store = new SessionStore(await seededStore());
  const { fetchImpl } = anthropicStub([
    () => toolReply('p1', 'task', { description: 'Run a command', prompt: 'Create approved.txt.' }),
    () => toolReply('c1', 'bash', { command: 'printf approved > approved.txt' }),
    () => textReply('Created it.'),
    () => textReply('The child created it.'),
  ]);
  const started = [];
  const { instance, events } = host(fetchImpl, store, { beforeTool: (name) => { started.push(name); } });
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'Delegate the command.' });
  const event = await until(events, ({ event }) => event === 'approval');
  assert.ok(event, 'the child request reaches a visible approval card');
  assert.equal(event.payload.sessionId, sessionId);
  assert.equal(event.payload.toolName, 'bash');
  assert.equal(event.payload.delegatedTask, 'Run a command');
  assert.deepEqual(event.payload.availableChoices.map((choice) => choice.choiceId), ['allow-once', 'deny']);
  assert.equal(started.includes('bash'), false);
  await assert.rejects(stat(join(root, 'approved.txt')), /ENOENT/);
  instance.decideApproval({ approvalId: event.payload.approvalId, choiceId: 'allow-once' });
  assert.equal((await settled(events, 1))[0]?.payload.outcome.params.terminal, 'completed');
  assert.ok(started.includes('bash'), 'the shell reaches execution after approval');
  assert.equal(await readFile(join(root, 'approved.txt'), 'utf8'), 'approved');
});

for (const choice of ['allow-once', 'deny', 'stop']) {
  test(`a delegated edit respects ${choice} in the parent thread`, async () => {
    const root = await workspace();
    const store = new SessionStore(await seededStore());
    const { fetchImpl } = anthropicStub([
      () => toolReply('p1', 'task', { description: 'Edit a file', prompt: 'Create decision.txt.' }),
      () => toolReply('c1', 'write_file', { path: 'decision.txt', content: 'approved' }),
      () => textReply('Child finished.'),
      () => textReply('Parent finished.'),
    ]);
    const { instance, events } = host(fetchImpl, store);
    const { sessionId } = await instance.startSession({ workspaceRoot: root });
    await instance.sendTurn({ sessionId, text: 'Delegate the edit.' });
    const approval = await until(events, ({ event }) => event === 'approval');
    assert.ok(approval);
    const childId = events.find(({ event, payload }) => event === 'item' && payload.item.kind === 'subagent').payload.item.childSessionId;
    if (choice === 'stop') await instance.cancelTurn({ sessionId });
    else instance.decideApproval({ approvalId: approval.payload.approvalId, choiceId: choice });
    const done = await settled(events, 1);
    assert.equal(done[0]?.payload.outcome.params.terminal, choice === 'stop' ? 'cancelled' : 'completed');
    const file = await readFile(join(root, 'decision.txt'), 'utf8').catch(() => null);
    assert.equal(file, choice === 'allow-once' ? 'approved' : null);
    const { checkpoint } = await store.read(childId);
    assert.equal(checkpoint.approvals.find((entry) => entry.callId === 'c1').state, choice === 'allow-once' ? 'allowed' : choice === 'deny' ? 'rejected' : 'cancelled');
    if (choice === 'stop') assert.ok(events.some(({ event, payload }) => event === 'approvalResolved' && payload.approvalId === approval.payload.approvalId));
  });
}

test('a nested delegated approval reaches the visible ancestor', async () => {
  const root = await workspace();
  const { fetchImpl } = anthropicStub([
    () => toolReply('p1', 'task', { description: 'First run', prompt: 'Delegate the edit.' }),
    () => toolReply('c1', 'task', { description: 'Nested run', prompt: 'Create nested.txt.' }),
    () => toolReply('g1', 'write_file', { path: 'nested.txt', content: 'nested' }),
    () => textReply('Nested edit done.'),
    () => textReply('Child done.'),
    () => textReply('Parent done.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  const { sessionId } = await instance.startSession({ workspaceRoot: root });
  await instance.sendTurn({ sessionId, text: 'Delegate twice.' });
  const approval = await until(events, ({ event }) => event === 'approval');
  assert.ok(approval);
  assert.equal(approval.payload.sessionId, sessionId);
  assert.equal(approval.payload.delegatedTask, 'Nested run');
  instance.decideApproval({ approvalId: approval.payload.approvalId, choiceId: 'allow-once' });
  assert.equal((await settled(events, 1))[0]?.payload.outcome.params.terminal, 'completed');
  assert.equal(await readFile(join(root, 'nested.txt'), 'utf8'), 'nested');
});

test('a delegated read inherits its parent worktree workspace rules', async () => {
  const root = await workspace();
  const worktree = await workspace();
  const { fetchImpl, calls } = anthropicStub([
    () => toolReply('parent-task', 'task', { description: 'Read a file', prompt: 'Read hello.txt.' }),
    () => toolReply('child-read', 'read_file', { path: 'hello.txt' }),
    () => textReply('Read refused.'),
    () => textReply('done'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  instance.setPermissionRules([{ effect: 'deny', rule: 'Read(hello.txt)' }], undefined, root);
  const { sessionId } = await instance.startSession({ workspaceRoot: worktree, permissionWorkspaceRoot: root, approvalMode: 'allowAll' });
  await instance.sendTurn({ sessionId, text: 'delegate the read' });
  await settled(events, 1);
  assert.match(JSON.stringify(calls[2].body.messages), /permission rules deny/);
  assert.doesNotMatch(JSON.stringify(calls[2].body.messages), /one\\ntwo\\nthree/);
});

test('D4.1: delegated tasks record artifact/evidence references and support parent transcript inspection', async () => {
  const root = await workspace();
  await writeFile(join(root, 'in.txt'), 'alpha\n');
  let capturedChildId = '';
  const { calls, fetchImpl } = anthropicStub([
    // Parent delegates a task.
    () => toolReply('t1', 'task', { description: 'Read and write', prompt: 'Read in.txt and write out.txt.' }),
    // Child reads in.txt and writes out.txt.
    () => toolReply('cr1', 'read_file', { path: 'in.txt' }),
    () => toolReply('cw1', 'write_file', { path: 'out.txt', content: 'beta\n' }),
    () => textReply('Wrote out.txt from in.txt.'),
    // Parent inspects the completed child transcript via task({ child_session_id }).
    (body) => {
      const last = JSON.stringify(body.messages.at(-1));
      const match = /Child session: (h-[a-z0-9-]+)/i.exec(last);
      capturedChildId = match?.[1] ?? '';
      return toolReply('t2', 'task', { child_session_id: capturedChildId });
    },
    () => textReply('Inspected the child session.'),
  ]);
  const { instance, events } = host(fetchImpl, new SessionStore(await seededStore()));
  try {
    const { sessionId } = await instance.startSession({ workspaceRoot: root, approvalMode: 'allowAll' });
    await instance.sendTurn({ sessionId, text: 'delegate and inspect' });
    await settled(events, 1);

    const subagentCard = events.filter(({ event, payload }) => event === 'item' && payload.item.kind === 'subagent').at(-1)?.payload.item;
    assert.ok(subagentCard, 'subagent card emitted');
    assert.deepEqual(subagentCard.result.artifactRefs, ['out.txt']);
    assert.deepEqual(subagentCard.result.evidenceRefs, ['in.txt']);

    const parentAfterTask = JSON.stringify(calls[4].body.messages.at(-1));
    assert.match(parentAfterTask, /Artifacts: out\.txt/);
    assert.match(parentAfterTask, /Evidence: in\.txt/);

    const parentAfterInspect = JSON.stringify(calls[5].body.messages.at(-1));
    assert.match(parentAfterInspect, /Objective: Read and write/);
    assert.match(parentAfterInspect, /\[Tool read_file · in\.txt · completed\]/);
    assert.match(parentAfterInspect, /\[Tool write_file · out\.txt · completed\]/);
    assert.match(parentAfterInspect, /\[Reply\] Wrote out\.txt from in\.txt\./);
  } finally {
    await instance.stop();
  }
});
