import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const temporary = await mkdtemp(join(tmpdir(), 'muse-regressions-'));
after(() => rm(temporary, { recursive: true, force: true }));
let sequence = 0;
async function bundle(entry, replacements = {}) {
  const outfile = join(temporary, `${sequence++}.mjs`);
  await build({ entryPoints: [resolve(entry)], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent',
    plugins: [{ name: 'test-boundaries', setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path, importer }) => {
        // A store slice in lib/slices/ names lib/ modules one level up; it gets the same stub.
        const sliced = /[\\/]lib[\\/]slices[\\/]/.test(importer) && path.startsWith('../') ? posix.normalize(`slices/${path}`) : path;
        const key = sliced === path || sliced.startsWith('.') ? sliced : `./${sliced}`;
        return Object.hasOwn(replacements, key) ? { path: key, namespace: 'test-boundary' } : undefined;
      });
      builder.onLoad({ filter: /.*/, namespace: 'test-boundary' }, ({ path }) => ({ contents: replacements[path] }));
    } }],
  });
  return import(pathToFileURL(outfile).href);
}
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const { SettingsPersistence } = await bundle('apps/desktop/src/lib/settingsPersistence.ts');
const { DEFAULT_SETTINGS, THINKING_ORBS } = await bundle('apps/desktop/src/lib/types.ts');
function persistenceFixture(saved = {}) {
  const state = { saved, writes: [], failSave: false, failKey: false, keptKeys: [] };
  const persistence = new SettingsPersistence({
    get: async () => state.saved,
    set: async (_, value) => { state.buffer = value; },
    save: async () => { if (state.failSave) throw new Error('disk full'); state.saved = state.buffer; state.writes.push('settings'); },
  }, async (value) => { if (state.failKey) throw new Error('keychain locked'); state.keptKeys.push(value); });
  return { state, persistence };
}

test('thinking orb choices survive saving and loading, and older or malformed settings use automatic', async () => {
  const { persistence } = persistenceFixture();
  assert.equal((await persistence.load()).thinkingOrb, 'auto');
  for (const thinkingOrb of THINKING_ORBS) {
    await persistence.save({ ...DEFAULT_SETTINGS, thinkingOrb });
    assert.equal((await persistence.load()).thinkingOrb, thinkingOrb);
  }
  for (const thinkingOrb of ['unknown-orb', null, 7, {}]) {
    assert.equal((await persistenceFixture({ thinkingOrb }).persistence.load()).thinkingOrb, 'auto');
  }
});

test('settings from the Muse CLI and the agent CLIs are dropped from the saved document on load', async () => {
  const { state, persistence } = persistenceFixture({ theme: 'light', museBin: '/bin/muse', museApiKey: 'plain-text-key', museAuthMode: 'apiKey', enabledAgents: { opencode: true }, acpUnisolatedConsent: true, defaultAgentId: 'grok', futureSetting: 1 });
  const loaded = await persistence.load();
  assert.equal(loaded.theme, 'light');
  assert.ok(!('museApiKey' in loaded) && !('enabledAgents' in loaded));
  assert.deepEqual(state.keptKeys, ['plain-text-key'], 'the legacy key is secured before its plaintext copy is removed');
  assert.deepEqual(state.writes, ['settings'], 'the cleaned document is written once');
  assert.ok(!('museApiKey' in state.saved) && !('museBin' in state.saved) && !('defaultAgentId' in state.saved));
  assert.equal(state.saved.futureSetting, 1, 'unknown newer settings are still kept');
  await persistenceFixture({ theme: 'dark' }).persistence.load();
});

test('a legacy key remains in settings if keychain migration fails', async () => {
  const { state, persistence } = persistenceFixture({ museApiKey: 'only-copy', theme: 'dark' });
  state.failKey = true;
  await assert.rejects(persistence.load(), /keychain locked/);
  assert.equal(state.saved.museApiKey, 'only-copy');
  await persistence.save(DEFAULT_SETTINGS);
  assert.equal(state.saved.museApiKey, 'only-copy', 'a later settings save cannot discard the only copy');
});

test('a previously disabled shell keeps the Terminal pane disabled', async () => {
  const { state, persistence } = persistenceFixture({ disableShell: true });
  assert.equal((await persistence.load()).disableTerminal, true);
  assert.equal(state.saved.disableTerminal, true);
  assert.ok(!('disableShell' in state.saved));
  const explicit = persistenceFixture({ disableShell: true, disableTerminal: false });
  assert.equal((await explicit.persistence.load()).disableTerminal, false, 'the new preference takes precedence');
});

test('F3.3: retired model switches become durable import exclusions and an unacknowledged notice', async () => {
  const { state, persistence } = persistenceFixture({
    hiddenModels: ['harness|anthropic|anthropic/claude-hidden', 'harness|openrouter|openrouter/anthropic/claude-x', 'muse||old-model'],
    hiddenProviders: ['harness:openai', 'opencode:'],
    defaultModel: 'anthropic/claude-hidden',
  });
  const expected = {
    models: ['anthropic/claude-hidden', 'openrouter/anthropic/claude-x'],
    providers: ['openai'],
    acknowledged: false,
  };
  assert.deepEqual((await persistence.load()).modelLibraryMigration, expected);
  assert.deepEqual(state.saved.modelLibraryMigration, expected);
  assert.ok(!('hiddenModels' in state.saved) && !('hiddenProviders' in state.saved));
  await persistence.save({ ...DEFAULT_SETTINGS, modelLibraryMigration: { ...expected, acknowledged: true } });
  assert.deepEqual((await persistence.load()).modelLibraryMigration, { ...expected, acknowledged: true });
  assert.equal(state.saved.modelLibraryMigration.acknowledged, true);
  assert.deepEqual((await persistenceFixture({ hiddenModels: [], hiddenProviders: [] }).persistence.load()).modelLibraryMigration, { models: [], providers: [], acknowledged: true });
});

test('F3.3: new installs need no notice, and already-upgraded settings get one honest review notice', async () => {
  assert.equal((await persistenceFixture().persistence.load()).modelLibraryMigration.acknowledged, true);
  const { persistence, state } = persistenceFixture({ theme: 'dark' });
  const loaded = await persistence.load();
  assert.deepEqual(loaded.modelLibraryMigration, { models: [], providers: [], acknowledged: false });
  await persistence.save({ ...loaded, modelLibraryMigration: { ...loaded.modelLibraryMigration, acknowledged: true } });
  assert.equal((await persistence.load()).modelLibraryMigration.acknowledged, true);
  assert.equal(state.saved.modelLibraryMigration.acknowledged, true);
});

test('F3.3: a failed unrelated key migration cannot discard model exclusions on a later save', async () => {
  const { state, persistence } = persistenceFixture({ museApiKey: 'only-copy', hiddenProviders: ['harness:openai'] });
  state.failKey = true;
  await assert.rejects(persistence.load(), /keychain locked/);
  await persistence.save(DEFAULT_SETTINGS);
  assert.deepEqual(state.saved.modelLibraryMigration, { models: [], providers: ['openai'], acknowledged: false });
});

test('F3.3: a failed migration save leaves the old preferences available for retry', async () => {
  const { state, persistence } = persistenceFixture({ hiddenProviders: ['harness:openai'] });
  state.failSave = true;
  await assert.rejects(persistence.load(), /disk full/);
  assert.deepEqual(state.saved.hiddenProviders, ['harness:openai']);
  state.failSave = false;
  assert.deepEqual((await persistence.load()).modelLibraryMigration, { models: [], providers: ['openai'], acknowledged: false });
});

const nativeReplacements = {
  '@tauri-apps/api/core': 'export const invoke=(...args)=>globalThis.testInvoke(...args);',
  '@tauri-apps/api/event': 'export const listen=async (_,handler)=>{globalThis.nativeEvent=handler;return ()=>{}};',
};
async function frontendBridge() {
  globalThis.window = { __TAURI_INTERNALS__: {}, setTimeout, clearTimeout };
  return bundle('apps/desktop/src/lib/bridge.ts', nativeReplacements);
}
test('intentional restart retains start request, invalidates old operations, and accepts success', async () => {
  const { bridge } = await frontendBridge();
  const requests = [];
  globalThis.testInvoke = async (_, args) => { requests.push(args); };
  const pendingTurn = bridge('sendTurn').then(() => 'unexpected', error => error.message);
  const restart = bridge('startHost');
  await new Promise(setImmediate);
  globalThis.nativeEvent({ payload: { type: 'event', event: 'hostStopping', payload: {} } });
  const request = requests.find(item => item.method === 'startHost');
  globalThis.nativeEvent({ payload: { id: request.id, ok: true, result: { server: 'replacement' } } });
  assert.match(await pendingTurn, /connection closed/);
  assert.deepEqual(await restart, { server: 'replacement' });
});
test('unexpected host death rejects a pending restart too', async () => {
  const { bridge } = await frontendBridge();
  globalThis.testInvoke = async () => {};
  const result = assert.rejects(bridge('startHost'), /connection closed/);
  await new Promise(setImmediate);
  globalThis.nativeEvent({ payload: { type: 'event', event: 'hostExit', payload: {} } });
  await result;
});

