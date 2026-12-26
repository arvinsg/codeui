import fs from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { constants } from 'node:fs';
import { MAX_EXPORT_SOURCE_BYTES } from '../shared/session-export.js';

type Span = { start: number; length: number };
type Entry = { id: string; spans: Span[] };
type RecordIdentity = { id?: string; tools?: string[]; results?: string[]; replace?: boolean };
type HistoryIndex = { signature: string; entries: Entry[]; bytes: number; accessed: number };
type RecordValue = Record<string, any>;
const indexes = new Map<string, HistoryIndex>();
const building = new Map<string, Promise<HistoryIndex>>();
const MAX_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_LINE_BYTES = 32 * 1024 * 1024;

async function* records(file: FileHandle, size: number, strict: boolean, signal?: AbortSignal, complete = false): AsyncGenerator<{ raw: RecordValue; span: Span }> {
  let pending = Buffer.alloc(0);
  let start = 0;
  let position = 0;
  while (position < size) {
      signal?.throwIfAborted();
      const chunk = Buffer.alloc(Math.min(64 * 1024, size - position));
      const { bytesRead } = await file.read(chunk, 0, chunk.length, position);
      if (!bytesRead) throw new Error('历史文件读取期间发生变化，请重新加载');
      position += bytesRead;
      pending = Buffer.concat([pending, chunk.subarray(0, bytesRead)]);
      let boundary: number;
      while ((boundary = pending.indexOf(10)) >= 0) {
        const line = pending.subarray(0, boundary);
        const span = { start, length: boundary };
        pending = pending.subarray(boundary + 1);
        start += boundary + 1;
        if (line.length > MAX_LINE_BYTES) throw new Error('单条历史记录过大，无法安全加载');
        if (!line.toString('utf8').trim()) continue;
        let raw: RecordValue;
        try { raw = JSON.parse(line.toString('utf8')); } catch { if (strict) throw new Error('Agent 聊天记录损坏，请检查服务端备份'); continue; }
        yield { raw, span };
      }
      if (pending.length > MAX_LINE_BYTES) throw new Error('单条历史记录过大，无法安全加载');
  }
  if (pending.length) {
    let raw: RecordValue;
    try { raw = JSON.parse(pending.toString('utf8')); } catch { if (complete && pending.toString('utf8').trim()) throw new Error('会话记录尚未完整写入，请稍后重试'); return; }
    yield { raw, span: { start, length: pending.length } };
  }
}

async function buildIndex(file: FileHandle, size: number, signature: string, identify: (raw: RecordValue) => RecordIdentity, strict: boolean, signal?: AbortSignal, complete = false): Promise<HistoryIndex> {
  const entries = new Map<string, Entry>();
  const owners = new Map<string, string>();
  let bytes = 0;
  if (size) for await (const { raw, span } of records(file, size, strict, signal, complete)) {
    signal?.throwIfAborted();
    const identity = identify(raw);
    if (identity.id) {
      let entry = entries.get(identity.id);
      if (!entry) { entry = { id: identity.id, spans: [] }; entries.set(identity.id, entry); bytes += identity.id.length * 2 + 96; }
      if (identity.replace) { bytes -= entry.spans.length * 32; entry.spans = []; }
      entry.spans.push(span);
      bytes += 32;
      for (const tool of identity.tools || []) owners.set(tool, identity.id);
    }
    for (const tool of identity.results || []) {
      const owner = owners.get(tool);
      const entry = owner ? entries.get(owner) : undefined;
      if (entry && entry.spans.at(-1)?.start !== span.start) { entry.spans.push(span); bytes += 32; }
    }
    if (complete && bytes > MAX_CACHE_BYTES) throw new Error('会话记录索引过大，无法安全导出');
  }
  return { signature, entries: [...entries.values()], bytes, accessed: Date.now() };
}

