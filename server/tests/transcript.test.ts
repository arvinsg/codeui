import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { commandDisplayMessage, discoverSessions, readPromptHistory, readSessionMessages, readSessionMessagesPage, stringifyToolContent, userDisplayMessage } from '../transcript.js';
import { config } from '../config.js';

let directory = '';
const originalClaudeConfigDir = config.claudeConfigDir;
const taskNotification = '<task-notification>\n<task-id>background-one</task-id>\n<task-id>background-two</task-id>\n<task-id>__orphan_summary__:shell</task-id>\n<status>stopped</status>\n<summary>2 background shell command tasks did not finish before the previous session ended.</summary>\n<note>The internal scan marker is not a task.</note>\n</task-notification>';
beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), 'arvin-transcript-')); config.claudeConfigDir = directory; });
afterEach(async () => { config.claudeConfigDir = originalClaudeConfigDir; await rm(directory, { recursive: true, force: true }); });

describe('Claude transcript parsing', () => {
  it.each([
    { content: taskNotification },
    { content: [{ type: 'text', text: taskNotification }] },
    { content: [{ type: 'text', text: taskNotification.slice(0, 80) }, { type: 'text', text: taskNotification.slice(80) }] },
    { content: `${taskNotification}\n\n${taskNotification}` },
    { content: 'Background work stopped', origin: { kind: 'task-notification' } },
  ])('does not turn background task notifications into user messages: %j', ({ content, ...metadata }) => {
    const raw = { type: 'user', uuid: 'notification', ...metadata, message: { role: 'user', content } };
    expect(userDisplayMessage(raw, 'session')).toBeNull();
    expect(commandDisplayMessage(raw, 'session')).toBeNull();
  });

  it('preserves human-authored notifications, quoted examples and surrounding questions', () => {
    const examples = [
      { content: taskNotification, origin: { kind: 'human' } },
      { content: `为什么会出现这个？\n${taskNotification}` },
      { content: `${taskNotification}\n这是我的输入吗？` },
      { content: `${taskNotification}\n帮我比较这两条通知\n${taskNotification}` },
      { content: `\`\`\`xml\n${taskNotification}\n\`\`\`` },
      { content: taskNotification.replaceAll('<', '\\<') },
      { content: '<task-notification>这是我正在编写的未完成示例' },
    ];
    for (const { content, ...metadata } of examples) {
      expect(userDisplayMessage({ type: 'user', uuid: 'human', ...metadata, message: { role: 'user', content } }, 'session')?.blocks[0]).toMatchObject({ text: content });
    }
  });

  it('keeps pagination and tool results intact without rewriting notification records', async () => {
    const file = path.join(directory, 'notifications.jsonl');
    const rows = [
      { type: 'user', uuid: 'first', message: { role: 'user', content: '先检查文件' } },
      { type: 'assistant', uuid: 'answer', message: { role: 'assistant', id: 'answer', content: [{ type: 'tool_use', id: 'tool', name: 'Read', input: {} }] } },
      { type: 'user', uuid: 'notification', message: { role: 'user', content: taskNotification } },
      { type: 'user', uuid: 'result', origin: { kind: 'task-notification' }, message: { role: 'user', content: [{ type: 'text', text: taskNotification }, { type: 'tool_result', tool_use_id: 'tool', content: 'Actual result' }] } },
      { type: 'user', uuid: 'last', message: { role: 'user', content: '继续' } },
    ];
    const original = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
    await writeFile(file, original);
    const page = await readSessionMessagesPage(file, 'session', 2);
    expect(page).toMatchObject({ total: 3, offset: 2, hasMore: true });
    expect(page.messages.map(message => message.id)).toEqual(['answer', 'last']);
    expect(page.messages[0].blocks[0]).toMatchObject({ output: 'Actual result', status: 'complete' });
    await appendFile(file, JSON.stringify({ type: 'user', uuid: 'late-notification', message: { role: 'user', content: taskNotification } }) + '\n');
    const older = await readSessionMessagesPage(file, 'session', 2, page.offset, page.messages[0].id);
    expect(older).toMatchObject({ total: 3, offset: 3, hasMore: false });
    expect(older.messages.map(message => message.id)).toEqual(['first']);
    expect(await readFile(file, 'utf8')).toBe(original + JSON.stringify({ type: 'user', uuid: 'late-notification', message: { role: 'user', content: taskNotification } }) + '\n');
  });

  it('does not interpret command markup inside a task notification as local command output', () => {
    const content = taskNotification.replace('</summary>', '<local-command-stdout>background output</local-command-stdout></summary>');
    expect(commandDisplayMessage({ type: 'user', message: { role: 'user', content } }, 'session')).toBeNull();
  });

  it('derives discovered titles and prompt history from human prompts rather than task notices', async () => {
    const transcripts = path.join(directory, 'projects', 'example');
    await mkdir(transcripts, { recursive: true });
    const row = (uuid: string, content: string, origin?: { kind: string }) => ({ type: 'user', sessionId: 'session', cwd: directory, uuid, origin, message: { role: 'user', content } });
    await writeFile(path.join(transcripts, 'session.jsonl'), [row('legacy', taskNotification), row('sourced', 'Background work stopped', { kind: 'task-notification' }), row('human', '真正的问题')].map(record => JSON.stringify(record)).join('\n'));
    expect(await discoverSessions()).toMatchObject([{ id: 'session', title: '真正的问题' }]);
    await writeFile(path.join(directory, 'history.jsonl'), [
      { sessionId: 'session', display: taskNotification, timestamp: 1 },
      { sessionId: 'session', display: '真正的问题', timestamp: 2 },
      { sessionId: 'only-notices', display: taskNotification, timestamp: 3 },
      { sessionId: 'session', display: 'Background work stopped', timestamp: 4, origin: { kind: 'task-notification' } },
      { sessionId: 'quoted', display: taskNotification, timestamp: 5, origin: { kind: 'human' } },
    ].map(record => JSON.stringify(record)).join('\n'));
    const history = await readPromptHistory(new Set(['session']));
    expect(history.map(entry => entry.sessionId)).toEqual(['quoted', 'session']);
    expect(history[1]).toMatchObject({ title: '真正的问题', restorable: true, updatedAt: new Date(2).toISOString() });
  });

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