// ENG-QUAL-002: one malformed event or buggy handler must not escape the
// listener and silently desync every handler that follows it.
test('a throwing bridge event handler is logged and cannot poison the stream', async () => {
  const bridgeModule = await frontendBridge();
  globalThis.testInvoke = async () => {};
  const seen = [];
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { warnings.push(args.join(' ')); };
  try {
    bridgeModule.onBridgeEvent(() => { throw new Error('handler bug'); });
    bridgeModule.onBridgeEvent((event) => { seen.push(event); });
    await new Promise(setImmediate);
    globalThis.nativeEvent({ payload: { type: 'event', event: 'sessionStatus', payload: { sessionId: 's', status: 'idle' } } });
    globalThis.nativeEvent({ payload: { type: 'event', event: 'sessionTitle', payload: { sessionId: 's', title: 'x' } } });
  } finally {
    console.warn = originalWarn;
  }
  assert.deepEqual(seen, ['sessionStatus', 'sessionTitle'], 'the stream survives and later handlers still run');
  assert.ok(warnings.some((line) => line.includes('bridge.event.handler_failed')), 'the dropped event is diagnosable in the log');
});

const storeReplacements = {
  './bridge': `export const credentialGet=async()=>globalThis.testInvoke ? globalThis.testInvoke('credential_get') : null;
    export const credentialSet=async(value)=>{ if (globalThis.testInvoke) return globalThis.testInvoke('credential_set',{value}); };
    export const acpConsentGet=async()=>globalThis.testInvoke ? globalThis.testInvoke('acp_isolation_consent_get') : false;
    export const acpConsentSet=async(consented)=>{ if (globalThis.testInvoke) return globalThis.testInvoke('acp_isolation_consent_set',{consented}); };
    export const openLogFolder=async()=>globalThis.testInvoke ? globalThis.testInvoke('open_log_folder') : '/preview/logs/app.log';
    export const providerKeysGet=async(ids)=>ids.map((id)=>({id,configured:false,keyHint:null,baseUrl:null}));
    export const providerKeySet=async(ids)=>ids.map((id)=>({id,configured:false,keyHint:null,baseUrl:null}));
    export const mcpOAuthStatus=async()=>[];
    export const mcpOAuthDisconnect=async()=>[];
    export const openUrl=async()=>{};
    export const modelLibraryList=async()=>({entries:[]});
    export const modelLibraryPut=async(entry)=>({entries:[]});
    export const modelLibraryRemove=async(modelId)=>({entries:[]});
    export const listProviderModels=async(providerId)=>({models:[]});
    export const persistStoreDocument=async(...args)=>globalThis.persistStoreDocument?.(...args);
    export const preserveLegacyMuseKey=async()=>{};
    export const repairStoreDocument=async()=>globalThis.storeRepair ?? {status:'ok'};
    export const bridge=(...args)=>globalThis.storeBridge(...args);
    export const gitReview=async(...args)=>globalThis.readReview?.(...args) ?? {files:[],diff:"",truncated:false};
    export const gitSnapshot=(grantId)=>globalThis.readGit(grantId);
    export const gitGraph=async(...args)=>globalThis.readGitGraph?.(...args) ?? {graph:'',truncated:false};
    export const verifyGrants=async()=>[];export const listSessionsNative=async()=>null;export const removeGrant=async()=>{};
    export const onBridgeEvent=(handler)=>{globalThis.storeEvent=handler;return ()=>{}};
    export const onWindowCloseRequested=()=>()=>{};
    export const pickFolder=async()=>null;export const mockThreads=()=>[];
    export const readDroppedPaths=async()=>globalThis.droppedPaths ?? [];
    export const agentIdentities=async()=>[];export const confirmAgentBin=async()=>{throw new Error('preview')};
    export const gitDiscardFiles=async()=>globalThis.discardedGit;export const gitDiscardAll=async()=>globalThis.discardedGit;
    export const gitDiscardHunk=async(...args)=>{globalThis.hunkCalls.push(args);return globalThis.discardedGit;};
    export const gitStage=async(...args)=>{globalThis.stageCalls.push(args);return globalThis.discardedGit;};
    export const gitCommit=async(...args)=>{globalThis.commitCalls.push(args);return globalThis.discardedGit;};
    export const gitAbortOperation=async(...args)=>{globalThis.commitCalls.push(args);return globalThis.discardedGit;};
    export const gitResolveConflict=async(...args)=>{globalThis.commitCalls.push(args);return globalThis.discardedGit;};
    export const turnSnapshots=async(...args)=>globalThis.listSnapshots?.(...args) ?? [];
    export const restoreTurnSnapshot=async(...args)=>globalThis.restoreSnapshot?.(...args);
    export const rewindSnapshotStep=async(...args)=>globalThis.rewindStep?.(...args);
    export const gitWorktreeBranchStep=async(...args)=>globalThis.branchStep?.(...args);
    export const forgetTurnSnapshots=async()=>{};
    export const gitWorktreeCreate=async(...args)=>globalThis.createWorktree?.(...args) ?? {grantId:'wt-grant',path:'/worktrees/a',branch:'muse/a',base:'main'};
    export const gitWorktreeRemove=async(...args)=>globalThis.removeWorktree?.(...args) ?? {branch:null,branchKept:false};
    export const MOCK_FILES=[];export const mockWorkspaceFile=(path)=>({path,content:'demo',size:4,truncated:false});
    export const readWorkspaceFile=async(...args)=>globalThis.readFile(...args);
    export const gitBranches=async(...args)=>globalThis.listBranches?.(...args) ?? [];export const gitSwitch=async(...args)=>globalThis.switchBranch(...args);
    export const gitPush=async(...args)=>globalThis.pushBranch(...args);export const gitPullRequest=async(...args)=>globalThis.readPullRequest(...args);
    export const setInterfaceZoom=async(level)=>{(globalThis.zoomCalls??=[]).push(level);};
    export const setWindowAppearance=async(theme)=>{(globalThis.appearanceCalls??=[]).push(theme);};
    export const gitPull=async(...args)=>globalThis.pullBranch(...args);export const gitWorktreeHandoff=async(...args)=>globalThis.handoffWorktree(...args);export const gitWorktreeCherryPick=async(...args)=>globalThis.cherryPickWorktree?.(...args) ?? {path:"",hunk:null,alreadyApplied:false,snapshot:{repository:true,branch:"main",dirty:false,files:[],diff:""}};
    export const setMenuShortcuts=async(map)=>{(globalThis.menuShortcutCalls??=[]).push(map);};
    export const mockWorktree=(base)=>({grantId:'preview-worktree',path:'/preview/worktree',branch:'muse/preview',base:base||'main'});
    export const gitInit=async(...args)=>{globalThis.initCalls.push(args);return globalThis.discardedGit;};
    export const trustPreview=async()=>globalThis.trustPreviewResult ?? { skills: [], rules: null };
    export const setWorkspaceTrust=async(grantId,trusted)=>{ if (globalThis.workspaceTrustFails) throw new Error("native refused"); (globalThis.workspaceTrustCalls ??= []).push([grantId,trusted]); };
    export const listWorkspaceFiles=async()=>globalThis.fileIndexPaths ?? [];
    export const cliLogout=async()=>{globalThis.cliLoggedOut=true;};
    export const pluginList=async()=>globalThis.pluginEntries ?? [];
    export const skillList=async()=>globalThis.skillEntries ?? [];
    export const catalogList=async()=>({entries:[],skillsRoot:'',error:null});export const catalogInstall=async()=>({installedSkills:[],installedServers:[],skipped:[],errors:[]});export const catalogRemove=async()=>({removed:[],skipped:[],errors:[]});export const githubInstall=async()=>({id:'',skills:[],commands:[],servers:[],problems:[]});export const libraryList=async()=>({plugins:[],marketplaces:[],pluginsRoot:'',problems:[]});export const librarySetEnabled=async()=>({id:'',skills:[],commands:[],servers:[],problems:[]});export const libraryRemove=async()=>[];export const libraryCheckUpdates=async()=>[];export const marketplaceAdd=async()=>({});export const marketplaceRefresh=async()=>({});export const marketplaceRemove=async()=>{};export const marketplaceAvatars=async()=>0;
    export const projectInit=async(...args)=>globalThis.runProjectInit(...args);
    export const enterpriseStatus=async()=>globalThis.enterpriseFixture ?? { generation: null, sources: [] };
    export const pickPluginBundle=async()=>globalThis.pickedBundle ?? null;
    export const pluginInstall=async(path)=>{globalThis.installedBundles.push(path);};
    export const pickSkillSource=async()=>globalThis.pickedSkill ?? null;
    export const skillInstall=async(path)=>{globalThis.installedSkills.push(path);return 'installed';};
    export const skillImport=async(from,dryRun)=>{globalThis.importCalls.push([from,dryRun]);return dryRun?'preview':'done';};
    export const skillUninstall=async(id)=>{globalThis.uninstalledSkills.push(id);return 'removed';};`,
};
async function frontendStore(extra = {}, tauri = false) {
  globalThis.window = { setTimeout, clearTimeout, matchMedia: () => ({ matches: false }), ...(tauri ? { __TAURI_INTERNALS__: {} } : {}) };
  globalThis.document = { documentElement: { dataset: {}, style: { setProperty(name, value) { this[name] = value; } } } };
  globalThis.storeBridge = async () => ({});
  const module = await bundle('apps/desktop/src/lib/store.ts', { ...storeReplacements, ...extra });
  module.bindBridgeEvents();
  return module.useAppStore;
}
const thread = (id, path) => ({ sessionId: id, workspacePath: path, items: [], opened: true, status: 'idle' });
test('removing and re-adding a project does not restore its old sessions', async () => {
  const store = await frontendStore();
  globalThis.storeBridge = async (method) => method === 'listSessions' ? {
    sessions: [
      { sessionId: 'old-1', workspaceRoot: '/repo', updatedAt: '2026-01-01T00:00:00.000Z', status: 'idle' },
      { sessionId: 'old-2', workspaceRoot: '/repo', updatedAt: '2026-01-02T00:00:00.000Z', status: 'idle' },
    ],
  } : {};
  store.setState({
    workspaces: [{ id: 'old', path: '/repo', name: 'repo' }, { id: 'keep', path: '/keep', name: 'keep' }],
    selectedWorkspaceId: 'old', preview: false,
    threads: [thread('old-1', '/repo'), thread('old-2', '/repo'), thread('keep-1', '/keep')],
    threadMeta: {},
    agents: [{ id: 'opencode', name: 'OpenCode', protocol: 'acp', found: true, path: '/bin/opencode', version: '1', verified: true, signIn: '', authenticated: true }],
    enabledAgents: { muse: false, opencode: true },
  });

  store.getState().removeWorkspace('old');
  assert.deepEqual(store.getState().threads.map((item) => item.sessionId), ['keep-1']);
  await store.getState().addWorkspace('/repo');

  assert.deepEqual(store.getState().threads.map((item) => item.sessionId), ['keep-1']);
});
test('discarding files applies the fresh snapshot and prunes open diff tabs', async () => {
  const store = await frontendStore();
  globalThis.discardedGit = { branch: 'main', dirty: true, files: [{ path: 'keep.txt', status: 'M', added: 1, removed: 0 }], diff: '', truncated: false };
  store.setState({
    workspaces: [{ id: 'w', path: '/repo', grantId: 'g1' }], selectedWorkspaceId: 'w', preview: false,
    diffTabs: ['drop.txt', 'keep.txt'], diffActive: 'drop.txt',
  });
  await store.getState().discardGitFiles(['drop.txt']);
  const state = store.getState();
  assert.deepEqual(state.git.files.map((file) => file.path), ['keep.txt']);
  assert.deepEqual(state.diffTabs, ['keep.txt']);
  assert.equal(state.diffActive, 'keep.txt');
  await store.getState().discardAllGit();
  assert.deepEqual(store.getState().diffTabs, []);
  assert.equal(store.getState().diffActive, null);
});
test('discarding a hunk forwards path and index and applies the fresh snapshot', async () => {
  const store = await frontendStore();
  globalThis.hunkCalls = [];
  globalThis.discardedGit = { branch: 'main', dirty: true, files: [{ path: 'keep.txt', status: 'M', added: 1, removed: 0 }], diff: '', truncated: false };
  store.setState({ workspaces: [{ id: 'w', path: '/repo', grantId: 'g1' }], selectedWorkspaceId: 'w', preview: false });
  await store.getState().discardGitHunk('keep.txt', 2);
  assert.deepEqual(globalThis.hunkCalls, [['g1', 'keep.txt', 2]]);
  assert.deepEqual(store.getState().git.files.map((file) => file.path), ['keep.txt']);
});
test('staging and committing forward args and apply the fresh snapshot', async () => {
  const store = await frontendStore();
  globalThis.stageCalls = [];
  globalThis.commitCalls = [];
  globalThis.discardedGit = { branch: 'main', dirty: false, files: [], diff: '', truncated: false };
  store.setState({ workspaces: [{ id: 'w', path: '/repo', grantId: 'g1' }], selectedWorkspaceId: 'w', preview: false });
  await store.getState().stageGitFiles(['a.txt'], true);
  await store.getState().stageGitFiles(['b.txt'], false);
  assert.deepEqual(globalThis.stageCalls, [['g1', ['a.txt'], true], ['g1', ['b.txt'], false]]);
  await store.getState().commitGit('ship it');
  await store.getState().commitGit('ship everything', true);
  assert.deepEqual(globalThis.commitCalls, [['g1', 'ship it', false], ['g1', 'ship everything', true]]);
  assert.equal(store.getState().git.dirty, false);
});
test('preview commits preserve or remove exactly the selected file groups', async () => {
  const store = await frontendStore();
  const files = [
    { path: 'staged.txt', status: 'M ', added: 1, removed: 0 },
    { path: 'edited.txt', status: ' M', added: 1, removed: 0 },
    { path: 'new.txt', status: '??', added: 1, removed: 0 },
  ];
  store.setState({ preview: true, git: { branch: 'main', dirty: true, files, diff: '', truncated: false } });
  await store.getState().commitGit('staged only');
  assert.deepEqual(store.getState().git.files.map((file) => file.path), ['edited.txt', 'new.txt']);
  await store.getState().commitGit('include everything', true);
  assert.deepEqual(store.getState().git.files, []);
  assert.equal(store.getState().git.dirty, false);
});
test('busy sends queue behind the running turn and promote at launch', async () => {
  const store = await frontendStore();
  store.setState({
    workspaces: [{ id: 'w', path: '/repo', grantId: 'g1' }], selectedWorkspaceId: 'w', selectedSessionId: 's1', preview: false,
    threads: [{ ...thread('s1', '/repo'), status: 'running', activeTurnId: 't0', usage: { outputTokens: 10 } }],
    composer: 'later', images: [], contextRefs: [],
  });
  globalThis.storeBridge = async (method, params) => {
    if (method === 'harnessRules') return { problems: [] };
    assert.equal(method, 'sendTurn');
    assert.equal(params.ifBusy, 'queue');
    return { turnId: 't1', disposition: 'queued' };
  };
  await store.getState().sendPrompt({ disposition: 'queue' });
  let current = store.getState().threads[0];
  assert.deepEqual(current.queuedTurns, [{ turnId: 't1', text: 'later' }]);
  assert.equal(current.status, 'running');
  assert.equal(current.activeTurnId, 't0');
  assert.equal(store.getState().composer, '');
  globalThis.storeEvent('turnStarted', { sessionId: 's1', turnId: 't1' });
  current = store.getState().threads[0];
  assert.deepEqual(current.queuedTurns ?? [], []);
  assert.equal(current.activeTurnId, 't1');
  assert.equal(current.status, 'running');
});

