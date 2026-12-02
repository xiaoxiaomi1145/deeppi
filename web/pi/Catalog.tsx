import { useState } from 'react';
import { IconButton } from '../upstream/IconButton';
import {
  IconCloseOutline16, IconNewChatOutline20, IconPanelLeftOutline16,
  IconRefreshOutline16, IconSearchOutline16, IconTrashOutline16,
} from '../upstream/icons';
import { catalogCounts, workspaceLabel, type GlobalFilterTab, type PiCatalog, type PiSessionSummary } from './model';
import styles from './Pi.module.css';

export function FolderMark() {
  return <svg viewBox="0 0 20 20" width="16" height="16" fill="none" aria-hidden="true">
    <path d="M3 6a1.5 1.5 0 0 1 1.5-1.5h3.6l1.6 1.7h5.8A1.5 1.5 0 0 1 17 7.7v6.8a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
  </svg>;
}

export function ArchiveMark() {
  return <svg viewBox="0 0 16 16" width="15" height="15" fill="none" aria-hidden="true">
    <rect x="1.75" y="2.25" width="12.5" height="3" rx="0.9" stroke="currentColor" strokeWidth="1.25" />
    <path d="M2.75 5.25v7.25a1.25 1.25 0 0 0 1.25 1.25h8a1.25 1.25 0 0 0 1.25-1.25V5.25M6.25 8.5h3.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
  </svg>;
}

export function RestoreMark() {
  return <svg viewBox="0 0 16 16" width="15" height="15" fill="none" aria-hidden="true">
    <path d="M3 7.5A5 5 0 1 1 5.2 11.7M3 3.75v3.75h3.75" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;
}

function PlusMark() {
  return <svg viewBox="0 0 16 16" width="15" height="15" fill="none" aria-hidden="true">
    <path d="M8 3.25v9.5M3.25 8h9.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>;
}

function GridMark() {
  return <svg viewBox="0 0 16 16" width="15" height="15" fill="none" aria-hidden="true">
    <rect x="2" y="2" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
    <rect x="9" y="2" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
    <rect x="2" y="9" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
    <rect x="9" y="9" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
  </svg>;
}

const date = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' });
export function sessionDate(timestamp: number) {
  return Number.isFinite(timestamp) && timestamp > 0 ? date.format(timestamp) : '';
}

interface Props {
  catalog: PiCatalog | null;
  error: string;
  loading: boolean;
  liveId?: string;
  currentCwd?: string;
  liveTitle?: string;
  liveMessageCount?: number;
  selectedId?: string;
  draftWorkspace: string | null;
  mobile?: boolean;
  busy?: boolean;
  onSelect: (session: PiSessionSummary) => void;
  onLive: () => void;
  onNewChat: (cwd?: string) => void;
  onAddWorkspace: () => void;
  onRemoveWorkspace: (cwd: string) => Promise<void>;
  onRestoreWorkspace: (cwd: string) => Promise<void>;
  onArchiveSession: (id: string) => Promise<void>;
  onUnarchiveSession: (id: string) => Promise<void>;
  onOpenManager: (tab?: GlobalFilterTab) => void;
  onRefresh: () => void;
  onClose: () => void;
}

