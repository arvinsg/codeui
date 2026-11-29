import { useRef, useState, type FormEvent } from 'react';
import { Pencil, X } from 'lucide-react';
import type { Project } from '../../shared/types';
import { useDialogFocus } from './useDialogFocus';

export function RenameProjectDialog({ project, onClose, onSave }: { project: Project; onClose: () => void; onSave: (name: string) => Promise<void> }) {
  const [name, setName] = useState(project.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const saving = useRef(false);
  const close = () => { if (!saving.current) onClose(); };
  const dialogRef = useDialogFocus(close);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving.current || !name.trim()) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try { await onSave(name.trim()); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { saving.current = false; setBusy(false); }
  };
  return <div ref={dialogRef} className="modal-backdrop" role="dialog" aria-modal="true" aria-label="重命名项目" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
    <form className="project-dialog session-dialog" onSubmit={submit} aria-busy={busy}>
      <div className="dialog-heading"><div className="dialog-icon"><Pencil size={20} /></div><button type="button" className="icon-button" disabled={busy} onClick={close} aria-label="关闭"><X size={18} /></button></div>
      <h2>重命名项目</h2><p id="project-name-description">只修改 Arvin 中的显示名称，不改动目录、会话或 Claude CLI 配置。</p>
      <label>项目名称<input value={name} onChange={event => setName(event.target.value)} onFocus={event => event.target.select()} maxLength={100} disabled={busy} required aria-describedby="project-name-description" /></label>
      <code className="project-remove-path">{project.path}</code>
      {error && <div className="dialog-error" role="alert">{error}</div>}
      <div className="dialog-actions"><button type="button" className="button secondary" disabled={busy} onClick={close}>取消</button><button className="button primary" disabled={!name.trim() || busy}>{busy ? '保存中…' : '保存名称'}</button></div>
    </form>
  </div>;
}
