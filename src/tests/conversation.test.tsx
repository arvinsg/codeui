import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DisplayBlock, DisplayMessage, RunEvent } from '../../shared/types';
import { applyMessageEvent } from '../../shared/message-state';
import { conversationTurns, runningDescription, turnPresentation } from '../conversation';
import { ConversationTurn } from '../components/ConversationTurn';
import { ChatView } from '../components/ChatView';
import { Markdown } from '../components/Markdown';
import { highlightCode } from '../codeHighlight';
import { sessionReducer } from '../sessionReducer';

vi.mock('../components/useChatScroll', () => ({ useChatScroll: () => ({
  scrollRef: { current: null }, columnRef: { current: null }, onScroll: vi.fn(), pauseFollowing: vi.fn(), navigateTo: vi.fn(), followLatest: vi.fn(), showBack: false, hasNewContent: false,
}) }));

const message = (id: string, blocks: DisplayBlock[], role: DisplayMessage['role'] = 'assistant'): DisplayMessage => ({ id, sessionId: 'session', role, createdAt: '', blocks });
const text = (id: string, content = id): DisplayBlock => ({ id, kind: 'text', text: content });
const tool: DisplayBlock = { id: 'tool', kind: 'tool', toolUseId: 'tool', name: 'Bash', input: { command: 'pwd' }, status: 'running' };

describe('conversation presentation', () => {
  it('shows quiet-task guidance outside the conversation and explains a service shutdown separately', () => {
    const view = sessionReducer({}, { type: 'history', sessionId: 'session', messages: [], run: { runId: 'run', isRunning: true, idleWarning: true, lastSeq: 1 } }).session;
    const render = (value: typeof view) => renderToStaticMarkup(<ChatView sessionId="session" view={value} positions={new Map()} onLoadOlder={() => {}} />);
    expect(render(view)).toContain('平台未自动停止');
    expect(render(view)).not.toContain('class="user-bubble"');
    expect(render({ ...view, idleWarning: false })).not.toContain('平台未自动停止');
    expect(render({ ...view, permissions: [{ requestId: 'request', sessionId: 'session', toolUseId: 'tool', toolName: 'Bash', input: {} }] })).not.toContain('平台未自动停止');
    expect(render({ ...view, running: false, runOutcome: 'stopped', runEndReason: 'server_shutdown' })).toContain('服务关闭，本轮已停止');
  });

  it('groups multi-message tool runs by user turn, including a partial history window', () => {
    const messages = [message('partial', [text('old')]), message('user', [text('prompt')], 'user'), message('first', [tool]), message('last', [text('answer')])];
    expect(conversationTurns(messages).map(turn => [turn.id, turn.messages.length])).toEqual([['partial', 1], ['user', 3]]);
    expect(conversationTurns(messages.slice(1))[0].id).toBe('user');
  });

  it('keeps every final text block after the last process block', () => {
    const messages = [message('first', [text('intro'), tool]), message('last', [text('answer-a'), text('answer-b')])];
    expect([...turnPresentation(messages).finalIds]).toEqual(['answer-a', 'answer-b']);
    expect([...turnPresentation([message('interrupted', [text('intro'), tool])]).finalIds]).toEqual(['intro']);
  });

  it('keeps old reply actions available during a subsequent run and groups process controls', () => {
    const html = renderToStaticMarkup(<ConversationTurn messages={[message('first', [text('intro'), tool]), message('last', [text('answer')])]} running />);
    expect((html.match(/aria-label="复制回复"/g) || []).length).toBe(2);
    expect((html.match(/class="process-toggle"/g) || []).length).toBe(1);
    expect(html).toContain('执行过程');
  });

  it('derives running phases from current-turn evidence instead of the selected engine name', () => {
    const view = sessionReducer({}, { type: 'history', sessionId: 'session', run: null, messages: [message('user', [text('question')], 'user'), message('assistant', [{ id: 'thinking', kind: 'thinking', text: '检查问题' }])] }).session;
    expect(runningDescription(view)).toBe('思考中');
    expect(runningDescription({ ...view, messages: [...view.messages, message('tool-message', [tool])] })).toBe('正在执行工具');
    expect(runningDescription({ ...view, messages: [...view.messages, message('answer', [text('body')])] })).toBe('正在回复');
    expect(runningDescription({ ...view, permissions: [{ requestId: 'request', sessionId: 'session', toolUseId: 'tool', toolName: 'Bash', input: {} }] })).toBe('等待你的确认');
    expect(runningDescription({ ...view, hasNewer: true })).toBe('任务进行中');
  });

  it('preserves unrelated message identities on tool and terminal events', () => {
    const messages = [message('history', [text('old')]), message('current', [tool])];
    const result: RunEvent = { type: 'tool.result', sessionId: 'session', runId: 'run', seq: 1, payload: { toolUseId: 'tool', output: 'done', isError: false } };
    expect(applyMessageEvent(messages, result)[0]).toBe(messages[0]);
    const stopped: RunEvent = { type: 'run.finished', sessionId: 'session', runId: 'run', seq: 2, payload: { success: true, stopped: true } };
    const next = applyMessageEvent(messages, stopped);
    expect(next[0]).toBe(messages[0]);
    expect(next[1].blocks[0]).toMatchObject({ status: 'stopped' });
  });

  it('distinguishes stopped snapshots and clears the outcome when a new run starts', () => {
    let state = sessionReducer({}, { type: 'history', sessionId: 'session', messages: [], run: { runId: 'run', isRunning: false, stopped: true, lastSeq: 2 } });
    expect(state.session.runOutcome).toBe('stopped');
    state = sessionReducer(state, { type: 'event', event: { type: 'run.started', sessionId: 'session', runId: 'next', seq: 1, payload: { profile: 'model', effort: 'default' } } });
    expect(state.session.runOutcome).toBeUndefined();
    state = sessionReducer(state, { type: 'event', event: { type: 'run.finished', sessionId: 'session', runId: 'next', seq: 2, payload: { success: false } } });
    expect(state.session.runOutcome).toBe('failed');
    state = sessionReducer(state, { type: 'subscription', sessionId: 'session', run: { runId: 'next', isRunning: false, success: false, lastSeq: 2 } });
    expect(state.session.runOutcome).toBe('failed');
  });
});

describe('bounded code rendering', () => {
  it('uses the fence language and preserves code as plain text during streaming', () => {
    const html = renderToStaticMarkup(<Markdown text={'```ts\nconst value = 1;\n```'} streaming />);
    expect(html).toContain('TypeScript');
    expect(html).toContain('const value = 1;');
    expect(html).not.toContain('hljs-keyword');
  });

  it('keeps Mermaid source visible while the response is streaming', () => {
    const html = renderToStaticMarkup(<Markdown text={'```mermaid\nflowchart LR\n  A --> B\n```'} streaming />);
    expect(html).toContain('Mermaid');
    expect(html).toContain('flowchart LR');
    expect(html).toContain('显示图表');
  });

  it('highlights registered languages without treating source HTML as markup', () => {
    expect(highlightCode('const value = 1;', 'ts')).toContain('hljs-keyword');
    const html = highlightCode('<img src=x onerror="alert(1)"><script>alert(1)</script>', 'html');
    expect(html).toContain('&lt;');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
  });

  it('falls back for unknown languages and oversized code', () => {
    expect(highlightCode('hello', 'unknown')).toBeUndefined();
    expect(highlightCode('const '.repeat(6000), 'js')).toBeUndefined();
  });
});