export function Catalog({
  catalog, error, loading, liveId, currentCwd, liveTitle, liveMessageCount = 0, selectedId, draftWorkspace,
  mobile, busy = false, onSelect, onLive, onNewChat, onAddWorkspace, onRemoveWorkspace, onRestoreWorkspace,
  onArchiveSession, onUnarchiveSession, onOpenManager, onRefresh, onClose,
}: Props) {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const normalized = query.trim().toLocaleLowerCase();
  const counts = catalogCounts(catalog);

  const nameCounts = new Map<string, number>();
  for (const workspace of catalog?.workspaces ?? []) {
    nameCounts.set(workspace.name, (nameCounts.get(workspace.name) ?? 0) + 1);
  }

  const workspaces = (catalog?.workspaces ?? []).flatMap((workspace) => {
    const hasDraft = draftWorkspace === workspace.cwd;
    if (!normalized || `${workspace.name} ${workspace.cwd}`.toLocaleLowerCase().includes(normalized)) return [workspace];
    const sessions = workspace.sessions.filter(({ title }) => title.toLocaleLowerCase().includes(normalized));
    return sessions.length || hasDraft ? [{ ...workspace, sessions }] : [];
  });

  const ungrouped = (catalog?.ungrouped ?? []).filter((session) => !normalized
    || `${session.title} ${session.cwd}`.toLocaleLowerCase().includes(normalized));

  const archived = (catalog?.archived ?? []).filter((session) => !normalized
    || `${session.title} ${session.cwd}`.toLocaleLowerCase().includes(normalized));

  const draftInSavedWorkspace = Boolean(draftWorkspace && catalog?.workspaces.some((workspace) => workspace.cwd === draftWorkspace));
  const showLiveShortcut = Boolean(liveId && (liveMessageCount > 0 || (selectedId && selectedId !== liveId)) && (draftWorkspace !== null || selectedId !== liveId));
  const displayError = error || catalog?.error || '';

  return <aside className={styles.sidebar} aria-label="Pi 工作区与全局对话">
    <div className={styles.brandRow}>
      <div className={styles.brand}><span className={styles.brandSymbol} aria-hidden="true">π</span><strong>Deeppi</strong></div>
      <IconButton label={mobile ? '关闭工作区侧栏' : '收起工作区侧栏'} size="xl" icon={mobile ? <IconCloseOutline16 /> : <IconPanelLeftOutline16 />}
        onClick={onClose} data-initial-focus={mobile ? '' : undefined} />
    </div>

    <div className={styles.sidebarActions}>
      <button type="button" className={styles.newChatButton} disabled={!liveId || busy}
        aria-pressed={draftWorkspace !== null || (liveMessageCount === 0 && selectedId === liveId)}
        onClick={() => onNewChat()}>
        <IconNewChatOutline20 /><span>新建对话</span>
      </button>
      <button type="button" className={styles.managerButton} disabled={!liveId}
        onClick={() => onOpenManager('all')} title="管理工作区、全局对话与归档">
        <GridMark /><span>全局管理</span>
        {(counts.archived > 0 || counts.ungrouped > 0) && <span className={styles.miniCount}>{counts.total}</span>}
      </button>
    </div>

    {showLiveShortcut && <button type="button" className={styles.liveShortcut} onClick={onLive} disabled={!liveId}>
      <span className={styles.liveDot} aria-hidden="true" />
      <span><strong>返回当前 Pi 对话</strong><small>{liveTitle || '进行中'}</small></span>
    </button>}

    <div className={styles.catalogHeading}>
      <h2>工作区{counts.workspaces > 0 ? ` (${counts.workspaces})` : ''}</h2>
      <div className={styles.headingTools}>
        <IconButton label="添加工作区" size="m" icon={<PlusMark />} onClick={onAddWorkspace} disabled={!liveId || busy} />
        <IconButton label="刷新工作区与对话" size="m" icon={<IconRefreshOutline16 />} onClick={onRefresh} disabled={loading} />
      </div>
    </div>

    <label className={styles.catalogSearch}>
      <span aria-hidden="true" className="icon"><IconSearchOutline16 /></span><span className="srOnly">查找工作区或会话</span>
      <input type="search" placeholder="查找工作区、对话或归档" value={query} onChange={(event) => setQuery(event.target.value)} />
    </label>

    <nav aria-label="工作区与会话" className={styles.catalogTree} tabIndex={0}>
      {displayError && <p className={styles.error} role="status">{displayError}</p>}
      {!workspaces.length && !ungrouped.length && !archived.length && !displayError && <p className={styles.note}>
        {loading ? '正在读取 Pi 工作区…' : normalized ? '没有匹配的工作区或对话。' : '还没有工作区，点击右上角 + 添加本地目录。'}
      </p>}

      {workspaces.map((workspace) => {
        const hasDraft = draftWorkspace === workspace.cwd;
        const open = Boolean(normalized) || hasDraft || (expanded[workspace.cwd] ?? workspace.cwd === currentCwd);
        const duplicateName = (nameCounts.get(workspace.name) ?? 0) > 1;
        const confirming = confirmRemove === workspace.cwd;
        return <section key={workspace.cwd} className={styles.workspace}>
          <div className={styles.workspaceHeader}>
            <button type="button" className={styles.workspaceToggle}
              onClick={() => setExpanded((previous) => ({ ...previous, [workspace.cwd]: !open }))}
              aria-expanded={open} aria-disabled={normalized ? true : undefined} disabled={Boolean(normalized)} title={workspace.cwd}>
              <FolderMark />
              <span>
                <strong>{workspace.name}</strong>
                <small>{duplicateName ? workspace.cwd : workspace.cwd === currentCwd ? `当前 · ${workspace.cwd}` : workspace.cwd}</small>
              </span>
              <span className={styles.workspaceCount} aria-label={`${workspace.sessions.length} 个会话`}>{workspace.sessions.length}</span>
              <span aria-hidden="true" className={styles.chevron} />
            </button>
            <div className={styles.workspaceHoverActions}>
              <IconButton label={`在 ${workspace.name} 新建对话`} size="m" icon={<PlusMark />} disabled={!liveId || busy}
                onClick={() => onNewChat(workspace.cwd)} />
              <IconButton label={`删除工作区 ${workspace.name}`} size="m" icon={<IconTrashOutline16 />} disabled={!liveId || busy}
                onClick={() => setConfirmRemove(confirming ? null : workspace.cwd)} />
            </div>
          </div>

          {confirming && <div className={styles.sidebarConfirm}>
            <p>删除此工作区？旗下 {workspace.sessions.length} 个对话将自动归档至「未分组」，重新添加目录后自动恢复。</p>
            <div className={styles.inlineActions}>
              <button type="button" className={styles.miniButton} disabled={busy} onClick={() => setConfirmRemove(null)}>取消</button>
              <button type="button" className={`${styles.miniButton} ${styles.danger}`} disabled={busy}
                onClick={() => void onRemoveWorkspace(workspace.cwd).catch(() => {}).finally(() => setConfirmRemove(null))}>确认删除</button>
            </div>
          </div>}

          {open && <ul className={styles.sessionList} aria-label={`${workspace.name} 会话`}>
            {hasDraft && <li className={styles.sessionRow}>
              <div className={`${styles.sessionPick} ${styles.draftItem}`} aria-current="page">
                <div className={styles.sessionTitleLine}><strong>新对话</strong><span className={styles.pill} data-tone="accent">未保存</span></div>
                <small>发送首条消息后保存</small>
              </div>
            </li>}
            {!workspace.sessions.length && !hasDraft && <li className={styles.emptyWorkspaceRow}>
              <span className={styles.note}>暂无已保存对话</span>
              <button type="button" className={styles.linkAction} disabled={!liveId || busy} onClick={() => onNewChat(workspace.cwd)}>新建</button>
            </li>}
            {workspace.sessions.map((session) => <li key={session.id} className={styles.sessionRow}>
              <button type="button" className={styles.sessionPick}
                aria-current={draftWorkspace === null && session.id === selectedId ? 'page' : undefined}
                title={session.title} onClick={() => onSelect(session)}>
                <strong>{session.title}</strong>
                <small>{session.id === liveId ? '当前对话' : [sessionDate(session.updatedAt), `${session.messageCount} 条`].filter(Boolean).join(' · ')}</small>
              </button>
              <div className={styles.sessionHoverActions}>
                <IconButton label={`归档 ${session.title}`} size="m" icon={<ArchiveMark />} disabled={busy}
                  onClick={() => void onArchiveSession(session.id).catch(() => {})} />
              </div>
            </li>)}
          </ul>}
        </section>;
      })}

      {draftWorkspace && !draftInSavedWorkspace && <section className={styles.sidebarSection}>
        <div className={styles.sidebarSectionTitle}>未保存新对话</div>
        <div className={`${styles.sessionPick} ${styles.draftItem}`} aria-current="page">
          <div className={styles.sessionTitleLine}><strong>新对话</strong><span className={styles.pill} data-tone="accent">未保存</span></div>
          <small title={draftWorkspace}>{workspaceLabel(draftWorkspace)} · 发送首条消息后保存</small>
        </div>
      </section>}

      {ungrouped.length > 0 && <section className={styles.sidebarSection} aria-label="未分组对话">
        <div className={styles.sidebarSectionTitle}>
          <span>未分组</span>
          <span className={styles.workspaceCount}>{ungrouped.length}</span>
        </div>
        <ul className={styles.flatSessionList}>
          {ungrouped.map((session) => <li key={session.id} className={styles.sessionRow}>
            <button type="button" className={styles.sessionPick}
              aria-current={draftWorkspace === null && session.id === selectedId ? 'page' : undefined}
              title={`${session.title}${session.cwd ? `\n${session.cwd}` : ''}`} onClick={() => onSelect(session)}>
              <strong>{session.title}</strong>
              <small>{[workspaceLabel(session.cwd), session.id === liveId ? '当前对话' : sessionDate(session.updatedAt)].filter(Boolean).join(' · ')}</small>
            </button>
            <div className={styles.sessionHoverActions}>
              <IconButton label={`归档 ${session.title}`} size="m" icon={<ArchiveMark />} disabled={busy}
                onClick={() => void onArchiveSession(session.id).catch(() => {})} />
            </div>
          </li>)}
        </ul>
      </section>}

      {archived.length > 0 && <section className={styles.sidebarSection} aria-label="已归档对话">
        <button type="button" className={styles.archiveToggle} aria-expanded={Boolean(normalized) || archiveOpen}
          disabled={Boolean(normalized)} onClick={() => setArchiveOpen((open) => !open)}>
          <ArchiveMark />
          <span>已归档</span>
          <span className={styles.workspaceCount}>{archived.length}</span>
          <span aria-hidden="true" className={styles.chevron} />
        </button>
        {(Boolean(normalized) || archiveOpen) && <ul className={styles.flatSessionList}>
          {archived.map((session) => <li key={session.id} className={styles.sessionRow}>
            <button type="button" className={styles.sessionPick}
              aria-current={draftWorkspace === null && session.id === selectedId ? 'page' : undefined}
              title={`${session.title}${session.cwd ? `\n${session.cwd}` : ''}`} onClick={() => onSelect(session)}>
              <div className={styles.sessionTitleLine}>
                <strong>{session.title}</strong>
                {session.ungrouped && <span className={styles.pill}>未分组</span>}
              </div>
              <small>{[workspaceLabel(session.cwd), sessionDate(session.updatedAt)].filter(Boolean).join(' · ')}</small>
            </button>
            <div className={styles.sessionHoverActions}>
              {session.ungrouped && session.cwd && session.archiveReason === 'workspace-removed'
                ? <IconButton label={`恢复工作区 ${workspaceLabel(session.cwd)} 并取消归档`} size="m" icon={<PlusMark />} disabled={busy}
                    onClick={() => void onRestoreWorkspace(session.cwd).catch(() => {})} />
                : <IconButton label={`取消归档 ${session.title}`} size="m" icon={<RestoreMark />} disabled={busy}
                    onClick={() => void onUnarchiveSession(session.id).catch(() => {})} />}
            </div>
          </li>)}
        </ul>}
      </section>}
    </nav>

    <p className={styles.sidebarFoot}>
      Pi 终端运行 <code>/pi web</code> 启动全局网页端并加入当前目录；空对话仅在发送首条消息后保存。
    </p>
  </aside>;
}
