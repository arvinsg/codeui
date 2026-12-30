import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { createHash } from 'node:crypto';
import { config } from './config.js';
import { iterateIndexedHistory, readIndexedHistory } from './history-index.js';
import type { DisplayBlock, DisplayMessage, PromptHistoryItem, ToolBlock } from '../shared/types.js';

type RawRecord = Record<string, any>;

const MAX_TOOL_OUTPUT = 50_000;
const INTERNAL_PREFIXES = ['<system-reminder>', 'Base directory for this skill:', 'Caveat:', '[Request interrupted'];

export const stringifyToolContent = (content: unknown): string => {
  let text: string;
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    text = content.map(part => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && typeof (part as RawRecord).text === 'string') return (part as RawRecord).text;
      return JSON.stringify(part);
    }).join('\n');
  } else text = content == null ? '' : JSON.stringify(content, null, 2);
  return text.length > MAX_TOOL_OUTPUT ? `${text.slice(0, MAX_TOOL_OUTPUT)}\n\n… 输出过长，已在服务端截断 …` : text;
};

const cleanUserText = (text: string): string => {
  const cleaned = text.replace(/<(system-reminder|delta-environment|delta-thread-history|environment_context)>[\s\S]*?<\/\1>/g, '').trim();
  if (/^<command-(?:name|message)>/.test(cleaned)) {
    const name = /<command-name>([^<]+)<\/command-name>/.exec(cleaned)?.[1];
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(cleaned)?.[1];
    if (name) return `${name}${args ? ` ${args}` : ''}`;
  }
  return cleaned;
};

const visibleUserText = (content: unknown): string => {
  const parts = Array.isArray(content)
    ? content.filter(part => part?.type === 'text').map(part => String(part.text || ''))
    : [typeof content === 'string' ? content : ''];
  return parts
    .map(cleanUserText)
    .filter(text => text && !INTERNAL_PREFIXES.some(prefix => text.startsWith(prefix)) && !text.startsWith('<local-command-stdout>'))
    .join('\n');
};

const isTaskNotification = (raw: RawRecord): boolean => {
  if (raw.origin?.kind) return raw.origin.kind === 'task-notification';
  const message = raw.message || raw;
  if (message?.role !== 'user') return false;
  const text = visibleUserText(message.content);
  return text.startsWith('<task-notification>') && !text.replace(/<task-notification>[\s\S]*?<\/task-notification>/g, '').trim();
};

export function assistantDisplayMessage(raw: RawRecord, sessionId: string, fallbackId: string, createdAt: string): DisplayMessage | null {
  const message = raw.message || raw;
  if (message?.role !== 'assistant' || !Array.isArray(message.content)) return null;
  const messageId = String(message.id || raw.uuid || fallbackId);
  const blocks: DisplayBlock[] = [];
  message.content.forEach((part: RawRecord, index: number) => {
    const id = `${messageId}:${String(raw.uuid || 'block')}:${index}`;
    if (part.type === 'text' && typeof part.text === 'string' && part.text) {
      blocks.push({ id, kind: 'text', text: part.text });
    } else if (part.type === 'thinking' && typeof part.thinking === 'string' && part.thinking) {
      blocks.push({ id, kind: 'thinking', text: part.thinking });
    } else if (part.type === 'tool_use' && part.id && part.name) {
      blocks.push({
        id,
        kind: 'tool',
        toolUseId: String(part.id),
        name: String(part.name),
        input: part.input && typeof part.input === 'object' ? part.input : {},
        status: 'running',
      });
    }
  });
  return blocks.length > 0 ? { id: messageId, sessionId, role: 'assistant', createdAt, blocks } : null;
}

export function userDisplayMessage(raw: RawRecord, sessionId: string): DisplayMessage | null {
  if ((raw.type && raw.type !== 'user') || raw.isMeta === true || raw.isSynthetic === true || raw.parent_tool_use_id || raw.isSidechain === true || isTaskNotification(raw)) return null;
  const message = raw.message || raw;
  if (message?.role !== 'user') return null;
  const text = visibleUserText(message.content);
  const hasImage = Array.isArray(message.content) && message.content.some((part: RawRecord) => part?.type === 'image');
  if (!text && !hasImage) return null;
  const fallbackIdentity = createHash('sha256').update(JSON.stringify({
    parentUuid: raw.parentUuid, promptId: raw.promptId, timestamp: raw.timestamp, content: message.content,
  })).digest('hex').slice(0, 16);
  const id = String(raw.uuid || raw.promptId || `${sessionId}:user:${fallbackIdentity}`);
  return {
    id,
    sessionId,
    role: 'user',
    createdAt: String(raw.timestamp || ''),
    blocks: text ? [{ id: `${id}:0`, kind: 'text', text }] : [],
  };
}

