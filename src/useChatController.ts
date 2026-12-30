import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { createClientId } from './browser-platform';
import { lastSeqForSubscription, selectSession, sessionReducer, type SessionAction, type SessionsViewState } from './sessionReducer';
import { notifyAuthenticationRequired } from './auth-events';
import { pruneSessionViews } from './sessionCache';
import type { ChatSendInput, ClientCommand, ImageAttachmentRef, ServerFrame, SessionSummary } from '../shared/types';

type PendingSend = { sessionId: string; text: string; attachments?: ImageAttachmentRef[]; resolve: (accepted: boolean) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };
type SendInfo = Pick<PendingSend, 'sessionId' | 'text' | 'attachments'>;
type SendNotice = { requestId: string; message: string };

export function useChatController(sessionId: string | null, onSessionUpdated: (session: SessionSummary) => void, onSendAccepted: (sessionId: string, text: string, attachments?: ImageAttachmentRef[]) => void) {
  const [state, setState] = useState<SessionsViewState>({});
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState('');
  const [sendingIds, setSendingIds] = useState<Set<string>>(new Set());
  const [sendNotices, setSendNotices] = useState<Record<string, SendNotice>>({});
  const [checkingIds, setCheckingIds] = useState<Set<string>>(new Set());
  const stateRef = useRef(state);
  const sessionIdRef = useRef(sessionId);
  const socketRef = useRef<WebSocket | null>(null);
  const pending = useRef(new Map<string, PendingSend>());
  const unconfirmed = useRef(new Map<string, SendInfo>());
  const loadTickets = useRef(new Map<string, number>());
  const nextLoadTicket = useRef(0);
  const eventQueue = useRef<ServerFrame[]>([]);
  sessionIdRef.current = sessionId;

  const apply = useCallback((action: SessionAction) => {
    stateRef.current = pruneSessionViews(sessionReducer(stateRef.current, action), sessionIdRef.current);
    for (const id of loadTickets.current.keys()) if (!stateRef.current[id]) loadTickets.current.delete(id);
    setState(stateRef.current);
  }, []);

  const confirmSend = useCallback((requestId: string | undefined, id: string) => {
    if (!requestId) return;
    const request = pending.current.get(requestId) || unconfirmed.current.get(requestId);
    if (!request || request.sessionId !== id) return;
    const waiting = pending.current.get(requestId);
    clearTimeout(waiting?.timer);
    pending.current.delete(requestId);
    unconfirmed.current.delete(requestId);
    setSendNotices(current => { if (current[id]?.requestId !== requestId) return current; const next = { ...current }; delete next[id]; return next; });
    onSendAccepted(id, request.text, request.attachments);
    waiting?.resolve(true);
  }, [onSendAccepted]);

  const markUnconfirmed = useCallback((requestId: string, message: string) => {
    const request = pending.current.get(requestId);
    const known = request || unconfirmed.current.get(requestId);
    if (!known) return;
    if (request) {
      clearTimeout(request.timer);
      pending.current.delete(requestId);
      unconfirmed.current.set(requestId, { sessionId: request.sessionId, text: request.text, attachments: request.attachments });
      request.resolve(false);
    }
    setSendNotices(current => ({ ...current, [known.sessionId]: { requestId, message } }));
  }, []);

  const reconcileSend = useCallback(async (requestId: string) => {
    const request = pending.current.get(requestId) || unconfirmed.current.get(requestId);
    if (!request) return;
    setCheckingIds(current => new Set([...current, request.sessionId]));
    try {
      const result = await api.runStatus(request.sessionId);
      if (result.run?.requestId === requestId) {
        apply({ type: 'subscription', sessionId: request.sessionId, run: result.run });
        onSessionUpdated(result.session);
        confirmSend(requestId, request.sessionId);
      } else markUnconfirmed(requestId, '暂未确认本次发送，草稿已保留；这不代表执行失败。请先检查对话，避免重复提交。');
    } catch {
      markUnconfirmed(requestId, '暂时无法核对发送状态，草稿已保留。恢复连接后可重新检查，请勿直接重复提交。');
    } finally {
      setCheckingIds(current => { const next = new Set(current); next.delete(request.sessionId); return next; });
    }
  }, [apply, confirmSend, markUnconfirmed, onSessionUpdated]);

  const sendCommand = useCallback((command: ClientCommand) => {
    const socket = socketRef.current;
    if (socket?.readyState !== WebSocket.OPEN) throw new Error('连接已断开，请等待重连后重试。草稿已保留。');
    socket.send(JSON.stringify(command));
  }, []);

  const loadSession = useCallback(async (id: string) => {
    const ticket = ++nextLoadTicket.current;
    loadTickets.current.set(id, ticket);
    apply({ type: 'loading', sessionId: id });
    try {
      const result = await api.messages(id);
      if (loadTickets.current.get(id) !== ticket) return;
      apply({ type: 'history', sessionId: id, ...result });
      confirmSend(result.run?.requestId, id);
      if (socketRef.current?.readyState === WebSocket.OPEN) sendCommand({ type: 'chat.subscribe', sessionId: id, lastSeq: result.run?.lastSeq || 0 });
    } catch (cause) {
      if (loadTickets.current.get(id) !== ticket) return;
      apply({ type: 'load.failed', sessionId: id, error: cause instanceof Error ? cause.message : String(cause) });
    }
  }, [apply, sendCommand, confirmSend]);

  useEffect(() => {
    let disposed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    const flushFrames = () => {
      clearTimeout(flushTimer);
      flushTimer = undefined;
      for (const frame of eventQueue.current.splice(0)) {
        if (frame.type === 'event') {
          apply({ type: 'event', event: frame.event, replay: frame.replay });
          if (frame.event.type === 'run.started') confirmSend(frame.event.payload.requestId, frame.event.sessionId);
          if (frame.event.type === 'run.finished' && !frame.replay) void api.runStatus(frame.event.sessionId).then(result => {
            if (!disposed) onSessionUpdated(result.session);
          }).catch(() => undefined);
        } else if (frame.type === 'subscription.current') {
          apply({ type: 'subscription', sessionId: frame.sessionId, run: frame.run });
          confirmSend(frame.run?.requestId, frame.sessionId);
        }
        else if (frame.type === 'subscription.reset' && frame.sessionId === sessionIdRef.current) void loadSession(frame.sessionId);
        else if (frame.type === 'chat.accepted' || frame.type === 'error') {
          const request = frame.requestId ? pending.current.get(frame.requestId) : undefined;
          if (frame.type === 'chat.accepted') {
            onSessionUpdated(frame.session);
            confirmSend(frame.requestId, frame.session.id);
          } else {
            setError(frame.message);
            request?.reject(new Error(frame.message));
          }
        }
      }
    };
    const connect = () => {
      if (disposed) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(`${protocol}//${window.location.host}/ws`);
      socketRef.current = socket;
      socket.onopen = () => {
        if (disposed) return;
        setConnected(true);
        setError('');
        const activeId = sessionIdRef.current;
        if (activeId) void loadSession(activeId);
        for (const [id, view] of Object.entries(stateRef.current)) {
          if (id !== activeId && (view.loaded || view.running || view.permissions.length)) sendCommand({ type: 'chat.subscribe', sessionId: id, lastSeq: lastSeqForSubscription(view) });
        }
        void api.runs().then(result => {
          if (!disposed) for (const run of result.runs) sendCommand({ type: 'chat.subscribe', sessionId: run.sessionId, lastSeq: 0 });
        }).catch(() => undefined);
      };
      socket.onmessage = event => {
        if (disposed) return;
        try {
          eventQueue.current.push(JSON.parse(String(event.data)) as ServerFrame);
          const frame = eventQueue.current.at(-1)!;
          if (frame.type === 'chat.accepted' || frame.type === 'error' || (frame.type === 'event' && frame.event.type === 'run.started')) flushFrames();
          else flushTimer ??= setTimeout(flushFrames, 24);
        } catch { setError('收到无法解析的服务端事件'); }
      };
      socket.onclose = event => {
        if (disposed) return;
        flushFrames();
        setConnected(false);
        for (const requestId of pending.current.keys()) markUnconfirmed(requestId, '连接中断，暂未确认本次发送。草稿已保留，重连后会核对任务状态。');
        if (event.code === 4401) { notifyAuthenticationRequired(); return; }
        reconnectTimer = setTimeout(connect, 1200);
      };
      socket.onerror = () => { if (!disposed) setError('实时连接暂时不可用，正在重连'); };
    };
    connect();
    return () => {
      disposed = true;
      clearTimeout(reconnectTimer);
      clearTimeout(flushTimer);
      eventQueue.current = [];
      for (const request of pending.current.values()) request.reject(new Error('连接已关闭，草稿已保留'));
      socketRef.current?.close();
    };
  }, [apply, loadSession, onSessionUpdated, sendCommand, confirmSend, markUnconfirmed]);

  useEffect(() => { if (sessionId) void loadSession(sessionId); }, [sessionId, loadSession]);

  const retainSessions = useCallback((ids: Set<string>) => {
    const next = pruneSessionViews(stateRef.current, sessionIdRef.current, ids);
    if (next !== stateRef.current) { stateRef.current = next; setState(next); }
    for (const id of loadTickets.current.keys()) if (!ids.has(id)) loadTickets.current.delete(id);
  }, []);

  const sendChat = useCallback(async (input: ChatSendInput) => {
    if (selectSession(stateRef.current, input.sessionId).running || [...pending.current.values()].some(request => request.sessionId === input.sessionId)) throw new Error('当前会话已有任务正在提交或运行');
    if (selectSession(stateRef.current, input.sessionId).hasNewer) await loadSession(input.sessionId);
    const requestId = createClientId();
    setSendingIds(current => new Set([...current, input.sessionId]));
    try {
      await new Promise<boolean>((resolve, reject) => {
        const timer = setTimeout(() => {
          setSendNotices(current => ({ ...current, [input.sessionId]: { requestId, message: '发送确认较慢，正在核对任务状态；不会自动重复发送。' } }));
          void reconcileSend(requestId);
        }, 15_000);
        pending.current.set(requestId, { sessionId: input.sessionId, text: input.text, attachments: input.attachments, resolve, reject, timer });
        sendCommand({ type: 'chat.send', requestId, ...input });
      });
    } finally {
      clearTimeout(pending.current.get(requestId)?.timer);
      pending.current.delete(requestId);
      setSendingIds(current => { const next = new Set(current); next.delete(input.sessionId); return next; });
    }
  }, [sendCommand, reconcileSend, loadSession]);

  const commandSafely = useCallback((command: ClientCommand) => {
    try { sendCommand(command); } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  }, [sendCommand]);
  const abort = useCallback((id: string) => commandSafely({ type: 'chat.abort', sessionId: id }), [commandSafely]);
  const respondPermission = useCallback((id: string, requestId: string, allow: boolean, updatedInput?: Record<string, unknown>) => {
    commandSafely({ type: 'permission.respond', sessionId: id, requestId, allow, updatedInput, message: allow ? undefined : '用户拒绝了工具调用' });
  }, [commandSafely]);

  const loadOlder = useCallback(async (id: string) => {
    const view = selectSession(stateRef.current, id);
    if (view.loadingOlder || !view.hasMore) return;
    const ticket = loadTickets.current.get(id);
    apply({ type: 'older.loading', sessionId: id });
    try {
      const result = await api.messages(id, view.offset, view.messages[0]?.id);
      if (loadTickets.current.get(id) === ticket) apply({ type: 'history.older', sessionId: id, ...result });
    } catch (cause) {
      if (loadTickets.current.get(id) !== ticket) return;
      apply({ type: 'history.older', sessionId: id, messages: [], hasMore: view.hasMore, offset: view.offset });
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [apply]);

  return { state, view: selectSession(state, sessionId), connected, error, sendingIds, sendChat, abort, respondPermission, reload: loadSession, loadOlder, retainSessions, clearError: () => setError(''), sendNotice: sessionId ? sendNotices[sessionId] : undefined, checkingSend: Boolean(sessionId && checkingIds.has(sessionId)), checkSendStatus: () => { const notice = sessionId ? sendNotices[sessionId] : undefined; if (notice) void reconcileSend(notice.requestId); } };
}
