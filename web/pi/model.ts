import type { Delta, MessageView, SessionStatus } from '../types';

export interface ModelRef { provider: string; id: string }
interface PiModel extends ModelRef { name: string }
export interface PiModelOption extends PiModel { reasoning: boolean; contextWindow: number; maxOutputTokens: number; levels: string[] }

export const thinkingLabels: Record<string, string> = {
  inherit: '跟随 Pi', off: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高', adaptive: '自动',
};
const orderedThinking = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export function thinkingFor(levels: readonly string[], requested: string): string {
  if (levels.includes(requested)) return requested;
  const index = orderedThinking.indexOf(requested);
  for (let i = index - 1; i >= 0; i -= 1) if (levels.includes(orderedThinking[i])) return orderedThinking[i];
  return levels.includes('off') ? 'off' : levels[0] ?? 'off';
}
export interface PiSkill { name: string; description: string }
export type CommandKind = 'native' | 'extension' | 'prompt' | 'skill' | 'terminal';
export interface PiCommand { name: string; description?: string; argumentHint?: string; kind: CommandKind; plugin?: string }
type PiPanel = 'model' | 'conversation' | 'context' | 'tools' | 'resources' | 'help' | 'sessions' | 'manager' | 'archive' | 'plugins';
type ArchiveReason = 'manual' | 'workspace-removed';
export interface PromptResult {
  ok: true;
  panel?: PiPanel;
  copy?: string;
  notice?: string;
  sessionChanged?: true;
  newChat?: true;
  cwd?: string;
  sessionId?: string;
  extensionCommand?: string;
}
interface PiUiPrompt { kind: string; title?: string }
interface PiPluginCommand { name: string; description: string }
interface PiPackageInfo {
  source: string;
  scope: 'user' | 'project';
  kind: 'npm' | 'git' | 'local';
  installedPath?: string;
  isSelf: boolean;
  canRemove: boolean;
  canUpdate: boolean;
  extensionCount: number;
  enabledCount: number;
  commands: PiPluginCommand[];
}
export interface PiExtensionInfo {
  id: string;
  name: string;
  path: string;
  scope: 'user' | 'project' | 'temporary';
  origin: 'package' | 'top-level';
  source: string;
  enabled: boolean;
  isSelf: boolean;
  canToggle: boolean;
  commands: PiPluginCommand[];
}
interface PiExtensionPathEntry {
  path: string;
  scope: 'user' | 'project';
  isSelf: boolean;
  canRemove: boolean;
}
export interface PiPluginsSnapshot {
  packages: PiPackageInfo[];
  extensions: PiExtensionInfo[];
  extensionPaths: PiExtensionPathEntry[];
  projectTrusted: boolean;
  pendingReload: boolean;
  canReload: boolean;
}
export type PluginAction =
  | { action: 'install'; source: string; scope: 'user' | 'project'; confirmed: true; reload?: boolean }
  | { action: 'remove'; source: string; scope: 'user' | 'project'; reload?: boolean }
  | { action: 'update'; source?: string; reload?: boolean }
  | { action: 'toggle'; path: string; scope: 'user' | 'project'; origin: 'package' | 'top-level'; source: string; enabled: boolean; reload?: boolean }
  | { action: 'add-path'; path: string; scope: 'user' | 'project'; confirmed: true; reload?: boolean }
  | { action: 'remove-path'; path: string; scope: 'user' | 'project'; reload?: boolean }
  | { action: 'reload' };
export interface PluginActionResult {
  ok: true;
  reloaded?: boolean;
  reloadRequired?: boolean;
  notice?: string;
}
export interface ContextPolicy { threshold: number | null; focus: string }
interface NativeCompaction { enabled: boolean; reserveTokens: number; keepRecentTokens: number }
export type ModelProtocol = 'openai-completions' | 'openai-responses' | 'anthropic-messages' | 'google-generative-ai' | 'mistral-conversations' | 'azure-openai-responses';
export interface WebModelConfig {
  provider: string;
  protocol: string;
  modelId: string;
  name: string;
  baseUrl: string;
  contextWindow: number;
  maxOutputTokens: number;
  reasoning: boolean;
}
export interface WebModel extends WebModelConfig, ModelRef {
  hasKey: boolean;
  keyKind?: 'none' | 'literal' | 'env' | 'command';
  keyRef?: string;
}
export type WebModelAction =
  | { action: 'reload' }
  | { action: 'remove'; provider: string; modelId?: string }
  | (WebModelConfig & { action: 'save'; editing: boolean; previousModelId?: string; apiKey?: string; use: boolean });
interface PiTool { name: string; description: string; active: boolean; exposure?: unknown }
interface PiMcp { name: string; transport: 'http' | 'stdio'; enabled: boolean; exposure?: unknown; source: 'pi' | 'session'; tools: number }
export type AddonId = 'compact' | 'bash';
export interface PiState {
  id: string;
  title: string;
  cwd: string;
  status: SessionStatus;
  connected: boolean;
  archived?: boolean;
  archiveReason?: ArchiveReason;
  ungrouped?: boolean;
  model: PiModel | null;
  models: PiModelOption[];
  webModels?: { path?: string; models: WebModel[]; error?: string };
  commands?: PiCommand[];
  thinking: string;
  levels: string[];
  systemPrompt: string;
  tools: PiTool[];
  skills: PiSkill[];
  mcp: PiMcp[];
  canImport: boolean;
  messages: MessageView[];
  context: { tokens: number | null; window: number | null; policy?: ContextPolicy; native?: NativeCompaction; thresholdTokens?: number | null };
  uiPrompt?: PiUiPrompt;
  error?: string;
  addons?: Record<AddonId, boolean>;
}

