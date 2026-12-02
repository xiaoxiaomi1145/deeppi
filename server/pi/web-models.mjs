import { randomUUID } from 'node:crypto';
import {
  closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync,
  renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { getBuiltinProviders } from '@earendil-works/pi-ai/providers/all';
import { readPrivateJson } from '../private-json.mjs';
import { AppError, isLoopback, plainObject } from '../settings.mjs';

const maxModelsFileBytes = 1024 * 1024;
const maxConfiguredModels = 128;
const legacyFileName = 'web-models.json';

export const modelProtocols = [
  { id: 'openai-completions', label: 'OpenAI 兼容 · Chat Completions', defaultUrl: 'https://api.openai.com/v1' },
  { id: 'openai-responses', label: 'OpenAI · Responses', defaultUrl: 'https://api.openai.com/v1' },
  { id: 'anthropic-messages', label: 'Anthropic · Messages', defaultUrl: 'https://api.anthropic.com' },
  { id: 'google-generative-ai', label: 'Gemini Developer · GenerateContent', defaultUrl: 'https://generativelanguage.googleapis.com/v1beta' },
  { id: 'mistral-conversations', label: 'Mistral · Chat Completions', defaultUrl: 'https://api.mistral.ai' },
  { id: 'azure-openai-responses', label: 'Azure OpenAI · Responses', defaultUrl: 'https://YOUR-RESOURCE.openai.azure.com/openai/v1' },
];
const supportedProtocols = new Set(modelProtocols.map(item => item.id));
const providerPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const modelPattern = /^[A-Za-z0-9_][A-Za-z0-9_.:/@+\-]{0,255}$/u;
const envKeyPattern = /^\$[A-Za-z_][A-Za-z0-9_]{0,127}$/u;
const defaultBuiltinProviders = new Set(getBuiltinProviders());

export function stripJsonComments(input) {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    const next = input[i + 1];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < input.length && input[i] !== '\n' && input[i] !== '\r') i += 1;
      if (i < input.length) out += input[i];
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) i += 1;
      i += 1;
      continue;
    }
    out += ch;
  }
  return out;
}

function fileStamp(path) {
  try {
    const info = statSync(path);
    return `${info.mtimeMs}:${info.size}`;
  } catch (error) {
    return error?.code === 'ENOENT' ? 'missing' : 'error';
  }
}

function readModelsFile(path) {
  let fd;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) {
    if (error.code === 'ENOENT') return { raw: null, doc: { providers: {} } };
    throw error;
  }
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > maxModelsFileBytes) {
      throw new Error('Expected a bounded regular models.json file');
    }
    const raw = readFileSync(fd, 'utf8');
    const clean = stripJsonComments(raw.replace(/^\uFEFF/u, ''));
    const parsed = JSON.parse(clean);
    if (!plainObject(parsed)) throw new Error('models.json root must be an object');
    if (parsed.providers !== undefined && !plainObject(parsed.providers)) {
      throw new Error('models.json providers must be an object');
    }
    return { raw, doc: { ...parsed, providers: plainObject(parsed.providers) ? structuredClone(parsed.providers) : {} } };
  } finally {
    closeSync(fd);
  }
}

function writeModelsFile(dir, name, content) {
  const temp = join(dir, `.models-write-${randomUUID()}`);
  let created = false;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const fd = openSync(temp, 'wx', 0o600);
    created = true;
    try { writeFileSync(fd, content, 'utf8'); } finally { closeSync(fd); }
    renameSync(temp, join(dir, name));
    created = false;
  } finally {
    if (created) try { unlinkSync(temp); } catch { /* Best effort. */ }
  }
}

function normalizeUrl(value) {
  let url;
  if (typeof value === 'string' && value.length <= 2048 && !/[\x00-\x20\x7f]/u.test(value)) {
    try { url = new URL(value); } catch { /* reported below */ }
  }
  if (!url || url.username || url.password || url.search || url.hash || /[?#]/u.test(value) ||
      (url.protocol !== 'https:' && (url.protocol !== 'http:' || !isLoopback(url.hostname)))) {
    throw new AppError(400, 'Base URL 须为无账号、参数或片段的 HTTPS 地址，或本机 HTTP。');
  }
  return url.href.replace(/\/+$/u, '');
}

function classifyApiKey(value) {
  if (typeof value !== 'string' || !value.trim()) return { hasKey: false, keyKind: 'none' };
  const trimmed = value.trim();
  if (trimmed.startsWith('!')) return { hasKey: true, keyKind: 'command' };
  if (envKeyPattern.test(trimmed)) return { hasKey: true, keyKind: 'env', keyRef: trimmed };
  return { hasKey: true, keyKind: 'literal' };
}

function cleanProviderId(input) {
  const raw = typeof input.provider === 'string' ? input.provider.trim() : '';
  if (!raw || !providerPattern.test(raw) || raw.includes('..')) {
    throw new AppError(400, '服务商标识仅允许字母、数字、点、下划线和短横线（1–64 字符）。');
  }
  return raw;
}

function cleanModelId(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw || !modelPattern.test(raw) || raw.endsWith('/') || raw.includes('..')) {
    throw new AppError(400, '模型 ID 格式无效。');
  }
  return raw;
}