test('unqueued completions drop the entry without failing the thread', async () => {
  const store = await frontendStore();
  store.setState({
    workspaces: [{ id: 'w', path: '/repo', grantId: 'g1' }], selectedWorkspaceId: 'w', selectedSessionId: 's1', preview: false,
    threads: [{ ...thread('s1', '/repo'), status: 'running', activeTurnId: 't0', queuedTurns: [{ turnId: 't1', text: 'later' }] }],
  });
  globalThis.storeEvent('turnCompleted', { sessionId: 's1', turnId: 't1', outcome: { kind: 'unqueued' } });
  const current = store.getState().threads[0];
  assert.deepEqual(current.queuedTurns ?? [], []);
  assert.equal(current.status, 'running');
  assert.equal(current.error ?? null, null);
});

test('stale completions settle only their own turn items', async () => {
  const store = await frontendStore();
  store.setState({
    threads: [{ ...thread('s1', '/repo'), status: 'running', activeTurnId: 't-new', items: [
      { itemId: 'old-tool', kind: 'toolCall', status: 'inProgress', turnId: 't-old' },
      { itemId: 'new-tool', kind: 'toolCall', status: 'inProgress', turnId: 't-new' },
    ] }],
  });
  globalThis.storeEvent('turnCompleted', { sessionId: 's1', turnId: 't-old', outcome: { kind: 'completed', params: { terminal: 'cancelled' } } });
  const current = store.getState().threads[0];
  assert.equal(current.status, 'running');
  assert.equal(current.activeTurnId, 't-new');
  assert.deepEqual(current.items.map((item) => item.status), ['cancelled', 'inProgress']);
});


