import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { JsonFile } from './json-file.js';
import { compareSessions } from '../shared/session-order.js';
import type { DiscoveredSession } from './transcript.js';
import type { AgentEngine, Project, ProjectPreferences, SessionPreferences, SessionMetadata } from '../shared/types.js';

export type SessionRecord = SessionMetadata & { projectPath: string; jsonlPath: string | null; cliSessionId?: string; isEmpty?: boolean };
type StoredProject = Project & { archived: boolean; createdAt: string; updatedAt: string };
type StoredSession = Omit<SessionRecord, 'isEmpty'> & { titleOverridden: boolean };
export type AppState = { version: 2; projects: StoredProject[]; sessions: StoredSession[]; deletedSessionIds: string[] };

const normalizedPath = (directory: string): string => {
  try { return fs.realpathSync(directory); } catch { return path.resolve(directory); }
};
const projectIdForPath = (directory: string) => createHash('sha256').update(directory).digest('hex').slice(0, 16);
const toProject = ({ id, name, path: directory, pinned }: StoredProject): Project => ({ id, name, path: directory, pinned });
const toSession = ({ titleOverridden, ...session }: StoredSession): SessionRecord => ({ ...session, isEmpty: !titleOverridden && !session.pinned && !session.jsonlPath && !session.cliSessionId && session.title === '新会话' });
function validateState(value: unknown): asserts value is AppState {
  const state = value as AppState;
  if (!state || state.version !== 2 || !Array.isArray(state.projects) || !Array.isArray(state.sessions) || !Array.isArray(state.deletedSessionIds)) throw new Error('状态结构无效');
  const projectIds = new Set<string>();
  for (const project of state.projects) {
    if (!project || typeof project.id !== 'string' || projectIds.has(project.id) || !path.isAbsolute(project.path) || typeof project.name !== 'string' || typeof project.archived !== 'boolean' || typeof project.pinned !== 'boolean' || typeof project.updatedAt !== 'string') throw new Error('项目记录无效');
    projectIds.add(project.id);
  }
  const sessionIds = new Set<string>();
  for (const session of state.sessions) {
    if (!session || typeof session.id !== 'string' || sessionIds.has(session.id) || !path.isAbsolute(session.projectPath) || typeof session.title !== 'string' || typeof session.titleOverridden !== 'boolean' || typeof session.pinned !== 'boolean' || typeof session.updatedAt !== 'string' || typeof session.createdAt !== 'string' || ['profile', 'effort', 'permissionMode', 'settingsMode'].some(key => key in session) || (session.jsonlPath !== null && typeof session.jsonlPath !== 'string')) throw new Error('会话记录无效');
    if (session.scope === 'daily' ? session.projectId !== null : session.scope !== 'project' || !projectIds.has(session.projectId || '')) throw new Error('会话项目无效');
    sessionIds.add(session.id);
    if (session.engine !== undefined && !['claude', 'antigravity', 'codex'].includes(session.engine)) throw new Error('会话执行引擎无效');
    if (session.lastProfile !== undefined && (typeof session.lastProfile !== 'string' || !session.lastProfile.trim() || session.lastProfile.length > 80)) throw new Error('会话模型名称无效');
    if (session.lastPermissionMode !== undefined && (session.scope === 'daily' || !['default', 'acceptEdits', 'plan', 'bypassPermissions'].includes(session.lastPermissionMode))) throw new Error('会话权限无效');
    if (session.cliSessionId !== undefined && (!['antigravity', 'codex'].includes(session.engine || '') || typeof session.cliSessionId !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(session.cliSessionId))) throw new Error('Agent 会话 ID 无效');
  }
  if (!state.deletedSessionIds.every(id => typeof id === 'string' && !sessionIds.has(id))) throw new Error('已删除会话记录无效');
}

export class AppStore {
  private readonly file: JsonFile<AppState>;

  constructor(filePath = config.statePath) {
    this.file = new JsonFile(filePath, { version: 2, projects: [], sessions: [], deletedSessionIds: [] }, validateState);
  }

  close(): void {}

  private visible(session: StoredSession, state: AppState): boolean {
    return session.scope === 'daily' || state.projects.some(project => project.id === session.projectId && !project.archived);
  }

