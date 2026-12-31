import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../config.js';
import { AppStore } from '../store.js';
import { ConfigurationStore } from '../configuration.js';
import { AgentRuntime } from '../runtime.js';
import { RunRegistry } from '../run-registry.js';
import { AgentHistory } from '../agent-history.js';
import { checkCodex, codexPolicy } from '../codex.js';
import { discoverCommands } from '../command-discovery.js';
import { AttachmentStore } from '../attachments.js';
import type { PermissionMode } from '../../shared/types.js';

const original = { directory: config.agentDirectory, cli: config.codexPath, data: config.dataDirectory };
let directory: string;
const runtimes: AgentRuntime[] = [];
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(tmpdir(), 'arvin-codex-test-'));
  config.agentDirectory = path.join(directory, 'agents');
  config.codexPath = path.resolve('server/tests/fixtures/fake-codex.mjs');
  config.dataDirectory = directory;
  vi.stubEnv('CODEX_HOME', path.join(directory, 'codex'));
  vi.stubEnv('CODEX_THREAD_ID', 'must-not-inherit');
});
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.shutdown();
  vi.unstubAllEnvs();
  config.agentDirectory = original.directory; config.codexPath = original.cli; config.dataDirectory = original.data;
  fs.rmSync(directory, { recursive: true, force: true });
});