test('compactThread reports noop reasons and clears its notice at terminal', async () => {
  const store = await frontendStore();
  store.setState({
    selectedSessionId: 's1', preview: false,
    threads: [{ ...thread('s1', '/repo'), status: 'idle' }],
  });
  globalThis.storeBridge = async () => ({ status: 'noop', reason: 'no_compactable_history' });
  await store.getState().compactThread();
  assert.match(store.getState().threads[0].notice.message, /no compactable history yet/);
  globalThis.storeBridge = async () => ({ status: 'admitted' });
  await store.getState().compactThread();
  assert.equal(store.getState().threads[0].notice.key, 'compacting');
  globalThis.storeEvent('item', { sessionId: 's1', item: { itemId: 'c1', kind: 'compaction', status: 'completed' } });
  assert.equal(store.getState().threads[0].notice, null);
  store.setState({ threads: [{ ...store.getState().threads[0], agentId: 'harness', context: { usedTokens: 100, windowTokens: 200 } }] });
  globalThis.storeBridge = async (method, params) => {
    assert.equal(method, 'compactSession');
    assert.deepEqual(params, { sessionId: 's1', agentId: 'harness' });
    globalThis.storeEvent('item', { sessionId: 's1', item: { itemId: 'c2', kind: 'compaction', status: 'completed' } });
    return { status: 'compacting' };
  };
  await store.getState().compactThread();
  assert.equal(store.getState().threads[0].notice, null, 'a fast completion cannot leave the progress notice stuck');
  globalThis.storeEvent('sessionFacts', { sessionId: 's1', context: null });
  assert.equal(store.getState().threads[0].context, null, 'the old context count is cleared');
});


test('preview discard filters demo rows locally without a backend', async () => {
  const store = await frontendStore();
  store.setState({
    preview: true,
    git: { branch: 'main', dirty: true, files: [{ path: 'a.txt', status: 'M', added: 1, removed: 0 }, { path: 'b.txt', status: '??', added: 0, removed: 0 }], diff: 'd', truncated: false },
    diffTabs: ['a.txt', 'b.txt'], diffActive: 'a.txt',
  });
  await store.getState().discardGitFiles(['a.txt']);
  assert.deepEqual(store.getState().git.files.map((file) => file.path), ['b.txt']);
  assert.equal(store.getState().git.dirty, true);
  assert.deepEqual(store.getState().diffTabs, ['b.txt']);
  await store.getState().discardAllGit();
  assert.deepEqual(store.getState().git.files, []);
  assert.equal(store.getState().git.dirty, false);
});
test('cross-project thread selection clears stale Git immediately and ignores a late response', async () => {
  const store = await frontendStore();
  const reads = { ga: deferred(), gb: deferred() };
  globalThis.readGit = grantId => reads[grantId].promise;
  store.setState({ workspaces: [{ id: 'a', path: '/a', grantId: 'ga' }, { id: 'b', path: '/b', grantId: 'gb' }], selectedWorkspaceId: 'a',
    git: { diff: 'old A' }, threads: [thread('a-thread', '/a'), thread('b-thread', '/b')] });
  await store.getState().selectThread('b-thread');
  assert.equal(store.getState().git, null);
  await store.getState().selectThread('a-thread');
  reads.gb.resolve({ diff: 'B' }); await new Promise(setImmediate);
  assert.equal(store.getState().git, null);
  reads.ga.resolve({ diff: 'new A' }); await new Promise(setImmediate);
  assert.equal(store.getState().git.diff, 'new A');
});
test('ungranted workspaces fail closed before any session call', async () => {
  const store = await frontendStore();
  globalThis.window.__TAURI_INTERNALS__ = {};
  try {
    const calls = [];
    globalThis.storeBridge = async (method, params) => { calls.push([method, params]); return {}; };
    store.setState({ workspaces: [{ id: 'w', path: '/repo', grantId: null }], error: null });
    await store.getState().selectWorkspace('w');
    assert.match(store.getState().error ?? '', /not granted/);
    assert.deepEqual(calls, []);
  } finally { delete globalThis.window.__TAURI_INTERNALS__; }
});

test('re-opening a folder re-attaches its native grant in place', async () => {
  const store = await frontendStore();
  globalThis.window.__TAURI_INTERNALS__ = {};
  try {
    globalThis.storeBridge = async () => ({});
    store.setState({ workspaces: [{ id: 'w', path: '/repo', name: 'repo', grantId: null }] });
    await store.getState().addWorkspace('/repo', 'wg-reattached');
    const workspace = store.getState().workspaces.find((item) => item.id === 'w');
    assert.equal(workspace.grantId, 'wg-reattached');
    assert.equal(store.getState().workspaces.length, 1);
    assert.equal(store.getState().selectedWorkspaceId, 'w');
  } finally { delete globalThis.window.__TAURI_INTERNALS__; }
});

test('opening a thread in an ungranted workspace fails closed', async () => {
  const store = await frontendStore();
  globalThis.window.__TAURI_INTERNALS__ = {};
  try {
    const calls = [];
    globalThis.storeBridge = async (method, params) => { calls.push([method, params]); return {}; };
    store.setState({ workspaces: [{ id: 'w', path: '/repo', grantId: null }], threads: [{ ...thread('s', '/repo'), opened: false }] });
    await store.getState().selectThread('s');
    assert.match(store.getState().threads[0].error ?? '', /not granted/);
    assert.equal(store.getState().threads[0].opened, false);
    assert.deepEqual(calls, []);
  } finally { delete globalThis.window.__TAURI_INTERNALS__; }
});


test('an agent process exit invalidates opened sessions and says so once', async () => {
  const store = await frontendStore();
  store.setState({ threads: [{ ...thread('s', '/a'), status: 'running', activeTurnId: 'turn', items: [{ itemId: 'plan', kind: 'taskChecklist', turnId: 'turn', status: 'inProgress', plan: [{ id: 'p', text: 'Work', status: 'inProgress' }] }, { itemId: 'tool', kind: 'toolCall', status: 'inProgress', turnId: 'turn' }], userInputs: [{ userInputId: 'q' }] }] });
  globalThis.storeEvent('bridgeExit', {});
  assert.match(store.getState().error, /The agent stopped/);
  assert.equal(store.getState().threads[0].opened, false);
  assert.equal(store.getState().threads[0].activeTurnId, null);
  assert.equal(store.getState().threads[0].lastTurnId, 'turn');
  assert.equal(store.getState().threads[0].lastOutcome, 'interrupted');
  assert.equal(store.getState().threads[0].items.find(item => item.kind === 'taskChecklist').status, 'cancelled');
  assert.equal(store.getState().threads[0].items.find(item => item.kind === 'toolCall').status, 'cancelled');
  assert.deepEqual(store.getState().threads[0].userInputs, []);
});

test('Continue reconnects an interrupted Harness thread before resuming the task', async () => {
  const store = await frontendStore({}, true);
  const calls = [];
  globalThis.storeBridge = async (method, params) => {
    calls.push([method, params]);
    return method === 'sendTurn' ? { turnId: 'next' } : {};
  };
  store.setState({ preview: false, selectedWorkspaceId: 'w', selectedSessionId: 's',
    workspaces: [{ id: 'w', path: '/repo', name: 'repo', grantId: 'w-grant' }],
    threads: [{ ...thread('s', '/repo'), agentId: 'harness', opened: false, lastOutcome: 'interrupted' }],
  });
  await store.getState().continueThread();
  const taskCalls = calls.filter(([method]) => method === 'resumeSession' || method === 'sendTurn');
  assert.deepEqual(taskCalls.map(([method]) => method), ['resumeSession', 'sendTurn']);
  assert.equal(taskCalls[1][1].sessionId, 's');
  assert.equal(taskCalls[1][1].continueTask, true);
  assert.match(taskCalls[1][1].text, /outcome is unknown/);
  assert.equal(store.getState().threads[0].activeTurnId, 'next');
});

// F1.6. The agent now says `stopping` when a tool outlives the wait; the app must not call that finished.
test('Stop that is still waiting on a tool says so and leaves the thread running', async () => {
  const store = await frontendStore();
  globalThis.storeBridge = async (method) => method === 'cancelTurn' ? { status: 'stopping' } : {};
  store.setState({ preview: false, selectedSessionId: 's', threads: [{ ...thread('s', '/a'), status: 'running', activeTurnId: 'turn', items: [{ itemId: 't', kind: 'toolCall', status: 'inProgress', turnId: 'turn' }] }] });
  await store.getState().stopTurn();
  const waiting = store.getState().threads[0];
  assert.equal(waiting.status, 'running', 'the turn is not declared over');
  assert.equal(waiting.cancelRequested, true, 'and it stays on Stopping');
  assert.match(waiting.notice?.message ?? '', /Still stopping/);
  assert.equal(waiting.items[0].status, 'inProgress');
});