  importProject(directory: string, name?: string): Project {
    const state = this.file.read();
    const projectPath = normalizedPath(directory);
    let project = state.projects.find(entry => entry.path === projectPath);
    const now = new Date().toISOString();
    if (project) { project.archived = false; project.updatedAt = now; if (name?.trim()) project.name = name.trim(); }
    else { project = { id: projectIdForPath(projectPath), path: projectPath, name: name?.trim() || path.basename(projectPath), pinned: false, archived: false, createdAt: now, updatedAt: now }; state.projects.push(project); }
    this.file.write(state);
    return toProject(project);
  }

  ensureDiscoveredProject(directory: string): Project {
    const projectPath = normalizedPath(directory);
    const existing = this.file.read().projects.find(project => project.path === projectPath);
    return existing ? toProject(existing) : this.importProject(projectPath);
  }

  getProject(id: string, includeArchived = false): Project | null {
    const project = this.file.read().projects.find(entry => entry.id === id && (includeArchived || !entry.archived));
    return project ? toProject(project) : null;
  }

  listProjects(): Project[] {
    return this.file.read().projects.filter(project => !project.archived).sort((first, second) => Number(second.pinned) - Number(first.pinned) || second.updatedAt.localeCompare(first.updatedAt) || first.name.localeCompare(second.name)).map(toProject);
  }

  updateProject(id: string, input: ProjectPreferences): Project {
    const state = this.file.read();
    const project = state.projects.find(entry => entry.id === id && !entry.archived);
    if (!project) throw new Error('Project not found');
    if (input.name !== undefined) project.name = input.name.trim();
    if (input.pinned !== undefined) project.pinned = input.pinned;
    this.file.write(state);
    return toProject(project);
  }

  archiveProject(id: string): void {
    const state = this.file.read();
    const project = state.projects.find(entry => entry.id === id && !entry.archived);
    if (!project) throw new Error('Project not found');
    project.archived = true;
    this.file.write(state);
  }

  listArchivedProjectPaths(): Set<string> { return new Set(this.file.read().projects.filter(project => project.archived).map(project => project.path)); }

  listHiddenSessionIds(): Set<string> {
    const state = this.file.read();
    return new Set([...state.deletedSessionIds, ...state.sessions.filter(session => !this.visible(session, state)).map(session => session.id)]);
  }

  createSession(projectId: string | null, input: SessionPreferences = {}, sessionId?: string, dailyDirectory?: string): SessionRecord {
    const state = this.file.read();
    const project = state.projects.find(entry => entry.id === projectId && !entry.archived);
    if (projectId !== null && !project) throw new Error('Project not found');
    const id = sessionId || randomUUID();
    if (state.sessions.some(session => session.id === id) || state.deletedSessionIds.includes(id)) throw new Error('会话 ID 已存在');
    const now = new Date().toISOString();
    const session: StoredSession = { id, projectId, scope: projectId === null ? 'daily' : 'project', projectPath: project?.path || dailyDirectory || path.join(config.dailyDirectory, id), title: input.title?.trim() || '新会话', titleOverridden: Boolean(input.title?.trim()), pinned: input.pinned || false, ...(input.lastProfile ? { lastProfile: input.lastProfile } : {}), jsonlPath: null, createdAt: now, updatedAt: now };
    state.sessions.push(session);
    this.file.write(state);
    return toSession(session);
  }

  upsertDiscoveredSession(input: DiscoveredSession): void { this.synchronizeDiscoveredSessions([input]); }

