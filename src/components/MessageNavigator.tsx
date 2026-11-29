import { useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronUp } from 'lucide-react';
import type { DisplayMessage } from '../../shared/types';

export function MessageNavigator({ sessionId, messages, scrollRef, hasMore, loadingOlder, onLoadOlder, onNavigate }: {
  sessionId: string;
  messages: DisplayMessage[];
  scrollRef: RefObject<HTMLDivElement>;
  hasMore: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
  onNavigate: () => void;
}) {
  const turns = useMemo(() => messages.filter(message => message.role === 'user').map(message => ({
    id: message.id,
    text: message.blocks.flatMap(block => block.kind === 'text' ? [block.text] : []).join(' ').replace(/\s+/g, ' ').trim() || '用户消息',
  })), [messages]);
  const turnIds = JSON.stringify(turns.map(turn => turn.id));
  const [activeId, setActiveId] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ id: string; left: number; top: number } | null>(null);
  const marksRef = useRef<HTMLDivElement>(null);
  const tooltipId = useId();

  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    setPreview(null);
    const anchors = [...scroll.querySelectorAll<HTMLElement>('.message.user[data-message-id]')];
    let frame = 0;
    const measure = () => {
      const threshold = scroll.getBoundingClientRect().top + 72;
      let current: HTMLElement | undefined = anchors[0];
      for (const anchor of anchors) {
        if (anchor.getBoundingClientRect().top > threshold) break;
        current = anchor;
      }
      if (scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 8) current = anchors.at(-1);
      setActiveId(current?.dataset.messageId || null);
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    const observer = new ResizeObserver(schedule);
    observer.observe(scroll);
    if (scroll.firstElementChild) observer.observe(scroll.firstElementChild);
    scroll.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    schedule();
    return () => { cancelAnimationFrame(frame); observer.disconnect(); scroll.removeEventListener('scroll', schedule); window.removeEventListener('resize', schedule); };
  }, [sessionId, turnIds, scrollRef]);

  useEffect(() => {
    const marks = marksRef.current;
    const active = marks?.querySelector<HTMLElement>('[aria-current="location"]');
    if (!marks || !active) return;
    const top = active.offsetTop - marks.offsetTop;
    if (top < marks.scrollTop) marks.scrollTop = top;
    else if (top + active.offsetHeight > marks.scrollTop + marks.clientHeight) marks.scrollTop = top + active.offsetHeight - marks.clientHeight;
  }, [activeId]);

  if (turns.length < 2 && !hasMore) return null;
  const previewTurn = turns.find(turn => turn.id === preview?.id);
  const showPreview = (id: string, element: HTMLElement) => {
    const bounds = element.getBoundingClientRect();
    setPreview({ id, left: Math.max(8, bounds.left - Math.min(280, window.innerWidth - 60) - 10), top: Math.max(8, Math.min(bounds.top - 20, window.innerHeight - 150)) });
  };
  const navigate = (id: string) => {
    const scroll = scrollRef.current;
    const anchor = scroll?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`);
    if (!scroll || !anchor) return;
    setPreview(null);
    onNavigate();
    scroll.scrollTo({ top: scroll.scrollTop + anchor.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 20, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };

  return <nav className="message-navigator" aria-label="对话定位" onMouseLeave={() => setPreview(null)} onKeyDown={event => {
    if (event.key === 'Escape') { setPreview(null); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const index = buttons.findIndex(button => button === document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : Math.max(0, Math.min(buttons.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
    buttons[next]?.focus();
  }}>
    <div className="message-nav-rail">
      {hasMore && <button type="button" className="message-nav-older" disabled={loadingOlder} aria-label="加载更早的对话定位" title="加载更早消息" onClick={onLoadOlder}><ChevronUp size={14} /></button>}
      <span className="message-nav-count" title={`${turns.length} 条已加载的提问`}>{turns.length}</span>
      <div className="message-nav-marks" ref={marksRef} onScroll={() => setPreview(null)}>
        {turns.map((turn, index) => <button type="button" key={turn.id} className="message-nav-mark" aria-label={`第 ${index + 1} 条提问：${turn.text.slice(0, 80)}`} aria-current={activeId === turn.id ? 'location' : undefined} aria-describedby={preview?.id === turn.id ? tooltipId : undefined} onClick={() => navigate(turn.id)} onMouseEnter={event => showPreview(turn.id, event.currentTarget)} onFocus={event => showPreview(turn.id, event.currentTarget)} onBlur={() => setPreview(null)}><span /></button>)}
      </div>
    </div>
    {preview && previewTurn && createPortal(<div id={tooltipId} role="tooltip" className="message-nav-preview" style={{ left: preview.left, top: preview.top }}><strong>第 {turns.findIndex(turn => turn.id === preview.id) + 1} 条提问</strong><span>{previewTurn.text.slice(0, 240)}</span><small>点击定位到这条消息</small></div>, document.body)}
  </nav>;
}
