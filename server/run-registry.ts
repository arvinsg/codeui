import { randomUUID } from 'node:crypto';
import type { DisplayMessage, PermissionRequest, RunEvent, RunEventPayload, RunEventType, RunSnapshot } from '../shared/types.js';
import { applyMessageEvent } from '../shared/message-state.js';

export type PermissionDecision = {
  allow: boolean;
  updatedInput?: Record<string, unknown>;
  message?: string;
};

type PendingPermission = {
  request: PermissionRequest;
  resolve: (decision: PermissionDecision) => void;
};

export type ChatRun = {
  sessionId: string;
  runId: string;
  requestId?: string;
  isRunning: boolean;
  seq: number;
  events: RunEvent[];
  messages: DisplayMessage[];
  error?: string;
  pending: Map<string, PendingPermission>;
  query: { interrupt(): Promise<void>; close?(): void } | null;
  abortController: AbortController;
  aborted: boolean;
};

const COMPLETED_RETENTION_MS = 5 * 60 * 1000;
const MAX_EVENTS = 5000;

export class RunRegistry {
  private readonly runs = new Map<string, ChatRun>();
  private readonly listeners = new Set<(event: RunEvent) => void>();
  private readonly reservedSessionIds = new Set<string>();

  isBusy(sessionId: string): boolean {
    return Boolean(this.runs.get(sessionId)?.isRunning) || this.reservedSessionIds.has(sessionId);
  }

  reserveIdleSession(sessionId: string): () => void {
    if (this.isBusy(sessionId)) throw new Error('当前会话正在运行或处理中，请稍后重试');
    this.reservedSessionIds.add(sessionId);
    return () => this.reservedSessionIds.delete(sessionId);
  }

  subscribe(listener: (event: RunEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start(sessionId: string, requestId?: string): ChatRun {
    if (this.reservedSessionIds.has(sessionId)) throw new Error('当前会话正在 Fork 或删除，请稍后重试');
    const current = this.runs.get(sessionId);
    if (current?.isRunning) throw new Error('当前会话已有任务在运行');
    const run: ChatRun = {
      sessionId,
      runId: randomUUID(),
      requestId,
      isRunning: true,
      seq: 0,
      events: [],
      messages: [],
      pending: new Map(),
      query: null,
      abortController: new AbortController(),
      aborted: false,
    };
    this.runs.set(sessionId, run);
    return run;
  }

  get(sessionId: string): ChatRun | undefined {
    return this.runs.get(sessionId);
  }

  snapshot(sessionId: string): RunSnapshot | null {
    const run = this.runs.get(sessionId);
    return run ? { runId: run.runId, requestId: run.requestId, isRunning: run.isRunning, lastSeq: run.seq, messages: run.messages, permissions: [...run.pending.values()].map(item => item.request), error: run.error } : null;
  }

  listRunning(): Array<RunSnapshot & { sessionId: string }> {
    return [...this.runs.values()]
      .filter(run => run.isRunning)
      .map(run => ({ sessionId: run.sessionId, runId: run.runId, isRunning: true, lastSeq: run.seq }));
  }

  emit<T extends RunEventType>(run: ChatRun, type: T, payload: RunEventPayload[T]): RunEvent<T> {
    run.seq += 1;
    const event = { sessionId: run.sessionId, runId: run.runId, seq: run.seq, type, payload } as RunEvent<T>;
    run.messages = applyMessageEvent(run.messages, event);
    run.events.push(event);
    if (run.events.length > MAX_EVENTS) run.events.splice(0, run.events.length - MAX_EVENTS);
    for (const listener of this.listeners) listener(event);
    return event;
  }

  finish(run: ChatRun, success: boolean, error?: string): void {
    if (!run.isRunning) return;
    this.cancelPending(run, '当前任务已结束');
    run.isRunning = false;
    run.error = error;
    this.emit(run, 'run.finished', { success, ...(error ? { error } : {}) });
    run.query = null;
    const timer = setTimeout(() => {
      if (this.runs.get(run.sessionId) === run && !run.isRunning) this.runs.delete(run.sessionId);
    }, COMPLETED_RETENTION_MS);
    timer.unref();
  }

  replay(sessionId: string, lastSeq: number): { events: RunEvent[]; needsReset: boolean } {
    const run = this.runs.get(sessionId);
    if (!run) return { events: [], needsReset: false };
    const firstSeq = run.events[0]?.seq ?? run.seq;
    if (lastSeq < firstSeq - 1 || lastSeq > run.seq) return { events: [], needsReset: true };
    return { events: run.events.filter(event => event.seq > lastSeq), needsReset: false };
  }

  requestPermission(run: ChatRun, toolUseId: string, toolName: string, input: Record<string, unknown>): Promise<PermissionDecision> {
    if (!run.isRunning || run.aborted) return Promise.resolve({ allow: false, message: '当前任务已结束' });
    const request: PermissionRequest = {
      requestId: randomUUID(),
      sessionId: run.sessionId,
      toolUseId,
      toolName,
      input,
    };
    return new Promise(resolve => {
      run.pending.set(request.requestId, { request, resolve });
      this.emit(run, 'permission.request', { request });
    });
  }

  respond(sessionId: string, requestId: string, decision: PermissionDecision): boolean {
    const run = this.runs.get(sessionId);
    const pending = run?.pending.get(requestId);
    if (!run || !pending) return false;
    run.pending.delete(requestId);
    this.emit(run, 'permission.resolved', { requestId, allow: decision.allow });
    pending.resolve(decision);
    return true;
  }

  cancelPending(run: ChatRun, message: string): void {
    for (const requestId of [...run.pending.keys()]) {
      this.respond(run.sessionId, requestId, { allow: false, message });
    }
  }
}
