import type { DisplayMessage, RunEvent } from './types.js';

export function mergeMessage(messages: DisplayMessage[], incoming: DisplayMessage, mergeBlocks = false): DisplayMessage[] {
  const index = messages.findIndex(message => message.id === incoming.id);
  if (index < 0) return [...messages, incoming];
  const existing = messages[index];
  const blocks = mergeBlocks ? [...existing.blocks] : [...incoming.blocks];
  if (mergeBlocks) {
    for (const block of incoming.blocks) {
      const blockIndex = blocks.findIndex(candidate => candidate.id === block.id || (candidate.kind === 'tool' && block.kind === 'tool' && candidate.toolUseId === block.toolUseId));
      if (blockIndex < 0) blocks.push(block);
      else {
        const previous = blocks[blockIndex];
        blocks[blockIndex] = previous.kind === 'tool' && block.kind === 'tool'
          ? { ...block, id: previous.id, output: previous.output ?? block.output, isError: previous.isError ?? block.isError, status: previous.output !== undefined ? previous.status : block.status }
          : block;
      }
    }
  }
  const next = [...messages];
  next[index] = { ...incoming, createdAt: existing.createdAt || incoming.createdAt, blocks };
  return next;
}

export function applyMessageEvent(messages: DisplayMessage[], event: RunEvent): DisplayMessage[] {
  if (event.type === 'message.user') return mergeMessage(messages, event.payload.message);
  if (event.type === 'message.complete') return mergeMessage(messages, event.payload.message, true);
  if (event.type === 'message.start') return messages.some(message => message.id === event.payload.message.id) ? messages : [...messages, event.payload.message];
  if (event.type === 'block.start') return messages.map(message => message.id !== event.payload.messageId || message.blocks.some(block => block.id === event.payload.block.id)
    ? message : { ...message, blocks: [...message.blocks, event.payload.block] });
  if (event.type === 'block.delta') return messages.map(message => message.id !== event.payload.messageId ? message : {
    ...message,
    blocks: message.blocks.map(block => block.id === event.payload.blockId && (block.kind === 'text' || block.kind === 'thinking') ? { ...block, text: block.text + event.payload.delta } : block),
  });
  if (event.type === 'tool.result') return messages.map(message => !message.blocks.some(block => block.kind === 'tool' && block.toolUseId === event.payload.toolUseId) ? message : ({ ...message, blocks: message.blocks.map(block => block.kind === 'tool' && block.toolUseId === event.payload.toolUseId
    ? { ...block, output: event.payload.output, isError: event.payload.isError, status: event.payload.isError ? 'error' : 'complete' } : block) }));
  if (event.type === 'run.finished') return messages.map(message => !message.blocks.some(block => block.kind === 'tool' && block.status === 'running') ? message : ({ ...message, blocks: message.blocks.map(block => block.kind === 'tool' && block.status === 'running'
    ? { ...block, status: event.payload.stopped ? 'stopped' : event.payload.success ? 'complete' : 'error' } : block) }));
  return messages;
}