function validateModelConfig(input, existingProvider, existingModel, { source }) {
  const provider = cleanProviderId(input);
  const protocol = typeof input.protocol === 'string' ? input.protocol.trim() : '';
  const existingProtocol = existingModel?.api ?? existingProvider?.api;
  if (!supportedProtocols.has(protocol) && !(existingProtocol && protocol === existingProtocol)) {
    throw new AppError(400, '请选择支持的模型协议。');
  }
  const modelId = cleanModelId(input.modelId ?? input.id);
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : modelId;
  if (name.length > 120 || /[\x00-\x1f\x7f]/u.test(name)) {
    throw new AppError(400, '请输入 1 至 120 字的显示名称。');
  }
  const contextWindow = input.contextWindow;
  const maxOutputTokens = input.maxOutputTokens;
  if (!Number.isSafeInteger(contextWindow) || contextWindow < 4096 || contextWindow > 2_000_000 ||
      !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 128 || maxOutputTokens > 200_000 ||
      maxOutputTokens >= contextWindow) {
    throw new AppError(400, '上下文窗口须在 4,096–2,000,000 token，最大输出须在 128–200,000 token 且小于窗口。');
  }
  if (typeof input.reasoning !== 'boolean') throw new AppError(400, '思考能力选项无效。');

  const baseUrl = normalizeUrl(input.baseUrl);
  if (input.apiKey !== undefined && typeof input.apiKey !== 'string') throw new AppError(400, 'API Key 格式无效。');
  let apiKey = input.apiKey?.trim();
  const prevBaseUrl = typeof (existingModel?.baseUrl ?? existingProvider?.baseUrl) === 'string'
    ? (existingModel?.baseUrl ?? existingProvider?.baseUrl).replace(/\/+$/u, '')
    : '';
  const prevProtocol = existingModel?.api ?? existingProvider?.api ?? '';
  const sameEndpoint = Boolean(existingProvider) && prevBaseUrl === baseUrl && (!prevProtocol || prevProtocol === protocol);

  if (!apiKey && sameEndpoint && typeof existingProvider?.apiKey === 'string' && existingProvider.apiKey.trim()) {
    apiKey = existingProvider.apiKey;
  }
  if (!apiKey) {
    throw new AppError(400, '增加配置或更换协议、Base URL 时须输入该端点的 API Key。');
  }
  if (input.apiKey?.trim()) {
    if (apiKey.length > 4096 || /[\x00-\x20\x7f]/u.test(apiKey) || apiKey.startsWith('!')) {
      throw new AppError(400, 'API Key 格式无效，不能包含空白、控制字符或命令表达式。');
    }
    if (source === 'web') {
      if (apiKey.includes('$')) {
        throw new AppError(400, '网页端 API Key 必须为单个字面值，不能使用命令或环境变量表达式（终端 /pi model 支持 $ENV_VAR）。');
      }
    } else if (apiKey.includes('$') && !envKeyPattern.test(apiKey)) {
      throw new AppError(400, '环境变量引用格式应为 $ENV_NAME（例如 $DEEPSEEK_API_KEY）。');
    }
  }

  return { provider, protocol, modelId, name, baseUrl, contextWindow, maxOutputTokens, reasoning: input.reasoning, apiKey };
}

