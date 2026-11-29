import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../config.js';
import { AppStore } from '../store.js';
import { RunRegistry } from '../run-registry.js';
import { synchronizeSessionStorage } from '../session-maintenance.js';

const original = { claudeConfigDir: config.claudeConfigDir, agentDirectory: config.agentDirectory, dailyDirectory: config.dailyDirectory };
let directory: string;
let store: AppStore;
let runs: RunRegistry;
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(tmpdir(), 'arvin-maintenance-'));
  Object.assign(config, { claudeConfigDir: path.join(directory, 'claude'), agentDirectory: path.join(directory, 'agents'), dailyDirectory: path.join(directory, 'daily') });
  fs.mkdirSync(path.join(config.claudeConfigDir, 'projects'), { recursive: true });
  fs.mkdirSync(config.agentDirectory);
  store = new AppStore(path.join(directory, 'state.json'));
  runs = new RunRegistry();
});
afterEach(() => { vi.restoreAllMocks(); Object.assign(config, original); fs.rmSync(directory, { recursive: true, force: true }); });

function transcript(id: string, daily = false) {
  const project = store.importProject(directory);
  const session = store.createSession(daily ? null : project.id, { lastProfile: '记住的模型' }, id);
  if (!daily) store.updateSession(id, { lastPermissionMode: 'bypassPermissions' });
  const file = path.join(config.claudeConfigDir, 'projects', id, `${id}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ sessionId: id, cwd: session.projectPath, type: 'user', uuid: `${id}-user`, timestamp: session.updatedAt, message: { role: 'user', content: '你好' } }) + '\n');
  store.setTranscriptPath(id, file);
  return { session: store.getSession(id)!, file, project };
}

describe('non-destructive storage reconciliation', () => {
  it('removes missing Claude records with model and permission memory, without adding deletion tombstones or removing projects', async () => {
    const { file, project } = transcript('removed');
    const daily = transcript('daily-removed', true);
    const kept = transcript('kept');
    fs.rmSync(file);
    fs.rmSync(path.dirname(daily.file), { recursive: true });
    await synchronizeSessionStorage(store, runs);
    expect(store.getSession('removed')).toBeNull();
    expect(store.getSession('daily-removed')).toBeNull();
    expect(store.getSession('kept')?.lastProfile).toBe('记住的模型');
    expect(store.getSession('kept')?.lastPermissionMode).toBe('bypassPermissions');
    expect(store.listDeletedSessionIds().size).toBe(0);
    expect(store.getProject(project.id)).not.toBeNull();
    expect(fs.existsSync(kept.file)).toBe(true);
  });

  it('preserves drafts, active and reserved sessions, and prunes archived missing records too', async () => {
    const active = transcript('active');
    const reserved = transcript('reserved');
    const archived = transcript('archived');
    const draft = store.createSession(null);
    store.archiveProject(archived.project.id);
    const run = runs.start(active.session.id);
    const release = runs.reserveIdleSession(reserved.session.id);
    for (const item of [active, reserved, archived]) fs.rmSync(item.file);
    await synchronizeSessionStorage(store, runs);
    const state = JSON.parse(fs.readFileSync(path.join(directory, 'state.json'), 'utf8'));
    expect(state.sessions.map((session: { id: string }) => session.id).sort()).toEqual(['active', 'reserved', draft.id].sort());
    release();
    runs.finish(run, true);
    await synchronizeSessionStorage(store, runs);
    expect(JSON.parse(fs.readFileSync(path.join(directory, 'state.json'), 'utf8')).sessions.map((session: { id: string }) => session.id)).toEqual([draft.id]);
    expect(runs.snapshot('active')).toBeNull();
  });

  it('does not treat an unavailable Claude root as mass deletion', async () => {
    transcript('offline-root');
    fs.renameSync(path.join(config.claudeConfigDir, 'projects'), path.join(config.claudeConfigDir, 'offline'));
    await synchronizeSessionStorage(store, runs);
    expect(store.getSession('offline-root')).not.toBeNull();
  });

  it('keeps records on permission errors instead of interpreting them as missing files', async () => {
    const { file } = transcript('inaccessible');
    const lstat = fs.lstatSync;
    vi.spyOn(fs, 'lstatSync').mockImplementation(((target: fs.PathLike, options?: unknown) => {
      if (target === file) throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
      return lstat(target, options as fs.StatOptions & { bigint?: false });
    }) as typeof fs.lstatSync);
    await synchronizeSessionStorage(store, runs);
    expect(store.getSession('inaccessible')).not.toBeNull();
  });

  it('prunes missing Gemini directories but preserves partial native or display history', async () => {
    for (const id of ['gone', 'display-only', 'native-only']) {
      store.createSession(null, {}, id);
      store.bindEngine(id, 'antigravity', `native-${id}`);
    }
    fs.mkdirSync(path.join(config.agentDirectory, 'display-only'));
    fs.writeFileSync(path.join(config.agentDirectory, 'display-only', 'messages.jsonl'), '');
    fs.mkdirSync(path.join(config.agentDirectory, 'native-only', 'native'), { recursive: true });
    await synchronizeSessionStorage(store, runs);
    expect(store.getSession('gone')).toBeNull();
    expect(store.getSession('display-only')).not.toBeNull();
    expect(store.getSession('native-only')).not.toBeNull();
  });

  it('writes no unchanged state and retires tombstones only when neither transcript nor prompt history references them', async () => {
    const present = transcript('present');
    await synchronizeSessionStorage(store, runs);
    const write = vi.spyOn(fs, 'renameSync');
    await synchronizeSessionStorage(store, runs);
    expect(write).not.toHaveBeenCalled();
    store.deleteSession('present');
    store.deleteSession('prompt-only');
    store.deleteSession('unreferenced');
    const history = path.join(config.claudeConfigDir, 'history.jsonl');
    fs.writeFileSync(history, JSON.stringify({ sessionId: 'prompt-only', display: 'deleted prompt' }) + '\n');
    await synchronizeSessionStorage(store, runs);
    expect([...store.listDeletedSessionIds()].sort()).toEqual(['present', 'prompt-only']);
    expect(store.getSession('present')).toBeNull();
    fs.rmSync(present.file);
    fs.rmSync(history);
    await synchronizeSessionStorage(store, runs);
    expect(store.listDeletedSessionIds().size).toBe(0);
  });
});
