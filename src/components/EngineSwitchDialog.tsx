import { useDialogFocus } from './useDialogFocus';

export function EngineSwitchDialog({ profile, onClose, onConfirm }: { profile: string; onClose: () => void; onConfirm: () => void }) {
  const dialogRef = useDialogFocus(onClose);
  return <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="切换执行引擎" className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="project-dialog session-dialog"><h2>使用「{profile}」新建会话？</h2><p>此模型使用不同的 Agent。原会话和后台任务保持不变，不会自动迁移聊天历史或工具上下文。</p><p>当前输入会复制到新会话草稿；如果已有草稿，则保留已有内容，不覆盖。原输入仍保留在原会话中。</p><div className="dialog-actions"><button type="button" className="button secondary" onClick={onClose}>取消</button><button type="button" className="button primary" onClick={onConfirm}>新建会话并选择模型</button></div></div>
  </div>;
}
