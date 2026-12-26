import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Folder, FolderOpen, FolderPlus, History, MessagesSquare, PanelLeftClose, Pin, RefreshCw, Search, Settings2, SquarePen, X } from 'lucide-react';
import { BrandMark } from './BrandMark';
import { InstanceBadge } from './InstanceIdentity';
import { LogoutButton } from './AuthGate';
import { SessionActionButtons, type SessionAction } from './SessionActionButtons';
import { ProjectActions, type ProjectAction } from './ProjectActions';
import { sidebarSessions } from '../sidebarSessions';
import type { Project, SessionSummary, WorkspaceScope } from '../../shared/types';
import { compareSessions } from '../../shared/session-order';

export function Sidebar({ exportingId = null, projects, sessions, selectedProjectId, selectedSessionId, runningSessionIds, forkingId, onSelectProject, onSelectSession, onSessionAction, onProjectAction, onNewProject, onNewSession, onOpenHistory, onRefresh, onClose, connected = false, refreshing = false, creating = false, onCollapse, permissionSessionIds = new Set<string>(), scope = 'project', onScopeChange, onSettings }: {
  exportingId?: string | null;
  scope?: WorkspaceScope;
  onScopeChange?: (scope: WorkspaceScope) => void;
  onSettings?: () => void;
  projects: Project[];
  sessions: SessionSummary[];
  selectedProjectId: string | null;
  selectedSessionId: string | null;
  runningSessionIds: Set<string>;
  forkingId: string | null;
  onSelectProject: (id: string) => void;
  onSelectSession: (id: string) => void;
  onSessionAction: (action: SessionAction, session: SessionSummary) => void;
  onProjectAction: (action: ProjectAction, project: Project) => void;
  onNewProject: () => void;
  onNewSession: () => void;
  onOpenHistory: () => void;
  onRefresh: () => void;
  onClose: () => void;
  connected?: boolean;
  refreshing?: boolean;
  creating?: boolean;
  onCollapse?: () => void;
  permissionSessionIds?: Set<string>;
}) {
  const [query, setQuery] = useState('');
  const search = query.trim().toLocaleLowerCase();
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(selectedProjectId ? [selectedProjectId] : []));
  const [showAllProjects, setShowAllProjects] = useState<Set<string>>(() => new Set());
  const [dailyExpanded, setDailyExpanded] = useState(false);
  const dailySessions = sessions.filter(session => session.scope === 'daily' && (!search || session.title.toLocaleLowerCase().includes(search))).sort(compareSessions);
  const activeIds = new Set([...runningSessionIds, ...permissionSessionIds, ...(forkingId ? [forkingId] : [])]);
  const dailyVisible = sidebarSessions(dailySessions, selectedSessionId, activeIds, Boolean(search) || dailyExpanded, 20).visible;
  const filteredProjects = projects.filter(project => !search || `${project.name} ${project.path}`.toLocaleLowerCase().includes(search) || sessions.some(session => session.projectId === project.id && session.title.toLocaleLowerCase().includes(search)));
  useEffect(() => {
    if (selectedProjectId) setExpanded(current => new Set([...current, selectedProjectId]));
  }, [selectedProjectId]);

  return (
    <aside className="sidebar">
      <div className="brand-row"><div className="brand"><BrandMark /><strong>Arvin</strong><InstanceBadge /></div><button type="button" className="icon-button desktop-only" onClick={onCollapse} aria-label="收起侧栏"><PanelLeftClose size={17} /></button><button type="button" className="icon-button mobile-only" onClick={onClose} aria-label="关闭侧栏"><X size={18} /></button></div>
      <div className="workspace-tabs" role="tablist" aria-label="工作区类型"><button type="button" role="tab" aria-selected={scope === 'daily'} onClick={() => { setQuery(''); onScopeChange?.('daily'); }}><MessagesSquare size={14} />日常</button><button type="button" role="tab" aria-selected={scope === 'project'} onClick={() => { setQuery(''); onScopeChange?.('project'); }}><Folder size={14} />项目</button></div>
      <button type="button" className="new-session-button" disabled={(scope === 'project' && !selectedProjectId) || creating} onClick={onNewSession}><SquarePen size={16} />{creating ? '正在新建…' : scope === 'daily' ? '新建日常会话' : '新建对话'}</button>
      <button type="button" className="history-button" aria-label="历史会话" onClick={onOpenHistory}><History size={15} />历史会话<kbd>⌘ / Ctrl K</kbd></button>
      <label className="sidebar-search"><Search size={14} /><input aria-label="筛选项目与会话" value={query} onChange={event => setQuery(event.target.value)} placeholder="筛选项目与会话…" />{query && <button className="icon-button" type="button" aria-label="清除筛选" onClick={() => setQuery('')}><X size={12} /></button>}</label>
      {scope === 'daily' ? <section className="sidebar-section project-tree-section"><div className="section-heading"><span>日常会话</span><span>{dailySessions.length}</span></div><div className="project-tree daily-session-list">{dailyVisible.map(session => <SessionActionButtons exportingId={exportingId} key={session.id} session={session} className={`session-row-wrap ${session.id === selectedSessionId ? 'active' : ''}`} running={runningSessionIds.has(session.id)} forking={forkingId === session.id} onAction={onSessionAction}><button type="button" className="session-row" aria-current={session.id === selectedSessionId ? 'page' : undefined} onClick={() => onSelectSession(session.id)}><span className={`session-dot ${runningSessionIds.has(session.id) ? 'running' : ''}`} /><span className="session-title">{session.title}</span>{session.pinned && <Pin className="row-pin" size={11} aria-label="已置顶会话" />}</button></SessionActionButtons>)}{!search && dailySessions.length > 20 && <button type="button" className="session-list-toggle" onClick={() => setDailyExpanded(value => !value)}>{dailyExpanded ? '收起会话' : `显示更多（${dailySessions.length - 20}）`}</button>}{!dailySessions.length && <p className="sidebar-empty">{search ? '没有匹配的日常会话' : '随时提问，无需选择项目'}</p>}</div></section> : <section className="sidebar-section project-tree-section">
        <div className="section-heading"><span>项目与会话</span><div><button type="button" className="icon-button" disabled={refreshing} onClick={onRefresh} title="刷新 Claude 历史" aria-label="刷新 Claude 历史"><RefreshCw size={14} className={refreshing ? 'spin' : ''} /></button><button type="button" className="icon-button" onClick={onNewProject} title="导入项目" aria-label="导入项目"><FolderPlus size={16} /></button></div></div>
        <div className="project-tree">
          {filteredProjects.map(project => {
            const projectMatches = `${project.name} ${project.path}`.toLocaleLowerCase().includes(search);
            const projectSessions = sessions.filter(session => session.projectId === project.id && (projectMatches || session.title.toLocaleLowerCase().includes(search)));
            const isExpanded = Boolean(search) || expanded.has(project.id);
            const showAll = showAllProjects.has(project.id);
            const collapsed = sidebarSessions(projectSessions, selectedSessionId, activeIds);
            const visible = search || showAll ? sidebarSessions(projectSessions, selectedSessionId, activeIds, true).visible : collapsed.visible;
            return (
              <section className="project-node" key={project.id}>
                <ProjectActions project={project} busy={sessions.some(session => session.projectId === project.id && activeIds.has(session.id))} creating={creating} onAction={onProjectAction}>
                <button type="button" aria-expanded={isExpanded} className={`project-row ${project.id === selectedProjectId ? 'active' : ''}`} onClick={() => { setExpanded(current => { const next = new Set(current); if (next.has(project.id)) next.delete(project.id); else next.add(project.id); return next; }); if (project.id !== selectedProjectId) onSelectProject(project.id); }} title={project.path}>
                  {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{isExpanded ? <FolderOpen size={15} /> : <Folder size={15} />}<span>{project.name}</span><span className="project-session-count">{project.pinned && <Pin size={11} aria-label="已置顶项目" />}{projectSessions.length}</span>
                </button>
                </ProjectActions>
                {isExpanded && (
                  <div className="nested-session-list">
                    {visible.map(session => (
                      <SessionActionButtons exportingId={exportingId} key={session.id} className={`session-row-wrap ${session.id === selectedSessionId ? 'active' : ''}`} session={session} running={runningSessionIds.has(session.id)} forking={forkingId === session.id} onAction={onSessionAction}>
                        <button type="button" className="session-row" aria-current={session.id === selectedSessionId ? 'page' : undefined} onClick={() => onSelectSession(session.id)} title={permissionSessionIds.has(session.id) ? `${session.title} · 等待确认` : session.title}>
                          <span className={`session-dot ${permissionSessionIds.has(session.id) ? 'waiting' : runningSessionIds.has(session.id) ? 'running' : ''}`} /><span className="session-title">{session.title}</span>{session.pinned && <Pin className="row-pin" size={11} aria-label="已置顶会话" />}
                        </button>
                      </SessionActionButtons>
                    ))}
                    {!search && collapsed.hiddenCount > 0 && <button type="button" className="session-list-toggle" aria-expanded={showAll} onClick={() => setShowAllProjects(current => { const next = new Set(current); if (next.has(project.id)) next.delete(project.id); else next.add(project.id); return next; })}>{showAll ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{showAll ? '收起会话' : `显示更多（${collapsed.hiddenCount}）`}</button>}
                    {projectSessions.length === 0 && <p className="sidebar-empty">暂无会话</p>}
                  </div>
                )}
              </section>
            );
          })}
          {projects.length === 0 && <p className="sidebar-empty">导入一个本地目录开始</p>}
          {projects.length > 0 && filteredProjects.length === 0 && <p className="sidebar-empty">没有匹配的项目或会话</p>}
        </div>
      </section>}
      <div className="sidebar-footer"><span className={`local-dot ${connected ? '' : 'offline'}`} /><span className="connection-label" title="仅表示工作台连接，不代表模型可用">{connected ? 'Arvin 工作台' : '重新连接中'}</span><span className="workspace-status" role="status">{permissionSessionIds.size > 0 ? `${permissionSessionIds.size} 待确认` : runningSessionIds.size > 0 ? `${runningSessionIds.size} 运行中` : connected ? '已连接' : '草稿已保留'}</span><button type="button" className="icon-button" aria-label="工作台设置" onClick={onSettings}><Settings2 size={16} /></button><LogoutButton /></div>
    </aside>
  );
}
