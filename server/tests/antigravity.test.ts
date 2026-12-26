import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../config.js';
import { AppStore } from '../store.js';
import { ConfigurationStore } from '../configuration.js';
import { AgentRuntime } from '../runtime.js';
import { RunRegistry } from '../run-registry.js';
import { AgentHistory } from '../agent-history.js';
import { checkAntigravity } from '../antigravity.js';
import { commandCatalog, commandCatalogKey } from '../command-catalog.js';
import type { GatewayConnection } from '../../shared/types.js';
import * as geminiBridge from '../gemini-bridge.js';

const originalDirectory = config.agentDirectory;
const originalPath = config.agyPath;
let directory: string;
const runtimes: AgentRuntime[] = [];
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(tmpdir(), 'arvin-agy-test-'));
  config.agentDirectory = path.join(directory, 'agents');
  config.agyPath = path.resolve('server/tests/fixtures/fake-agy.mjs');
  const exists = fs.existsSync;
  vi.spyOn(fs, 'existsSync').mockImplementation(file => String(file).endsWith('/admin_settings.json') ? false : exists(file));
});
afterEach(async () => { for (const runtime of runtimes.splice(0)) await runtime.shutdown(); vi.restoreAllMocks(); config.agentDirectory = originalDirectory; config.agyPath = originalPath; fs.rmSync(directory, { recursive: true, force: true }); });

function setup(daily = false, connection: GatewayConnection = 'genai') {
  const store = new AppStore(':memory:'); const project = store.importProject(directory); const session = store.createSession(daily ? null : project.id);
  const configuration = new ConfigurationStore(':memory:');
  configuration.saveProfile({ name: 'Gemini', engine: 'antigravity', connection, env: { AGY_LLM_GATEWAY_URL: 'https://unused.invalid', AGY_LLM_GATEWAY_API_KEY: 'test-only-key', AGY_LLM_GATEWAY_MODELS: 'test-model' } });
  const registry = new RunRegistry(); const runtime = new AgentRuntime(store, registry, configuration); runtimes.push(runtime);
  return { store, session, registry, runtime, configuration };
}

