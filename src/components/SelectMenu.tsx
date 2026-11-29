import { useLayoutEffect, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export type MenuOption = {
  id: string;
  label: string;
  description?: string;
  badge?: string;
  icon?: ReactNode;
};

export type MenuGroup = {
  id: string;
  title: string;
  options: MenuOption[];
};

export function SelectMenu({ triggerLabel, triggerIcon, title, groups, selected, onSelect, width = 300 }: {
  triggerLabel: string;
  triggerIcon: ReactNode;
  title: string;
  groups: MenuGroup[];
  selected: Record<string, string>;
  onSelect: (groupId: string, optionId: string) => void;
  width?: number;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<CSSProperties | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const focusedOpening = useRef(false);

  useLayoutEffect(() => {
    if (!open) { setPosition(null); return; }
    const place = () => {
      const anchor = triggerRef.current?.getBoundingClientRect();
      const menu = menuRef.current;
      if (!anchor || !menu) return;
      const margin = 12;
      const menuWidth = menu.offsetWidth;
      const menuHeight = menu.offsetHeight;
      const left = Math.max(margin, Math.min(anchor.left, window.innerWidth - menuWidth - margin));
      const above = anchor.top - menuHeight - 8;
      const top = above >= margin ? above : Math.min(window.innerHeight - menuHeight - margin, anchor.bottom + 8);
      setPosition({ left, top: Math.max(margin, top) });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) { focusedOpening.current = false; return; }
    if (!position || focusedOpening.current) return;
    const selectedOption = menuRef.current?.querySelector<HTMLElement>('[aria-checked="true"]') || menuRef.current?.querySelector<HTMLElement>('[role="menuitemradio"]');
    selectedOption?.focus();
    focusedOpening.current = true;
  }, [open, position]);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (triggerRef.current?.contains(event.target) || menuRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <div className="select-menu-root">
      <button
        ref={triggerRef}
        type="button"
        className={`dropdown-trigger ${open ? 'open' : ''}`}
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(value => !value)}
        onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); } }}
      >
        <span className="dropdown-trigger-icon">{triggerIcon}</span>
        <span className="dropdown-trigger-label">{triggerLabel}</span>
        <ChevronDown size={13} className={`dropdown-chevron ${open ? 'open' : ''}`} />
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          className="select-dropdown"
          role="menu"
          aria-label={title}
          onKeyDown={event => {
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
            const index = options.findIndex(option => option === document.activeElement);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
            options[next]?.focus();
          }}
          style={{ width, ...(position || { visibility: 'hidden', left: 0, top: 0 }) }}
        >
          {groups.map((group, groupIndex) => (
            <section key={group.id} role="group" aria-label={group.title} className={groupIndex > 0 ? 'menu-group separated' : 'menu-group'}>
              <div className="menu-group-title">{group.title}</div>
              {group.options.map(option => {
                const active = selected[group.id] === option.id;
                return (
                  <button
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    className={`select-option ${active ? 'selected' : ''}`}
                    key={option.id}
                    onClick={() => { onSelect(group.id, option.id); setOpen(false); triggerRef.current?.focus(); }}
                  >
                    {option.icon && <span className="option-icon">{option.icon}</span>}
                    <span className="option-copy"><span className="option-label">{option.label}</span>{option.description && <span className="option-description">{option.description}</span>}</span>
                    {option.badge && <span className="option-badge">{option.badge}</span>}
                    <span className="option-check">{active && <Check size={15} />}</span>
                  </button>
                );
              })}
            </section>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}
