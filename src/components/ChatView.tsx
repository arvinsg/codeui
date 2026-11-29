import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, LoaderCircle } from 'lucide-react';
import { BrandMark } from './BrandMark';
import type { DisplayBlock, DisplayMessage, ToolBlock } from '../../shared/types';
import type { SessionViewState } from '../sessionReducer';
import { Markdown } from './Markdown';
import { ToolTimeline } from './ToolCard';
import { CopyButton } from './CopyButton';
import { MessageNavigator } from './MessageNavigator';

type RenderItem = { type: 'block'; block: DisplayBlock } | { type: 'tools'; tools: ToolBlock[] };

const itemsFor = (message: DisplayMessage): RenderItem[] => {
  const items: RenderItem[] = [];
  for (const block of message.blocks) {
    if (block.kind === 'tool') {
      const previous = items.at(-1);
      if (previous?.type === 'tools') previous.tools.push(block);
      else items.push({ type: 'tools', tools: [block] });
    } else items.push({ type: 'block', block });
  }
  return items;
};

function UserBubble({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const long = text.length > 600 || text.split('\n').length > 12;
  const visible = long && !expanded ? `${text.slice(0, 480).trimEnd()}…` : text;
  return (
    <div className="user-bubble">
      <div>{visible}</div>
      {long && <button type="button" className="user-expand" onClick={() => setExpanded(value => !value)}>{expanded ? '收起消息' : `展开完整消息（${text.length.toLocaleString()} 字符）`}</button>}
    </div>
  );
}

export function ChatView({ sessionId, view, onLoadOlder, onRetry }: { sessionId: string; view: SessionViewState; onLoadOlder: () => void; onRetry?: () => void }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const positions = useRef(new Map<string, number>());
  const restored = useRef<string | null>(null);
  const prepend = useRef<{ height: number; top: number } | null>(null);
  const [showBack, setShowBack] = useState(false);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || !view.loaded) return;
    if (prepend.current && restored.current === sessionId && !view.loadingOlder) {
      element.scrollTop = prepend.current.top + element.scrollHeight - prepend.current.height;
      prepend.current = null;
      return;
    }
    if (restored.current !== sessionId) {
      restored.current = sessionId;
      prepend.current = null;
      const saved = positions.current.get(sessionId);
      element.scrollTop = saved ?? element.scrollHeight;
      pinned.current = saved === undefined;
      setShowBack(!pinned.current);
      return;
    }
    if (pinned.current) element.scrollTop = element.scrollHeight;
  }, [sessionId, view.loaded, view.messages, view.running, view.loadingOlder]);

  const onScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    positions.current.set(sessionId, element.scrollTop);
    pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
    setShowBack(!pinned.current);
  };

  const loadOlder = () => {
    if (view.loadingOlder) return;
    pinned.current = false;
    const element = scrollRef.current;
    if (element) prepend.current = { height: element.scrollHeight, top: element.scrollTop };
    onLoadOlder();
  };

  return (
    <div className="chat-scroll-wrap">
      <div className="chat-scroll" ref={scrollRef} onScroll={onScroll}>
        <div className="message-column">
          {view.hasMore && <div className="older-messages"><button type="button" disabled={view.loadingOlder} onClick={loadOlder}>{view.loadingOlder ? '加载中…' : '加载更早消息'}</button></div>}
          {!view.loaded && view.messages.length === 0 && <div className="chat-loading"><LoaderCircle className="spin" size={18} />加载会话…</div>}
          {view.loaded && view.messages.length === 0 && !view.running && (
            <div className="empty-hero">
              <BrandMark size={56} className="welcome-brand" />
              <h2>让 Claude Code 开始工作</h2>
              <p>输入任务。文件修改、命令和工具输出会整理为紧凑步骤，不再铺满整个屏幕。</p>
            </div>
          )}
          {view.messages.map(message => (
            <div className={`message ${message.role}`} key={`${sessionId}:${message.id}`} data-message-id={message.id}>
              {message.role === 'user' ? (
                <div className="user-blocks">{message.blocks.map(block => block.kind === 'text' ? <UserBubble key={block.id} text={block.text} /> : null)}</div>
              ) : (
                <div className="assistant-content">
                  {message.blocks.length === 0 && <div className="typing"><span /><span /><span /></div>}
                  {itemsFor(message).map((item, index) => item.type === 'tools' ? (
                    <ToolTimeline key={`tools-${item.tools[0]?.id || index}`} tools={item.tools} />
                  ) : item.block.kind === 'thinking' ? (
                    <details className="thinking-block" key={item.block.id}><summary>思考过程</summary><div>{item.block.text}</div></details>
                  ) : item.block.kind === 'text' ? <Markdown key={item.block.id} text={item.block.text} /> : null)}
                  {!view.running && message.blocks.some(block => block.kind === 'text') && <div className="message-actions"><CopyButton text={message.blocks.flatMap(block => block.kind === 'text' ? [block.text] : []).join('\n\n')} label="复制回复" /></div>}
                </div>
              )}
            </div>
          ))}
          {view.runError && <div className="run-error" role="alert">{view.runError}{onRetry && <button type="button" className="button secondary" onClick={onRetry}>重新加载会话</button>}</div>}
          {view.running && <div className="running-note" role="status"><LoaderCircle className="spin" size={14} />{view.permissions.length ? '等待你的确认' : 'Claude 正在工作'}</div>}
        </div>
      </div>
      <MessageNavigator sessionId={sessionId} messages={view.messages} scrollRef={scrollRef} hasMore={view.hasMore} loadingOlder={view.loadingOlder} onLoadOlder={loadOlder} onNavigate={() => { pinned.current = false; setShowBack(true); }} />
      {showBack && <button type="button" className="back-to-bottom" onClick={() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' }); pinned.current = true; }}><ArrowDown size={15} />回到最新</button>}
    </div>
  );
}