test('preview cancellation settles the turn, plan, and running agents together', async () => {
  const store = await frontendStore();
  store.setState({ preview: true, selectedSessionId: 's', threads: [{ ...thread('s', '/a'), status: 'running', activeTurnId: 'turn', turnStartedAt: Date.now() - 1000,
    items: [
      { itemId: 'plan', kind: 'taskChecklist', turnId: 'turn', status: 'inProgress', plan: [{ id: 'p', text: 'Work', status: 'inProgress' }] },
      { itemId: 'u', kind: 'userMessage', status: 'completed', turnId: 'turn', text: 'Go' },
      { itemId: 'w', kind: 'workflow', status: 'inProgress', turnId: 'turn', children: [{ childId: 'a', attempt: 1, status: 'started' }] },
      { itemId: 't', kind: 'toolCall', status: 'inProgress', turnId: 'turn' },
    ], pendingApproval: { approvalId: 'a' } }] });
  await store.getState().stopTurn();
  const settled = store.getState().threads[0];
  assert.equal(settled.status, 'idle');
  assert.equal(settled.activeTurnId, null);
  assert.equal(settled.lastTurnId, 'turn');
  assert.equal(settled.lastOutcome, 'cancelled');
  assert.equal(settled.pendingApproval, null);
  assert.equal(settled.items.find(item => item.kind === 'taskChecklist').status, 'cancelled');
  assert.deepEqual(settled.items.map(item => item.status), ['cancelled', 'completed', 'cancelled', 'cancelled']);
});
const question = (id = 'q', sessionId = 's') => ({ sessionId, userInputId: id, turnId: 't', viewCursor: 'opaque', questions: [{ id: 'choice', header: 'Choose', question: 'Which?', options: [{ label: 'A' }, { label: 'B' }], selection: { mode: 'single' } }] });
test('failed question response preserves pending questions; success removes only its own question', async () => {
  const store = await frontendStore();
  store.setState({ threads: [thread('s', '/a')] });
  globalThis.storeEvent('userInputs', { sessionId: 's', requests: [question(), question('q2')] });
  globalThis.storeBridge = async () => { throw new Error('offline'); };
  await store.getState().respondUserInput('s', 'q', { action: 'cancel' });
  assert.equal(store.getState().threads[0].userInputs.length, 2);
  assert.match(store.getState().threads[0].error, /offline/);
  globalThis.storeBridge = async () => ({ status: 'accepted' });
  await store.getState().respondUserInput('s', 'q', { action: 'cancel' });
  assert.deepEqual(store.getState().threads[0].userInputs.map(x => x.userInputId), ['q2']);
});

test('a question that ended the turn leaves the thread idle, and the answer turn shows it running', async () => {
  const store = await frontendStore();
  store.setState({ threads: [{ ...thread('s', '/a'), agentId: 'harness', lastTurnId: 't' }] });
  globalThis.storeEvent('userInputs', { sessionId: 's', requests: [question()], turnEnded: true });
  let current = store.getState().threads[0];
  assert.equal(current.userInputs.length, 1);
  assert.equal(current.status, 'idle', 'nothing is running while the question waits');
  assert.equal(current.activeTurnId, undefined);
  globalThis.storeEvent('turnStarted', { sessionId: 's', turnId: 't2' });
  assert.equal(store.getState().threads[0].status, 'idle', 'an unknown turn that is not an answer is ignored, as before');
  globalThis.storeEvent('turnStarted', { sessionId: 's', turnId: 't2', cause: 'userInput' });
  current = store.getState().threads[0];
  assert.equal(current.status, 'running');
  assert.equal(current.activeTurnId, 't2');
  // A Muse question arrives mid-turn and keeps marking the thread running.
  store.setState({ threads: [thread('m', '/a')] });
  globalThis.storeEvent('userInputs', { sessionId: 'm', requests: [question('q', 'm')] });
  assert.equal(store.getState().threads[0].status, 'running');
});

test('first selection of an untrusted workspace prompts trust exactly once', async () => {
  const store = await frontendStore();
  globalThis.storeBridge = async () => ({});
  globalThis.readGit = async () => ({ branch: 'main', dirty: false, files: [], diff: '', truncated: false });
  globalThis.trustPreviewResult = { skills: [{ name: '/deploy', description: 'Deploys' }], rules: null };
  store.setState({ workspaces: [{ id: 'w', path: '/repo', grantId: 'g', trusted: false }], preview: false });
  await store.getState().selectWorkspace('w');
  await new Promise(setImmediate);
  assert.equal(store.getState().trustDialog?.workspaceId, 'w');
  assert.deepEqual(store.getState().trustDialog?.preview, globalThis.trustPreviewResult);
  assert.equal(store.getState().workspaces[0].trustPrompted, true);
  // Re-selecting after dismissing does not reopen the dialog.
  store.getState().closeTrustDialog();
  await store.getState().selectWorkspace('w');
  await new Promise(setImmediate);
  assert.equal(store.getState().trustDialog, null);
});

test('an untrusted workspace with nothing to trust marks prompted silently', async () => {
  const store = await frontendStore();
  globalThis.storeBridge = async () => ({});
  globalThis.readGit = async () => ({ branch: 'main', dirty: false, files: [], diff: '', truncated: false });
  globalThis.trustPreviewResult = { skills: [], rules: null };
  store.setState({ workspaces: [{ id: 'w', path: '/repo', grantId: 'g' }], preview: false });
  await store.getState().selectWorkspace('w');
  await new Promise(setImmediate);
  assert.equal(store.getState().trustDialog, null);
  assert.equal(store.getState().workspaces[0].trustPrompted, true);
});

// F0.7. "Trust workspace" used to set a renderer-only flag the agent never saw, so
// the decision must reach the native record, which is what gates rules and skills.
test('trusting and untrusting a workspace reaches the native record, and a failure changes nothing', async () => {
  const store = await frontendStore();
  globalThis.storeBridge = async () => ({});
  globalThis.workspaceTrustCalls = [];
  globalThis.workspaceTrustFails = false;
  try {
    store.setState({ workspaces: [{ id: 'w', path: '/repo', name: 'repo', grantId: 'g', trusted: false }], selectedWorkspaceId: 'w', trustDialog: { workspaceId: 'w', loading: false, error: null, preview: { skills: [], rules: null } }, preview: false });
    globalThis.workspaceTrustFails = true;
    await store.getState().confirmTrust();
    assert.equal(store.getState().workspaces[0].trusted, false, 'a refused native call leaves the workspace untrusted');
    assert.match(store.getState().error ?? '', /Could not trust this workspace/);
    assert.deepEqual(globalThis.workspaceTrustCalls, []);
    globalThis.workspaceTrustFails = false;
    await store.getState().confirmTrust();
    assert.equal(store.getState().workspaces[0].trusted, true);
    assert.deepEqual(globalThis.workspaceTrustCalls, [['g', true]]);
    globalThis.workspaceTrustFails = true;
    await store.getState().untrustWorkspace('w');
    assert.equal(store.getState().workspaces[0].trusted, true, 'a refused native call must not report trust as withdrawn');
    globalThis.workspaceTrustFails = false;
    await store.getState().untrustWorkspace('w');
    assert.equal(store.getState().workspaces[0].trusted, false);
    assert.deepEqual(globalThis.workspaceTrustCalls, [['g', true], ['g', false]]);
  } finally { delete globalThis.workspaceTrustFails; delete globalThis.workspaceTrustCalls; }
});

test('a workspace remembered as trusted is carried to the native record when its grant is restored', async () => {
  const store = await frontendStore();
  globalThis.window.__TAURI_INTERNALS__ = {};
  globalThis.workspaceTrustCalls = [];
  try {
    globalThis.storeBridge = async () => ({});
    store.setState({ workspaces: [{ id: 'w', path: '/repo', name: 'repo', grantId: null, trusted: true }, { id: 'x', path: '/other', name: 'other', grantId: 'gx', trusted: false }] });
    await store.getState().addWorkspace('/repo', 'wg-reattached');
    assert.deepEqual(globalThis.workspaceTrustCalls, [['wg-reattached', true]], 'only the trusted workspace is raised; nothing is ever lowered by syncing');
  } finally { delete globalThis.window.__TAURI_INTERNALS__; delete globalThis.workspaceTrustCalls; }
});

test('confirm resolves with the answer and a second confirm cancels the first', async () => {
  const store = await frontendStore();
  const first = store.getState().confirm({ title: 'Delete thread?' });
  assert.equal(store.getState().confirmDialog?.title, 'Delete thread?');
  assert.equal(store.getState().confirmDialog?.confirmLabel, 'Confirm');
  assert.equal(store.getState().confirmDialog?.danger, false);
  store.getState().resolveConfirm(true);
  assert.equal(await first, true);
  assert.equal(store.getState().confirmDialog, null);
  const second = store.getState().confirm({ title: 'One' });
  const third = store.getState().confirm({ title: 'Two' });
  assert.equal(await second, false, 'a new confirm resolves the pending one as cancelled');
  store.getState().resolveConfirm(false);
  assert.equal(await third, false);
});

