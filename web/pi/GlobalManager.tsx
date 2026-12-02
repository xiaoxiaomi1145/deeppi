import { useState } from 'react';
import { errorText } from '../api';
import { Overlay, Panel } from '../Overlay';
import { DirectoryBrowser } from '../WorkspaceDrawer';
import { IconButton } from '../upstream/IconButton';
import { IconEditOutline16, IconNewChatOutline20, IconSearchOutline16, IconTrashOutline16 } from '../upstream/icons';
import { ArchiveMark, FolderMark, RestoreMark, sessionDate } from './Catalog';
import {
  catalogCounts, filterGlobalSessions, workspaceNameFor,
  type GlobalFilterTab, type PiCatalog, type PiSessionSummary,
} from './model';
import { piApi } from './transport';
import styles from './Pi.module.css';

export function WorkspaceAddModal({ initialPath, pending, onAdd, onClose }: {
  initialPath: string;
  pending: boolean;
  onAdd: (path: string, name?: string) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function pick(path: string) {
    setError('');
    setSaving(true);
    try {
      await onAdd(path, name.trim() || undefined);
      onClose();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  }

  const busy = pending || saving;
  return <Overlay title="添加工作区" side="right" onClose={onClose}>
    <Panel title="添加工作区" onClose={onClose}>
      <div className={styles.settingsStack}>
        <p className={styles.note}>
          选择一个本地目录加入工作区。若该目录之前被删除，其自动归档到「未分组」的对话会重新归回该工作区并自动取消归档。
        </p>
        <label className={styles.field}>
          <span>工作区名称（可选）</span>
          <input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} disabled={busy} placeholder="留空则默认使用目录名" data-initial-focus="" />
        </label>
        <DirectoryBrowser initialPath={initialPath} pickLabel={saving ? '正在添加…' : '添加到工作区'} disabled={busy} listDirectories={piApi.directories}
          onPick={(path) => void pick(path)} />
        {error && <p className={styles.error} role="alert">{error}</p>}
      </div>
    </Panel>
  </Overlay>;
}

interface ManagerProps {
  catalog: PiCatalog | null;
  initialTab?: GlobalFilterTab;
  liveId?: string;
  currentCwd?: string;
  writable: boolean;
  busy: boolean;
  onClose: () => void;
  onSelectSession: (session: PiSessionSummary) => void;
  onOpenAddWorkspace: () => void;
  onNewChat: (cwd: string) => void;
  onRenameWorkspace: (cwd: string, name: string) => Promise<void>;
  onRemoveWorkspace: (cwd: string) => Promise<void>;
  onRestoreWorkspace: (cwd: string) => Promise<void>;
  onArchiveSession: (id: string) => Promise<void>;
  onUnarchiveSession: (id: string) => Promise<void>;
  onRenameSession: (id: string, title: string) => Promise<void>;
  onDeleteSession: (id: string) => Promise<void>;
}

export function GlobalManager({
  catalog, initialTab = 'all', liveId, currentCwd, writable, busy,
  onClose, onSelectSession, onOpenAddWorkspace, onNewChat,
  onRenameWorkspace, onRemoveWorkspace, onRestoreWorkspace,
  onArchiveSession, onUnarchiveSession, onRenameSession, onDeleteSession,
}: ManagerProps) {
  const [tab, setTab] = useState<GlobalFilterTab>(initialTab);
  const [query, setQuery] = useState('');
  const [workspaceFilter, setWorkspaceFilter] = useState('');
  const [actionError, setActionError] = useState('');
  const [working, setWorking] = useState(false);

  const [editingWs, setEditingWs] = useState<{ cwd: string; name: string } | null>(null);
  const [confirmRemoveWs, setConfirmRemoveWs] = useState<string | null>(null);
  const [editingSession, setEditingSession] = useState<{ id: string; title: string } | null>(null);
  const [confirmDeleteSession, setConfirmDeleteSession] = useState<string | null>(null);

  const counts = catalogCounts(catalog);
  const workspaces = catalog?.workspaces ?? [];
  const validWorkspaceFilter = workspaces.some((workspace) => workspace.cwd === workspaceFilter) ? workspaceFilter : '';
  const effectiveWorkspaceFilter = (tab === 'all' || tab === 'active') ? validWorkspaceFilter : '';
  const sessions = filterGlobalSessions(catalog, { tab, query, workspaceCwd: effectiveWorkspaceFilter || undefined });
  const disabled = busy || working;

  async function run(fn: () => Promise<void>) {
    setActionError('');
    setWorking(true);
    try { await fn(); }
    catch (cause) { setActionError(errorText(cause)); }
    finally { setWorking(false); }
  }

  return <Overlay title="全局工作区与对话管理" side="right" onClose={onClose}>
    <Panel title="全局工作区与对话管理" onClose={onClose}>
      <div className={styles.settingsStack}>
        <div className={styles.managerStats} role="group" aria-label="全局统计">
          <button type="button" className={styles.statCard} data-active={tab === 'all' ? '' : undefined} onClick={() => setTab('all')}>
            <strong>{counts.total}</strong><span>全部对话</span>
          </button>
          <button type="button" className={styles.statCard} data-active={tab === 'active' ? '' : undefined} onClick={() => setTab('active')}>
            <strong>{counts.workspaces}</strong><span>工作区</span>
          </button>
          <button type="button" className={styles.statCard} data-active={tab === 'ungrouped' ? '' : undefined} onClick={() => setTab('ungrouped')}>
            <strong>{counts.ungrouped}</strong><span>未分组</span>
          </button>
          <button type="button" className={styles.statCard} data-active={tab === 'archived' ? '' : undefined} onClick={() => setTab('archived')}>
            <strong>{counts.archived}</strong><span>已归档</span>
          </button>
        </div>

        {actionError && <p className={styles.error} role="alert">{actionError}</p>}

        <section className={styles.settingsSection}>
          <div className={styles.sectionHeading}>
            <h3>工作区列表（{workspaces.length}）</h3>
            <button type="button" className={styles.primary} disabled={disabled} onClick={onOpenAddWorkspace}>+ 添加工作区</button>
          </div>
          {!workspaces.length && <p className={styles.note}>暂无已添加的工作区。点击右上角「+ 添加工作区」添加本地目录，或在 Pi 终端运行 <code>/pi web</code> 自动添加当前目录。</p>}
          {workspaces.length > 0 && <ul className={styles.managerList} aria-label="已管理的工作区">
            {workspaces.map((workspace) => {
              const isEditing = editingWs?.cwd === workspace.cwd;
              const isConfirming = confirmRemoveWs === workspace.cwd;
              const isCurrent = workspace.cwd === currentCwd;
              return <li key={workspace.cwd} className={styles.managerItem}>
                {isEditing ? <form className={styles.inlineForm} onSubmit={(event) => {
                  event.preventDefault();
                  const next = editingWs.name.trim();
                  if (!next) return;
                  void run(async () => { await onRenameWorkspace(workspace.cwd, next); setEditingWs(null); });
                }}>
                  <input value={editingWs.name} maxLength={120} autoFocus disabled={disabled} aria-label="工作区名称"
                    onChange={(event) => setEditingWs({ cwd: workspace.cwd, name: event.target.value })}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        event.preventDefault();
                        event.stopPropagation();
                        setEditingWs(null);
                      }
                    }} />
                  <button type="submit" className={styles.primary} disabled={disabled || !editingWs.name.trim()}>保存</button>
                  <button type="button" className={styles.secondary} disabled={disabled} onClick={() => setEditingWs(null)}>取消</button>
                </form> : <div className={styles.managerItemTop}>
                  <div className={styles.managerMeta}>
                    <div className={styles.managerTitleRow}>
                      <FolderMark />
                      <strong title={workspace.name}>{workspace.name}</strong>
                      {isCurrent && <span className={styles.pill} data-tone="accent">当前目录</span>}
                      <span className={styles.pill}>{workspace.sessions.length} 个对话</span>
                    </div>
                    <small title={workspace.cwd}>{workspace.cwd}</small>
                  </div>
                  <div className={styles.managerRowActions}>
                    <IconButton label={`在 ${workspace.name} 新建对话`} size="m" icon={<IconNewChatOutline20 />} disabled={disabled}
                      onClick={() => { onNewChat(workspace.cwd); onClose(); }} />
                    <IconButton label={`重命名工作区 ${workspace.name}`} size="m" icon={<IconEditOutline16 />} disabled={disabled}
                      onClick={() => { setConfirmRemoveWs(null); setEditingWs({ cwd: workspace.cwd, name: workspace.name }); }} />
                    <IconButton label={`删除工作区 ${workspace.name}`} size="m" icon={<IconTrashOutline16 />} disabled={disabled}
                      onClick={() => { setEditingWs(null); setConfirmRemoveWs(workspace.cwd); }} />
                  </div>
                </div>}
                {isConfirming && <div className={styles.confirmBox}>
                  <p>
                    确定删除工作区 <strong>{workspace.name}</strong>？磁盘目录和文件不会被删除；该工作区下 {workspace.sessions.length} 个已保存对话会自动归档到「未分组」，重新添加该目录后会自动恢复并取消归档。
                  </p>
                  <div className={styles.inlineActions}>
                    <button type="button" className={styles.secondary} disabled={disabled} onClick={() => setConfirmRemoveWs(null)}>取消</button>
                    <button type="button" className={`${styles.secondary} ${styles.danger}`} disabled={disabled}
                      onClick={() => void run(async () => { await onRemoveWorkspace(workspace.cwd); setConfirmRemoveWs(null); })}>
                      确认删除并归档对话
                    </button>
                  </div>
                </div>}
              </li>;
            })}
          </ul>}
        </section>

        <section className={styles.settingsSection}>
          <div className={styles.sectionHeading}>
            <h3>全局对话管理</h3>
            <span className={styles.note}>空对话在首条消息发送后才保存</span>
          </div>
          <div className={styles.settingsNav} role="tablist" aria-label="对话分组筛选">
            {([
              ['all', `全部 (${counts.total})`],
              ['active', `工作区 (${counts.active})`],
              ['ungrouped', `未分组 (${counts.ungrouped})`],
              ['archived', `已归档 (${counts.archived})`],
            ] as const).map(([key, label]) => (
              <button key={key} type="button" role="tab" aria-selected={tab === key} aria-pressed={tab === key}
                onClick={() => setTab(key)}>{label}</button>
            ))}
          </div>

          <div className={styles.managerFilters}>
            <label className={styles.catalogSearch}>
              <span aria-hidden="true" className="icon"><IconSearchOutline16 /></span>
              <span className="srOnly">搜索全局对话</span>
              <input type="search" placeholder="搜索对话标题或目录路径…" value={query} onChange={(event) => setQuery(event.target.value)} data-initial-focus="" />
            </label>
            {(tab === 'all' || tab === 'active') && workspaces.length > 0 && <select className={styles.filterSelect} aria-label="按工作区筛选"
              value={validWorkspaceFilter} onChange={(event) => setWorkspaceFilter(event.target.value)}>
              <option value="">全部工作区</option>
              {workspaces.map((workspace) => <option key={workspace.cwd} value={workspace.cwd}>{workspace.name}</option>)}
            </select>}
          </div>

          {!sessions.length && <p className={styles.note}>
            {query.trim() ? '没有找到匹配的对话。' : tab === 'archived' ? '暂无已归档对话。' : tab === 'ungrouped' ? '暂无未分组的活跃对话。' : '暂无已保存的对话记录。'}
          </p>}

          {sessions.length > 0 && <ul className={styles.managerList} aria-label="全局对话列表">
            {sessions.map((session) => {
              const isLive = session.id === liveId;
              const isEditing = editingSession?.id === session.id;
              const isConfirming = confirmDeleteSession === session.id;
              const wsName = workspaceNameFor(catalog, session.cwd);
              return <li key={session.id} className={styles.managerItem}>
                {isEditing ? <form className={styles.inlineForm} onSubmit={(event) => {
                  event.preventDefault();
                  const next = editingSession.title.trim();
                  if (!next) return;
                  void run(async () => { await onRenameSession(session.id, next); setEditingSession(null); });
                }}>
                  <input value={editingSession.title} maxLength={200} autoFocus disabled={disabled} aria-label="对话标题"
                    onChange={(event) => setEditingSession({ id: session.id, title: event.target.value })}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') {
                        event.preventDefault();
                        event.stopPropagation();
                        setEditingSession(null);
                      }
                    }} />
                  <button type="submit" className={styles.primary} disabled={disabled || !editingSession.title.trim()}>保存</button>
                  <button type="button" className={styles.secondary} disabled={disabled} onClick={() => setEditingSession(null)}>取消</button>
                </form> : <>
                  <div className={styles.managerItemTop}>
                    <button type="button" className={styles.managerSessionPick} onClick={() => { onSelectSession(session); onClose(); }}>
                      <div className={styles.managerTitleRow}>
                        <strong title={session.title}>{session.title}</strong>
                        {isLive && <span className={styles.pill} data-tone="accent">当前</span>}
                        {session.archived && <span className={styles.pill} data-tone="warn">已归档</span>}
                        {session.ungrouped && <span className={styles.pill}>未分组</span>}
                      </div>
                      <small title={session.cwd}>
                        {[wsName, sessionDate(session.updatedAt), `${session.messageCount} 条`].filter(Boolean).join(' · ')}
                      </small>
                    </button>
                    <div className={styles.managerRowActions}>
                      {session.ungrouped && session.cwd && <button type="button" className={styles.miniButton} disabled={disabled}
                        title={`重新添加工作区 ${session.cwd} 并恢复旗下对话`}
                        onClick={() => void run(() => onRestoreWorkspace(session.cwd))}>
                        {session.archiveReason === 'workspace-removed' ? '恢复工作区' : '加入工作区'}
                      </button>}
                      {session.archived
                        ? <IconButton label={`取消归档 ${session.title}`} size="m" icon={<RestoreMark />} disabled={disabled}
                            onClick={() => void run(() => onUnarchiveSession(session.id))} />
                        : <IconButton label={`归档 ${session.title}`} size="m" icon={<ArchiveMark />} disabled={disabled}
                            onClick={() => void run(() => onArchiveSession(session.id))} />}
                      <IconButton label={`重命名 ${session.title}`} size="m" icon={<IconEditOutline16 />} disabled={disabled || (isLive && !writable)}
                        onClick={() => { setConfirmDeleteSession(null); setEditingSession({ id: session.id, title: session.title }); }} />
                      <IconButton label={`删除 ${session.title}`} size="m" icon={<IconTrashOutline16 />} disabled={disabled || (isLive && !writable)}
                        onClick={() => { setEditingSession(null); setConfirmDeleteSession(session.id); }} />
                    </div>
                  </div>
                </>}
                {isConfirming && <div className={styles.confirmBox}>
                  <p>
                    确定永久删除对话 <strong>{session.title}</strong>？该操作会删除本地会话记录文件且不可恢复。
                    {isLive && '（当前正在使用该对话，删除后将自动切回空白新对话）'}
                  </p>
                  <div className={styles.inlineActions}>
                    <button type="button" className={styles.secondary} disabled={disabled} onClick={() => setConfirmDeleteSession(null)}>取消</button>
                    <button type="button" className={`${styles.secondary} ${styles.danger}`} disabled={disabled}
                      onClick={() => void run(async () => { await onDeleteSession(session.id); setConfirmDeleteSession(null); })}>
                      确认永久删除
                    </button>
                  </div>
                </div>}
              </li>;
            })}
          </ul>}
        </section>
      </div>
    </Panel>
  </Overlay>;
}
