import { describe, expect, it } from 'vitest';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { RunRegistry } from '../run-registry.js';
import { StreamProjector } from '../stream-projector.js';

const sdk = (value: unknown): SDKMessage => value as SDKMessage;

describe('StreamProjector', () => {
  it('does not render task notification echoes as user prompts or command replies', () => {
    const registry = new RunRegistry();
    const run = registry.start('session-1');
    const projector = new StreamProjector(registry, run);
    projector.project(sdk({ type: 'system', subtype: 'task_notification', task_id: 'background', status: 'stopped', summary: 'Background task stopped' }));
    projector.project(sdk({ type: 'user', origin: { kind: 'task-notification' }, message: { role: 'user', content: '<task-notification><summary><local-command-stdout>background output</local-command-stdout></summary></task-notification>' } }));
    expect(run.messages).toEqual([]);
    expect(run.events).toEqual([]);
  });

  it('does not append final text again after streaming it', () => {
    const registry = new RunRegistry();
    const run = registry.start('session-1');
    const projector = new StreamProjector(registry, run);
    projector.project(sdk({ type: 'stream_event', session_id: 'session-1', uuid: 'uuid-1', event: { type: 'message_start', message: { id: 'message-1' } } }));
    projector.project(sdk({ type: 'stream_event', session_id: 'session-1', uuid: 'uuid-1', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } }));
    projector.project(sdk({ type: 'stream_event', session_id: 'session-1', uuid: 'uuid-1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } } }));
    projector.project(sdk({ type: 'assistant', session_id: 'session-1', uuid: 'different-final-uuid', message: { id: 'message-1', role: 'assistant', content: [{ type: 'text', text: 'Hello' }] } }));
    expect(run.events.map(event => event.type)).toEqual(['message.start', 'block.start', 'block.delta', 'message.complete']);
    expect(run.events[1]).toMatchObject({ payload: { block: { id: 'message-1:uuid-1:0' } } });
    expect(run.messages[0].blocks).toEqual([{ id: 'message-1:uuid-1:0', kind: 'text', text: 'Hello' }]);
  });

  it('still emits a complete assistant message when no partial stream exists', () => {
    const registry = new RunRegistry();
    const run = registry.start('session-1');
    const projector = new StreamProjector(registry, run);
    projector.project(sdk({ type: 'assistant', session_id: 'session-1', uuid: 'uuid-1', message: { id: 'message-1', role: 'assistant', content: [{ type: 'text', text: 'Complete only' }] } }));
    expect(run.events[0]).toMatchObject({ type: 'message.complete', payload: { message: { id: 'message-1' } } });
  });

  it('routes tool results by their real tool_use_id', () => {
    const registry = new RunRegistry();
    const run = registry.start('session-1');
    const projector = new StreamProjector(registry, run);
    projector.project(sdk({ type: 'user', session_id: 'session-1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'done' }] } }));
    expect(run.events[0]).toMatchObject({ type: 'tool.result', payload: { toolUseId: 'tool-1', output: 'done' } });
  });

  it('updates streamed tool input without duplicating the tool card', () => {
    const registry = new RunRegistry();
    const run = registry.start('session-1');
    const projector = new StreamProjector(registry, run);
    projector.project(sdk({ type: 'stream_event', uuid: 'stream', event: { type: 'message_start', message: { id: 'message-1' } } }));
    projector.project(sdk({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tool-1', name: 'Bash', input: {} } } }));
    projector.project(sdk({ type: 'assistant', uuid: 'final', message: { id: 'message-1', role: 'assistant', content: [{ type: 'tool_use', id: 'tool-1', name: 'Bash', input: { command: 'pwd' } }] } }));
    expect(run.messages[0].blocks).toHaveLength(1);
    expect(run.messages[0].blocks[0]).toMatchObject({ id: 'message-1:stream:0', input: { command: 'pwd' } });
  });

  it('uses complete text to recover missing stream deltas', () => {
    const registry = new RunRegistry();
    const run = registry.start('session-1');
    const projector = new StreamProjector(registry, run);
    projector.project(sdk({ type: 'stream_event', uuid: 'stream', event: { type: 'message_start', message: { id: 'message-1' } } }));
    projector.project(sdk({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'Initial' } } }));
    expect(run.messages[0].blocks[0]).toMatchObject({ text: 'Initial' });
    projector.project(sdk({ type: 'assistant', uuid: 'final', message: { id: 'message-1', role: 'assistant', content: [{ type: 'text', text: 'Initial and complete' }] } }));
    expect(run.messages[0].blocks).toHaveLength(1);
    expect(run.messages[0].blocks[0]).toMatchObject({ text: 'Initial and complete' });
  });
});
