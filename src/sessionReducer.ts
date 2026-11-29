import type { DisplayMessage, PermissionRequest, RunEvent, RunSnapshot } from '../shared/types';
import { applyMessageEvent } from '../shared/message-state';

export type SessionViewState = {
  loaded: boolean;
  hasMore: boolean;
  offset: number;
  loadingOlder: boolean;
  messages: DisplayMessage[];
  running: boolean;
  runError: string | null;
  runId: string | null;
  lastSeqByRun: Record<string, number>;
  pendingEvents: RunEvent[];
  settledMessageIds: string[];
  permissions: PermissionRequest[];
};

export type SessionsViewState = Record<string, SessionViewState>;

export type SessionAction =
  | { type: 'loading'; sessionId: string }
  | { type: 'load.failed'; sessionId: string; error: string }
  | { type: 'history'; sessionId: string; messages: DisplayMessage[]; run: RunSnapshot | null; hasMore?: boolean; offset?: number }
  | { type: 'older.loading'; sessionId: string }
  | { type: 'history.older'; sessionId: string; messages: DisplayMessage[]; hasMore: boolean; offset: number }
  | { type: 'event'; event: RunEvent; replay?: boolean }
  | { type: 'subscription'; sessionId: string; run: RunSnapshot | null }
  | { type: 'reset'; sessionId: string };

const emptySession = (): SessionViewState => ({ loaded: false, hasMore: false, offset: 0, loadingOlder: false, messages: [], running: false, runError: null, runId: null, lastSeqByRun: {}, pendingEvents: [], settledMessageIds: [], permissions: [] });

function withSnapshot(session: SessionViewState, run: RunSnapshot | null): SessionViewState {
  if (!run) return { ...session, running: false, runId: null, permissions: [] };
  const runMessageIds = new Set(run.messages?.map(message => message.id));
  return {
    ...session,
    running: run.isRunning,
    runId: run.runId,
    runError: run.error || null,
    messages: run.messages ? [...session.messages.filter(message => !runMessageIds.has(message.id)), ...run.messages] : session.messages,
    lastSeqByRun: run.messages ? { [run.runId]: run.lastSeq } : session.lastSeqByRun,
    permissions: run.permissions ?? (run.isRunning ? session.permissions : []),
  };
}

function applyEvent(session: SessionViewState, event: RunEvent, replay = false): SessionViewState {
  if (session.lastSeqByRun[event.runId] >= event.seq) return session;
  const skipDelta = replay && (event.type === 'block.start' || event.type === 'block.delta') && session.settledMessageIds.includes(event.payload.messageId);
  const next = { ...session, runId: event.runId, lastSeqByRun: { ...session.lastSeqByRun, [event.runId]: event.seq }, messages: skipDelta ? session.messages : applyMessageEvent(session.messages, event) };
  if (event.type === 'run.started') {
    next.running = true;
    next.runError = null;
    next.permissions = [];
    next.lastSeqByRun = { [event.runId]: event.seq };
  }
  if (event.type === 'run.finished') {
    next.running = false;
    next.runError = event.payload.error || null;
    next.permissions = [];
  }
  if (event.type === 'permission.request') next.permissions = [...next.permissions.filter(item => item.requestId !== event.payload.request.requestId), event.payload.request];
  if (event.type === 'permission.resolved') next.permissions = next.permissions.filter(item => item.requestId !== event.payload.requestId);
  return next;
}

export function sessionReducer(state: SessionsViewState, action: SessionAction): SessionsViewState {
  const sessionId = action.type === 'event' ? action.event.sessionId : action.sessionId;
  const current = state[sessionId] || emptySession();
  let next = current;
  if (action.type === 'loading' || action.type === 'reset') next = { ...current, loaded: false, pendingEvents: [] };
  else if (action.type === 'load.failed') next = { ...current, loaded: true, runError: action.error };
  else if (action.type === 'older.loading') next = { ...current, loadingOlder: true };
  else if (action.type === 'history.older') {
    const existingIds = new Set(current.messages.map(message => message.id));
    next = { ...current, messages: [...action.messages.filter(message => !existingIds.has(message.id)), ...current.messages], settledMessageIds: [...new Set([...current.settledMessageIds, ...action.messages.map(message => message.id)])], hasMore: action.hasMore, offset: action.offset, loadingOlder: false };
  } else if (action.type === 'history') {
    next = withSnapshot({ ...current, loaded: true, messages: action.messages, settledMessageIds: action.messages.map(message => message.id), lastSeqByRun: {}, permissions: [], runError: null, hasMore: action.hasMore ?? false, offset: action.offset ?? 0, loadingOlder: false, pendingEvents: [] }, action.run);
    for (const event of current.pendingEvents) {
      if (!action.run || action.run.runId === event.runId) next = applyEvent(next, event);
    }
  } else if (action.type === 'subscription') next = withSnapshot(current, action.run);
  else if (action.type === 'event') {
    if (!current.loaded) next = { ...applyEvent(current, action.event, action.replay), pendingEvents: [...current.pendingEvents, action.event].slice(-5000) };
    else next = applyEvent(current, action.event, action.replay);
  }
  return { ...state, [sessionId]: next };
}

export const selectSession = (state: SessionsViewState, sessionId: string | null): SessionViewState => sessionId ? state[sessionId] || emptySession() : emptySession();
export const lastSeqForSubscription = (session: SessionViewState): number => session.runId ? session.lastSeqByRun[session.runId] || 0 : 0;
