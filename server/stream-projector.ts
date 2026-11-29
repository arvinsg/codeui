import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { ChatRun, RunRegistry } from './run-registry.js';
import { assistantDisplayMessage, commandDisplayMessage, stringifyToolContent } from './transcript.js';
import type { DisplayBlock } from '../shared/types.js';

type RawRecord = Record<string, any>;

/** Projects SDK events onto stable API message/block identities used by JSONL history. */
export class StreamProjector {
  private streamingMessageId: string | null = null;
  private streamingMessageUuid = '';
  private readonly partialBlocks = new Map<string, DisplayBlock[]>();

  constructor(private readonly registry: RunRegistry, private readonly run: ChatRun) {}

  project(message: SDKMessage): void {
    const raw = message as unknown as RawRecord;
    if (raw.parent_tool_use_id) return;
    const command = commandDisplayMessage(raw, this.run.sessionId);
    if (command) { this.registry.emit(this.run, 'message.complete', { message: command }); return; }

    if (raw.type === 'stream_event') {
      this.projectPartial(raw);
      return;
    }

    if (raw.type === 'assistant') {
      const display = assistantDisplayMessage(raw, this.run.sessionId, String(raw.uuid || this.run.runId), new Date().toISOString());
      if (display) {
        const streamed = this.partialBlocks.get(display.id) || [];
        display.blocks = display.blocks.map(block => {
          const matched = streamed.find(candidate => candidate.kind === block.kind && (block.kind === 'tool' && candidate.kind === 'tool' ? candidate.toolUseId === block.toolUseId : true));
          if (!matched) return block;
          streamed.splice(streamed.indexOf(matched), 1);
          return { ...block, id: matched.id };
        });
      }
      if (display && display.blocks.length > 0) this.registry.emit(this.run, 'message.complete', { message: display });
      return;
    }

    if (raw.type === 'user') {
      const content = raw.message?.content;
      if (!Array.isArray(content)) return;
      for (const part of content) {
        if (part?.type === 'tool_result' && part.tool_use_id) {
          this.registry.emit(this.run, 'tool.result', {
            toolUseId: String(part.tool_use_id),
            output: stringifyToolContent(part.content),
            isError: Boolean(part.is_error),
          });
        }
      }
      return;
    }

    if (raw.type === 'system' && raw.subtype === 'permission_denied' && raw.tool_use_id) {
      this.registry.emit(this.run, 'tool.result', {
        toolUseId: String(raw.tool_use_id),
        output: String(raw.message || '工具调用已被拒绝'),
        isError: true,
      });
    }
  }

  private projectPartial(raw: RawRecord): void {
    const event = raw.event as RawRecord;
    if (!event) return;
    if (event.type === 'message_start' && event.message?.id) {
      this.streamingMessageId = String(event.message.id);
      this.streamingMessageUuid = String(raw.uuid || this.run.runId);
      if (!this.partialBlocks.has(this.streamingMessageId)) this.partialBlocks.set(this.streamingMessageId, []);
      this.registry.emit(this.run, 'message.start', {
        message: {
          id: this.streamingMessageId,
          sessionId: this.run.sessionId,
          role: 'assistant',
          createdAt: new Date().toISOString(),
          blocks: [],
        },
      });
      return;
    }
    if (!this.streamingMessageId) return;
    const messageId = this.streamingMessageId;

    if (event.type === 'content_block_start') {
      const block = this.startBlock(event, messageId);
      if (block) {
        this.partialBlocks.get(messageId)?.push(block);
        this.registry.emit(this.run, 'block.start', { messageId, block });
      }
      return;
    }

    if (event.type === 'content_block_delta') {
      const delta = event.delta?.type === 'text_delta'
        ? event.delta.text
        : event.delta?.type === 'thinking_delta' ? event.delta.thinking : null;
      if (typeof delta === 'string' && delta) {
        this.registry.emit(this.run, 'block.delta', {
          messageId,
          blockId: `${messageId}:${this.streamingMessageUuid}:${Number(event.index)}`,
          delta,
        });
      }
    }
  }

  private startBlock(event: RawRecord, messageId: string): DisplayBlock | null {
    const id = `${messageId}:${this.streamingMessageUuid}:${Number(event.index)}`;
    const part = event.content_block || {};
    if (part.type === 'text') return { id, kind: 'text', text: String(part.text || '') };
    if (part.type === 'thinking') return { id, kind: 'thinking', text: String(part.thinking || '') };
    if (part.type === 'tool_use' && part.id && part.name) {
      return {
        id,
        kind: 'tool',
        toolUseId: String(part.id),
        name: String(part.name),
        input: part.input && typeof part.input === 'object' ? part.input : {},
        status: 'running',
      };
    }
    return null;
  }
}
