import { fileURLToPath } from 'node:url';
import { CONFIG_DIR_NAME, DefaultPackageManager, SessionManager, SettingsManager, getAgentDir, parseFrontmatter, stripFrontmatter, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { cleanupSessionResources } from '@earendil-works/pi-ai';
import { clampThinkingLevel, getSupportedThinkingLevels } from '@earendil-works/pi-ai/models';
import { createPiAddons } from '../server/pi/addons.mjs';
import { createPiCatalog } from '../server/pi/catalog.mjs';
import { registerPiEnvironment } from '../server/pi/environment.mjs';
import { createPiHost } from '../server/pi/host.mjs';
import { getPiWebHub } from '../server/pi/hub.mjs';
import { createPiPlugins } from '../server/pi/plugins.mjs';
import { createPiResources } from '../server/pi/resources.mjs';
import { createTerminalModels } from '../server/pi/terminal-models.mjs';
import { projectBranch } from '../server/pi/transcript.mjs';
import { createWebModels } from '../server/pi/web-models.mjs';
import { getPiWorkspaces } from '../server/pi/workspaces.mjs';
import { getQqService } from '../server/qq/service.mjs';

const normalizeArgs = (args: string) => args.trim().replace(/\s+/gu, ' ');

export default function deeppi(pi: ExtensionAPI) {
  const agentDir = getAgentDir();
  const distDir = fileURLToPath(new URL('../dist/pi/', import.meta.url));
  const selfExtensionPath = fileURLToPath(import.meta.url);
  const selfPackageDir = fileURLToPath(new URL('..', import.meta.url));
  const hub = getPiWebHub({ agentDir, distDir });
  const workspaces = getPiWorkspaces({ agentDir });
  const addons = createPiAddons(pi);
  const resources = createPiResources({ pi, agentDir, configDirName: CONFIG_DIR_NAME, parseFrontmatter });
  const plugins = createPiPlugins({
    agentDir,
    configDirName: CONFIG_DIR_NAME,
    selfExtensionPath,
    selfPackageDir,
    DefaultPackageManager,
    SettingsManager,
  });
  const catalog = createPiCatalog({ SessionManager, projectBranch, workspaces });
  const allowEnvironmentModel = registerPiEnvironment(pi);
  const qq = getQqService({ agentDir, cleanupSession: cleanupSessionResources });
  const webModels = createWebModels({ agentDir });
  const host = createPiHost({ pi, addons, resources, plugins, catalog, hub, thinkingLevels: getSupportedThinkingLevels,
    clampThinking: clampThinkingLevel, allowEnvironmentModel, qq, webModels, workspaces, stripFrontmatter });
  const terminalModels = createTerminalModels({ pi, webModels, onChanged: () => host.refresh() });

  async function openWeb(ctx: ExtensionContext, commandCtx?: ExtensionCommandContext) {
    if (commandCtx) host.bindCommands(commandCtx);
    const added = workspaces.ensure(ctx.cwd);
    try {
      const url = await hub.start(Number(process.env.DEEPPI_PI_PORT || 0));
      if (!commandCtx) await hub.rebindAfterReload();
      host.refresh();
      const restored = added && added.restoredCount > 0 ? `（已恢复 ${added.restoredCount} 个归档对话）` : '';
      ctx.ui.notify(`Deeppi · ${url}${restored}`, 'info');
    } catch (cause) {
      const error = cause as { status?: number; code?: string; message?: string };
      ctx.ui.notify(error?.status ? error.message || 'Deeppi 未能启动。'
        : error?.code === 'EADDRINUSE' ? 'Deeppi 网页端口已被占用。'
          : 'Deeppi 未能启动本机网页服务。', 'error');
    }
  }

  async function closeWeb(ctx: ExtensionContext) {
    await hub.close();
    ctx.ui.notify('Deeppi 网页服务已关闭。', 'info');
  }

  pi.registerFlag('web', {
    description: 'Start Deeppi global web on startup and add the current directory to workspaces',
    type: 'boolean',
    default: false,
  });

  pi.on('session_start', async (_event, ctx) => {
    if (pi.getFlag('web') === true && !hub.isRunning()) {
      await openWeb(ctx);
    }
  });

  pi.registerCommand('pi', {
    description: 'Deeppi commands: /pi web starts global web; /pi model configures Pi models.json in terminal',
    getArgumentCompletions(prefix) {
      const trimmed = prefix.trimStart();
      if (/^model\s+/iu.test(trimmed)) {
        const subPrefix = trimmed.replace(/^model\s+/iu, '');
        return terminalModels.completions(subPrefix).map((item: { value: string; label: string; description: string }) => ({
          value: `model ${item.value}`,
          label: `model ${item.label}`,
          description: item.description,
        }));
      }
      const choices = [
        { value: 'web', label: 'web', description: '启动全局 Deeppi Web 并将当前目录加入工作区' },
        { value: 'web close', label: 'web close', description: '关闭 Deeppi Web 服务' },
        { value: 'model', label: 'model', description: '在终端配置 Pi 原生 models.json 模型' },
        { value: 'model list', label: 'model list', description: '查看当前 Pi models.json 模型列表' },
        { value: 'model add', label: 'model add', description: '添加自定义模型到 Pi models.json' },
      ];
      const clean = trimmed.toLowerCase();
      return clean ? choices.filter(item => item.value.startsWith(clean)) : choices;
    },
    async handler(args, ctx) {
      const trimmed = args.trim();
      const action = normalizeArgs(args);
      if (action.startsWith('rebind ')) {
        const nonce = action.slice('rebind '.length).trim();
        if (hub.completeRebind(nonce, ctx)) return;
      }
      const modelMatch = /^model(?:\s+([\s\S]*))?$/iu.exec(trimmed);
      if (modelMatch) {
        return terminalModels.handleCommand(modelMatch[1] ?? '', ctx);
      }
      if (action === 'web') return openWeb(ctx, ctx);
      if (action === 'web close') return closeWeb(ctx);
      ctx.ui.notify('用法：/pi web、/pi web close 或 /pi model [list|add|edit|use|remove|reload|path]', 'warning');
    },
  });

  pi.registerCommand('models', {
    description: 'Configure Pi native models.json in terminal (interactive wizard or list/add/edit/use/remove/reload)',
    getArgumentCompletions(prefix) {
      return terminalModels.completions(prefix);
    },
    async handler(args, ctx) {
      return terminalModels.handleCommand(args, ctx);
    },
  });

  pi.registerCommand('web', {
    description: 'Open Deeppi global web and add current directory to workspaces; /web close stops it',
    getArgumentCompletions(prefix) {
      const choices = [{ value: 'close', label: 'close', description: '关闭 Deeppi Web 服务' }];
      const clean = prefix.trim().toLowerCase();
      return clean ? choices.filter(item => item.value.startsWith(clean)) : choices;
    },
    async handler(args, ctx) {
      const action = normalizeArgs(args);
      if (!action) return openWeb(ctx, ctx);
      if (action === 'close') return closeWeb(ctx);
      ctx.ui.notify('用法：/web 或 /web close', 'warning');
    },
  });

  pi.registerCommand('deeppi', {
    description: 'Open the Deeppi global web view; /deeppi close stops the listener',
    getArgumentCompletions(prefix) {
      const choices = [
        { value: 'web', label: 'web', description: '启动全局 Deeppi Web 并将当前目录加入工作区' },
        { value: 'close', label: 'close', description: '关闭 Deeppi Web 服务' },
      ];
      const clean = prefix.trim().toLowerCase();
      return clean ? choices.filter(item => item.value.startsWith(clean)) : choices;
    },
    async handler(args, ctx) {
      const action = normalizeArgs(args);
      if (!action || action === 'web') return openWeb(ctx, ctx);
      if (action === 'close' || action === 'web close') return closeWeb(ctx);
      ctx.ui.notify('用法：/deeppi、/deeppi web 或 /deeppi close', 'warning');
    },
  });
}
