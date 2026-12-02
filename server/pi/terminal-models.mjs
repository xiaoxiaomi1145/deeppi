import { AppError } from '../settings.mjs';
import { modelProtocols } from './web-models.mjs';

const subcommands = [
  { value: 'list', label: 'list', description: '查看 Pi models.json 中的模型配置' },
  { value: 'add', label: 'add', description: '添加模型到 Pi models.json（可带参数或交互填写）' },
  { value: 'edit', label: 'edit', description: '编辑 models.json 中的已有模型' },
  { value: 'use', label: 'use', description: '切换当前会话使用的模型（provider/modelId）' },
  { value: 'remove', label: 'remove', description: '从 Pi models.json 移除模型或服务商' },
  { value: 'reload', label: 'reload', description: '从磁盘重新加载 Pi models.json' },
  { value: 'path', label: 'path', description: '显示 Pi models.json 文件路径' },
];

const usageText = [
  '用法：/pi model 或 /models [子命令]',
  '  （无参数）打开终端交互式模型配置向导（直接读写 Pi models.json）',
  '  list                                             查看当前 models.json 配置',
  '  add <provider> <modelId> <baseUrl> <key|$ENV> [protocol]',
  '  add -p <provider> -m <modelId> -u <url> -k <key|$ENV> [--api ...] [--name ...] [--context N] [--max-tokens N] [--reasoning] [--no-use]',
  '  edit [provider/modelId]                          交互式编辑已有模型',
  '  use <provider/modelId>                           切换当前会话模型',
  '  remove <provider[/modelId]>                      移除指定模型或整个服务商',
  '  reload                                           从磁盘重载 Pi models.json',
  '  path                                             显示 models.json 路径',
].join('\n');

export function tokenizeArgs(input) {
  const tokens = [];
  let current = '';
  let quote = '';
  let hasToken = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < input.length) {
        i += 1;
        current += input[i];
      } else if (ch === quote) {
        quote = '';
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (quote) throw new AppError(400, '命令参数缺少闭合引号。');
  if (hasToken) tokens.push(current);
  return tokens;
}

function parsePositiveInt(raw, label) {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) throw new AppError(400, `${label}必须是正整数。`);
  return value;
}

function suggestProviderId(baseUrl, protocol) {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    const parts = host.split('.').filter(Boolean);
    const base = parts.length >= 2 ? parts[parts.length - 2] : parts[0];
    const clean = (base || 'custom').replace(/[^a-z0-9_-]+/gu, '-').replace(/^-+|-+$/gu, '');
    if (clean && clean !== 'localhost' && !/^\d+$/u.test(clean)) return `my-${clean}`;
  } catch { /* ignore */ }
  return protocol.startsWith('anthropic') ? 'my-anthropic'
    : protocol.startsWith('google') ? 'my-gemini'
      : 'my-gateway';
}