export function commandDisplayMessage(raw: RawRecord, sessionId: string): DisplayMessage | null {
  if (raw.parent_tool_use_id || raw.isSidechain === true || isTaskNotification(raw)) return null;
  let text = '';
  if (raw.type === 'system' && raw.subtype === 'local_command_output' && typeof raw.content === 'string') text = raw.content;
  else if (raw.type === 'system' && raw.subtype === 'compact_boundary') text = '上下文已压缩，可以继续当前会话。';
  else if ((!raw.type || raw.type === 'user') && raw.message?.role === 'user') {
    const content = raw.message.content;
    const parts = typeof content === 'string' ? [content] : Array.isArray(content) ? content.filter(part => part?.type === 'text').map(part => String(part.text || '')) : [];
    text = parts.flatMap(part => [...part.matchAll(/<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/g)].map(match => match[1])).join('\n');
  }
  if (!text.trim()) return null;
  const id = String(raw.uuid || `command:${createHash('sha256').update(JSON.stringify(raw)).digest('hex').slice(0, 24)}`);
  return { id, sessionId, role: 'assistant', createdAt: String(raw.timestamp || ''), blocks: [{ id: `${id}:command`, kind: 'text', text: stringifyToolContent(text.trim()) }] };
}

function attachToolResult(messages: DisplayMessage[], toolUseId: string, output: string, isError: boolean): boolean {
  for (const message of messages) {
    for (const block of message.blocks) {
      if (block.kind === 'tool' && block.toolUseId === toolUseId) {
        block.output = output;
        block.isError = isError;
        block.status = isError ? 'error' : 'complete';
        return true;
      }
    }
  }
  return false;
}

export function attachUserToolResults(raw: RawRecord, messages: DisplayMessage[]): void {
  const content = raw.message?.content;
  if (raw.message?.role !== 'user' || !Array.isArray(content)) return;
  for (const part of content) {
    if (part?.type === 'tool_result' && part.tool_use_id) {
      attachToolResult(messages, String(part.tool_use_id), stringifyToolContent(part.content), Boolean(part.is_error));
    }
  }
}

async function* linesOf(filePath: string, strict = false): AsyncGenerator<RawRecord> {
  const stream = fs.createReadStream(filePath, { encoding: 'utf8' });
  const reader = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of reader) {
      if (!line.trim()) continue;
      try {
        yield JSON.parse(line) as RawRecord;
      } catch {
        if (strict) throw new Error('CLI 提问历史格式不完整，暂不回收删除标记');
        // Claude may be appending the final line while history is being read.
      }
    }
  } finally {
    reader.close();
    stream.destroy();
  }
}

function mergeHistoryMessage(messages: DisplayMessage[], incoming: DisplayMessage): void {
  const index = messages.findIndex(message => message.id === incoming.id);
  if (index < 0) {
    messages.push(incoming);
    return;
  }
  const existing = messages[index];
  const blocks = existing.blocks.map(block => {
    const replacement = incoming.blocks.find(candidate => candidate.id === block.id);
    if (!replacement) return block;
    if (block.kind === 'tool' && replacement.kind === 'tool') {
      return { ...replacement, output: block.output, isError: block.isError, status: block.status };
    }
    if ((block.kind === 'text' || block.kind === 'thinking') && (replacement.kind === 'text' || replacement.kind === 'thinking')) {
      return { ...replacement, text: replacement.text || block.text };
    }
    return replacement;
  });
  for (const block of incoming.blocks) {
    if (!blocks.some(candidate => candidate.id === block.id)) blocks.push(block);
  }
  messages[index] = { ...incoming, createdAt: existing.createdAt || incoming.createdAt, blocks };
}

