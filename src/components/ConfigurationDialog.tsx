import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ChevronLeft, Plus, Settings2, Trash2, X } from 'lucide-react';
import { api } from '../api';
import { createClientId } from '../browser-platform';
import type { AgentEngine, GatewayConnection, AgentSettings, EnvironmentField, ModelProfile, Project, SettingsView } from '../../shared/types';
import { gatewayConnections } from '../../shared/gateway-connection';
import { useDialogFocus } from './useDialogFocus';
import { FullAccessWarning } from './PermissionControls';

const ENV_KEYS = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL', 'API_TIMEOUT_MS', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY'];
const SECRET_KEYS = new Set(['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY']);
const GATEWAY_FIELDS = [['AGY_LLM_GATEWAY_URL', '网关地址'], ['AGY_LLM_GATEWAY_API_KEY', 'API Key'], ['AGY_LLM_GATEWAY_MODELS', '模型 ID']];
const CODEX_FIELDS = [['CODEX_MODEL', '模型 ID（留空跟随主机配置）'], ['OPENAI_BASE_URL', 'Responses 网关地址'], ['OPENAI_API_KEY', 'API Key']];
type EnvDraft = { id: string; key: string; value: string; mode: 'keep' | 'set' | 'unset'; saved?: boolean };
const envDrafts = (fields: EnvironmentField[]): EnvDraft[] => fields.map(field => ({ id: field.key, key: field.key, value: field.value || '', mode: field.unset ? 'unset' : 'keep', saved: true }));
const envChanges = (rows: EnvDraft[], original: EnvironmentField[]) => ({
  env: Object.fromEntries(rows.filter(row => row.mode !== 'keep').map(row => [row.key, row.mode === 'unset' ? null : row.value])),
  removeKeys: original.filter(field => !rows.some(row => row.key === field.key)).map(field => field.key),
});
const addressChanged = (rows: EnvDraft[], original: EnvironmentField[], key = 'ANTHROPIC_BASE_URL') => {
  const row = rows.find(item => item.key === key);
  const previous = original.find(field => field.key === key);
  return row ? row.mode === 'set' || (row.mode === 'unset' && !previous?.unset) : Boolean(previous);
};

function EnvironmentEditor({ rows, onChange }: { rows: EnvDraft[]; onChange: (rows: EnvDraft[]) => void }) {
  const update = (id: string, patch: Partial<EnvDraft>) => onChange(rows.map(row => row.id === id ? { ...row, ...patch } : row));
  return <fieldset className="environment-editor"><legend>环境变量</legend><p className="settings-note">保留：不改已有值。屏蔽：不传递继承值。移除行：不配置此变量。敏感值不会回显。</p>
    {rows.map((row, index) => <div className="environment-row" key={row.id}>
      <select aria-label={`变量 ${index + 1} 名称`} value={row.key} disabled={row.mode === 'keep'} onChange={event => update(row.id, { key: event.target.value, value: '', saved: false })}>{ENV_KEYS.map(key => <option key={key} value={key} disabled={rows.some(other => other.id !== row.id && other.key === key)}>{key}</option>)}</select>
      <select aria-label={`变量 ${index + 1} 操作`} value={row.mode} onChange={event => update(row.id, { mode: event.target.value as EnvDraft['mode'], value: '' })}><option value="keep" disabled={!row.saved}>保留已保存值</option><option value="set">设置新值</option><option value="unset">屏蔽继承值</option></select>
      <input aria-label={`变量 ${index + 1} 值`} type={SECRET_KEYS.has(row.key) ? 'password' : 'text'} autoComplete="new-password" disabled={row.mode !== 'set'} value={row.mode === 'set' || (row.mode === 'keep' && !SECRET_KEYS.has(row.key)) ? row.value : ''} placeholder={row.mode === 'keep' ? '已保存，不回显' : row.mode === 'unset' ? '不传递此变量' : '输入变量值'} onChange={event => update(row.id, { value: event.target.value })} />
      <button type="button" className="icon-button" aria-label={`移除变量 ${index + 1}`} onClick={() => onChange(rows.filter(item => item.id !== row.id))}><Trash2 size={15} /></button>
    </div>)}
    <button type="button" className="button secondary" disabled={rows.length >= ENV_KEYS.length} onClick={() => onChange([...rows, { id: createClientId(), key: ENV_KEYS.find(key => !rows.some(row => row.key === key))!, value: '', mode: 'set' }])}><Plus size={14} />添加变量</button>
  </fieldset>;
}

