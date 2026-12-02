import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWebModels } from '../server/pi/web-models.mjs';
import { slashCommand, webCommands, expandSkillMentions } from '../server/pi/web-input.mjs';
import { nativeCompaction, updateContextPolicy, autoCompactionThreshold } from '../server/pi/context-policy.mjs';
import { createPiHost } from '../server/pi/host.mjs';
import { createPiWebHub } from '../server/pi/hub.mjs';
import { createPiWorkspaces } from '../server/pi/workspaces.mjs';

function fakeHost(options = {}) {
  const handlers = new Map(), entries = [], sent = [], compacted = [], choices = [];
  let name = '', pending = false, sessionId = 'current', sessionCwd = options.cwd ?? '/fixture';
  const unknown = { provider: 'unknown', id: 'unknown', api: 'unknown', contextWindow: 0 };
  const model = { provider: 'p', id: 'm', api: 'openai-completions', name: 'Model', contextWindow: 100_000 };
  const manager = {
    getSessionId: () => sessionId,
    getSessionFile: () => options.sessionFile,
    getBranch: () => entries,
    getLeafId: () => String(entries.length),
  };
  const ctx = {
    get cwd() { return sessionCwd; },
    set cwd(value) { sessionCwd = value; },
    model: unknown, sessionManager: manager, modelRegistry: { getAvailable: () => choices },
    isIdle: () => true, hasPendingMessages: () => pending, getContextUsage: () => ({ tokens: 70_000, contextWindow: 100_000 }),
    compact: opts => { compacted.push(opts.customInstructions); opts.onComplete?.(); },
  };
  const pi = { on: (eventName, fn) => handlers.set(eventName, fn), events: { on() {} }, getSessionName: () => name,
    getAllTools: () => [], getActiveTools: () => [], getThinkingLevel: () => 'off', getCommands: () => commands,
    getSettings: () => ({ compaction: { enabled: false, reserveTokens: 200 } }),
    appendEntry: (customType, data) => entries.push({ type: 'custom', customType, data }),
    setSessionName: value => { name = value; }, setThinkingLevel: () => {},
    setModel: async value => { ctx.model = value; return true; },
    sendUserMessage: async (value, opts) => { sent.push([value, opts]); } };
  const catalogNotifications = [];
  const hub = {
    bind() {}, isBound: () => true, publishState() {},
    bindCommands: cmd => host.bindCommands(cmd),
    notifyCatalog: () => catalogNotifications.push(Date.now()),
    currentId: () => sessionId,
    currentMessageCount: () => entries.filter(e => e.type === 'message').length,
    syncModel: (m, t) => host.syncModel(m, t),
    promptBound: (input, signal) => host.action('prompt', input, signal),
    ...(options.hub ?? {}),
  };
  const host = createPiHost({
    pi, addons: { snapshot: () => ({ compact: false }) }, resources: { snapshot: () => ({}), skills: () => [] },
    catalog: options.catalog ?? {}, hub, workspaces: options.workspaces,
    webModels: { snapshot: () => ({ models: [] }), apply: async () => { choices.push(model); return model; } },
  });
  handlers.get('session_start')({}, ctx);
  return {
    host, ctx, handlers, entries, sent, compacted, choices, catalogNotifications,
    pending: value => { pending = value; },
    setSessionId: value => { sessionId = value; },
    model,
  };
}

const dispatch = (fixture, name, body) => fixture.host.action(name, body, new AbortController().signal);
const tick = () => new Promise(resolve => setImmediate(resolve));