export function parseAddArgs(tokens) {
  const opts = {
    provider: '',
    modelId: '',
    baseUrl: '',
    apiKey: '',
    protocol: 'openai-completions',
    name: '',
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    reasoning: false,
    use: true,
    editing: false,
    allowBuiltinOverride: false,
  };
  const positional = [];
  const nextValue = (index, flag) => {
    if (index + 1 >= tokens.length) throw new AppError(400, `参数 ${flag} 缺少取值。`);
    return tokens[index + 1];
  };
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === '-p' || token === '--provider') { opts.provider = nextValue(i, token); i += 1; }
    else if (token === '-m' || token === '--model') { opts.modelId = nextValue(i, token); i += 1; }
    else if (token === '-u' || token === '--url' || token === '--base-url') { opts.baseUrl = nextValue(i, token); i += 1; }
    else if (token === '-k' || token === '--key' || token === '--api-key') { opts.apiKey = nextValue(i, token); i += 1; }
    else if (token === '--key-env') {
      const envName = nextValue(i, token).replace(/^\$/u, '');
      opts.apiKey = `$${envName}`;
      i += 1;
    } else if (token === '-a' || token === '--api' || token === '--protocol') { opts.protocol = nextValue(i, token); i += 1; }
    else if (token === '-n' || token === '--name') { opts.name = nextValue(i, token); i += 1; }
    else if (token === '--context' || token === '--context-window') { opts.contextWindow = parsePositiveInt(nextValue(i, token), '上下文窗口'); i += 1; }
    else if (token === '--max-tokens' || token === '--max-output') { opts.maxOutputTokens = parsePositiveInt(nextValue(i, token), '最大输出'); i += 1; }
    else if (token === '--reasoning') { opts.reasoning = true; }
    else if (token === '--no-reasoning') { opts.reasoning = false; }
    else if (token === '--use') { opts.use = true; }
    else if (token === '--no-use') { opts.use = false; }
    else if (token === '--edit') { opts.editing = true; }
    else if (token === '--force-builtin') { opts.allowBuiltinOverride = true; }
    else if (token.startsWith('-')) { throw new AppError(400, `未知参数：${token}`); }
    else { positional.push(token); }
  }
  if (positional.length > 0) {
    if (!opts.provider && positional[0]) opts.provider = positional[0];
    if (!opts.modelId && positional[1]) opts.modelId = positional[1];
    if (!opts.baseUrl && positional[2]) opts.baseUrl = positional[2];
    if (!opts.apiKey && positional[3]) opts.apiKey = positional[3];
    if (positional[4]) opts.protocol = positional[4];
    if (positional.length > 5) throw new AppError(400, '位置参数过多。请使用 /pi model add <provider> <modelId> <baseUrl> <key|$ENV> [protocol]。');
  }
  if (!opts.provider || !opts.modelId || !opts.baseUrl) {
    throw new AppError(400, '缺少必要参数。用法：/pi model add <provider> <modelId> <baseUrl> <key|$ENV> [protocol]');
  }
  return opts;
}

function keySummary(model) {
  if (model.keyKind === 'env' && model.keyRef) return model.keyRef;
  if (model.keyKind === 'command') return '命令凭据';
  if (model.hasKey) return '已保存密钥';
  return '未配置密钥';
}

export function formatModelSummary(snapshot, activeModel) {
  const header = `Pi 模型配置（${snapshot.path}）：`;
  if (snapshot.error) return `${header}\n错误：${snapshot.error}`;
  if (!snapshot.models.length) {
    return `${header}\n暂无自定义模型。运行 /pi model（或 /models）可交互添加，也可直接编辑该文件。`;
  }
  const lines = snapshot.models.map(item => {
    const active = activeModel && activeModel.provider === item.provider && activeModel.id === item.id ? ' ★ 当前' : '';
    const extra = [
      item.protocol || '默认协议',
      item.baseUrl || '默认地址',
      `${item.contextWindow}/${item.maxOutputTokens}`,
      item.reasoning ? '支持思考' : '',
      keySummary(item),
    ].filter(Boolean).join(' · ');
    return `- ${item.provider}/${item.id}${item.name && item.name !== item.id ? ` (${item.name})` : ''}${active}\n  ${extra}`;
  });
  return [header, ...lines].join('\n');
}

function splitTarget(raw) {
  const clean = raw.trim();
  if (!clean) return { provider: '', modelId: '' };
  const slash = clean.indexOf('/');
  if (slash === -1) return { provider: clean, modelId: '' };
  return { provider: clean.slice(0, slash).trim(), modelId: clean.slice(slash + 1).trim() };
}

