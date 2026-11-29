import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ChevronLeft, Plus, Settings2, Trash2, X } from 'lucide-react';
import { api } from '../api';
import type { AgentSettings, EnvironmentField, ModelProfile, Project, SettingsView } from '../../shared/types';
import { useDialogFocus } from './useDialogFocus';
import { FullAccessWarning } from './PermissionControls';

const ENV_KEYS = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL', 'API_TIMEOUT_MS', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY'];
const SECRET_KEYS = new Set(['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY']);
type EnvDraft = { id: string; key: string; value: string; mode: 'keep' | 'set' | 'unset'; saved?: boolean };
const envDrafts = (fields: EnvironmentField[]): EnvDraft[] => fields.map(field => ({ id: field.key, key: field.key, value: field.value || '', mode: field.unset ? 'unset' : 'keep', saved: true }));
const envChanges = (rows: EnvDraft[], original: EnvironmentField[]) => ({
  env: Object.fromEntries(rows.filter(row => row.mode !== 'keep').map(row => [row.key, row.mode === 'unset' ? null : row.value])),
  removeKeys: original.filter(field => !rows.some(row => row.key === field.key)).map(field => field.key),
});
const addressChanged = (rows: EnvDraft[], original: EnvironmentField[]) => {
  const row = rows.find(item => item.key === 'ANTHROPIC_BASE_URL');
  const previous = original.find(field => field.key === 'ANTHROPIC_BASE_URL');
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
    <button type="button" className="button secondary" disabled={rows.length >= ENV_KEYS.length} onClick={() => onChange([...rows, { id: crypto.randomUUID(), key: ENV_KEYS.find(key => !rows.some(row => row.key === key))!, value: '', mode: 'set' }])}><Plus size={14} />添加变量</button>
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
  return <div className="storage-settings"><h3>本地文件，不使用数据库</h3><p className="settings-note">界面和手动编辑使用同一份 JSON 配置。保存后下一次请求生效；刷新页面可更新模型列表。无效配置会报错，不会自动切换服务。</p>{storage && <dl>{[['模型与默认设置', storage.configurationPath], ['项目与会话管理信息', storage.statePath], ['Claude 原生聊天记录', storage.transcriptDirectory], ['日常问答工作目录', storage.dailyDirectory]].map(([label, directory]) => <div key={label}><dt>{label}</dt><dd><code>{directory}</code></dd></div>)}</dl>}<p className="settings-note">配置中的密钥以本地明文保存，文件权限为 0600。备份时请保护好这些文件。聊天记录仍由 Claude CLI 保存；续聊、分支和删除可操作记录，但 Arvin 设置不会修改 CLI 配置、认证或登录状态。</p>{error && <p role="alert">{error}</p>}</div>;
}

function AgentSettingsFields({ value, onChange, profiles, daily = false }: { value: AgentSettings; onChange: (settings: AgentSettings) => void; profiles: ModelProfile[]; daily?: boolean }) {
  return <div className="settings-fields">
    <label>模型<select value={value.profile} onChange={event => onChange({ ...value, profile: event.target.value })}>
      {!profiles.some(profile => profile.name === value.profile) && <option value={value.profile}>{value.profile ? `${value.profile} · 未配置` : '请选择模型'}</option>}
      {profiles.map(profile => <option key={profile.name} value={profile.name}>{profile.name}</option>)}
    </select></label>
    <label>推理强度<select value={value.effort} onChange={event => onChange({ ...value, effort: event.target.value })}>{['default', 'low', 'medium', 'high', 'xhigh', 'max'].map(effort => <option key={effort} value={effort}>{effort === 'default' ? '默认强度' : effort}</option>)}</select></label>
    <label>权限<select disabled={daily} value={daily ? 'default' : value.permissionMode} onChange={event => onChange({ ...value, permissionMode: event.target.value as AgentSettings['permissionMode'] })}>
      <option value="default">{daily ? '纯问答 · 无工具访问' : '标准权限'}</option>
      {!daily && <><option value="plan">计划模式</option><option value="acceptEdits">自动编辑</option><option value="bypassPermissions">完全访问</option></>}
    </select></label>
  </div>;
}

function ProfileEditor({ profile, onSaved, onBack }: { profile: ModelProfile | null; onSaved: () => Promise<void>; onBack: () => void }) {
  const [name, setName] = useState(profile?.name || '');
  const [rows, setRows] = useState<EnvDraft[]>(() => profile ? envDrafts(profile.environment) : ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'].map(key => ({ id: key, key, value: '', mode: 'set' })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const providerChanged = Boolean(profile && addressChanged(rows, profile.environment));
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError('');
    try {
      await api.saveProfile({ previousName: profile?.name, name, ...envChanges(rows, profile?.environment || []), confirmProviderChange: confirmed });
      await onSaved(); onBack();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  return <form onSubmit={event => void submit(event)}>
    <button className="settings-back" type="button" disabled={busy} onClick={onBack}><ChevronLeft size={14} />返回模型列表</button>
    <h3>{profile ? '编辑模型' : '添加模型'}</h3>
    <p className="settings-note">一个名称，一组环境变量。名称仅用于显示和选择，不会作为请求模型发送。修改名称会同步更新默认设置；会话不会绑定模型。</p>
    <fieldset disabled={busy}>
      <label>模型名称<input required maxLength={80} value={name} onChange={event => setName(event.target.value)} placeholder="例如：Kimi、DeepSeek、日常问答" /></label>
      <EnvironmentEditor rows={rows} onChange={value => { setRows(value); setConfirmed(false); }} />
      <p className="settings-note">ANTHROPIC_MODEL 可选，不会自动填写。不填时由 Claude CLI 的默认模型及你配置的模型映射决定；服务地址和显示名称本身不会指定模型。若网关要求明确的模型名，请按服务商要求添加对应变量。</p>
      <p className="settings-note">环境变量仅传给运行进程，不修改 Claude CLI 配置。Auth Token 和 API Key 二选一；无认证网关可移除认证变量。</p>
      {providerChanged && <label className="checkbox-label provider-warning"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />我知道修改服务地址可能将已有上下文发送给新的服务商</label>}
    </fieldset>
    {error && <div className="dialog-error" role="alert">{error}</div>}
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
    <p className="settings-note">打开会话时使用这些默认值。输入区可临时切换模型、推理强度和项目会话访问权限，不写入会话配置；离开后重新进入或刷新页面恢复默认。日常会话始终无工具访问，运行中的任务不受影响。</p>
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
        <p className="settings-note">每个模型只配置名称和环境变量；在对话框选择名称即可切换。不会自动发现模型，也不会把名称当作请求参数。切换到不同服务后，继续对话会将已有上下文发送给所选服务。</p>
        {profiles.length === 0 && <p className="settings-note">还没有模型配置。添加后即可开始聊天。</p>}
        {profiles.map(profile => <div className="connection-profile" key={profile.name}>
          <div><strong>{profile.name}</strong><span>{profile.environment.length} 个环境变量</span></div>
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
