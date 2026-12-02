import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { errorText } from '../api';
import { Overlay, Panel } from '../Overlay';
import { Transcript } from '../Transcript';
import { useTheme } from '../theme';
import { useMobileViewport } from '../useMobileViewport';
import { IconButton } from '../upstream/IconButton';
import { IconCloseOutline16, IconDataOutline16, IconMenuOutline20, IconNewChatOutline20, IconPanelLeftOutline16, IconSettingsOutline16 } from '../upstream/icons';
import { Catalog, FolderMark, sessionDate } from './Catalog';
import { ContextPanel } from './ContextPanel';
import { GlobalManager, WorkspaceAddModal } from './GlobalManager';
import { isSlashInput } from './input-model';
import { PiComposer } from './PiComposer';
import { PiSettings, type SettingsSection } from './PiSettings';
import { PluginManager, PluginMark } from './PluginManager';
import {
  findCatalogSession, promptPayload, statusLabels, visibleHistory, workspaceNameFor,
  type Delivery, type GlobalFilterTab, type PiCatalog, type PiCommand, type PiHistory, type PiSessionSummary,
} from './model';
import { piApi } from './transport';
import { usePiSession, type LinkStatus } from './usePiSession';
import '../upstream/theme.css';
import '../upstream/global.css';
import '../upstream/markdown.css';
import styles from './Pi.module.css';

function Empty({ title, children }: { title: string; children: ReactNode }) {
  return <section className={styles.empty}><span className={styles.emptyMark} aria-hidden="true">π</span><h2>{title}</h2>{children}</section>;
}

const localLinkLabels: Record<LinkStatus, string> = { connecting: '连接中', open: 'Pi 已连接', retrying: '重连中', closed: '已断开', needsLink: '等待连接' };
const uiPromptLabels: Record<string, string> = { select: '选择项', confirm: '确认弹窗', input: '文本输入', editor: '编辑器', custom: '交互面板' };

function commandTag(command: PiCommand) {
  if (command.kind === 'extension') return command.plugin ? `插件 · ${command.plugin}` : '插件指令';
  if (command.kind === 'prompt') return '模板';
  if (command.kind === 'skill') return '技能';
  if (command.kind === 'terminal') return '仅终端';
  return '';
}

function CommandsPanel({ commands, onUse, onClose }: { commands: readonly PiCommand[]; onUse: (name: string) => void; onClose: () => void }) {
  return <Overlay title="Pi 指令" side="right" onClose={onClose}><Panel title="Pi 指令" onClose={onClose}>
    <p className={styles.note}>在输入框键入 <code>/</code> 可补全；其他 Pi 插件注册的指令也会自动接入网页端。仅终端的指令不会作为聊天消息发送。</p>
    <ul className={styles.helpCommands}>{commands.map(command => {
      const tag = commandTag(command);
      return <li key={command.name} className={styles.helpCommandRow}>
        <div>
          <div className={styles.suggestionHead}>
            <code>/{command.name}</code>
            {command.argumentHint && <small>{command.argumentHint}</small>}
            {tag && <span className={styles.pill} data-tone={command.kind === 'extension' ? 'accent' : undefined}>{tag}</span>}
          </div>
          {command.description && <span>{command.description}</span>}
        </div>
        {command.kind !== 'terminal' && <button type="button" className={styles.miniButton} onClick={() => { onUse(command.name); onClose(); }}>使用</button>}
      </li>;
    })}</ul>
  </Panel></Overlay>;
}

type Modal =
  | { kind: 'sidebar' | 'context' | 'help' | 'addWorkspace' | 'plugins' }
  | { kind: 'manager'; tab: GlobalFilterTab }
  | { kind: 'settings'; section: SettingsSection };
type Pending = 'prompt' | 'stop' | 'manage' | null;