test('host exposes model configuration, routes native and adaptive extension slash commands without a model, and blocks terminal-only commands', async () => {
  const fixture = fakeHost();
  assert.equal(fixture.host.snapshot().model, null);
  assert.deepEqual(await dispatch(fixture, 'prompt', { text: '/model' }), { ok: true, panel: 'model' });
  assert.deepEqual(await dispatch(fixture, 'prompt', { text: '/manager' }), { ok: true, panel: 'manager' });
  assert.deepEqual(await dispatch(fixture, 'prompt', { text: '/archive' }), { ok: true, panel: 'archive' });
  assert.deepEqual(await dispatch(fixture, 'prompt', { text: '/plugins' }), { ok: true, panel: 'plugins' });
  assert.deepEqual(await dispatch(fixture, 'prompt', { text: '/new' }), { ok: true, newChat: true, cwd: '/fixture' });
  await dispatch(fixture, 'prompt', { text: '/name New title' });
  assert.equal(fixture.host.snapshot().title, 'New title');
  // TUI-only built-ins remain blocked from Web.
  await assert.rejects(dispatch(fixture, 'prompt', { text: '/login' }), { status: 400 });
  await assert.rejects(dispatch(fixture, 'prompt', { text: '/pi web' }), { status: 400 });
  // Third-party extension commands execute adaptively even without a selected model, normalizing multiline args.
  const extResult = await dispatch(fixture, 'prompt', { text: '/foreign\nhello world' });
  assert.deepEqual(extResult, { ok: true, extensionCommand: 'foreign', notice: '已执行插件指令 /foreign' });
  assert.equal(fixture.host.snapshot().status, 'idle');
  assert.deepEqual(fixture.sent, [['/foreign hello world', { deliverAs: 'followUp', expandPromptTemplates: true }]]);
  // Interactive terminal prompts from third-party commands surface via snapshot.uiPrompt.
  fixture.handlers.get('ui_prompt_start')({ kind: 'select', title: 'Choose environment' });
  assert.deepEqual(fixture.host.snapshot().uiPrompt, { kind: 'select', title: 'Choose environment' });
  fixture.handlers.get('ui_prompt_end')();
  assert.equal(fixture.host.snapshot().uiPrompt, undefined);
  assert.deepEqual(await dispatch(fixture, 'models', { action: 'save', use: true }), { ok: true });
  assert.equal(fixture.host.snapshot().model.id, 'm');
  await dispatch(fixture, 'prompt', { text: '/review concise' });
  assert.deepEqual(fixture.sent.at(-1), ['/review concise', { deliverAs: 'followUp', expandPromptTemplates: true }]);
});

test('host reload triggers hub rebindAfterReload and refreshBound', async () => {
  const events = [];
  const fixture = fakeHost({
    hub: {
      rebindAfterReload: async () => { events.push('rebind'); return true; },
      refreshBound: () => { events.push('refresh'); },
    },
  });
  fixture.host.bindCommands({
    sessionManager: fixture.ctx.sessionManager,
    reload: async () => { events.push('reload'); },
  });
  const result = await dispatch(fixture, 'prompt', { text: '/reload' });
  assert.equal(result.ok, true);
  assert.deepEqual(events, ['reload', 'rebind', 'refresh']);
});

