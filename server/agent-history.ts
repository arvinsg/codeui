import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { iterateIndexedHistory, readIndexedHistory } from './history-index.js';
import type { DisplayMessage } from '../shared/types.js';

export function agentDirectory(sessionId: string): string {
  if (!/^[a-zA-Z0-9_-]{1,200}$/.test(sessionId)) throw new Error('会话 ID 无效');
  const directory = path.join(config.agentDirectory, sessionId);
  for (const target of [config.agentDirectory, directory]) if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Agent 数据目录不能为符号链接');
  return directory;
}

export class AgentHistory {
  readonly directory: string;
  private readonly file: string;
  constructor(sessionId: string) {
    this.directory = agentDirectory(sessionId);
    this.file = path.join(this.directory, 'messages.jsonl');
  }
  append(messages: DisplayMessage[]): void {
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(this.file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Agent 记录不能为符号链接');
    const descriptor = fs.openSync(this.file, 'a', 0o600);
    try { fs.writeFileSync(descriptor, messages.map(message => JSON.stringify(message) + '\n').join('')); fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
  }
  copyTo(sessionId: string): void {
    const target = new AgentHistory(sessionId);
    if (!fs.existsSync(this.file)) return;
    fs.mkdirSync(target.directory, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(target.file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Agent 记录不能为符号链接');
    const content = fs.readFileSync(this.file, 'utf8');
    const copied = content.split('\n').map(line => {
      if (!line.trim()) return line;
      const message = JSON.parse(line) as DisplayMessage;
      message.sessionId = sessionId;
      return JSON.stringify(message);
    }).join('\n');
    fs.writeFileSync(target.file, copied, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  }
  remove(): void { fs.rmSync(this.directory, { recursive: true, force: true }); }
  textMessages(signal: AbortSignal): AsyncGenerator<DisplayMessage> {
    return iterateIndexedHistory(this.file, raw => {
      if (typeof raw.id !== 'string' || !Array.isArray(raw.blocks) || !['user', 'assistant'].includes(raw.role)) throw new Error('Agent 聊天记录损坏，请检查服务端备份');
      return { id: raw.id, replace: true };
    }, records => records as DisplayMessage[], signal);
  }
  async page(limit: number, offset: number, before?: string) {
    if (fs.lstatSync(this.file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Agent 记录不能为符号链接');
    try {
      return await readIndexedHistory(this.file, 'antigravity', raw => {
        if (typeof raw.id !== 'string' || !Array.isArray(raw.blocks)) throw new Error('Agent 聊天记录损坏，请检查服务端备份');
        return { id: raw.id, replace: true };
      }, records => records as DisplayMessage[], limit, offset, before, true);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { messages: [], total: 0, hasMore: false, offset: 0 };
      throw error;
    }
  }
}