export interface PiSessionSummary {
  id: string;
  cwd: string;
  title: string;
  updatedAt: number;
  messageCount: number;
  archived?: boolean;
  archiveReason?: ArchiveReason;
  ungrouped?: boolean;
  live?: boolean;
}
interface PiWorkspace { cwd: string; name: string; saved?: boolean; sessions: PiSessionSummary[] }
export interface PiCatalog {
  currentId: string;
  currentCwd?: string;
  workspaces: PiWorkspace[];
  ungrouped: PiSessionSummary[];
  archived: PiSessionSummary[];
  error?: string;
}
export interface PiHistory { id: string; title: string; cwd: string; updatedAt: number; messages: MessageView[] }

export type WorkspaceAction =
  | { action: 'add'; path: string; name?: string }
  | { action: 'rename'; path: string; name: string }
  | { action: 'remove'; path: string };
export interface WorkspaceActionResult {
  ok: true;
  workspace?: { cwd: string; name: string };
  added?: boolean;
  restoredCount?: number;
  cwd?: string;
  archivedCount?: number;
}
export type SessionManageAction =
  | { action: 'archive'; id: string }
  | { action: 'unarchive'; id: string }
  | { action: 'rename'; id: string; title: string }
  | { action: 'delete'; id: string };
export interface SessionManageResult {
  ok: true;
  id: string;
  title?: string;
  archived?: boolean;
  sessionChanged?: boolean;
}
export type GlobalFilterTab = 'all' | 'active' | 'ungrouped' | 'archived';

export type Delivery = 'steer' | 'followUp';
export interface PromptPayload { text: string; mode?: Delivery; skill?: string; cwd?: string }
export interface CompactPayload { focus?: string; enhanced?: true }
export interface SettingsPatch { title?: string; model?: ModelRef; thinking?: string; systemPrompt?: string; activeTools?: string[]; context?: Partial<ContextPolicy> }
type SettingsDraft = Required<Omit<SettingsPatch, 'model' | 'context'>> & { model: ModelRef | null };
export type ResourceAction =
  | { action: 'register-mcp'; name: string; transport: 'http' | 'stdio'; url?: string; command?: string; args?: string[]; tokenEnv?: string; exposure?: string; confirmed: true }
  | { action: 'remove-mcp'; name: string }
  | { action: 'import-skill'; markdown: string; confirmed: true };
export interface ResourceResult { reloadRequired: boolean; name?: string }

export const statusLabels: Record<SessionStatus, string> = {
  idle: '空闲', running: '生成中', stopping: '正在停止', compacting: '压缩中',
};

export function applyPiDeltas<T extends Pick<PiState, 'status' | 'messages'>>(state: T, deltas: readonly Delta[], now = Date.now()): T {
  if (state.status !== 'running') return state;
  let next: MessageView[] | undefined;
  const indices = new Map<string, number>();
  state.messages.forEach((message, index) => indices.set(message.id, index));
  for (const delta of deltas) {
    if (!delta.messageId || (!delta.text && !delta.thinking)) continue;
    const current = next ?? state.messages;
    const index = indices.get(delta.messageId) ?? -1;
    const previous = index >= 0 ? current[index] : undefined;
    if (previous && (previous.role !== 'assistant' || (previous.state && previous.state !== 'running'))) continue;
    const message: MessageView = previous ?? { id: delta.messageId, role: 'assistant', state: 'running', text: '', timestamp: now };
    const patched = { ...message, text: message.text + (delta.text ?? '') };
    if (delta.thinking) patched.thinking = (message.thinking ?? '') + delta.thinking;
    next ??= state.messages.slice();
    if (previous) next[index] = patched;
    else {
      indices.set(delta.messageId, next.length);
      next.push(patched);
    }
  }
  return next ? { ...state, messages: next } : state;
}

export function promptPayload(text: string, status: SessionStatus, delivery: Delivery, skill: string, cwd?: string): PromptPayload | null {
  const value = text.trim();
  if (!value || (status !== 'idle' && status !== 'running')) return null;
  return { text: value, ...(status === 'running' && { mode: delivery }), ...(skill && { skill }), ...(cwd && { cwd }) };
}

export function compactPayload(focus: string, enhanced: boolean, enabled: boolean): CompactPayload {
  const value = focus.trim();
  return { ...(value && { focus: value }), ...(enhanced && enabled && { enhanced: true }) };
}

export function modelKey(model: ModelRef | null) {
  return model ? JSON.stringify([model.provider, model.id]) : '';
}

