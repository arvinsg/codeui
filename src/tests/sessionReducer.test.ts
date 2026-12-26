import { describe, expect, it } from 'vitest';
import { sessionReducer } from '../sessionReducer';
import type { RunEvent } from '../../shared/types';

const event = (type: string, seq: number, payload: unknown, runId = 'run-1'): RunEvent => ({ type, seq, payload, runId, sessionId: 'session-1' } as RunEvent);
const loaded = () => sessionReducer({}, { type: 'history', sessionId: 'session-1', messages: [], run: null });

describe('session event reconciliation', () => {
  it('restores idle warnings after reconnect and clears them on activity or completion without adding messages', () => {
    let state = sessionReducer(loaded(), { type: 'history', sessionId: 'session-1', messages: [], run: { runId: 'run-1', isRunning: true, idleWarning: true, lastSeq: 3 } });
    expect(state['session-1']).toMatchObject({ running: true, idleWarning: true, messages: [], runError: null });
    state = sessionReducer(state, { type: 'event', event: event('run.idle', 4, { idle: false }) });
    expect(state['session-1'].idleWarning).toBe(false);
    state = sessionReducer(state, { type: 'event', event: event('run.idle', 5, { idle: true }) });
    expect(state['session-1'].idleWarning).toBe(true);
    state = sessionReducer(state, { type: 'event', event: event('run.finished', 6, { success: false, stopped: true, endReason: 'server_shutdown' }) });
    expect(state['session-1']).toMatchObject({ running: false, idleWarning: false, runOutcome: 'stopped', runEndReason: 'server_shutdown', messages: [] });
    state = sessionReducer(state, { type: 'event', event: event('run.idle', 7, { idle: true }) });
    expect(state['session-1'].idleWarning).toBe(false);
    state = sessionReducer(state, { type: 'subscription', sessionId: 'session-1', run: { runId: 'run-1', isRunning: false, success: false, stopped: true, endReason: 'server_shutdown', lastSeq: 7 } });
    expect(state['session-1'].runOutcome).toBe('stopped');
    state = sessionReducer(state, { type: 'event', event: event('run.started', 1, { profile: 'model', effort: 'default' }, 'next') });
    expect(state['session-1'].runEndReason).toBeUndefined();
    expect(state['session-1'].idleWarning).toBe(false);
    state = sessionReducer(state, { type: 'event', event: event('run.idle', 2, { idle: true }, 'next') });
    state = sessionReducer(state, { type: 'subscription', sessionId: 'session-1', run: null });
    expect(state['session-1'].idleWarning).toBe(false);
  });

  it('coalesces deltas into one block and replaces it with the complete message', () => {
    let state = loaded();
    state = sessionReducer(state, { type: 'event', event: event('message.start', 1, { message: { id: 'msg-1', sessionId: 'session-1', role: 'assistant', blocks: [] } }) });
    state = sessionReducer(state, { type: 'event', event: event('block.start', 2, { messageId: 'msg-1', block: { id: 'msg-1:0', kind: 'text', text: '' } }) });
    state = sessionReducer(state, { type: 'event', event: event('block.delta', 3, { messageId: 'msg-1', blockId: 'msg-1:0', delta: 'Hello ' }) });
    state = sessionReducer(state, { type: 'event', event: event('block.delta', 4, { messageId: 'msg-1', blockId: 'msg-1:0', delta: 'world' }) });
    state = sessionReducer(state, { type: 'event', event: event('message.complete', 5, { message: { id: 'msg-1', sessionId: 'session-1', role: 'assistant', blocks: [{ id: 'msg-1:0', kind: 'text', text: 'Hello world' }] } }) });
    expect(state['session-1'].messages).toHaveLength(1);
    expect(state['session-1'].messages[0].blocks).toHaveLength(1);
    expect(state['session-1'].messages[0].blocks[0]).toMatchObject({ text: 'Hello world' });
  });

  it('keeps a tool result when the complete assistant message arrives', () => {
    let state = loaded();
    state = sessionReducer(state, { type: 'event', event: event('message.start', 1, { message: { id: 'msg-1', sessionId: 'session-1', role: 'assistant', blocks: [{ id: 'msg-1:0', kind: 'tool', toolUseId: 'tool-1', name: 'Edit', input: {}, status: 'running' }] } }) });
    state = sessionReducer(state, { type: 'event', event: event('tool.result', 2, { toolUseId: 'tool-1', output: 'done', isError: false }) });
    state = sessionReducer(state, { type: 'event', event: event('message.complete', 3, { message: { id: 'msg-1', sessionId: 'session-1', role: 'assistant', blocks: [{ id: 'msg-1:0', kind: 'tool', toolUseId: 'tool-1', name: 'Edit', input: { file_path: '/a' }, status: 'running' }] } }) });
    expect(state['session-1'].messages[0].blocks[0]).toMatchObject({ output: 'done', status: 'complete', input: { file_path: '/a' } });
  });

  it('merges distinct blocks that share one API message ID', () => {
    let state = loaded();
    state = sessionReducer(state, { type: 'event', event: event('message.complete', 1, { message: { id: 'msg-1', sessionId: 'session-1', role: 'assistant', blocks: [{ id: 'msg-1:uuid-a:0', kind: 'thinking', text: 'think' }] } }) });
    state = sessionReducer(state, { type: 'event', event: event('message.complete', 2, { message: { id: 'msg-1', sessionId: 'session-1', role: 'assistant', blocks: [{ id: 'msg-1:uuid-b:0', kind: 'text', text: 'answer' }] } }) });
    state = sessionReducer(state, { type: 'event', event: event('message.start', 3, { message: { id: 'msg-1', sessionId: 'session-1', role: 'assistant', blocks: [] } }) });
    expect(state['session-1'].messages).toHaveLength(1);
    expect(state['session-1'].messages[0].blocks).toHaveLength(2);
  });

  it('skips replayed deltas for messages already loaded from disk', () => {
    let state = sessionReducer({}, { type: 'history', sessionId: 'session-1', messages: [{ id: 'msg-1', sessionId: 'session-1', role: 'assistant', createdAt: '', blocks: [{ id: 'msg-1:disk:0', kind: 'text', text: 'Hello' }] }], run: null });
    state = sessionReducer(state, { type: 'event', replay: true, event: event('block.start', 1, { messageId: 'msg-1', block: { id: 'msg-1:stream:0', kind: 'text', text: '' } }) });
    state = sessionReducer(state, { type: 'event', replay: true, event: event('block.delta', 2, { messageId: 'msg-1', blockId: 'msg-1:stream:0', delta: 'Hello' }) });
    expect(state['session-1'].messages[0].blocks).toHaveLength(1);
    expect(state['session-1'].messages[0].blocks[0]).toMatchObject({ text: 'Hello' });
    expect(state['session-1'].lastSeqByRun['run-1']).toBe(2);
  });

  it('queues live events received while history is loading', () => {
    let state = sessionReducer({}, { type: 'loading', sessionId: 'session-1' });
    state = sessionReducer(state, { type: 'event', event: event('message.user', 1, { message: { id: 'user-1', sessionId: 'session-1', role: 'user', blocks: [{ id: 'user-1:0', kind: 'text', text: 'new prompt' }] } }) });
    state = sessionReducer(state, { type: 'history', sessionId: 'session-1', messages: [], run: null });
    expect(state['session-1'].messages).toHaveLength(1);
    expect(state['session-1'].messages[0].id).toBe('user-1');
  });

  it('ignores duplicate sequence numbers and resolves permissions', () => {
    let state = loaded();
    const request = { requestId: 'permission-1', sessionId: 'session-1', toolUseId: 'tool-1', toolName: 'Bash', input: { command: 'ls' } };
    state = sessionReducer(state, { type: 'event', event: event('permission.request', 1, { request }) });
    state = sessionReducer(state, { type: 'event', event: event('permission.request', 1, { request }) });
    expect(state['session-1'].permissions).toHaveLength(1);
    state = sessionReducer(state, { type: 'event', event: event('permission.resolved', 2, { requestId: 'permission-1', allow: true }) });
    expect(state['session-1'].permissions).toHaveLength(0);
  });

  it('does not duplicate tools when final and streamed block IDs differ', () => {
    let state = loaded();
    state = sessionReducer(state, { type: 'event', event: event('message.complete', 1, { message: { id: 'msg', role: 'assistant', blocks: [{ id: 'stream', kind: 'tool', toolUseId: 'tool', name: 'Bash', input: {}, status: 'running' }] } }) });
    state = sessionReducer(state, { type: 'event', event: event('tool.result', 2, { toolUseId: 'tool', output: 'done', isError: false }) });
    state = sessionReducer(state, { type: 'event', event: event('message.complete', 3, { message: { id: 'msg', role: 'assistant', blocks: [{ id: 'final', kind: 'tool', toolUseId: 'tool', name: 'Bash', input: { command: 'pwd' }, status: 'running' }] } }) });
    expect(state['session-1'].messages[0].blocks).toHaveLength(1);
    expect(state['session-1'].messages[0].blocks[0]).toMatchObject({ output: 'done', input: { command: 'pwd' }, status: 'complete' });
  });

  it('restores current output and pending approvals from a snapshot after reset or session switching', () => {
    let state = loaded();
    state = sessionReducer(state, { type: 'event', event: event('run.started', 1, { profile: '日常模型', effort: 'default' }) });
    state = sessionReducer(state, { type: 'reset', sessionId: 'session-1' });
    const message = { id: 'live', sessionId: 'session-1', role: 'assistant' as const, createdAt: '', blocks: [{ id: 'text', kind: 'text' as const, text: 'Recovered' }] };
    const request = { requestId: 'permission', sessionId: 'session-1', toolUseId: 'tool', toolName: 'Bash', input: {} };
    state = sessionReducer(state, { type: 'history', sessionId: 'session-1', messages: [], run: { runId: 'run-1', isRunning: true, lastSeq: 6000, messages: [message], permissions: [request] } });
    state = sessionReducer(state, { type: 'event', replay: true, event: event('block.delta', 5999, { messageId: 'live', blockId: 'text', delta: 'duplicate' }) });
    expect(state['session-1'].messages).toEqual([message]);
    expect(state['session-1'].permissions).toEqual([request]);
    expect(state['session-1'].lastSeqByRun['run-1']).toBe(6000);
    state = sessionReducer(state, { type: 'event', event: event('run.finished', 6001, { success: true }) });
    expect(state['session-1'].permissions).toEqual([]);
  });

  it('does not lose live events newer than an in-flight history snapshot', () => {
    let state = sessionReducer(loaded(), { type: 'loading', sessionId: 'session-1' });
    const message = { id: 'live', sessionId: 'session-1', role: 'assistant' as const, createdAt: '', blocks: [{ id: 'text', kind: 'text' as const, text: 'Before' }] };
    state = sessionReducer(state, { type: 'event', event: event('block.delta', 11, { messageId: 'live', blockId: 'text', delta: ' after' }) });
    state = sessionReducer(state, { type: 'history', sessionId: 'session-1', messages: [], run: { runId: 'run-1', isRunning: true, lastSeq: 10, messages: [message], permissions: [] } });
    expect(state['session-1'].messages[0].blocks[0]).toMatchObject({ text: 'Before after' });
  });

  it('keeps chronological order when a live run is longer than the transcript page', () => {
    const messages = ['early', 'middle', 'latest'].map(id => ({ id, sessionId: 'session-1', role: 'assistant' as const, createdAt: '', blocks: [{ id: `${id}:0`, kind: 'text' as const, text: id }] }));
    const state = sessionReducer({}, { type: 'history', sessionId: 'session-1', messages: [messages[2]], run: { runId: 'run-1', isRunning: true, lastSeq: 6000, messages, permissions: [] }, hasMore: true, offset: 1 });
    expect(state['session-1'].messages.map(message => message.id)).toEqual(['early', 'middle', 'latest']);
  });
});
