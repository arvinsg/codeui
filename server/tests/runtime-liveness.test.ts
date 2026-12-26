import { afterEach, describe, expect, it, vi } from 'vitest';
import { query, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { AgentRuntime } from '../runtime.js';
import { RunRegistry } from '../run-registry.js';
import { AppStore } from '../store.js';
import { ConfigurationStore } from '../configuration.js';

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: vi.fn() }));
vi.mock('../transcript.js', async importOriginal => ({ ...await importOriginal<typeof import('../transcript.js')>(), findSessionTranscript: vi.fn().mockResolvedValue(null) }));

const runtimes: AgentRuntime[] = [];
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.shutdown();
  vi.useRealTimers();
  vi.clearAllMocks();
});

function setup() {
  const store = new AppStore(':memory:');
  const project = store.importProject('/tmp/arvin-liveness-tests');
  const session = store.createSession(project.id);
  const configuration = new ConfigurationStore(':memory:');
  configuration.saveProfile({ name: 'isolated', env: { ANTHROPIC_BASE_URL: 'https://never-request.invalid', ANTHROPIC_AUTH_TOKEN: 'test-token' } });
  const registry = new RunRegistry();
  const runtime = new AgentRuntime(store, registry, configuration);
  runtimes.push(runtime);
  return { runtime, registry, sessionId: session.id };
}

function pause(signal: AbortSignal, milliseconds?: number): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) { resolve(); return; }
    const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve(); };
    const timer = milliseconds === undefined ? undefined : setTimeout(finish, milliseconds);
    signal.addEventListener('abort', finish, { once: true });
  });
}

const sdk = (message: unknown) => message as SDKMessage;
const completed = sdk({ type: 'result', subtype: 'success', is_error: false, result: 'done' });
const partial = sdk({ type: 'assistant', uuid: 'partial', message: { id: 'partial', role: 'assistant', content: [{ type: 'text', text: 'Still working...' }] } });

