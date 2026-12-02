import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTerminalModels, formatModelSummary, parseAddArgs, tokenizeArgs } from '../server/pi/terminal-models.mjs';
import { createWebModels, stripJsonComments } from '../server/pi/web-models.mjs';

async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'deeppi-term-models-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const webModels = createWebModels({ agentDir: root });
  const notifications = [];
  const selected = [];
  let refreshes = 0;
  let onChangedCount = 0;
  let activeModel = null;
  let storedProviders = new Set();

  const modelsOnDisk = async () => {
    try {
      const raw = await readFile(join(root, 'models.json'), 'utf8');
      const parsed = JSON.parse(stripJsonComments(raw));
      const all = [];
      for (const [provider, cfg] of Object.entries(parsed.providers ?? {})) {
        for (const m of cfg.models ?? []) {
          all.push({
            provider,
            id: m.id,
            name: m.name ?? m.id,
            api: m.api ?? cfg.api,
            baseUrl: m.baseUrl ?? cfg.baseUrl,
            contextWindow: m.contextWindow ?? 128_000,
            maxTokens: m.maxTokens ?? 16_384,
            reasoning: Boolean(m.reasoning),
          });
        }
      }
      return all;
    } catch { return []; }
  };

  let available = [];
  const modelRegistry = {
    refresh: async () => { refreshes += 1; available = await modelsOnDisk(); },
    getError: () => undefined,
    getAvailable: () => available,
    find: (provider, id) => available.find(m => m.provider === provider && m.id === id),
    getProviderAuthStatus: provider => storedProviders.has(provider) ? { configured: true, source: 'stored' } : { configured: false },
    isUsingOAuth: () => false,
  };

  const pi = {
    setModel: async model => {
      activeModel = model;
      selected.push(`${model.provider}/${model.id}`);
      return true;
    },
  };

  const uiQueue = { selects: [], inputs: [], confirms: [] };
  const ctx = {
    hasUI: true,
    get model() { return activeModel; },
    modelRegistry,
    ui: {
      notify: (message, level) => notifications.push({ message, level }),
      select: async () => uiQueue.selects.shift(),
      input: async () => uiQueue.inputs.shift(),
      confirm: async () => uiQueue.confirms.shift() ?? false,
    },
  };

  const terminal = createTerminalModels({ pi, webModels, onChanged: () => { onChangedCount += 1; } });
  return {
    root, webModels, terminal, ctx, notifications, selected, uiQueue,
    getRefreshes: () => refreshes,
    getChangedCount: () => onChangedCount,
    setStoredProvider: name => storedProviders.add(name),
  };
}

test('tokenizeArgs and parseAddArgs handle quotes, flags, positional args, and errors', () => {
  assert.deepEqual(tokenizeArgs('add -p my-gw --name "DeepSeek Chat" -m deepseek-chat'), ['add', '-p', 'my-gw', '--name', 'DeepSeek Chat', '-m', 'deepseek-chat']);
  assert.throws(() => tokenizeArgs('add --name "unterminated'), { status: 400 });
  const pos = parseAddArgs(['my-gw', 'deepseek-chat', 'https://api.deepseek.com/v1', '$DEEPSEEK_API_KEY']);
  assert.equal(pos.provider, 'my-gw');
  assert.equal(pos.modelId, 'deepseek-chat');
  assert.equal(pos.apiKey, '$DEEPSEEK_API_KEY');
  assert.equal(pos.protocol, 'openai-completions');
  assert.equal(pos.use, true);

  const flagged = parseAddArgs(['-p', 'gw', '-m', 'r1', '-u', 'https://gw.example/v1', '--key-env', 'MY_KEY', '--name', 'R1', '--context', '65536', '--max-tokens', '8192', '--reasoning', '--no-use']);
  assert.equal(flagged.apiKey, '$MY_KEY');
  assert.equal(flagged.contextWindow, 65536);
  assert.equal(flagged.maxOutputTokens, 8192);
  assert.equal(flagged.reasoning, true);
  assert.equal(flagged.use, false);
});

test('terminal /pi model CLI subcommands manage Pi native models.json, support multi-model providers, and never leak literal keys', async t => {
  const { root, webModels, terminal, ctx, notifications, selected, getRefreshes, getChangedCount } = await setup(t);

  // Positional add with $ENV_VAR writes directly to models.json, refreshes registry, selects model, and notifies Web.
  await terminal.handleCommand('add my-gw deepseek-chat https://api.deepseek.com/v1 $DEEPSEEK_API_KEY', ctx);
  assert.equal(getRefreshes(), 1);
  assert.equal(getChangedCount(), 1);
  assert.deepEqual(selected, ['my-gw/deepseek-chat']);
  const file = join(root, 'models.json');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const disk = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(disk.providers['my-gw'].apiKey, '$DEEPSEEK_API_KEY');
  assert.equal(disk.providers['my-gw'].models[0].id, 'deepseek-chat');

  // Add second model under same provider with --no-use and literal key; raw key never appears in notifications or list.
  await terminal.handleCommand('add -p my-gw -m deepseek-r1 -u https://api.deepseek.com/v1 -k sk-super-secret --name "DeepSeek R1" --reasoning --no-use', ctx);
  assert.equal(selected.length, 1);
  assert.equal(webModels.snapshot().models.length, 2);

  notifications.length = 0;
  await terminal.handleCommand('list', ctx);
  const listText = notifications.at(-1).message;
  assert.match(listText, /my-gw\/deepseek-chat.*★ 当前/u);
  assert.match(listText, /my-gw\/deepseek-r1 \(DeepSeek R1\)/u);
  assert.doesNotMatch(listText, /sk-super-secret/u);
  assert.doesNotMatch(JSON.stringify(webModels.snapshot()), /sk-super-secret/u);

  // Completions suggest configured models under use/edit/remove.
  assert.deepEqual(terminal.completions('use my-gw/').map(c => c.value), ['use my-gw/deepseek-chat', 'use my-gw/deepseek-r1']);

  // Switch via use, then remove the previously active model while keeping the sibling intact.
  await terminal.handleCommand('use my-gw/deepseek-r1', ctx);
  assert.equal(selected.at(-1), 'my-gw/deepseek-r1');
  await terminal.handleCommand('remove my-gw/deepseek-chat', ctx);
  assert.deepEqual(webModels.snapshot().models.map(m => `${m.provider}/${m.id}`), ['my-gw/deepseek-r1']);

  // Removing currently active model is refused with error notification.
  notifications.length = 0;
  await terminal.handleCommand('remove my-gw/deepseek-r1', ctx);
  assert.equal(notifications.at(-1).level, 'error');
  assert.equal(webModels.snapshot().models.length, 1);
});

