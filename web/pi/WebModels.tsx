import { useState } from 'react';
import type { FormEvent } from 'react';
import { errorText } from '../api';
import { modelKey, type ModelProtocol, type PiState, type WebModel, type WebModelAction, type WebModelConfig } from './model';
import { piApi } from './transport';
import styles from './Pi.module.css';

const protocols: Record<ModelProtocol, string> = {
  'openai-completions': 'OpenAI 兼容 · Chat Completions',
  'openai-responses': 'OpenAI · Responses',
  'anthropic-messages': 'Anthropic · Messages',
  'google-generative-ai': 'Gemini Developer · GenerateContent',
  'mistral-conversations': 'Mistral · Chat Completions',
  'azure-openai-responses': 'Azure OpenAI · Responses',
};
const urls: Record<string, string> = {
  'openai-completions': 'https://api.openai.com/v1',
  'openai-responses': 'https://api.openai.com/v1',
  'anthropic-messages': 'https://api.anthropic.com',
  'google-generative-ai': 'https://generativelanguage.googleapis.com/v1beta',
  'mistral-conversations': 'https://api.mistral.ai',
  'azure-openai-responses': 'https://YOUR-RESOURCE.openai.azure.com/openai/v1',
};
const defaultConfig: WebModelConfig = {
  provider: '',
  protocol: 'openai-completions',
  modelId: '',
  name: '',
  baseUrl: '',
  contextWindow: 128_000,
  maxOutputTokens: 16_384,
  reasoning: false,
};

function keyBadge(model: WebModel): string {
  if (model.keyKind === 'env' && model.keyRef) return model.keyRef;
  if (model.keyKind === 'command') return '命令凭据';
  if (model.hasKey) return '已存密钥';
  return '无密钥';
}

