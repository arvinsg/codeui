import type { DisplayMessage, ToolBlock } from '../shared/types';
import type { SessionViewState } from './sessionReducer';

export type ConversationTurn = { id: string; messages: DisplayMessage[] };

export function conversationTurns(messages: DisplayMessage[]): ConversationTurn[] {
  const turns: ConversationTurn[] = [];
  for (const message of messages) {
    if (message.role === 'user' || !turns.length) turns.push({ id: message.id, messages: [] });
    turns.at(-1)!.messages.push(message);
  }
  return turns;
}

export function turnPresentation(messages: DisplayMessage[]) {
  const blocks = messages.filter(message => message.role === 'assistant').flatMap(message => message.blocks);
  const tools = blocks.filter((block): block is ToolBlock => block.kind === 'tool');
  let lastProcess = -1;
  let lastText = -1;
  blocks.forEach((block, index) => {
    if (block.kind === 'tool') lastProcess = index;
    else if (block.kind === 'image' || block.text.trim()) lastText = index;
  });
  const finalStart = lastText > lastProcess ? lastProcess + 1 : lastText;
  return { tools, finalIds: new Set(blocks.slice(Math.max(0, finalStart)).filter(block => block.kind === 'text' || block.kind === 'image').map(block => block.id)) };
}

export function runningDescription(view: SessionViewState): string {
  if (view.permissions.length) return '等待你的确认';
  if (view.hasNewer) return '任务进行中';
  const messages = view.messages;
  let userIndex = messages.length - 1;
  while (userIndex >= 0 && messages[userIndex].role !== 'user') userIndex--;
  const blocks = messages.slice(userIndex + 1).flatMap(message => message.blocks);
  if (blocks.some(block => block.kind === 'tool' && block.status === 'running')) return '正在执行工具';
  const latest = blocks.at(-1);
  if (latest?.kind === 'thinking') return '思考中';
  if (latest?.kind === 'text' && latest.text.trim()) return '正在回复';
  return '任务进行中';
}