export async function readSessionMessages(filePath: string, sessionId: string, limit = 200): Promise<DisplayMessage[]> {
  return (await readSessionMessagesPage(filePath, sessionId, limit)).messages;
}

function projectRecords(records: RawRecord[], sessionId: string): DisplayMessage[] {
  const messages: DisplayMessage[] = [];
  for (const raw of records) {
    if (raw.sessionId && raw.sessionId !== sessionId) continue;
    if (raw.isSidechain === true || raw.parent_tool_use_id) continue;
    const command = commandDisplayMessage(raw, sessionId);
    if (command) { mergeHistoryMessage(messages, command); continue; }
    if (raw.message?.role === 'assistant') {
      const message = assistantDisplayMessage(raw, sessionId, String(raw.uuid || ''), String(raw.timestamp || ''));
      if (message) mergeHistoryMessage(messages, message);
    } else if (raw.message?.role === 'user') {
      attachUserToolResults(raw, messages);
      const message = userDisplayMessage(raw, sessionId);
      if (message) mergeHistoryMessage(messages, message);
    }
  }
  for (const message of messages) {
    for (const block of message.blocks) {
      if (block.kind === 'tool' && block.status === 'running') block.status = 'complete';
    }
  }
  return messages;
}

const walkTranscripts = async (directory: string, depth = 0): Promise<string[]> => {
  if (depth > 3) return [];
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory() && entry.name !== 'subagents' && entry.name !== 'tool-results') {
      files.push(...await walkTranscripts(fullPath, depth + 1));
    } else if (entry.isFile() && entry.name.endsWith('.jsonl') && !entry.name.startsWith('agent-')) {
      files.push(fullPath);
    }
  }
  return files;
};

export type DiscoveredSession = {
  id: string;
  projectPath: string;
  title: string;
  jsonlPath: string;
  createdAt: string;
  updatedAt: string;
};

async function summarizeTranscript(jsonlPath: string): Promise<DiscoveredSession | null> {
  let id = '';
  let projectPath = '';
  let title = '';
  let firstPrompt = '';
  let lastTimestamp = '';
  for await (const raw of linesOf(jsonlPath)) {
    if (!id && typeof raw.sessionId === 'string') id = raw.sessionId;
    if (!projectPath && typeof raw.cwd === 'string') projectPath = raw.cwd;
    if (typeof raw.timestamp === 'string') lastTimestamp = raw.timestamp;
    if (raw.type === 'ai-title' && raw.aiTitle) title = String(raw.aiTitle);
    if (raw.type === 'custom-title' && raw.customTitle) title = String(raw.customTitle);
    if (!firstPrompt) {
      const prompt = userDisplayMessage(raw, id)?.blocks[0];
      if (prompt?.kind === 'text') firstPrompt = prompt.text.replace(/\s+/g, ' ').slice(0, 72);
    }
  }
  if (!id || !projectPath) return null;
  const stat = await fs.promises.stat(jsonlPath);
  return {
    id,
    projectPath,
    title: title || firstPrompt || '新会话',
    jsonlPath,
    createdAt: stat.birthtime.toISOString(),
    updatedAt: lastTimestamp || stat.mtime.toISOString(),
  };
}

