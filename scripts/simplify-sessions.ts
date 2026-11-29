import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { AppStore, type AppState } from '../server/store.js';
import { acquireDataLock } from '../server/data-lock.js';

export function simplifySessions(directory: string) {
  const release = acquireDataLock(directory);
  try {
    const file = path.join(directory, 'state.json');
    if (fs.lstatSync(file).isSymbolicLink()) throw new Error('会话文件不能为符号链接');
    const original = fs.readFileSync(file);
    const data = JSON.parse(original.toString());
    if (data.version === 2) throw new Error('会话已经没有独立模型配置，无需重复整理');
    if (data.version !== 1 || !Array.isArray(data.sessions) || !Array.isArray(data.projects)) throw new Error('会话文件结构无效');
    const state: AppState = { version: 2, projects: data.projects, deletedSessionIds: data.deletedSessionIds, sessions: data.sessions.map((session: Record<string, unknown>) => Object.fromEntries(['id', 'projectId', 'scope', 'projectPath', 'title', 'titleOverridden', 'pinned', 'jsonlPath', 'createdAt', 'updatedAt'].map(key => [key, session[key]]))) };
    const backup = path.join(directory, 'backups', `session-defaults-${new Date().toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`);
    fs.mkdirSync(backup, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(backup, 'state.before.json'), original, { flag: 'wx', mode: 0o600 });
    const configuration = path.join(directory, 'config.json');
    if (fs.existsSync(configuration)) fs.writeFileSync(path.join(backup, 'config.before.json'), fs.readFileSync(configuration), { flag: 'wx', mode: 0o600 });
    const staged = path.join(backup, 'state.json');
    const raw = `${JSON.stringify(state, null, 2)}\n`;
    fs.writeFileSync(staged, raw, { flag: 'wx', mode: 0o600 });
    new AppStore(staged).listAllSessions();
    const temporary = path.join(directory, `.state-${randomUUID()}.tmp`);
    try {
      const descriptor = fs.openSync(temporary, 'wx', 0o600);
      try { fs.writeFileSync(descriptor, raw); fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
      if (!fs.readFileSync(file).equals(original)) throw new Error('会话文件被其他操作修改，整理已取消');
      fs.renameSync(temporary, file);
    } finally { fs.rmSync(temporary, { force: true }); }
    return { backup, projects: state.projects.length, sessions: state.sessions.length };
  } finally { release(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(simplifySessions(path.resolve(process.argv[2] || process.env.ARVINUI_HOME || path.join(homedir(), '.arvinui'))), null, 2)); }
  catch (error) { console.error(error instanceof Error ? error.message : '整理失败'); process.exitCode = 1; }
}
