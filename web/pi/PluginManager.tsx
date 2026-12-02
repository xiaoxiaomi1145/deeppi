import { useEffect, useState } from 'react';
import { errorText } from '../api';
import { Overlay, Panel } from '../Overlay';
import { DirectoryBrowser } from '../WorkspaceDrawer';
import { IconButton } from '../upstream/IconButton';
import { IconRefreshOutline16, IconSearchOutline16, IconTrashOutline16 } from '../upstream/icons';
import type { PiCommand, PiExtensionInfo, PiPluginsSnapshot, PluginAction } from './model';
import { piApi } from './transport';
import styles from './Pi.module.css';

export function PluginMark() {
  return <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true">
    <path d="M6.2 2.5a1.5 1.5 0 0 1 3 0v.8h2.3a1.2 1.2 0 0 1 1.2 1.2v2.3h.8a1.5 1.5 0 0 1 0 3h-.8v2.7a1.2 1.2 0 0 1-1.2 1.2H8.8v-.8a1.5 1.5 0 0 0-3 0v.8H3.5a1.2 1.2 0 0 1-1.2-1.2V9.8h.8a1.5 1.5 0 0 0 0-3h-.8V4.5a1.2 1.2 0 0 1 1.2-1.2h2.7v-.8Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
  </svg>;
}

const originLabels: Record<string, string> = {
  package: '包插件',
  auto: '自动发现',
  local: '本地配置',
  builtin: '内置',
  cli: 'CLI 临时加载',
};

const kindLabels = { npm: 'npm', git: 'git', local: '本地目录' } as const;

interface Props {
  cwd: string;
  commands: readonly PiCommand[];
  pluginsVersion: number;
  writable: boolean;
  onUseCommand: (name: string) => void;
  onNotice: (text: string) => void;
  onClose: () => void;
}

