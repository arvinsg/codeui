import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { simplifySessions } from '../../scripts/simplify-sessions.js';
import { AppStore } from '../store.js';
import { acquireDataLock } from '../data-lock.js';

const directories: string[] = [];
afterEach(() => directories.splice(0).forEach(directory => fs.rmSync(directory, { recursive: true, force: true })));
function fixture() {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'arvin-session-defaults-')); directories.push(directory);
  const store = new AppStore(path.join(directory, 'state.json'));
  const project = store.importProject(directory);
  const session = store.createSession(project.id, { title: '保留标题', pinned: true });
  store.archiveProject(project.id);
  const state = JSON.parse(fs.readFileSync(path.join(directory, 'state.json'), 'utf8'));
  state.version = 1;
  Object.assign(state.sessions[0], { profile: '已删除的模型', effort: 'high', permissionMode: 'plan', settingsMode: 'custom', actualModel: 'old-model' });
  fs.writeFileSync(path.join(directory, 'state.json'), JSON.stringify(state));
  fs.writeFileSync(path.join(directory, 'config.json'), '{"do-not-modify":"credentials"}');
  return { directory, project, session };
}

describe('one-time removal of session configuration', () => {
  it('preserves all metadata including archived sessions without modifying default configuration', () => {
    const { directory, project, session } = fixture();
    const original = fs.readFileSync(path.join(directory, 'state.json'));
    const configuration = fs.readFileSync(path.join(directory, 'config.json'));
    const report = simplifySessions(directory);
    expect(report).toMatchObject({ projects: 1, sessions: 1 });
    expect(fs.readFileSync(path.join(report.backup, 'state.before.json'))).toEqual(original);
    expect(fs.readFileSync(path.join(directory, 'config.json'))).toEqual(configuration);
    const store = new AppStore(path.join(directory, 'state.json'));
    expect(store.listHiddenSessionIds()).toContain(session.id);
    store.importProject(project.path);
    expect(store.getSession(session.id)).toEqual(session);
    expect(fs.readFileSync(path.join(directory, 'state.json'), 'utf8')).not.toMatch(/"profile"|"effort"|"permissionMode"|"settingsMode"|"actualModel"/);
    expect(fs.statSync(path.join(directory, 'state.json')).mode & 0o777).toBe(0o600);
    expect(() => simplifySessions(directory)).toThrow('无需重复');
  });

  it('does not overwrite malformed metadata', () => {
    const { directory } = fixture();
    const file = path.join(directory, 'state.json');
    const data = JSON.parse(fs.readFileSync(file, 'utf8')); data.sessions[0].projectId = 'missing';
    fs.writeFileSync(file, JSON.stringify(data));
    const original = fs.readFileSync(file);
    expect(() => simplifySessions(directory)).toThrow();
    expect(fs.readFileSync(file)).toEqual(original);
  });

  it('refuses active directories and releases only its own lock', () => {
    const { directory } = fixture();
    const release = acquireDataLock(directory);
    expect(() => simplifySessions(directory)).toThrow('另一个 Arvin 服务');
    release(); const next = acquireDataLock(directory); release();
    expect(fs.existsSync(path.join(directory, '.server.lock'))).toBe(true);
    next(); expect(fs.existsSync(path.join(directory, '.server.lock'))).toBe(false);
  });
});