test('terminal interactive wizard adds and removes models in Pi models.json and guards built-in /login providers', async t => {
  const { root, webModels, terminal, ctx, notifications, selected, uiQueue, setStoredProvider } = await setup(t);

  // Built-in provider with stored /login credentials is rejected in CLI without --force-builtin.
  setStoredProvider('openai');
  await terminal.handleCommand('add openai gpt-4o https://proxy.example/v1 sk-test', ctx);
  assert.equal(notifications.at(-1).level, 'error');
  assert.equal(webModels.snapshot().models.length, 0);

  // Full interactive add flow via /pi model (no args).
  uiQueue.selects.push('➕ 添加自定义模型', 'openai-completions — OpenAI 兼容 · Chat Completions');
  uiQueue.inputs.push(
    'https://custom.example/v1/', // Base URL
    '$CUSTOM_KEY',                // API Key
    'custom-coder',               // Model ID
    'custom-gw',                  // Provider ID
    'Custom Coder',               // Display name
    '65536/8192',                 // Context / max output
  );
  uiQueue.confirms.push(
    true, // reasoning
    true, // use now
  );
  await terminal.handleCommand('', ctx);
  assert.equal(selected.at(-1), 'custom-gw/custom-coder');
  const saved = webModels.snapshot().models[0];
  assert.equal(saved.provider, 'custom-gw');
  assert.equal(saved.id, 'custom-coder');
  assert.equal(saved.contextWindow, 65536);
  assert.equal(saved.maxOutputTokens, 8192);
  assert.equal(saved.reasoning, true);
  assert.equal(saved.keyRef, '$CUSTOM_KEY');
  assert.match(formatModelSummary(webModels.snapshot(), ctx.model), /\$CUSTOM_KEY/u);

  // Hand-edited models.json with JSONC comments and 0o644 permissions reloads cleanly.
  const modelsPath = join(root, 'models.json');
  await writeFile(modelsPath, `// hand edited\n{\n  "providers": {\n    "hand": { "baseUrl": "https://hand.example/v1", "api": "openai-completions", "apiKey": "$HAND_KEY", "models": [{ "id": "m1" }] }\n  }\n}\n`, 'utf8');
  await chmod(modelsPath, 0o644);
  await terminal.handleCommand('reload', ctx);
  assert.deepEqual(webModels.snapshot().models.map(m => `${m.provider}/${m.id}`), ['hand/m1']);
});

test('createWebModels migrates legacy deeppi/web-models.json once into Pi models.json and rolls back on Pi registry error', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'deeppi-migrate-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'deeppi'), { recursive: true });
  await writeFile(join(root, 'deeppi', 'web-models.json'), JSON.stringify({
    version: 1,
    models: [{
      slug: 'legacy-gw', protocol: 'openai-completions', modelId: 'old-model', name: 'Legacy',
      baseUrl: 'https://legacy.example/v1', contextWindow: 32000, maxOutputTokens: 4096, reasoning: false, apiKey: 'legacy-key',
    }],
  }), { mode: 0o600 });

  const webModels = createWebModels({ agentDir: root });
  assert.deepEqual(webModels.snapshot().models.map(m => `${m.provider}/${m.id}`), ['deeppi-web-legacy-gw/old-model']);
  const migratedDisk = JSON.parse(await readFile(join(root, 'models.json'), 'utf8'));
  assert.equal(migratedDisk.providers['deeppi-web-legacy-gw'].apiKey, 'legacy-key');

  // Rollback if Pi's ModelRegistry reports an error after writing.
  await assert.rejects(
    webModels.apply(
      { action: 'save', provider: 'bad-gw', modelId: 'm', protocol: 'openai-completions', baseUrl: 'https://bad.example/v1', apiKey: 'k', name: 'Bad', contextWindow: 32000, maxOutputTokens: 4096, reasoning: false },
      null,
      { source: 'web', modelRegistry: { refresh: async () => {}, getError: () => 'Invalid models.json schema' } },
    ),
    { status: 400 },
  );
  assert.deepEqual(webModels.snapshot().models.map(m => `${m.provider}/${m.id}`), ['deeppi-web-legacy-gw/old-model']);
});
