import { mkdtempSync, rmSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AppStore } from '../store.js';

describe('AppStore session lifecycle', () => {
  it('persists custom project names without changing identity, session records or activity timestamps', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'arvin-project-name-'));
    const file = path.join(directory, 'state.json');
    const store = new AppStore(file);
    try {
      const project = store.importProject(directory);
      const session = store.createSession(project.id, { title: '保留会话', pinned: true });
      store.updateProject(project.id, { pinned: true });
      const before = JSON.parse(readFileSync(file, 'utf8'));
      expect(store.updateProject(project.id, { name: '  我的研发项目  ' })).toEqual({ ...project, name: '我的研发项目', pinned: true });
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ ...before, projects: before.projects.map((item: typeof project) => ({ ...item, name: '我的研发项目' })) });
      expect(store.getSession(session.id)).toEqual(session);
      expect(store.listAllSessions()[0]).toMatchObject({ id: session.id, projectId: project.id, projectName: '我的研发项目', projectPath: project.path });
      const reopened = new AppStore(file);
      expect(reopened.getProject(project.id)?.name).toBe('我的研发项目');
      expect(reopened.ensureDiscoveredProject(directory).name).toBe('我的研发项目');
      reopened.archiveProject(project.id);
      expect(() => reopened.updateProject(project.id, { name: '不可修改' })).toThrow('Project not found');
      expect(reopened.importProject(directory)).toEqual({ ...project, name: '我的研发项目', pinned: true });
      expect(reopened.getSession(session.id)).toEqual(session);
      expect(() => reopened.updateProject('missing', { name: '不存在' })).toThrow('Project not found');
      reopened.close();
    } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
  });
  it('derives empty-session status without writing it or hiding deliberate titles, pins or transcripts', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'arvin-empty-session-'));
    const file = path.join(directory, 'state.json');
    const store = new AppStore(file);
    try {
      const project = store.importProject(directory);
      const empty = store.createSession(project.id);
      expect(empty.isEmpty).toBe(true);
      expect(store.createSession(project.id, { title: '新会话' }).isEmpty).toBe(false);
      expect(store.createSession(project.id, { pinned: true }).isEmpty).toBe(false);
      expect(store.updateSession(empty.id, { title: '新会话' }).isEmpty).toBe(false);
      const withTranscript = store.createSession(project.id);
      store.setTranscriptPath(withTranscript.id, '/tmp/conversation.jsonl');
      expect(store.getSession(withTranscript.id)?.isEmpty).toBe(false);
      const original = readFileSync(file);
      store.listAllSessions();
      expect(readFileSync(file)).toEqual(original);
      expect(original.toString()).not.toContain('isEmpty');
    } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
  });
  it('does not move an existing session or lose its defaults when discovery reports another cwd', () => {
    const store = new AppStore(':memory:');
    try {
      const project = store.importProject('/tmp/arvin-original-project');
      const session = store.createSession(project.id, {});
      store.upsertDiscoveredSession({ id: session.id, projectPath: '/tmp/arvin-different-cwd', title: 'Discovered', jsonlPath: '/tmp/session.jsonl', createdAt: session.createdAt, updatedAt: session.updatedAt });
      expect(store.getSession(session.id)).toMatchObject({ projectId: project.id, projectPath: project.path });
      expect(store.listProjects()).toHaveLength(1);
    } finally { store.close(); }
  });
  it('keeps daily sessions out of projects and preserves their workspace when forking', () => {
    const store = new AppStore(':memory:');
    try {
      const daily = store.createSession(null, { title: '日常疑问' });
      const forked = store.createSession(null, { title: '问题分支' }, 'daily-fork', daily.projectPath);
      expect(forked.projectPath).toBe(daily.projectPath);
      store.upsertDiscoveredSession({ id: daily.id, projectPath: daily.projectPath, title: 'Other title', jsonlPath: '/tmp/daily.jsonl', createdAt: daily.createdAt, updatedAt: daily.updatedAt });
      store.upsertDiscoveredSession({ id: 'unknown-daily', projectPath: daily.projectPath, title: 'Ignored', jsonlPath: '/tmp/unknown.jsonl', createdAt: daily.createdAt, updatedAt: daily.updatedAt });
      expect(store.listProjects()).toEqual([]);
      expect(store.listAllSessions()).toHaveLength(2);
      expect(store.getSession(daily.id)).toMatchObject({ projectId: null, scope: 'daily', title: '日常疑问', updatedAt: daily.updatedAt });
      store.deleteSession(forked.id);
      expect(store.getSession(daily.id)).not.toBeNull();
    } finally { store.close(); }
  });
  it('keeps a deletion tombstone so discovery cannot resurrect a session', () => {
    const store = new AppStore(':memory:');
    try {
      const project = store.importProject('/tmp/arvin-store-test');
      store.upsertDiscoveredSession({
        id: 'session-deleted', projectPath: project.path, title: 'Deleted', jsonlPath: '/tmp/session-deleted.jsonl',
        createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
      });
      expect(store.getSession('session-deleted')).not.toBeNull();
      store.deleteSession('session-deleted');
      expect(store.getSession('session-deleted')).toBeNull();
      expect(store.isSessionDeleted('session-deleted')).toBe(true);
      store.upsertDiscoveredSession({
        id: 'session-deleted', projectPath: project.path, title: 'Deleted again', jsonlPath: '/tmp/session-deleted.jsonl',
        createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z',
      });
      expect(store.getSession('session-deleted')).toBeNull();
      expect(store.listDeletedSessionIds().has('session-deleted')).toBe(true);
    } finally {
      store.close();
    }
  });

  it('renames a session without saving any agent configuration', () => {
    const store = new AppStore(':memory:');
    try {
      const project = store.importProject('/tmp/arvin-rename-test');
      const created = store.createSession(project.id, {});
      const updated = store.updateSession(created.id, { title: 'Renamed title' });
      expect(updated.title).toBe('Renamed title');
      for (const key of ['profile', 'effort', 'permissionMode', 'settingsMode']) expect(updated).not.toHaveProperty(key);
      expect(updated.projectId).toBe(project.id);
      store.upsertDiscoveredSession({ id: created.id, projectPath: project.path, title: 'Old transcript title', jsonlPath: '/tmp/session.jsonl', createdAt: created.createdAt, updatedAt: '2020-01-01T00:00:00Z' });
      expect(store.getSession(created.id)?.title).toBe('Renamed title');
      expect(store.getSession(created.id)?.updatedAt).toBe(updated.updatedAt);
    } finally {
      store.close();
    }
  });

  it('persists editable JSON and keeps local titles through rediscovery', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'arvin-store-migration-'));
    const databasePath = path.join(directory, 'state.json');
    let store = new AppStore(databasePath);
    try {
      const project = store.importProject('/tmp/arvin-migration');
      const session = store.createSession(project.id, { title: 'Keep my name' });
      expect(JSON.parse(readFileSync(databasePath, 'utf8')).sessions[0].title).toBe('Keep my name');
      expect(statSync(databasePath).mode & 0o777).toBe(0o600);
      store.close();
      store = new AppStore(databasePath);
      store.upsertDiscoveredSession({ id: session.id, projectPath: project.path, title: 'Transcript name', jsonlPath: '/tmp/session.jsonl', createdAt: session.createdAt, updatedAt: session.updatedAt });
      expect(store.getSession(session.id)?.title).toBe('Keep my name');
      expect(store.getSession(session.id)?.pinned).toBe(false);
    } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
  });

  it('loads manual metadata edits and refuses to overwrite malformed JSON', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'arvin-scope-migration-'));
    const databasePath = path.join(directory, 'state.json');
    let store = new AppStore(databasePath);
    try {
      const project = store.importProject('/tmp/arvin-legacy-project');
      const session = store.createSession(project.id, { title: '旧标题', pinned: true });
      const data = JSON.parse(readFileSync(databasePath, 'utf8'));
      data.sessions[0].title = '手动标题';
      writeFileSync(databasePath, JSON.stringify(data));
      expect(store.getSession(session.id)).toMatchObject({ projectId: project.id, scope: 'project', title: '手动标题', pinned: true });
      expect(store.createSession(null).projectId).toBeNull();
      writeFileSync(databasePath, '{invalid');
      expect(() => store.updateSession(session.id, { title: 'Must not overwrite' })).toThrow('未自动回退');
      expect(readFileSync(databasePath, 'utf8')).toBe('{invalid');
    } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
  });

  it('keeps importing updated CLI titles until explicitly renamed in Arvin', () => {
    const store = new AppStore(':memory:');
    try {
      const session = { id: 'discovered', projectPath: '/tmp/arvin-discovered', title: 'First title', jsonlPath: '/tmp/session.jsonl', createdAt: '', updatedAt: '' };
      store.upsertDiscoveredSession(session);
      store.upsertDiscoveredSession({ ...session, title: 'New CLI title' });
      expect(store.getSession(session.id)?.title).toBe('New CLI title');
    } finally { store.close(); }
  });

  it('persists pins, sorts them first and does not change activity timestamps', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'arvin-pins-'));
    const databasePath = path.join(directory, 'test.db');
    let store = new AppStore(databasePath);
    try {
      const project = store.importProject('/tmp/arvin-pin-project');
      const secondProject = store.importProject('/tmp/arvin-unpinned-project');
      const older = { id: 'old-pinned', projectPath: project.path, title: 'Older', jsonlPath: '/tmp/old.jsonl', createdAt: '2020-01-01', updatedAt: '2020-01-01' };
      store.upsertDiscoveredSession(older);
      store.createSession(project.id);
      store.updateProject(project.id, { pinned: true });
      store.updateSession(older.id, { pinned: true });
      store.close();
      store = new AppStore(databasePath);
      expect(store.listProjects().map(item => item.id)).toEqual([project.id, secondProject.id]);
      expect(store.listSessions(project.id)[0]).toMatchObject({ id: older.id, pinned: true, updatedAt: older.updatedAt });
      expect(store.listAllSessions()[0].id).toBe(older.id);
      store.upsertDiscoveredSession({ ...older, title: 'New title' });
      expect(store.getSession(older.id)?.pinned).toBe(true);
      store.updateSession(older.id, { pinned: false });
      expect(store.listSessions(project.id).at(-1)?.id).toBe(older.id);
      expect(store.getSession(older.id)?.updatedAt).toBe(older.updatedAt);
    } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
  });

  it('hides removed projects through discovery and restores metadata only on explicit import', () => {
    const store = new AppStore(':memory:');
    try {
      const project = store.importProject('/tmp/arvin-hidden-project');
      const created = store.createSession(project.id, { title: 'Keep this title', pinned: true });
      store.updateProject(project.id, { pinned: true });
      store.archiveProject(project.id);
      const discovered = { id: created.id, projectPath: project.path, title: 'Transcript title', jsonlPath: '/tmp/retained.jsonl', createdAt: created.createdAt, updatedAt: created.updatedAt };
      store.upsertDiscoveredSession(discovered);
      store.upsertDiscoveredSession({ ...discovered, id: 'new-discovery' });
      expect(store.getProject(project.id)).toBeNull();
      expect(store.getSession(created.id)).toBeNull();
      expect(store.listProjects()).toEqual([]);
      expect(store.listAllSessions()).toEqual([]);
      expect(store.listSessions(project.id)).toEqual([]);
      expect(store.listHiddenSessionIds()).toEqual(new Set([created.id, 'new-discovery']));
      expect(store.listArchivedProjectPaths()).toEqual(new Set([project.path]));
      expect(() => store.createSession(project.id)).toThrow('Project not found');
      expect(() => store.updateSession(created.id, { pinned: false })).toThrow('Session not found');
      expect(store.importProject(project.path)).toMatchObject({ id: project.id, pinned: true });
      expect(store.getSession(created.id)).toMatchObject({ title: 'Keep this title', pinned: true, jsonlPath: discovered.jsonlPath });
      expect(store.listAllSessions()).toHaveLength(2);
      expect(store.listHiddenSessionIds().size).toBe(0);
    } finally { store.close(); }
  });
});
