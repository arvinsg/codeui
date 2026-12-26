import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import type { AppStore } from './store.js';
import type { RunRegistry } from './run-registry.js';
import { discoverSessions, referencedClaudeSessions } from './transcript.js';

const directoryAvailable = (directory: string): boolean => {
  try { return fs.statSync(directory).isDirectory() && Boolean(fs.readdirSync(directory)); } catch { return false; }
};
const definitelyMissing = (file: string): boolean => {
  try { fs.lstatSync(file); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
};

export async function synchronizeSessionStorage(store: AppStore, runs: RunRegistry): Promise<number> {
  const discovered = await discoverSessions();
  store.synchronizeDiscoveredSessions(discovered);
  const claudeRoot = path.resolve(config.claudeConfigDir, 'projects');
  const claudeAvailable = directoryAvailable(claudeRoot);
  const agentAvailable = directoryAvailable(config.agentDirectory);
  const references = claudeAvailable && store.listDeletedSessionIds().size ? await referencedClaudeSessions() : undefined;
  for (const session of discovered) references?.add(session.id);
  const removed = store.pruneMissingSessions(session => {
    if (runs.isBusy(session.id)) return false;
    if (session.engine === 'antigravity' || session.engine === 'codex') {
      if (!agentAvailable || !session.cliSessionId || !/^[a-zA-Z0-9_-]{1,200}$/.test(session.id)) return false;
      return definitelyMissing(path.join(config.agentDirectory, session.id));
    }
    if (!claudeAvailable || !session.jsonlPath) return false;
    const file = path.resolve(session.jsonlPath);
    if (!file.startsWith(`${claudeRoot}${path.sep}`) || path.basename(file) !== `${session.id}.jsonl`) return false;
    return definitelyMissing(file);
  }, references);
  for (const id of removed) runs.forget(id);
  return discovered.length;
}
