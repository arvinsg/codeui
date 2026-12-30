import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, BookOpen, Code2, FilePenLine, Folder, Lightbulb, Menu, MessageSquare, PanelLeftClose, PanelLeftOpen, Plus, ScanSearch, ShieldCheck, Terminal, WifiOff } from 'lucide-react';
import { BrandMark } from './components/BrandMark';
import { InstanceBadge, useInstanceTitle } from './components/InstanceIdentity';
import { api } from './api';
import { ChatView } from './components/ChatView';
import type { ChatScrollPositions } from './components/useChatScroll';
import { Composer, type ComposerAttachment } from './components/Composer';
import { HistoryDialog } from './components/HistoryDialog';
import { PermissionPanel } from './components/PermissionPanel';
import { ProjectDialog } from './components/ProjectDialog';
import type { ProjectAction } from './components/ProjectActions';
import { RemoveProjectDialog } from './components/RemoveProjectDialog';
import { RenameProjectDialog } from './components/RenameProjectDialog';
import type { SessionAction } from './components/SessionActionButtons';
import { DeleteSessionDialog, RenameSessionDialog } from './components/SessionDialogs';
import { Sidebar } from './components/Sidebar';
import { useChatController } from './useChatController';
import { useTheme } from './useTheme';
import { useSessionExport } from './useSessionExport';
import { ThemeMenu } from './components/ThemeMenu';
import { ConfigurationDialog } from './components/ConfigurationDialog';
import { EngineSwitchDialog } from './components/EngineSwitchDialog';
import type { AgentSettings, ImageAttachmentRef, ModelProfile, PermissionMode, Project, RunSelection, SessionSummary, WorkspaceScope } from '../shared/types';
import { draftSession, draftSessionId, isLocalDraft, visibleConversation } from './conversationDraft';
import { activeRunSelection, composerSettings, type ComposerSelection } from './runSelection';
import { compareSessions } from '../shared/session-order';
import './styles/global.css';
import './styles/app.css';
import './styles/chat.css';

const STARTERS = [
  { icon: ScanSearch, title: '了解这个项目', description: '梳理结构与关键流程', prompt: '请先阅读这个项目，介绍整体架构、关键入口与本地开发流程。暂时不要修改代码。' },
  { icon: ShieldCheck, title: '检查潜在问题', description: '定位风险，给出修复建议', prompt: '请检查当前项目的关键流程，优先找出能够复现的缺陷，并说明影响和修复方案。确认后再修改。' },
  { icon: Code2, title: '实现一个想法', description: '从需求到可验证的代码', prompt: '我想在这个项目中实现一个功能：' },
];
const DAILY_STARTERS = [
  { icon: BookOpen, title: '解释一个概念', description: '从直觉到例子', prompt: '请用简单的语言和例子解释：' },
  { icon: Lightbulb, title: '一起想一想', description: '梳理思路与不同选择', prompt: '我想和你讨论一个问题：' },
  { icon: FilePenLine, title: '润色一段文字', description: '表达更准确、更自然', prompt: '请帮我润色下面的文字：' },
];

const stored = <Value,>(key: string, fallback: Value): Value => {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; }
};