  synchronizeDiscoveredSessions(discovered: DiscoveredSession[]): void {
    const state = this.file.read();
    const sessions = new Map(state.sessions.map(session => [session.id, session]));
    const projects = new Map(state.projects.map(project => [project.path, project]));
    const deleted = new Set(state.deletedSessionIds);
    const daily = normalizedPath(config.dailyDirectory);
    let changed = false;
    for (const input of discovered) {
      if (deleted.has(input.id)) continue;
      const session = sessions.get(input.id);
      if (session?.engine && session.engine !== 'claude') continue;
      if (!session) {
        const directory = normalizedPath(input.projectPath);
        const relative = path.relative(daily, directory);
        if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) continue;
        let project = projects.get(directory);
        if (!project) {
          const now = new Date().toISOString();
          project = { id: projectIdForPath(directory), path: directory, name: path.basename(directory), archived: false, pinned: false, createdAt: now, updatedAt: now };
          state.projects.push(project);
          projects.set(directory, project);
        }
        const created: StoredSession = { ...input, projectId: project.id, projectPath: project.path, scope: 'project', titleOverridden: false, pinned: false };
        state.sessions.push(created);
        sessions.set(input.id, created);
        changed = true;
      } else {
        const title = session.scope !== 'daily' && !session.titleOverridden && input.title ? input.title : session.title;
        const updatedAt = session.updatedAt > input.updatedAt ? session.updatedAt : input.updatedAt;
        if (session.title !== title || session.jsonlPath !== input.jsonlPath || session.updatedAt !== updatedAt) {
          Object.assign(session, { title, updatedAt, jsonlPath: input.jsonlPath });
          changed = true;
        }
      }
    }
    if (changed) this.file.write(state);
  }

  pruneMissingSessions(isMissing: (session: SessionRecord) => boolean, referencedIds?: Set<string>): string[] {
    const state = this.file.read();
    const removed = state.sessions.filter(isMissing).map(session => session.id);
    const removedIds = new Set(removed);
    state.sessions = state.sessions.filter(session => !removedIds.has(session.id));
    const previous = state.deletedSessionIds.length;
    if (referencedIds) state.deletedSessionIds = state.deletedSessionIds.filter(id => referencedIds.has(id));
    if (removed.length || previous !== state.deletedSessionIds.length) this.file.write(state);
    return removed;
  }

  getSession(id: string): SessionRecord | null {
    const state = this.file.read();
    const session = state.sessions.find(entry => entry.id === id && this.visible(entry, state));
    return session ? toSession(session) : null;
  }

  listSessions(projectId: string): SessionRecord[] { return this.listAllSessions().filter(session => session.projectId === projectId); }

  listAllSessions(): Array<SessionRecord & { projectName: string }> {
    const state = this.file.read();
    return state.sessions.filter(session => this.visible(session, state)).sort(compareSessions).map(session => ({ ...toSession(session), projectName: session.scope === 'daily' ? '日常会话' : state.projects.find(project => project.id === session.projectId)!.name }));
  }

  updateSession(id: string, input: SessionPreferences): SessionRecord {
    const state = this.file.read();
    const session = state.sessions.find(entry => entry.id === id && this.visible(entry, state));
    if (!session) throw new Error('Session not found');
    for (const key of ['pinned'] as const) {
      if (input[key] !== undefined) Object.assign(session, { [key]: input[key] });
    }
    if (input.title?.trim()) { session.title = input.title.trim(); session.titleOverridden = true; }
    if (input.lastProfile !== undefined) session.lastProfile = input.lastProfile;
    if (input.lastPermissionMode === null) delete session.lastPermissionMode;
    else if (input.lastPermissionMode !== undefined) session.lastPermissionMode = input.lastPermissionMode;
    if (!Object.keys(input).every(key => key === 'pinned' || key === 'lastProfile' || key === 'lastPermissionMode')) session.updatedAt = new Date().toISOString();
    this.file.write(state);
    return toSession(session);
  }

  isSessionDeleted(id: string): boolean { return this.file.read().deletedSessionIds.includes(id); }

  renameProfile(previous: string, name: string): void {
    const state = this.file.read();
    let changed = false;
    for (const session of state.sessions) if (session.lastProfile === previous) { session.lastProfile = name; changed = true; }
    if (changed) this.file.write(state);
  }
  listDeletedSessionIds(): Set<string> { return new Set(this.file.read().deletedSessionIds); }

  deleteSession(id: string): void {
    const state = this.file.read();
    if (!state.deletedSessionIds.includes(id)) state.deletedSessionIds.push(id);
    state.sessions = state.sessions.filter(session => session.id !== id);
    this.file.write(state);
  }

  setTranscriptPath(id: string, jsonlPath: string): void {
    const state = this.file.read();
    const session = state.sessions.find(entry => entry.id === id);
    if (!session) return;
    session.jsonlPath = jsonlPath;
    session.updatedAt = new Date().toISOString();
    this.file.write(state);
  }

  bindEngine(id: string, engine: AgentEngine, cliSessionId?: string): SessionRecord {
    const state = this.file.read();
    const session = state.sessions.find(entry => entry.id === id);
    if (!session) throw new Error('会话不存在');
    const previous = session.engine ?? (session.jsonlPath ? 'claude' : undefined);
    if (previous && previous !== engine) throw new Error('不能在已有会话中切换执行引擎');
    session.engine = engine;
    if (cliSessionId) session.cliSessionId = cliSessionId;
    this.file.write(state);
    return toSession(session);
  }
}