export function WebModels({ state, writable }: { state: PiState; writable: boolean }) {
  const [editor, setEditor] = useState<WebModelConfig | null>(null);
  const [editing, setEditing] = useState<WebModel | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [use, setUse] = useState(true);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<{ message: string; error?: true } | null>(null);
  const [remove, setRemove] = useState<string | null>(null);
  const registry = state.webModels;
  if (!registry) return null;
  const locked = !writable || pending;
  const formLocked = locked || !!registry.error;

  function open(model: WebModel | null) {
    setEditing(model);
    setEditor(model ? {
      provider: model.provider,
      protocol: model.protocol || 'openai-completions',
      modelId: model.modelId,
      name: model.name,
      baseUrl: model.baseUrl,
      contextWindow: model.contextWindow,
      maxOutputTokens: model.maxOutputTokens,
      reasoning: model.reasoning,
    } : defaultConfig);
    setApiKey('');
    setUse(model === null);
    setResult(null);
    setRemove(null);
  }
  function field<K extends keyof WebModelConfig>(key: K, value: WebModelConfig[K]) {
    setEditor(previous => previous && ({ ...previous, [key]: value }));
  }
  function close() { setEditor(null); setEditing(null); setApiKey(''); }
  async function update(action: WebModelAction) {
    if (action.action !== 'reload' && formLocked) return;
    if (action.action === 'reload' && locked) return;
    setPending(true);
    setResult(null);
    try {
      const response = await piApi.models(action);
      setResult({
        message: response.notice ?? (action.action === 'remove'
          ? '已从 Pi models.json 移除配置。'
          : action.action === 'reload'
            ? '已重载 Pi models.json。'
            : '已保存到 Pi 原生 models.json 并刷新模型目录。'),
      });
      if (action.action !== 'reload') {
        close();
        setRemove(null);
      }
    } catch (cause) { setResult({ error: true, message: errorText(cause) }); }
    finally { setPending(false); }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor) return;
    const provider = editor.provider.trim();
    const modelId = editor.modelId.trim();
    const effectiveUrl = editor.baseUrl.trim() || urls[editor.protocol] || '';
    void update({
      ...editor,
      provider,
      modelId,
      name: editor.name.trim() || modelId,
      baseUrl: effectiveUrl,
      action: 'save',
      editing: !!editing,
      ...(editing ? { previousModelId: editing.modelId } : {}),
      use,
      ...(apiKey.trim() && { apiKey: apiKey.trim() }),
    });
  }
  const effectiveEditorUrl = editor ? (editor.baseUrl.trim() || urls[editor.protocol] || '').replace(/\/+$/u, '') : '';
  const retainsKey = Boolean(
    editing && editing.hasKey && editor
    && editor.protocol === editing.protocol
    && effectiveEditorUrl === editing.baseUrl.replace(/\/+$/u, ''),
  );
  const customProtocol = editing?.protocol && !(editing.protocol in protocols) ? editing.protocol : null;

  return <section className={styles.settingsSection} aria-label="Pi 原生自定义模型配置">
    <div className={styles.sectionHeading}>
      <div>
        <h3>Pi 自定义模型（models.json）</h3>
        <p className={styles.note}>
          直接读写 Pi 原生模型配置{registry.path ? <> <code>{registry.path}</code></> : ''}，与终端 <code>/pi model</code> / <code>/models</code> 双向同步。
        </p>
      </div>
      <div className={styles.inlineActions}>
        <button className={styles.secondary} type="button" disabled={locked} onClick={() => void update({ action: 'reload' })}>
          重载
        </button>
        {!editor && <button className={styles.secondary} type="button" disabled={formLocked} onClick={() => open(null)}>添加模型</button>}
      </div>
    </div>
    {registry.error && <p className={styles.error} role="alert">{registry.error}</p>}
    {registry.models.map(model => {
      const entryKey = modelKey(model);
      const selected = modelKey(state.model) === entryKey;
      return <div className={styles.modelEntry} key={entryKey}>
        <div>
          <strong>{model.name}</strong>
          <small>{model.provider} / {model.modelId} · {keyBadge(model)}{selected ? ' · 使用中' : ''}</small>
        </div>
        {remove === entryKey ? <div className={styles.inlineActions}>
          <button type="button" className={styles.secondary} onClick={() => setRemove(null)}>取消</button>
          <button type="button" className={`${styles.secondary} ${styles.danger}`} disabled={formLocked || selected}
            onClick={() => void update({ action: 'remove', provider: model.provider, modelId: model.modelId })}>确认移除</button>
        </div> : <div className={styles.inlineActions}>
          <button type="button" className={styles.secondary} disabled={formLocked} onClick={() => open(model)}>编辑</button>
          <button type="button" className={styles.secondary} disabled={formLocked || selected}
            title={selected ? '先切换当前模型再移除' : undefined} onClick={() => { setRemove(entryKey); close(); }}>移除</button>
        </div>}
      </div>;
    })}
    {editor && <form className={styles.settingsStack} onSubmit={event => void submit(event)}>
      <fieldset className={styles.modelFields} disabled={formLocked}>
        <legend>{editing ? `编辑模型（${editing.provider}/${editing.modelId}）` : '新增 Pi 自定义模型'}</legend>
        <label className={styles.field}>协议<select value={editor.protocol} onChange={event => field('protocol', event.target.value)}>
          {customProtocol && <option value={customProtocol}>{customProtocol}（自定义）</option>}
          {Object.entries(protocols).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label className={styles.field}>Base URL<input type="url" spellCheck={false} value={editor.baseUrl} placeholder={urls[editor.protocol] ?? 'https://api.example.com/v1'} onChange={event => field('baseUrl', event.target.value)} /></label>
        <label className={styles.field}>API Key<input type="password" autoComplete="new-password" spellCheck={false} value={apiKey} required={!retainsKey}
          placeholder={retainsKey ? `留空保留当前配置（${editing ? keyBadge(editing) : '已存密钥'}）` : '输入该端点的密钥（终端 /pi model 也支持 $ENV_VAR）'}
          onChange={event => setApiKey(event.target.value)} /></label>
        <label className={styles.field}>模型 ID<input required maxLength={256} spellCheck={false} value={editor.modelId} placeholder="例如 deepseek-chat 或上游模型 ID" onChange={event => field('modelId', event.target.value)} /></label>
        <div className={styles.settingsPair}>
          <label className={styles.field}>服务商标识（provider）<input required maxLength={64} pattern="[A-Za-z0-9][A-Za-z0-9._-]*" spellCheck={false} readOnly={!!editing} value={editor.provider} placeholder="my-gateway" onChange={event => field('provider', event.target.value)} /></label>
          <label className={styles.field}>显示名称<input maxLength={120} value={editor.name} placeholder="留空使用模型 ID" onChange={event => field('name', event.target.value)} /></label>
        </div>
        <div className={styles.settingsPair}>
          <label className={styles.field}>上下文窗口 (token)<input type="number" required min={4096} max={2_000_000} value={editor.contextWindow || ''} onChange={event => field('contextWindow', event.target.valueAsNumber)} /></label>
          <label className={styles.field}>最大输出 (token)<input type="number" required min={128} max={Math.min(editor.contextWindow - 1 || 200_000, 200_000)} value={editor.maxOutputTokens || ''} onChange={event => field('maxOutputTokens', event.target.valueAsNumber)} /></label>
        </div>
        <label className={styles.checkRow}><input type="checkbox" checked={editor.reasoning} onChange={event => field('reasoning', event.target.checked)} />模型支持思考强度</label>
        <label className={styles.checkRow}><input type="checkbox" checked={use} onChange={event => setUse(event.target.checked)} />保存后在当前 Pi 会话中使用</label>
        <div className={styles.inlineActions}><button type="button" className={styles.secondary} disabled={pending} onClick={close}>取消</button>
          <button type="submit" className={styles.primary}>{pending ? '正在保存…' : '保存到 models.json'}</button></div>
      </fieldset>
    </form>}
    {result && <p className={result.error ? styles.error : styles.notice} role={result.error ? 'alert' : 'status'}>{result.message}</p>}
  </section>;
}