describe('non-destructive runtime activity checks', () => {
  it.each([
    { name: 'tool progress', message: { type: 'tool_progress', tool_use_id: 'tool', tool_name: 'Bash', elapsed_time_seconds: 240 } },
    { name: 'nested tool progress', message: { type: 'tool_progress', parent_tool_use_id: 'parent', tool_use_id: 'tool', tool_name: 'Bash', elapsed_time_seconds: 240 } },
    { name: 'background task progress', message: { type: 'system', subtype: 'task_progress', task_id: 'background' } },
    { name: 'API retries', message: { type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 5, error_status: 503 } },
    { name: 'compaction status', message: { type: 'system', subtype: 'status', status: 'compacting' } },
    { name: 'thinking progress', message: { type: 'system', subtype: 'thinking_tokens', estimated_tokens: 100 } },
  ])('recognizes $name without needing chat output', async ({ message }) => {
    vi.useFakeTimers();
    const { runtime, registry, sessionId } = setup();
    const close = vi.fn();
    vi.mocked(query).mockImplementation(({ options }) => Object.assign((async function* () {
      const signal = options!.abortController!.signal;
      for (let index = 0; index < 5; index++) {
        await pause(signal, 4 * 60_000);
        if (signal.aborted) return;
        yield sdk({ ...message, session_id: sessionId });
      }
      await pause(signal);
    })(), { close }) as unknown as ReturnType<typeof query>);
    const run = runtime.execute({ sessionId, text: 'Long-running tool' });
    await vi.advanceTimersByTimeAsync(21 * 60_000);
    expect(registry.snapshot(sessionId)).toMatchObject({ isRunning: true, idleWarning: false });
    expect(run.events.some(event => event.type === 'run.idle')).toBe(false);
    expect(close).not.toHaveBeenCalled();
    expect(run.abortController.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(registry.snapshot(sessionId)).toMatchObject({ isRunning: true, idleWarning: true });
    expect(close).not.toHaveBeenCalled();
    await runtime.abort(sessionId);
    expect(registry.snapshot(sessionId)).toMatchObject({ success: false, stopped: true, endReason: 'user_stopped', idleWarning: false });
  });

  it('warns once for a silent tool without stopping it, releasing its lock or losing its output', async () => {
    vi.useFakeTimers();
    const { runtime, registry, sessionId } = setup();
    const close = vi.fn();
    vi.mocked(query).mockImplementation(({ options }) => Object.assign((async function* () {
      yield sdk({ type: 'assistant', uuid: 'tool-message', message: { id: 'tool-message', role: 'assistant', content: [{ type: 'tool_use', id: 'tool', name: 'Bash', input: { command: 'long job' } }] } });
      await pause(options!.abortController!.signal);
    })(), { close }) as unknown as ReturnType<typeof query>);
    const run = runtime.execute({ sessionId, text: 'Silent long-running job' });
    await vi.advanceTimersByTimeAsync(14 * 60_000);
    expect(run.idleWarning).toBe(false);
    const activity = run.lastActivity;
    await vi.advanceTimersByTimeAsync(46 * 60_000);
    expect(run.isRunning).toBe(true);
    expect(run.lastActivity).toBe(activity);
    expect(run.events.filter(event => event.type === 'run.idle')).toHaveLength(1);
    expect(run.messages.at(-1)?.blocks[0]).toMatchObject({ kind: 'tool', status: 'running' });
    expect(run.error).toBeUndefined();
    expect(close).not.toHaveBeenCalled();
    expect(() => runtime.execute({ sessionId, text: 'Duplicate job' })).toThrow('已有任务');
    expect(query).toHaveBeenCalledTimes(1);
    await runtime.abort(sessionId);
    expect(run.messages.at(-1)?.blocks[0]).toMatchObject({ status: 'stopped' });
    const eventCount = run.events.length;
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(run.events).toHaveLength(eventCount);
    expect(run.events.filter(event => event.type === 'run.finished')).toHaveLength(1);
  });

  it('withdraws a warning on an undisplayed event and can warn again after a new quiet period', async () => {
    vi.useFakeTimers();
    const { runtime, registry, sessionId } = setup();
    vi.mocked(query).mockImplementation(({ options }) => (async function* () {
      await pause(options!.abortController!.signal, 16 * 60_000);
      yield sdk({ type: 'system', subtype: 'task_notification', status: 'completed', task_id: 'background' });
      await pause(options!.abortController!.signal);
    })() as ReturnType<typeof query>);
    const run = runtime.execute({ sessionId, text: 'Watch a quiet task' });
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(registry.snapshot(sessionId)?.idleWarning).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(registry.snapshot(sessionId)?.idleWarning).toBe(false);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(run.events.filter(event => event.type === 'run.idle').map(event => event.payload)).toEqual([{ idle: true }, { idle: false }, { idle: true }]);
    expect(run.messages).toHaveLength(1);
  });

  it('starts a fresh quiet period after the final approval and distinguishes server shutdown', async () => {
    vi.useFakeTimers();
    const { runtime, registry, sessionId } = setup();
    vi.mocked(query).mockImplementation(({ options }) => (async function* () { await pause(options!.abortController!.signal); })() as ReturnType<typeof query>);
    const run = runtime.execute({ sessionId, text: 'Wait for approval' });
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(run.idleWarning).toBe(true);
    const permission = registry.requestPermission(run, 'tool', 'Bash', {});
    expect(run.idleWarning).toBe(false);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(run.isRunning).toBe(true);
    expect(run.idleWarning).toBe(false);
    runtime.respondPermission(sessionId, run.pending.keys().next().value!, { allow: true });
    await permission;
    await vi.advanceTimersByTimeAsync(14 * 60_000);
    expect(run.idleWarning).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(run.idleWarning).toBe(true);
    await runtime.shutdown();
    expect(registry.snapshot(sessionId)).toMatchObject({ isRunning: false, stopped: true, success: false, idleWarning: false, endReason: 'server_shutdown', permissions: [] });
  });
});

describe('authoritative completion outcomes', () => {
  it.each([{ messages: [] }, { messages: [partial] }])('does not claim completion when the CLI closes without a result: %j', async ({ messages }) => {
    const { runtime, registry, sessionId } = setup();
    vi.mocked(query).mockImplementation(() => (async function* () { yield* messages; })() as ReturnType<typeof query>);
    runtime.execute({ sessionId, text: 'Incomplete run' });
    await vi.waitFor(() => expect(registry.snapshot(sessionId)?.isRunning).toBe(false));
    expect(registry.snapshot(sessionId)).toMatchObject({ success: false, endReason: 'agent_exited' });
    expect(registry.snapshot(sessionId)?.error).toContain('未收到最终执行结果');
    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each([{ errors: [] }, { errors: ['   '] }])('keeps explicit errors with empty details failed: %j', async ({ errors }) => {
    const { runtime, registry, sessionId } = setup();
    vi.mocked(query).mockImplementation(() => (async function* () { yield sdk({ type: 'result', subtype: 'error_max_turns', is_error: true, errors }); })() as ReturnType<typeof query>);
    runtime.execute({ sessionId, text: 'Failed run' });
    await vi.waitFor(() => expect(registry.snapshot(sessionId)?.isRunning).toBe(false));
    expect(registry.snapshot(sessionId)).toMatchObject({ success: false, endReason: 'failed', error: 'Claude 执行失败：error_max_turns' });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('clears a warning on a normal final result and never substitutes it for an exit error', async () => {
    vi.useFakeTimers();
    const { runtime, registry, sessionId } = setup();
    vi.mocked(query).mockImplementationOnce(({ options }) => (async function* () {
      yield partial;
      await pause(options!.abortController!.signal, 16 * 60_000);
      yield completed;
    })() as ReturnType<typeof query>);
    runtime.execute({ sessionId, text: 'Eventually completes' });
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(registry.snapshot(sessionId)?.idleWarning).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(registry.snapshot(sessionId)).toMatchObject({ success: true, idleWarning: false, endReason: 'completed' });
    expect(registry.snapshot(sessionId)?.error).toBeUndefined();
    vi.mocked(query).mockImplementationOnce(() => (async function* () { yield partial; throw new Error('Claude Code process exited with code 1'); })() as ReturnType<typeof query>);
    runtime.execute({ sessionId, text: 'Process exits' });
    await vi.waitFor(() => expect(registry.snapshot(sessionId)?.isRunning).toBe(false));
    expect(registry.snapshot(sessionId)).toMatchObject({ success: false, endReason: 'failed', error: 'Claude Code process exited with code 1' });
  });
});
