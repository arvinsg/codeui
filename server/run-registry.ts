import { randomUUID } from 'node:crypto';
import type { DisplayMessage, PermissionRequest, RunEndReason, RunEvent, RunEventPayload, RunEventType, RunSnapshot } from '../shared/types.js';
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
  success?: boolean;
  endReason?: RunEndReason;
  idleWarning: boolean;
  pending: Map<string, PendingPermission>;
  query: { interrupt(): Promise<void>; close?(): void } | null;
  abortController: AbortController;
  aborted: boolean;
  lastActivity: number;
  userMessagePersisted?: boolean;
};

const COMPLETED_RETENTION_MS = 5 * 60 * 1000;
const MAX_EVENTS = 5000;
const MAX_EVENT_BYTES = 8 * 1024 * 1024;

export class RunRegistry {
  private readonly runs = new Map<string, ChatRun>();
  private readonly listeners = new Set<(event: RunEvent) => void>();
  private readonly reservedSessionIds = new Set<string>();
  private readonly expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly eventSizes = new WeakMap<ChatRun, { bytes: number; sizes: number[] }>();
  private readonly completedBytes = new Map<string, number>();

  constructor(private readonly maxConcurrent = 4) {}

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
    if (this.reservedSessionIds.has(sessionId)) throw new Error('当前会话正在导出、创建分支或删除，请稍后重试');
    const current = this.runs.get(sessionId);
    if (current?.isRunning) throw new Error('当前会话已有任务在运行');
    if (this.listRunning().length >= this.maxConcurrent) throw new Error(`最多同时运行 ${this.maxConcurrent} 个任务，请等待其他任务结束`);
    this.forget(sessionId);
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
      lastActivity: Date.now(),
      idleWarning: false,
    };
    this.runs.set(sessionId, run);
    return run;
  }

  get(sessionId: string): ChatRun | undefined {
    return this.runs.get(sessionId);
  }

  forget(sessionId: string): void {
    if (this.runs.get(sessionId)?.isRunning) return;
    clearTimeout(this.expiryTimers.get(sessionId));
    this.expiryTimers.delete(sessionId);
    this.completedBytes.delete(sessionId);
    this.runs.delete(sessionId);
  }

  snapshot(sessionId: string): RunSnapshot | null {
    const run = this.runs.get(sessionId);
    return run ? { runId: run.runId, requestId: run.requestId, isRunning: run.isRunning, lastSeq: run.seq, messages: run.messages, permissions: [...run.pending.values()].map(item => item.request), error: run.error, idleWarning: run.idleWarning, ...(!run.isRunning ? { success: run.success, endReason: run.endReason, ...(run.aborted ? { stopped: true } : {}) } : {}) } : null;
  }

  listRunning(): Array<RunSnapshot & { sessionId: string }> {
    return [...this.runs.values()]
      .filter(run => run.isRunning)
      .map(run => ({ sessionId: run.sessionId, runId: run.runId, isRunning: true, lastSeq: run.seq }));
  }

  emit<T extends RunEventType>(run: ChatRun, type: T, payload: RunEventPayload[T]): RunEvent<T> {
    if (type !== 'run.idle') this.recordActivity(run);
    run.seq += 1;
    const event = { sessionId: run.sessionId, runId: run.runId, seq: run.seq, type, payload } as RunEvent<T>;
    if (type === 'run.idle') run.idleWarning = (payload as RunEventPayload['run.idle']).idle;
    run.messages = applyMessageEvent(run.messages, event);
    run.events.push(event);
    const sizes = this.eventSizes.get(run) || { bytes: 0, sizes: [] };
    const size = Buffer.byteLength(JSON.stringify(event));
    sizes.bytes += size;
    sizes.sizes.push(size);
    while (run.events.length > MAX_EVENTS || sizes.bytes > MAX_EVENT_BYTES) { run.events.shift(); sizes.bytes -= sizes.sizes.shift()!; }
    this.eventSizes.set(run, sizes);
    for (const listener of this.listeners) listener(event);
    return event;
  }

  recordActivity(run: ChatRun): void {
    if (!run.isRunning || run.aborted) return;
    run.lastActivity = Date.now();
    if (run.idleWarning) this.emit(run, 'run.idle', { idle: false });
  }

  warnIfIdle(run: ChatRun): void {
    if (!run.isRunning || run.aborted || run.pending.size || run.idleWarning || Date.now() - run.lastActivity < 15 * 60_000) return;
    this.emit(run, 'run.idle', { idle: true });
  }

  finish(run: ChatRun, success: boolean, error?: string): void {
    if (!run.isRunning) return;
    this.cancelPending(run, '当前任务已结束');
    run.isRunning = false;
    run.idleWarning = false;
    run.error = error;
    run.success = success && !run.aborted;
    run.endReason ??= run.aborted ? 'user_stopped' : run.success ? 'completed' : 'failed';
    this.emit(run, 'run.finished', { success: run.success, endReason: run.endReason, ...(error ? { error } : {}), ...(run.aborted ? { stopped: true } : {}) });
    run.query = null;
    const sessionId = run.sessionId;
    const timer = setTimeout(() => this.forget(sessionId), COMPLETED_RETENTION_MS);
    this.expiryTimers.set(sessionId, timer);
    this.completedBytes.set(sessionId, Buffer.byteLength(JSON.stringify(run.messages)) + (this.eventSizes.get(run)?.bytes || 0));
    timer.unref();
    let retainedBytes = [...this.completedBytes.values()].reduce((total, bytes) => total + bytes, 0);
    while (this.expiryTimers.size > 20 || retainedBytes > 64 * 1024 * 1024) {
      const oldest = this.expiryTimers.keys().next().value!;
      retainedBytes -= this.completedBytes.get(oldest) || 0;
      this.forget(oldest);
    }
  }

  replay(sessionId: string, lastSeq: number): { events: RunEvent[]; needsReset: boolean } {
    const run = this.runs.get(sessionId);
    if (!run) return { events: [], needsReset: false };
    const firstSeq = run.events[0]?.seq ?? run.seq + 1;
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