export default function App() {
  const sessionExport = useSessionExport();
  const [projects, setProjects] = useState<Project[]>([]);
  const [allSessions, setAllSessions] = useState<SessionSummary[]>([]);
  const [profiles, setProfiles] = useState<ModelProfile[]>([]);
  const [defaultProfile, setDefaultProfile] = useState('');
  const [selection, setSelection] = useState<ComposerSelection>({ sessionId: null });
  const [engineSwitch, setEngineSwitch] = useState<string | null>(null);
  const [draftDefaults, setDraftDefaults] = useState<Record<string, AgentSettings>>({});
  const sendingRequests = useRef(new Set<string>());
  const chatScrollPositions = useRef<ChatScrollPositions>(new Map());
  const [preparingIds, setPreparingIds] = useState(new Set<string>());
  const [scope, setScope] = useState<WorkspaceScope>('project');
  const selections = useRef<Partial<Record<WorkspaceScope, { projectId: string | null; sessionId: string | null }>>>(stored('arvin-scope-selections', {}));
  const [configurationTarget, setConfigurationTarget] = useState<Project | 'global' | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>(() => {
    try { const value = JSON.parse(sessionStorage.getItem('arvin-drafts') || '{}'); return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([, draft]) => typeof draft === 'string')) as Record<string, string> : {}; } catch { return {}; }
  });
  const [imageDrafts, setImageDrafts] = useState<Record<string, ComposerAttachment[]>>({});
  const [projectDialog, setProjectDialog] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<SessionSummary | null>(null);
  const [renameProjectTarget, setRenameProjectTarget] = useState<Project | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SessionSummary | null>(null);
  const [removeTarget, setRemoveTarget] = useState<Project | null>(null);
  const [forkingId, setForkingId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => stored('arvin-sidebar-collapsed', false));
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(false);
  const preferenceSaves = useRef(new Map<string, Promise<Awaited<ReturnType<typeof api.updateSession>>>>());
  const initialized = useRef(false);
  const [appError, setAppError] = useState('');
  const theme = useTheme();

  useEffect(() => {
    let active = true;
    void Promise.all([api.profiles(), api.projects(), api.allSessions()]).then(([profileResult, projectResult, sessionResult]) => {
      if (!active) return;
      setProjects(projectResult.projects);
      setAllSessions(sessionResult.sessions);
      setProfiles(profileResult.profiles);
      setDefaultProfile(profileResult.defaultProfile);
      const saved = stored<{ projectId?: string; sessionId?: string; scope?: WorkspaceScope }>('arvin-selection', {});
      const previous = sessionResult.sessions.find(session => session.id === saved.sessionId);
      const nextScope = previous ? previous.projectId ? 'project' : 'daily' : saved.scope || (projectResult.projects.length ? 'project' : 'daily');
      const firstProject = projectResult.projects.find(project => project.id === (previous?.projectId || saved.projectId)) || projectResult.projects[0];
      setScope(nextScope);
      setProjectId(nextScope === 'project' ? firstProject?.id || null : null);
      const localId = draftSessionId(nextScope === 'daily' ? null : firstProject?.id || null);
      setSessionId((nextScope === 'daily' || firstProject) && (saved.sessionId === localId || (previous && !visibleConversation(previous, drafts[previous.id]))) ? localId : previous?.id || sessionResult.sessions.find(session => session.projectId === (nextScope === 'daily' ? null : firstProject?.id) && visibleConversation(session, drafts[session.id]))?.id || null);
      initialized.current = true;
    }).catch(cause => setAppError(cause instanceof Error ? cause.message : String(cause)));
    return () => { active = false; };
  }, []);

  const savedSession = allSessions.find(session => session.id === sessionId) || null;
  const selectedProject = scope === 'project' ? projects.find(project => project.id === (savedSession?.projectId || projectId)) || null : null;
  const newConversation = isLocalDraft(sessionId);
  const selectedSession = newConversation && (scope === 'daily' || selectedProject) ? draftSession(selectedProject, draftDefaults[sessionId!]) : savedSession;
  useInstanceTitle(selectedSession?.title || selectedProject?.name || (scope === 'daily' ? '日常会话' : 'Arvin UI'));

  useEffect(() => {
    if (initialized.current) {
      selections.current[scope] = { projectId, sessionId };
      try { localStorage.setItem('arvin-selection', JSON.stringify({ scope, projectId, sessionId })); localStorage.setItem('arvin-scope-selections', JSON.stringify(selections.current)); } catch {}
    }
  }, [scope, projectId, sessionId]);
  useEffect(() => { try { sessionStorage.setItem('arvin-drafts', JSON.stringify(drafts)); } catch {} }, [drafts]);
  useEffect(() => { try { localStorage.setItem('arvin-sidebar-collapsed', JSON.stringify(sidebarCollapsed)); } catch {} }, [sidebarCollapsed]);
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setHistoryOpen(value => !value); }
      if ((event.metaKey || event.ctrlKey) && event.key === '\\') { event.preventDefault(); setSidebarCollapsed(value => !value); }
      if (event.key === 'Escape') { setSidebarOpen(false); }
    };
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  }, []);


  const onSessionUpdated = useCallback((updated: SessionSummary) => {
    setAllSessions(current => current.map(session => session.id === updated.id ? { ...session, ...updated, pinned: session.pinned } : session).sort(compareSessions));
  }, []);
  const onSendAccepted = useCallback((id: string, text: string, attachments?: ImageAttachmentRef[]) => {
    setDrafts(current => ({ ...current, [id]: current[id]?.trim() === text ? '' : current[id] }));
    if (attachments?.length) {
      setImageDrafts(current => {
        const pending = current[id];
        if (!pending || pending.length !== attachments.length) return current;
        pending.forEach(attachment => URL.revokeObjectURL(attachment.previewUrl));
        const next = { ...current };
        delete next[id];
        return next;
      });
    }
  }, []);
  const chat = useChatController(newConversation ? null : sessionId, onSessionUpdated, onSendAccepted);
  useEffect(() => {
    if (!initialized.current) return;
    const ids = new Set(allSessions.map(session => session.id));
    for (const id of preparingIds) ids.add(id);
    chat.retainSessions(ids);
    if (sessionId && !isLocalDraft(sessionId) && !ids.has(sessionId)) setSessionId(null);
  }, [allSessions, sessionId, preparingIds, chat.retainSessions]);
  const runningSessionIds = useMemo(() => new Set(Object.entries(chat.state).filter(([, view]) => view.running).map(([id]) => id)), [chat.state]);
  const visibleSessions = allSessions.filter(session => visibleConversation(session, drafts[session.id], Boolean(chat.state[session.id]?.running || chat.state[session.id]?.messages.length || chat.state[session.id]?.runError || chat.sendingIds.has(session.id) || preparingIds.has(session.id)))).map(session => ({ ...session, projectName: projects.find(project => project.id === session.projectId)?.name || session.projectName }));

  const updateSession = (id: string, input: Parameters<typeof api.updateSession>[1]) => {
    const previous = preferenceSaves.current.get(id) || Promise.resolve();
    const save = previous.catch(() => undefined).then(() => api.updateSession(id, input)).then(result => {
      setAllSessions(current => current.map(session => {
        if (session.id !== id) return session;
        const configurationError = session.configurationError?.startsWith('此会话的执行引擎与所选模型不匹配') ? undefined : session.configurationError;
        return { ...session, configurationError, ...result.session };
      }).sort(compareSessions));
      return result;
    });
    preferenceSaves.current.set(id, save);
    const clearPending = () => { if (preferenceSaves.current.get(id) === save) preferenceSaves.current.delete(id); };
    void save.then(clearPending, clearPending);
    return save;
  };

  const chooseForRun = (input: RunSelection) => {
    setSelection(current => ({ ...(current.sessionId === sessionId ? current : {}), sessionId, ...input }));
  };
  useEffect(() => {
    setSelection(current => current.sessionId !== sessionId ? { sessionId } : current.profile && !profiles.some(profile => profile.name === current.profile) ? { ...current, profile: undefined } : current);
  }, [sessionId, profiles]);

  const selectProject = (id: string) => {
    setScope('project');
    setProjectId(id);
    setSessionId(visibleSessions.find(session => session.projectId === id)?.id || null);
    setSidebarOpen(false);
  };

  const createSession = (project = selectedProject) => {
    if ((!project && scope !== 'daily') || creating) return;
    setSessionId(draftSessionId(project?.id || null));
    setProjectId(project?.id || null);
    setScope(project ? 'project' : 'daily');
    setSidebarOpen(false);
    setAppError('');
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.composer-card textarea')?.focus());
  };

  const chooseProfile = (name: string) => {
    const profile = profiles.find(entry => entry.name === name);
    const bound = selectedSession?.engine ?? (selectedSession?.hasTranscript ? 'claude' : undefined);
    if (bound && bound !== (profile?.engine || 'claude')) { setEngineSwitch(name); return; }
    chooseForRun({ profile: name, ...(profile?.engine === 'antigravity' || profile?.engine === 'codex' ? { effort: 'default' } : {}) });
    if (selectedSession && !newConversation) {
      const id = selectedSession.id;
      void updateSession(id, { lastProfile: name }).then(() => {
        setSelection(current => current.sessionId === id && current.profile === name ? { ...current, profile: undefined } : current);
      }).catch(cause => setAppError(`模型选择未保存：${cause instanceof Error ? cause.message : String(cause)}`));
    }
  };
  const choosePermission = (mode: PermissionMode | undefined) => {
    const permissionMode = mode ?? null;
    const confirmFullAccess = mode === 'bypassPermissions' ? true : undefined;
    chooseForRun({ permissionMode, confirmFullAccess });
    if (selectedSession && !newConversation) {
      const id = selectedSession.id;
      void updateSession(id, { lastPermissionMode: permissionMode, confirmFullAccess }).then(() => {
        setSelection(current => {
          if (preferenceSaves.current.has(id) || current.sessionId !== id || current.permissionMode !== permissionMode) return current;
          const { permissionMode: _permissionMode, confirmFullAccess: _confirmFullAccess, ...remaining } = current;
          return remaining;
        });
      }).catch(cause => setAppError(`权限选择未保存：${cause instanceof Error ? cause.message : String(cause)}`));
    }
  };
  const switchEngine = () => {
    if (!engineSwitch || !selectedSession) return;
    const target = draftSessionId(selectedSession.projectId);
    setDrafts(current => ({ ...current, [target]: current[target]?.trim() ? current[target] : current[selectedSession.id] || '' }));
    createSession(selectedProject);
    setSelection({ sessionId: target, profile: engineSwitch, effort: 'default' });
    setEngineSwitch(null);
  };

  const openHistorySession = (session: SessionSummary) => {
    setScope(session.projectId ? 'project' : 'daily');
    setProjectId(session.projectId);
    setSessionId(session.id);
    setSidebarOpen(false);
  };

  const switchScope = (next: WorkspaceScope) => {
    if (scope === next) return;
    const saved = selections.current[next];
    const previous = visibleSessions.find(session => session.id === saved?.sessionId && (session.projectId ? 'project' : 'daily') === next);
    const nextProject = next === 'project' ? projects.find(project => project.id === (previous?.projectId || saved?.projectId)) || projects[0] : null;
    setScope(next);
    setProjectId(nextProject?.id || null);
    const localId = draftSessionId(nextProject?.id || null);
    setSessionId((next === 'daily' || nextProject) && saved?.sessionId === localId ? localId : previous?.id || visibleSessions.find(session => session.projectId === (next === 'daily' ? null : nextProject?.id))?.id || null);
  };

  const configurationRevision = useRef(0);
  const reloadConfiguration = useCallback(async (draftTarget?: string) => {
    const revision = ++configurationRevision.current;
    const [profileResult, sessionResult, defaultsResult] = await Promise.all([api.profiles(), api.allSessions(), draftTarget ? api.settings(draftTarget) : undefined]);
    if (revision === configurationRevision.current) {
      setProfiles(profileResult.profiles);
      setDefaultProfile(profileResult.defaultProfile);
      setAllSessions(sessionResult.sessions);
      if (defaultsResult) setDraftDefaults(current => ({ ...current, [draftSessionId(draftTarget === 'daily' ? null : draftTarget!)]: defaultsResult.settings }));
    }
    return { profiles: profileResult.profiles, sessions: sessionResult.sessions, settings: defaultsResult?.settings };
  }, []);
  useEffect(() => {
    const reload = () => { if (document.visibilityState === 'visible') void reloadConfiguration(newConversation ? projectId || 'daily' : undefined).catch(cause => setAppError(cause instanceof Error ? cause.message : String(cause))); };
    window.addEventListener('focus', reload);
    document.addEventListener('visibilitychange', reload);
    const timer = window.setInterval(reload, 60_000);
    if (sessionId || configurationTarget) reload();
    return () => { window.clearInterval(timer); window.removeEventListener('focus', reload); document.removeEventListener('visibilitychange', reload); };
  }, [sessionId, projectId, newConversation, configurationTarget, reloadConfiguration]);

  const importProject = async (path: string) => {
    const result = await api.importProject(path);
    const [refreshedProjects, refreshedSessions] = await Promise.all([api.projects(), api.allSessions()]);
    setProjects(refreshedProjects.projects);
    setAllSessions(refreshedSessions.sessions);
    setProjectId(result.project.id);
    setScope('project');
    setSessionId(refreshedSessions.sessions.find(session => session.projectId === result.project.id && visibleConversation(session, drafts[session.id]))?.id || null);
    setProjectDialog(false);
  };

  const refreshProjects = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const projectResult = await api.refreshProjects();
      const sessionResult = await api.allSessions();
      setProjects(projectResult.projects);
      setAllSessions(sessionResult.sessions);
      const nextProject = projectResult.projects.find(project => project.id === projectId) || projectResult.projects[0];
      if (scope === 'project' && nextProject?.id !== projectId) setProjectId(nextProject?.id || null);
      if (sessionId && !(newConversation && (scope === 'daily' || nextProject?.id === projectId)) && !sessionResult.sessions.some(session => session.id === sessionId)) {
        setSessionId(sessionResult.sessions.find(session => session.projectId === (scope === 'daily' ? null : nextProject?.id) && visibleConversation(session, drafts[session.id]))?.id || null);
      }
    } catch (cause) { setAppError(cause instanceof Error ? cause.message : String(cause)); } finally { setRefreshing(false); }
  };

  const forkSession = async (source: SessionSummary) => {
    setForkingId(source.id);
    try {
      const result = await api.forkSession(source.id);
      const forked = { ...result.session, projectName: source.projectName, projectPath: source.projectPath };
      setAllSessions(current => [forked, ...current].sort(compareSessions));
      setProjectId(forked.projectId);
      setScope(forked.projectId ? 'project' : 'daily');
      setSessionId(forked.id);
      setHistoryOpen(false);
      setAppError('');
    } catch (cause) { setAppError(cause instanceof Error ? cause.message : String(cause)); } finally { setForkingId(null); }
  };

  const handleSessionAction = (action: SessionAction, session: SessionSummary) => {
    if (action === 'export') { void sessionExport.exportSession(session); return; }
    if (action === 'pin') {
      void updateSession(session.id, { pinned: !session.pinned }).then(() => setAppError('')).catch(cause => setAppError(cause instanceof Error ? cause.message : String(cause)));
      return;
    }
    setHistoryOpen(false);
    if (action === 'rename') setRenameTarget(session);
    else if (action === 'delete') setDeleteTarget(session);
    else void forkSession(session);
  };

  const renameSession = async (title: string) => {
    if (!renameTarget) return;
    await updateSession(renameTarget.id, { title });
    setRenameTarget(null);
  };

  const deleteSession = async () => {
    if (!deleteTarget) return;
    await api.deleteSession(deleteTarget.id);
    const remaining = allSessions.filter(session => session.id !== deleteTarget.id);
    setAllSessions(remaining);
    if (sessionId === deleteTarget.id) setSessionId(remaining.find(session => session.projectId === deleteTarget.projectId && visibleConversation(session, drafts[session.id]))?.id || null);
    setDeleteTarget(null);
  };

  const updateProject = async (id: string, input: Parameters<typeof api.updateProject>[1]) => {
    const result = await api.updateProject(id, input);
    setProjects(current => current.map(item => item.id === id ? result.project : item).sort((first, second) => result.projects.findIndex(item => item.id === first.id) - result.projects.findIndex(item => item.id === second.id)));
  };

  const renameProject = async (name: string) => {
    if (!renameProjectTarget) return;
    await updateProject(renameProjectTarget.id, { name });
    setRenameProjectTarget(null);
  };

  const handleProjectAction = (action: ProjectAction, project: Project) => {
    if (action === 'new') void createSession(project);
    else if (action === 'rename') setRenameProjectTarget(project);
    else if (action === 'settings') setConfigurationTarget(project);
    else if (action === 'remove') setRemoveTarget(project);
    else void updateProject(project.id, { pinned: !project.pinned }).catch(cause => setAppError(cause instanceof Error ? cause.message : String(cause)));
  };

  const removeProject = async () => {
    if (!removeTarget) return;
    await api.removeProject(removeTarget.id);
    const remainingProjects = projects.filter(project => project.id !== removeTarget.id);
    const remainingSessions = allSessions.filter(session => session.projectId !== removeTarget.id);
    setProjects(current => current.filter(project => project.id !== removeTarget.id));
    setAllSessions(current => current.filter(session => session.projectId !== removeTarget.id));
    if (selectedProject?.id === removeTarget.id) {
      const nextProject = remainingProjects[0];
      setProjectId(nextProject?.id || null);
      setSessionId(remainingSessions.find(session => session.projectId === nextProject?.id && visibleConversation(session, drafts[session.id]))?.id || null);
    }
    setRemoveTarget(null);
  };

  const send = async () => {
    if (!sessionId || !selectedSession || sendingRequests.current.has(sessionId)) return;
    const text = (drafts[sessionId] || '').trim();
    const draftImages = imageDrafts[sessionId] || [];
    if (!text && !draftImages.length) return;
    sendingRequests.current.add(sessionId);
    setPreparingIds(current => new Set([...current, sessionId]));
    const selected = { ...selection };
    let targetId = sessionId;
    if (newConversation) setCreating(true);
    try {
      const title = selectedSession.title === '新会话' ? (text || '图片消息').replace(/\s+/g, ' ').slice(0, 48) : undefined;
      let pending;
      do {
        pending = preferenceSaves.current.get(sessionId);
        await pending?.catch(() => undefined);
      } while (preferenceSaves.current.has(sessionId) && pending !== preferenceSaves.current.get(sessionId));
      const fresh = await reloadConfiguration(newConversation ? selectedSession.projectId || 'daily' : undefined);
      const runSelection = activeRunSelection(selected, sessionId, fresh.profiles);
      if (newConversation) {
        if (!fresh.profiles.some(profile => profile.name === (runSelection.profile || fresh.settings?.profile))) throw new Error('请先在左下角设置中添加并选择有效的默认模型');
        const result = selectedSession.projectId ? await api.createSession(selectedSession.projectId) : await api.createDailySession();
        const created = { ...result.session, projectName: selectedSession.projectName, projectPath: selectedSession.projectPath };
        targetId = created.id;
        sendingRequests.current.add(targetId);
        setPreparingIds(current => new Set([...current, targetId]));
        configurationRevision.current += 1;
        setAllSessions(current => [created, ...current.filter(session => session.id !== targetId)].sort(compareSessions));
        setDrafts(current => { const next = { ...current, [targetId]: current[sessionId] ?? text }; delete next[sessionId]; return next; });
        setImageDrafts(current => { const next = { ...current, [targetId]: current[sessionId] || draftImages }; delete next[sessionId]; return next; });
        setSelection(current => current.sessionId === sessionId ? { ...current, sessionId: targetId } : current);
        setSessionId(current => current === sessionId ? targetId : current);
        const previous = selections.current[scope];
        if (previous?.sessionId === sessionId) selections.current[scope] = { ...previous, sessionId: targetId };
      } else if (!fresh.sessions.some(session => session.id === sessionId)) throw new Error('会话不存在或项目已移除');
      const uploaded = await Promise.all(draftImages.map(attachment => api.uploadAttachment(targetId, attachment.file)));
      await chat.sendChat({ sessionId: targetId, text, attachments: uploaded, title, ...runSelection });
      setAppError('');
    } catch (cause) { setAppError(cause instanceof Error ? cause.message : String(cause)); }
    finally { sendingRequests.current.delete(sessionId); sendingRequests.current.delete(targetId); setPreparingIds(current => { const next = new Set(current); next.delete(sessionId); next.delete(targetId); return next; }); if (newConversation) setCreating(false); }
  };

  const displayedSettings = selectedSession ? composerSettings(selectedSession, selection, profiles) : null;
  const displayedEngine = selectedSession?.engine || profiles.find(profile => profile.name === displayedSettings?.profile)?.engine || 'claude';
  const overrideProfile = selectedSession && selection.sessionId === selectedSession.id ? profiles.find(profile => profile.name === selection.profile) : undefined;
  const compatibleOverride = selectedSession && selectedSession.configurationError?.startsWith('此会话的执行引擎与所选模型不匹配') && overrideProfile && (overrideProfile.engine || 'claude') === selectedSession.engine;
  const renderComposer = (hero = false) => selectedSession ? (
    <>{selectedSession.configurationError && !compatibleOverride && <div className="configuration-warning" role="alert">{selectedSession.configurationError}。<button type="button" className="settings-back" onClick={() => setConfigurationTarget('global')}>打开模型配置</button></div>}
    <Composer
      key={selectedSession.id}
      projectId={selectedSession.projectId}
      value={drafts[selectedSession.id] || ''} onChange={value => setDrafts(current => ({ ...current, [selectedSession.id]: value }))}
      attachments={imageDrafts[selectedSession.id] || []} onAttachmentsChange={attachments => setImageDrafts(current => ({ ...current, [selectedSession.id]: attachments }))}
      profiles={profiles} profile={displayedSettings!.profile} effort={displayedSettings!.effort} daily={scope === 'daily'}
      onProfileChange={chooseProfile} onEffortChange={effort => chooseForRun({ effort: effort === selectedSession.effort ? undefined : effort })}
      permissionMode={selection.sessionId === selectedSession.id && Object.hasOwn(selection, 'permissionMode') ? selection.permissionMode : selectedSession.lastPermissionMode} defaultPermissionMode={selectedSession.defaultPermissionMode ?? selectedSession.permissionMode}
      onPermissionChange={choosePermission}
      onSend={() => void send()} onAbort={() => chat.abort(selectedSession.id)} running={chat.view.running} connected={chat.connected}
      autoFocus={hero} hero={hero}
      sending={chat.sendingIds.has(selectedSession.id) || preparingIds.has(selectedSession.id)} disabled={(!newConversation && !chat.view.loaded) || !profiles.some(profile => profile.name === displayedSettings!.profile)}
    /></>
  ) : null;
  const blankSession = selectedSession && (newConversation || (chat.view.loaded && chat.view.messages.length === 0 && !chat.view.running && !chat.view.runError));

  const exportNotice = sessionExport.notice && <div className="export-notice" role={sessionExport.notice.error ? 'alert' : 'status'}><span>{sessionExport.notice.message}</span><button type="button" className="button secondary" onClick={sessionExport.exportingId ? sessionExport.cancel : sessionExport.dismiss}>{sessionExport.exportingId ? '取消导出' : '关闭提示'}</button></div>;

  return (
    <div className={`app-shell ${sidebarCollapsed ? 'sidebar-collapsed' : ''}`}>
      {sidebarOpen && <button className="sidebar-scrim" aria-label="关闭侧栏" onClick={() => setSidebarOpen(false)} />}
      <div className={`sidebar-seat ${sidebarOpen ? 'open' : ''}`}>
        <Sidebar
          exportingId={sessionExport.exportingId}
          scope={scope} onScopeChange={switchScope} onSettings={() => setConfigurationTarget('global')}
          projects={projects} sessions={visibleSessions} selectedProjectId={selectedProject?.id || null} selectedSessionId={sessionId}
          runningSessionIds={runningSessionIds} forkingId={forkingId}
          onProjectAction={handleProjectAction}
          onSelectProject={selectProject} onSelectSession={id => { const session = allSessions.find(item => item.id === id); if (session) openHistorySession(session); }} onSessionAction={handleSessionAction}
          onNewProject={() => setProjectDialog(true)} onNewSession={() => void createSession()} onOpenHistory={() => setHistoryOpen(true)} onRefresh={() => void refreshProjects()} onClose={() => setSidebarOpen(false)}
          connected={chat.connected} refreshing={refreshing} creating={creating} onCollapse={() => setSidebarCollapsed(true)} permissionSessionIds={new Set(Object.entries(chat.state).filter(([, view]) => view.permissions.length > 0).map(([id]) => id))}
        />
      </div>
      <main className="main-panel">
        <header className="topbar">
          <button type="button" className="icon-button mobile-menu" onClick={() => setSidebarOpen(true)} aria-label="打开侧栏"><Menu size={19} /></button>
          <button type="button" className="icon-button desktop-sidebar-toggle" onClick={() => setSidebarCollapsed(value => !value)} aria-label={sidebarCollapsed ? '展开侧栏' : '收起侧栏'}>{sidebarCollapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}</button>
          <div className="topbar-title"><strong>{selectedSession?.title || selectedProject?.name || (scope === 'daily' ? '日常会话' : 'Arvin UI')}</strong><span title={selectedProject?.path}>{scope === 'daily' ? <MessageSquare size={12} /> : <Folder size={12} />}{scope === 'daily' ? '日常 · 无工具' : selectedProject?.name || '工作空间'}<span className="breadcrumb-divider">/</span>{displayedEngine === 'codex' ? 'Codex' : displayedEngine === 'antigravity' ? 'Antigravity' : 'Claude Code'}</span></div>
          <div className="topbar-actions"><InstanceBadge className="instance-topbar" />{chat.view.running && <span className="running-badge"><span />运行中</span>}<ThemeMenu preference={theme.preference} onChange={theme.setPreference} /></div>
        </header>
        {!chat.connected && <div className="connection-banner" role="status"><WifiOff size={14} />正在连接工作台服务 · 草稿会保留，任务不会自动重发</div>}
        {(appError || chat.error) && <div className="error-banner" role="alert">{appError || chat.error}<button type="button" onClick={() => { setAppError(''); chat.clearError(); }} aria-label="关闭错误">×</button></div>}
        {chat.sendNotice && <div className="send-status-banner" role="status"><span>{chat.sendNotice.message}</span><button type="button" disabled={chat.checkingSend || !chat.connected} onClick={chat.checkSendStatus}>{chat.checkingSend ? '正在核对…' : '检查发送状态'}</button></div>}
        {selectedSession ? (
          blankSession ? <div className="new-chat-layout"><div className="new-chat-inner"><div className="new-chat-heading"><span className="workspace-eyebrow">{scope === 'daily' ? <MessageSquare size={14} /> : <Terminal size={14} />}{scope === 'daily' ? '一个轻松交流的空间' : '你的本地编码工作台'}</span><h1>{scope === 'daily' ? '今天，想聊点什么？' : '今天，想构建什么？'}</h1><p>{scope === 'daily' ? '不必关联项目，随时提问、讨论或整理想法。' : '从一个想法开始，让所选模型帮你完成。'}</p></div><div className="workspace-chip" title={selectedProject?.path}>{scope === 'daily' ? <MessageSquare size={14} /> : <Folder size={14} />}{selectedProject?.name || '日常会话'}<span>{scope === 'daily' ? '无文件、终端和联网工具' : '本地项目'}</span></div>{renderComposer(true)}<div className="starter-grid">{(scope === 'daily' ? DAILY_STARTERS : STARTERS).map(starter => <button key={starter.title} type="button" className="starter-card" onClick={() => { setDrafts(current => ({ ...current, [selectedSession.id]: starter.prompt })); document.querySelector<HTMLTextAreaElement>('.composer-card textarea')?.focus(); }}><starter.icon size={18} /><strong>{starter.title}</strong><span>{starter.description}</span><ArrowUpRight size={14} className="starter-arrow" /></button>)}</div></div></div> : <>
            <ChatView sessionId={selectedSession.id} view={chat.view} positions={chatScrollPositions.current} onLoadOlder={() => void chat.loadOlder(selectedSession.id)} onRetry={() => void chat.reload(selectedSession.id)} />
            <div className="composer-region">
              {chat.view.permissions[0] && <PermissionPanel key={chat.view.permissions[0].requestId} disabled={!chat.connected} request={chat.view.permissions[0]} onRespond={(allow, updatedInput) => chat.respondPermission(selectedSession.id, chat.view.permissions[0].requestId, allow, updatedInput)} />}
              {renderComposer()}
            </div>
          </>
        ) : <div className="welcome-panel"><BrandMark size={56} className="welcome-brand" /><span className="workspace-eyebrow">LOCAL FIRST · CLAUDE CODE</span><h1>{scope === 'daily' ? '随时聊，不必先选项目。' : selectedProject ? `在 ${selectedProject.name} 中开始构建` : '你的项目，你的模型，你的工作台。'}</h1><p>{scope === 'daily' ? '日常问答与项目工作分开保存。此空间不提供文件、命令和联网工具。' : selectedProject ? '对话、代码和工具调用，集中在一个专注的空间。沿用你的 CLI 模型与环境配置。' : '连接本地项目，沿用 Claude Code 的模型、环境变量和权限配置。'}</p><button type="button" className="button primary welcome-action" disabled={creating} onClick={() => selectedProject || scope === 'daily' ? void createSession() : setProjectDialog(true)}><Plus size={16} />{selectedProject || scope === 'daily' ? '新建对话' : '导入项目'}</button><div className="welcome-footnote">在服务所在机器运行 · 模型请求发往你配置的服务商</div></div>}
      </main>
      {projectDialog && <ProjectDialog onClose={() => setProjectDialog(false)} onImport={importProject} />}
      {engineSwitch && <EngineSwitchDialog profile={engineSwitch} onClose={() => setEngineSwitch(null)} onConfirm={switchEngine} />}
      {historyOpen && <HistoryDialog exportNotice={exportNotice} exportingId={sessionExport.exportingId} sessions={visibleSessions} actionError={appError} onClose={() => setHistoryOpen(false)} onOpen={openHistorySession} onAction={handleSessionAction} runningSessionIds={runningSessionIds} forkingId={forkingId} />}
      {!historyOpen && exportNotice}
      {removeTarget && <RemoveProjectDialog project={removeTarget} sessionCount={allSessions.filter(session => session.projectId === removeTarget.id).length} onClose={() => setRemoveTarget(null)} onConfirm={removeProject} />}
      {renameTarget && <RenameSessionDialog session={renameTarget} onClose={() => setRenameTarget(null)} onSave={renameSession} />}
      {renameProjectTarget && <RenameProjectDialog project={renameProjectTarget} onClose={() => setRenameProjectTarget(null)} onSave={renameProject} />}
      {deleteTarget && <DeleteSessionDialog session={deleteTarget} onClose={() => setDeleteTarget(null)} onConfirm={deleteSession} />}
      {configurationTarget && <ConfigurationDialog initialTab={configurationTarget === 'global' ? 'profiles' : 'project'} project={configurationTarget === 'global' ? selectedProject : projects.find(project => project.id === configurationTarget.id) || configurationTarget} profiles={profiles} defaultProfile={defaultProfile} onClose={() => setConfigurationTarget(null)} onSaved={async () => { await reloadConfiguration(newConversation ? projectId || 'daily' : undefined); }} />}
    </div>
  );
}