export function createTerminalModels({ pi, webModels, onChanged }) {
  const currentSelected = ctx => (ctx.model && ctx.model.api !== 'unknown' ? ctx.model : null);

  async function selectInSession(ctx, provider, modelId) {
    const found = ctx.modelRegistry.find?.(provider, modelId)
      ?? ctx.modelRegistry.getAvailable().find(m => m.provider === provider && m.id === modelId);
    if (!found) {
      return `已保存到 Pi models.json，但未在可用目录找到 ${provider}/${modelId}（若使用 $ENV_VAR 请确认环境变量已导出）。`;
    }
    const switched = await pi.setModel(found);
    if (!switched) {
      return `已保存到 Pi models.json，但 Pi 未能切换到 ${provider}/${modelId}，请检查认证凭据。`;
    }
    return '';
  }

  async function runInteractiveEditOrAdd(ctx, existing = null) {
    const editing = Boolean(existing);
    const protocolChoices = modelProtocols.map(item => `${item.id} — ${item.label}`);
    if (existing?.protocol && !modelProtocols.some(item => item.id === existing.protocol)) {
      protocolChoices.unshift(`${existing.protocol} — 当前自定义协议`);
    }
    const pickedProto = await ctx.ui.select(
      editing ? `编辑 ${existing.provider}/${existing.id}：选择协议（当前 ${existing.protocol || '未指定'}）` : '选择模型协议',
      protocolChoices,
    );
    if (!pickedProto) return;
    const protocol = pickedProto.split(' — ')[0].trim();
    const protoMeta = modelProtocols.find(item => item.id === protocol);

    const urlDefault = existing?.baseUrl || protoMeta?.defaultUrl || 'https://api.openai.com/v1';
    const rawUrl = await ctx.ui.input(
      `Base URL（留空使用 ${urlDefault}）`,
      urlDefault,
    );
    if (rawUrl === undefined) return;
    const baseUrl = (rawUrl.trim() || urlDefault).replace(/\/+$/u, '');

    const sameEndpoint = Boolean(existing) && existing.protocol === protocol && existing.baseUrl.replace(/\/+$/u, '') === baseUrl;
    const keyHint = sameEndpoint && existing?.hasKey
      ? `留空保留当前配置（${keySummary(existing)}），或输入新密钥 / $ENV_VAR`
      : '输入字面 API Key 或环境变量引用（如 $DEEPSEEK_API_KEY）';
    const rawKey = await ctx.ui.input(`API Key（${keyHint}）`, sameEndpoint ? '' : '$OPENAI_API_KEY');
    if (rawKey === undefined) return;
    const apiKey = rawKey.trim();

    const rawModelId = await ctx.ui.input(
      editing ? `模型 ID（留空保持 ${existing.id}）` : '模型 ID（如 deepseek-chat、gpt-4o、claude-sonnet-4-5）',
      existing?.id || 'deepseek-chat',
    );
    if (rawModelId === undefined) return;
    const modelId = rawModelId.trim() || existing?.id || '';
    if (!modelId) {
      ctx.ui.notify('模型 ID 不能为空。', 'warning');
      return;
    }

    let provider = existing?.provider ?? '';
    if (!editing) {
      const suggested = suggestProviderId(baseUrl, protocol);
      const rawProvider = await ctx.ui.input(
        `服务商标识（写入 models.json 的 provider 名称，留空使用 ${suggested}）`,
        suggested,
      );
      if (rawProvider === undefined) return;
      provider = rawProvider.trim() || suggested;
    }

    let allowBuiltinOverride = false;
    const authStatus = ctx.modelRegistry.getProviderAuthStatus?.(provider);
    if (authStatus?.source === 'stored' || ctx.modelRegistry.isUsingOAuth?.({ provider })) {
      const confirmed = await ctx.ui.confirm(
        `服务商 ${provider} 已有 /login 凭据`,
        `Pi 会优先使用已保存的 /login 凭据而非 models.json 的 apiKey。建议改用自定义标识（如 my-${provider}）。仍要继续写入 ${provider}？`,
      );
      if (!confirmed) return;
      allowBuiltinOverride = true;
    }

    const nameDefault = existing?.name || modelId;
    const rawName = await ctx.ui.input(`显示名称（可选，留空使用 ${nameDefault}）`, nameDefault);
    if (rawName === undefined) return;
    const name = rawName.trim() || nameDefault;

    const limitsDefault = `${existing?.contextWindow ?? 128_000}/${existing?.maxOutputTokens ?? 16_384}`;
    const rawLimits = await ctx.ui.input(`上下文窗口 / 最大输出 token（留空使用 ${limitsDefault}）`, limitsDefault);
    if (rawLimits === undefined) return;
    let contextWindow = existing?.contextWindow ?? 128_000;
    let maxOutputTokens = existing?.maxOutputTokens ?? 16_384;
    if (rawLimits.trim()) {
      const parts = rawLimits.trim().split(/[\s/,]+/u).filter(Boolean);
      if (parts.length !== 2) {
        ctx.ui.notify('上下文窗口与最大输出请按 "128000/16384" 格式填写。', 'warning');
        return;
      }
      contextWindow = parsePositiveInt(parts[0], '上下文窗口');
      maxOutputTokens = parsePositiveInt(parts[1], '最大输出');
    }

    const reasoning = await ctx.ui.confirm(
      '思考能力（reasoning）',
      `模型 ${modelId} 是否支持思考强度调节？（当前默认：${existing?.reasoning ? '支持' : '否'}）`,
    );

    const useNow = await ctx.ui.confirm(
      '设为当前会话模型？',
      `保存到 ${webModels.path} 后，立即切换当前 Pi 会话到 ${provider}/${modelId}？`,
    );

    const ref = await webModels.apply({
      action: 'save',
      editing,
      provider,
      modelId,
      ...(editing ? { previousModelId: existing.id } : {}),
      protocol,
      baseUrl,
      name,
      contextWindow,
      maxOutputTokens,
      reasoning,
      ...(apiKey ? { apiKey } : {}),
    }, currentSelected(ctx), {
      source: 'terminal',
      modelRegistry: ctx.modelRegistry,
      allowBuiltinOverride,
    });

    let warn = '';
    if (useNow && ref) warn = await selectInSession(ctx, ref.provider, ref.id);
    onChanged?.();
    if (warn) ctx.ui.notify(warn, 'warning');
    else ctx.ui.notify(`${editing ? '已更新' : '已保存'} Pi 模型 ${ref.provider}/${ref.id}${useNow ? ' 并已切换使用' : ''}（${webModels.path}）。`, 'info');
  }

  async function pickExistingModel(ctx, title) {
    const snap = webModels.snapshot();
    if (snap.error) throw new AppError(409, snap.error);
    if (!snap.models.length) {
      ctx.ui.notify('Pi models.json 中暂无自定义模型。', 'info');
      return null;
    }
    const active = currentSelected(ctx);
    const labels = snap.models.map(item => {
      const mark = active && active.provider === item.provider && active.id === item.id ? ' ★' : '';
      return `${item.provider}/${item.id}${mark} — ${item.baseUrl || item.protocol}`;
    });
    const picked = await ctx.ui.select(title, labels);
    if (!picked) return null;
    const index = labels.indexOf(picked);
    return index >= 0 ? snap.models[index] : null;
  }

  async function runInteractiveMenu(ctx) {
    if (!ctx.hasUI) {
      ctx.ui.notify(`${formatModelSummary(webModels.snapshot(), currentSelected(ctx))}\n\n${usageText}`, 'info');
      return;
    }
    const snap = webModels.snapshot();
    const choices = ['➕ 添加自定义模型'];
    if (snap.models.length) {
      choices.push('✏️ 编辑已有模型', '🔄 切换为已配置的自定义模型', '🗑️ 移除自定义模型');
    }
    choices.push('📋 查看当前 models.json 配置', '↻ 从磁盘重载 models.json');
    const picked = await ctx.ui.select(`Pi 模型配置（${webModels.path}）`, choices);
    if (!picked) return;

    if (picked.startsWith('➕')) {
      await runInteractiveEditOrAdd(ctx, null);
      return;
    }
    if (picked.startsWith('✏️')) {
      const target = await pickExistingModel(ctx, '选择要编辑的模型');
      if (target) await runInteractiveEditOrAdd(ctx, target);
      return;
    }
    if (picked.startsWith('🔄')) {
      const target = await pickExistingModel(ctx, '选择要切换的模型');
      if (!target) return;
      const warn = await selectInSession(ctx, target.provider, target.id);
      onChanged?.();
      ctx.ui.notify(warn || `已切换当前模型为 ${target.provider}/${target.id}。`, warn ? 'warning' : 'info');
      return;
    }
    if (picked.startsWith('🗑️')) {
      const target = await pickExistingModel(ctx, '选择要移除的模型');
      if (!target) return;
      const confirmed = await ctx.ui.confirm('确认移除模型？', `将从 ${webModels.path} 移除 ${target.provider}/${target.id}。`);
      if (!confirmed) return;
      await webModels.apply(
        { action: 'remove', provider: target.provider, modelId: target.id },
        currentSelected(ctx),
        { source: 'terminal', modelRegistry: ctx.modelRegistry },
      );
      onChanged?.();
      ctx.ui.notify(`已从 Pi models.json 移除 ${target.provider}/${target.id}。`, 'info');
      return;
    }
    if (picked.startsWith('📋')) {
      ctx.ui.notify(formatModelSummary(webModels.snapshot(), currentSelected(ctx)), 'info');
      return;
    }
    if (picked.startsWith('↻')) {
      await webModels.apply({ action: 'reload' }, currentSelected(ctx), { source: 'terminal', modelRegistry: ctx.modelRegistry });
      onChanged?.();
      ctx.ui.notify(`已从 ${webModels.path} 重载 Pi 模型目录。`, 'info');
    }
  }

  async function handleCommand(args, ctx) {
    try {
      const tokens = tokenizeArgs(args);
      const sub = (tokens[0] ?? '').toLowerCase();
      const rest = tokens.slice(1);

      if (!sub) {
        await runInteractiveMenu(ctx);
        return;
      }
      if (sub === 'help' || sub === '-h' || sub === '--help') {
        ctx.ui.notify(usageText, 'info');
        return;
      }
      if (sub === 'path') {
        ctx.ui.notify(`Pi 模型配置文件：${webModels.path}`, 'info');
        return;
      }
      if (sub === 'list' || sub === 'ls') {
        ctx.ui.notify(formatModelSummary(webModels.snapshot(), currentSelected(ctx)), 'info');
        return;
      }
      if (sub === 'reload') {
        await webModels.apply({ action: 'reload' }, currentSelected(ctx), { source: 'terminal', modelRegistry: ctx.modelRegistry });
        onChanged?.();
        ctx.ui.notify(`已从 ${webModels.path} 重载 Pi 模型目录。`, 'info');
        return;
      }
      if (sub === 'add') {
        if (!rest.length) {
          if (!ctx.hasUI) throw new AppError(400, usageText);
          await runInteractiveEditOrAdd(ctx, null);
          return;
        }
        const parsed = parseAddArgs(rest);
        const ref = await webModels.apply({
          action: 'save',
          editing: parsed.editing,
          provider: parsed.provider,
          modelId: parsed.modelId,
          protocol: parsed.protocol,
          baseUrl: parsed.baseUrl,
          name: parsed.name || parsed.modelId,
          contextWindow: parsed.contextWindow,
          maxOutputTokens: parsed.maxOutputTokens,
          reasoning: parsed.reasoning,
          ...(parsed.apiKey ? { apiKey: parsed.apiKey } : {}),
        }, currentSelected(ctx), {
          source: 'terminal',
          modelRegistry: ctx.modelRegistry,
          allowBuiltinOverride: parsed.allowBuiltinOverride,
        });
        let warn = '';
        if (parsed.use && ref) warn = await selectInSession(ctx, ref.provider, ref.id);
        onChanged?.();
        if (warn) ctx.ui.notify(warn, 'warning');
        else ctx.ui.notify(`已保存 Pi 模型 ${ref.provider}/${ref.id}${parsed.use ? ' 并已切换使用' : ''}（${webModels.path}）。`, 'info');
        return;
      }
      if (sub === 'edit') {
        if (!ctx.hasUI) throw new AppError(400, '交互式编辑需要在 Pi 终端中运行，或使用 /pi model add --edit ...');
        let target = null;
        if (rest[0]) {
          const { provider, modelId } = splitTarget(rest[0]);
          const snap = webModels.snapshot();
          const matches = snap.models.filter(m => m.provider === provider && (!modelId || m.id === modelId));
          if (matches.length !== 1) throw new AppError(404, '未找到唯一匹配的模型，请使用 provider/modelId。');
          target = matches[0];
        } else {
          target = await pickExistingModel(ctx, '选择要编辑的模型');
        }
        if (target) await runInteractiveEditOrAdd(ctx, target);
        return;
      }
      if (sub === 'use') {
        if (!rest[0]) throw new AppError(400, '用法：/pi model use <provider/modelId>');
        const { provider, modelId } = splitTarget(rest[0]);
        const available = ctx.modelRegistry.getAvailable();
        const found = modelId
          ? (ctx.modelRegistry.find?.(provider, modelId) ?? available.find(m => m.provider === provider && m.id === modelId))
          : (() => {
            const matches = available.filter(m => m.id === provider || m.provider === provider);
            return matches.length === 1 ? matches[0] : undefined;
          })();
        if (!found) throw new AppError(404, `未找到可用模型 ${rest[0]}，请使用 provider/modelId（如 my-gw/deepseek-chat）。`);
        if (!await pi.setModel(found)) throw new AppError(400, `Pi 未能切换到模型 ${found.provider}/${found.id}，请检查认证凭据。`);
        onChanged?.();
        ctx.ui.notify(`已切换当前模型为 ${found.provider}/${found.id}。`, 'info');
        return;
      }
      if (sub === 'remove' || sub === 'rm' || sub === 'delete') {
        if (!rest[0]) throw new AppError(400, '用法：/pi model remove <provider[/modelId]>');
        const { provider, modelId } = splitTarget(rest[0]);
        const removeProvider = !modelId && rest.includes('--all');
        await webModels.apply(
          { action: 'remove', provider, ...(modelId ? { modelId } : {}), ...(removeProvider ? { removeProvider: true } : {}) },
          currentSelected(ctx),
          { source: 'terminal', modelRegistry: ctx.modelRegistry },
        );
        onChanged?.();
        ctx.ui.notify(`已从 Pi models.json 移除 ${modelId ? `${provider}/${modelId}` : provider}。`, 'info');
        return;
      }
      ctx.ui.notify(usageText, 'warning');
    } catch (cause) {
      const message = cause instanceof AppError ? cause.message : cause instanceof Error ? cause.message : '模型配置操作失败。';
      ctx.ui.notify(message, 'error');
    }
  }

  function completions(prefix) {
    const trimmed = prefix.trimStart();
    const space = trimmed.indexOf(' ');
    if (space === -1) {
      const lower = trimmed.toLowerCase();
      return lower ? subcommands.filter(item => item.value.startsWith(lower)) : subcommands;
    }
    const sub = trimmed.slice(0, space).toLowerCase();
    const argPrefix = trimmed.slice(space + 1).trim().toLowerCase();
    if (sub === 'edit' || sub === 'use' || sub === 'remove' || sub === 'rm' || sub === 'delete') {
      const snap = webModels.snapshot();
      return snap.models
        .map(item => ({
          value: `${sub} ${item.provider}/${item.id}`,
          label: `${item.provider}/${item.id}`,
          description: `${item.name} · ${item.baseUrl || item.protocol}`,
        }))
        .filter(item => !argPrefix || item.label.toLowerCase().includes(argPrefix));
    }
    return [];
  }

  return { handleCommand, completions };
}
