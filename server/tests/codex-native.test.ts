import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { expect, it, vi } from 'vitest';
import { config } from '../config.js';
import { AppStore } from '../store.js';
import { ConfigurationStore } from '../configuration.js';
import { AgentRuntime } from '../runtime.js';
import { RunRegistry } from '../run-registry.js';

it.skipIf(!process.env.CODEX_TEST_PATH)('runs the installed Codex binary against a local Responses fixture with isolated credentials and native resume', async () => {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'arvin-codex-native-'));
  const original = { cli: config.codexPath, agentDirectory: config.agentDirectory };
  fs.mkdirSync(path.join(directory, 'codex'));
  const requests: any[] = [];
  const server = createServer(async (request, response) => {
    if (!request.url?.endsWith('/responses')) { response.writeHead(404); response.end('{}'); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    requests.push(body);
    const id = `resp_${requests.length}`;
    const item = { type: 'message', id: `msg_${requests.length}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: `NATIVE_OK_${requests.length}`, annotations: [] }] };
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const event = (type: string, fields: Record<string, unknown>) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
    event('response.created', { response: { id, status: 'in_progress', output: [] } });
    if (requests.length === 1) {
      const call = { type: 'function_call', id: 'fc_native_tool', call_id: 'call_native_tool', name: 'exec_command', arguments: JSON.stringify({ cmd: 'printf NATIVE_TOOL_OK' }), status: 'completed' };
      event('response.output_item.added', { output_index: 0, item: { ...call, arguments: '', status: 'in_progress' } });
      event('response.function_call_arguments.delta', { item_id: call.id, output_index: 0, delta: call.arguments });
      event('response.function_call_arguments.done', { item_id: call.id, output_index: 0, arguments: call.arguments });
      event('response.output_item.done', { output_index: 0, item: call });
      event('response.completed', { response: { id, status: 'completed', output: [call], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } });
      response.end();
      return;
    }
    event('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } });
    event('response.content_part.added', { output_index: 0, item_id: item.id, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
    event('response.output_text.delta', { item_id: item.id, output_index: 0, content_index: 0, delta: item.content[0].text });
    event('response.output_text.done', { item_id: item.id, output_index: 0, content_index: 0, text: item.content[0].text });
    event('response.output_item.done', { output_index: 0, item });
    event('response.completed', { response: { id, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } });
    response.end();
  });
  let runtime: AgentRuntime | undefined;
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    vi.stubEnv('HOME', directory);
    vi.stubEnv('CODEX_HOME', path.join(directory, 'codex'));
    config.codexPath = process.env.CODEX_TEST_PATH!;
    config.agentDirectory = path.join(directory, 'agents');
    const store = new AppStore(':memory:');
    const project = store.importProject(directory);
    const session = store.createSession(project.id);
    const configuration = new ConfigurationStore(':memory:');
    configuration.saveProfile({ name: 'Native fixture', engine: 'codex', env: { CODEX_MODEL: 'gpt-5.1-codex-mini', OPENAI_BASE_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, OPENAI_API_KEY: 'dummy-local-fixture-only' } });
    const registry = new RunRegistry();
    runtime = new AgentRuntime(store, registry, configuration);
    runtime.execute({ sessionId: session.id, text: 'Run printf NATIVE_TOOL_OK and reply with the fixture marker.', permissionMode: 'plan' });
    await vi.waitFor(() => expect(registry.snapshot(session.id)?.isRunning).toBe(false), { timeout: 20000 });
    expect(registry.snapshot(session.id)?.error).toBeUndefined();
    expect(JSON.stringify(registry.snapshot(session.id)?.messages)).toContain('NATIVE_OK_2');
    expect(registry.snapshot(session.id)?.messages?.flatMap(message => message.blocks)).toContainEqual(expect.objectContaining({ kind: 'tool', status: 'complete', output: expect.stringContaining('NATIVE_TOOL_OK'), isError: false }));
    const nativeId = store.getSession(session.id)!.cliSessionId;
    await runtime.shutdown();
    runtime = new AgentRuntime(store, registry, configuration);
    runtime.execute({ sessionId: session.id, text: 'Reply again; do not use tools.', permissionMode: 'plan' });
    await vi.waitFor(() => expect(registry.snapshot(session.id)?.isRunning).toBe(false), { timeout: 20000 });
    expect(registry.snapshot(session.id)?.error).toBeUndefined();
    expect(JSON.stringify(registry.snapshot(session.id)?.messages)).toContain('NATIVE_OK_3');
    expect(store.getSession(session.id)!.cliSessionId).toBe(nativeId);
    expect(requests).toHaveLength(3);
    expect(requests[1].input).toContainEqual(expect.objectContaining({ type: 'function_call_output', call_id: 'call_native_tool', output: expect.stringContaining('NATIVE_TOOL_OK') }));
    expect(JSON.stringify(requests[2].input)).toContain('NATIVE_OK_2');
  } finally {
    await runtime?.shutdown();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    config.codexPath = original.cli; config.agentDirectory = original.agentDirectory;
    vi.unstubAllEnvs();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}, 50000);
