import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowUpRight, Clock3, Folder, MessageSquareText, Pin, Search, X } from 'lucide-react';
import { api } from '../api';
import { SessionActionButtons, type SessionAction } from './SessionActionButtons';
import type { PromptHistoryItem, SessionSummary } from '../../shared/types';
import { useDialogFocus } from './useDialogFocus';
import { compareSessions } from '../../shared/session-order';

const formatTime = (value: string): string => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat('zh-CN', sameYear
    ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { year: 'numeric', month: 'short', day: 'numeric' }).format(date);
};

export function HistoryDialog({ exportingId = null, exportNotice, sessions, actionError, onClose, onOpen, onAction, runningSessionIds, forkingId }: {
  exportNotice?: ReactNode;
  exportingId?: string | null;
  sessions: SessionSummary[];
  actionError?: string;
  onClose: () => void;
  onOpen: (session: SessionSummary) => void;
  onAction: (action: SessionAction, session: SessionSummary) => void;
  runningSessionIds: Set<string>;
  forkingId: string | null;
}) {
  const dialogRef = useDialogFocus(onClose);
  const [history, setHistory] = useState<PromptHistoryItem[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    api.promptHistory()
      .then(result => { if (active) setHistory(result.history); })
      .catch(cause => { if (active) setError(cause instanceof Error ? cause.message : String(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matches = (title: string, project: string) => !needle || `${title} ${project}`.toLowerCase().includes(needle);
    const matchingSessions = sessions.filter(session => matches(session.title, `${session.projectName || ''} ${session.projectPath || ''}`)).sort(compareSessions);
    const matchingPrompts = history.filter(item => !item.restorable && matches(item.title, item.projectPath));
    const sessionProjects = new Map<string, { name: string; path: string; sessions: SessionSummary[] }>();
    for (const session of matchingSessions) {
      const key = session.projectId || 'daily';
      const group = sessionProjects.get(key) || { name: session.scope === 'daily' ? '日常会话' : session.projectName || '未命名项目', path: session.projectPath || '', sessions: [] };
      group.sessions.push(session);
      sessionProjects.set(key, group);
    }
    const promptProjects = new Map<string, { path: string; sessions: PromptHistoryItem[] }>();
    for (const item of matchingPrompts) {
      const key = item.projectPath || '未知项目';
      const group = promptProjects.get(key) || { path: item.projectPath, sessions: [] };
      group.sessions.push(item);
      promptProjects.set(key, group);
    }
    return {
      sessionCount: matchingSessions.length,
      promptCount: matchingPrompts.length,
      sessionProjects: [...sessionProjects.entries()],
      promptProjects: [...promptProjects.entries()],
    };
  }, [sessions, history, query]);

  return (
    <div ref={dialogRef} className="modal-backdrop" role="dialog" aria-modal="true" aria-label="历史会话" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      {exportNotice}
      <section className="history-dialog" aria-label="历史会话">
        <header className="history-header"><div><h2>历史会话</h2><p>按项目恢复对话，或查找早期提示记录。</p></div><button type="button" className="icon-button" onClick={onClose} aria-label="关闭历史会话"><X size={19} /></button></header>
        <div className="history-search"><Search size={16} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索会话标题、项目或路径…" /></div>
        <div className="history-body">
          {loading && <div className="history-empty">正在读取本机历史…</div>}
          {error && <div className="dialog-error">{error}</div>}
          {actionError && <div className="dialog-error" role="alert">{actionError}</div>}
          {!loading && !error && (
            <>
              <section className="history-group"><h3><MessageSquareText size={14} />可恢复会话 <span>{filtered.sessionCount}</span></h3>
                {filtered.sessionProjects.map(([projectId, group]) => (
                  <div className="history-project" key={projectId}>
                    <div className="history-project-title" title={group.path}><Folder size={13} /><strong>{group.name}</strong><span>{group.sessions.length}</span></div>
                    {group.sessions.map(session => (
                      <SessionActionButtons exportingId={exportingId} className="history-row" key={session.id} session={session} running={runningSessionIds.has(session.id)} forking={forkingId === session.id} onAction={onAction}>
                        <button type="button" className="history-open" onClick={() => { onOpen(session); onClose(); }}>
                          <span className="history-row-main"><strong>{session.title}</strong><span>{session.pinned && <Pin size={11} aria-label="已置顶会话" />}{formatTime(session.updatedAt)}</span></span><ArrowUpRight size={14} />
                        </button>
                      </SessionActionButtons>
                    ))}
                  </div>
                ))}
                {filtered.sessionCount === 0 && <div className="history-empty">没有匹配的可恢复会话</div>}
              </section>
              {filtered.promptCount > 0 && <section className="history-group archived-history"><h3><Clock3 size={14} />仅有提示记录 <span>{filtered.promptCount}</span></h3><p className="history-note">这些早期会话的正文文件已不在本机，只能查看提示标题，不能恢复对话。</p>
                {filtered.promptProjects.map(([projectId, group]) => (
                  <div className="history-project" key={projectId}>
                    <div className="history-project-title" title={group.path}><Folder size={13} /><strong>{group.path.split('/').pop() || group.path}</strong><span>{group.sessions.length}</span></div>
                    {group.sessions.map(item => <div className="history-row disabled" key={item.sessionId}><span className="history-row-main"><strong>{item.title}</strong><span>{formatTime(item.updatedAt)}</span></span><span className="history-badge">仅提示</span></div>)}
                  </div>
                ))}
              </section>}
            </>
          )}
        </div>
      </section>
    </div>
  );
}
