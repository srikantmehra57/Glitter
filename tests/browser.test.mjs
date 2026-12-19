import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { metadataPlugin, STANDALONE_BANNER } from '../packages/glitter-harness/scripts/playwright-metadata.mjs';

const temporary = await mkdtemp(join(tmpdir(), 'glitter-browser-tests-'));
const outfile = join(temporary, 'browser.mjs');
await writeFile(join(temporary, 'entry.ts'), `
  export { BrowserManager, browserExtension, browserViewKey, comparePngBuffers, computeInspectCrop, decodePng, encodePng, formatElementInspectionText, formatPostEditBrowserErrors, formatVisualDiffPrompt, formatVisualDiffText, isSensitiveFieldMeta, isUiFilePath, normalizeBrowserUrl, parseBrowserControl, sanitizeElementInspection } from ${JSON.stringify(resolve('packages/glitter-harness/src/browser.ts'))};
  export { browserResultProduced, lazyBrowserExtension } from ${JSON.stringify(resolve('packages/glitter-harness/src/browser-tool.ts'))};
  export { ExtensionRegistry } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/registry.ts'))};
  export { decide } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/permission/policy.ts'))};
  export { covers, scopesFor } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/permission/grants.ts'))};
  export { anthropicMessages, openAiMessages } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/wire.ts'))};
  export { estimateRequestTokens, fitHistory } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/context.ts'))};
  export { SessionStore } from ${JSON.stringify(resolve('packages/glitter-harness/src/harness/store.ts'))};
  export { browserBoxToOverlay, browserPoint, normalizeBrowserAddress } from ${JSON.stringify(resolve('apps/desktop/src/lib/browser.ts'))};
`);
await build({ entryPoints: [join(temporary, 'entry.ts')], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent', plugins: [metadataPlugin], banner: { js: STANDALONE_BANNER } });
const { BrowserManager, browserExtension, browserViewKey, comparePngBuffers, computeInspectCrop, decodePng, encodePng, formatElementInspectionText, formatPostEditBrowserErrors, formatVisualDiffPrompt, formatVisualDiffText, isSensitiveFieldMeta, isUiFilePath, normalizeBrowserUrl, parseBrowserControl, sanitizeElementInspection, browserResultProduced, lazyBrowserExtension, ExtensionRegistry, decide, covers, scopesFor, anthropicMessages, openAiMessages, estimateRequestTokens, fitHistory, SessionStore, browserBoxToOverlay, browserPoint, normalizeBrowserAddress } = await import(pathToFileURL(outfile).href);

test('browser URLs and control arguments are bounded and closed', () => {
  assert.equal(normalizeBrowserUrl('localhost:3000'), 'http://localhost:3000/');
  assert.equal(normalizeBrowserAddress('127.0.0.1:5173/path'), 'http://127.0.0.1:5173/path');
  for (const url of ['file:///tmp/a', 'javascript:alert(1)', 'data:text/html,hello', 'https://user:pass@example.com']) assert.throws(() => normalizeBrowserUrl(url));
  assert.equal(parseBrowserControl({ action: 'type', ref: 'e2', text: '' }).request.text, '');
  assert.equal(parseBrowserControl({ action: 'click', x: 20, y: 30 }).request.x, 20);
  assert.equal(parseBrowserControl({ action: 'click', ref: 'f1e3' }).request.ref, 'f1e3');
  assert.match(parseBrowserControl({ action: 'click' }).error, /requires a ref, selector/);
  assert.match(parseBrowserControl({ action: 'evaluate' }).error, /supported browser action/);
  assert.match(parseBrowserControl({ action: 'snapshot', script: '1' }).error, /Unknown browser argument/);
  assert.match(parseBrowserControl({ action: 'resize', width: 20, height: 200 }).error, /between 320 and 2560/);
});

test('the browser extension registers without launching and marks read versus control subjects', () => {
  const manager = new BrowserManager(() => {});
  const registry = new ExtensionRegistry();
  registry.register(browserExtension(manager));
  const turn = registry.snapshot({ sessionId: 'h-1', turnId: 't', workspaceRoot: '/workspace', mode: 'build', delegationDepth: 0 });
  assert.ok(turn.tools.has('browser'));
  assert.match(turn.prompt.stable.join('\n'), /untrusted evidence/);
  assert.deepEqual(manager.subject('/workspace', { action: 'snapshot' }), { kind: 'browser', control: false, origin: '' });
  assert.deepEqual(manager.subject('/workspace', { action: 'navigate', url: 'localhost:3000' }), { kind: 'browser', control: true, origin: 'http://localhost:3000' });
});

test('browser views are keyed per thread, and each turn gets its own tool definition', () => {
  assert.equal(browserViewKey('/repo'), '/repo');
  assert.equal(browserViewKey('/repo', null), '/repo');
  assert.notEqual(browserViewKey('/repo', 'h-1'), browserViewKey('/repo', 'h-2'));
  assert.equal(browserViewKey('/repo', 'h-1'), browserViewKey('/repo', 'h-1'));
  const manager = new BrowserManager(() => {});
  const registry = new ExtensionRegistry();
  registry.register(browserExtension(manager));
  const first = registry.snapshot({ sessionId: 'h-1', turnId: 't1', workspaceRoot: '/repo', mode: 'build', delegationDepth: 0 });
  const second = registry.snapshot({ sessionId: 'h-2', turnId: 't1', workspaceRoot: '/repo', mode: 'build', delegationDepth: 0 });
  assert.notEqual(first.tools.get('browser'), second.tools.get('browser'), 'each turn builds its own browser tool');
  assert.deepEqual(manager.subject('/repo', { action: 'snapshot' }, 'h-1'), { kind: 'browser', control: false, origin: '' });
});

test('delegated Build tool targets its visible thread and expires on workspace revocation', async () => {
  const manager = new BrowserManager(() => {});
  const registry = new ExtensionRegistry();
  registry.register(browserExtension(manager, () => 'h-parent'));
  const context = { sessionId: 'h-child', turnId: 't', workspaceRoot: '/repo', mode: 'build', delegationDepth: 1 };
  const browser = registry.snapshot(context).tools.get('browser');
  const original = manager.control.bind(manager);
  manager.control = (root, input, options) => {
    assert.equal(options.sessionId, 'h-parent');
    return original(root, input, options);
  };
  assert.match((await browser.run('/repo', { action: 'close' })).value.text, /Browser closed/);
  assert.equal(registry.snapshot({ ...context, mode: 'plan' }).tools.has('browser'), false);
  await manager.closeWorkspace('/repo');
  await assert.rejects(browser.run('/repo', { action: 'close' }), /access changed/);
});

test('browser control asks per origin in Ask and Auto, with read-only and full-access paths', () => {
  const subject = { kind: 'browser', control: true, origin: 'http://localhost:3000' };
  for (const mode of ['onRequest', 'promptUnmatched', 'guarded']) {
    const verdict = decide({ kind: 'browser', subject, mode, planMode: false, grants: [] });
    assert.equal(verdict.kind, 'ask', mode);
    assert.deepEqual(verdict.scopes[0].grant, { kind: 'browser', origin: subject.origin });
  }
  const grants = [{ kind: 'browser', origin: subject.origin }];
  assert.equal(covers(grants, subject), true);
  assert.equal(covers(grants, { ...subject, origin: 'https://example.com' }), false);
  assert.equal(scopesFor(subject)[0].scopeLabel, `Browser on ${subject.origin}`);
  assert.equal(decide({ kind: 'browser', subject, mode: 'guarded', planMode: false, grants }).kind, 'allow');
  assert.equal(decide({ kind: 'browser', subject, mode: 'allowAll', planMode: false, grants: [] }).kind, 'allow');
  assert.equal(decide({ kind: 'browser', subject, mode: 'guarded', planMode: true, grants: [] }).kind, 'deny');
  assert.equal(decide({ kind: 'browser', subject: { ...subject, control: false }, mode: 'denyUnmatched', planMode: true, grants: [] }).kind, 'allow');
});

test('pointer mapping accounts for letterboxing and browser scaling', () => {
  assert.deepEqual(browserPoint(300, 200, { left: 100, top: 50, width: 400, height: 300 }, { width: 800, height: 600 }), { x: 400, y: 300, scale: 0.5 });
  assert.deepEqual(browserPoint(150, 200, { left: 100, top: 50, width: 400, height: 300 }, { width: 800, height: 600 }), { x: 100, y: 300, scale: 0.5 });
  assert.equal(browserPoint(99, 50, { left: 100, top: 50, width: 400, height: 300 }, { width: 800, height: 600 }), null);
  assert.equal(browserPoint(0, 0, { left: 0, top: 0, width: 0, height: 100 }, { width: 800, height: 600 }), null);
  assert.deepEqual(browserBoxToOverlay({ x: 100, y: 200, width: 120, height: 40 }, { width: 400, height: 300 }, { width: 800, height: 600 }), { left: 50, top: 100, width: 60, height: 20 });
  assert.deepEqual(browserBoxToOverlay({ x: -20, y: 580, width: 80, height: 40 }, { width: 400, height: 300 }, { width: 800, height: 600 }), { left: 0, top: 290, width: 30, height: 10 });
  assert.equal(browserBoxToOverlay({ x: 900, y: 100, width: 50, height: 20 }, { width: 400, height: 300 }, { width: 800, height: 600 }), null);
});

test('element inspection parsing stays read-only across Plan and Build and sanitizes sensitive DOM, tokens, and crops', () => {
  assert.equal(parseBrowserControl({ action: 'inspect', x: 120, y: 240 }).request.action, 'inspect');
  assert.equal(parseBrowserControl({ action: 'inspect', selector: '#save-btn' }).request.selector, '#save-btn');
  assert.match(parseBrowserControl({ action: 'inspect' }).error, /inspect requires a ref, selector, or both x and y/);

  const manager = new BrowserManager(() => {});
  const subject = manager.subject('/repo', { action: 'inspect', x: 10, y: 20 });
  assert.deepEqual(subject, { kind: 'browser', control: false, origin: '' });
  assert.equal(decide({ kind: 'browser', subject, mode: 'denyUnmatched', planMode: true, grants: [] }).kind, 'allow');
  assert.equal(decide({ kind: 'browser', subject, mode: 'guarded', planMode: false, grants: [] }).kind, 'allow');

  assert.equal(isSensitiveFieldMeta({ type: 'password' }), true);
  assert.equal(isSensitiveFieldMeta({ name: 'cardNumber', autocomplete: 'cc-number' }), true);
  assert.equal(isSensitiveFieldMeta({ name: 'searchQuery', type: 'text' }), false);

  const sanitized = sanitizeElementInspection({
    url: 'https://user:pass@localhost:3000/checkout?token=secret-jwt&tab=billing',
    title: 'Checkout',
    tag: 'form',
    selector: '#checkout-form',
    role: 'form',
    accessibleName: 'Payment details',
    textPreview: 'Card 4111 2222 3333 4444 total $20',
    box: { x: 40, y: 60, width: 200, height: 80 },
    styles: { display: 'flex', color: 'rgb(17, 24, 39)' },
    domSnippet: '<form onclick="alert(1)"><script>steal()</script><input type="password" value="hunter2"><input name="cvc" value="999"><button>Pay</button></form>',
    componentHint: 'CheckoutPage > SubmitButton',
    sourceHint: 'src/CheckoutPage.tsx:42',
    consoleErrors: [{ level: 'error', text: 'Authorization: Bearer sk-test-secret-12345678901234', location: 'https://localhost:3000/app.js?api_key=abc123' }],
    networkErrors: [{ method: 'POST', url: 'https://localhost:3000/api/pay?access_token=topsecret', status: 500, detail: 'Internal Server Error' }],
  });

  assert.doesNotMatch(sanitized.url, /secret-jwt|user:pass/);
  assert.match(sanitized.url, /tab=billing/);
  assert.doesNotMatch(sanitized.domSnippet, /<script|onclick=|hunter2|999/);
  assert.match(sanitized.domSnippet, /value="\[masked\]"/);
  assert.doesNotMatch(sanitized.textPreview, /4111 2222 3333 4444/);
  assert.doesNotMatch(sanitized.consoleErrors[0].text, /sk-test-secret/);
  assert.doesNotMatch(sanitized.consoleErrors[0].location, /abc123/);
  assert.doesNotMatch(sanitized.networkErrors[0].url, /topsecret/);

  const crop = computeInspectCrop({ x: 40, y: 60, width: 100, height: 30 }, { width: 1100, height: 760 });
  assert.deepEqual(crop, { x: 0, y: 0, width: 240, height: 160 });
  assert.equal(computeInspectCrop({ x: -100, y: -100, width: 20, height: 20 }, { width: 1100, height: 760 }), undefined);

  const formatted = formatElementInspectionText(sanitized);
  assert.match(formatted, /@element <#checkout-form>/);
  assert.match(formatted, /CheckoutPage > SubmitButton \(src\/CheckoutPage\.tsx:42\)/);
  assert.match(formatted, /untrusted UI evidence/);
});

test('pure-Node PNG codec and visual regression differ compute pixel diffs, merged regions, and caps', () => {
  const solid = (width, height, r, g, b, rect) => {
    const rgba = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = (y * width + x) * 4;
        const hit = rect && x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;
        rgba[i] = hit ? 240 : r;
        rgba[i + 1] = hit ? 20 : g;
        rgba[i + 2] = hit ? 20 : b;
        rgba[i + 3] = 255;
      }
    }
    return encodePng(width, height, rgba);
  };

  const beforePng = solid(64, 48, 240, 240, 240);
  const decoded = decodePng(beforePng);
  assert.equal(decoded.width, 64);
  assert.equal(decoded.height, 48);

  const identical = comparePngBuffers(beforePng, solid(64, 48, 240, 240, 240));
  assert.equal(identical.changedPixels, 0);
  assert.equal(identical.diffPercent, 0);
  assert.equal(identical.changedRegions.length, 0);
  assert.equal(identical.diffPng, undefined);

  const afterPng = solid(64, 48, 240, 240, 240, { x: 16, y: 16, w: 16, h: 16 });
  const changed = comparePngBuffers(beforePng, afterPng);
  assert.equal(changed.dimensionsChanged, false);
  assert.equal(changed.changedPixels, 256);
  assert.equal(changed.totalPixels, 64 * 48);
  assert.ok(changed.changedRegions.length === 1);
  assert.deepEqual(changed.changedRegions[0], { x: 16, y: 16, width: 16, height: 16, changedPixels: 256 });
  assert.ok(changed.diffPng instanceof Buffer);
  const heatmap = decodePng(changed.diffPng);
  assert.equal(heatmap.width, 64);
  assert.equal(heatmap.height, 48);

  const resized = comparePngBuffers(beforePng, solid(80, 48, 240, 240, 240));
  assert.equal(resized.dimensionsChanged, true);
  assert.equal(resized.width, 80);
  assert.equal(resized.changedPixels, 16 * 48);
  assert.ok(resized.diffPng);

  assert.throws(() => decodePng(Buffer.from('not-a-png')), /Invalid PNG/);
});

test('visualBaseline and visualDiff stay read-only across Plan/Build, detect UI paths, and hook lifecycle safely', async () => {
  assert.equal(parseBrowserControl({ action: 'visualBaseline' }).request.action, 'visualBaseline');
  assert.equal(parseBrowserControl({ action: 'visualDiff' }).request.action, 'visualDiff');

  const manager = new BrowserManager(() => {});
  for (const action of ['visualBaseline', 'visualDiff']) {
    const subject = manager.subject('/repo', { action });
    assert.deepEqual(subject, { kind: 'browser', control: false, origin: '' });
    assert.equal(decide({ kind: 'browser', subject, mode: 'denyUnmatched', planMode: true, grants: [] }).kind, 'allow');
    assert.equal(decide({ kind: 'browser', subject, mode: 'guarded', planMode: false, grants: [] }).kind, 'allow');
  }

  assert.equal(isUiFilePath('apps/desktop/src/components/Button.tsx'), true);
  assert.equal(isUiFilePath('src/styles/app.css'), true);
  assert.equal(isUiFilePath('apps/desktop/src/components/Button.test.tsx'), false);
  assert.equal(isUiFilePath('packages/glitter-harness/src/browser.ts'), false);
  assert.equal(isUiFilePath('apps/desktop/src-tauri/src/lib.rs'), false);

  const sampleDiff = {
    id: 'vd-1',
    workspaceRoot: '/repo',
    sessionId: 'h-1',
    url: 'https://user:pass@localhost:3000/?token=secret-jwt&view=home',
    beforeUrl: 'http://localhost:3000/',
    title: 'Home Bearer sk-secret-123456789012345',
    viewport: { width: 1100, height: 760 },
    beforeViewport: { width: 1100, height: 760 },
    capturedAt: '2026-12-16T00:00:00.000Z',
    beforeCapturedAt: '2026-12-16T00:00:00.000Z',
    editedFiles: ['src/App.tsx'],
    width: 1100,
    height: 760,
    dimensionsChanged: false,
    totalPixels: 836000,
    changedPixels: 12000,
    diffPercent: 1.44,
    changedRegions: [{ x: 16, y: 24, width: 200, height: 60, changedPixels: 12000 }],
    newConsoleErrors: [{ level: 'pageerror', text: 'Uncaught ReferenceError sk-secret-123456789012345' }],
    newNetworkErrors: [{ method: 'GET', url: 'http://localhost:3000/api?api_key=topsecret', status: 500, detail: 'Error' }],
    hasRegression: true,
    beforeImage: { type: 'image', mediaType: 'image/jpeg', data: 'YmVmb3Jl' },
    afterImage: { type: 'image', mediaType: 'image/jpeg', data: 'YWZ0ZXI=' },
    diffImage: { type: 'image', mediaType: 'image/png', data: 'ZGlmZg==' },
  };
  const report = formatVisualDiffText(sampleDiff);
  assert.match(report, /1\.44%/);
  assert.match(report, /untrusted browser evidence/);
  assert.doesNotMatch(report, /secret-jwt|sk-secret|topsecret|user:pass/);

  const prompt = formatVisualDiffPrompt(sampleDiff);
  assert.match(prompt, /Review and fix/);
  assert.doesNotMatch(prompt, /secret-jwt|sk-secret|topsecret/);

  const postErr = formatPostEditBrowserErrors(sampleDiff.url, sampleDiff.newConsoleErrors, sampleDiff.newNetworkErrors);
  assert.match(postErr, /New browser errors detected/);
  assert.match(postErr, /visualDiff/);

  const produced = browserResultProduced({ state: { status: 'ready', url: 'http://localhost:3000', title: 'Home', viewport: { width: 1100, height: 760 } }, text: report, visualDiff: sampleDiff });
  assert.equal(produced.images?.length, 2);
  assert.equal(produced.images?.[0].data, 'YWZ0ZXI=');
  assert.equal(produced.images?.[1].data, 'ZGlmZg==');

  let loadCalls = 0;
  let loadedManager = null;
  const calls = [];
  const registry = new ExtensionRegistry();
  registry.register(lazyBrowserExtension(
    async () => { loadCalls += 1; return loadedManager; },
    () => loadedManager,
  ));
  const turnUnloaded = registry.snapshot({ sessionId: 'h-1', turnId: 't-1', workspaceRoot: '/repo', mode: 'build', delegationDepth: 0 });
  await turnUnloaded.runHook('turnStarted', { context: turnUnloaded.context });
  assert.equal(loadCalls, 0);

  loadedManager = {
    currentOrigin: () => '',
    control: async () => ({ state: { status: 'closed', url: '', title: '', viewport: { width: 1100, height: 760 } }, text: '' }),
    onTurnStart: (root, sessionId, turnId) => calls.push(['start', root, sessionId, turnId]),
    recordUiEdit: (root, sessionId, turnId, path) => calls.push(['edit', root, sessionId, turnId, path]),
    onTurnComplete: (root, sessionId, turnId) => calls.push(['complete', root, sessionId, turnId]),
  };
  const turnLoaded = registry.snapshot({ sessionId: 'h-1', turnId: 't-2', workspaceRoot: '/repo', mode: 'build', delegationDepth: 0 });
  await turnLoaded.runHook('turnStarted', { context: turnLoaded.context });
  await turnLoaded.runHook('toolFinished', { context: turnLoaded.context, call: { id: 'c1', name: 'write_file', input: {} }, outcome: { output: '', value: { kind: 'diff', path: 'README.md', oldText: '', newText: '' }, presentation: { kind: 'diff' } } });
  await turnLoaded.runHook('toolFinished', { context: turnLoaded.context, call: { id: 'c2', name: 'write_file', input: {} }, outcome: { output: '', value: { kind: 'diff', path: 'src/App.tsx', oldText: '', newText: '' }, presentation: { kind: 'diff' } } });
  await turnLoaded.runHook('turnFinished', { context: turnLoaded.context, outcome: { kind: 'completed', params: { terminal: 'completed' } } });
  assert.deepEqual(calls, [
    ['start', '/repo', 'h-1', 't-2'],
    ['edit', '/repo', 'h-1', 't-2', 'src/App.tsx'],
    ['complete', '/repo', 'h-1', 't-2'],
  ]);
});

test('tool screenshots use Anthropic image blocks and a following OpenAI image message', () => {
  const image = { type: 'image', mediaType: 'image/jpeg', data: 'aW1n' };
  const messages = [
    { role: 'assistant', text: '', toolCalls: [{ id: 'call-1', name: 'browser', input: { action: 'screenshot' } }] },
    { role: 'tool', results: [{ id: 'call-1', name: 'browser', output: 'Screenshot captured.', images: [image] }] },
  ];
  const anthropic = anthropicMessages(messages);
  const result = anthropic.at(-1).content[0];
  assert.equal(result.type, 'tool_result');
  assert.equal(result.content[0].type, 'text');
  assert.deepEqual(result.content[1], { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'aW1n' } });
  const openAi = openAiMessages({ stable: '', volatile: '' }, messages);
  const toolAt = openAi.findIndex((message) => message.role === 'tool');
  assert.equal(openAi[toolAt].content, 'Screenshot captured.');
  assert.equal(openAi[toolAt + 1].role, 'user');
  assert.equal(openAi[toolAt + 1].content[1].type, 'image_url');
  assert.match(openAi[toolAt + 1].content[1].image_url.url, /^data:image\/jpeg;base64,aW1n$/);
});

