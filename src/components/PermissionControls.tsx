import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Shield, ShieldAlert, X } from 'lucide-react';
import type { PermissionMode } from '../../shared/types';
import { SelectMenu } from './SelectMenu';
import { useDialogFocus } from './useDialogFocus';

const PERMISSION_OPTIONS = [
  { id: 'default', label: '标准权限', description: '需要批准时再询问' },
  { id: 'acceptEdits', label: '自动编辑', description: '自动允许文件编辑，其他操作按规则确认' },
  { id: 'plan', label: '计划模式', description: '先分析和规划，不直接修改项目' },
  { id: 'bypassPermissions', label: '完全访问', description: '不逐次请求工具批准，开启前确认风险' },
];

export function FullAccessWarning({ checked, onChange, session = false }: { checked: boolean; onChange: (checked: boolean) => void; session?: boolean }) {
  return <div className="full-access-warning"><strong><ShieldAlert size={16} />完全访问不限于项目目录</strong><p>Agent 可执行命令、访问网络及读写进程有权限访问的文件。它不是沙箱，也不会逐次请求工具批准。业务上的提问仍需要你回答。</p><label className="checkbox-label"><input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />{session ? '我理解风险，并允许此会话使用完全访问，直到我修改权限' : '我理解风险，并允许此配置使用完全访问'}</label></div>;
}

function FullAccessDialog({ onClose, onConfirm }: { onClose: () => void; onConfirm: () => void }) {
  const [confirmed, setConfirmed] = useState(false);
  const dialogRef = useDialogFocus(onClose);
  return createPortal(<div ref={dialogRef} className="modal-backdrop" role="dialog" aria-modal="true" aria-label="开启会话完全访问" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="project-dialog session-permission-dialog">
      <div className="dialog-heading"><div className="dialog-icon"><ShieldAlert size={20} /></div><button type="button" className="icon-button" onClick={onClose} aria-label="关闭权限确认"><X size={18} /></button></div>
      <h2>开启会话完全访问</h2>
      <p>仅对此项目会话生效，切换会话或刷新页面后仍保留，直到你修改权限或选择跟随项目默认。不会修改项目默认或 CLI 配置；已运行的任务仍按启动时权限执行。</p>
      <FullAccessWarning checked={confirmed} onChange={setConfirmed} session />
      <div className="dialog-actions"><button type="button" className="button secondary" onClick={onClose}>取消</button><button type="button" className="button primary" disabled={!confirmed} onClick={onConfirm}>开启完全访问</button></div>
    </section>
  </div>, document.body);
}

export function SessionPermissionMenu({ value, defaultValue, onChange }: { value?: PermissionMode | null; defaultValue: PermissionMode; onChange: (mode: PermissionMode | undefined) => void }) {
  const [confirming, setConfirming] = useState(false);
  const effective = value ?? defaultValue;
  const label = PERMISSION_OPTIONS.find(option => option.id === effective)!.label;
  const defaultLabel = PERMISSION_OPTIONS.find(option => option.id === defaultValue)!.label;
  return <>
    <SelectMenu
      title="会话访问权限" triggerLabel={label} triggerIcon={effective === 'bypassPermissions' ? <ShieldAlert size={15} /> : <Shield size={15} />}
      selected={{ permission: value ?? 'inherit' }}
      groups={[{ id: 'permission', title: '记住此会话的选择 · 下一轮生效', options: [{ id: 'inherit', label: '跟随项目默认', description: `当前为${defaultLabel}` }, ...PERMISSION_OPTIONS] }]}
      onSelect={(_group, mode) => {
        if (mode === 'bypassPermissions' && effective !== 'bypassPermissions') setConfirming(true);
        else onChange(mode === 'inherit' ? undefined : mode as PermissionMode);
      }}
      width={300}
    />
    {confirming && <FullAccessDialog onClose={() => setConfirming(false)} onConfirm={() => { onChange('bypassPermissions'); setConfirming(false); }} />}
  </>;
}
