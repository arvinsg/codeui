import { memo, useCallback, useMemo, useState } from 'react';
import { ChevronRight, Layers } from 'lucide-react';
import type { DisplayBlock, DisplayMessage, ToolBlock } from '../../shared/types';
import { turnPresentation } from '../conversation';
import { CopyButton } from './CopyButton';
import { Markdown } from './Markdown';
import { ToolTimeline } from './ToolCard';
import { api } from '../api';

type RenderItem = { type: 'block'; block: DisplayBlock; index: number } | { type: 'tools'; tools: ToolBlock[] };

function itemsFor(message: DisplayMessage): RenderItem[] {
  const items: RenderItem[] = [];
  for (const [index, block] of message.blocks.entries()) {
    if (block.kind === 'tool') {
      const previous = items.at(-1);
      if (previous?.type === 'tools') previous.tools.push(block);
      else items.push({ type: 'tools', tools: [block] });
    } else items.push({ type: 'block', block, index });
  }
  return items;
}

function UserBubble({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const long = text.length > 600 || text.split('\n').length > 12;
  return <div className="user-bubble"><div>{long && !expanded ? `${text.slice(0, 480).trimEnd()}…` : text}</div>{long && <button type="button" className="user-expand" onClick={() => setExpanded(value => !value)}>{expanded ? '收起消息' : `展开完整消息（${text.length.toLocaleString()} 字符）`}</button>}</div>;
}

function MessageImage({ sessionId, attachmentId, alt }: { sessionId: string; attachmentId: string; alt?: string }) {
  return <a className="message-image" href={api.attachmentUrl(sessionId, attachmentId)} target="_blank" rel="noreferrer" title="打开原图">
    <img src={api.attachmentUrl(sessionId, attachmentId)} alt={alt || '消息图片'} loading="lazy" />
  </a>;
}

function Thinking({ text, running, onInspect }: { text: string; running: boolean; onInspect: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const summary = (running ? text.trimEnd().split('\n').at(-1) : text.trim().split('\n')[0]) || '';
  return <details className="thinking-block" open={expanded} onToggle={event => { const open = event.currentTarget.open; setExpanded(open); if (open) onInspect(); }}>
    <summary><span>{running ? '思考中' : '思考过程'}</span>{summary && <span className="thinking-preview">{summary.slice(0, 160)}</span>}</summary><div>{text}</div>
  </details>;
}

const Message = memo(function Message({ message, running, folded, finalFrom, onInspect }: { message: DisplayMessage; running: boolean; folded: boolean; finalFrom: number; onInspect: () => void }) {
  const items = useMemo(() => itemsFor(message), [message]);
  const text = useMemo(() => message.blocks.flatMap(block => block.kind === 'text' ? [block.text] : []).join('\n\n'), [message]);
  const visible = message.role === 'user' || !folded || message.blocks.some((block, index) => block.kind === 'image' || block.kind === 'text' ? index >= finalFrom : block.kind === 'tool' && block.status !== 'complete');
  const copiedText = folded ? message.blocks.slice(finalFrom).flatMap(block => block.kind === 'text' ? [block.text] : []).join('\n\n') : text;
  return <div className={`message ${message.role}`} data-message-id={message.id} hidden={!visible}>
    {message.role === 'user' ? <div className="user-blocks">{message.blocks.map(block => block.kind === 'text' ? <UserBubble key={block.id} text={block.text} /> : block.kind === 'image' ? <MessageImage key={block.id} sessionId={message.sessionId} attachmentId={block.attachmentId} alt={block.alt} /> : null)}{text && <div className="user-message-actions"><CopyButton text={text} label="复制消息" iconOnly /></div>}</div> : <div className="assistant-content">
      {items.map(item => item.type === 'tools' ? <ToolTimeline key={`tools-${item.tools[0].id}`} tools={item.tools} folded={folded} onInspect={onInspect} /> : item.block.kind === 'thinking' ? <div key={item.block.id} hidden={folded}><Thinking text={item.block.text} running={running && message.blocks.at(-1) === item.block} onInspect={onInspect} /></div> : item.block.kind === 'text' ? <div key={item.block.id} hidden={folded && item.index < finalFrom}><Markdown text={item.block.text} streaming={running} /></div> : item.block.kind === 'image' ? <div key={item.block.id} hidden={folded && item.index < finalFrom}><MessageImage sessionId={message.sessionId} attachmentId={item.block.attachmentId} alt={item.block.alt} /></div> : null)}
      {copiedText && <div className="message-actions"><CopyButton text={copiedText} label="复制回复" /></div>}
    </div>}
  </div>;
});

export const ConversationTurn = memo(function ConversationTurn({ messages, running }: { messages: DisplayMessage[]; running: boolean }) {
  const { tools, finalIds } = useMemo(() => turnPresentation(messages), [messages]);
  const [expanded, setExpanded] = useState<boolean>();
  const inspect = useCallback(() => setExpanded(true), []);
  const open = expanded ?? running;
  const folded = tools.length > 0 && !open;
  const firstAssistant = messages.find(message => message.role === 'assistant')?.id;
  const latestAssistant = messages.at(-1)?.role === 'assistant' ? messages.at(-1)?.id : undefined;
  const completed = tools.filter(tool => tool.status === 'complete').length;
  const errors = tools.filter(tool => tool.status === 'error').length;
  return <section className="conversation-turn">
    {messages.map(message => {
      const firstFinal = message.blocks.findIndex(block => finalIds.has(block.id));
      return <div key={message.id}>
      {message.id === firstAssistant && tools.length > 0 && <button type="button" className="process-toggle" aria-expanded={open} onClick={() => setExpanded(!open)}><ChevronRight size={13} className={open ? 'expanded' : ''} /><Layers size={14} /><span>{running ? `执行过程 · ${completed}/${tools.length} 步已完成` : `${tools.length} 个执行步骤`}</span>{errors > 0 && <span className="process-errors">{errors} 步异常</span>}</button>}
      <Message message={message} running={running && message.id === latestAssistant} folded={folded} finalFrom={firstFinal < 0 ? message.blocks.length : firstFinal} onInspect={inspect} />
    </div>;
    })}
  </section>;
}, (previous, next) => previous.running === next.running && previous.messages.length === next.messages.length && previous.messages.every((message, index) => message === next.messages[index]));