test('host lazy cross-workspace new chat creates no file until triggered, switches on first prompt, and cleans up on cancel', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'deeppi-host-lazy-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const wsA = join(root, 'a');
  const wsB = join(root, 'b');
  await Promise.all([mkdir(wsA, { recursive: true }), mkdir(wsB, { recursive: true })]);

  const createdFiles = [];
  let switchedPaths = [];
  let cancelNext = false;
  const fixture = fakeHost({
    cwd: wsA,
    catalog: {
      createSessionFile: async (_ctx, targetCwd) => {
        const path = join(root, `session-${createdFiles.length}.jsonl`);
        await writeFile(path, JSON.stringify({ type: 'session', id: `s-${createdFiles.length}`, cwd: targetCwd }) + '\n');
        createdFiles.push(path);
        return { id: `s-${createdFiles.length - 1}`, path, cwd: targetCwd };
      },
    },
  });
  fixture.ctx.model = fixture.model;
  fixture.choices.push(fixture.model);
  fixture.host.bindCommands({
    sessionManager: fixture.ctx.sessionManager,
    newSession: async () => { fixture.setSessionId('fresh-a'); fixture.entries.length = 0; return { cancelled: false }; },
    switchSession: async path => {
      if (cancelNext) return { cancelled: true };
      switchedPaths.push(path);
      fixture.setSessionId('switched-b');
      fixture.ctx.cwd = wsB;
      fixture.entries.length = 0;
      return { cancelled: false };
    },
  });

  // Same cwd + empty session sends directly without creating any extra session.
  const sameEmpty = await dispatch(fixture, 'prompt', { text: 'First in A', cwd: wsA });
  assert.deepEqual(sameEmpty, { ok: true });
  assert.equal(createdFiles.length, 0);
  assert.equal(fixture.sent.length, 1);

  // While running, cross-workspace lazy chat is rejected with 409 without touching disk.
  await assert.rejects(dispatch(fixture, 'prompt', { text: 'Busy in B', cwd: wsB }), { status: 409 });
  assert.equal(createdFiles.length, 0);

  // Settle back to idle, then test cancelled switchSession cleanup (no empty file leaked).
  fixture.handlers.get('agent_settled')({ aborted: false });
  cancelNext = true;
  await assert.rejects(dispatch(fixture, 'prompt', { text: 'Cancel in B', cwd: wsB }), { status: 409 });
  assert.equal(createdFiles.length, 1);
  await assert.rejects(access(createdFiles[0]));

  // When switchSession succeeds, the message is sent into the newly created workspace B session.
  cancelNext = false;
  const cross = await dispatch(fixture, 'prompt', { text: 'Hello in B', cwd: wsB });
  assert.deepEqual(cross, { ok: true, sessionChanged: true, sessionId: 'switched-b' });
  assert.equal(switchedPaths.length, 1);
  assert.equal(fixture.ctx.cwd, wsB);
  assert.equal(fixture.sent.at(-1)[0], 'Hello in B');
});

test('host manages workspaces, session archiving, renaming, and deletion including live idle sessions', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'deeppi-host-manage-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const agentDir = join(root, 'agent');
  const wsA = join(root, 'alpha');
  await mkdir(wsA, { recursive: true });
  const liveFile = join(root, 'live.jsonl');
  await writeFile(liveFile, '{"type":"session"}\n');

  const workspaces = createPiWorkspaces({ agentDir });
  const deletedInactive = [];
  const renamedInactive = [];
  const fixture = fakeHost({
    cwd: wsA,
    sessionFile: liveFile,
    workspaces,
    catalog: {
      allRecords: async () => ({
        rows: [
          { id: 'current', cwd: wsA },
          { id: 'other-1', cwd: wsA },
        ],
      }),
      renameSession: async (_ctx, id, title) => { renamedInactive.push([id, title]); return { id, title }; },
      deleteSession: async (_ctx, id) => { deletedInactive.push(id); return { id, cwd: wsA }; },
    },
  });
  fixture.host.bindCommands({
    sessionManager: fixture.ctx.sessionManager,
    newSession: async () => { fixture.setSessionId('after-delete'); fixture.entries.length = 0; return { cancelled: false }; },
  });

  // Cannot archive an unsaved empty live session.
  await assert.rejects(dispatch(fixture, 'sessions', { action: 'archive', id: 'current' }), { status: 400 });

  // Add a message to make live session saved, then add/rename/remove/re-add workspace.
  fixture.entries.push({ type: 'message', id: 'm1', message: { role: 'user', content: 'hi', timestamp: 1 } });
  const added = await dispatch(fixture, 'workspaces', { action: 'add', path: wsA, name: 'Alpha' });
  assert.equal(added.workspace.name, 'Alpha');
  assert.equal(added.added, true);

  const removed = await dispatch(fixture, 'workspaces', { action: 'remove', path: wsA });
  assert.equal(removed.archivedCount, 2);
  assert.equal(fixture.host.snapshot().archived, true);
  assert.equal(fixture.host.snapshot().archiveReason, 'workspace-removed');
  assert.equal(fixture.host.snapshot().ungrouped, true);

  const restored = await dispatch(fixture, 'workspaces', { action: 'add', path: wsA });
  assert.equal(restored.restoredCount, 2);
  assert.equal(fixture.host.snapshot().archived, false);
  assert.equal(fixture.host.snapshot().ungrouped, false);

  // Manual archive/unarchive, inactive rename/delete, and live delete.
  await dispatch(fixture, 'sessions', { action: 'archive', id: 'current' });
  assert.equal(fixture.host.snapshot().archived, true);
  assert.equal(fixture.host.snapshot().archiveReason, 'manual');
  await dispatch(fixture, 'sessions', { action: 'unarchive', id: 'current' });
  assert.equal(fixture.host.snapshot().archived, false);

  await dispatch(fixture, 'sessions', { action: 'rename', id: 'other-1', title: 'Renamed Other' });
  assert.deepEqual(renamedInactive, [['other-1', 'Renamed Other']]);
  await dispatch(fixture, 'sessions', { action: 'delete', id: 'other-1' });
  assert.deepEqual(deletedInactive, ['other-1']);

  const deletedLive = await dispatch(fixture, 'sessions', { action: 'delete', id: 'current' });
  assert.equal(deletedLive.sessionChanged, true);
  await assert.rejects(access(liveFile));
});