test('tool images count toward context and are omitted explicitly under pressure and on disk', async () => {
  const image = { type: 'image', mediaType: 'image/jpeg', data: 'aW1n' };
  const message = { role: 'tool', results: [{ id: 'call-1', name: 'browser', output: 'Screenshot captured.', images: [image] }] };
  assert.ok(estimateRequestTokens({ system: { stable: '', volatile: '' }, messages: [message], tools: [] }) > 1_100);
  const fitted = fitHistory({ messages: [message], budget: 50 });
  assert.equal(fitted.trimmed, true);
  assert.equal(fitted.messages[0].results[0].images, undefined);
  assert.match(fitted.messages[0].results[0].output, /image omitted to fit/);
  const store = new SessionStore(join(temporary, 'session-store'));
  await store.create({ sessionId: 'h-browser1', workspaceRoot: '/workspace', title: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  await store.append('h-browser1', [{ type: 'message', message }]);
  const restored = await store.read('h-browser1');
  assert.equal(restored.messages[0].results[0].images, undefined);
  assert.match(restored.messages[0].results[0].output, /omitted from saved history/);
});

/** Opt-in live verification: npm test does not require a browser installation. */
test('standalone bundled bridge navigates, interacts, captures and closes a real Chromium page', { skip: process.env.GLITTER_BROWSER_LIVE_TEST !== '1', timeout: 90_000 }, async () => {
  const html = `<!doctype html><title>Browser smoke</title><style>body{font:20px sans-serif;padding:40px;background:#f7f3ee}input,button{font:inherit;padding:10px;margin:6px}#out{color:#175f3a}</style><label for="name">Name</label><input id="name" aria-label="Name"><button id="go">Go</button><h1 id="out">Ready</h1><script>document.getElementById('go').onclick=()=>{document.getElementById('out').textContent='Hello '+document.getElementById('name').value;console.error('smoke-console')}</script>`;
  const server = createServer((_request, response) => { response.writeHead(200, { 'content-type': 'text/html' }); response.end(html); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const isolated = join(temporary, 'standalone');
  await mkdir(isolated, { recursive: true });
  await copyFile(resolve('packages/glitter-harness/dist/index.js'), join(isolated, 'index.js'));
  const child = spawn(process.execPath, [join(isolated, 'index.js')], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, GLITTER_NATIVE_BROWSER_CHECK: '', GLITTER_BROWSER_BIN: process.env.GLITTER_BROWSER_TEST_BIN ?? '', GLITTER_BROWSER_SHA256: '' } });
  child.stderr.on('data', () => {});
  const pending = new Map();
  const events = [];
  let buffer = '';
  let next = 0;
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    for (;;) {
      const at = buffer.indexOf('\n');
      if (at < 0) break;
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (!line) continue;
      const message = JSON.parse(line);
      if (message.type === 'event') { events.push(message); continue; }
      const waiter = pending.get(message.id);
      if (waiter) {
        pending.delete(message.id);
        if (message.ok) waiter.resolve(message.result);
        else waiter.reject(new Error(message.error));
      }
    }
  });
  function request(method, params) {
    const id = `browser-${++next}`;
    const result = new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      setTimeout(() => { if (pending.delete(id)) reject(new Error(`Timed out: ${method}`)); }, 30_000).unref();
    });
    child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    return result;
  }
  const root = '/tmp/glitter-browser-live';
  const sessionId = 'h-browser-first';
  try {
    const address = server.address();
    const url = `http://127.0.0.1:${address.port}/`;
    const scope = { workspaceRoot: root, sessionId };
    const opened = await request('browserOpen', { ...scope, url, width: 900, height: 700 });
    assert.equal(opened.state.status, 'ready');
    assert.match(opened.text, /HTTP 200/);
    const snapshot = await request('browserControl', { ...scope, action: 'snapshot' });
    const inputRef = snapshot.text.split('\n').find((line) => line.includes('textbox') && line.includes('Name'))?.match(/\[ref=([^\]]+)\]/)?.[1];
    const buttonRef = snapshot.text.split('\n').find((line) => line.includes('button') && line.includes('Go'))?.match(/\[ref=([^\]]+)\]/)?.[1];
    assert.ok(inputRef && buttonRef, snapshot.text);
    await request('browserControl', { ...scope, action: 'type', ref: inputRef, text: 'Glitter' });
    await request('browserControl', { ...scope, action: 'click', ref: buttonRef });
    const after = await request('browserControl', { ...scope, action: 'snapshot' });
    assert.match(after.text, /Hello Glitter/);
    const screenshot = await request('browserControl', { ...scope, action: 'screenshot' });
    assert.ok(screenshot.image?.data.length > 1_000);
    assert.ok(!screenshot.text.includes(screenshot.image.data), 'base64 never enters text output');
    const logs = await request('browserControl', { ...scope, action: 'console' });
    assert.match(logs.text, /smoke-console/);
    const before = events.filter((event) => event.event === 'browserFrame').length;
    await request('browserControl', { ...scope, action: 'setStreaming', stream: true });
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.ok(events.filter((event) => event.event === 'browserFrame').length > before, 'live panel receives frames');
    await request('browserControl', { ...scope, action: 'setStreaming', stream: false });
    const second = { workspaceRoot: root, sessionId: 'h-browser-second' };
    const other = { workspaceRoot: `${root}-other`, sessionId };
    await request('browserOpen', { ...second, url });
    const untouched = await request('browserControl', { ...second, action: 'snapshot' });
    assert.doesNotMatch(untouched.text, /Hello Glitter/);
    await request('browserOpen', { ...other, url });
    await request('browserCloseWorkspace', { workspaceRoot: root });
    for (const page of [scope, second]) {
      const closed = await request('browserControl', { ...page, action: 'state' });
      assert.equal(closed.state.status, 'closed');
    }
    const stillOpen = await request('browserControl', { ...other, action: 'state' });
    assert.equal(stillOpen.state.status, 'ready');
    child.stdin.end();
    await Promise.race([once(child, 'exit'), new Promise((_, reject) => setTimeout(() => reject(new Error('Bridge did not shut down')), 5_000))]);
  } finally {
    if (child.exitCode === null) child.kill('SIGKILL');
    server.close();
  }
});