async function projectEntries<Message extends { id: string }>(file: FileHandle, selected: Entry[], project: (records: RecordValue[]) => Message[], signal?: AbortSignal): Promise<Message[]> {
  const spans = new Map(selected.flatMap(entry => entry.spans).map(span => [span.start, span]));
  const rawRecords: RecordValue[] = [];
  for (const span of [...spans.values()].sort((first, second) => first.start - second.start)) {
    signal?.throwIfAborted();
    const buffer = Buffer.alloc(span.length);
    let read = 0;
    while (read < buffer.length) {
      signal?.throwIfAborted();
      const result = await file.read(buffer, read, buffer.length - read, span.start + read);
      if (!result.bytesRead) throw new Error('历史文件读取期间发生变化，请重新加载');
      read += result.bytesRead;
    }
    rawRecords.push(JSON.parse(buffer.toString('utf8')));
  }
  const messages = new Map(project(rawRecords).map(message => [message.id, message]));
  return selected.flatMap(entry => messages.has(entry.id) ? [messages.get(entry.id)!] : []);
}

export async function* iterateIndexedHistory<Message extends { id: string }>(filePath: string, identify: (raw: RecordValue) => RecordIdentity, project: (records: RecordValue[]) => Message[], signal: AbortSignal): AsyncGenerator<Message> {
  signal.throwIfAborted();
  const file = await fs.open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const initial = await file.stat();
    if (!initial.isFile()) throw new Error('会话记录不是普通文件');
    if (initial.size > MAX_EXPORT_SOURCE_BYTES) throw new Error('会话原始记录超过 128 MiB，无法安全导出；未截断或下载部分内容');
    const assertUnchanged = async () => {
      signal.throwIfAborted();
      const current = await fs.stat(filePath);
      if (['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].some(key => current[key as keyof typeof current] !== initial[key as keyof typeof initial])) throw new Error('会话记录在导出期间发生变化，请稍后重试');
    };
    const index = await buildIndex(file, initial.size, '', identify, true, signal, true);
    for (const entry of index.entries) {
      await assertUnchanged();
      if (entry.spans.reduce((total, span) => total + span.length, 0) > MAX_LINE_BYTES) throw new Error('单条消息记录超过 32 MiB，无法安全导出');
      const messages = await projectEntries(file, [entry], project, signal);
      await assertUnchanged();
      yield* messages;
    }
    await assertUnchanged();
  } finally { await file.close(); }
}

function retain(key: string, index: HistoryIndex): void {
  indexes.delete(key);
  if (index.bytes <= MAX_CACHE_BYTES) indexes.set(key, index);
  let bytes = [...indexes.values()].reduce((total, entry) => total + entry.bytes, 0);
  for (const [name, entry] of indexes) {
    if (indexes.size > 12 || bytes > MAX_CACHE_BYTES || Date.now() - entry.accessed > 300_000) { indexes.delete(name); bytes -= entry.bytes; }
  }
}

export async function readIndexedHistory<Message extends { id: string }>(filePath: string, key: string, identify: (raw: RecordValue) => RecordIdentity, project: (records: RecordValue[]) => Message[], limit: number, offset: number, before?: string, strict = false) {
  const file = await fs.open(filePath, 'r');
  try {
    const stat = await file.stat();
    const signature = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    const cacheKey = `${key}:${filePath}`;
    let index = indexes.get(cacheKey);
    if (index?.signature !== signature) {
      const buildKey = `${cacheKey}:${signature}`;
      let task = building.get(buildKey);
      if (!task) { task = buildIndex(file, stat.size, signature, identify, strict).finally(() => { building.delete(buildKey); }); building.set(buildKey, task); }
      index = await task;
    }
    index.accessed = Date.now();
    retain(cacheKey, index);
    const anchor = before ? index.entries.findIndex(entry => entry.id === before) : -1;
    const end = anchor >= 0 ? anchor : Math.max(0, index.entries.length - offset);
    const start = limit > 0 ? Math.max(0, end - limit) : 0;
    const selected = index.entries.slice(start, end);
    return { messages: await projectEntries(file, selected, project), total: index.entries.length, hasMore: start > 0, offset: index.entries.length - start };
  } finally { await file.close(); }
}