function setup(gateway = false) {
  const store = new AppStore(path.join(directory, 'state.json'));
  const project = store.importProject(directory);
  const session = store.createSession(project.id);
  const configuration = new ConfigurationStore(':memory:');
  configuration.saveProfile({ name: 'Codex', engine: 'codex', env: gateway ? { CODEX_MODEL: 'test-model', OPENAI_BASE_URL: 'https://unused.invalid/v1', OPENAI_API_KEY: 'private-test-key' } : {} });
  const registry = new RunRegistry();
  const runtime = new AgentRuntime(store, registry, configuration); runtimes.push(runtime);
  return { store, project, session, configuration, registry, runtime };
}
const records = (): any[] => fs.readFileSync(path.join(directory, 'codex/requests.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
async function waitFinished(registry: RunRegistry, sessionId: string) { await vi.waitFor(() => expect(registry.snapshot(sessionId)?.isRunning).toBe(false)); return registry.snapshot(sessionId)!; }

describe('Codex native App Server integration', () => {
  it('streams text, reasoning and tools, and persists display history', async () => {
    const { runtime, registry, store, session } = setup();
    runtime.execute({ sessionId: session.id, text: 'tools' });
    const snapshot = await waitFinished(registry, session.id);
    expect(snapshot.success).toBe(true);
    const blocks = snapshot.messages!.flatMap(message => message.blocks);
    expect(blocks).toContainEqual(expect.objectContaining({ kind: 'tool', name: 'Bash', status: 'complete', output: 'safe\n' }));
    expect(blocks).toContainEqual(expect.objectContaining({ kind: 'thinking', text: 'Checking the task' }));
    expect(JSON.stringify(blocks)).toContain('Codex: tools');
    expect(store.getSession(session.id)).toMatchObject({ engine: 'codex', cliSessionId: expect.any(String) });
    expect((await new AgentHistory(session.id).page(100, 0)).messages).toEqual(snapshot.messages);
  });

  it('passes image attachments to Codex as localImage turn input', async () => {
    const { runtime, registry, session } = setup();
    const attachments = new AttachmentStore(directory);
    const image = attachments.create(session.id, 'image/png', Buffer.from('89504e470d0a1a0a', 'hex'));
    runtime.execute({ sessionId: session.id, text: '请描述图片', attachments: [{ id: image.id, mimeType: image.mimeType }] });
    expect((await waitFinished(registry, session.id)).success).toBe(true);
    const turn = records().find(entry => entry.method === 'turn/start');
    expect(turn.params.input).toEqual([
      { type: 'text', text: '请描述图片', text_elements: [] },
      { type: 'localImage', path: expect.stringContaining(`${image.id}.bin`) },
    ]);
  });

  it('reuses a process for follow-ups and resumes the exact native thread after restart', async () => {
    const { runtime, registry, store, session, configuration } = setup();
    runtime.execute({ sessionId: session.id, text: 'first' }); await waitFinished(registry, session.id);
    const nativeId = store.getSession(session.id)!.cliSessionId;
    runtime.execute({ sessionId: session.id, text: 'second', effort: 'high' }); await waitFinished(registry, session.id);
    expect(records().filter(entry => entry.launch)).toHaveLength(1);
    expect(records().filter(entry => entry.method === 'thread/start')).toHaveLength(1);
    await runtime.shutdown();
    const restored = new AppStore(path.join(directory, 'state.json'));
    const next = new AgentRuntime(restored, registry, configuration); runtimes.push(next);
    next.execute({ sessionId: session.id, text: 'third' });
    expect((await waitFinished(registry, session.id)).success).toBe(true);
    expect(records().find(entry => entry.method === 'thread/resume').params).toMatchObject({ threadId: nativeId, excludeTurns: true });
    expect((await new AgentHistory(session.id).page(100, 0)).messages.filter(message => message.role === 'user')).toHaveLength(3);
  });

  it('forks a native thread without replaying the full history', async () => {
    const { runtime, registry, store, session } = setup();
    runtime.execute({ sessionId: session.id, text: 'first' });
    await waitFinished(registry, session.id);
    const source = store.getSession(session.id)!;
    const forked = await runtime.forkCodexSession(source, '分支');
    const forkedId = forked.id;
    expect(forked).toMatchObject({ engine: 'codex', title: '分支', cliSessionId: expect.any(String) });
    expect(forked.cliSessionId).not.toBe(source.cliSessionId);
    expect(records().find(entry => entry.method === 'thread/fork').params).toMatchObject({ threadId: source.cliSessionId, excludeTurns: true });
    const sourceHistory = await new AgentHistory(session.id).page(100, 0);
    const forkedHistory = await new AgentHistory(forkedId).page(100, 0);
    expect(forkedHistory.messages).toEqual(sourceHistory.messages.map(message => ({ ...message, sessionId: forkedId })));
  });

  it('accepts notifications received before the turn/start acknowledgement', async () => {
    const { runtime, registry, session } = setup();
    runtime.execute({ sessionId: session.id, text: 'early' });
    const result = await waitFinished(registry, session.id);
    expect(result.success).toBe(true);
    expect(JSON.stringify(result.messages)).toContain('Early result');
  });

  it.each(['approval', 'edit', 'permissions'])('round-trips %s approvals through the existing permission panel', async text => {
    const { runtime, registry, session } = setup();
    runtime.execute({ sessionId: session.id, text });
    await vi.waitFor(() => expect(registry.snapshot(session.id)?.permissions).toHaveLength(1));
    const request = registry.snapshot(session.id)!.permissions![0];
    runtime.respondPermission(session.id, request.requestId, { allow: true });
    const result = await waitFinished(registry, session.id);
    expect(result.success).toBe(true);
    expect(JSON.stringify(result.messages)).toContain(text === 'permissions' ? 'network' : 'accept');
  });

  it('declines permissions and preserves structured question IDs', async () => {
    const { runtime, registry, session } = setup();
    runtime.execute({ sessionId: session.id, text: 'approval' });
    await vi.waitFor(() => expect(registry.snapshot(session.id)?.permissions).toHaveLength(1));
    runtime.respondPermission(session.id, registry.snapshot(session.id)!.permissions![0].requestId, { allow: false });
    expect(JSON.stringify((await waitFinished(registry, session.id)).messages)).toContain('decline');
    runtime.execute({ sessionId: session.id, text: 'questions' });
    await vi.waitFor(() => expect(registry.snapshot(session.id)?.permissions).toHaveLength(1));
    const request = registry.snapshot(session.id)!.permissions![0];
    expect(request.toolName).toBe('AskUserQuestion');
    runtime.respondPermission(session.id, request.requestId, { allow: true, updatedInput: { answers: { 'Which target?': 'A' } } });
    expect(JSON.stringify((await waitFinished(registry, session.id)).messages)).toContain('target');
    expect(records().find(entry => entry.result?.answers)?.result.answers).toEqual({ target: { answers: ['A'] } });
  });

  it('interrupts a turn without killing the process or losing subsequent conversation', async () => {
    const { runtime, registry, session } = setup();
    runtime.execute({ sessionId: session.id, text: 'wait' });
    await vi.waitFor(() => expect(registry.snapshot(session.id)?.messages?.length).toBe(2));
    await runtime.abort(session.id);
    expect(registry.snapshot(session.id)).toMatchObject({ stopped: true, success: false, endReason: 'user_stopped' });
    runtime.execute({ sessionId: session.id, text: 'continue' });
    expect((await waitFinished(registry, session.id)).success).toBe(true);
    expect(records().filter(entry => entry.launch)).toHaveLength(1);
    expect(records().some(entry => entry.method === 'turn/interrupt')).toBe(true);
  });

  it('records non-rendered activity and keeps quiet warnings non-destructive', async () => {
    const { runtime, registry, session } = setup();
    const run = runtime.execute({ sessionId: session.id, text: 'progress-wait' });
    await vi.waitFor(() => expect(run.messages).toHaveLength(2));
    run.lastActivity = Date.now() - 16 * 60_000;
    registry.warnIfIdle(run);
    expect(run.idleWarning).toBe(true);
    await vi.waitFor(() => expect(run.idleWarning).toBe(false));
    expect(run.isRunning).toBe(true);
    await runtime.abort(session.id);
  });

  it.each(['exit', 'failure', 'unknown-status'])('does not report %s as success or retry the task', async text => {
    const { runtime, registry, session } = setup();
    runtime.execute({ sessionId: session.id, text });
    expect(await waitFinished(registry, session.id)).toMatchObject({ success: false, endReason: text === 'exit' ? 'agent_exited' : 'failed' });
    expect(records().filter(entry => entry.method === 'turn/start')).toHaveLength(1);
  });

  it('rejects missing native history without creating a replacement thread', async () => {
    const { runtime, registry, store, session } = setup();
    store.bindEngine(session.id, 'codex', 'missing-thread');
    runtime.execute({ sessionId: session.id, text: 'continue' });
    expect((await waitFinished(registry, session.id)).error).toContain('thread not found');
    expect(records().some(entry => ['thread/start', 'turn/start'].includes(entry.method))).toBe(false);
  });

  it('passes gateway credentials only through the environment, redacts errors and does not inherit desktop thread identity', async () => {
    const { runtime, registry, session, configuration } = setup(true);
    runtime.execute({ sessionId: session.id, text: 'secret-error' });
    const result = await waitFinished(registry, session.id);
    expect(result.error).toContain('[已隐藏]');
    expect(JSON.stringify(result)).not.toContain('private-test-key');
    expect(records()[0]).toMatchObject({ inheritedThread: false, gatewayKey: true });
    expect(JSON.stringify(records())).not.toContain('private-test-key');
    expect(JSON.stringify(records()[0].args)).toContain('wire_api');
    expect(JSON.stringify(records()[0].args)).not.toContain('request_max_retries');
    expect(JSON.stringify(records()[0].args)).not.toContain('stream_max_retries');
    expect(JSON.stringify(configuration.profiles())).not.toContain('private-test-key');
  });

  it('rejects silent model fallback, daily sessions, unsupported commands and max effort', async () => {
    const { runtime, registry, session, configuration, store } = setup();
    configuration.saveProfile({ name: 'Codex', previousName: 'Codex', env: { CODEX_MODEL: 'mismatch-model' } });
    runtime.execute({ sessionId: session.id, text: 'hello' });
    expect((await waitFinished(registry, session.id)).error).toContain('未使用指定模型');
    expect(records().some(entry => entry.method === 'turn/start')).toBe(false);
    expect(() => runtime.execute({ sessionId: session.id, text: 'hello', effort: 'max' })).toThrow('不支持 max');
    expect(() => runtime.execute({ sessionId: store.createSession(null).id, text: 'daily' })).toThrow('仅支持项目会话');
    runtime.execute({ sessionId: session.id, text: '/login' });
    expect((await waitFinished(registry, session.id)).error).toContain('暂未开放');
    await expect(discoverCommands(directory, configuration.prepare('Codex'), new AbortController().signal)).resolves.toEqual([]);
  });

  it('checks the saved configuration without generating a model turn', async () => {
    const { configuration } = setup(true);
    expect(await checkCodex(configuration.prepare('Codex'))).toMatchObject({ loadSession: true, message: expect.stringContaining('未发送模型请求') });
    expect(records().some(entry => entry.method === 'turn/start')).toBe(false);
  });

  it.each(['default', 'acceptEdits', 'plan', 'bypassPermissions'] as PermissionMode[])('maps %s permissions without widening the sandbox', async mode => {
    const { runtime, registry, session } = setup();
    runtime.execute({ sessionId: session.id, text: 'hello', permissionMode: mode, confirmFullAccess: mode === 'bypassPermissions' });
    expect((await waitFinished(registry, session.id)).success).toBe(true);
    const turn = records().find(entry => entry.method === 'turn/start');
    expect(turn.params.approvalPolicy).toBe(codexPolicy(mode).approvalPolicy);
    expect(turn.params.sandboxPolicy.type).toBe(mode === 'plan' ? 'readOnly' : mode === 'bypassPermissions' ? 'dangerFullAccess' : 'workspaceWrite');
  });

  it('rejects unknown client requests instead of hanging or granting access', async () => {
    const { runtime, registry, session } = setup();
    runtime.execute({ sessionId: session.id, text: 'unknown-request' });
    expect(JSON.stringify((await waitFinished(registry, session.id)).messages)).toContain('-32601');
  });
});
