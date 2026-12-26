import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { iterateIndexedHistory, readIndexedHistory } from '../history-index.js';
import { readSessionMessagesPage } from '../transcript.js';

const directories: string[] = [];
afterEach(() => directories.splice(0).forEach(directory => fs.rmSync(directory, { recursive: true, force: true })));
function historyFile(lines: unknown[]) {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'arvin-index-'));
  directories.push(directory);
  const file = path.join(directory, 'messages.jsonl');
  fs.writeFileSync(file, lines.map(line => JSON.stringify(line)).join('\n') + '\n');
  return file;
}

describe('bounded history indexes', () => {
  it('streams one logical message at a time and refuses changes or cancellation mid-export', async () => {
    const file = historyFile(Array.from({ length: 501 }, (_, index) => ({ id: `message-${index}`, text: '正文' })));
    const project = vi.fn(records => records as Array<{ id: string }>);
    const controller = new AbortController();
    const messages = iterateIndexedHistory(file, raw => ({ id: raw.id }), project, controller.signal);
    expect((await messages.next()).value).toEqual({ id: 'message-0', text: '正文' });
    expect(project.mock.calls[0][0]).toHaveLength(1);
    fs.appendFileSync(file, JSON.stringify({ id: 'late' }) + '\n');
    await expect(messages.next()).rejects.toThrow('发生变化');
    const aborted = iterateIndexedHistory(file, raw => ({ id: raw.id }), project, controller.signal);
    await aborted.next();
    controller.abort();
    await expect(aborted.next()).rejects.toThrow();
  });
  it('projects only the requested page, reuses offsets and invalidates after append or replacement', async () => {
    const file = historyFile(Array.from({ length: 500 }, (_, index) => ({ id: `message-${index}`, text: '中文🦊'.repeat(50) })));
    const identify = vi.fn(raw => ({ id: raw.id }));
    const project = vi.fn(records => records as Array<{ id: string }>);
    const page = await readIndexedHistory(file, 'fixture', identify, project, 20, 0);
    expect(page.total).toBe(500);
    expect(project.mock.calls[0][0]).toHaveLength(20);
    const older = await readIndexedHistory(file, 'fixture', identify, project, 20, 0, page.messages[0].id);
    expect(identify).toHaveBeenCalledTimes(500);
    expect(older.messages[0].id).toBe('message-460');
    fs.appendFileSync(file, JSON.stringify({ id: 'new' }) + '\n');
    expect((await readIndexedHistory(file, 'fixture', identify, project, 1, 0)).messages[0].id).toBe('new');
    fs.writeFileSync(file, JSON.stringify({ id: 'replaced' }));
    expect((await readIndexedHistory(file, 'fixture', identify, project, 20, 0)).total).toBe(1);
  });

  it('keeps tool results and merged assistant blocks when their source rows span pages', async () => {
    const file = historyFile([
      { type: 'assistant', uuid: 'part-1', message: { role: 'assistant', id: 'answer', content: [{ type: 'tool_use', id: 'tool', name: 'Read', input: {} }] } },
      ...Array.from({ length: 100 }, (_, index) => ({ type: 'user', uuid: `user-${index}`, message: { role: 'user', content: `问题 ${index}` } })),
      { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool', content: '完整结果' }] } },
      { type: 'assistant', uuid: 'part-2', message: { role: 'assistant', id: 'answer', content: [{ type: 'text', text: '答案' }] } },
    ]);
    const page = await readSessionMessagesPage(file, 'session', 1, 0, 'user-0');
    expect(page.total).toBe(101);
    expect(page.messages).toHaveLength(1);
    expect(page.messages[0].blocks).toEqual(expect.arrayContaining([expect.objectContaining({ output: '完整结果', status: 'complete' }), expect.objectContaining({ text: '答案' })]));
  });

  it('coalesces concurrent index builds and rejects corrupt complete Agent rows while allowing an unfinished tail', async () => {
    const file = historyFile([{ id: 'first' }]);
    const identify = vi.fn(raw => ({ id: raw.id }));
    const project = (records: Record<string, any>[]) => records as Array<{ id: string }>;
    await Promise.all(Array.from({ length: 4 }, () => readIndexedHistory(file, 'parallel', identify, project, 1, 0)));
    expect(identify).toHaveBeenCalledTimes(1);
    fs.appendFileSync(file, '{unfinished');
    expect((await readIndexedHistory(file, 'strict', identify, project, 1, 0, undefined, true)).total).toBe(1);
    fs.appendFileSync(file, '\n');
    await expect(readIndexedHistory(file, 'strict', identify, project, 1, 0, undefined, true)).rejects.toThrow('损坏');
  });
});
