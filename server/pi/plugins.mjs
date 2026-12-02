import { existsSync, realpathSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { AppError } from '../settings.mjs';

const maxSourceLength = 512;
const maxPathLength = 4096;

function canonical(path) {
  if (typeof path !== 'string' || !path) return '';
  const abs = resolve(path);
  try { return realpathSync(abs); } catch { return abs; }
}

function expandLocalPath(value, baseDir) {
  if (typeof value !== 'string' || value.length > maxPathLength || value.includes('\0') || /[\x00-\x1f\x7f]/u.test(value)) {
    throw new AppError(400, '路径格式无效。');
  }
  const trimmed = value.trim();
  if (!trimmed) throw new AppError(400, '路径不能为空。');
  const expanded = trimmed === '~' || trimmed.startsWith('~/') ? `${homedir()}${trimmed.slice(1)}` : trimmed;
  return isAbsolute(expanded) ? resolve(expanded) : resolve(baseDir, expanded);
}

function cleanSource(value) {
  if (typeof value !== 'string' || value.length > maxSourceLength || /[\x00-\x1f\x7f]/u.test(value)) {
    throw new AppError(400, '插件来源格式无效。');
  }
  const trimmed = value.trim();
  if (!trimmed) throw new AppError(400, '请输入 npm 包名、git 仓库地址或本地目录路径。');
  return trimmed;
}

function sourceKind(source) {
  if (/^npm:/iu.test(source)) return 'npm';
  if (/^(?:git:|https?:\/\/|ssh:\/\/|git@)/iu.test(source)) return 'git';
  return 'local';
}

function extensionDisplayName(path, metadata) {
  if (metadata?.source === 'builtin') return path.replace(/^builtin:/u, '');
  const fileName = basename(path);
  const parentFolder = basename(dirname(path));
  if (parentFolder && parentFolder !== 'extensions' && (fileName === 'index.ts' || fileName === 'index.js' || fileName === 'index.mjs')) {
    return parentFolder;
  }
  if (parentFolder && parentFolder !== 'extensions') return `${parentFolder}/${fileName}`;
  return fileName || path;
}

function stripTogglePrefix(pattern) {
  return pattern.startsWith('!') || pattern.startsWith('+') || pattern.startsWith('-') ? pattern.slice(1) : pattern;
}

function isSameOrInside(child, parent) {
  if (!child || !parent) return false;
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function cleanError(cause, fallback) {
  const message = cause instanceof Error ? cause.message : '';
  if (!message) return fallback;
  const lines = message.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
  const brief = lines.slice(-3).join(' · ').slice(0, 280);
  return brief || fallback;
}

function commandMapByPath(commands = []) {
  const byPath = new Map();
  for (const command of commands) {
    if (command?.source !== 'extension') continue;
    const rawPath = command.sourceInfo?.path;
    const key = typeof rawPath === 'string' && rawPath ? canonical(rawPath) : '';
    if (!key) continue;
    if (!byPath.has(key)) byPath.set(key, []);
    byPath.get(key).push({
      name: command.name,
      description: typeof command.description === 'string' ? command.description.slice(0, 240) : '',
    });
  }
  return byPath;
}

export function createPiPlugins({
  agentDir,
  configDirName,
  selfExtensionPath,
  selfPackageDir,
  DefaultPackageManager,
  SettingsManager,
}) {
  const selfExt = canonical(selfExtensionPath);
  const selfPkg = canonical(selfPackageDir);
  let pendingReload = false;

  function managers(ctx) {
    const projectTrusted = ctx.isProjectTrusted?.() === true;
    const settingsManager = SettingsManager.create(ctx.cwd, agentDir, { projectTrusted });
    const packageManager = new DefaultPackageManager({
      cwd: ctx.cwd,
      agentDir,
      settingsManager,
      commandOutput: 'capture',
    });
    return { settingsManager, packageManager, projectTrusted };
  }

  function isSelfExtension(path) {
    return Boolean(selfExt && canonical(path) === selfExt);
  }

  function isSelfPackage(source, installedPath, baseDir) {
    if (!selfPkg) return false;
    if (installedPath && isSameOrInside(selfExt, canonical(installedPath))) return true;
    if (sourceKind(source) === 'local') {
      try {
        const candidate = canonical(expandLocalPath(source, baseDir));
        if (candidate === selfPkg || isSameOrInside(selfExt, candidate)) return true;
      } catch { /* ignore invalid paths */ }
    }
    return false;
  }

  function topLevelBaseDir(cwd, scope) {
    return scope === 'project' ? join(cwd, configDirName) : agentDir;
  }

  async function list(ctx, { commands = [], canReload = false } = {}) {
    const { settingsManager, packageManager, projectTrusted } = managers(ctx);
    const resolved = await packageManager.resolve();
    const configured = packageManager.listConfiguredPackages();
    const commandsByPath = commandMapByPath(commands);
    const seenPaths = new Set();

    const extensions = [];
    for (const item of resolved.extensions) {
      const metadata = item.metadata ?? {};
      const key = canonical(item.path);
      seenPaths.add(key);
      const isSelf = isSelfExtension(item.path);
      const scope = metadata.scope === 'project' ? 'project' : metadata.scope === 'temporary' ? 'temporary' : 'user';
      const origin = metadata.origin === 'package' ? 'package' : 'top-level';
      const extCommands = commandsByPath.get(key) ?? [];
      const writableScope = scope === 'user' || (scope === 'project' && projectTrusted);
      extensions.push({
        id: `${scope}:${origin}:${metadata.source ?? ''}:${item.path}`,
        name: extensionDisplayName(item.path, metadata),
        path: item.path,
        scope,
        origin,
        source: metadata.source ?? 'auto',
        enabled: Boolean(item.enabled),
        isSelf,
        canToggle: !isSelf && writableScope && scope !== 'temporary',
        commands: extCommands,
      });
    }

    // Include runtime-loaded CLI (-e) extensions discovered from registered commands.
    for (const [pathKey, extCommands] of commandsByPath) {
      if (seenPaths.has(pathKey)) continue;
      seenPaths.add(pathKey);
      const isSelf = isSelfExtension(pathKey);
      extensions.push({
        id: `temporary:top-level:cli:${pathKey}`,
        name: extensionDisplayName(pathKey, { source: 'cli' }),
        path: pathKey,
        scope: 'temporary',
        origin: 'top-level',
        source: 'cli',
        enabled: true,
        isSelf,
        canToggle: false,
        commands: extCommands,
      });
    }

    const packages = configured.map(pkg => {
      const matching = extensions.filter(ext => ext.origin === 'package' && ext.scope === pkg.scope && ext.source === pkg.source);
      const pkgCommands = matching.flatMap(ext => ext.commands);
      const isSelf = isSelfPackage(pkg.source, pkg.installedPath, topLevelBaseDir(ctx.cwd, pkg.scope)) || matching.some(ext => ext.isSelf);
      const writableScope = pkg.scope === 'user' || (pkg.scope === 'project' && projectTrusted);
      return {
        source: pkg.source,
        scope: pkg.scope,
        kind: sourceKind(pkg.source),
        installedPath: pkg.installedPath,
        isSelf,
        canRemove: !isSelf && writableScope,
        canUpdate: sourceKind(pkg.source) !== 'local' && writableScope,
        extensionCount: matching.length,
        enabledCount: matching.filter(ext => ext.enabled).length,
        commands: pkgCommands,
      };
    });

    const safeIsSelf = (entry, baseDir) => {
      try { return isSelfExtension(expandLocalPath(entry, baseDir)); }
      catch { return false; }
    };
    const globalPaths = (settingsManager.getGlobalSettings().extensions ?? [])
      .filter(entry => typeof entry === 'string' && !entry.startsWith('+') && !entry.startsWith('-') && !entry.startsWith('!'));
    const projectPaths = (settingsManager.getProjectSettings().extensions ?? [])
      .filter(entry => typeof entry === 'string' && !entry.startsWith('+') && !entry.startsWith('-') && !entry.startsWith('!'));
    const extensionPaths = [
      ...globalPaths.map(entry => {
        const self = safeIsSelf(entry, agentDir);
        return { path: entry, scope: 'user', isSelf: self, canRemove: !self };
      }),
      ...projectPaths.map(entry => {
        const self = safeIsSelf(entry, join(ctx.cwd, configDirName));
        return { path: entry, scope: 'project', isSelf: self, canRemove: projectTrusted && !self };
      }),
    ];

    return {
      packages,
      extensions,
      extensionPaths,
      projectTrusted,
      pendingReload,
      canReload,
    };
  }

  async function finalize(settingsManager, { reload, shouldReload, canReload, notice }) {
    await settingsManager.flush();
    if (shouldReload && canReload && reload) {
      await reload();
      pendingReload = false;
      return { ok: true, reloaded: true, reloadRequired: false, notice };
    }
    pendingReload = true;
    return {
      ok: true,
      reloaded: false,
      reloadRequired: true,
      notice: `${notice} 请点击「重载生效」或在 Pi 终端执行 /reload。`,
    };
  }

  async function apply(ctx, input, { reload, canReload = false } = {}) {
    const action = typeof input?.action === 'string' ? input.action.trim() : '';
    const shouldReload = input?.reload !== false;

    if (action === 'reload') {
      if (!canReload || !reload) {
        throw new AppError(409, '请在当前 Pi 终端再次运行 /pi web，授权网页重载插件。');
      }
      await reload();
      pendingReload = false;
      return { ok: true, reloaded: true, reloadRequired: false, notice: '已重载 Pi 插件与指令。' };
    }

    const { settingsManager, packageManager, projectTrusted } = managers(ctx);
    const scope = input?.scope === 'project' ? 'project' : 'user';
    if (input?.scope !== undefined && input.scope !== 'user' && input.scope !== 'project') {
      throw new AppError(400, '插件作用域仅支持全局（user）或当前项目（project）。');
    }
    if (scope === 'project' && !projectTrusted && ['install', 'remove', 'toggle', 'add-path', 'remove-path'].includes(action)) {
      throw new AppError(403, '当前工作区尚未在 Pi 终端信任，暂不能修改项目级插件配置（可改选「全局」或在终端运行 /trust）。');
    }

    if (action === 'install') {
      if (input.confirmed !== true) throw new AppError(403, '安装 Pi 插件前请先确认信任该来源。');
      const source = cleanSource(input.source);
      if (sourceKind(source) === 'local') {
        const resolvedLocal = expandLocalPath(source, ctx.cwd);
        if (!existsSync(resolvedLocal)) throw new AppError(400, '本地插件目录或文件不存在。');
      }
      try {
        await packageManager.installAndPersist(source, { local: scope === 'project' });
      } catch (cause) {
        throw new AppError(400, `安装插件失败：${cleanError(cause, '请检查插件来源、网络或本机工具。')}`);
      }
      return finalize(settingsManager, {
        reload, shouldReload, canReload,
        notice: `已安装插件 ${source}。`,
      });
    }

    if (action === 'remove') {
      const source = cleanSource(input.source);
      const configured = packageManager.listConfiguredPackages();
      const localKey = sourceKind(source) === 'local' ? canonical(expandLocalPath(source, ctx.cwd)) : '';
      const target = configured.find(pkg => pkg.scope === scope
        && (pkg.source === source || (localKey && pkg.installedPath && canonical(pkg.installedPath) === localKey)));
      if (!target) throw new AppError(404, '未找到已配置的插件包。');
      if (isSelfPackage(target.source, target.installedPath, topLevelBaseDir(ctx.cwd, scope))) {
        throw new AppError(409, '不能在 Deeppi 网页端卸载正在运行网页服务的 Deeppi 自身。');
      }
      try {
        await packageManager.removeAndPersist(target.source, { local: scope === 'project' });
      } catch (cause) {
        throw new AppError(400, `卸载插件失败：${cleanError(cause, '请检查 Pi 设置和文件权限。')}`);
      }
      return finalize(settingsManager, {
        reload, shouldReload, canReload,
        notice: `已卸载插件 ${target.source}。`,
      });
    }

    if (action === 'update') {
      const source = input.source === undefined || input.source === '' ? undefined : cleanSource(input.source);
      try {
        await packageManager.update(source);
      } catch (cause) {
        throw new AppError(400, `更新插件失败：${cleanError(cause, '请检查网络或插件版本配置。')}`);
      }
      return finalize(settingsManager, {
        reload, shouldReload, canReload,
        notice: source ? `已更新插件 ${source}。` : '已更新全部远程插件。',
      });
    }

    if (action === 'toggle') {
      if (typeof input.enabled !== 'boolean') throw new AppError(400, '缺少启用状态。');
      if (typeof input.path !== 'string' || !input.path || input.path.length > maxPathLength || input.path.includes('\0')) {
        throw new AppError(400, '扩展路径无效。');
      }
      const resolved = await packageManager.resolve();
      const targetKey = canonical(input.path);
      const sourceLocalKey = typeof input.source === 'string' && sourceKind(input.source) === 'local'
        ? canonical(expandLocalPath(input.source, ctx.cwd))
        : '';
      const target = resolved.extensions.find(item => {
        const itemScope = item.metadata?.scope === 'project' ? 'project' : item.metadata?.scope === 'temporary' ? 'temporary' : 'user';
        const sourceMatch = input.source === undefined
          || item.metadata?.source === input.source
          || Boolean(sourceLocalKey && item.metadata?.baseDir && canonical(item.metadata.baseDir) === sourceLocalKey);
        return canonical(item.path) === targetKey && itemScope === scope
          && (input.origin === undefined || item.metadata?.origin === input.origin)
          && sourceMatch;
      });
      if (!target) throw new AppError(404, '未找到对应的 Pi 扩展模块。');
      if (isSelfExtension(target.path) && !input.enabled) {
        throw new AppError(409, '不能在 Deeppi 网页端停用 Deeppi 自身扩展。');
      }
      const metadata = target.metadata ?? {};
      const itemScope = metadata.scope === 'project' ? 'project' : 'user';
      if (itemScope === 'project' && !projectTrusted) {
        throw new AppError(403, '当前工作区尚未在 Pi 终端信任，暂不能修改项目级扩展配置。');
      }

      if (metadata.origin === 'package') {
        const settings = itemScope === 'project' ? settingsManager.getProjectSettings() : settingsManager.getGlobalSettings();
        const packages = [...(settings.packages ?? [])];
        const pkgIndex = packages.findIndex(pkg => (typeof pkg === 'string' ? pkg : pkg.source) === metadata.source);
        if (pkgIndex === -1) throw new AppError(404, '未在 Pi 设置中找到对应插件包。');
        const existingPkg = packages[pkgIndex];
        const pkg = typeof existingPkg === 'string' ? { source: existingPkg } : { ...existingPkg };
        packages[pkgIndex] = pkg;
        const baseDir = metadata.baseDir ?? dirname(target.path);
        const pattern = relative(baseDir, target.path);
        const current = Array.isArray(pkg.extensions) ? pkg.extensions : [];
        const updated = current.filter(entry => stripTogglePrefix(entry) !== pattern);
        updated.push(input.enabled ? `+${pattern}` : `-${pattern}`);
        pkg.extensions = updated;
        if (itemScope === 'project') settingsManager.setProjectPackages(packages);
        else settingsManager.setPackages(packages);
      } else {
        const settings = itemScope === 'project' ? settingsManager.getProjectSettings() : settingsManager.getGlobalSettings();
        const current = Array.isArray(settings.extensions) ? settings.extensions : [];
        const baseDir = metadata.baseDir ?? topLevelBaseDir(ctx.cwd, itemScope);
        const pattern = metadata.source === 'builtin' ? target.path : relative(baseDir, target.path);
        const updated = current.filter(entry => stripTogglePrefix(entry) !== pattern);
        updated.push(input.enabled ? `+${pattern}` : `-${pattern}`);
        if (itemScope === 'project') settingsManager.setProjectExtensionPaths(updated);
        else settingsManager.setExtensionPaths(updated);
      }
      return finalize(settingsManager, {
        reload, shouldReload, canReload,
        notice: `${input.enabled ? '已启用' : '已停用'}扩展 ${extensionDisplayName(target.path, metadata)}。`,
      });
    }

    if (action === 'add-path') {
      if (input.confirmed !== true) throw new AppError(403, '添加本地扩展前请先确认信任该路径。');
      const resolvedPath = expandLocalPath(input.path, ctx.cwd);
      let info;
      try { info = await lstat(resolvedPath); }
      catch { throw new AppError(400, '指定的本地扩展路径不存在。'); }
      if (!info.isFile() && !info.isDirectory()) throw new AppError(400, '扩展路径必须是文件或目录。');
      const settings = scope === 'project' ? settingsManager.getProjectSettings() : settingsManager.getGlobalSettings();
      const current = Array.isArray(settings.extensions) ? settings.extensions : [];
      const baseDir = topLevelBaseDir(ctx.cwd, scope);
      const targetKey = canonical(resolvedPath);
      const already = current.some(entry => {
        if (entry.startsWith('+') || entry.startsWith('-') || entry.startsWith('!')) return false;
        return canonical(expandLocalPath(entry, baseDir)) === targetKey;
      });
      if (!already) {
        const next = [...current, resolvedPath];
        if (scope === 'project') settingsManager.setProjectExtensionPaths(next);
        else settingsManager.setExtensionPaths(next);
      }
      return finalize(settingsManager, {
        reload, shouldReload, canReload,
        notice: already ? '该本地扩展路径已在 Pi 配置中。' : `已添加本地扩展 ${basename(resolvedPath)}。`,
      });
    }

    if (action === 'remove-path') {
      if (typeof input.path !== 'string' || !input.path.trim() || input.path.length > maxPathLength || input.path.includes('\0')) {
        throw new AppError(400, '扩展路径无效。');
      }
      const settings = scope === 'project' ? settingsManager.getProjectSettings() : settingsManager.getGlobalSettings();
      const current = Array.isArray(settings.extensions) ? settings.extensions : [];
      const baseDir = topLevelBaseDir(ctx.cwd, scope);
      const targetKey = canonical(expandLocalPath(input.path, baseDir));
      if (selfExt && targetKey === selfExt) {
        throw new AppError(409, '不能移除正在运行网页服务的 Deeppi 扩展。');
      }
      const hasExplicit = current.some(entry => {
        if (entry.startsWith('+') || entry.startsWith('-') || entry.startsWith('!')) return false;
        if (entry === input.path) return true;
        try { return canonical(expandLocalPath(entry, baseDir)) === targetKey; }
        catch { return false; }
      });
      if (!hasExplicit) throw new AppError(404, '未在 Pi 设置中找到该扩展路径。');
      const next = current.filter(entry => {
        if (entry === input.path) return false;
        const stripped = stripTogglePrefix(entry);
        try { return canonical(expandLocalPath(stripped, baseDir)) !== targetKey; }
        catch { return true; }
      });
      if (scope === 'project') settingsManager.setProjectExtensionPaths(next);
      else settingsManager.setExtensionPaths(next);
      return finalize(settingsManager, {
        reload, shouldReload, canReload,
        notice: '已移除本地扩展路径。',
      });
    }

    throw new AppError(400, '不支持的插件管理操作。');
  }

  return {
    list,
    apply,
    clearPendingReload() { pendingReload = false; },
    isPendingReload: () => pendingReload,
  };
}