test('hydrate normalizes legacy approval defaults while keeping Turbo and Auto', async () => {
  for (const [mode, expected] of [['allowAll', 'allowAll'], ['promptUnmatched', 'onRequest'], ['guarded', 'guarded']]) {
    globalThis.persistedData = { settings: { defaultApprovalMode: mode } };
    const store = await frontendStore({
      '@tauri-apps/plugin-store': `export class LazyStore { async entries(){ return Object.entries(globalThis.persistedData ?? {}); } async get(key){ return globalThis.persistedData?.[key]; } async set(key, value){ globalThis.persistedData = { ...globalThis.persistedData, [key]: value }; } async save(){ throw new Error('the non-atomic plugin writer must not be used'); } }`,
      '@tauri-apps/api/core': `export const invoke = async (command) => command === 'acp_isolation_consent_get' ? false : command === 'credential_get' ? null : undefined;`,
      '@tauri-apps/plugin-notification': `export const isPermissionGranted=async()=>true;export const requestPermission=async()=>"granted";export const sendNotification=()=>{};`,
    }, true);
    await store.getState().hydrate();
    assert.equal(store.getState().defaultApprovalMode, expected, `${mode} hydrates to ${expected}`);
  }
});

function hooks() {
  const values = []; let cursor = 0; const effects = [];
  return {
    useState(initial) { const i = cursor++; if (!(i in values)) values[i] = typeof initial === 'function' ? initial() : initial; return [values[i], next => { values[i] = typeof next === 'function' ? next(values[i]) : next; }]; },
    useRef(initial) { const i = cursor++; return values[i] ??= { current: initial }; },
    useEffect(callback, dependencies) { const i = cursor++; if (!values[i] || dependencies.some((value, j) => value !== values[i][j])) { values[i] = dependencies; effects.push(callback); } },
    render(Component, props) { cursor = 0; const tree = Component(props); for (const effect of effects.splice(0)) effect(); return tree; },
  };
}
function nodes(element) {
  if (!element || typeof element !== 'object') return [];
  const children = Array.isArray(element.props?.children) ? element.props.children.flat(Infinity) : [element.props?.children];
  return [element, ...children.flatMap(nodes)];
}
async function settingsComponent() {
  globalThis.document ??= { documentElement: { dataset: {} } };
  // The notice's timer must not hold the test process open.
  globalThis.window = { ...globalThis.window, setTimeout: (...args) => setTimeout(...args).unref(), clearTimeout };
  const runtime = hooks(); globalThis.componentHooks = runtime;
  const commits = [];
  const state = { ...DEFAULT_SETTINGS, models: [], agents: [], threads: [], settingsOpen: true, settingsTab: "Agent", settingsStack: [], preview: false, hostInfo: null, providerStatus: [],
    setSettingsOpen: (value, tab, stack) => { state.settingsOpen = value; if (tab) { state.settingsTab = tab; state.settingsStack = stack ?? []; } },
    setSettingsStack: (stack) => { state.settingsStack = stack; },
    loadModelCatalog: async () => state.models,
    commitSettings: async patch => { commits.push(patch); Object.assign(state, patch); },
    startHost: async () => { state.restarts = (state.restarts ?? 0) + 1; },
  };
  globalThis.componentState = state;
  // Every icon the Settings tree imports, read from the source so a new icon never breaks this boundary.
  const { readdirSync, readFileSync } = await import('node:fs');
  const folder = 'apps/desktop/src/components';
  const icons = new Set(readdirSync(folder).filter((name) => name.endsWith('.tsx')).flatMap((name) =>
    [...readFileSync(`${folder}/${name}`, 'utf8').matchAll(/import\s*\{([^}]*)\}\s*from\s*"lucide-react"/g)]
      .flatMap((match) => match[1].split(',').map((part) => part.trim()).filter((part) => part && !part.startsWith('type ')).map((part) => part.split(/\s+as\s+/)[0]))));
  const pages = {};
  const page = (name) => { const component = () => null; component.displayName = name; pages[name] = component; return component; };
  globalThis.settingsPages = { General: page('GeneralPage'), Appearance: page('AppearancePage'), Permissions: page('PermissionsPage'), Agent: page('AgentPage'), About: page('AboutPage'), Models: page('ModelsPage') };
  const { SettingsModal } = await bundle('apps/desktop/src/components/SettingsModal.tsx', {
    'react/jsx-runtime': 'export const jsx=(type,props,key)=>({type,props,key});export const jsxs=jsx;export const Fragment=Symbol.for("react.fragment");',
    react: 'export const Fragment=Symbol.for("react.fragment"); export const useState=(...args)=>globalThis.componentHooks.useState(...args); export const useRef=(...args)=>globalThis.componentHooks.useRef(...args); export const useEffect=(...args)=>globalThis.componentHooks.useEffect(...args); export const useLayoutEffect=useEffect; export const useId=(()=>{let n=0;return()=>`id-${++n}`})(); export const useDeferredValue=(value)=>value; export const lazy=(load)=>{const component=()=>null;component.load=load;return component;}; export const Suspense=(props)=>props.children ?? null;',
    'zustand/react/shallow': 'export const useShallow=(selector)=>selector;',
    '../lib/store': 'export const useAppStore=()=>globalThis.componentState;useAppStore.getState=()=>globalThis.componentState;',
    '../lib/dialogFocus': 'export const useModalDialog=()=>{};',
    'lucide-react': `const I=()=>null;export const ${[...icons].map((name) => `${name}=I`).join(',')};`,
    './SettingsSection': 'export const Tile=()=>null;',
    './SettingsGeneral': 'export const GeneralPage=globalThis.settingsPages.General;',
    './SettingsAppearance': 'export const AppearancePage=globalThis.settingsPages.Appearance;',
    './SettingsPermissions': 'export const PermissionsPage=globalThis.settingsPages.Permissions;',
    './SettingsAgent': 'export const AgentPage=globalThis.settingsPages.Agent;',
    './SettingsAbout': 'export const AboutPage=globalThis.settingsPages.About;',
    './ModelsProviders': 'export const ModelsPage=globalThis.settingsPages.Models;',
    './ExtensionsView': 'export const ExtensionsView=()=>null;',
    './UsageView': 'export const UsageView=()=>null;',
  });
  const render = () => runtime.render(SettingsModal);
  render(); render();
  return { state, commits, render };
}
const navButton = (tree, label) => tree.find(node => node.type === 'button' && nodes(node).some(child => child.type === 'span' && child.props.children === label));
const openPage = (tree) => tree.find(node => typeof node.type === 'function' && node.props?.draft && node.props?.edit);
test('Settings saves every preference as it changes, drills into a sub-page and back, and Done closes without a pending step', async () => {
  const { state, commits, render } = await settingsComponent();
  let tree = nodes(render());
  assert.ok(!tree.some(node => node.type === 'button' && node.props.children === 'Cancel'), 'nothing waits for a restart, so there is nothing to cancel');
  assert.ok(!navButton(tree, 'Agents') && !navButton(tree, 'Automation'), 'the old pages are gone');
  openPage(tree).props.edit({ defaultApprovalMode: 'denyUnmatched' });
  await new Promise(setImmediate);
  assert.deepEqual(commits, [{ defaultApprovalMode: 'denyUnmatched' }]);
  openPage(nodes(render())).props.push('limits');
  assert.deepEqual(state.settingsStack, ['limits']);
  tree = nodes(render());
  assert.equal(openPage(tree).props.view, 'limits', 'the page is told which sub-page is open');
  tree.find(node => node.props?.['aria-label'] === 'Back to Agent').props.onClick();
  assert.deepEqual(state.settingsStack, []);
  navButton(nodes(render()), 'Appearance').props.onClick();
  assert.equal(state.settingsTab, 'Appearance');
  tree = nodes(render());
  assert.equal(openPage(tree).type, globalThis.settingsPages.Appearance);
  openPage(tree).props.edit({ theme: 'light' });
  await new Promise(setImmediate);
  nodes(render()).find(node => node.props?.['aria-label'] === 'Close settings').props.onClick();
  assert.equal(state.settingsOpen, false);
  assert.equal(state.defaultApprovalMode, 'denyUnmatched'); assert.equal(state.theme, 'light');
  assert.equal(state.restarts ?? 0, 0);
});
test('A failed Settings save is shown and keeps the dialog open', async () => {
  const { state, render } = await settingsComponent();
  state.commitSettings = async () => { throw new Error('credential store locked'); };
  navButton(nodes(render()), 'Appearance').props.onClick();
  openPage(nodes(render())).props.edit({ theme: 'light' });
  await new Promise(setImmediate);
  assert.equal(state.settingsOpen, true);
  assert.ok(nodes(render()).some(node => node.props?.role === 'status' && String(node.props.children).includes('credential store locked')));
});

