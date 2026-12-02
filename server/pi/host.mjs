import { randomUUID } from 'node:crypto';
import { lstat, unlink } from 'node:fs/promises';
import { AppError, directory, plainObject } from '../settings.mjs';
import { assistantView, projectBranch, toolView, toolViewId } from './transcript.mjs';
import { autoCompactionThreshold, defaultContextPolicy, nativeCompaction, updateContextPolicy } from './context-policy.mjs';
import { expandSkillMentions, slashCommand, webCommands } from './web-input.mjs';
import { normalizeCwd } from './workspaces.mjs';

const settingsEntry = 'deeppi-web-settings';
const defaultLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const ok = { ok: true };
const copyModel = model => ({ provider: model.provider, id: model.id, name: model.name || model.id });

function text(value, limit, label, optional = false) {
  if (value === undefined && optional) return undefined;
  if (typeof value !== 'string' || value.length > limit || value.includes('\0')) throw new AppError(400, `${label}格式无效。`);
  const clean = value.trim();
  if (!optional && !clean) throw new AppError(400, `${label}不能为空。`);
  return clean;
}

export function createPiHost({ pi, addons, resources, plugins, catalog, hub, thinkingLevels, clampThinking, allowEnvironmentModel, qq, webModels, workspaces, stripFrontmatter }) {
  let ctx, commands, scheduled, draft, startTimer, exclusive, compactionTimer, lastAutoLeaf, uiPrompt;
  let status = 'idle';
  let systemPrompt = '', lastError;
  let policy = defaultContextPolicy;
  let memoLeaf, memoManager, memoBranch = [];
  let snapshotCache;

  function invalidateSnapshot() {
    snapshotCache = undefined;
  }
  const pendingTools = new Map();

  const id = () => ctx?.sessionManager.getSessionId();
  const levels = model => model ? thinkingLevels?.(model) ?? (model.reasoning ? defaultLevels : ['off']) : ['off'];
  const realStatus = () => status === 'idle' && !ctx.isIdle() ? 'running' : status;
  const isModel = model => !!model && model.api !== 'unknown';
  const permitted = model => isModel(model) && (!allowEnvironmentModel || allowEnvironmentModel(model));
  const currentModel = () => permitted(ctx.model) ? ctx.model : null;
  const requireModel = () => {
    if (!isModel(ctx.model)) throw new AppError(400, '请先在网页模型设置或 Pi 终端配置并选择模型。');
    if (!permitted(ctx.model)) throw new AppError(400, '请切换到与环境凭据配对的 Deeppi 模型端点。');
    return ctx.model;
  };
  const registeredCommands = () => pi.getCommands?.() ?? [];
  const modelFromRef = ref => modelChoices().find(model => model.provider === ref.provider && model.id === ref.id);
  const requireIdle = () => {
    if (exclusive || realStatus() !== 'idle') throw new AppError(409, '请等待 Pi 当前操作完成。');
  };
  const modelChoices = () => {
    const scoped = (ctx.scopedModels ?? []).map(item => item.model).filter(Boolean);
    const eligible = ctx.modelRegistry.getAvailable();
    const available = scoped.length
      ? [...scoped, ...eligible.filter(model => webModels?.hasProvider?.(model.provider))]
      : eligible;
    const choices = new Map();
    for (const model of [...available, ctx.model]) {
      if (!permitted(model)) continue;
      choices.set(`${model.provider}\n${model.id}`, model);
    }
    return [...choices.values()];
  };
  function resolveQqRoute(configuration, signal) {
    signal.throwIfAborted();
    const explicit = configuration.model;
    const model = explicit ? modelChoices().find(candidate => candidate.provider === explicit.provider && candidate.id === explicit.id) : requireModel();
    if (!model) throw new AppError(400, '所选 QQ 模型不可用，请在 Pi 中检查模型和凭据。');
    const requested = configuration.thinking === 'inherit' ? ctx.thinkingLevel ?? pi.getThinkingLevel() : configuration.thinking;
    const registry = ctx.modelRegistry;
    return { model, thinking: clampThinking?.(model, requested) ?? (levels(model).includes(requested) ? requested : 'off'),
      stream: (request, context, options) => registry.streamSimple(request, context, options) };
  }
  function savedSettings() {
    const entry = ctx.sessionManager.getBranch().findLast(item => item.type === 'custom' && item.customType === settingsEntry);
    systemPrompt = typeof entry?.data?.systemPrompt === 'string' ? entry.data.systemPrompt.slice(0, 32_000) : '';
    try { policy = updateContextPolicy(defaultContextPolicy, entry?.data?.context ?? {}); }
    catch { policy = defaultContextPolicy; }
  }
  function contextSnapshot(model = currentModel()) {
    const usage = ctx.getContextUsage();
    const window = usage?.contextWindow || model?.contextWindow || null;
    return { tokens: usage?.tokens ?? null, window, policy, thresholdTokens: autoCompactionThreshold(policy, window),
      native: nativeCompaction(pi.getSettings?.(), model) };
  }

  function messages() {
    const manager = ctx.sessionManager;
    const leaf = manager.getLeafId();
    if (manager !== memoManager || leaf !== memoLeaf) {
      memoManager = manager;
      memoLeaf = leaf;
      memoBranch = projectBranch(manager.getBranch());
    }
    const committed = new Set(memoBranch.map(message => message.id));
    return [...memoBranch, ...(draft ? [draft] : []), ...[...pendingTools.values()].filter(tool => !committed.has(tool.id))];
  }

  function snapshot() {
    if (snapshotCache) return snapshotCache;
    const timeline = messages();
    const active = new Set(pi.getActiveTools());
    const tools = pi.getAllTools().map(tool => ({ name: tool.name, description: tool.description ?? '',
      active: active.has(tool.name), exposure: typeof tool.exposure === 'string' ? tool.exposure : undefined }));
    const model = currentModel();
    const currentCwd = normalizeCwd(ctx.cwd) || ctx.cwd;
    const archiveState = workspaces && timeline.length > 0 ? workspaces.classify(id(), currentCwd) : null;
    const rawName = pi.getSessionName();
    snapshotCache = {
      id: id(), title: (typeof rawName === 'string' && rawName.trim()) || timeline.find(message => message.role === 'user')?.text.trim().replace(/\s+/gu, ' ').slice(0, 70) || '新对话',
      cwd: currentCwd, status: realStatus(), connected: true,
      archived: Boolean(archiveState?.archived),
      ...(archiveState?.archiveReason ? { archiveReason: archiveState.archiveReason } : {}),
      ungrouped: Boolean(archiveState?.ungrouped),
      model: model ? copyModel(model) : null,
      models: modelChoices().map(option => ({ ...copyModel(option), reasoning: Boolean(option.reasoning),
        contextWindow: option.contextWindow, maxOutputTokens: option.maxTokens, levels: levels(option) })),
      webModels: webModels?.snapshot(), commands: webCommands(registeredCommands()),
      thinking: model ? ctx.thinkingLevel ?? pi.getThinkingLevel() : 'off', levels: levels(model), systemPrompt, tools,
      ...resources.snapshot(ctx, tools), messages: timeline,
      context: contextSnapshot(model),
      addons: addons.snapshot(),
      ...(uiPrompt ? { uiPrompt } : {}),
      error: lastError,
    };
    return snapshotCache;
  }

  let catalogDirty = false;
  function publish(notifyCatalog = false) {
    invalidateSnapshot();
    if (notifyCatalog) catalogDirty = true;
    if (scheduled || !hub.isBound(host)) return;
    // Pi callbacks can run before the leaf and tool results have been committed.
    scheduled = setImmediate(() => {
      scheduled = undefined;
      const catalogChanged = catalogDirty;
      catalogDirty = false;
      if (!hub.isBound(host)) return;
      hub.publishState(host);
      if (catalogChanged) hub.notifyCatalog?.();
    });
  }
  function idle() {
    clearTimeout(startTimer);
    status = 'idle';
    draft = undefined;
    uiPrompt = undefined;
    pendingTools.clear();
    publish();
  }
  function attach(current) {
    ctx = current;
    invalidateSnapshot();
    resources.invalidate?.();
    savedSettings();
    hub.bind(host);
    return qq?.attach(resolveQqRoute);
  }
  function bindCommands(commandContext) {
    if (commandContext.sessionManager.getSessionId() === id()) {
      commands = commandContext;
      invalidateSnapshot();
    }
  }

  const panelResult = panel => ({ ...ok, panel });
  function commandContext() {
    if (!commands) throw new AppError(409, '请在当前 Pi 终端再次运行 /pi web，授权网页控制会话。');
    return commands;
  }
  async function reloadRuntime() {
    const native = commandContext();
    await native.reload();
    await hub.rebindAfterReload?.();
    if (hub.refreshBound) {
      hub.refreshBound();
    } else {
      refresh();
    }
  }
  async function runCommand({ name, args }, signal) {
    const panels = { model: 'model', models: 'model', thinking: 'model', settings: 'model', session: 'conversation', context: 'context', name: 'conversation',
      resume: 'sessions', manager: 'manager', archive: 'archive', plugins: 'plugins', mcp: 'resources', 'deeppi-addons': 'tools', help: 'help' };
    if (Object.hasOwn(panels, name) && !args) return panelResult(panels[name]);
    if (name === 'stop') return stop();
    if (name === 'compact' || name === 'deeppi-compact') return compact({ focus: args, enhanced: name === 'deeppi-compact' });
    if (name === 'copy') {
      const reply = messages().findLast(message => message.role === 'assistant' && message.state !== 'running' && message.text.trim());
      return reply ? { ...ok, copy: reply.text } : { ...ok, notice: '还没有可复制的助手回复。' };
    }
    if (name === 'new') {
      if (args) throw new AppError(400, '/new 不需要参数。');
      return { ...ok, newChat: true, cwd: normalizeCwd(ctx.cwd) || ctx.cwd };
    }
    requireIdle();
    exclusive = name;
    try {
      if (name === 'name') return await settings({ title: args });
      if (name === 'thinking') return await settings({ thinking: args });
      if (name === 'model') {
        const choices = modelChoices();
        const exact = choices.find(model => `${model.provider}/${model.id}` === args);
        const matches = exact ? [exact] : choices.filter(model => model.id === args);
        if (matches.length !== 1) throw new AppError(400, '找不到唯一的模型。请使用 /model 服务商/模型ID，或打开模型面板。');
        return await settings({ model: matches[0] });
      }
      if (name === 'resume') return await switchSession({ id: args }, signal);
      if (name === 'reload') {
        if (args) throw new AppError(400, '/reload 不需要参数。');
        await reloadRuntime();
        return { ...ok, notice: 'Pi 已重载资源与插件。' };
      }
      throw new AppError(400, `/${name} 不接受此参数。`);
    } finally { exclusive = undefined; publish(); }
  }

  async function prompt(input, signal) {
    const clean = text(input.text, 120_000, '消息');
    if (input.mode !== undefined && input.mode !== 'steer' && input.mode !== 'followUp') throw new AppError(400, '发送方式无效。');
    const targetCwd = input.cwd === undefined ? undefined : directory(input.cwd);
    const registered = registeredCommands();
    const slash = slashCommand(clean, registered);
    if (slash?.kind === 'native') {
      if (targetCwd !== undefined && (slash.name === 'compact' || slash.name === 'deeppi-compact')) {
        throw new AppError(400, '当前新对话尚未开始，暂无可压缩的上下文。');
      }
      if (targetCwd !== undefined && slash.name === 'name' && slash.args && (normalizeCwd(ctx.cwd) !== targetCwd || messages().length > 0)) {
        throw new AppError(400, '请先发送首条消息保存对话后再重命名。');
      }
      return runCommand(slash, signal);
    }
    if (slash?.kind === 'extension') {
      if (exclusive || status === 'compacting' || status === 'stopping') throw new AppError(409, '请等待 Pi 当前操作完成。');
      lastError = undefined;
      const invocation = slash.args ? `/${slash.name} ${slash.args}` : `/${slash.name}`;
      const options = { deliverAs: input.mode ?? 'followUp', expandPromptTemplates: true };
      try {
        const sent = commands?.sendUserMessage ? commands.sendUserMessage(invocation, options) : pi.sendUserMessage(invocation, options);
        void sent?.then?.(() => {
          if (hub.isBound(host)) publish(true);
        }, () => {
          if (!hub.isBound(host)) return;
          lastError = `插件指令 /${slash.name} 执行失败，请查看终端。`;
          publish();
        });
      } catch {
        throw new AppError(409, `Pi 未接受插件指令 /${slash.name}，请查看终端。`);
      }
      publish(true);
      const syncTimer = setTimeout(() => { if (hub.isBound(host)) publish(true); }, 180);
      syncTimer.unref();
      return { ...ok, extensionCommand: slash.name, notice: `已执行插件指令 /${slash.name}` };
    }
    if (targetCwd !== undefined) {
      const currentCwd = normalizeCwd(ctx.cwd) || ctx.cwd;
      if (currentCwd !== targetCwd || messages().length > 0) {
        requireIdle();
        const selected = requireModel();
        const carryModel = copyModel(selected);
        const carryThinking = ctx.thinkingLevel ?? pi.getThinkingLevel();
        const native = commandContext();
        if (currentCwd === targetCwd) {
          exclusive = 'new-chat';
          let created;
          try {
            created = await native.newSession({ withSession: async replacement => hub.bindCommands(replacement) });
          } finally { exclusive = undefined; }
          if (created.cancelled) throw new AppError(409, 'Pi 取消了新建对话。');
          await hub.syncModel?.(carryModel, carryThinking);
          const sent = await hub.promptBound({ text: clean, mode: input.mode, skill: input.skill }, signal);
          return { ...sent, sessionChanged: true, sessionId: hub.currentId() };
        }
        const file = await catalog.createSessionFile(ctx, targetCwd);
        let switched = false;
        let replacementCommands;
        exclusive = 'new-chat';
        try {
          const changed = await native.switchSession(file.path, {
            withSession: async replacement => {
              replacementCommands = replacement;
              hub.bindCommands(replacement);
            },
          });
          if (changed.cancelled) throw new AppError(409, 'Pi 取消了切换工作区对话。');
          switched = true;
        } catch (cause) {
          await unlink(file.path).catch(() => {});
          throw cause;
        } finally { exclusive = undefined; }
        try {
          await hub.syncModel?.(carryModel, carryThinking);
          const sent = await hub.promptBound({ text: clean, mode: input.mode, skill: input.skill }, signal);
          return { ...sent, sessionChanged: true, sessionId: hub.currentId() };
        } catch (cause) {
          if (switched && hub.currentMessageCount() === 0 && replacementCommands) {
            await replacementCommands.newSession({ withSession: async replacement => hub.bindCommands(replacement) }).catch(() => {});
          }
          if (!switched || hub.currentMessageCount() === 0) {
            await unlink(file.path).catch(() => {});
          }
          throw cause;
        }
      }
    }
    if (exclusive || status === 'compacting' || status === 'stopping') throw new AppError(409, '请等待 Pi 当前操作完成。');
    requireModel();
    const skill = text(input.skill, 128, '技能', true);
    if (skill && (slash || !resources.skills().some(entry => entry.name === skill))) throw new AppError(400, '请选择当前 Pi 会话中的技能。');
    const expandNative = Boolean(skill || slash);
    const literal = clean.startsWith('\\/') ? clean.slice(1) : clean;
    const origin = ctx;
    const value = skill ? `/skill:${skill} ${clean}` : expandNative ? clean : await expandSkillMentions(literal, registered, stripFrontmatter);
    signal?.throwIfAborted();
    if (origin !== ctx || !hub.isBound(host) || exclusive || status === 'compacting' || status === 'stopping') throw new AppError(409, 'Pi 会话或运行状态已经更改，请重试。');
    lastError = undefined;
    if (realStatus() === 'idle') {
      status = 'running';
      startTimer = setTimeout(() => {
        if (ctx.isIdle()) {
          lastError = 'Pi 未开始生成，请查看终端中的模型、凭据或输入处理状态。';
          idle();
        }
      }, 3500);
      startTimer.unref();
    }
    const options = { deliverAs: input.mode ?? 'followUp', expandPromptTemplates: expandNative };
    try {
      const sent = commands?.sendUserMessage ? commands.sendUserMessage(value, options) : pi.sendUserMessage(value, options);
      void sent?.catch(() => {
        if (!hub.isBound(host)) return;
        lastError = 'Pi 未能发送消息，请查看终端。';
        idle();
      });
    } catch {
      idle();
      throw new AppError(409, 'Pi 未接受此消息，请查看终端。');
    }
    publish();
    return ok;
  }

  function stop() {
    if (realStatus() !== 'idle') {
      status = 'stopping';
      ctx.abort();
      publish();
      // A preflight or native extension UI prompt may end without agent_settled.
      const timer = setTimeout(() => { if (hub.isBound(host) && status === 'stopping' && ctx.isIdle()) idle(); }, 400);
      timer.unref();
    }
    return ok;
  }

  function compact(input) {
    requireIdle();
    requireModel();
    const focus = text(input.focus, 8000, '压缩关注点', true) || policy.focus || undefined;
    if (input.enhanced !== undefined && typeof input.enhanced !== 'boolean') throw new AppError(400, '压缩模式无效。');
    if (input.enhanced && !addons.snapshot().compact) throw new AppError(403, '请先启用 Deeppi 增强压缩。');
    lastError = undefined;
    status = 'compacting';
    try {
      ctx.compact({ customInstructions: input.enhanced ? addons.compactInstructions(focus) : focus,
        onComplete: idle, onError: () => { lastError = 'Pi 压缩失败或已停止，详情见终端。'; idle(); } });
    } catch { idle(); throw new AppError(409, 'Pi 无法压缩当前会话。'); }
    publish();
    return ok;
  }

  async function probe(signal) {
    const model = requireModel();
    const timeout = AbortSignal.timeout(10_000);
    const combined = AbortSignal.any([signal, timeout]);
    const messages = [{ role: 'user', content: 'Reply with OK.', timestamp: Date.now() }];
    const aborted = () => {
      if (signal.aborted) signal.throwIfAborted();
      if (timeout.aborted) throw new AppError(504, 'Pi 模型连接测试超时。');
    };
    try {
      aborted();
      const answer = await ctx.modelRegistry.streamSimple(model, { messages }, { maxTokens: 32,
        reasoning: 'off', cacheRetention: 'none', timeoutMs: 10_000, maxRetryDelayMs: 0, maxRetries: 0, signal: combined }).result();
      aborted();
      if (answer.stopReason === 'error' || answer.stopReason === 'aborted') throw new Error('model rejected probe');
      return { model: model.id };
    } catch {
      aborted();
      throw new AppError(502, 'Pi 模型未通过连接测试。请检查终端中的认证和服务端点。');
    }
  }

  async function settings(patch) {
    const title = text(patch.title, 200, '标题', true);
    const promptText = text(patch.systemPrompt, 32_000, '系统提示词补充', true);
    const nextPolicy = patch.context === undefined ? policy : updateContextPolicy(policy, patch.context);
    let model;
    if (patch.model !== undefined) {
      if (!plainObject(patch.model)) throw new AppError(400, '模型不可用。');
      model = modelChoices().find(value => value.provider === patch.model.provider && value.id === patch.model.id);
      if (!model) throw new AppError(400, '模型不可用。');
    }
    if (patch.thinking !== undefined && !levels(model ?? ctx.model).includes(patch.thinking)) {
      throw new AppError(400, '当前模型不支持该思考强度。');
    }
    if (patch.activeTools !== undefined) {
      const names = new Set(pi.getAllTools().map(tool => tool.name));
      if (!Array.isArray(patch.activeTools) || patch.activeTools.length > names.size || patch.activeTools.some(name => !names.has(name))) {
        throw new AppError(400, '工具列表包含当前 Pi 会话未注册的名称。');
      }
    }
    if (model && !await pi.setModel(model)) throw new AppError(400, 'Pi 未能选择该模型，请检查认证。');
    if (patch.thinking !== undefined) pi.setThinkingLevel(patch.thinking);
    if (patch.activeTools) pi.setActiveTools([...new Set(patch.activeTools)]);
    if (title !== undefined) {
      pi.setSessionName(title);
      hub.notifyCatalog?.();
    }
    if (promptText !== undefined || patch.context !== undefined) {
      pi.appendEntry(settingsEntry, { systemPrompt: promptText ?? systemPrompt, context: nextPolicy });
      systemPrompt = promptText ?? systemPrompt;
      policy = nextPolicy;
    }
    return ok;
  }

  async function syncModel(modelRef, thinking) {
    if (!modelRef) return;
    const target = modelFromRef(modelRef);
    if (!target) return;
    const current = currentModel();
    if (!current || current.provider !== target.provider || current.id !== target.id) {
      await pi.setModel(target).catch(() => false);
    }
    if (thinking && levels(currentModel()).includes(thinking)) {
      pi.setThinkingLevel(thinking);
    }
    invalidateSnapshot();
  }

  async function configureModel(input) {
    if (!webModels) throw new AppError(503, '网页模型配置未加载。');
    if (input.use !== undefined && typeof input.use !== 'boolean') throw new AppError(400, '切换模型选项无效。');
    const selected = currentModel();
    const ref = await webModels.apply(input, selected, { source: 'web', modelRegistry: ctx.modelRegistry });
    if (input.action === 'reload') return { ...ok, notice: '已从 Pi models.json 重载模型目录。' };
    const editingSelected = Boolean(ref && selected && ref.provider === selected.provider && ref.id === selected.id);
    if (!ref || (!input.use && !editingSelected)) return ok;
    const registered = ctx.modelRegistry.find?.(ref.provider, ref.id) ?? modelFromRef(ref);
    if (!permitted(registered) || !await pi.setModel(registered)) {
      return { ...ok, notice: '配置已保存，但 Pi 未能切换到此模型。请检查凭据并重新选择。' };
    }
    return ok;
  }

  function autoCompact(event) {
    idle();
    if (event.aborted || policy.threshold === null) return;
    clearImmediate(compactionTimer);
    compactionTimer = setImmediate(() => {
      if (!hub.isBound(host) || exclusive || lastError || realStatus() !== 'idle' || ctx.hasPendingMessages?.() || !currentModel()) return;
      const { thresholdTokens, tokens } = contextSnapshot();
      const leaf = ctx.sessionManager.getLeafId();
      if (thresholdTokens === null || tokens === null || tokens < thresholdTokens || !leaf || leaf === lastAutoLeaf) return;
      lastAutoLeaf = leaf;
      try { compact({ focus: policy.focus }); }
      catch { lastError = '会话自动压缩未能开始，可在上下文面板重试。'; publish(); }
    });
  }

  async function switchSession(input, signal) {
    const target = text(input.id, 120, '会话 ID');
    if (target === id()) return ok;
    const native = commandContext();
    const known = await catalog.resolve(ctx, target, signal);
    signal.throwIfAborted();
    if (!hub.isBound(host) || realStatus() !== 'idle') throw new AppError(409, 'Pi 会话已经改变或正在运行。');
    const changed = await native.switchSession(known.path, { withSession: async replacement => hub.bindCommands(replacement) });
    if (changed.cancelled) throw new AppError(409, 'Pi 取消了会话切换。');
    return ok;
  }

  async function manageWorkspaces(input, signal) {
    if (!workspaces) throw new AppError(503, '工作区管理未加载。');
    const kind = text(input.action, 32, '工作区操作');
    if (kind === 'add') {
      const path = text(input.path, 4096, '工作区路径');
      const name = text(input.name, 120, '工作区名称', true);
      const { rows } = await catalog.allRecords(ctx, signal);
      const result = workspaces.add(path, name, { overwriteName: name !== undefined, sessionRecords: rows });
      publish();
      hub.notifyCatalog?.();
      return { ...ok, workspace: { cwd: result.cwd, name: result.name }, added: result.added, restoredCount: result.restoredCount };
    }
    if (kind === 'rename') {
      const path = text(input.path, 4096, '工作区路径');
      const name = text(input.name, 120, '工作区名称');
      const result = workspaces.rename(path, name);
      hub.notifyCatalog?.();
      return { ...ok, workspace: result };
    }
    if (kind === 'remove') {
      const path = text(input.path, 4096, '工作区路径');
      const { rows } = await catalog.allRecords(ctx, signal);
      const result = workspaces.remove(path, rows);
      publish();
      hub.notifyCatalog?.();
      return { ...ok, cwd: result.cwd, archivedCount: result.archivedCount };
    }
    throw new AppError(400, '不支持的工作区操作。');
  }

  async function manageSessions(input, signal) {
    const kind = text(input.action, 32, '会话操作');
    const targetId = text(input.id, 120, '会话 ID');
    if (kind === 'archive' || kind === 'unarchive') {
      if (!workspaces) throw new AppError(503, '会话归档未加载。');
      let recordCwd;
      if (targetId === id()) {
        if (messages().length === 0) throw new AppError(400, '空对话尚未保存，无法归档。');
        recordCwd = normalizeCwd(ctx.cwd) || ctx.cwd;
      } else {
        const { rows } = await catalog.allRecords(ctx, signal);
        const found = rows.find(row => row.id === targetId);
        if (!found) throw new AppError(404, '未找到可操作的 Pi 会话。');
        recordCwd = found.cwd;
      }
      if (kind === 'archive') workspaces.archive(targetId, recordCwd);
      else workspaces.unarchive(targetId, recordCwd);
      if (targetId === id()) publish();
      hub.notifyCatalog?.();
      return { ...ok, id: targetId, archived: kind === 'archive' };
    }
    if (kind === 'rename') {
      const title = text(input.title, 200, '标题');
      if (targetId === id()) {
        requireIdle();
        exclusive = 'sessions';
        try {
          pi.setSessionName(title);
          hub.notifyCatalog?.();
          return { ...ok, id: targetId, title };
        } finally { exclusive = undefined; publish(); }
      }
      const renamed = await catalog.renameSession(ctx, targetId, title, signal);
      hub.notifyCatalog?.();
      return { ...ok, ...renamed };
    }
    if (kind === 'delete') {
      if (targetId === id()) {
        requireIdle();
        const native = commandContext();
        const liveFile = ctx.sessionManager.getSessionFile?.();
        exclusive = 'sessions';
        let next;
        try {
          next = await native.newSession({ withSession: async replacement => hub.bindCommands(replacement) });
        } finally { exclusive = undefined; }
        if (next.cancelled) throw new AppError(409, 'Pi 取消了当前会话切换，未能删除会话。');
        if (liveFile) {
          try {
            const info = await lstat(liveFile);
            if (info.isFile()) await unlink(liveFile);
          } catch (cause) {
            if (cause?.code !== 'ENOENT') throw new AppError(500, '无法删除当前会话文件。');
          }
        }
        workspaces?.forgetSession(targetId);
        hub.notifyCatalog?.();
        return { ...ok, id: targetId, sessionChanged: true };
      }
      await catalog.deleteSession(ctx, targetId, signal);
      workspaces?.forgetSession(targetId);
      hub.notifyCatalog?.();
      return { ...ok, id: targetId };
    }
    throw new AppError(400, '不支持的会话操作。');
  }

  let pluginBusy = false;
  async function managePlugins(input) {
    if (!plugins) throw new AppError(503, '插件管理未加载。');
    const kind = text(input.action, 32, '插件操作');
    const wantsReload = kind === 'reload' || input.reload !== false;
    if (pluginBusy || exclusive) throw new AppError(409, '请等待 Pi 当前操作完成。');
    if (kind === 'reload') requireIdle();
    const canReloadNow = Boolean(commands) && realStatus() === 'idle';
    pluginBusy = true;
    if (wantsReload && canReloadNow) exclusive = 'plugins';
    try {
      const result = await plugins.apply(ctx, input, {
        reload: reloadRuntime,
        canReload: canReloadNow,
      });
      hub.notifyPlugins?.();
      return result;
    } finally {
      pluginBusy = false;
      if (exclusive === 'plugins') exclusive = undefined;
      publish();
    }
  }

  async function action(name, input, signal) {
    if (name === 'prompt') return prompt(input, signal);
    if (name === 'stop') return stop();
    if (name === 'compact') return compact(input);
    if (name === 'probe') return probe(signal);
    if (name === 'workspaces') return manageWorkspaces(input, signal);
    if (name === 'sessions') return manageSessions(input, signal);
    if (name === 'plugins') return managePlugins(input);
    if (name === 'qq' || name === 'qqprobe' || name === 'qqreset') {
      if (!qq) throw new AppError(503, 'QQ 附件未加载。');
      if (name === 'qqprobe') return qq.probe(signal);
      if (name === 'qqreset') return qq.reset(input.id);
      if (input.model && !modelChoices().some(model => model.provider === input.model.provider && model.id === input.model.id)) {
        throw new AppError(400, '所选 QQ 模型不在当前 Pi 模型目录中。');
      }
      return qq.update(input, signal);
    }
    if (!['settings', 'resources', 'addons', 'switch', 'models'].includes(name)) throw new AppError(404, '接口不存在。');
    requireIdle();
    exclusive = name;
    try {
      if (name === 'settings') return await settings(input);
      if (name === 'models') return await configureModel(input);
      if (name === 'switch') return await switchSession(input, signal);
      if (name === 'resources') return await resources.apply(ctx, input);
      await addons.update(ctx, input);
      return ok;
    } finally { exclusive = undefined; publish(); }
  }

  function refresh() {
    resources.invalidate?.();
    plugins?.clearPendingReload?.();
    invalidateSnapshot();
    publish(true);
    hub.notifyPlugins?.();
  }

  const host = {
    snapshot, action, bindCommands, id, syncModel, refresh,
    triggerRebind: nonce => {
      if (typeof nonce !== 'string' || !nonce) return;
      pi.sendUserMessage(`/pi rebind ${nonce}`, { expandPromptTemplates: true });
    },
    catalog: signal => catalog.list(ctx, signal),
    history: (target, signal) => catalog.history(ctx, target, signal),
    plugins: () => {
      if (!plugins) throw new AppError(503, '插件管理未加载。');
      return plugins.list(ctx, { commands: registeredCommands(), canReload: Boolean(commands) });
    },
    directories: path => {
      if (!workspaces) throw new AppError(503, '工作区浏览未加载。');
      return workspaces.browse(path ?? ctx.cwd);
    },
    qqSnapshot: () => { if (!qq) throw new AppError(503, 'QQ 附件未加载。'); return qq.snapshot(); },
  };
  pi.on('session_start', (_event, current) => attach(current));
  pi.on('session_shutdown', event => {
    clearImmediate(scheduled);
    clearImmediate(compactionTimer);
    clearTimeout(startTimer);
    hub.detach(host, event.reason);
    return qq?.detach(resolveQqRoute, event.reason);
  });
  pi.on('session_tree', () => { resources.invalidate?.(); savedSettings(); publish(true); });
  pi.on('before_agent_start', event => {
    clearTimeout(startTimer);
    if (systemPrompt) {
      const options = event.systemPromptOptions;
      options.appendSystemPrompt = [options.appendSystemPrompt, systemPrompt].filter(Boolean).join('\n\n');
    }
  });
  pi.on('agent_start', () => { clearTimeout(startTimer); status = 'running'; lastError = undefined; publish(); });
  pi.on('ui_prompt_start', event => {
    clearTimeout(startTimer);
    uiPrompt = { kind: typeof event?.kind === 'string' ? event.kind : 'custom', title: typeof event?.title === 'string' ? event.title : '' };
    publish();
  });
  pi.on('ui_prompt_end', () => {
    uiPrompt = undefined;
    publish();
  });
  pi.on('message_start', ({ message }) => {
    if (message.role === 'assistant') draft = assistantView(message, `draft:${randomUUID()}`, true);
    publish();
  });
  pi.on('message_update', ({ message, assistantMessageEvent: chunk }) => {
    if (message.role !== 'assistant' || !draft) return;
    draft = assistantView(message, draft.id, true);
    invalidateSnapshot();
    if (chunk.type === 'text_delta' || chunk.type === 'thinking_delta') {
      hub.publish(host, 'delta', { messageId: draft.id, [chunk.type === 'text_delta' ? 'text' : 'thinking']: chunk.delta });
    }
  });
  pi.on('message_end', ({ message }) => {
    let catalogChanged = false;
    if (message.role === 'assistant') {
      draft = undefined;
      if (message.stopReason === 'error') lastError = 'Pi 生成失败，请查看终端中的服务商错误。';
      catalogChanged = true;
    } else if (message.role === 'user' || message.role === 'custom') {
      catalogChanged = true;
    } else if (message.role === 'toolResult') pendingTools.delete(toolViewId(message.toolCallId));
    publish(catalogChanged);
  });
  pi.on('tool_execution_start', event => {
    if (event.parentToolCallId) return;
    const view = toolView({ id: event.toolCallId, name: event.toolName, args: event.args, timestamp: Date.now(), state: 'running' });
    pendingTools.set(view.id, view);
    publish();
  });
  pi.on('tool_execution_end', event => {
    const view = pendingTools.get(toolViewId(event.toolCallId));
    if (view) pendingTools.set(view.id, { ...toolView({ id: event.toolCallId, name: view.name,
      timestamp: view.timestamp, content: event.result?.content, state: event.isError ? 'error' : 'done' }), args: view.args });
    publish();
  });
  pi.on('agent_settled', autoCompact);
  pi.events.on('deeppi:addons-changed', () => publish());
  pi.on('session_info_changed', () => publish(true));
  for (const event of ['session_compact', 'session_compact_failed', 'model_select', 'thinking_level_select']) pi.on(event, () => publish());
  pi.on('mcp_servers_change', () => { resources.invalidate?.(); publish(); });
  return host;
}
