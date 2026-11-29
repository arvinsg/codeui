import type { AgentSettings, Project, SessionSummary } from '../shared/types';

export const draftSessionId = (projectId: string | null) => `draft:${projectId || 'daily'}`;
export const isLocalDraft = (sessionId: string | null): boolean => Boolean(sessionId?.startsWith('draft:'));

export function draftSession(project: Project | null, settings?: AgentSettings): SessionSummary {
  return { id: draftSessionId(project?.id || null), projectId: project?.id || null, scope: project ? 'project' : 'daily', projectName: project?.name || '日常会话', projectPath: project?.path, title: '新会话', pinned: false, createdAt: '', updatedAt: '', profile: '', effort: 'default', permissionMode: 'default', ...settings };
}

export function visibleConversation(session: SessionSummary, draft?: string, active = false): boolean {
  return !session.isEmpty || session.pinned || Boolean(session.hasTranscript) || Boolean(draft?.trim()) || active;
}
