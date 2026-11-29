import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MoreHorizontal } from 'lucide-react';

const useMenuLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export type RowMenuItem = {
  id: string;
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
  reason?: string;
  danger?: boolean;
  separated?: boolean;
};

export function ActionMenu({ label, items, children, className = '' }: { label: string; items: RowMenuItem[]; children?: ReactNode; className?: string }) {
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null | undefined>(undefined);
  const [position, setPosition] = useState<CSSProperties | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const hasFocused = useRef(false);
  const menuId = useId();
  const open = anchor !== undefined;

  const close = (restoreFocus = false) => {
    setAnchor(undefined);
    if (restoreFocus) triggerRef.current?.focus();
  };

  useMenuLayoutEffect(() => {
    if (!open) { setPosition(null); hasFocused.current = false; return; }
    const menu = menuRef.current;
    const trigger = triggerRef.current;
    if (!menu || !trigger) return;
    const bounds = trigger.getBoundingClientRect();
    const left = Math.max(10, Math.min(anchor?.x ?? bounds.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 10));
    const top = Math.max(10, Math.min(anchor?.y ?? bounds.bottom + 6, window.innerHeight - menu.offsetHeight - 10));
    setPosition({ left, top });
  }, [anchor, open]);

  useMenuLayoutEffect(() => {
    if (!open || !position || hasFocused.current) return;
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();
    hasFocused.current = true;
  }, [open, position]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target) && !triggerRef.current?.contains(event.target)) close();
    };
    const scroll = (event: Event) => { if (!(event.target instanceof Node) || !menuRef.current?.contains(event.target)) close(); };
    const resize = () => close();
    document.addEventListener('pointerdown', outside);
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', resize);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', resize);
    };
  }, [open]);

  return (
    <div className={`row-actions-host ${className} ${open ? 'menu-open' : ''}`} onContextMenu={event => {
      event.preventDefault(); event.stopPropagation(); setAnchor({ x: event.clientX, y: event.clientY });
    }} onKeyDown={event => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); setAnchor(null); }
    }}>
      {children}
      <button ref={triggerRef} type="button" className="row-menu-trigger icon-button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={event => { event.stopPropagation(); setAnchor(open ? undefined : null); }} onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setAnchor(null); }
      }}><MoreHorizontal size={17} /></button>
      {open && createPortal(
        <div id={menuId} ref={menuRef} role="menu" aria-label={label} className="row-action-menu" style={position || { visibility: 'hidden', left: 0, top: 0 }} onClick={event => event.stopPropagation()} onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }} onKeyDown={event => {
          event.stopPropagation();
          if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); close(true); return; }
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
          const index = options.findIndex(option => option === document.activeElement);
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
          options[next]?.focus();
        }}>
          {items.map(item => <div key={item.id} className={item.separated ? 'row-menu-section' : undefined}>
            <button type="button" role="menuitem" className={`row-menu-item ${item.danger ? 'danger' : ''}`} disabled={item.disabled} title={item.reason} onClick={() => { close(true); item.onSelect(); }}>{item.icon}<span>{item.label}</span></button>
            {item.disabled && item.reason && <div className="row-menu-reason">{item.reason}</div>}
          </div>)}
        </div>,
        triggerRef.current?.closest('[role="dialog"]') || document.body,
      )}
    </div>
  );
}
