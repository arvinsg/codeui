import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Sidebar } from '../components/Sidebar';
import type { Project, SessionSummary } from '../../shared/types';
import { sidebarSessions } from '../sidebarSessions';

const projects: Project[] = [
  { id: 'project-a', name: 'Project A', path: '/tmp/a', pinned: false },
  { id: 'project-b', name: 'Project B', path: '/tmp/b', pinned: false },
];
const session = (id: string, projectId: string, title: string): SessionSummary => ({
  id, projectId, title, pinned: false, profile: '日常模型', effort: 'default', permissionMode: 'default',
  createdAt: '', updatedAt: '', hasTranscript: true,
});
const sessions = [session('a-1', 'project-a', 'Session A1'), session('a-2', 'project-a', 'Session A2'), session('b-1', 'project-b', 'Session B1')];

describe('project nested sidebar', () => {
  it('renders sessions inside their expanded project with row actions', () => {
    const html = renderToStaticMarkup(<Sidebar
      projects={projects} sessions={sessions} selectedProjectId="project-a" selectedSessionId="a-1"
      runningSessionIds={new Set()} forkingId={null} onSelectProject={() => {}} onSelectSession={() => {}}
      onSessionAction={() => {}} onProjectAction={() => {}} onNewProject={() => {}} onNewSession={() => {}} onOpenHistory={() => {}} onRefresh={() => {}} onClose={() => {}}
    />);
    expect(html.indexOf('Project A')).toBeLessThan(html.indexOf('Session A1'));
    expect(html.indexOf('Session A1')).toBeLessThan(html.indexOf('Session A2'));
    expect(html.indexOf('Session A2')).toBeLessThan(html.indexOf('Project B'));
    expect(html).not.toContain('Session B1');
    expect(html).toContain('会话操作：Session A1');
    expect(html).toContain('项目操作：Project A');
    expect(html).not.toContain('重命名');
    expect(html).not.toContain('删除会话');
  });

  it('keeps exactly five sessions including pinned, selected and active sessions', () => {
    const items = Array.from({ length: 12 }, (_, index) => ({ ...session(`session-${index}`, 'project-a', `Session ${index}`), updatedAt: String(99 - index), pinned: index === 10 }));
    const collapsed = sidebarSessions(items, 'session-8', new Set(['session-9', 'session-11']));
    expect(collapsed.visible.map(item => item.id)).toEqual(['session-10', 'session-0', 'session-8', 'session-9', 'session-11']);
    expect(collapsed.hiddenCount).toBe(7);
    expect(sidebarSessions(items, null, new Set(), true).visible).toHaveLength(12);
    expect(sidebarSessions(items, null, new Set(), true).hiddenCount).toBe(0);
  });

  it('never exceeds five even when more sessions are pinned or running', () => {
    const items = Array.from({ length: 9 }, (_, index) => ({ ...session(`session-${index}`, 'project-a', `Session ${index}`), updatedAt: String(99 - index), pinned: true }));
    const collapsed = sidebarSessions(items, 'session-8', new Set(items.map(item => item.id)));
    expect(collapsed.visible).toHaveLength(5);
    expect(collapsed.visible.map(item => item.id)).toEqual(['session-0', 'session-1', 'session-2', 'session-3', 'session-8']);
    expect(collapsed.hiddenCount).toBe(4);
    expect(sidebarSessions(items.slice(0, 2), null, new Set()).visible).toHaveLength(2);
  });
});