async function questionComponent(request) {
  const runtime = hooks(); globalThis.componentHooks = runtime;
  const sent = [];
  globalThis.componentState = { respondUserInput: (...args) => sent.push(args) };
  const { UserInputCard } = await bundle('apps/desktop/src/components/UserInputCard.tsx', {
    react: 'export const useState=(...args)=>globalThis.componentHooks.useState(...args); export const useRef=(...args)=>globalThis.componentHooks.useRef(...args); export const useEffect=(...args)=>globalThis.componentHooks.useEffect(...args); export const useId=(()=>{let n=0;return()=>`id-${++n}`})();',
    'react/jsx-runtime': 'export const jsx=(type,props,key)=>({type,props,key});export const jsxs=jsx;export const Fragment=Symbol.for("react.fragment");',
    'lucide-react': 'const I=()=>null;export const ChevronDown=I;export const ChevronUp=I;',
    '../lib/store': 'export const useAppStore=(selector)=>selector(globalThis.componentState);',
  });
  return { sent, render: () => runtime.render(UserInputCard, { request, disabled: false }) };
}
test('question form asks one question at a time, validates each step and sends every answer', async () => {
  const request = question();
  request.questions.push({ id: 'multi', header: 'Pick two', question: 'Which two?', options: [{ label: 'C' }, { label: 'D' }], selection: { mode: 'multiple', minSelections: 2, maxSelections: 2 } });
  request.questions.push({ id: 'text', header: 'Explain', question: 'Why?', options: [], selection: { mode: 'single' } });
  const { sent, render } = await questionComponent(request);
  const button = (label) => nodes(render()).find(node => node.type === 'button' && node.props.children === label);
  const legend = () => nodes(render()).filter(node => node.type === 'legend').map(node => node.props.children.join(''));
  // Only the current question is on the card.
  assert.deepEqual(legend(), ['Choose: Which?']);
  button('Next').props.onClick(); assert.deepEqual(legend(), ['Choose: Which?']);
  nodes(render()).find(node => node.type === 'input' && node.props.type === 'radio').props.onChange({ target: { checked: true } });
  button('Next').props.onClick();
  assert.deepEqual(legend(), ['Pick two: Which two?']);
  nodes(render()).find(node => node.type === 'input' && node.props.type === 'checkbox').props.onChange({ target: { checked: true } });
  button('Next').props.onClick(); assert.deepEqual(legend(), ['Pick two: Which two?']);
  // Back returns to the earlier answer, kept as it was.
  button('Back').props.onClick();
  assert.equal(nodes(render()).find(node => node.type === 'input' && node.props.type === 'radio').props.checked, true);
  button('Next').props.onClick();
  nodes(render()).filter(node => node.type === 'input' && node.props.type === 'checkbox')[1].props.onChange({ target: { checked: true } });
  button('Next').props.onClick();
  assert.deepEqual(legend(), ['Explain: Why?']);
  button('Submit').props.onClick(); assert.equal(sent.length, 0);
  nodes(render()).find(node => node.type === 'textarea').props.onChange({ target: { value: 'Because it works' } });
  button('Submit').props.onClick();
  assert.deepEqual(sent, [['s', 'q', { action: 'answer', answers: [
    { questionId: 'choice', selectedLabel: 'A' },
    { questionId: 'multi', selectedLabels: ['C', 'D'] },
    { questionId: 'text', freeText: 'Because it works' },
  ] }]]);
});
test('question form offers inline custom answers and dismiss independently of preset options', async () => {
  const { sent, render } = await questionComponent(question());
  const radios = nodes(render()).filter(node => node.type === 'input' && node.props.type === 'radio');
  // Last radio is the inline "Type your own answer..." row.
  radios[radios.length - 1].props.onChange({ target: { checked: true } });
  let tree = nodes(render());
  tree.find(node => node.type === 'textarea').props.onChange({ target: { value: 'Consider a third option' } });
  tree = nodes(render());
  tree.find(node => node.type === 'button' && node.props.children === 'Submit').props.onClick();
  tree.find(node => node.type === 'button' && node.props.children === 'Dismiss').props.onClick();
  assert.deepEqual(sent.map(args => args[2]), [
    { action: 'answer', answers: [{ questionId: 'choice', freeText: 'Consider a third option' }] },
    { action: 'cancel' },
  ]);
});

test('workflow reconciled envelope renders as a summary, not raw JSON', async () => {
  const { parseWorkflowMessage, agentCounts } = await bundle('apps/desktop/src/lib/agent.ts');
  const payload = { type: 'workflow_launch_reconciled', launch_admitted: true,
    final_summary: { status: 'completed', summary: JSON.stringify({ complete: true, evidence: ['wrote docs/release-readiness.md'], unresolved: ['open_url scheme validation'] }) },
    latest_failure: null,
    agents_activity: [{ agent: 'a1', tool_calls: 47, duration_ms: 207249 }, { agent: 'a2', tool_calls: 38, duration_ms: 224644 }] };
  const message = `<workflow-launch-reconciled>${JSON.stringify(payload)}</workflow-launch-reconciled>`;
  const outcome = parseWorkflowMessage(message);
  assert.equal(outcome.status, 'completed');
  assert.deepEqual(outcome.evidence, ['wrote docs/release-readiness.md']);
  assert.deepEqual(outcome.unresolved, ['open_url scheme validation']);
  assert.equal(outcome.activity.get('a1').durationMs, 207249);
  assert.ok(!outcome.text.includes('{'));
  assert.equal(parseWorkflowMessage('<x-y>not json</x-y>').text, '');
  assert.equal(parseWorkflowMessage('All done.').text, 'All done.');
  const children = [{ childId: 'a1', attempt: 1, status: 'started' }, { childId: 'a2', attempt: 1, status: 'queued' }];
  assert.deepEqual(agentCounts({ kind: 'workflow', status: 'completed', message, children }).states, ['completed', 'completed']);
  assert.deepEqual(agentCounts({ kind: 'workflow', status: 'completed', message: 'done', children }).states, ['cancelled', 'cancelled']);
});