function App() {
  const [theme, setTheme] = useTheme();
  const mobile = useMobileViewport();
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [modal, setModal] = useState<Modal | null>(null);
  const [switching, setSwitching] = useState('');
  const { state, link, linkError, reconnect, catalogVersion, pluginsVersion } = usePiSession();
  const [catalog, setCatalog] = useState<PiCatalog | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState('');
  const [catalogRefresh, setCatalogRefresh] = useState(0);
  const [target, setTarget] = useState<PiSessionSummary | null>(null);
  const [preview, setPreview] = useState<PiHistory | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [previewRefresh, setPreviewRefresh] = useState(0);
  const [draftWorkspace, setDraftWorkspace] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [feedback, setFeedback] = useState('');
  const [dismissedPiError, setDismissedPiError] = useState('');
  const [draft, setDraft] = useState({ key: '', text: '' });
  const [composerFocus, setComposerFocus] = useState(0);
  const [pending, setPending] = useState<Pending>(null);
  const busyAction = useRef(false);
  const prevLiveId = useRef<string | undefined>(undefined);

  const liveId = state?.id;
  const activeTarget = target ? (findCatalogSession(catalog, target.id) ?? target) : null;
  const selectedId = draftWorkspace ? undefined : (activeTarget?.id ?? liveId);
  const shownPreview = visibleHistory(preview?.id === selectedId ? preview : null, liveId);
  const readOnly = !!activeTarget && activeTarget.id !== liveId;
  const isDraft = draftWorkspace !== null;
  const isUnsavedView = isDraft || (!readOnly && !!state && state.messages.length === 0);
  const liveReady = state?.connected === true && link === 'open' && !switching;
  const writable = liveReady && state?.status === 'idle';
  const draftKey = isDraft ? `draft:${draftWorkspace}` : (liveId ?? '');
  const currentDraft = draft.key === draftKey ? draft : { key: draftKey, text: '' };
  const slashDraft = isSlashInput(currentDraft.text);
  const draftNeedsSwitch = isDraft && !!state && (draftWorkspace !== state.cwd || state.messages.length > 0);
  const canSend = liveReady && !readOnly && !pending && !!state
    && (!!state.model || slashDraft)
    && (draftNeedsSwitch && !slashDraft ? state.status === 'idle' : (state.status === 'idle' || state.status === 'running'));
  const canStop = liveReady && !readOnly && !isDraft && !pending && !!state && (state.status === 'running' || state.status === 'compacting');
  const catalogId = state?.id;
  const catalogTitle = state?.title;
  const refreshCatalog = () => setCatalogRefresh((value) => value + 1);

  useEffect(() => {
    if (!catalogId || link !== 'open') return;
    const abort = new AbortController();
    setCatalogLoading(true);
    setCatalogError('');
    void piApi.catalog(abort.signal).then((data) => {
      if (!abort.signal.aborted) { setCatalog(data); setCatalogLoading(false); }
    }, (cause) => {
      if (!abort.signal.aborted) { setCatalogError(errorText(cause)); setCatalogLoading(false); }
    });
    return () => abort.abort();
  }, [catalogId, catalogTitle, link, catalogRefresh, catalogVersion]);

  useEffect(() => {
    if (!activeTarget || !readOnly || link !== 'open') return;
    const abort = new AbortController();
    setPreviewError('');
    void piApi.history(activeTarget.id, abort.signal).then((data) => {
      if (!abort.signal.aborted) setPreview(data);
    }, (cause) => {
      if (!abort.signal.aborted) setPreviewError(errorText(cause));
    });
    return () => abort.abort();
  }, [activeTarget?.id, readOnly, link, previewRefresh]);

  useEffect(() => {
    if (!switching) return;
    if (state?.id === switching && link === 'open') {
      setSwitching('');
      setTarget(null);
      setPreview(null);
      setDraftWorkspace(null);
      setModal(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setSwitching('');
      setNotice('尚未看到新会话。请确认 Pi 终端中的当前会话，可运行 /pi web 重新打开网页。');
    }, 12000);
    return () => clearTimeout(timer);
  }, [switching, state?.id, link]);

  useEffect(() => {
    if (prevLiveId.current && state?.id && prevLiveId.current !== state.id) {
      setDraftWorkspace(null);
    }
    prevLiveId.current = state?.id;
  }, [state?.id]);

  useEffect(() => {
    if (target?.id && target.id === state?.id) {
      setTarget(null);
      setPreview(null);
    }
  }, [target?.id, state?.id]);
  useEffect(() => {
    if (!mobile && modal?.kind === 'sidebar') setModal(null);
  }, [mobile, modal?.kind]);
  useEffect(() => { if (!state?.error) setDismissedPiError(''); }, [state?.error]);

  const title = isDraft
    ? '新对话'
    : (shownPreview?.title || (readOnly ? activeTarget?.title : state?.title) || 'Pi 会话');
  const cwd = isDraft
    ? draftWorkspace
    : (shownPreview?.cwd || (readOnly ? activeTarget?.cwd : state?.cwd) || '');

  useEffect(() => { document.title = `${title} · Deeppi`; }, [title]);

  function backToLive() {
    setDraftWorkspace(null);
    setTarget(null);
    setPreview(null);
    setPreviewError('');
    setNotice('');
    if (modal?.kind === 'sidebar') setModal(null);
  }
  function fillCommand(name: string) {
    if (readOnly) backToLive();
    const targetKey = readOnly ? (liveId ?? '') : draftKey;
    setDraft({ key: targetKey, text: `/${name} ` });
    setComposerFocus((value) => value + 1);
  }
  function startNewChat(targetCwd?: string) {
    if (switching) return;
    const defaultCwd = targetCwd
      || draftWorkspace
      || (catalog?.workspaces.some((workspace) => workspace.cwd === state?.cwd) ? state?.cwd : catalog?.workspaces[0]?.cwd)
      || state?.cwd;
    if (!defaultCwd) {
      setModal({ kind: 'addWorkspace' });
      setNotice('请先添加一个工作区目录。');
      return;
    }
    setTarget(null);
    setPreview(null);
    setPreviewError('');
    setNotice('');
    setDraftWorkspace(defaultCwd);
    if (modal?.kind === 'sidebar') setModal(null);
  }
  function selectSession(session: PiSessionSummary) {
    if (switching) return;
    setDraftWorkspace(null);
    if (session.id === liveId) { backToLive(); return; }
    if (session.id !== target?.id) {
      setTarget(session);
      setPreview(null);
      setPreviewError('');
    }
    setNotice('');
    if (modal?.kind === 'sidebar') setModal(null);
  }
  async function enterSession() {
    if (!activeTarget || !shownPreview || !writable || busyAction.current) return;
    busyAction.current = true;
    setSwitching(activeTarget.id);
    setNotice('');
    try { await piApi.switch(activeTarget.id); }
    catch (cause) { setSwitching(''); setNotice(errorText(cause)); }
    finally { busyAction.current = false; }
  }
  async function send(delivery: Delivery) {
    if (!canSend || !state || busyAction.current) return;
    const payload = promptPayload(currentDraft.text, isDraft ? 'idle' : state.status, delivery, '', draftWorkspace ?? undefined);
    if (!payload) return;
    busyAction.current = true;
    setPending('prompt');
    setNotice('');
    setFeedback('');
    try {
      const result = await piApi.prompt(payload);
      setDraft(value => value.key === currentDraft.key && value.text === currentDraft.text ? { ...value, text: '' } : value);
      if (result.newChat) {
        startNewChat(result.cwd || state.cwd);
        setFeedback('已准备新对话，发送首条消息后才会保存。');
        return;
      }
      const panel = result.panel;
      if (panel === 'context' || panel === 'help' || panel === 'plugins') setModal({ kind: panel });
      else if (panel === 'manager') setModal({ kind: 'manager', tab: 'all' });
      else if (panel === 'archive') setModal({ kind: 'manager', tab: 'archived' });
      else if (panel === 'sessions') {
        if (mobile) setModal({ kind: 'sidebar' });
        else setSidebarOpen(true);
      } else if (panel) setModal({ kind: 'settings', section: panel });
      else if (draftWorkspace !== null) {
        setDraftWorkspace(null);
        refreshCatalog();
      }
      if (result.notice) setFeedback(result.notice);
      if (result.copy !== undefined) {
        try { await navigator.clipboard.writeText(result.copy); setFeedback('已复制最后一条回复。'); }
        catch { setNotice('浏览器没有允许访问剪贴板，请手动复制正文。'); }
      }
    } catch (cause) { setNotice(errorText(cause)); }
    finally { busyAction.current = false; setPending(null); }
  }
  async function stop() {
    if (!canStop || busyAction.current) return;
    busyAction.current = true;
    setPending('stop');
    setNotice('');
    try { await piApi.stop(); }
    catch (cause) { setNotice(errorText(cause)); }
    finally { busyAction.current = false; setPending(null); }
  }

  async function addWorkspace(path: string, name?: string) {
    setNotice('');
    setFeedback('');
    setPending('manage');
    try {
      const result = await piApi.workspaces({ action: 'add', path, name });
      refreshCatalog();
      const label = result.workspace?.name || workspaceNameFor(catalog, path);
      if (result.restoredCount && result.restoredCount > 0) {
        setFeedback(`已恢复工作区「${label}」，${result.restoredCount} 个对话已自动取消归档并归回。`);
      } else if (result.added) {
        setFeedback(`已添加工作区「${label}」。`);
      } else {
        setFeedback(`工作区「${label}」已存在并已更新。`);
      }
    } catch (cause) {
      setNotice(errorText(cause));
      throw cause;
    } finally { setPending(null); }
  }
  async function renameWorkspace(path: string, name: string) {
    setNotice('');
    setPending('manage');
    try {
      await piApi.workspaces({ action: 'rename', path, name });
      refreshCatalog();
      setFeedback(`工作区已重命名为「${name}」。`);
    } catch (cause) {
      setNotice(errorText(cause));
      throw cause;
    } finally { setPending(null); }
  }
  async function removeWorkspace(path: string) {
    setNotice('');
    setFeedback('');
    setPending('manage');
    try {
      const result = await piApi.workspaces({ action: 'remove', path });
      if (draftWorkspace === path || draftWorkspace === result.cwd) setDraftWorkspace(null);
      refreshCatalog();
      const count = result.archivedCount ?? 0;
      setFeedback(count > 0 ? `已移除工作区，旗下 ${count} 个对话已自动归档至「未分组」。` : '已移除工作区。');
    } catch (cause) {
      setNotice(errorText(cause));
      throw cause;
    } finally { setPending(null); }
  }
  async function archiveSession(id: string) {
    setNotice('');
    setPending('manage');
    try {
      await piApi.sessions({ action: 'archive', id });
      refreshCatalog();
      setFeedback('对话已归档。');
    } catch (cause) {
      setNotice(errorText(cause));
      throw cause;
    } finally { setPending(null); }
  }
  async function unarchiveSession(id: string) {
    setNotice('');
    setPending('manage');
    try {
      await piApi.sessions({ action: 'unarchive', id });
      refreshCatalog();
      setFeedback('已取消对话归档。');
    } catch (cause) {
      setNotice(errorText(cause));
      throw cause;
    } finally { setPending(null); }
  }
  async function renameSession(id: string, nextTitle: string) {
    setNotice('');
    setPending('manage');
    try {
      await piApi.sessions({ action: 'rename', id, title: nextTitle });
      refreshCatalog();
      if (activeTarget?.id === id) setPreviewRefresh((value) => value + 1);
      setFeedback('已重命名对话。');
    } catch (cause) {
      setNotice(errorText(cause));
      throw cause;
    } finally { setPending(null); }
  }
  async function deleteSession(id: string) {
    setNotice('');
    setPending('manage');
    try {
      await piApi.sessions({ action: 'delete', id });
      if (activeTarget?.id === id) backToLive();
      refreshCatalog();
      setFeedback('对话已永久删除。');
    } catch (cause) {
      setNotice(errorText(cause));
      throw cause;
    } finally { setPending(null); }
  }

  const displayStatus = readOnly
    ? '只读历史'
    : isDraft
      ? (liveReady ? '未保存新对话' : localLinkLabels[link])
      : liveReady && state ? statusLabels[state.status] : link === 'open' ? 'Pi 未就绪' : localLinkLabels[link];
  const openSettings = (section: SettingsSection) => setModal({ kind: 'settings', section });
  const closeModal = () => setModal(null);
  const showCatalog = (inDialog: boolean) => <Catalog
    catalog={catalog} loading={catalogLoading} error={catalogError}
    currentCwd={state?.cwd} liveId={liveId} liveTitle={state?.title} liveMessageCount={state?.messages.length ?? 0}
    selectedId={selectedId} draftWorkspace={draftWorkspace} mobile={inDialog} busy={pending !== null || !!switching}
    onSelect={selectSession} onLive={backToLive} onNewChat={startNewChat}
    onAddWorkspace={() => setModal({ kind: 'addWorkspace' })}
    onRemoveWorkspace={removeWorkspace}
    onRestoreWorkspace={(path) => addWorkspace(path)}
    onArchiveSession={archiveSession}
    onUnarchiveSession={unarchiveSession}
    onOpenManager={(tab = 'all') => setModal({ kind: 'manager', tab })}
    onClose={inDialog ? closeModal : () => setSidebarOpen(false)}
    onRefresh={refreshCatalog}
  />;
  const piError = state?.error && state.error !== dismissedPiError && !readOnly && !isDraft ? state.error : '';
  const banner = notice || piError;
  const liveArchived = !readOnly && !isDraft && state?.archived && state.messages.length > 0;

  return <div className={styles.app}>
    <a className={styles.skip} href="#pi-conversation">跳到对话</a>
    {!mobile && sidebarOpen && showCatalog(false)}
    <main className={styles.main} id="pi-conversation" tabIndex={-1}>
      <header className={styles.header}>
        {(mobile || !sidebarOpen) && <IconButton size="xl" icon={mobile ? <IconMenuOutline20 /> : <IconPanelLeftOutline16 />} label="显示工作区侧栏"
          onClick={() => mobile ? setModal({ kind: 'sidebar' }) : setSidebarOpen(true)} />}
        <div className={styles.identity}>
          <div className={styles.identityTitleRow}>
            <h1 title={title}>{title}</h1>
            {isUnsavedView && <span className={styles.pill} data-tone="accent">未保存</span>}
            {!isDraft && (readOnly ? activeTarget?.archived : state?.archived) && <span className={styles.pill} data-tone="warn">已归档</span>}
            {!isDraft && (readOnly ? activeTarget?.ungrouped : state?.ungrouped) && <span className={styles.pill}>未分组</span>}
          </div>
          {cwd && <span title={cwd} className={styles.path}><FolderMark />{workspaceNameFor(catalog, cwd)}</span>}
        </div>
        <div className={styles.headerTools}>
          <span className={styles.status} data-active={!readOnly && !isDraft && state?.status !== 'idle' && liveReady ? '' : undefined} role="status"><span aria-hidden="true" />{displayStatus}</span>
          {!readOnly && state && <>
            <button type="button" className={styles.modelButton} title={state.model?.id || '选择模型'} onClick={() => openSettings('model')}>{state.model?.name || '选择模型'}</button>
            <IconButton size="xl" label="新建对话" icon={<IconNewChatOutline20 />} disabled={pending !== null || !!switching} onClick={() => startNewChat()} />
            <IconButton size="xl" label="插件与指令管理" icon={<PluginMark />} onClick={() => setModal({ kind: 'plugins' })} />
            <IconButton size="xl" label="查看上下文" icon={<IconDataOutline16 />} onClick={() => setModal({ kind: 'context' })} />
            <IconButton size="xl" label="Pi 会话设置" icon={<IconSettingsOutline16 />} onClick={() => openSettings('model')} />
          </>}
        </div>
      </header>

      {readOnly && activeTarget && <div className={styles.previewBar}>
        <div>
          <strong>历史预览{activeTarget.archived ? ' · 已归档' : ''}{activeTarget.ungrouped ? ' · 未分组' : ''}</strong>
          <small>{shownPreview ? [workspaceNameFor(catalog, shownPreview.cwd), sessionDate(shownPreview.updatedAt)].filter(Boolean).join(' · ') : '不会切换 Pi 或发送消息'}</small>
        </div>
        <div className={styles.inlineActions}>
          {activeTarget.ungrouped && activeTarget.cwd && <button type="button" className={styles.secondary} disabled={pending !== null || !!switching}
            onClick={() => void addWorkspace(activeTarget.cwd).catch(() => {})}>
            {activeTarget.archiveReason === 'workspace-removed' ? '恢复工作区' : '加入工作区'}
          </button>}
          {activeTarget.archived
            ? <button type="button" className={styles.secondary} disabled={pending !== null || !!switching} onClick={() => void unarchiveSession(activeTarget.id).catch(() => {})}>取消归档</button>
            : <button type="button" className={styles.secondary} disabled={pending !== null || !!switching} onClick={() => void archiveSession(activeTarget.id).catch(() => {})}>归档</button>}
          <button type="button" className={styles.secondary} onClick={backToLive} disabled={!!switching}>返回当前</button>
          <button type="button" className={styles.primary} disabled={!writable || !!switching || !shownPreview || !!pending} onClick={() => void enterSession()}>{switching ? '正在打开…' : '在 Pi 中打开'}</button>
        </div>
      </div>}
      {readOnly && shownPreview && liveReady && !writable && <p className={styles.sessionHint}>等待当前 Pi 操作结束后再切换会话。</p>}

      {liveArchived && state && <div className={styles.previewBar}>
        <div>
          <strong>{state.archiveReason === 'workspace-removed' ? '所属工作区已移除，当前对话已自动归档至「未分组」' : '当前对话已归档'}</strong>
          <small>{state.cwd}</small>
        </div>
        <div className={styles.inlineActions}>
          {state.archiveReason === 'workspace-removed' && state.cwd && <button type="button" className={styles.primary} disabled={pending !== null}
            onClick={() => void addWorkspace(state.cwd).catch(() => {})}>恢复工作区</button>}
          <button type="button" className={styles.secondary} disabled={pending !== null} onClick={() => void unarchiveSession(state.id).catch(() => {})}>
            {state.archiveReason === 'workspace-removed' ? '仅取消归档' : '取消归档'}
          </button>
        </div>
      </div>}

      {state?.uiPrompt && <div className={`${styles.banner} ${styles.notice}`} role="status">
        <span>
          Pi 终端正在等待交互操作（{uiPromptLabels[state.uiPrompt.kind] ?? state.uiPrompt.kind}
          {state.uiPrompt.title ? `：${state.uiPrompt.title}` : ''}），请在 Pi 终端完成选择后自动继续。
        </span>
      </div>}

      {banner && <div className={`${styles.banner} ${styles.error}`} role="alert"><span>{banner}</span><IconButton icon={<IconCloseOutline16 />} label="关闭提示" size="m" onClick={() => { setNotice(''); if (piError) setDismissedPiError(piError); }} /></div>}
      {!banner && feedback && <div className={`${styles.banner} ${styles.notice}`} role="status"><span>{feedback}</span><IconButton icon={<IconCloseOutline16 />} label="关闭提示" size="m" onClick={() => setFeedback('')} /></div>}
      {state && (link === 'closed' || link === 'retrying' || link === 'needsLink') && <div className={`${styles.banner} ${styles.notice}`} role="status">
        <span>{link === 'closed' ? 'Pi 已关闭网页连接。可以先查看已有内容，或在终端重新运行 /pi web。' : link === 'needsLink' ? '启动链接已失效，请在 Pi 终端运行 /pi web，再打开新的完整链接。' : '实时连接中断，正在重连。'}{linkError && link === 'retrying' && ` ${linkError}`}</span>
        {link !== 'needsLink' && <button type="button" className={styles.secondary} onClick={reconnect}>重连</button>}
      </div>}

      <div className={styles.chat}>
        {readOnly
          ? shownPreview ? shownPreview.messages.length ? <Transcript key={`history-${shownPreview.id}`} messages={shownPreview.messages} /> : <Empty title="此会话没有消息"><p>这是只读预览。</p></Empty>
            : <Empty title={previewError ? '无法读取历史' : link === 'open' ? '正在读取历史…' : '等待 Pi 连接…'}>
              {previewError && <><p role="alert">{previewError}</p><button type="button" className={styles.secondary} onClick={() => setPreviewRefresh((value) => value + 1)}>重试</button></>}
            </Empty>
          : state ? (!isDraft && state.messages.length) ? <Transcript key={`live-${state.id}`} messages={state.messages} />
            : <Empty title={isDraft ? `在「${workspaceNameFor(catalog, draftWorkspace)}」开始新对话` : '开始 Pi 对话'}>
              <p>新建的空对话不会保存，发送首条消息后才会创建并保存到目标工作区。支持任意已加载插件的自适应 <code>/指令</code>。</p>
              <div className={styles.inlineActions}>
                {!state.model && <button type="button" className={styles.primary} onClick={() => openSettings('model')}>选择模型</button>}
                <button type="button" className={styles.secondary} onClick={() => setModal({ kind: 'manager', tab: 'all' })}>全局管理</button>
                <button type="button" className={styles.secondary} onClick={() => setModal({ kind: 'plugins' })}>插件管理</button>
                <button type="button" className={styles.secondary} onClick={() => setModal({ kind: 'addWorkspace' })}>添加工作区</button>
                {isDraft && state.messages.length > 0 && <button type="button" className={styles.secondary} onClick={backToLive}>返回当前对话</button>}
              </div>
            </Empty>
          : link === 'needsLink' ? <Empty title="连接你的 Pi"><p>在 Pi 终端运行 <code>/pi web</code>（或 <code>/web</code>），然后打开它打印的完整链接。当前目录会自动加入工作区，此页不会保存模型密钥。</p></Empty>
            : <Empty title={link === 'retrying' ? '暂时无法连接 Pi' : '正在连接 Pi…'}>
              {linkError && <p role="status">{linkError}</p>}{link === 'retrying' && <button type="button" className={styles.secondary} onClick={reconnect}>重试</button>}
            </Empty>}
      </div>

      {!readOnly && state && <PiComposer key={draftKey} text={currentDraft.text} setText={text => setDraft({ key: draftKey, text })}
        skills={state.skills} commands={state.commands ?? []} status={isDraft ? 'idle' : state.status}
        canSend={canSend} canStop={canStop} pending={pending === 'prompt'} focusNonce={composerFocus}
        onSend={delivery => void send(delivery)} onStop={() => void stop()}
        disabledReason={
          !liveReady ? '网页重新连接后可以发送。'
            : draftNeedsSwitch && state.status !== 'idle' && !slashDraft ? '请等待当前 Pi 回复结束后，再在目标工作区发起新对话。'
              : state.status === 'stopping' || state.status === 'compacting' ? 'Pi 正在处理当前操作，完成后可发送。'
                : !state.model && !slashDraft ? '选择模型后可聊天，仍可使用 / 指令。'
                  : undefined
        } />}
    </main>
    {mobile && modal?.kind === 'sidebar' && <Overlay title="Pi 工作区与全局对话" side="left" onClose={closeModal}>{showCatalog(true)}</Overlay>}
    {state && modal?.kind === 'addWorkspace' && <WorkspaceAddModal initialPath={draftWorkspace || state.cwd} pending={pending !== null} onAdd={addWorkspace} onClose={closeModal} />}
    {state && modal?.kind === 'plugins' && <PluginManager
      cwd={draftWorkspace || state.cwd}
      commands={state.commands ?? []}
      pluginsVersion={pluginsVersion}
      writable={writable && !pending}
      onUseCommand={fillCommand}
      onNotice={setFeedback}
      onClose={closeModal}
    />}
    {state && modal?.kind === 'manager' && <GlobalManager
      catalog={catalog} initialTab={modal.tab} liveId={liveId} currentCwd={state.cwd}
      writable={writable && !pending} busy={pending !== null || !!switching}
      onClose={closeModal} onSelectSession={selectSession}
      onOpenAddWorkspace={() => setModal({ kind: 'addWorkspace' })}
      onNewChat={(targetCwd) => startNewChat(targetCwd)}
      onRenameWorkspace={renameWorkspace} onRemoveWorkspace={removeWorkspace}
      onRestoreWorkspace={(path) => addWorkspace(path)}
      onArchiveSession={archiveSession} onUnarchiveSession={unarchiveSession}
      onRenameSession={renameSession} onDeleteSession={deleteSession}
    />}
    {state && !readOnly && modal?.kind === 'settings' && <PiSettings key={`${state.id}:${modal.section}`} state={state} section={modal.section} writable={writable && !pending} connected={liveReady} theme={theme} setTheme={setTheme} onClose={closeModal} />}
    {state && !readOnly && modal?.kind === 'context' && <ContextPanel key={state.id} state={state} writable={writable && !pending} onClose={closeModal} />}
    {state && !readOnly && modal?.kind === 'help' && <CommandsPanel commands={state.commands ?? []} onUse={fillCommand} onClose={closeModal} />}
  </div>;
}

const root = document.getElementById('root');
if (!root) throw new Error('Pi 网页缺少挂载节点。');
createRoot(root).render(<App />);