describe('Antigravity ACP runtime with a local fake agent', () => {
  it('withdraws a quiet warning when ACP reports activity that does not create chat content', async () => {
    const { session, runtime, registry } = setup();
    const run = runtime.execute({ sessionId: session.id, text: 'progress-wait' });
    const requests = path.join(config.agentDirectory, session.id, 'native/requests.jsonl');
    await vi.waitFor(() => expect(fs.existsSync(requests) && fs.readFileSync(requests, 'utf8').includes('session/prompt')).toBe(true));
    run.lastActivity = Date.now() - 16 * 60_000;
    registry.warnIfIdle(run);
    expect(registry.snapshot(session.id)).toMatchObject({ isRunning: true, idleWarning: true });
    await vi.waitFor(() => expect(registry.snapshot(session.id)?.idleWarning).toBe(false));
    expect(run.messages).toHaveLength(1);
    expect(run.abortController.signal.aborted).toBe(false);
    await runtime.abort(session.id);
    expect(registry.snapshot(session.id)).toMatchObject({ isRunning: false, stopped: true, endReason: 'user_stopped', idleWarning: false });
  });

  it('discovers ACP commands during new/load without empty assistant messages and rejects configuration commands', async () => {
    const { session, registry, runtime, configuration } = setup();
    runtime.execute({ sessionId: session.id, text: '/review src' });
    await vi.waitFor(() => expect(registry.snapshot(session.id)?.isRunning).toBe(false));
    const snapshot = registry.snapshot(session.id)!;
    expect(snapshot.error).toBeUndefined();
    expect(snapshot.messages).toHaveLength(2);
    expect(snapshot.messages?.[1].blocks[0]).toMatchObject({ text: '命令执行完成' });
    expect(commandCatalog.get(commandCatalogKey(session.projectId!, 'Gemini', 'antigravity', configuration.prepare('Gemini').env)).commands).toEqual([{ name: 'review', description: '检查代码', argumentHint: '<path>' }]);
    runtime.execute({ sessionId: session.id, text: '/login' });
    await vi.waitFor(() => expect(registry.snapshot(session.id)?.isRunning).toBe(false));
    expect(registry.snapshot(session.id)?.error).toContain('未开放 /login');
    const requests = fs.readFileSync(path.join(config.agentDirectory, session.id, 'native', 'requests.jsonl'), 'utf8');
    expect(requests).not.toContain('"text":"/login"');
  });
  it('keeps display history readable when native context is missing, without starting a new agent', async () => {
    const { store, session, runtime, registry } = setup(true);
    store.bindEngine(session.id, 'antigravity', 'missing-native');
    new AgentHistory(session.id).append([{ id: 'saved-answer', sessionId: session.id, role: 'assistant', createdAt: '', blocks: [{ id: 'text', kind: 'text', text: '已保存的回答' }] }]);
    expect(() => runtime.execute({ sessionId: session.id, text: '继续' })).toThrow('已有聊天记录仍可查看');
    expect(registry.snapshot(session.id)).toBeNull();
    expect((await new AgentHistory(session.id).page(100, 0)).messages[0].id).toBe('saved-answer');
    expect(fs.existsSync(path.join(config.agentDirectory, session.id, 'native'))).toBe(false);
  });

  it.each(['genai', 'openai-direct'] as const)('uses an isolated tool-free daily agent and preserves native context with %s', async connection => {
    const { store, session, runtime, registry } = setup(true, connection);
    for (const text of ['first daily question', 'second daily question']) {
      runtime.execute({ sessionId: session.id, text });
      await vi.waitFor(() => expect(registry.snapshot(session.id)?.isRunning).toBe(false));
      expect(registry.snapshot(session.id)?.error).toBeUndefined();
      expect(registry.snapshot(session.id)?.permissions).toHaveLength(0);
    }
    const native = path.join(config.agentDirectory, session.id, 'native');
    const launch = JSON.parse(fs.readFileSync(path.join(native, 'launch.json'), 'utf8'));
    expect(launch.args).toContain('--include-default-customizations=false');
    expect(launch.args.slice(-2)).toEqual(['--agent', 'arvin-daily']);
    expect(launch.args).not.toContain('--dangerously-skip-permissions');
    expect(launch.cwd).toBe(fs.realpathSync(path.join(config.agentDirectory, session.id, 'workspace')));
    expect(launch.cwd).not.toBe(session.projectPath);
    expect(launch.gateway).toEqual({ url: 'https://unused.invalid', protocol: connection === 'openai-direct' ? 'openai' : 'genai' });
    expect(fs.readFileSync(path.join(native, 'config/agents/arvin-daily.md'), 'utf8')).toContain('tools: []');
    expect(JSON.parse(fs.readFileSync(path.join(native, 'antigravity-cli/settings.json'), 'utf8'))).toMatchObject({ toolPermission: 'strict', permissions: { deny: ['read_file(*)', 'write_file(*)', 'command(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)'] } });
    expect(fs.readFileSync(path.join(native, 'requests.jsonl'), 'utf8')).toContain('session/load');
    expect((await new AgentHistory(session.id).page(100, 0)).messages).toHaveLength(4);
    expect(fs.readFileSync(path.join(config.agentDirectory, session.id, 'messages.jsonl'), 'utf8').trim().split('\n')).toHaveLength(4);
    expect(store.getSession(session.id)?.engine).toBe('antigravity');
  });

  it('denies daily permission requests without displaying an approval prompt', async () => {
    const { session, runtime, registry } = setup(true);
    runtime.execute({ sessionId: session.id, text: 'daily-permission' });
    await vi.waitFor(() => expect(registry.snapshot(session.id)?.isRunning).toBe(false));
    expect(registry.snapshot(session.id)?.permissions).toHaveLength(0);
    expect(registry.snapshot(session.id)?.error).toBeUndefined();
    const requests = fs.readFileSync(path.join(config.agentDirectory, session.id, 'native/requests.jsonl'), 'utf8');
    expect(requests).toContain('"outcome":"cancelled"');
  });

  it('stops a daily agent that unexpectedly emits a tool event', async () => {
    const { session, runtime, registry } = setup(true);
    runtime.execute({ sessionId: session.id, text: 'daily-tool' });
    await vi.waitFor(() => expect(registry.snapshot(session.id)?.isRunning).toBe(false));
    expect(registry.snapshot(session.id)?.error).toContain('日常会话未开放');
    expect(registry.snapshot(session.id)?.permissions).toHaveLength(0);
    expect((await new AgentHistory(session.id).page(100, 0)).messages.flatMap(message => message.blocks).some(block => block.kind === 'tool')).toBe(false);
  });

  it.each(['genai', 'openai-direct'] as const)('projects tools, handles permission and resumes the native session with %s', async connection => {
    const { store, session, registry, runtime, configuration } = setup(false, connection);
    for (const text of ['first turn', 'second turn']) {
      runtime.execute({ sessionId: session.id, text });
      await vi.waitFor(() => expect(registry.snapshot(session.id)?.permissions?.length).toBe(1), { timeout: 5000 });
      const pending = registry.snapshot(session.id)!.permissions![0];
      expect(registry.snapshot(session.id)?.isRunning).toBe(true);
      runtime.respondPermission(session.id, pending.requestId, { allow: true });
      await vi.waitFor(() => expect(registry.snapshot(session.id)?.isRunning).toBe(false), { timeout: 5000 });
      expect(registry.snapshot(session.id)?.error).toBeUndefined();
      await runtime.shutdown();
      configuration.saveProfile({ previousName: 'Gemini', name: 'Gemini', env: { AGY_LLM_GATEWAY_MODELS: 'next-model' } });
    }
    const history = await new AgentHistory(session.id).page(100, 0);
    expect(history.messages).toHaveLength(4);
    expect(JSON.stringify(history)).not.toContain('replayed text');
    expect(JSON.stringify(history)).toContain('file contents');
    expect(store.getSession(session.id)).toMatchObject({ engine: 'antigravity', cliSessionId: 'fake-native-session', jsonlPath: null });
    const requests = fs.readFileSync(path.join(config.agentDirectory, session.id, 'native/requests.jsonl'), 'utf8');
    expect(requests).toContain('session/load'); expect(requests).toContain('next-model');
    const older = await new AgentHistory(session.id).page(2, 0, history.messages[2].id);
    expect(older.messages.map(message => message.id)).toEqual(history.messages.slice(0, 2).map(message => message.id));
  }, 15000);

  it.each(['genai', 'openai-direct'] as const)('denies permissions and preserves a partial record when stopped with %s', async connection => {
    const { session, registry, runtime } = setup(false, connection);
    runtime.execute({ sessionId: session.id, text: 'permission' });
    await vi.waitFor(() => expect(registry.snapshot(session.id)?.permissions?.length).toBe(1));
    runtime.respondPermission(session.id, registry.snapshot(session.id)!.permissions![0].requestId, { allow: false });
    await vi.waitFor(() => expect(registry.snapshot(session.id)?.isRunning).toBe(false));
    runtime.execute({ sessionId: session.id, text: 'wait' });
    await runtime.abort(session.id);
    expect(registry.snapshot(session.id)?.isRunning).toBe(false);
    expect(registry.snapshot(session.id)?.permissions).toHaveLength(0);
    expect(JSON.stringify(await new AgentHistory(session.id).page(100, 0))).toContain('denied');
  });

  it.each(['genai', 'openai-direct'] as const)('checks capabilities without a prompt and removes the check directory with %s', async connection => {
    const { configuration } = setup(false, connection);
    const result = await checkAntigravity(configuration.prepare('Gemini'));
    expect(result).toMatchObject({ version: 'test-fixture', loadSession: true, model: 'test-model' });
    expect(result.message).toContain('未发送模型请求');
    expect(fs.readdirSync(config.agentDirectory)).toEqual([]);
  });

  it('ends a failed primary model request instead of leaving the CLI retrying indefinitely', async () => {
    const { session, registry, runtime, configuration } = setup();
    configuration.saveProfile({ name: 'Gemini', previousName: 'Gemini', connection: 'openai', confirmProviderChange: true, env: { AGY_LLM_GATEWAY_URL: 'http://127.0.0.1:1' } });
    runtime.execute({ sessionId: session.id, text: 'bridge-error' });
    await vi.waitFor(() => expect(registry.snapshot(session.id)?.isRunning).toBe(false), { timeout: 5000 });
    expect(registry.snapshot(session.id)?.error).toContain('自定义 thinkingBudget');
  });

  it('connects ACP directly to OpenAI without replacing the address, key or model', async () => {
    const startBridge = vi.spyOn(geminiBridge, 'startGeminiBridge');
    const requests: any[] = [];
    const upstream = createServer(async (request, response) => {
      const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk);
      requests.push({ url: request.url, body: JSON.parse(Buffer.concat(chunks).toString()), authorization: request.headers.authorization });
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { content: 'Direct connection completed' } }] }));
    });
    await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
    try {
      const { configuration, runtime, registry, session } = setup(true, 'openai-direct');
      const url = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/api/gateway`;
      configuration.saveProfile({ name: 'Gemini', previousName: 'Gemini', confirmProviderChange: true, env: { AGY_LLM_GATEWAY_URL: url } });
      runtime.execute({ sessionId: session.id, text: 'openai-direct' });
      await vi.waitFor(() => expect(registry.snapshot(session.id)?.isRunning).toBe(false), { timeout: 5000 });
      expect(registry.snapshot(session.id)?.error).toBeUndefined();
      expect(requests).toEqual([{ url: '/api/gateway/v1/chat/completions', authorization: 'Bearer test-only-key', body: { model: 'test-model', messages: [{ role: 'user', content: 'openai-direct' }] } }]);
      expect(startBridge).not.toHaveBeenCalled();
      expect(JSON.parse(fs.readFileSync(path.join(config.agentDirectory, session.id, 'native/launch.json'), 'utf8')).gateway).toEqual({ url, protocol: 'openai' });
      expect(JSON.stringify(await new AgentHistory(session.id).page(100, 0))).toContain('Direct connection completed');
    } finally { upstream.closeAllConnections(); await new Promise<void>(resolve => upstream.close(() => resolve())); }
  });

  it('keeps the active transport snapshot and applies a connection change on the next turn', async () => {
    const { configuration, runtime, registry, session, store } = setup(true, 'genai');
    runtime.execute({ sessionId: session.id, text: 'wait' });
    const launchFile = path.join(config.agentDirectory, session.id, 'native/launch.json');
    const requestsFile = path.join(config.agentDirectory, session.id, 'native/requests.jsonl');
    await vi.waitFor(() => expect(fs.existsSync(requestsFile) && fs.readFileSync(requestsFile, 'utf8').includes('session/prompt')).toBe(true));
    const nativeId = store.getSession(session.id)?.cliSessionId;
    configuration.saveProfile({ previousName: 'Gemini', name: 'Gemini', env: {}, connection: 'openai-direct', confirmProviderChange: true });
    expect(JSON.parse(fs.readFileSync(launchFile, 'utf8')).gateway.protocol).toBe('genai');
    await runtime.abort(session.id);
    runtime.execute({ sessionId: session.id, text: 'continue' });
    await vi.waitFor(() => expect(registry.snapshot(session.id)?.isRunning).toBe(false));
    expect(registry.snapshot(session.id)?.error).toBeUndefined();
    expect(store.getSession(session.id)?.cliSessionId).toBe(nativeId);
    expect(JSON.parse(fs.readFileSync(launchFile, 'utf8')).gateway.protocol).toBe('openai');
    expect(fs.readFileSync(requestsFile, 'utf8')).toContain('session/load');
  });

  it('rejects an endpoint missing from the CLI catalogue without prompting or selecting a different model', async () => {
    const { configuration, runtime, registry, session } = setup(true, 'openai-direct');
    configuration.saveProfile({ previousName: 'Gemini', name: 'Gemini', env: { AGY_LLM_GATEWAY_MODELS: 'ep-unlisted' } });
    await expect(checkAntigravity(configuration.prepare('Gemini'))).rejects.toThrow('ep-unlisted');
    expect(fs.readdirSync(config.agentDirectory)).toEqual([]);
    runtime.execute({ sessionId: session.id, text: 'Do not send to another model' });
    await vi.waitFor(() => expect(registry.snapshot(session.id)?.isRunning).toBe(false));
    expect(registry.snapshot(session.id)?.error).toContain('未自动选择其他模型');
    expect(registry.snapshot(session.id)?.success).toBe(false);
    const requests = fs.readFileSync(path.join(config.agentDirectory, session.id, 'native/requests.jsonl'), 'utf8');
    expect(requests).not.toContain('session/set_model');
    expect(requests).not.toContain('session/prompt');
  });

  it('keeps a native search failure in its tool step and lets the agent finish the rest of the task', async () => {
    let requests = 0;
    const upstream = createServer((_request, response) => {
      requests++;
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'Continued without pretending to search' } }] }));
    });
    await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
    try {
      const { configuration, runtime, registry, session } = setup();
      configuration.saveProfile({ name: 'Gemini', previousName: 'Gemini', connection: 'openai', confirmProviderChange: true, env: { AGY_LLM_GATEWAY_URL: `http://127.0.0.1:${(upstream.address() as { port: number }).port}` } });
      runtime.execute({ sessionId: session.id, text: 'bridge-search' });
      await vi.waitFor(() => expect(registry.snapshot(session.id)?.isRunning).toBe(false), { timeout: 5000 });
      expect(registry.snapshot(session.id)?.error).toBeUndefined();
      expect(requests).toBe(1);
      const history = await new AgentHistory(session.id).page(100, 0);
      expect(history.messages.flatMap(message => message.blocks).find(block => block.kind === 'tool')).toMatchObject({ status: 'error', output: expect.stringContaining('本次工具未执行') });
      expect(JSON.stringify(history)).toContain('Continued without pretending to search');
    } finally { upstream.closeAllConnections(); await new Promise<void>(resolve => upstream.close(() => resolve())); }
  });

  it('runs the complete ACP → Gemini bridge → OpenAI multi-tool-turn path on local fixtures', async () => {
    const requests: any[] = [];
    const upstream = createServer(async (request, response) => {
      const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk);
      requests.push({ body: JSON.parse(Buffer.concat(chunks).toString()), authorization: request.headers.authorization });
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ finish_reason: requests.length === 1 ? 'tool_calls' : 'stop', message: requests.length === 1 ? { tool_calls: [{ id: 'upstream-tool-id', function: { name: 'echo', arguments: '{"value":"hello"}' }, extra_content: { google: { thought_signature: 'actual-signature' } } }] } : { content: 'Bridge completed' } }] }));
    });
    await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve));
    try {
      const { configuration, runtime, registry, session } = setup();
      configuration.saveProfile({ name: 'Gemini', previousName: 'Gemini', connection: 'openai', confirmProviderChange: true, env: { AGY_LLM_GATEWAY_URL: `http://127.0.0.1:${(upstream.address() as { port: number }).port}` } });
      runtime.execute({ sessionId: session.id, text: 'bridge' });
      await vi.waitFor(() => expect(registry.snapshot(session.id)?.isRunning).toBe(false), { timeout: 5000 });
      expect(registry.snapshot(session.id)?.error).toBeUndefined();
      expect(requests).toHaveLength(2);
      expect(requests[1].authorization).toBe('Bearer test-only-key');
      expect(requests[1].body.messages[1].tool_calls[0].extra_content.google.thought_signature).toBe('actual-signature');
      expect(requests[1].body.messages[2]).toMatchObject({ role: 'tool', tool_call_id: 'upstream-tool-id' });
      expect(JSON.stringify(await new AgentHistory(session.id).page(100, 0))).toContain('Bridge completed');
    } finally { upstream.closeAllConnections(); await new Promise<void>(resolve => upstream.close(() => resolve())); }
  });
});
