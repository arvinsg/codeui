import type { ReactNode } from 'react';
import { FolderMinus, Pencil, Pin, PinOff, Settings2, SquarePen } from 'lucide-react';
import type { Project } from '../../shared/types';
import { ActionMenu } from './ActionMenu';

export type ProjectAction = 'new' | 'rename' | 'pin' | 'remove' | 'settings';

export function ProjectActions({ project, busy, creating, onAction, children }: { project: Project; busy: boolean; creating: boolean; onAction: (action: ProjectAction, project: Project) => void; children: ReactNode }) {
  return <ActionMenu label={`项目操作：${project.name}`} className="project-row-wrap" items={[
    { id: 'new', label: '新建对话', icon: <SquarePen size={15} />, disabled: creating, onSelect: () => onAction('new', project) },
    { id: 'rename', label: '重命名项目', icon: <Pencil size={15} />, onSelect: () => onAction('rename', project) },
    { id: 'settings', label: '项目默认配置', icon: <Settings2 size={15} />, onSelect: () => onAction('settings', project) },
    { id: 'pin', label: project.pinned ? '取消置顶' : '置顶项目', icon: project.pinned ? <PinOff size={15} /> : <Pin size={15} />, onSelect: () => onAction('pin', project) },
    { id: 'remove', label: '移除项目', icon: <FolderMinus size={15} />, separated: true, danger: true, disabled: busy, reason: busy ? '请先停止项目中的任务' : undefined, onSelect: () => onAction('remove', project) },
  ]}>{children}</ActionMenu>;
}
