import { useState, type FormEvent } from 'react';
import { FolderPlus, X } from 'lucide-react';
import { useDialogFocus } from './useDialogFocus';

export function ProjectDialog({ onClose, onImport }: { onClose: () => void; onImport: (path: string) => Promise<void> }) {
  const dialogRef = useDialogFocus(onClose);
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try { await onImport(path); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setBusy(false); }
  };
  return (
    <div ref={dialogRef} className="modal-backdrop" role="dialog" aria-modal="true" aria-label="导入本地项目" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <form className="project-dialog" onSubmit={submit}>
        <div className="dialog-heading"><div className="dialog-icon"><FolderPlus size={20} /></div><button type="button" className="icon-button" onClick={onClose} aria-label="关闭"><X size={18} /></button></div>
        <h2>导入本地项目</h2><p>只登记目录，不会移动、初始化或删除任何文件。</p>
        <label>项目绝对路径<input value={path} onChange={event => setPath(event.target.value)} placeholder="/absolute/path/to/project" /></label>
        {error && <div className="dialog-error">{error}</div>}
        <div className="dialog-actions"><button type="button" className="button secondary" onClick={onClose}>取消</button><button className="button primary" disabled={!path.trim() || busy}>{busy ? '导入中…' : '导入项目'}</button></div>
      </form>
    </div>
  );
}