function DialogShell({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialogRef = useDialogFocus(onClose);
  return <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={title} className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}><section className="configuration-dialog"><header className="configuration-header"><h2><Settings2 size={18} />{title}</h2><button type="button" className="icon-button" aria-label="关闭设置" onClick={onClose}><X size={19} /></button></header>{children}</section></div>;
}

function StorageSettings() {
  const [storage, setStorage] = useState<Awaited<ReturnType<typeof api.storage>> | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { let active = true; api.storage().then(value => { if (active) setStorage(value); }).catch(cause => { if (active) setError(String(cause)); }); return () => { active = false; }; }, []);
  return <div className="storage-settings"><h3>本地文件，不使用数据库</h3><p className="settings-note">界面和手动编辑使用同一份 JSON 配置。保存后下一次请求生效；刷新页面可更新模型列表。无效配置会报错，不会自动切换服务。</p>{storage && <dl>{[['模型与默认设置', storage.configurationPath], ['项目与会话管理信息', storage.statePath], ['Claude 原生聊天记录', storage.transcriptDirectory], ['Antigravity 会话与原生上下文', storage.agentDirectory], ['日常问答工作目录', storage.dailyDirectory]].map(([label, directory]) => <div key={label}><dt>{label}</dt><dd><code>{directory}</code></dd></div>)}</dl>}<p className="settings-note">配置中的密钥以本地明文保存，文件权限为 0600。备份时请保护好这些文件。Claude 使用 CLI 原生聊天记录；Antigravity 的展示记录与原生上下文保存在独立会话目录，备份时需完整保留。Arvin 设置不会修改 CLI 全局配置、认证或登录状态。</p>{error && <p role="alert">{error}</p>}</div>;
}

function AgentSettingsFields({ value, onChange, profiles, daily = false }: { value: AgentSettings; onChange: (settings: AgentSettings) => void; profiles: ModelProfile[]; daily?: boolean }) {
  const antigravity = profiles.find(profile => profile.name === value.profile)?.engine === 'antigravity';
  const codex = profiles.find(profile => profile.name === value.profile)?.engine === 'codex';
  return <div className="settings-fields">
    <label>模型<select value={value.profile} onChange={event => onChange({ ...value, profile: event.target.value, effort: 'default' })}>
      {!profiles.some(profile => profile.name === value.profile) && <option value={value.profile}>{value.profile ? `${value.profile} · 未配置` : '请选择模型'}</option>}
      {profiles.map(profile => <option key={profile.name} value={profile.name} disabled={daily && profile.engine === 'codex'}>{profile.name}{profile.engine === 'codex' ? ` · Codex${daily ? '（仅项目）' : ''}` : profile.engine === 'antigravity' ? ' · Antigravity' : ''}</option>)}
    </select></label>
    <label>推理强度<select disabled={antigravity} value={antigravity ? 'default' : value.effort} onChange={event => onChange({ ...value, effort: event.target.value })}>{['default', 'low', 'medium', 'high', 'xhigh', 'max'].filter(effort => !codex || effort !== 'max').map(effort => <option key={effort} value={effort}>{effort === 'default' ? '默认强度' : effort}</option>)}</select></label>
    <label>权限<select disabled={daily} value={daily ? 'default' : value.permissionMode} onChange={event => onChange({ ...value, permissionMode: event.target.value as AgentSettings['permissionMode'] })}>
      <option value="default">{daily ? '纯问答 · 无工具访问' : '标准权限'}</option>
      {!daily && <><option value="plan">计划模式</option><option value="acceptEdits">自动编辑</option><option value="bypassPermissions">完全访问</option></>}
    </select></label>
  </div>;
}

