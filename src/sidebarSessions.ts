import type { SessionSummary } from '../shared/types';
import { compareSessions } from '../shared/session-order';

export const RECENT_SESSION_LIMIT = 5;

export function sidebarSessions(sessions: SessionSummary[], selectedId: string | null, activeIds: Set<string>, showAll = false, limit = RECENT_SESSION_LIMIT) {
  const ordered = [...sessions].sort(compareSessions);
  if (showAll) return { visible: ordered, hiddenCount: 0 };
  const priority = (session: SessionSummary) => session.id === selectedId ? 0 : session.pinned ? 1 : activeIds.has(session.id) ? 2 : 3;
  const kept = new Set([...ordered].sort((first, second) => priority(first) - priority(second) || compareSessions(first, second)).slice(0, limit).map(session => session.id));
  const visible = ordered.filter(session => kept.has(session.id));
  return { visible, hiddenCount: ordered.length - visible.length };
}