test('native host reuses an unchanged snapshot and invalidates it after lifecycle changes', () => {
  const fixture = fakeHost();
  const first = fixture.host.snapshot();
  assert.equal(fixture.host.snapshot(), first);
  fixture.handlers.get('session_tree')();
  assert.notEqual(fixture.host.snapshot(), first);
});

test('additional compaction is native, uses stored focus, and will not run on abort, queued input, or the same leaf twice', async () => {
  const fixture = fakeHost();
  fixture.ctx.model = fixture.model;
  await dispatch(fixture, 'settings', { systemPrompt: 'keep me', context: { threshold: 65, focus: 'Keep decisions' } });
  assert.deepEqual(fixture.host.snapshot().context.policy, { threshold: 65, focus: 'Keep decisions' });
  assert.equal(fixture.host.snapshot().context.native.enabled, false);
  await dispatch(fixture, 'settings', { systemPrompt: 'new system prompt' });
  fixture.handlers.get('session_tree')();
  assert.equal(fixture.host.snapshot().context.policy.focus, 'Keep decisions');
  fixture.handlers.get('agent_settled')({ aborted: true });
  await tick();
  fixture.pending(true);
  fixture.handlers.get('agent_settled')({ aborted: false });
  await tick();
  assert.deepEqual(fixture.compacted, []);
  fixture.pending(false);
  for (let i = 0; i < 2; i += 1) { fixture.handlers.get('agent_settled')({ aborted: false }); await tick(); }
  assert.deepEqual(fixture.compacted, ['Keep decisions']);
});