function ProfileEditor({ profile, onSaved, onBack }: { profile: ModelProfile | null; onSaved: () => Promise<void>; onBack: () => void }) {
  const [engine, setEngine] = useState<AgentEngine>(profile?.engine || 'claude');
  const [connection, setConnection] = useState<GatewayConnection>(profile ? profile.connection || 'genai' : 'openai-direct');
  const [codexGateway, setCodexGateway] = useState(Boolean(profile?.environment.some(field => field.key === 'OPENAI_BASE_URL' && !field.unset)));
  const [checkResult, setCheckResult] = useState('');
  const [name, setName] = useState(profile?.name || '');
  const [rows, setRows] = useState<EnvDraft[]>(() => profile ? envDrafts(profile.environment) : ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'].map(key => ({ id: key, key, value: '', mode: 'set' })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const providerChanged = Boolean(profile && (engine === 'codex' ? addressChanged(rows, profile.environment, 'OPENAI_BASE_URL') : engine === 'claude' ? addressChanged(rows, profile.environment) : rows.find(row => row.key === 'AGY_LLM_GATEWAY_URL')?.mode === 'set' || connection !== (profile.connection || 'genai')));
  const check = async () => {
    if (!profile) return;
    setBusy(true); setCheckResult(''); setError('');
    try { const result = await api.checkProfile(profile.name); setCheckResult(`${result.version} · ${result.message}${result.loadSession ? '' : '；此版本不支持原生续聊'}`); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError('');
    try {
      await api.saveProfile({ previousName: profile?.name, name, ...(engine === 'antigravity' ? { engine, connection } : engine === 'codex' ? { engine } : {}), ...envChanges(rows, profile?.environment || []), confirmProviderChange: confirmed });
      await onSaved(); onBack();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  return <form onSubmit={event => void submit(event)}>
    <button className="settings-back" type="button" disabled={busy} onClick={onBack}><ChevronLeft size={14} />返回模型列表</button>
    <h3>{profile ? '编辑模型' : '添加模型'}</h3>
    <p className="settings-note">选择模型即选择对应 Agent。名称仅用于显示，不会作为请求模型发送。会话固定执行引擎，不固定模型；跨引擎需新建会话。</p>
    <fieldset disabled={busy}>
      <label>模型名称<input required maxLength={80} value={name} onChange={event => setName(event.target.value)} placeholder="例如：Kimi、DeepSeek、日常问答" /></label>
      <label>执行引擎<select value={engine} disabled={Boolean(profile)} onChange={event => { const next = event.target.value as AgentEngine; setEngine(next); setCodexGateway(false); setRows((next === 'codex' ? ['CODEX_MODEL'] : next === 'antigravity' ? GATEWAY_FIELDS.map(([key]) => key) : ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN']).map(key => ({ id: key, key, value: '', mode: 'set' }))); setConfirmed(false); setCheckResult(''); }}><option value="claude">Claude Code</option><option value="antigravity">Antigravity · Gemini Agent</option><option value="codex">Codex</option></select></label>
      {engine === 'claude' ? <><EnvironmentEditor rows={rows} onChange={value => { setRows(value); setConfirmed(false); }} />
        <p className="settings-note">ANTHROPIC_MODEL 可选，不会自动填写。不填时由 Claude CLI 的默认模型及你配置的模型映射决定；服务地址和显示名称本身不会指定模型。若网关要求明确的模型名，请按服务商要求添加对应变量。</p>
        <p className="settings-note">环境变量仅传给运行进程，不修改 Claude CLI 配置。Auth Token 和 API Key 二选一；无认证网关可移除认证变量。</p></> : engine === 'codex' ? <>
        <label className="checkbox-label"><input type="checkbox" checked={codexGateway} onChange={event => { const enabled = event.target.checked; setCodexGateway(enabled); setRows(current => enabled ? [...current.filter(row => row.key === 'CODEX_MODEL'), ...['OPENAI_BASE_URL', 'OPENAI_API_KEY'].map(key => ({ id: key, key, value: '', mode: 'set' as const }))] : current.filter(row => row.key === 'CODEX_MODEL')); setConfirmed(false); setCheckResult(''); }} />使用自定义 Responses 网关</label>
        {CODEX_FIELDS.filter(([key]) => codexGateway || key === 'CODEX_MODEL').map(([key, label]) => { const row = rows.find(item => item.key === key); return <label key={key}>{label}<input type={key === 'OPENAI_API_KEY' ? 'password' : 'text'} autoComplete="off" required={codexGateway && !row?.saved} value={row?.value || ''} placeholder={row?.saved && key !== 'CODEX_MODEL' ? '已保存，不回显；留空保留原值' : key === 'OPENAI_BASE_URL' ? 'https://gateway.example.com/v1' : key === 'CODEX_MODEL' ? '实际模型 ID，不是显示名称' : '输入网关密钥'} onChange={event => { const value = event.target.value; setRows(current => [...current.filter(item => item.key !== key), { id: key, key, value, saved: row?.saved, mode: !value && row?.saved && key !== 'CODEX_MODEL' ? 'keep' : 'set' }]); setConfirmed(false); setCheckResult(''); }} /></label>; })}
        <p className="settings-note">默认使用运行 WebUI 的主机上的 Codex 配置和登录。远端主机需单独登录。自定义网关必须支持 Responses API；密钥仅传给子进程，不改写全局配置。</p>
        <p className="settings-note">当前支持项目会话；日常无工具问答、会话分支和桌面专属工具暂未接入。标准权限使用项目写入沙箱，计划模式强制只读。模型和推理强度的可用范围取决于服务端。</p>
        {profile && <button type="button" className="button secondary" onClick={() => void check()}>检查已保存的 Codex 配置</button>}
        <p className="settings-note">检查仅验证 CLI 协议和认证配置，不发送推理请求；修改后请先保存。</p>
      </> : <>
        {GATEWAY_FIELDS.map(([key, label]) => { const row = rows.find(item => item.key === key); return <label key={key}>{label}<input type={key === 'AGY_LLM_GATEWAY_API_KEY' ? 'password' : 'text'} autoComplete="off" required={!row?.saved} value={row?.value || ''} placeholder={row?.saved && key !== 'AGY_LLM_GATEWAY_MODELS' ? '已保存，不回显；留空保留原值' : key === 'AGY_LLM_GATEWAY_URL' ? 'https://gateway.example.com/api/gateway' : key === 'AGY_LLM_GATEWAY_MODELS' ? 'ep-… 或网关实际模型 ID' : '输入网关密钥'} onChange={event => { const value = event.target.value; setRows(current => current.map(item => item.key === key ? { ...item, value, mode: !value && item.saved ? 'keep' : 'set' } : item)); setConfirmed(false); setCheckResult(''); }} /></label>; })}
        <div className="gateway-conversion">
          <label>连接方式<select aria-describedby="gateway-connection-description" value={connection} onChange={event => { setConnection(event.target.value as GatewayConnection); setConfirmed(false); setCheckResult(''); }}>{Object.entries(gatewayConnections).map(([value, details]) => <option key={value} value={value}>{details.label}{value === 'openai-direct' ? '（推荐）' : ''}</option>)}</select></label>
          <p className="settings-note" id="gateway-connection-description">{gatewayConnections[connection].description}</p>
          {connection === 'openai' && <p className="settings-note">能力边界：支持文本和函数工具，不提供 Gemini 原生 Google 搜索、图像生成或内置代码执行。旧兼容模式会隐藏不可用的原生搜索工具；已有配置不会自动改为直连。</p>}
          {connection === 'openai-direct' && <p className="settings-note">直连不代表所有模型能力均已验证：工具调用及 Google 原生搜索等能力取决于 CLI、模型配置和网关。请先检查配置，再用新会话验证。</p>}
          {profile && connection !== (profile.connection || 'genai') && <p className="settings-note">连接方式从下一轮生效，不影响运行中的任务。若旧原生上下文不兼容，请恢复原方式或新建会话；历史记录不会删除。</p>}
        </div>
        <p className="settings-note">连接方式仅影响此模型配置的后续任务，不影响运行中的任务、Claude、其他模型或系统代理，无需手工启动代理。项目中可使用 Agent 工具，日常中自动使用隔离的纯问答模式。当前仅支持默认推理强度。</p>
        {profile && <><button type="button" className="button secondary" onClick={() => void check()}>检查已保存配置</button><p className="settings-note">检查 CLI、ACP 和模型选择，不发送模型提问。修改后请先保存；此检查不代表上游推理与工具调用已经联通。</p></>}
      </>}
      {providerChanged && <label className="checkbox-label provider-warning"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />我知道修改服务地址可能将已有上下文发送给新的服务商</label>}
    </fieldset>
    {error && <div className="dialog-error" role="alert">{error}</div>}
    {checkResult && <p className="settings-success" role="status">{checkResult}</p>}
    <div className="dialog-actions"><button className="button primary" disabled={busy || (providerChanged && !confirmed)}>{busy ? '保存中…' : '保存模型'}</button></div>
  </form>;
}

function DefaultsEditor({ target, profiles, onSaved }: { target: string; profiles: ModelProfile[]; onSaved: () => Promise<void> }) {
  const [original, setOriginal] = useState<SettingsView | null>(null);
  const [value, setValue] = useState<AgentSettings | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let active = true;
    api.settings(target).then(result => { if (active) { setOriginal(result.settings); setValue(result.settings); } }).catch(cause => { if (active) setError(String(cause)); });
    return () => { active = false; };
  }, [target]);
  const fullNeedsConsent = value?.permissionMode === 'bypassPermissions' && original?.permissionMode !== 'bypassPermissions';
  const submit = async (event: FormEvent) => {
    event.preventDefault(); if (!value) return; setBusy(true); setError(''); setSaved(false);
    try { const result = await api.saveSettings(target, { ...value, confirmFullAccess: confirmed }); setOriginal(result.settings); await onSaved(); setSaved(true); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setBusy(false); }
  };
  return <form onSubmit={event => void submit(event)}>
    <p className="settings-note">新会话使用默认模型；已有会话记住上次选择，配置被删除后才回退到同引擎的默认模型。推理强度和临时访问权限在重新进入后恢复默认，不额外保存。日常会话始终无工具访问，运行中的任务不受影响。</p>
    {value && <fieldset disabled={busy}>
      <AgentSettingsFields value={value} onChange={settings => { setValue(settings); setSaved(false); setConfirmed(false); }} profiles={profiles} daily={target === 'daily'} />
      {fullNeedsConsent && <FullAccessWarning checked={confirmed} onChange={setConfirmed} />}
    </fieldset>}
    {!value && !error && <p>正在读取配置…</p>}
    {error && <div className="dialog-error" role="alert">{error}</div>}
    {saved && <p role="status" className="settings-success">已保存，下次请求生效。</p>}
    <div className="dialog-actions"><button className="button primary" disabled={!value || busy || (fullNeedsConsent && !confirmed)}>{busy ? '保存中…' : '保存默认配置'}</button></div>
  </form>;
}

export function ConfigurationDialog({ initialTab = 'profiles', profiles, defaultProfile, project, onClose, onSaved }: { initialTab?: string; profiles: ModelProfile[]; project: Project | null; defaultProfile: string; onClose: () => void; onSaved: () => Promise<void> }) {
  const [tab, setTab] = useState(initialTab);
  const [editing, setEditing] = useState<ModelProfile | null | undefined>();
  const [deleteName, setDeleteName] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [replacement, setReplacement] = useState('');
  const needsReplacement = deleteName === defaultProfile && profiles.length > 1;
  const remove = async () => {
    if (!deleteName) return; setDeleting(true);
    try { await api.deleteProfile(deleteName, needsReplacement ? replacement : undefined); await onSaved(); setDeleteName(null); setError(''); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setDeleting(false); }
  };
  const tabs = [['profiles', '模型配置'], ['defaults', '全局默认'], ['daily', '日常默认'], ...(project ? [['project', '项目设置']] : []), ['storage', '数据与存储']];
  return <DialogShell title="工作台设置" onClose={onClose}>
    <div className="settings-tabs" role="tablist" aria-label="设置分类">{tabs.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => { setTab(id); setEditing(undefined); setDeleteName(null); setError(''); }}>{label}</button>)}</div>
    <div className="configuration-body">
      {tab === 'storage' ? <StorageSettings /> : tab === 'profiles' ? editing !== undefined ? <ProfileEditor profile={editing} onBack={() => setEditing(undefined)} onSaved={onSaved} /> : <>
        <p className="settings-note">模型配置决定执行引擎和连接方式；对话中仍只需选择模型。不会把显示名称当作模型 ID。切换服务后，继续对话会将已有上下文发送给所选服务；跨引擎需新建会话。</p>
        {profiles.length === 0 && <p className="settings-note">还没有模型配置。添加后即可开始聊天。</p>}
        {profiles.map(profile => <div className="connection-profile" key={profile.name}>
          <div><strong>{profile.name}</strong><span>{profile.engine === 'codex' ? 'Codex · 原生 Agent' : profile.engine === 'antigravity' ? `Antigravity · ${gatewayConnections[profile.connection || 'genai'].label}` : `${profile.environment.length} 个环境变量`}</span></div>
          <button type="button" className="button secondary" onClick={() => setEditing(profile)}>编辑</button>
          <button type="button" className="icon-button" aria-label={`删除模型 ${profile.name}`} onClick={() => { setDeleteName(profile.name); setReplacement(''); setError(''); }}><Trash2 size={15} /></button>
        </div>)}
        <button type="button" className="button secondary" onClick={() => setEditing(null)}><Plus size={15} />添加模型</button>
        {deleteName && <div className="settings-confirm"><p>删除「{deleteName}」？历史聊天不会受影响，运行中的任务继续使用原配置。</p>{needsReplacement ? <label>替代默认模型<select value={replacement} onChange={event => setReplacement(event.target.value)}><option value="">请选择</option>{profiles.filter(profile => profile.name !== deleteName).map(profile => <option key={profile.name} value={profile.name}>{profile.name}</option>)}</select></label> : <p className="settings-note">{profiles.length === 1 ? '这是最后一个模型。删除后保留聊天记录，添加模型后可继续对话。' : '引用此模型的项目和日常默认将改用全局默认模型；权限和推理强度不变。'}</p>}<button type="button" className="button secondary" disabled={deleting} onClick={() => setDeleteName(null)}>取消</button><button type="button" className="button danger" disabled={deleting || (needsReplacement && !replacement)} onClick={() => void remove()}>确认删除模型</button></div>}
        {error && <div className="dialog-error" role="alert">{error}</div>}
      </> : <><h3>{tab === 'project' ? project?.name : tab === 'daily' ? '日常默认' : '全局默认'}</h3><DefaultsEditor key={`${tab}:${project?.id || ''}`} target={tab === 'project' ? project!.id : tab === 'daily' ? 'daily' : 'global'} profiles={profiles} onSaved={onSaved} /></>}
    </div>
  </DialogShell>;
}