function projectModels(doc) {
  const list = [];
  for (const [provider, cfg] of Object.entries(doc.providers ?? {})) {
    if (!plainObject(cfg) || !Array.isArray(cfg.models)) continue;
    const keyInfo = classifyApiKey(cfg.apiKey);
    const providerBaseUrl = typeof cfg.baseUrl === 'string' ? cfg.baseUrl.replace(/\/+$/u, '') : '';
    const providerApi = typeof cfg.api === 'string' ? cfg.api : '';
    for (const model of cfg.models) {
      if (!plainObject(model) || typeof model.id !== 'string' || !model.id) continue;
      const protocol = typeof model.api === 'string' && model.api ? model.api : providerApi;
      const baseUrl = typeof model.baseUrl === 'string' && model.baseUrl ? model.baseUrl.replace(/\/+$/u, '') : providerBaseUrl;
      const contextWindow = Number.isSafeInteger(model.contextWindow) && model.contextWindow > 0 ? model.contextWindow : 128_000;
      const maxOutputTokens = Number.isSafeInteger(model.maxTokens) && model.maxTokens > 0 ? model.maxTokens : 16_384;
      list.push({
        provider,
        id: model.id,
        modelId: model.id,
        name: typeof model.name === 'string' && model.name.trim() ? model.name.trim() : model.id,
        protocol,
        baseUrl,
        contextWindow,
        maxOutputTokens,
        reasoning: Boolean(model.reasoning),
        hasKey: keyInfo.hasKey,
        keyKind: keyInfo.keyKind,
        ...(keyInfo.keyRef ? { keyRef: keyInfo.keyRef } : {}),
      });
    }
  }
  return list;
}

