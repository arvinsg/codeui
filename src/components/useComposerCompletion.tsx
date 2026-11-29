import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { File, Folder, Terminal } from 'lucide-react';
import { api } from '../api';
import { inputTrigger, insertCompletion, referenceText } from '../../shared/prompt-input';

type Candidate = { id: string; label: string; description: string; group: string; completion: string; kind?: 'file' | 'directory' };

export function useComposerCompletion({ value, onChange, textareaRef, projectId, profile, daily, running, disabled }: {
  value: string;
  onChange: (value: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement>;
  projectId?: string | null;
  profile: string;
  daily: boolean;
  running: boolean;
  disabled?: boolean;
}) {
  const listId = useId();
  const menuRef = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState({ start: 0, end: 0 });
  const [focused, setFocused] = useState(false);
  const [composing, setComposing] = useState(false);
  const [dismissed, setDismissed] = useState('');
  const [active, setActive] = useState(0);
  const [position, setPosition] = useState<CSSProperties>({ visibility: 'hidden' });
  const [lookup, setLookup] = useState<{ key: string; candidates: Candidate[]; hint: string; loading: boolean }>({ key: '', candidates: [], hint: '', loading: false });
  const signature = JSON.stringify([value, cursor.start, cursor.end]);
  const trigger = !disabled && focused && !composing && dismissed !== signature ? inputTrigger(value, cursor.start, cursor.end) : null;
  const kind = trigger?.kind;
  const query = trigger?.query || '';
  const key = kind ? JSON.stringify([kind, projectId, profile, kind === '@' ? query : '', running]) : '';

  useEffect(() => {
    if (!kind) return;
    if (kind === '@' && (daily || !projectId)) {
      setLookup({ key, candidates: [], hint: '日常会话没有文件工具，请在项目会话中引用文件或目录', loading: false });
      return;
    }
    if (kind === '/' && (daily || !projectId || !profile)) {
      setLookup({ key, candidates: [], hint: daily ? '日常会话未开放工具和技能，请切换到项目会话' : '请先选择项目和模型', loading: false });
      return;
    }
    const controller = new AbortController();
    setLookup({ key, candidates: [], hint: '', loading: true });
    const timer = setTimeout(() => {
      const load = async () => {
        try {
          if (kind === '@') {
            const result = await api.projectFiles(projectId!, query, controller.signal);
            if (controller.signal.aborted) return;
            setLookup({ key, candidates: (result.entries || []).map(entry => ({ id: entry.path, label: entry.path, description: entry.kind === 'directory' ? '目录 · 按权限读取，不自动加载全部内容' : '文件 · 按权限读取', group: '项目文件与目录', kind: entry.kind, completion: referenceText(entry.path) })), hint: result.truncated ? '结果已限量，请输入更具体的名称或目录路径' : '只引用路径，不上传文件，也不改变访问权限', loading: false });
          } else {
            const result = await api.projectCommands(projectId!, profile, controller.signal);
            if (controller.signal.aborted) return;
            setLookup({ key, candidates: (result.commands || []).map(command => ({ id: `agent:${command.name}`, label: `/${command.name}`, description: [command.description, command.argumentHint].filter(Boolean).join(' · '), group: '技能 / 命令', completion: `/${command.name}` })), hint: result.commands?.length ? '当前项目与模型引擎可用的技能 · 选择后可补充参数再发送' : '当前引擎未发现可调用的技能或命令，请检查 CLI 的技能安装与项目配置', loading: false });
          }
        } catch (error) {
          if (!controller.signal.aborted) setLookup({ key, candidates: [], hint: error instanceof Error ? error.message : '候选加载失败，请重新输入重试', loading: false });
        }
      };
      void load();
    }, kind === '@' ? 180 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key, kind, projectId, profile, daily]);

  const candidates = (lookup.key === key ? lookup.candidates : []).filter(candidate => kind !== '/' || `${candidate.label} ${candidate.description}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())).slice(0, 80);
  const fingerprint = candidates.map(candidate => candidate.id).join('\n');
  const activeIndex = Math.min(active, Math.max(0, candidates.length - 1));
  useEffect(() => setActive(0), [key, query, fingerprint]);
  useEffect(() => { menuRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [activeIndex, fingerprint]);

  const close = () => setDismissed(signature);
  const track = () => {
    const textarea = textareaRef.current;
    if (textarea) setCursor({ start: textarea.selectionStart, end: textarea.selectionEnd });
  };
  const changeText = (text: string, caret: number) => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus();
    textarea.setSelectionRange(0, textarea.value.length);
    try { document.execCommand('insertText', false, text); } catch {}
    onChange(text);
    setDismissed(JSON.stringify([text, caret, caret]));
    setCursor({ start: caret, end: caret });
    requestAnimationFrame(() => { if (textarea.isConnected) { textarea.focus(); textarea.setSelectionRange(caret, caret); } });
  };
  const pick = (candidate: Candidate) => {
    if (!trigger) return;
    const updated = insertCompletion(value, trigger, candidate.completion);
    if (updated.text.length > 100_000) return;
    changeText(updated.text, updated.caret);
  };

  useLayoutEffect(() => {
    if (!kind) return;
    const place = () => {
      const anchor = textareaRef.current?.closest('.composer-card')?.getBoundingClientRect();
      if (!anchor) return;
      const viewport = window.visualViewport;
      const top = viewport?.offsetTop || 0;
      const bottom = top + (viewport?.height || window.innerHeight);
      const above = anchor.top - top - 20;
      const below = bottom - anchor.bottom - 20;
      const placeAbove = above >= 160 || above >= below;
      setPosition({ left: Math.max(10, anchor.left), width: Math.min(anchor.width, window.innerWidth - 20), maxHeight: Math.max(80, Math.min(340, placeAbove ? above : below)), ...(placeAbove ? { bottom: window.innerHeight - anchor.top + 8 } : { top: anchor.bottom + 8 }) });
    };
    place();
    const observer = new ResizeObserver(place);
    if (textareaRef.current) observer.observe(textareaRef.current);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    window.visualViewport?.addEventListener('resize', place);
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target) && event.target !== textareaRef.current) setDismissed(signature);
    };
    document.addEventListener('pointerdown', outside);
    return () => { observer.disconnect(); window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); window.visualViewport?.removeEventListener('resize', place); document.removeEventListener('pointerdown', outside); };
  }, [kind, signature, textareaRef]);

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || composing) return true;
    if (!trigger || (event.key === 'Enter' && event.shiftKey)) return false;
    if (event.key === 'Escape') { event.preventDefault(); close(); return true; }
    if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      if (candidates.length) setActive((activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + candidates.length) % candidates.length);
      return true;
    }
    if (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey && candidates.length)) {
      event.preventDefault();
      if (!event.repeat && candidates[activeIndex]) pick(candidates[activeIndex]);
      return true;
    }
    return false;
  };

  const menu = kind ? createPortal(
    <div className="composer-completions" ref={menuRef} style={position}>
      <div id={listId} role="listbox" aria-label={kind === '/' ? '命令候选' : '文件和目录候选'}>
        {candidates.map((candidate, index) => <div key={candidate.id}>
          {(index === 0 || candidates[index - 1].group !== candidate.group) && <div className="completion-group">{candidate.group}</div>}
          <div id={`${listId}-${index}`} role="option" aria-selected={index === activeIndex} className="completion-option" onPointerMove={() => setActive(index)} onMouseDown={event => event.preventDefault()} onClick={() => pick(candidate)}>
            {candidate.kind === 'directory' ? <Folder size={17} /> : candidate.kind === 'file' ? <File size={17} /> : <Terminal size={17} />}
            <div><strong>{candidate.label}</strong><span>{candidate.description}</span></div>
          </div>
        </div>)}
      </div>
      {!candidates.length && <div className="completion-empty">{lookup.key !== key || lookup.loading ? kind === '/' ? '正在读取引擎技能…' : '正在查找…' : '没有匹配的选项'}</div>}
      <div className="completion-footer" role="status">{lookup.key === key && lookup.loading ? '正在加载…' : lookup.key === key ? lookup.hint : ''}<span>↑↓ 选择 · Enter / Tab 补全 · Esc 关闭</span></div>
    </div>, document.body,
  ) : null;

  return { menu, handleKeyDown, track, textareaProps: {
    role: 'combobox' as const,
    'aria-autocomplete': 'list' as const,
    'aria-haspopup': 'listbox' as const,
    'aria-expanded': Boolean(kind),
    'aria-controls': kind ? listId : undefined,
    'aria-activedescendant': kind && candidates.length ? `${listId}-${activeIndex}` : undefined,
    onSelect: track,
    onKeyUp: track,
    onClick: track,
    onFocus: () => { setFocused(true); track(); },
    onBlur: () => setFocused(false),
    onCompositionStart: () => setComposing(true),
    onCompositionEnd: () => { setComposing(false); track(); },
  } };
}