// React rejects a component that renders more hooks than it did last time
// (error #310). ReviewDock once returned null for a closed dock *before* two
// useMemo calls, so opening the Changes dock crashed the whole window.
test('no component calls a hook after an early return', async () => {
  const { readdirSync, readFileSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const walk = (dir) => readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : /\.tsx?$/.test(name) ? [full] : [];
  });
  const hook = /\buse(State|Effect|LayoutEffect|Memo|Ref|Callback|Id|AppStore|SyncExternalStore)\s*\(/;
  const componentStart = /^(export )?(default )?function [A-Za-z]|^(export )?const [A-Z][A-Za-z]*\s*[:=].*=>\s*\{/;
  const offenders = [];
  for (const file of walk('apps/desktop/src')) {
    const lines = readFileSync(file, 'utf8').split('\n');
    let inComponent = false, earlyReturn = null;
    lines.forEach((line, index) => {
      if (componentStart.test(line)) { inComponent = true; earlyReturn = null; return; }
      if (!inComponent) return;
      // A bail-out in the component body, guarded or not.
      if (earlyReturn === null && /^ {2}(if \(.*\) )?return\b/.test(line)) earlyReturn = index + 1;
      if (earlyReturn !== null && hook.test(line) && !line.includes('useAppStore.getState')) {
        offenders.push(`${file}:${index + 1} calls a hook after the return on line ${earlyReturn}`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});

// The renderer→native surface lives in lib/bridge.ts so the mock/preview
// fallback convention covers every command. Callers that invoked Tauri
// directly (credential_get, acp_isolation_consent_*, open_log_folder) skipped
// that seam; they now go through named bridge wrappers. logger.ts and
// haptics.ts are the sanctioned exceptions: bridge.ts imports logger, so a
// logger→bridge edge would be circular, and haptics is a fire-and-forget
// one-liner with no fallback to centralize.
test('only the bridge module and its two sanctioned exceptions invoke Tauri commands', async () => {
  const { readdirSync, readFileSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const walk = (dir) => readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : /\.tsx?$/.test(name) && !name.endsWith('.test.tsx') ? [full] : [];
  });
  const sanctioned = new Set(['bridge.ts', 'haptics.ts', 'logger.ts']);
  const offenders = walk('apps/desktop/src')
    .filter(file => !sanctioned.has(file.split('/').pop()))
    .filter(file => /from ['"]@tauri-apps\/api\/core['"]/.test(readFileSync(file, 'utf8')));
  assert.deepEqual(offenders, []);
  // The sanctioned set must not quietly grow: it is exactly these three.
  const allowed = walk('apps/desktop/src')
    .filter(file => /from ['"]@tauri-apps\/api\/core['"]/.test(readFileSync(file, 'utf8')))
    .map(file => file.split('/').pop()).sort();
  assert.deepEqual(allowed, ['bridge.ts', 'haptics.ts', 'logger.ts']);
});

// Agent toggles looked dead: every switch rendered disabled with the reason
// only in a `title` attribute, which browsers never show on disabled buttons.
// The reason now renders inline on the row, and the consent gate unlocks the
// third-party toggle so a second ready agent frees the Muse switch.

// Grok's set_config_option takes ~2s. Scrubbing effort during the apply used to
// drop input and fire two listModels refreshes per echo — seconds of churn per
// detent. Patches now merge into one trailing call, and effort-only echoes skip
// the catalog refresh.
test('ACP config changes coalesce in flight and effort echoes skip listModels', async () => {
  const store = await frontendStore();
  const calls = [];
  const releases = [];
  globalThis.storeBridge = (method, params) => {
    calls.push({ method, params });
    if (method === 'setSessionOption') return new Promise((resolve) => releases.push(resolve));
    // A listing with models: an empty one is asked again, which this test does not count.
    return Promise.resolve(method === 'listModels' ? { models: [{ modelId: 'grok-5' }] } : {});
  };
  store.setState({
    preview: false,
    workspaces: [{ id: 'w', path: '/repo', grantId: 'g' }], selectedWorkspaceId: 'w',
    threads: [{ ...thread('s1', '/repo'), agentId: 'grok', config: { agentId: 'grok', modelId: 'grok-4.6', effort: 'low', mode: 'agent' } }],
    selectedSessionId: 's1', modelsAgentId: 'grok', models: [],
  });
  const first = store.getState().setSessionConfig({ effort: 'high' });
  await new Promise(setImmediate);
  assert.equal(store.getState().threads[0].configPending, true);
  await store.getState().setSessionConfig({ effort: 'medium' });
  await store.getState().setSessionConfig({ effort: 'max' });
  assert.deepEqual(store.getState().threads[0].pendingConfig, { effort: 'max' });
  assert.equal(calls.filter((c) => c.method === 'setSessionOption').length, 1, 'no second call while one is in flight');
  releases.shift()({ agentConfig: { modelId: 'grok-4.6', effort: 'high', mode: 'agent' } });
  await first;
  await new Promise(setImmediate);
  const options = calls.filter((c) => c.method === 'setSessionOption');
  assert.equal(options.length, 2);
  assert.equal(options[1].params.value, 'max', 'the merged stash sends only the newest value');
  releases.shift()({ agentConfig: { modelId: 'grok-4.6', effort: 'max', mode: 'agent' } });
  await new Promise(setImmediate);
  assert.equal(store.getState().threads[0].config.effort, 'max');
  assert.equal(store.getState().threads[0].pendingConfig, undefined);
  globalThis.storeEvent('agentConfig', { sessionId: 's1', config: { modelId: 'grok-4.6', effort: 'high', mode: 'agent' } });
  await new Promise(setImmediate);
  assert.equal(calls.filter((c) => c.method === 'listModels').length, 0, 'effort-only echo skips the refresh');
  globalThis.storeEvent('agentConfig', { sessionId: 's1', config: { modelId: 'grok-5', effort: 'high', mode: 'agent' } });
  await new Promise(setImmediate);
  assert.equal(calls.filter((c) => c.method === 'listModels').length, 1, 'a model move still refreshes the catalog');
});

// The command palette was a scrim div with role="dialog" and no focus trap, so
// Tab walked out of the "modal" into the sidebar and composer behind it and
// focus was dropped to <body> on close. Every other modal is a native dialog.
test('every modal surface is a native dialog that traps focus', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync('apps/desktop/src/components/CommandPalette.tsx', 'utf8');
  assert.match(source, /<dialog\b/, 'the palette must be a native dialog, not a scrim div');
  assert.match(source, /showModal\(\)/, 'a native dialog only traps focus once it is shown modally');
  assert.doesNotMatch(source, /role="dialog"/, 'a native dialog needs no hand-rolled dialog role');
  // Focus returns to whatever opened it: closeDialog schedules the shared
  // deferred restore, which skips a newer modal and re-attaches an element
  // left half-focused by top-layer teardown via a real blur/focus transition
  // (DES-INT-003).
  assert.match(source, /closeDialog\(node\)/, 'the palette closes through the shared restore path');
});

// Each modal hand-rolled its own showModal/close. The webviews Tauri runs on do
// not consistently restore focus after close(), so a keyboard user who opened
// Settings from the sidebar gear was dropped onto <body> on close.
test('modal surfaces share one focus-returning dialog hook', async () => {
  const { readFileSync } = await import('node:fs');
  const modals = ['SettingsModal', 'SubagentModal', 'TrustModal', 'CommitDialog'];
  const offenders = [];
  for (const name of modals) {
    const source = readFileSync(`apps/desktop/src/components/${name}.tsx`, 'utf8');
    if (!source.includes('useModalDialog(')) offenders.push(`${name} does not use the shared dialog hook`);
    // A second, hand-rolled open/close effect would race the hook's focus restore.
    if (/showModal\(\)/.test(source)) offenders.push(`${name} still calls showModal itself`);
  }
  assert.deepEqual(offenders, []);
  const hook = readFileSync('apps/desktop/src/lib/dialogFocus.ts', 'utf8');
  assert.match(hook, /addEventListener\("close", restore\)/, 'focus is restored on close, not on open');
  // The app-initiated close path goes through closeDialog — the effect cleanup
  // detaches the close listener first, so restoreDialogFocus must be scheduled
  // from closeDialog itself or it never runs (the dead-composer regression).
  assert.match(hook, /node\.close\(\);[\s\S]{0,220}restoreDialogFocus\(\)/, 'an app-initiated close schedules the shared restore');
  assert.match(hook, /if \(modalOpen\(\)\) return;/, 'a newer modal surface keeps its focus');
  assert.match(hook, /target\.closest\("dialog:not\(\[open\]\)"\)/, 'openers inside a dialog that already closed are skipped');
  // An element already active is left half-focused by top-layer teardown —
  // only a blur followed by a genuinely later focus() re-attaches its input.
  assert.match(hook, /target\.blur\(\);[\s\S]{0,160}setTimeout[\s\S]{0,160}target\.focus\(\)/, 'an already-active opener gets a deferred re-attach');
});

// The shortcut/modal guard probed `dialog[open]` only, but the image viewer
// is a rendered overlay — chords like mod+Y and digit thread jumps mutated
// state invisibly behind it (RA-002). The shared predicate covers both.
test('the modal guard covers non-native modal surfaces too', async () => {
  const { readFileSync } = await import('node:fs');
  const hook = readFileSync('apps/desktop/src/lib/dialogFocus.ts', 'utf8');
  assert.match(hook, /export function modalOpen\(\)/, 'a shared modal predicate exists');
  assert.match(hook, /aria-modal="true"/, 'the predicate sees rendered modal overlays, not just native dialogs');
  const app = readFileSync('apps/desktop/src/App.tsx', 'utf8');
  assert.doesNotMatch(app, /querySelector\("dialog\[open\]"\)/, 'no direct dialog-only probe may remain in the guard paths');
});

// The side panel is one pane with three tabs (Changes, Files, Overview); Diff
// and History are details of Changes, never peer tabs. The panel names its view.
test('the side panel names its tab panel and keeps three tabs', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync('apps/desktop/src/components/ReviewDock.tsx', 'utf8');
  assert.match(source, /id="dock-panel" role="tabpanel" aria-label=\{viewTitle\}/);
  assert.match(source, /role="tablist" aria-label="Side panel views"/);
  assert.doesNotMatch(source, /value: "(diff|graph)", label/);
});

// A menu that closed on Tab left focus on the document body, because the
// focused option unmounted. The keyboard user was dropped out of the composer.
test('menus return focus to their trigger when dismissed by keyboard', async () => {
  const { readFileSync } = await import('node:fs');
  // A menu that closed on Tab or Escape left focus on <body>, because the focused
  // option unmounted and the keyboard user was dropped out of the composer.
  const selectMenu = readFileSync('apps/desktop/src/components/SelectMenu.tsx', 'utf8');
  assert.match(selectMenu, /const close = \(\) => \{[\s\S]{0,120}?focus\(\)/, "SelectMenu.close restores focus to the trigger");
  assert.match(selectMenu, /event\.key === "Tab"[\s\S]{0,900}?\.focus\(\)/, "SelectMenu restores focus when Tab dismisses it");
  const modelPicker = readFileSync('apps/desktop/src/components/ModelPicker.tsx', 'utf8');
  for (const key of ["Tab", "Escape"]) {
    assert.match(modelPicker, new RegExp(`event\\.key === "${key}"[\\s\\S]{0,900}?\\.focus\\(\\)`),
      `ModelPicker restores focus when ${key} dismisses it`);
  }
});

test('the interface sets no text in a monospace face outside code-grid surfaces', async () => {
  const { readFileSync } = await import('node:fs');
  const css = ['apps/desktop/src/styles.css', 'apps/desktop/src/settings.css'].map((file) => readFileSync(file, 'utf8')).join('\n');
  assert.doesNotMatch(css, /--font-mono/, 'the mono voice is retired; use --font-sans, or --font-code for a code grid');
  assert.match(css, /:where\(code, kbd, samp, pre, tt\) \{ font-family: inherit; \}/);
  const grids = css.split('\n').filter((line) => line.includes('var(--font-code)') && !line.trim().startsWith('--font-code'));
  assert.ok(grids.length <= 12, `--font-code is only for code blocks, diffs and output (found ${grids.length} uses)`);
});
