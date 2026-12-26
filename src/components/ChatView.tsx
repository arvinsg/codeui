import { useMemo } from 'react';
import { ArrowDown, Check, LoaderCircle, Square } from 'lucide-react';
import { BrandMark } from './BrandMark';
import type { SessionViewState } from '../sessionReducer';
import { conversationTurns, runningDescription } from '../conversation';
import { ConversationTurn } from './ConversationTurn';
import { MessageNavigator } from './MessageNavigator';
import { useChatScroll, type ChatScrollPositions } from './useChatScroll';

export function ChatView({ sessionId, view, positions, onLoadOlder, onRetry }: { sessionId: string; view: SessionViewState; positions: ChatScrollPositions; onLoadOlder: () => void; onRetry?: () => void }) {
  const scroll = useChatScroll(sessionId, view, positions);
  const turns = useMemo(() => conversationTurns(view.messages), [view.messages]);
  const loadOlder = () => {
    if (view.loadingOlder) return;
    scroll.pauseFollowing();
    onLoadOlder();
  };
  return <div className="chat-scroll-wrap">
    <div className="chat-scroll" ref={scroll.scrollRef} onScroll={scroll.onScroll}>
      <div className="message-column" ref={scroll.columnRef}>
        {view.hasMore && <div className="older-messages"><button type="button" disabled={view.loadingOlder} onClick={loadOlder}>{view.loadingOlder ? '加载中…' : '加载更早消息'}</button></div>}
        {!view.loaded && view.messages.length === 0 && <div className="chat-loading"><LoaderCircle className="spin" size={18} />加载会话…</div>}
        {view.loaded && view.messages.length === 0 && !view.running && <div className="empty-hero"><BrandMark size={56} className="welcome-brand" /><h2>从一个问题开始</h2><p>输入任务，与所选模型一起探索。</p></div>}
        {turns.map((turn, index) => <ConversationTurn key={`${sessionId}:${turn.id}`} messages={turn.messages} running={view.running && !view.hasNewer && index === turns.length - 1} />)}
        {view.runError && <div className="run-error" role="alert">{view.runError}{onRetry && <button type="button" className="button secondary" onClick={onRetry}>重新加载会话</button>}</div>}
        {view.running && view.idleWarning && !view.permissions.length && <div className="run-warning" role="status">较长时间未收到 Agent 进度，任务可能仍在运行。平台未自动停止，你可以继续等待或手动停止。</div>}
        {view.running ? <div className="running-note" role="status"><LoaderCircle className="spin" size={14} />{runningDescription(view)}</div> : !view.hasNewer && view.runOutcome && !view.runError && <div className="run-outcome" role="status">{view.runOutcome === 'stopped' ? <><Square size={12} />{view.runEndReason === 'server_shutdown' ? '服务关闭，本轮已停止' : '已停止'} · 已生成内容保留</> : view.runOutcome === 'complete' ? <><Check size={13} />本轮已完成</> : '本轮未完成'}</div>}
      </div>
    </div>
    <MessageNavigator sessionId={sessionId} messages={view.messages} scrollRef={scroll.scrollRef} hasMore={view.hasMore} loadingOlder={view.loadingOlder} onLoadOlder={loadOlder} onNavigate={scroll.navigateTo} />
    {(scroll.showBack || view.hasNewer) && <button type="button" className="back-to-bottom" aria-label="回到最新" onClick={() => { scroll.followLatest(); if (view.hasNewer) onRetry?.(); }}><ArrowDown size={15} />{scroll.hasNewContent || view.hasNewer ? '有新内容 · 回到最新' : '回到最新'}</button>}
  </div>;
}
