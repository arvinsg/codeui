import type { ReactNode } from 'react';
import { GitFork, Pencil, Pin, PinOff, Trash2 } from 'lucide-react';
import type { SessionSummary } from '../../shared/types';
import { ActionMenu } from './ActionMenu';

export type SessionAction = 'rename' | 'fork' | 'delete' | 'pin';

export function SessionActionButtons({ session, running = false, forking = false, onAction, children, className = '' }: {
  session: SessionSummary;
  running?: boolean;
  forking?: boolean;
  onAction: (action: SessionAction, session: SessionSummary) => void;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <ActionMenu label={`会话操作：${session.title}`} className={className} items={[
      { id: 'pin', label: session.pinned ? '取消置顶' : '置顶会话', icon: session.pinned ? <PinOff size={15} /> : <Pin size={15} />, onSelect: () => onAction('pin', session) },
      { id: 'rename', label: '重命名', icon: <Pencil size={15} />, onSelect: () => onAction('rename', session) },
      { id: 'fork', label: '创建分支', icon: <GitFork size={15} />, disabled: session.engine === 'antigravity' || !session.hasTranscript || running || forking, reason: session.engine === 'antigravity' ? 'Antigravity 暂不支持原生会话分支' : forking ? '正在创建分支' : running ? '请先停止当前任务' : !session.hasTranscript ? '会话产生正文后可创建分支' : undefined, onSelect: () => onAction('fork', session) },
      { id: 'delete', label: '删除会话', icon: <Trash2 size={15} />, danger: true, separated: true, disabled: running || forking, reason: running || forking ? '请等待会话操作结束' : undefined, onSelect: () => onAction('delete', session) },
    ]}>{children}</ActionMenu>
  );
}
