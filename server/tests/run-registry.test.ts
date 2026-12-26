import { describe, expect, it, vi } from 'vitest';
import { RunRegistry } from '../run-registry.js';

describe('RunRegistry', () => {
  it('keeps idle warnings in snapshots and replay without inventing activity or chat messages', () => {
    vi.useFakeTimers();
    try {
      const registry = new RunRegistry();
      const run = registry.start('quiet');
      const lastActivity = run.lastActivity;
      vi.advanceTimersByTime(15 * 60_000);
      registry.warnIfIdle(run);
      registry.warnIfIdle(run);
      expect(registry.snapshot('quiet')).toMatchObject({ isRunning: true, idleWarning: true });
      expect(registry.replay('quiet', 0).events).toHaveLength(1);
      expect(run.lastActivity).toBe(lastActivity);
      expect(run.messages).toEqual([]);
      registry.recordActivity(run);
      expect(registry.snapshot('quiet')?.idleWarning).toBe(false);
      expect(run.events.map(event => event.payload)).toEqual([{ idle: true }, { idle: false }]);
      registry.finish(run, true);
      registry.warnIfIdle(run);
      registry.recordActivity(run);
      expect(run.events).toHaveLength(3);
      expect(registry.snapshot('quiet')).toMatchObject({ isRunning: false, idleWarning: false, endReason: 'completed' });
      registry.forget('quiet');
    } finally { vi.useRealTimers(); }
  });

  it('exposes explicit stops in the event and short-lived snapshot without marking tools successful', () => {
    const registry = new RunRegistry();
    const run = registry.start('stopped');
    registry.emit(run, 'message.start', { message: { id: 'message', sessionId: 'stopped', role: 'assistant', createdAt: '', blocks: [{ id: 'tool', toolUseId: 'tool', kind: 'tool', name: 'Bash', input: {}, status: 'running' }] } });
    run.aborted = true;
    registry.finish(run, true);
    expect(run.events.at(-1)).toMatchObject({ type: 'run.finished', payload: { stopped: true } });
    expect(registry.snapshot('stopped')).toMatchObject({ stopped: true, isRunning: false, success: false, endReason: 'user_stopped' });
    expect(run.messages[0].blocks[0]).toMatchObject({ status: 'stopped' });
  });
  it('limits concurrent tasks and releases capacity after completion', () => {
    const registry = new RunRegistry(2);
    const first = registry.start('first');
    registry.start('second');
    expect(() => registry.start('third')).toThrow('最多同时运行 2');
    registry.finish(first, true);
    expect(registry.start('third').isRunning).toBe(true);
  });

  it('caps completed snapshots and byte-sized replay buffers', () => {
    const registry = new RunRegistry();
    for (let index = 0; index < 30; index++) registry.finish(registry.start(`done-${index}`), true);
    expect(registry.snapshot('done-0')).toBeNull();
    expect(registry.snapshot('done-29')).not.toBeNull();
    const run = registry.start('large');
    registry.emit(run, 'block.delta', { messageId: 'message', blockId: 'block', delta: 'a'.repeat(9 * 1024 * 1024) });
    expect(run.events).toHaveLength(0);
    expect(registry.replay('large', 0).needsReset).toBe(true);
  });

  it('sequences and replays events without allowing concurrent runs', () => {
    const registry = new RunRegistry();
    const run = registry.start('session-1');
    expect(() => registry.start('session-1')).toThrow(/已有任务/);
    registry.emit(run, 'run.started', { profile: '日常模型', effort: 'default' });
    registry.emit(run, 'run.finished', { success: true });
    expect(registry.replay('session-1', 1).events.map(event => event.seq)).toEqual([2]);
    expect(registry.snapshot('session-1')).toMatchObject({ lastSeq: 2 });
  });

  it('bridges permission decisions and emits their resolution', async () => {
    const registry = new RunRegistry();
    const run = registry.start('session-1');
    const pending = registry.requestPermission(run, 'tool-1', 'Bash', { command: 'pwd' });
    const request = run.pending.values().next().value!.request;
    expect(registry.respond('session-1', request.requestId, { allow: true })).toBe(true);
    await expect(pending).resolves.toEqual({ allow: true });
    expect(run.pending.size).toBe(0);
    expect(run.events.at(-1)).toMatchObject({ type: 'permission.resolved', payload: { allow: true } });
  });

  it('emits only one terminal event', () => {
    const registry = new RunRegistry();
    const run = registry.start('session-1');
    registry.finish(run, true);
    registry.finish(run, false, 'late error');
    expect(run.events.filter(event => event.type === 'run.finished')).toHaveLength(1);
    expect(run.isRunning).toBe(false);
  });

  it('prevents runs from racing asynchronous fork or deletion operations', () => {
    const registry = new RunRegistry();
    const release = registry.reserveIdleSession('session-1');
    expect(registry.isBusy('session-1')).toBe(true);
    expect(() => registry.start('session-1')).toThrow('导出、创建分支或删除');
    expect(() => registry.reserveIdleSession('session-1')).toThrow('处理中');
    release();
    const run = registry.start('session-1');
    expect(() => registry.reserveIdleSession('session-1')).toThrow('处理中');
    registry.finish(run, true);
    expect(registry.isBusy('session-1')).toBe(false);
  });

  it('keeps authoritative messages and permissions when the event buffer overflows', async () => {
    const registry = new RunRegistry();
    const run = registry.start('session-1');
    registry.emit(run, 'message.start', { message: { id: 'message-1', sessionId: run.sessionId, role: 'assistant', createdAt: '', blocks: [{ id: 'text', kind: 'text', text: '' }] } });
    const permission = registry.requestPermission(run, 'tool-1', 'Bash', { command: 'pwd' });
    for (let index = 0; index < 5005; index += 1) registry.emit(run, 'block.delta', { messageId: 'message-1', blockId: 'text', delta: 'x' });
    expect(registry.replay(run.sessionId, 0).needsReset).toBe(true);
    const snapshot = registry.snapshot(run.sessionId)!;
    expect(snapshot.messages?.[0].blocks[0]).toMatchObject({ text: 'x'.repeat(5005) });
    expect(snapshot.permissions).toHaveLength(1);
    expect(registry.replay(run.sessionId, snapshot.lastSeq).needsReset).toBe(false);
    expect(registry.listRunning()[0].sessionId).toBe('session-1');
    registry.finish(run, false, 'failed');
    await expect(permission).resolves.toMatchObject({ allow: false });
    expect(registry.snapshot(run.sessionId)).toMatchObject({ permissions: [], error: 'failed', isRunning: false });
  });
});
