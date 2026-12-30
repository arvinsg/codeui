import type { DisplayBlock, DisplayMessage, ToolBlock } from '../shared/types.js';
import type { ChatRun, RunRegistry } from './run-registry.js';
import type { CodexObject } from './codex-client.js';

const text = (value: unknown): string => typeof value === 'string' ? value : '';
const serialize = (value: unknown): string => value === undefined || value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value, null, 2);

export class CodexProjector {
  private readonly messages = new Map<string, DisplayMessage>();
  constructor(private readonly run: ChatRun, private readonly registry: RunRegistry) {}

  project(method: string, params: CodexObject): void {
    if (method === 'item/started' || method === 'item/completed') {
      const item = params.item;
      if (!item || typeof item.id !== 'string' || ['userMessage', 'contextCompaction'].includes(item.type)) return;
      const message = this.ensure(item);
      if (!message) return;
      const block = message.blocks[0];
      if (block.kind === 'tool') {
        block.input = this.input(item);
        if (method === 'item/completed') {
          block.isError = ['failed', 'declined'].includes(item.status) || Boolean(item.error) || (typeof item.exitCode === 'number' && item.exitCode !== 0);
          block.status = this.run.aborted ? 'stopped' : block.isError ? 'error' : 'complete';
          block.output = (serialize(item.aggregatedOutput ?? item.result ?? item.error ?? item.changes) || block.output || serialize(item)).slice(0, 64_000);
        }
      } else if ((block.kind === 'text' || block.kind === 'thinking') && method === 'item/completed') {
        block.text = item.type === 'reasoning' ? (Array.isArray(item.summary) ? item.summary.map(text).join('\n') : '') || block.text : text(item.text) || block.text;
      }
      this.registry.emit(this.run, 'message.complete', { message: structuredClone(message) });
      if (block.kind === 'tool' && method === 'item/completed') this.registry.emit(this.run, 'tool.result', { toolUseId: block.toolUseId, output: block.output || '', isError: Boolean(block.isError) });
      return;
    }
    if (typeof params.itemId !== 'string' || typeof params.delta !== 'string') return;
    if (method === 'item/agentMessage/delta' || method === 'item/reasoning/summaryTextDelta' || method === 'item/plan/delta') {
      const message = this.ensure({ id: params.itemId, type: method.includes('reasoning') ? 'reasoning' : 'agentMessage' });
      if (!message || (message.blocks[0].kind !== 'text' && message.blocks[0].kind !== 'thinking')) return;
      message.blocks[0].text += params.delta;
      this.registry.emit(this.run, 'block.delta', { messageId: message.id, blockId: message.blocks[0].id, delta: params.delta });
    } else if (method === 'item/commandExecution/outputDelta') {
      const message = this.messages.get(params.itemId);
      const block = message?.blocks[0];
      if (!message || block?.kind !== 'tool') return;
      block.output = ((block.output || '') + params.delta).slice(-64_000);
    }
  }

  private input(item: CodexObject): Record<string, unknown> {
    if (item.type === 'commandExecution') return { command: item.command, cwd: item.cwd };
    if (item.type === 'fileChange') return { description: 'Codex 文件修改', changes: item.changes };
    if (item.type === 'mcpToolCall') return { server: item.server, tool: item.tool, arguments: item.arguments };
    return { description: item.type, ...item };
  }

  private ensure(item: CodexObject): DisplayMessage | undefined {
    const existing = this.messages.get(item.id);
    if (existing) return existing;
    const id = `${this.run.runId}:${item.id}`;
    let block: DisplayBlock;
    if (['agentMessage', 'reasoning', 'plan'].includes(item.type)) block = { id: `${id}:0`, kind: item.type === 'reasoning' ? 'thinking' : 'text', text: '' };
    else if (['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'webSearch', 'collabAgentToolCall', 'imageView', 'imageGeneration'].includes(item.type)) {
      block = { id: `${id}:0`, kind: 'tool', toolUseId: item.id, name: ({ commandExecution: 'Bash', fileChange: 'Codex · 文件修改', webSearch: 'WebSearch' } as Record<string, string>)[item.type] || `Codex · ${item.tool || item.type}`, input: this.input(item), status: 'running' } satisfies ToolBlock;
    } else return undefined;
    const message: DisplayMessage = { id, sessionId: this.run.sessionId, role: 'assistant', createdAt: new Date().toISOString(), blocks: [block] };
    this.messages.set(item.id, message);
    this.registry.emit(this.run, 'message.start', { message: structuredClone(message) });
    return message;
  }
}