export function createWebModels({ agentDir, builtinProviders = defaultBuiltinProviders }) {
  const modelsPath = join(agentDir, 'models.json');
  const legacyDir = join(agentDir, 'deeppi');
  const legacyPath = join(legacyDir, legacyFileName);
  const builtins = builtinProviders instanceof Set ? builtinProviders : new Set(builtinProviders);

  let cacheStamp = '';
  let cachedDoc = { providers: {} };
  let cachedError;

  function loadCurrent() {
    const stamp = fileStamp(modelsPath);
    if (stamp === cacheStamp && stamp !== 'error') {
      return { doc: cachedDoc, error: cachedError };
    }
    try {
      const { doc } = readModelsFile(modelsPath);
      cachedDoc = doc;
      cachedError = undefined;
      cacheStamp = stamp;
    } catch {
      cachedDoc = { providers: {} };
      cachedError = 'Pi models.json 无法读取或格式无效，请检查 Pi 数据目录中的 models.json；未覆盖现有内容。';
      cacheStamp = stamp;
    }
    return { doc: cachedDoc, error: cachedError };
  }

  function migrateLegacyWebModels() {
    let stored;
    try { stored = readPrivateJson(legacyPath, 256 * 1024); }
    catch { return; }
    if (!stored || stored.version !== 1 || !Array.isArray(stored.models) || !stored.models.length) return;
    const { doc, error } = loadCurrent();
    if (error) return;
    const next = structuredClone(doc);
    let added = false;
    for (const item of stored.models) {
      if (!plainObject(item) || typeof item.slug !== 'string' || !item.slug) continue;
      const provider = item.slug.startsWith('deeppi-web-') ? item.slug : `deeppi-web-${item.slug}`;
      if (next.providers[provider]) continue;
      try {
        const parsed = validateModelConfig({ ...item, provider }, undefined, undefined, { source: 'web' });
        next.providers[provider] = {
          name: parsed.name,
          baseUrl: parsed.baseUrl,
          api: parsed.protocol,
          apiKey: parsed.apiKey,
          models: [{
            id: parsed.modelId,
            name: parsed.name,
            reasoning: parsed.reasoning,
            input: ['text'],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: parsed.contextWindow,
            maxTokens: parsed.maxOutputTokens,
          }],
        };
        added = true;
      } catch { /* skip malformed legacy entries */ }
    }
    if (!added) return;
    try {
      writeModelsFile(agentDir, 'models.json', `${JSON.stringify(next, null, 2)}\n`);
      cacheStamp = '';
      loadCurrent();
      try { renameSync(legacyPath, `${legacyPath}.migrated`); } catch { /* Best effort. */ }
    } catch { /* Keep legacy file untouched on write error. */ }
  }

  migrateLegacyWebModels();
  loadCurrent();

  function snapshot() {
    const { doc, error } = loadCurrent();
    return {
      path: modelsPath,
      models: projectModels(doc),
      ...(error ? { error } : {}),
    };
  }

  function hasProvider(providerId) {
    if (typeof providerId !== 'string' || !providerId) return false;
    const { doc, error } = loadCurrent();
    return !error && Object.hasOwn(doc.providers, providerId);
  }

  async function refreshRegistry(modelRegistry) {
    if (!modelRegistry?.refresh) return;
    await modelRegistry.refresh({ allowNetwork: false });
  }

  async function commitWithRollback(previousRaw, nextDoc, modelRegistry) {
    const serialized = `${JSON.stringify(nextDoc, null, 2)}\n`;
    try {
      writeModelsFile(agentDir, 'models.json', serialized);
    } catch {
      throw new AppError(500, '无法保存 Pi models.json，请检查 Pi 数据目录与权限。');
    }
    cacheStamp = '';
    loadCurrent();
    try {
      await refreshRegistry(modelRegistry);
      const regError = modelRegistry?.getError?.();
      if (typeof regError === 'string' && regError.trim()) {
        throw new Error(regError);
      }
    } catch (cause) {
      try {
        if (previousRaw === null) unlinkSync(modelsPath);
        else writeModelsFile(agentDir, 'models.json', previousRaw);
        cacheStamp = '';
        loadCurrent();
        await refreshRegistry(modelRegistry).catch(() => {});
      } catch { /* Best effort rollback. */ }
      if (cause instanceof AppError) throw cause;
      throw new AppError(400, 'Pi 未接受此模型配置，已回滚 models.json，请检查协议与地址。');
    }
  }

  async function apply(input, selected, options = {}) {
    const source = options.source === 'terminal' ? 'terminal' : 'web';
    const modelRegistry = options.modelRegistry;
    const allowBuiltinOverride = options.allowBuiltinOverride === true;

    if (!plainObject(input)) throw new AppError(400, '模型配置请求无效。');

    if (input.action === 'reload') {
      cacheStamp = '';
      const { error } = loadCurrent();
      await refreshRegistry(modelRegistry);
      if (error) throw new AppError(409, error);
      return null;
    }

    let previousRaw;
    let currentDoc;
    try {
      ({ raw: previousRaw, doc: currentDoc } = readModelsFile(modelsPath));
    } catch {
      throw new AppError(409, 'Pi models.json 无法读取或格式无效，请先修复文件后再操作。');
    }

    if (input.action === 'remove') {
      const provider = cleanProviderId(input);
      const providerCfg = currentDoc.providers[provider];
      if (!plainObject(providerCfg)) throw new AppError(404, '未在 Pi models.json 中找到此服务商配置。');
      const models = Array.isArray(providerCfg.models) ? [...providerCfg.models] : [];
      const requestedModelId = typeof input.modelId === 'string' && input.modelId.trim()
        ? input.modelId.trim()
        : typeof input.id === 'string' && input.id.trim()
          ? input.id.trim()
          : '';
      const removeProvider = input.removeProvider === true;

      if (removeProvider || (!requestedModelId && models.length <= 1)) {
        if (selected?.provider === provider && (!models.length || models.some(m => m.id === selected.id))) {
          throw new AppError(409, '请先切换当前模型，再移除此配置。');
        }
        delete currentDoc.providers[provider];
      } else {
        if (!requestedModelId) throw new AppError(400, '该服务商下包含多个模型，请指定要移除的模型 ID。');
        const idx = models.findIndex(m => m.id === requestedModelId);
        if (idx === -1) throw new AppError(404, '未在该服务商下找到对应的模型 ID。');
        if (selected?.provider === provider && selected?.id === requestedModelId) {
          throw new AppError(409, '请先切换当前模型，再移除此配置。');
        }
        models.splice(idx, 1);
        const hasOtherConfig = Boolean(providerCfg.oauth)
          || (plainObject(providerCfg.modelOverrides) && Object.keys(providerCfg.modelOverrides).length > 0);
        if (models.length === 0 && !hasOtherConfig) {
          delete currentDoc.providers[provider];
        } else {
          currentDoc.providers[provider] = { ...providerCfg, models };
        }
      }
      await commitWithRollback(previousRaw, currentDoc, modelRegistry);
      return null;
    }

    if (input.action !== 'save' || (input.editing !== undefined && typeof input.editing !== 'boolean')) {
      throw new AppError(400, '模型配置操作无效。');
    }

    const editing = input.editing === true;
    const provider = cleanProviderId(input);
    const existingProvider = plainObject(currentDoc.providers[provider]) ? currentDoc.providers[provider] : undefined;
    const existingModels = Array.isArray(existingProvider?.models) ? existingProvider.models : [];
    const lookupModelId = editing
      ? (typeof input.previousModelId === 'string' && input.previousModelId.trim()
        ? input.previousModelId.trim()
        : (typeof input.modelId === 'string' && input.modelId.trim() ? input.modelId.trim() : existingModels[0]?.id ?? ''))
      : '';
    const existingModelIndex = editing ? existingModels.findIndex(m => m.id === lookupModelId) : -1;
    const existingModel = existingModelIndex >= 0 ? existingModels[existingModelIndex] : undefined;

    if (editing && !existingModel) {
      throw new AppError(404, '找不到要编辑的模型配置。');
    }

    const isBuiltin = builtins.has(provider);
    const authStatus = modelRegistry?.getProviderAuthStatus?.(provider);
    const hasStoredLogin = authStatus?.source === 'stored' || Boolean(modelRegistry?.isUsingOAuth?.({ provider }));
    if (isBuiltin) {
      if (source === 'web' && (!existingProvider || hasStoredLogin)) {
        throw new AppError(409, `服务商标识「${provider}」为 Pi 内置服务商，为避免影响 /login 凭据，请使用自定义标识（如 my-${provider}）。`);
      }
      if (source === 'terminal' && hasStoredLogin && !allowBuiltinOverride) {
        throw new AppError(409, `服务商「${provider}」存在已保存的 /login 凭据（Pi 会优先使用 /login 凭据）。建议使用自定义标识如 my-${provider}，或在交互向导中确认覆盖。`);
      }
    }

    const record = validateModelConfig(input, existingProvider, existingModel, { source });
    const duplicateIndex = existingModels.findIndex(m => m.id === record.modelId);

    if (!editing && duplicateIndex >= 0) {
      throw new AppError(409, `服务商「${record.provider}」下已存在模型「${record.modelId}」，请编辑或更换模型 ID。`);
    }
    if (editing && duplicateIndex >= 0 && duplicateIndex !== existingModelIndex) {
      throw new AppError(409, `服务商「${record.provider}」下已存在模型「${record.modelId}」。`);
    }

    const totalModels = projectModels(currentDoc).length;
    if (!editing && totalModels >= maxConfiguredModels) {
      throw new AppError(409, `最多可在 models.json 中通过 Deeppi 管理 ${maxConfiguredModels} 个自定义模型。`);
    }

    const selectedThisModel = Boolean(existingModel && selected?.provider === record.provider && selected?.id === existingModel.id);
    if (selectedThisModel && record.modelId !== existingModel.id) {
      throw new AppError(409, '修改当前使用模型的 ID 前，请先切换到其他模型。');
    }

    const nextModelEntry = {
      ...(existingModel ? structuredClone(existingModel) : {}),
      id: record.modelId,
      name: record.name,
      reasoning: record.reasoning,
      input: Array.isArray(existingModel?.input) && existingModel.input.length ? existingModel.input : ['text'],
      cost: plainObject(existingModel?.cost) ? existingModel.cost : { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: record.contextWindow,
      maxTokens: record.maxOutputTokens,
    };

    const nextProvider = existingProvider ? structuredClone(existingProvider) : {};
    const providerModelCount = existingModels.length;
    const singleModelProvider = !existingProvider || (editing && providerModelCount === 1);

    if (singleModelProvider) {
      nextProvider.name = typeof input.providerName === 'string' && input.providerName.trim()
        ? input.providerName.trim()
        : (existingProvider?.name || record.name);
      nextProvider.baseUrl = record.baseUrl;
      nextProvider.api = record.protocol;
      nextProvider.apiKey = record.apiKey;
      delete nextModelEntry.api;
      delete nextModelEntry.baseUrl;
    } else {
      // Multi-model provider: update shared provider credentials/defaults when matching or missing,
      // and store per-model overrides only when a model differs from the provider defaults.
      const providerUrl = typeof nextProvider.baseUrl === 'string' ? nextProvider.baseUrl.replace(/\/+$/u, '') : '';
      const providerApi = typeof nextProvider.api === 'string' ? nextProvider.api : '';
      if (!providerUrl) nextProvider.baseUrl = record.baseUrl;
      if (!providerApi) nextProvider.api = record.protocol;
      if (input.apiKey?.trim() || !nextProvider.apiKey) nextProvider.apiKey = record.apiKey;
      if (providerUrl && providerUrl !== record.baseUrl) nextModelEntry.baseUrl = record.baseUrl;
      else delete nextModelEntry.baseUrl;
      if (providerApi && providerApi !== record.protocol) nextModelEntry.api = record.protocol;
      else delete nextModelEntry.api;
    }

    const nextModels = [...existingModels.map(m => structuredClone(m))];
    if (editing) nextModels[existingModelIndex] = nextModelEntry;
    else nextModels.push(nextModelEntry);
    nextProvider.models = nextModels;

    currentDoc.providers[record.provider] = nextProvider;
    await commitWithRollback(previousRaw, currentDoc, modelRegistry);
    return { provider: record.provider, id: record.modelId };
  }

  return { path: modelsPath, snapshot, hasProvider, apply };
}
