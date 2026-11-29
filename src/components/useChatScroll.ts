import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { SessionViewState } from '../sessionReducer';

type ReadingPosition = { top: number; anchor?: string; offset?: number };
type SavedPosition = { following: boolean; reading: ReadingPosition };
export type ChatScrollPositions = Map<string, SavedPosition>;

export function useChatScroll(sessionId: string, view: SessionViewState, savedPositions: ChatScrollPositions) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const positions = useRef(savedPositions);
  const following = useRef(true);
  const reading = useRef<ReadingPosition>({ top: 0 });
  const observedTop = useRef(0);
  const restored = useRef<string | null>(null);
  const previousUser = useRef<string>();
  const previousTail = useRef(view.messages.at(-1));
  const [showBack, setShowBack] = useState(false);
  const [hasNewContent, setHasNewContent] = useState(false);

  const remember = useCallback(() => {
    const element = scrollRef.current;
    if (!element) return;
    const top = element.getBoundingClientRect().top;
    const anchor = [...element.querySelectorAll<HTMLElement>('[data-message-id]')].find(message => !message.hidden && message.getBoundingClientRect().bottom > top);
    reading.current = { top: element.scrollTop, anchor: anchor?.dataset.messageId, offset: anchor ? anchor.getBoundingClientRect().top - top : undefined };
    positions.current.delete(sessionId);
    positions.current.set(sessionId, { following: following.current, reading: reading.current });
    while (positions.current.size > 20) positions.current.delete(positions.current.keys().next().value!);
  }, [sessionId]);

  const adjust = useCallback(() => {
    const element = scrollRef.current;
    if (!element || restored.current !== sessionId) return;
    if (following.current) element.scrollTop = element.scrollHeight;
    else {
      const saved = reading.current;
      const anchor = saved.anchor ? element.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(saved.anchor)}"]`) : null;
      element.scrollTop = anchor && !anchor.hidden && saved.offset !== undefined
        ? element.scrollTop + anchor.getBoundingClientRect().top - element.getBoundingClientRect().top - saved.offset
        : saved.top;
    }
    observedTop.current = element.scrollTop;
    setShowBack(!following.current && element.scrollHeight - element.clientHeight - element.scrollTop > 1);
  }, [sessionId]);

  const followLatest = useCallback(() => {
    following.current = true;
    setHasNewContent(false);
    adjust();
    remember();
  }, [adjust, remember]);

  const pauseFollowing = useCallback(() => {
    following.current = false;
    setShowBack(true);
    remember();
  }, [remember]);

  const navigateTo = useCallback((id: string) => {
    const element = scrollRef.current;
    const anchor = element?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`);
    if (!element || !anchor) return;
    following.current = false;
    element.scrollTop += anchor.getBoundingClientRect().top - element.getBoundingClientRect().top - 20;
    observedTop.current = element.scrollTop;
    setShowBack(element.scrollHeight - element.clientHeight - element.scrollTop > 1);
    remember();
  }, [remember]);

  const onScroll = useCallback(() => {
    const element = scrollRef.current;
    if (!element || restored.current !== sessionId) return;
    const floor = Math.max(0, element.scrollHeight - element.clientHeight);
    const expected = Math.min(observedTop.current, floor);
    if (Math.abs(element.scrollTop - expected) > .5) {
      following.current = element.scrollTop >= expected && floor - element.scrollTop < 24;
      if (following.current) setHasNewContent(false);
      setShowBack(!following.current && floor - element.scrollTop > 1);
      remember();
    }
    observedTop.current = element.scrollTop;
  }, [sessionId, remember]);

  useLayoutEffect(() => {
    if (!view.loaded || !scrollRef.current) return;
    const lastUser = [...view.messages].reverse().find(message => message.role === 'user')?.id;
    const tail = view.messages.at(-1);
    if (restored.current !== sessionId) {
      restored.current = sessionId;
      const saved = positions.current.get(sessionId);
      following.current = saved?.following ?? true;
      reading.current = saved?.reading ?? { top: 0 };
      scrollRef.current.scrollTop = reading.current.top;
      setHasNewContent(false);
    } else if (!view.hasNewer && !view.loadingOlder && lastUser && lastUser !== previousUser.current && (!previousUser.current || view.messages.some(message => message.id === previousUser.current))) {
      following.current = true;
      setHasNewContent(false);
    } else if (!following.current && tail !== previousTail.current && tail?.role === 'assistant' && !view.loadingOlder) {
      setHasNewContent(true);
    }
    previousUser.current = lastUser;
    previousTail.current = tail;
    adjust();
    remember();
  }, [sessionId, view.loaded, view.messages, view.running, view.loadingOlder, view.hasNewer, adjust, remember]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    const column = columnRef.current;
    if (!element || !column) return;
    const observer = new ResizeObserver(adjust);
    observer.observe(element);
    observer.observe(column);
    return () => observer.disconnect();
  }, [adjust]);

  return { scrollRef, columnRef, showBack, hasNewContent, onScroll, followLatest, pauseFollowing, navigateTo };
}
