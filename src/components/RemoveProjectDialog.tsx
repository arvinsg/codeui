import { useState } from 'react';
import { FolderMinus, X } from 'lucide-react';
import type { Project } from '../../shared/types';
import { useDialogFocus } from './useDialogFocus';

export function RemoveProjectDialog({ project, sessionCount, onClose, onConfirm }: { project: Project; sessionCount: number; onClose: () => void; onConfirm: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialogRef = useDialogFocus(() => { if (!busy) onClose(); });
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await onConfirm(); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); } finally { setBusy(false); }
  };
  return <div ref={dialogRef} className="modal-backdrop" role="dialog" aria-modal="true" aria-label="移除项目" onMouseDown={event => { if (!busy && event.target === event.currentTarget) onClose(); }}>
    <div className="project-dialog">
      <div className="dialog-heading"><div className="dialog-icon"><FolderMinus size={20} /></div><button type="button" className="icon-button" disabled={busy} onClick={onClose} aria-label="关闭"><X size={18} /></button></div>
      <h2>移除“{project.name}”？</h2>
      <p>将从工作台和历史搜索中隐藏此项目及其 {sessionCount} 个会话。<strong>不会删除项目文件或 Claude CLI 聊天记录。</strong>重新导入相同目录即可恢复。</p>
      <code className="project-remove-path">{project.path}</code>
      {error && <div className="dialog-error" role="alert">{error}</div>}
      <div className="dialog-actions"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>取消</button><button type="button" className="button danger" disabled={busy} onClick={() => void confirm()}>{busy ? '移除中…' : '移除项目'}</button></div>
    </div>
  </div>;
}