export function settingsDraft(state: PiState): SettingsDraft {
  const { title, thinking, systemPrompt } = state;
  return { title, thinking, systemPrompt, model: state.model, activeTools: state.tools.filter((tool) => tool.active).map((tool) => tool.name) };
}

function sameToolSet(left: readonly string[], right: readonly string[]) {
  if (left.length !== right.length) return false;
  const set = new Set(left);
  return right.every((name) => set.has(name));
}

export function reconcileSettingsDraft(initial: SettingsDraft, draft: SettingsDraft, latest: SettingsDraft): {
  initial: SettingsDraft;
  draft: SettingsDraft;
} {
  const sameInitial = initial.title === latest.title
    && initial.systemPrompt === latest.systemPrompt
    && initial.thinking === latest.thinking
    && modelKey(initial.model) === modelKey(latest.model)
    && sameToolSet(initial.activeTools, latest.activeTools);
  if (sameInitial) return { initial, draft };

  const nextDraft: SettingsDraft = { ...draft };
  if (draft.title === initial.title) nextDraft.title = latest.title;
  if (draft.systemPrompt === initial.systemPrompt) nextDraft.systemPrompt = latest.systemPrompt;
  if (modelKey(draft.model) === modelKey(initial.model)) nextDraft.model = latest.model;
  if (draft.thinking === initial.thinking) nextDraft.thinking = latest.thinking;
  if (sameToolSet(draft.activeTools, initial.activeTools)) {
    nextDraft.activeTools = latest.activeTools;
  } else {
    const initialSet = new Set(initial.activeTools);
    const latestSet = new Set(latest.activeTools);
    const merged = draft.activeTools.filter((name) => !initialSet.has(name) || latestSet.has(name));
    for (const name of latest.activeTools) {
      if (!initialSet.has(name) && !merged.includes(name)) merged.push(name);
    }
    nextDraft.activeTools = merged;
  }
  return { initial: latest, draft: nextDraft };
}

export function settingsPatch(original: SettingsDraft, draft: SettingsDraft): SettingsPatch {
  const patch: SettingsPatch = {};
  if (original.title !== draft.title && draft.title.trim() !== original.title) patch.title = draft.title.trim();
  if (original.systemPrompt !== draft.systemPrompt) patch.systemPrompt = draft.systemPrompt;
  if (original.thinking !== draft.thinking) patch.thinking = draft.thinking;
  if (draft.model && modelKey(original.model) !== modelKey(draft.model)) {
    patch.model = { provider: draft.model.provider, id: draft.model.id };
  }
  if (!sameToolSet(original.activeTools, draft.activeTools)) patch.activeTools = draft.activeTools;
  return patch;
}

export function visibleHistory<T extends { id: string }>(history: T | null, currentId?: string): T | null {
  return history?.id === currentId ? null : history;
}

export function workspaceLabel(cwd: string) {
  return cwd.split(/[\\/]/u).filter(Boolean).at(-1) || cwd || '工作区';
}

export function workspaceNameFor(catalog: PiCatalog | null, cwd: string) {
  if (!cwd) return '未分组';
  return catalog?.workspaces.find((workspace) => workspace.cwd === cwd)?.name ?? workspaceLabel(cwd);
}

export function findCatalogSession(catalog: PiCatalog | null, id?: string): PiSessionSummary | null {
  if (!catalog || !id) return null;
  for (const workspace of catalog.workspaces) {
    const found = workspace.sessions.find((session) => session.id === id);
    if (found) return found;
  }
  return catalog.ungrouped.find((session) => session.id === id)
    ?? catalog.archived.find((session) => session.id === id)
    ?? null;
}

export function catalogCounts(catalog: PiCatalog | null) {
  const workspaces = catalog?.workspaces.length ?? 0;
  const active = catalog?.workspaces.reduce((sum, workspace) => sum + workspace.sessions.length, 0) ?? 0;
  const ungrouped = catalog?.ungrouped.length ?? 0;
  const archived = catalog?.archived.length ?? 0;
  return { workspaces, active, ungrouped, archived, total: active + ungrouped + archived };
}

export function filterGlobalSessions(
  catalog: PiCatalog | null,
  { tab, query, workspaceCwd }: { tab: GlobalFilterTab; query: string; workspaceCwd?: string },
): PiSessionSummary[] {
  if (!catalog) return [];
  let source: PiSessionSummary[];
  if (tab === 'active') source = catalog.workspaces.flatMap((workspace) => workspace.sessions);
  else if (tab === 'ungrouped') source = catalog.ungrouped;
  else if (tab === 'archived') source = catalog.archived;
  else source = [...catalog.workspaces.flatMap((workspace) => workspace.sessions), ...catalog.ungrouped, ...catalog.archived];

  const clean = query.trim().toLocaleLowerCase();
  const names = new Map(catalog.workspaces.map((workspace) => [workspace.cwd, workspace.name]));
  return source
    .filter((session) => {
      if (workspaceCwd && session.cwd !== workspaceCwd) return false;
      if (!clean) return true;
      const wsName = names.get(session.cwd) ?? workspaceLabel(session.cwd);
      return `${session.title} ${wsName} ${session.cwd}`.toLocaleLowerCase().includes(clean);
    })
    .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
