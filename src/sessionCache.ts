import type { DisplayMessage, RunEvent } from '../shared/types';
import type { SessionsViewState, SessionViewState } from './sessionReducer';

const sizes = new WeakMap<DisplayMessage, number>();
const eventSizes = new WeakMap<RunEvent, number>();

export function boundPendingEvents(events: RunEvent[]): RunEvent[] {
  let bytes = 0;
  let start = events.length;
  while (start > 0 && events.length - start < 5000) {
    const event = events[start - 1];
    const size = eventSizes.get(event) ?? JSON.stringify(event).length * 2;
    eventSizes.set(event, size);
    if (bytes + size > 2 * 1024 * 1024) break;
    bytes += size;
    start--;
  }
  return start ? events.slice(start) : events;
}
function messageBytes(message: DisplayMessage): number {
  const cached = sizes.get(message);
  if (cached !== undefined) return cached;
  const size = 256 + message.blocks.reduce((total, block) => total + 128 + 2 * (block.kind === 'tool' ? JSON.stringify(block.input).length + (block.output?.length || 0) : block.kind === 'image' ? block.attachmentId.length + block.mimeType.length : block.text.length), 0);
  sizes.set(message, size);
  return size;
}

export function boundSessionMessages(view: SessionViewState, older = false): SessionViewState {
  const messages = older ? view.messages : [...view.messages].reverse();
  let bytes = 0;
  let count = 0;
  for (const message of messages) {
    const size = messageBytes(message);
    if (count && (count >= 300 || bytes + size > 8 * 1024 * 1024)) break;
    bytes += size;
    count++;
  }
  if (count === view.messages.length) return view;
  const retained = older ? view.messages.slice(0, count) : view.messages.slice(-count);
  const ids = new Set(retained.map(message => message.id));
  return { ...view, messages: retained, settledMessageIds: view.settledMessageIds.filter(id => ids.has(id)), hasMore: older ? view.hasMore : true, hasNewer: older || view.hasNewer };
}

export function pruneSessionViews(state: SessionsViewState, activeId: string | null, existingIds?: Set<string>): SessionsViewState {
  const next = { ...state };
  let bytes = Object.values(state).reduce((total, view) => total + view.messages.reduce((sum, message) => sum + messageBytes(message), 0), 0);
  let count = Object.keys(state).length;
  let changed = false;
  for (const [id, view] of Object.entries(state)) {
    const deleted = existingIds && !existingIds.has(id);
    if (!deleted && (view.running || view.permissions.length)) continue;
    if (deleted || (id !== activeId && (count > 12 || bytes > 16 * 1024 * 1024))) {
      delete next[id];
      count--;
      bytes -= view.messages.reduce((sum, message) => sum + messageBytes(message), 0);
      changed = true;
    }
  }
  return changed ? next : state;
}