async function temp(t) {
  const root = await mkdtemp(join(tmpdir(), 'deeppi-controls-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const replacement = { action: 'save', provider: 'gateway', protocol: 'openai-completions', baseUrl: 'https://one.example/v1/',
  apiKey: 'fixture-private', modelId: 'vendor/model', name: 'Gateway', contextWindow: 32000, maxOutputTokens: 4096, reasoning: true };

function registry(agentDir) {
  let refreshes = 0;
  const modelRegistry = {
    refresh: async () => { refreshes += 1; },
    getError: () => undefined,
    getProviderAuthStatus: () => ({ configured: false }),
    isUsingOAuth: () => false,
  };
  return {
    getRefreshes: () => refreshes,
    modelRegistry,
    web: createWebModels({ agentDir }),
  };
}

test('web model wires directly into Pi native models.json, never returns its key, and reloads privately', async t => {
  const root = await temp(t);
  const { getRefreshes, modelRegistry, web } = registry(root);
  const config = await web.apply(replacement, null, { source: 'web', modelRegistry });
  assert.equal(config.provider, 'gateway');
  assert.equal(config.id, 'vendor/model');
  assert.equal(getRefreshes(), 1);
  assert.equal(web.snapshot().models[0].hasKey, true);
  assert.doesNotMatch(JSON.stringify(web.snapshot()), /fixture-private|"apiKey"/u);
  const file = join(root, 'models.json');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(saved.providers.gateway.models[0].contextWindow, 32000);
  assert.equal(saved.providers.gateway.apiKey, 'fixture-private');
  const reopened = registry(root);
  assert.equal(reopened.web.snapshot().models[0].id, 'vendor/model');
  assert.equal(reopened.web.snapshot().models[0].baseUrl, 'https://one.example/v1');
});

test('editing a model will not implicitly forward its old key to a changed URL', async t => {
  const root = await temp(t);
  const { modelRegistry, web } = registry(root);
  await web.apply(replacement, null, { source: 'web', modelRegistry });
  await assert.rejects(web.apply({ ...replacement, editing: true, baseUrl: 'https://two.example/v1', apiKey: '' }, null, { source: 'web', modelRegistry }), { status: 400 });
  assert.equal(JSON.parse(await readFile(join(root, 'models.json'), 'utf8')).providers.gateway.baseUrl, 'https://one.example/v1');
  await web.apply({ ...replacement, editing: true, baseUrl: 'https://two.example/v1', apiKey: 'fixture-new' }, null, { source: 'web', modelRegistry });
  assert.equal(JSON.parse(await readFile(join(root, 'models.json'), 'utf8')).providers.gateway.apiKey, 'fixture-new');
});

test('model rejects command/env-shaped keys in Web, built-in provider overwrite, insecure URLs, duplicate model and removal while selected', async t => {
  const { modelRegistry, web } = registry(await temp(t));
  for (const patch of [{ apiKey: '!not-a-key' }, { apiKey: '${NOT_A_KEY}' }, { apiKey: '$ENV_KEY' }, { baseUrl: 'http://one.example/v1' },
    { maxOutputTokens: 32000 }, { baseUrl: 'https://u:pass@one.example/v1' }]) {
    await assert.rejects(web.apply({ ...replacement, ...patch }, null, { source: 'web', modelRegistry }), { status: 400 });
  }
  await assert.rejects(web.apply({ ...replacement, provider: 'openai' }, null, { source: 'web', modelRegistry }), { status: 409 });
  const model = await web.apply(replacement, null, { source: 'web', modelRegistry });
  await assert.rejects(web.apply(replacement, null, { source: 'web', modelRegistry }), { status: 409 });
  await assert.rejects(web.apply({ action: 'remove', provider: 'gateway', modelId: 'vendor/model' }, model, { source: 'web', modelRegistry }), { status: 409 });
  await web.apply({ action: 'remove', provider: 'gateway', modelId: 'vendor/model' }, null, { source: 'web', modelRegistry });
  assert.deepEqual(web.snapshot().models, []);
});

const commands = [
  { name: 'review', source: 'prompt', description: 'Review requested changes' },
  { name: 'skill:format', source: 'skill', description: 'Apply format' },
  { name: 'foreign', source: 'prompt' },
  { name: 'foreign', source: 'extension', description: 'Third-party command', sourceInfo: { origin: 'package', source: 'npm:pi-helper@1.2.0' } },
];

test('slash knows native shortcuts, supports registered prompts and adaptive third-party extension commands, and blocks terminal-only commands', () => {
  const available = webCommands(commands);
  assert.equal(available.find(x => x.name === 'review').kind, 'prompt');
  assert.equal(available.find(x => x.name === 'foreign').kind, 'extension');
  assert.equal(available.find(x => x.name === 'foreign').plugin, 'pi-helper');
  assert.equal(available.find(x => x.name === 'login').kind, 'terminal');
  assert.equal(available.find(x => x.name === 'pi').kind, 'terminal');
  assert.equal(available.find(x => x.name === 'manager').kind, 'native');
  assert.equal(available.find(x => x.name === 'archive').kind, 'native');
  assert.equal(available.find(x => x.name === 'plugins').kind, 'native');
  assert.equal(available.find(x => x.name === 'models').kind, 'native');
  assert.deepEqual(slashCommand('/model deeppi-web-gateway/vendor/model', commands), { name: 'model', args: 'deeppi-web-gateway/vendor/model', kind: 'native' });
  assert.deepEqual(slashCommand('/review --brief', commands), { name: 'review', args: '--brief', kind: 'prompt' });
  assert.deepEqual(slashCommand('/skill:format', commands), { name: 'skill:format', args: '', kind: 'skill' });
  assert.deepEqual(slashCommand('/foreign arg1 arg2', commands), { name: 'foreign', args: 'arg1 arg2', kind: 'extension' });
  assert.throws(() => slashCommand('/login', commands), { status: 400 });
  assert.throws(() => slashCommand('/pi web', commands), { status: 400 });
  assert.throws(() => slashCommand('/not-loaded', commands), { status: 400 });
  assert.equal(slashCommand('Read /model from the docs', commands), null);
  assert.equal(slashCommand('/usr/bin/tool', commands), null);
});

test('hub rebindAfterReload uses a single-use nonce and binds the new command context atomically', async () => {
  const hub = createPiWebHub({ distDir: '/nonexistent' });
  const bound = [];
  let issuedNonce = '';
  const fakeCmdCtx = { sessionManager: { getSessionId: () => 'reloaded' } };
  hub.bind({
    snapshot: () => ({}),
    bindCommands: ctx => bound.push(ctx),
    triggerRebind: nonce => {
      issuedNonce = nonce;
      // Wrong nonce is rejected.
      assert.equal(hub.completeRebind('wrong-nonce', fakeCmdCtx), false);
      // Matching nonce succeeds once and binds ctx.
      assert.equal(hub.completeRebind(nonce, fakeCmdCtx), true);
      // Replay of the same nonce is rejected.
      assert.equal(hub.completeRebind(nonce, fakeCmdCtx), false);
    },
  });
  const ok = await hub.rebindAfterReload();
  assert.equal(ok, true);
  assert.ok(issuedNonce.length >= 16);
  assert.deepEqual(bound, [fakeCmdCtx]);
});

test('@skills matches native registered skills only and expands unique referenced content in one request', async t => {
  const root = await temp(t);
  const format = join(root, 'format.md');
  const review = join(root, 'review.md');
  await writeFile(format, '---\nname: format\n---\nFORMAT_RULE');
  await writeFile(review, 'REVIEW_RULE');
  const sources = [{ name: 'skill:format', source: 'skill', sourceInfo: { path: format } },
    { name: 'skill:review', source: 'skill', sourceInfo: { path: review } }, { name: 'skill:foreign', source: 'extension', sourceInfo: { path: review } }];
  const result = await expandSkillMentions('Fix @skills:format then @skills:review and @skills:format.', sources, (value) => value.replace(/^---[\s\S]*?---\n/u, ''));
  assert.equal(result.match(/FORMAT_RULE/gu)?.length, 1);
  assert.match(result, /<skill name="review"[^>]*>[\s\S]*REVIEW_RULE/u);
  assert.match(result, /Fix @skills:format then @skills:review and @skills:format\.$/u);
  assert.equal(await expandSkillMentions('example `@skills:not-loaded` and \\@skills:not-loaded', sources), 'example `@skills:not-loaded` and \\@skills:not-loaded');
  await assert.rejects(expandSkillMentions('@skills:foreign', sources), { status: 400 });
});

test('session threshold is opt-in, never applies on an unknown window, and reports native policy separately', () => {
  const rule = updateContextPolicy({ threshold: null, focus: '' }, { threshold: 65, focus: 'remember tests' });
  assert.equal(autoCompactionThreshold(rule, 10000), 6500);
  assert.equal(autoCompactionThreshold(rule, 0), null);
  assert.equal(autoCompactionThreshold(updateContextPolicy(rule, { threshold: null }), 10000), null);
  assert.throws(() => updateContextPolicy(rule, { threshold: 110 }), { status: 400 });
  assert.deepEqual(nativeCompaction({ compaction: { enabled: false, reserveTokens: 500, keepRecentTokens: 2400,
    modelOverrides: { 'custom/test': { reserveTokens: 900 } } } }, { provider: 'custom', id: 'test', contextWindow: 10000 }),
  { enabled: false, reserveTokens: 900, keepRecentTokens: 2400 });
});