export function PluginManager({ cwd, commands, pluginsVersion, writable, onUseCommand, onNotice, onClose }: Props) {
  const [data, setData] = useState<PiPluginsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');

  const [adding, setAdding] = useState(false);
  const [addMode, setAddMode] = useState<'package' | 'path'>('package');
  const [sourceInput, setSourceInput] = useState('');
  const [scope, setScope] = useState<'user' | 'project'>('user');
  const [trustedConfirm, setTrustedConfirm] = useState(false);
  const [browsingDir, setBrowsingDir] = useState(false);

  const [confirmRemovePkg, setConfirmRemovePkg] = useState<string | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    setLoading(true);
    void piApi.plugins(abort.signal).then((snapshot) => {
      if (!abort.signal.aborted) {
        setData(snapshot);
        setLoading(false);
      }
    }, (cause) => {
      if (!abort.signal.aborted) {
        setError(errorText(cause));
        setLoading(false);
      }
    });
    return () => abort.abort();
  }, [pluginsVersion, refreshTick]);

  const reloadList = () => setRefreshTick((value) => value + 1);

  async function runAction(action: PluginAction) {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      const result = await piApi.managePlugins(action);
      if (result.notice) {
        setNotice(result.notice);
        onNotice(result.notice);
      }
      reloadList();
      return true;
    } catch (cause) {
      setError(errorText(cause));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const effectiveScope: 'user' | 'project' = scope === 'project' && data?.projectTrusted ? 'project' : 'user';

  async function submitInstall() {
    const clean = sourceInput.trim();
    if (!clean || !trustedConfirm || busy) return;
    const ok = addMode === 'package'
      ? await runAction({ action: 'install', source: clean, scope: effectiveScope, confirmed: true, reload: writable })
      : await runAction({ action: 'add-path', path: clean, scope: effectiveScope, confirmed: true, reload: writable });
    if (ok) {
      setSourceInput('');
      setTrustedConfirm(false);
      setBrowsingDir(false);
      setAdding(false);
    }
  }

  const extensionCommands = commands.filter((command) => command.kind === 'extension');
  const normalized = query.trim().toLocaleLowerCase();
  const packages = data?.packages ?? [];
  const extensions = (data?.extensions ?? []).filter((ext) => !normalized
    || `${ext.name} ${ext.path} ${ext.source} ${ext.commands.map(c => c.name).join(' ')}`.toLocaleLowerCase().includes(normalized));
  const extensionPaths = data?.extensionPaths ?? [];
  const enabledExtCount = (data?.extensions ?? []).filter((ext) => ext.enabled).length;
  const totalExtCount = (data?.extensions ?? []).length;
  const hasRemotePackages = packages.some((pkg) => pkg.canUpdate);

  function extensionOriginText(ext: PiExtensionInfo) {
    if (ext.origin === 'package') return originLabels.package;
    return originLabels[ext.source] ?? ext.source;
  }

  return <Overlay title="内置插件与指令管理" side="right" onClose={onClose}>
    <Panel title="内置插件与指令管理" onClose={onClose}>
      <div className={styles.settingsStack}>
        <div className={styles.managerStats} role="group" aria-label="插件概览">
          <div className={styles.statCard}><strong>{packages.length}</strong><span>已安装包</span></div>
          <div className={styles.statCard}><strong>{enabledExtCount}/{totalExtCount}</strong><span>已启用扩展</span></div>
          <div className={styles.statCard}><strong>{extensionCommands.length}</strong><span>插件指令</span></div>
          <button type="button" className={styles.statCard} disabled={busy || !writable || !data?.canReload}
            data-active={data?.pendingReload ? '' : undefined}
            title={data?.canReload ? '立即重载 Pi 扩展、插件包与 /指令' : '请在 Pi 终端运行 /pi web 后支持网页重载'}
            onClick={() => void runAction({ action: 'reload' })}>
            <strong>{busy ? '…' : '↻'}</strong><span>{data?.pendingReload ? '待重载' : '重载插件'}</span>
          </button>
        </div>

        {data?.pendingReload && <div className={styles.confirmBox}>
          <p>插件配置已更新，需要重载 Pi 才能加载最新插件与自适应 <code>/指令</code>。</p>
          <div className={styles.inlineActions}>
            <button type="button" className={styles.primary} disabled={busy || !writable || !data.canReload}
              onClick={() => void runAction({ action: 'reload' })}>
              {busy ? '正在重载…' : '立即重载生效'}
            </button>
          </div>
        </div>}

        {error && <p className={styles.error} role="alert">{error}</p>}
        {!error && notice && <p className={styles.notice} role="status">{notice}</p>}

        <section className={styles.settingsSection}>
          <div className={styles.sectionHeading}>
            <h3>安装与配置</h3>
            <div className={styles.inlineActions}>
              {hasRemotePackages && <button type="button" className={styles.secondary} disabled={busy}
                onClick={() => void runAction({ action: 'update', reload: writable })}>更新全部</button>}
              <button type="button" className={styles.primary} disabled={busy}
                onClick={() => { setAdding((open) => !open); setError(''); }}>
                {adding ? '收起安装' : '+ 安装插件'}
              </button>
              <IconButton label="刷新插件列表" size="m" icon={<IconRefreshOutline16 />} disabled={loading || busy} onClick={reloadList} />
            </div>
          </div>

          {adding && <div className={styles.resourceForm}>
            <div className={styles.settingsNav} role="tablist" aria-label="安装类型">
              <button type="button" role="tab" aria-selected={addMode === 'package'} aria-pressed={addMode === 'package'} onClick={() => setAddMode('package')}>Pi 插件包（npm / git / 目录）</button>
              <button type="button" role="tab" aria-selected={addMode === 'path'} aria-pressed={addMode === 'path'} onClick={() => setAddMode('path')}>本地扩展文件</button>
            </div>
            <fieldset disabled={busy}>
              <label className={styles.field}>
                <span>{addMode === 'package' ? '插件包来源' : '本地扩展路径（.ts / .js / 目录）'}</span>
                <input
                  value={sourceInput}
                  onChange={(event) => setSourceInput(event.target.value)}
                  maxLength={addMode === 'package' ? 512 : 4096}
                  placeholder={addMode === 'package' ? '例如：npm:pi-xxx、git:github.com/user/repo 或 /path/to/plugin' : '例如：/path/to/my-extension.ts'}
                  spellCheck={false}
                  data-initial-focus=""
                />
              </label>

              <div className={styles.inlineActions}>
                <button type="button" className={styles.miniButton} onClick={() => setBrowsingDir((open) => !open)}>
                  {browsingDir ? '收起本地目录浏览' : '浏览本地目录…'}
                </button>
                <label className={styles.scopeToggle}>
                  <span>安装范围：</span>
                  <select className={styles.filterSelect} value={effectiveScope} onChange={(event) => setScope(event.target.value as 'user' | 'project')}>
                    <option value="user">全局（所有工作区）</option>
                    <option value="project" disabled={!data?.projectTrusted}>
                      当前项目{data?.projectTrusted ? '' : '（需先在终端 /trust）'}
                    </option>
                  </select>
                </label>
              </div>

              {browsingDir && <DirectoryBrowser
                initialPath={cwd}
                pickLabel="填入该目录路径"
                disabled={busy}
                listDirectories={piApi.directories}
                onPick={(picked) => { setSourceInput(picked); setBrowsingDir(false); }}
              />}

              <label className={styles.checkRow}>
                <input type="checkbox" checked={trustedConfirm} onChange={(event) => setTrustedConfirm(event.target.checked)} />
                <span>
                  <strong>确认信任此插件来源</strong>
                  <small>Pi 插件扩展以当前用户本机权限运行，不是沙箱。安装并重载后，其注册的 <code>/指令</code> 会自动接入网页端。</small>
                </span>
              </label>

              <div className={styles.inlineActions}>
                <button type="button" className={styles.secondary} onClick={() => { setAdding(false); setBrowsingDir(false); }}>取消</button>
                <button type="button" className={styles.primary} disabled={!sourceInput.trim() || !trustedConfirm}
                  onClick={() => void submitInstall()}>
                  {busy ? '正在安装…' : addMode === 'package' ? '安装并重载' : '添加并重载'}
                </button>
              </div>
            </fieldset>
          </div>}
        </section>

        <section className={styles.settingsSection}>
          <div className={styles.sectionHeading}>
            <h3>已安装插件包（{packages.length}）</h3>
          </div>
          {loading && !data && <p className={styles.note}>正在读取 Pi 插件列表…</p>}
          {!loading && !packages.length && <p className={styles.note}>尚未在 Pi 配置中安装外部插件包。点击上方「+ 安装插件」即可添加。</p>}
          {packages.length > 0 && <ul className={styles.managerList} aria-label="已安装 Pi 插件包">
            {packages.map((pkg) => {
              const key = `${pkg.scope}:${pkg.source}`;
              const confirming = confirmRemovePkg === key;
              return <li key={key} className={styles.managerItem}>
                <div className={styles.managerItemTop}>
                  <div className={styles.managerMeta}>
                    <div className={styles.managerTitleRow}>
                      <PluginMark />
                      <strong title={pkg.source}>{pkg.source}</strong>
                      <span className={styles.pill}>{kindLabels[pkg.kind]}</span>
                      <span className={styles.pill}>{pkg.scope === 'project' ? '项目' : '全局'}</span>
                      {pkg.isSelf && <span className={styles.pill} data-tone="accent">当前 Web 插件</span>}
                    </div>
                    <small title={pkg.installedPath || pkg.source}>
                      {pkg.extensionCount > 0 ? `扩展 ${pkg.enabledCount}/${pkg.extensionCount} 已启用` : '无扩展入口'}
                      {pkg.installedPath && pkg.installedPath !== pkg.source ? ` · ${pkg.installedPath}` : ''}
                    </small>
                  </div>
                  <div className={styles.managerRowActions}>
                    {pkg.canUpdate && <button type="button" className={styles.miniButton} disabled={busy}
                      onClick={() => void runAction({ action: 'update', source: pkg.source, reload: writable })}>更新</button>}
                    {pkg.canRemove && <IconButton label={`卸载插件 ${pkg.source}`} size="m" icon={<IconTrashOutline16 />} disabled={busy}
                      onClick={() => setConfirmRemovePkg(confirming ? null : key)} />}
                  </div>
                </div>
                {pkg.commands.length > 0 && <div className={styles.commandChipRow}>
                  {pkg.commands.map((cmd) => <button key={cmd.name} type="button" className={styles.commandChip}
                    title={cmd.description || `填入 /${cmd.name}`}
                    onClick={() => { onUseCommand(cmd.name); onClose(); }}>
                    <code>/{cmd.name}</code>
                  </button>)}
                </div>}
                {confirming && <div className={styles.confirmBox}>
                  <p>确定卸载插件包 <strong>{pkg.source}</strong>？{pkg.kind === 'local' ? '仅从 Pi 配置移除引用，不会删除本地目录文件。' : '将从 Pi 插件目录卸载该包并重载。'}</p>
                  <div className={styles.inlineActions}>
                    <button type="button" className={styles.secondary} disabled={busy} onClick={() => setConfirmRemovePkg(null)}>取消</button>
                    <button type="button" className={`${styles.secondary} ${styles.danger}`} disabled={busy}
                      onClick={() => void runAction({ action: 'remove', source: pkg.source, scope: pkg.scope, reload: writable }).then((ok) => { if (ok) setConfirmRemovePkg(null); })}>
                      确认卸载
                    </button>
                  </div>
                </div>}
              </li>;
            })}
          </ul>}
        </section>

        <section className={styles.settingsSection}>
          <div className={styles.sectionHeading}>
            <h3>扩展模块（{extensions.length}）</h3>
          </div>
          <label className={styles.catalogSearch}>
            <span aria-hidden="true" className="icon"><IconSearchOutline16 /></span>
            <span className="srOnly">搜索扩展或指令</span>
            <input type="search" placeholder="搜索扩展名、路径或 /指令…" value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
          {!extensions.length && <p className={styles.note}>{normalized ? '没有匹配的扩展模块。' : '未发现扩展模块。'}</p>}
          {extensions.length > 0 && <ul className={styles.managerList} aria-label="扩展模块列表">
            {extensions.map((ext) => <li key={ext.id} className={styles.managerItem}>
              <div className={styles.managerItemTop}>
                <div className={styles.managerMeta}>
                  <div className={styles.managerTitleRow}>
                    <strong title={ext.name}>{ext.name}</strong>
                    <span className={styles.pill}>{extensionOriginText(ext)}</span>
                    <span className={styles.pill}>{ext.scope === 'project' ? '项目' : ext.scope === 'temporary' ? '当前会话' : '全局'}</span>
                    {ext.isSelf && <span className={styles.pill} data-tone="accent">当前 Web</span>}
                  </div>
                  <small title={ext.path}>{ext.path}</small>
                </div>
                <label className={styles.switchToggle} title={ext.isSelf ? '正在提供 Web 服务，不可停用' : ext.canToggle ? (ext.enabled ? '点击停用' : '点击启用') : '只读扩展'}>
                  <input
                    type="checkbox"
                    checked={ext.enabled}
                    disabled={busy || !ext.canToggle}
                    onChange={(event) => {
                      if (ext.scope === 'temporary') return;
                      void runAction({
                        action: 'toggle',
                        path: ext.path,
                        scope: ext.scope,
                        origin: ext.origin,
                        source: ext.source,
                        enabled: event.target.checked,
                        reload: writable,
                      });
                    }}
                  />
                  <span>{ext.enabled ? '已启用' : '已停用'}</span>
                </label>
              </div>
              {ext.commands.length > 0 && <div className={styles.commandChipRow}>
                {ext.commands.map((cmd) => <button key={cmd.name} type="button" className={styles.commandChip}
                  title={cmd.description || `填入 /${cmd.name}`}
                  onClick={() => { onUseCommand(cmd.name); onClose(); }}>
                  <code>/{cmd.name}</code>
                  {cmd.description && <span>{cmd.description}</span>}
                </button>)}
              </div>}
            </li>)}
          </ul>}
        </section>

        {extensionPaths.length > 0 && <section className={styles.settingsSection}>
          <div className={styles.sectionHeading}><h3>显式配置的本地扩展路径</h3></div>
          <ul className={styles.managerList} aria-label="显式本地扩展路径">
            {extensionPaths.map((entry) => <li key={`${entry.scope}:${entry.path}`} className={styles.managerItem}>
              <div className={styles.managerItemTop}>
                <div className={styles.managerMeta}>
                  <div className={styles.managerTitleRow}>
                    <strong title={entry.path}>{entry.path}</strong>
                    <span className={styles.pill}>{entry.scope === 'project' ? '项目' : '全局'}</span>
                  </div>
                </div>
                {entry.canRemove && <IconButton label={`移除扩展路径 ${entry.path}`} size="m" icon={<IconTrashOutline16 />} disabled={busy}
                  onClick={() => void runAction({ action: 'remove-path', path: entry.path, scope: entry.scope, reload: writable })} />}
              </div>
            </li>)}
          </ul>
        </section>}

        <section className={styles.settingsSection}>
          <div className={styles.sectionHeading}>
            <h3>自适应插件 /指令（{extensionCommands.length}）</h3>
          </div>
          <p className={styles.note}>其他 Pi 插件通过 <code>pi.registerCommand</code> 注册的指令会自动同步到此处与输入框 <code>/</code> 补全，点击即可使用。</p>
          {!extensionCommands.length && <p className={styles.note}>当前还没有第三方插件注册的 <code>/指令</code>。安装并启用其他 Pi 插件后会自动出现。</p>}
          {extensionCommands.length > 0 && <ul className={styles.managerList} aria-label="已发现的插件指令">
            {extensionCommands.map((command) => <li key={command.name} className={styles.managerItem}>
              <div className={styles.managerItemTop}>
                <div className={styles.managerMeta}>
                  <div className={styles.managerTitleRow}>
                    <code>/{command.name}</code>
                    {command.plugin && <span className={styles.pill} data-tone="accent">{command.plugin}</span>}
                  </div>
                  {command.description && <small>{command.description}</small>}
                </div>
                <button type="button" className={styles.miniButton} onClick={() => { onUseCommand(command.name); onClose(); }}>使用</button>
              </div>
            </li>)}
          </ul>}
        </section>
      </div>
    </Panel>
  </Overlay>;
}