export async function discoverSessions(): Promise<DiscoveredSession[]> {
  const root = path.join(config.claudeConfigDir, 'projects');
  const files = await walkTranscripts(root);
  const sessions: DiscoveredSession[] = [];
  for (const file of files) {
    try {
      const stat = await fs.promises.stat(file);
      const signature = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
      const cached = transcriptSummaries.get(file);
      const session = cached?.signature === signature ? cached.session : await summarizeTranscript(file);
      transcriptSummaries.set(file, { signature, session });
      if (session) sessions.push(session);
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  const present = new Set(files);
  for (const file of transcriptSummaries.keys()) if (!present.has(file)) transcriptSummaries.delete(file);
  while (transcriptSummaries.size > 10_000) transcriptSummaries.delete(transcriptSummaries.keys().next().value!);
  return sessions;
}

const transcriptSummaries = new Map<string, { signature: string; session: DiscoveredSession | null }>();

export async function referencedClaudeSessions(): Promise<Set<string>> {
  const files = await walkTranscripts(path.join(config.claudeConfigDir, 'projects'));
  const ids = new Set(files.map(file => path.basename(file, '.jsonl')));
  const history = path.join(config.claudeConfigDir, 'history.jsonl');
  try {
    for await (const raw of linesOf(history, true)) if (typeof raw.sessionId === 'string') ids.add(raw.sessionId);
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  return ids;
}

export async function findSessionTranscript(sessionId: string): Promise<string | null> {
  const root = path.join(config.claudeConfigDir, 'projects');
  const files = await walkTranscripts(root);
  return files.find(file => path.basename(file) === `${sessionId}.jsonl`) || null;
}

export function iterateSessionTextMessages(filePath: string, sessionId: string, signal: AbortSignal): AsyncGenerator<DisplayMessage> {
  return iterateIndexedHistory(filePath, raw => {
    if ((raw.sessionId && raw.sessionId !== sessionId) || raw.isSidechain === true || raw.parent_tool_use_id) return {};
    const message = raw.message?.role === 'assistant'
      ? assistantDisplayMessage(raw, sessionId, String(raw.uuid || ''), String(raw.timestamp || ''))
      : userDisplayMessage(raw, sessionId);
    return message ? { id: message.id } : {};
  }, records => projectRecords(records, sessionId), signal);
}

export async function readSessionMessagesPage(filePath: string, sessionId: string, limit = 100, offset = 0, before?: string): Promise<{
  messages: DisplayMessage[];
  total: number;
  hasMore: boolean;
  offset: number;
}> {
  return readIndexedHistory(filePath, `claude:${sessionId}`, raw => {
    if ((raw.sessionId && raw.sessionId !== sessionId) || raw.isSidechain === true || raw.parent_tool_use_id) return {};
    const command = commandDisplayMessage(raw, sessionId);
    if (command) return { id: command.id };
    if (raw.message?.role === 'assistant') {
      const message = assistantDisplayMessage(raw, sessionId, String(raw.uuid || ''), String(raw.timestamp || ''));
      return message ? { id: message.id, tools: message.blocks.flatMap(block => block.kind === 'tool' ? [block.toolUseId] : []) } : {};
    }
    if (raw.message?.role === 'user') return {
      id: userDisplayMessage(raw, sessionId)?.id,
      results: Array.isArray(raw.message.content) ? raw.message.content.filter((part: RawRecord) => part?.type === 'tool_result' && part.tool_use_id).map((part: RawRecord) => String(part.tool_use_id)) : [],
    };
    return {};
  }, records => projectRecords(records, sessionId), limit, offset, before);
}

export async function readPromptHistory(restorableIds: Set<string>, excludedIds: Set<string> = new Set(), excludedProjectPaths: Set<string> = new Set()): Promise<PromptHistoryItem[]> {
  const historyPath = path.join(config.claudeConfigDir, 'history.jsonl');
  if (!fs.existsSync(historyPath)) return [];
  const sessions = new Map<string, PromptHistoryItem>();
  const hiddenIds = new Set(excludedIds);
  for await (const raw of linesOf(historyPath)) {
    if (typeof raw.sessionId !== 'string' || !raw.sessionId || hiddenIds.has(raw.sessionId)) continue;
    if (typeof raw.project === 'string' && excludedProjectPaths.has(path.resolve(raw.project))) {
      sessions.delete(raw.sessionId);
      hiddenIds.add(raw.sessionId);
      continue;
    }
    if (isTaskNotification({ ...raw, message: { role: 'user', content: raw.display } })) continue;
    const existing = sessions.get(raw.sessionId);
    const title = existing?.title || cleanUserText(String(raw.display || '')).replace(/\s+/g, ' ').slice(0, 100);
    sessions.set(raw.sessionId, {
      sessionId: raw.sessionId,
      projectPath: typeof raw.project === 'string' ? raw.project : existing?.projectPath || '',
      title: title || '未命名提示',
      updatedAt: typeof raw.timestamp === 'number' ? new Date(raw.timestamp).toISOString() : existing?.updatedAt || '',
      restorable: restorableIds.has(raw.sessionId),
    });
  }
  return [...sessions.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export const isToolBlock = (block: DisplayBlock): block is ToolBlock => block.kind === 'tool';
