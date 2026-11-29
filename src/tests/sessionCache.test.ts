import { describe, expect, it } from 'vitest';
import { sessionReducer, type SessionsViewState } from '../sessionReducer';
import { pruneSessionViews } from '../sessionCache';
import type { DisplayMessage } from '../../shared/types';

const messages = (start: number, count: number): DisplayMessage[] => Array.from({ length: count }, (_, index) => ({ id: `message-${start + index}`, sessionId: 'session', role: 'user', createdAt: '', blocks: [{ id: `text-${start + index}`, kind: 'text', text: `message ${start + index}` }] }));

describe('conversation cache limits', () => {
  it('bounds long conversations, pages backward and can return to the latest window', () => {
    let state = sessionReducer({}, { type: 'history', sessionId: 'session', messages: messages(100, 400), run: null });
    expect(state.session.messages).toHaveLength(300);
    expect(state.session.messages[0].id).toBe('message-200');
    expect(state.session.hasMore).toBe(true);
    state = sessionReducer(state, { type: 'history.older', sessionId: 'session', messages: messages(0, 200), hasMore: false, offset: 300 });
    expect(state.session.messages).toHaveLength(300);
    expect(state.session.messages[0].id).toBe('message-0');
    expect(state.session.hasNewer).toBe(true);
    state = sessionReducer(state, { type: 'history', sessionId: 'session', messages: messages(400, 100), run: null, hasMore: true });
    expect(state.session.messages[0].id).toBe('message-400');
    expect(state.session.hasNewer).toBe(false);
  });

  it('evicts idle cached sessions but protects selected sessions, running tasks and approvals', () => {
    let state: SessionsViewState = {};
    for (let index = 0; index < 30; index++) state = sessionReducer(state, { type: 'history', sessionId: `session-${index}`, messages: messages(0, 10), run: null });
    state['session-0'].running = true;
    state['session-1'].permissions = [{ requestId: 'approval', sessionId: 'session-1', toolName: 'Bash', toolUseId: 'tool', input: {} }];
    state = pruneSessionViews(state, 'session-2');
    expect(Object.keys(state)).toHaveLength(12);
    for (const id of ['session-0', 'session-1', 'session-2', 'session-29']) expect(state[id]).toBeDefined();
    state = pruneSessionViews(state, 'session-2', new Set(['session-29']));
    expect(Object.keys(state)).toEqual(['session-29']);
  });

  it('also limits large messages by estimated bytes rather than only their count', () => {
    const large = messages(0, 100).map(message => ({ ...message, blocks: [{ id: message.id, kind: 'text' as const, text: '大'.repeat(100_000) }] }));
    const state = sessionReducer({}, { type: 'history', sessionId: 'session', messages: large, run: null });
    expect(state.session.messages.length).toBeLessThan(50);
    expect(state.session.hasMore).toBe(true);
  });
});
