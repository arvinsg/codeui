import type { ReactNode } from 'react';
import { Download, GitFork, Pencil, Pin, PinOff, Trash2 } from 'lucide-react';
import type { SessionSummary } from '../../shared/types';
import { ActionMenu } from './ActionMenu';

export type SessionAction = 'rename' | 'fork' | 'delete' | 'pin' | 'export';

export function SessionActionButtons({ session, running = false, forking = false, exportingId = null, onAction, children, className = '' }: {
  session: SessionSummary;
  running?: boolean;
  forking?: boolean;
  exportingId?: string | null;
  onAction: (action: SessionAction, session: SessionSummary) => void;
  children?: ReactNode;
  className?: string;
}) {
  const exporting = exportingId === session.id;
  return (
    <ActionMenu label={`会话操作：${session.title}`} className={className} items={[
      { id: 'pin', label: session.pinned ? '取消置顶' : '置顶会话', icon: session.pinned ? <PinOff size={15} /> : <Pin size={15} />, onSelect: () => onAction('pin', session) },
      { id: 'rename', label: '重命名', icon: <Pencil size={15} />, onSelect: () => onAction('rename', session) },
      { id: 'export', label: exportingId === session.id ? '正在导出…' : '导出 Markdown', icon: <Download size={15} />, disabled: Boolean(exportingId) || running || forking || !session.hasTranscript, reason: exportingId ? '请等待当前导出完成或取消' : running || forking ? '请等待回复结束或停止任务后再导出' : !session.hasTranscript ? '会话产生正文后可导出' : undefined, onSelect: () => onAction('export', session) },
      { id: 'fork', label: '创建分支', icon: <GitFork size={15} />, disabled: Boolean(session.engine && session.engine !== 'claude') || !session.hasTranscript || running || forking || exporting, reason: exporting ? '请等待导出完成或取消' : session.engine === 'codex' ? 'Codex 暂不支持在 WebUI 创建原生会话分支' : session.engine === 'antigravity' ? 'Antigravity 暂不支持原生会话分支' : forking ? '正在创建分支' : running ? '请先停止当前任务' : !session.hasTranscript ? '会话产生正文后可创建分支' : undefined, onSelect: () => onAction('fork', session) },
      { id: 'delete', label: '删除会话', icon: <Trash2 size={15} />, danger: true, separated: true, disabled: running || forking || exporting, reason: running || forking || exporting ? '请等待会话操作结束' : undefined, onSelect: () => onAction('delete', session) },
    ]}>{children}</ActionMenu>
  );
}
