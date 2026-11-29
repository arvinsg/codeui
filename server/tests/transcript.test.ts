import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readSessionMessages, readSessionMessagesPage, stringifyToolContent } from '../transcript.js';

let directory = '';
beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), 'arvin-transcript-')); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

describe('Claude transcript parsing', () => {
  it('restores native command output and compact feedback through paginated history', async () => {
    const file = path.join(directory, 'commands.jsonl');
    await writeFile(file, [
      { type: 'user', uuid: 'request', message: { role: 'user', content: '<command-message>Review</command-message>\n<command-name>/review</command-name>\n<command-args>src</command-args>' } },
      { type: 'user', uuid: 'output', message: { role: 'user', content: '<local-command-stdout>检查完成</local-command-stdout>' } },
      { type: 'system', subtype: 'compact_boundary', uuid: 'compact', compactMetadata: { trigger: 'manual' } },
    ].map(row => JSON.stringify(row)).join('\n'));
    const result = await readSessionMessagesPage(file, 'session', 2);
    expect(result.total).toBe(3);
    expect(result.messages.map(message => message.role)).toEqual(['assistant', 'assistant']);
    expect(result.messages[0].blocks[0]).toMatchObject({ text: '检查完成' });
    expect(result.messages[1].blocks[0]).toMatchObject({ text: '上下文已压缩，可以继续当前会话。' });
    expect((await readSessionMessagesPage(file, 'session', 10)).messages[0].blocks[0]).toMatchObject({ text: '/review src' });
  });
  it('uses transcript UUIDs and message IDs while attaching tool results', async () => {
    const file = path.join(directory, 'session-1.jsonl');
    const rows = [
      { sessionId: 'session-1', uuid: 'user-1', timestamp: '2026-01-01T00:00:00Z', message: { role: 'user', content: 'hello' } },
      { sessionId: 'session-1', uuid: 'assistant-uuid', timestamp: '2026-01-01T00:00:01Z', message: { id: 'message-1', role: 'assistant', content: [{ type: 'text', text: 'Editing' }, { type: 'tool_use', id: 'tool-1', name: 'Edit', input: { file_path: '/tmp/a', old_string: 'a', new_string: 'b' } }] } },
      { sessionId: 'session-1', uuid: 'result-1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'updated' }] } },
      { sessionId: 'session-1', isMeta: true, message: { role: 'user', content: 'Base directory for this skill: hidden' } },
    ];
    await writeFile(file, rows.map(row => JSON.stringify(row)).join('\n'));
    const messages = await readSessionMessages(file, 'session-1', 0);
    expect(messages.map(message => message.id)).toEqual(['user-1', 'message-1']);
    expect(messages[1].blocks[1]).toMatchObject({ toolUseId: 'tool-1', output: 'updated', status: 'complete' });
  });

  it('removes known internal environment and replay blocks but preserves the prompt', async () => {
    const file = path.join(directory, 'session-1.jsonl');
    const content = '<delta-environment>private environment</delta-environment><delta-thread-history>long replay</delta-thread-history>\n[arvingsg]: review this change';
    await writeFile(file, JSON.stringify({ sessionId: 'session-1', uuid: 'user-1', message: { role: 'user', content } }));
    const messages = await readSessionMessages(file, 'session-1', 0);
    expect(messages).toHaveLength(1);
    expect(messages[0].blocks[0]).toMatchObject({ text: '[arvingsg]: review this change' });
  });

  it('ignores API request blobs and merges distinct assistant blocks sharing a message ID', async () => {
    const file = path.join(directory, 'session-1.jsonl');
    const rows = [
      { type: 'api-request-blob', sessionId: 'session-1', message: { role: 'user', content: 'replayed prompt' } },
      { type: 'assistant', sessionId: 'session-1', uuid: 'uuid-a', message: { id: 'message-1', role: 'assistant', content: [{ type: 'thinking', thinking: 'first' }] } },
      { type: 'assistant', sessionId: 'session-1', uuid: 'uuid-b', message: { id: 'message-1', role: 'assistant', content: [{ type: 'tool_use', id: 'tool-1', name: 'Read', input: {} }] } },
    ];
    await writeFile(file, rows.map(row => JSON.stringify(row)).join('\n'));
    const messages = await readSessionMessages(file, 'session-1', 0);
    expect(messages).toHaveLength(1);
    expect(messages[0].blocks).toHaveLength(2);
    expect(messages[0].blocks.map(block => block.id)).toEqual(['message-1:uuid-a:0', 'message-1:uuid-b:0']);
  });

  it('caps tool output before it reaches the browser', () => {
    const output = stringifyToolContent('x'.repeat(60_000));
    expect(output.length).toBeLessThan(51_000);
    expect(output).toContain('已在服务端截断');
  });

  it('anchors older pages to message IDs while new messages are appended', async () => {
    const file = path.join(directory, 'session-1.jsonl');
    const row = (index: number) => JSON.stringify({ type: 'user', sessionId: 'session-1', uuid: `user-${index}`, message: { role: 'user', content: `message ${index}` } });
    await writeFile(file, Array.from({ length: 10 }, (_, index) => row(index)).join('\n') + '\n');
    const initial = await readSessionMessagesPage(file, 'session-1', 3);
    expect(initial.messages.map(message => message.id)).toEqual(['user-7', 'user-8', 'user-9']);
    await appendFile(file, row(10) + '\n' + row(11) + '\n');
    const older = await readSessionMessagesPage(file, 'session-1', 3, initial.offset, initial.messages[0].id);
    expect(older.messages.map(message => message.id)).toEqual(['user-4', 'user-5', 'user-6']);
    expect(older.offset).toBe(8);
  });
});
