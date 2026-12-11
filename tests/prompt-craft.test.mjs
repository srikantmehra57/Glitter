import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Prompt craft (Enhance prompt, Hand off) and the harness's `suggest_thread`
 * tool: what the model is asked, how its replies are read back, and which
 * turns are offered the tool.
 */

const temporary = await mkdtemp(join(tmpdir(), 'glitter-prompt-craft-'));
after(() => rm(temporary, { recursive: true, force: true }));
let sequence = 0;
async function bundle(entry) {
  const outfile = join(temporary, `${sequence++}.mjs`);
  await build({ entryPoints: [resolve(entry)], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent' });
  return import(pathToFileURL(outfile).href);
}

const craft = await bundle('apps/desktop/src/lib/promptCraft.ts');
const threads = await bundle('packages/glitter-harness/src/harness/threads.ts');
const { render, presentationMeta } = await bundle('packages/glitter-harness/src/harness/tools.ts');
const { ExtensionRegistry } = await bundle('packages/glitter-harness/src/harness/registry.ts');

const user = (turnId, text, extra = {}) => ({ itemId: `${turnId}:u`, kind: 'userMessage', turnId, text, status: 'completed', ...extra });
const agent = (turnId, text, n = 0) => ({ itemId: `${turnId}:a${n}`, kind: 'agentMessage', turnId, text, status: 'completed' });
const tool = (turnId, name, args, extra = {}) => ({ itemId: `${turnId}:${name}:${JSON.stringify(args)}`, kind: 'toolCall', turnId, tool: name, args: JSON.stringify(args), status: 'completed', ...extra });

test('a digest keeps what each turn asked, touched and answered, in order', () => {
  const digest = craft.threadDigest([
    user('t1', 'Uploads fail on large files', { refs: [{ kind: 'file', path: 'src/upload.ts' }] }),
    tool('t1', 'read_file', { path: 'src/upload.ts' }),
    agent('t1', 'Looking at the retry loop first.', 0),
    tool('t1', 'edit_file', { path: 'src/upload.ts' }),
    tool('t1', 'bash', { command: 'npm test -- upload' }, { exitCode: 1 }),
    agent('t1', 'The chunk size overflowed; fixed it.', 1),
    { itemId: 't1:plan', kind: 'taskChecklist', turnId: 't1', status: 'completed', plan: [{ id: 'a', text: 'Fix chunking', status: 'completed' }, { id: 'b', text: 'Add a test', status: 'pending' }] },
    user('t2', 'Now add a regression test'),
    { itemId: 't2:optimistic', kind: 'userMessage', turnId: 't2', text: 'not sent yet', optimistic: true },
  ]);
  assert.match(digest, /## Turn 1\nUser: Uploads fail on large files\n\(Attached: @src\/upload\.ts\)/);
  assert.match(digest, /Edited: src\/upload\.ts/);
  assert.match(digest, /Read: src\/upload\.ts/);
  assert.match(digest, /Ran: npm test -- upload \(exit 1\)/);
  // The turn's last message is the answer; the earlier one was a note.
  assert.match(digest, /Agent: The chunk size overflowed; fixed it\./);
  assert.doesNotMatch(digest, /Looking at the retry loop/);
  assert.match(digest, /## Turn 2\nUser: Now add a regression test/);
  assert.doesNotMatch(digest, /not sent yet/);
  assert.match(digest, /## Latest checklist\n- \[x\] Fix chunking\n- \[ \] Add a test/);
  assert.ok(digest.indexOf('## Turn 1') < digest.indexOf('## Turn 2'));
  assert.equal(craft.threadDigest([]), '');
});

test('a digest over budget keeps the newest turns whole and the oldest as one-liners', () => {
  const items = [];
  for (let index = 1; index <= 40; index += 1) {
    items.push(user(`t${index}`, `Request number ${index} ${'detail '.repeat(40)}`));
    items.push(agent(`t${index}`, `Answer ${index} ${'words '.repeat(60)}`));
  }
  items.unshift({ itemId: 'c', kind: 'compaction', turnId: 't0', text: 'Earlier: set up the project.', status: 'completed' });
  const digest = craft.threadDigest(items, { budget: 4000 });
  assert.ok(digest.length <= 4400, `digest is ${digest.length} characters`);
  assert.ok(digest.startsWith('## Earlier in the thread (summarized)\nEarlier: set up the project.'));
  assert.match(digest, /## Turn 40\n/);
  assert.match(digest, /## Older turns\n- Turn 1: Request number 1/);
  assert.doesNotMatch(digest, /## Turn 1\n/);
});

test('the enhance request carries the rules, the workspace, the thread and the draft', () => {
  const prompt = craft.buildEnhancePrompt({
    draft: 'fix it like we said',
    workspace: { name: 'shop', git: { repository: true, branch: 'main', files: [{ path: 'src/cart.ts', status: ' M' }] } },
    digest: '## Turn 1\nUser: The cart total is wrong',
    refs: [{ kind: 'file', path: 'src/cart.ts' }, { kind: 'folder', path: 'src/lib' }],
    imageCount: 2,
  });
  assert.match(prompt, /Never invent file names/);
  assert.match(prompt, /Done when:/);
  assert.match(prompt, /<workspace>\nWorkspace: shop\nBranch: main · 1 uncommitted change\n {2}M src\/cart\.ts\n<\/workspace>/);
  assert.match(prompt, /<conversation>\n## Turn 1\nUser: The cart total is wrong\n<\/conversation>/);
  assert.match(prompt, /<attached>\n@src\/cart\.ts\n@src\/lib \(folder\)\n2 images attached\n<\/attached>/);
  assert.ok(prompt.trimEnd().endsWith('<draft>\nfix it like we said\n</draft>'));

  const fresh = craft.buildEnhancePrompt({ draft: 'add dark mode', workspace: { name: 'shop', git: { repository: false } }, digest: '' });
  assert.match(fresh, /This is the first message of a new thread\./);
  assert.doesNotMatch(fresh, /<conversation>|Branch:/);
});

test('a long thread is shortened to fit the channel, never the draft', () => {
  const digest = 'x'.repeat(200_000);
  const draft = 'keep every word of this draft';
  const prompt = craft.buildEnhancePrompt({ draft, workspace: { name: 'w' }, digest });
  assert.ok(prompt.length <= craft.CRAFT_PROMPT_MAX);
  assert.ok(prompt.includes(`<draft>\n${draft}\n</draft>`));
  const handoff = craft.buildHandoffPrompt({ focus: 'carry on', sourceTitle: 'Big', workspace: { name: 'w' }, digest });
  assert.ok(handoff.length <= craft.CRAFT_PROMPT_MAX);
  assert.match(handoff, /The developer wants the new thread to: carry on/);
});

test('the handoff request says the brief is all the new thread sees', () => {
  const open = craft.buildHandoffPrompt({ focus: '', sourceTitle: 'Upload fixes', workspace: { name: 'shop' }, digest: '' });
  assert.match(open, /sees none of the conversation below/);
  assert.match(open, /carry on with the work that is still open/);
  assert.match(open, /Title: <an imperative name/);
  assert.match(open, /<conversation title="Upload fixes">\n\(No messages yet\.\)\n<\/conversation>/);
});

test('a model reply is cleaned of fences, lead-ins and wrapping quotes', () => {
  assert.equal(craft.cleanEnhanced('```markdown\nFix the cart total.\n```'), 'Fix the cart total.');
  assert.equal(craft.cleanEnhanced("Here's the enhanced prompt:\n\nFix the cart total."), 'Fix the cart total.');
  assert.equal(craft.cleanEnhanced('Improved prompt:\nFix it.'), 'Fix it.');
  assert.equal(craft.cleanEnhanced('"Fix the cart total."'), 'Fix the cart total.');
  // Quotes inside the prompt are the prompt's own.
  assert.equal(craft.cleanEnhanced('"Fix" the "cart"'), '"Fix" the "cart"');
  assert.equal(craft.cleanEnhanced('Fix the cart.\r\nThen test.'), 'Fix the cart.\nThen test.');
});

test('a handoff reply splits into a title and a brief, with fallbacks', () => {
  assert.deepEqual(craft.parseHandoff('Title: Add upload regression test\n\n## Goal\nAdd a test.'), { title: 'Add upload regression test', brief: '## Goal\nAdd a test.' });
  assert.deepEqual(craft.parseHandoff('**Title:** "Fix the cart".\n\nBrief body'), { title: 'Fix the cart', brief: 'Brief body' });
  assert.deepEqual(craft.parseHandoff('Goal: tidy the logs\nMore', 'Clean up logging'), { title: 'Clean up logging', brief: 'Goal: tidy the logs\nMore' });
  assert.equal(craft.parseHandoff('## Goal: tidy the logs\nMore').title, 'tidy the logs');
  assert.equal(craft.parseHandoff('').title, 'Handoff');
  assert.ok(craft.tidyTitle('x'.repeat(200)).length <= 80);
});

test('only a well-formed, successful suggest_thread call becomes a card', () => {
  const brief = 'Fix the flaky upload test in tests/upload.test.ts. It times out under load. Done when it passes ten runs in a row.';
  const call = tool('t1', 'suggest_thread', { title: 'Fix the flaky upload test', brief, reason: 'Unrelated to the cart fix.' });
  assert.deepEqual(craft.threadSuggestionOf(call), { itemId: call.itemId, title: 'Fix the flaky upload test', brief, reason: 'Unrelated to the cart fix.' });
  assert.equal(craft.threadSuggestionOf({ ...call, failureReason: 'Keep the title short.' }), null);
  assert.equal(craft.threadSuggestionOf({ ...call, status: 'failed' }), null);
  assert.equal(craft.threadSuggestionOf({ ...call, args: '{"title": "half' }), null);
  assert.equal(craft.threadSuggestionOf({ ...call, tool: 'edit_file' }), null);
  assert.equal(craft.threadSuggestionOf(tool('t1', 'suggest_thread', { title: ' ', brief })), null);
  assert.equal('reason' in craft.threadSuggestionOf(tool('t1', 'suggest_thread', { title: 'T', brief })), false);
});

test('suggest_thread validates its card and reports that nothing started', async () => {
  const { SUGGEST_THREAD_TOOL: definition, threadSuggestionProblem: problem } = threads;
  const brief = 'Fix the flaky upload test in tests/upload.test.ts; it times out under load. Done when it passes.';
  assert.equal(definition.schema.name, 'suggest_thread');
  assert.equal(definition.kind, 'plan');
  assert.deepEqual(definition.schema.parameters.required, ['title', 'brief']);
  assert.equal(problem({ title: 'Fix the flaky test', brief }), undefined);
  assert.match(problem({ brief }), /title is required/);
  assert.match(problem({ title: 'x'.repeat(81), brief }), /80 characters/);
  assert.match(problem({ title: 'Two\nlines', brief }), /single line/);
  assert.match(problem({ title: 'Short', brief: 'Do it.' }), /complete first message/);
  assert.match(problem({ title: 'Long', brief: 'x'.repeat(12_001) }), /12,000/);
  assert.match(problem({ title: 'Why', brief, reason: 'y'.repeat(241) }), /one sentence/);

  const result = await definition.run('/tmp', { title: '  Fix the flaky test ', brief });
  assert.deepEqual(result.value, { kind: 'thread', title: 'Fix the flaky test' });
  assert.match(render(result.value), /Offered the user a new thread: "Fix the flaky test"\. It has not started/);
  assert.deepEqual(presentationMeta(result.value), { kind: 'thread' });
});

test('suggest_thread is offered to a top-level turn only', () => {
  const registry = new ExtensionRegistry();
  registry.register(threads.threadSuggestionsExtension);
  const context = (delegationDepth) => ({ sessionId: 's', turnId: 't', workspaceRoot: '/tmp', mode: 'build', delegationDepth, workspaceTrusted: true });
  assert.ok(registry.snapshot(context(0)).tools.has('suggest_thread'));
  assert.equal(registry.snapshot(context(1)).tools.has('suggest_thread'), false);
});
