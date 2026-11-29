import { useState, type FormEvent } from 'react';
import { Pencil, Trash2, X } from 'lucide-react';
import type { SessionSummary } from '../../shared/types';
import { useDialogFocus } from './useDialogFocus';

export function RenameSessionDialog({ session, onClose, onSave }: {
  session: SessionSummary;
  onClose: () => void;
  onSave: (title: string) => Promise<void>;
}) {
  const [title, setTitle] = useState(session.title);
  const dialogRef = useDialogFocus(onClose);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try { await onSave(title.trim()); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setBusy(false); }
  };
  return (
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="重命名会话" className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <form className="project-dialog session-dialog" onSubmit={submit}>
        <div className="dialog-heading"><div className="dialog-icon"><Pencil size={20} /></div><button type="button" className="icon-button" onClick={onClose} aria-label="关闭"><X size={18} /></button></div>
        <h2>重命名会话</h2><p>标题只影响 Arvin 中的展示，不影响对话正文。</p>
        <label>会话标题<input value={title} onChange={event => setTitle(event.target.value)} maxLength={100} /></label>
        {error && <div className="dialog-error">{error}</div>}
        <div className="dialog-actions"><button type="button" className="button secondary" onClick={onClose}>取消</button><button className="button primary" disabled={!title.trim() || busy}>{busy ? '保存中…' : '保存标题'}</button></div>
      </form>
    </div>
  );
}

export function DeleteSessionDialog({ session, onClose, onConfirm }: {
  session: SessionSummary;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const dialogRef = useDialogFocus(onClose);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const confirm = async () => {
    setBusy(true);
    setError('');
    try { await onConfirm(); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setBusy(false); }
  };
  return (
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="删除会话" className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="project-dialog session-dialog">
        <div className="dialog-heading"><div className="dialog-icon danger"><Trash2 size={20} /></div><button type="button" className="icon-button" onClick={onClose} aria-label="关闭"><X size={18} /></button></div>
        <h2>删除“{session.title}”？</h2>
        <p>将删除此会话在本机的 transcript，并从 Arvin 历史中隐藏对应提示记录。项目代码和其他会话不受影响。此操作不可撤销。</p>
        {error && <div className="dialog-error">{error}</div>}
        <div className="dialog-actions"><button type="button" className="button secondary" onClick={onClose}>取消</button><button type="button" className="button danger" disabled={busy} onClick={() => void confirm()}>{busy ? '删除中…' : '永久删除会话'}</button></div>
      </div>
    </div>
  );
}
