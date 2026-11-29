import { afterEach, describe, expect, it, vi } from 'vitest';
import { query, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { ClaudeRuntime } from '../runtime.js';
import { RunRegistry } from '../run-registry.js';
import { AppStore } from '../store.js';
import { findSessionTranscript } from '../transcript.js';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { ConfigurationStore } from '../configuration.js';

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: vi.fn() }));
vi.mock('../transcript.js', async importOriginal => ({ ...await importOriginal<typeof import('../transcript.js')>(), findSessionTranscript: vi.fn().mockResolvedValue(null) }));

const stores: AppStore[] = [];
const directories: string[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.close(); directories.splice(0).forEach(directory => fs.rmSync(directory, { recursive: true, force: true })); vi.clearAllMocks(); });

function setup() {
  const store = new AppStore(':memory:');
  stores.push(store);
  const project = store.importProject('/tmp/arvin-runtime-tests');
  const configuration = new ConfigurationStore(':memory:');
  const profile = configuration.saveProfile({ name: '测试服务', env: { ANTHROPIC_BASE_URL: 'https://test.example', ANTHROPIC_AUTH_TOKEN: 'test-token' } });
  const session = store.createSession(project.id);
  const runs = new RunRegistry();
  return { store, configuration, profile, runs, runtime: new ClaudeRuntime(store, runs, configuration), input: { sessionId: session.id, text: 'hello' } };
}

describe('Claude runtime lifecycle', () => {
  it('keeps a frozen run when its profile is removed and uses defaults for a subsequent stale selection', async () => {
    const { configuration, runtime, runs, input, store } = setup();
    configuration.saveProfile({ name: 'temporary', env: { ANTHROPIC_BASE_URL: 'https://temporary.example', ANTHROPIC_MODEL: 'temporary-model' } });
    vi.mocked(query).mockImplementation(() => (async function* () {})() as ReturnType<typeof query>);
    runtime.execute({ ...input, profile: 'temporary' });
    configuration.deleteProfile('temporary');
    await vi.waitFor(() => expect(runs.snapshot(input.sessionId)?.isRunning).toBe(false));
    expect(vi.mocked(query).mock.calls[0][0].options!.env?.ANTHROPIC_MODEL).toBe('temporary-model');
    runtime.execute({ ...input, profile: 'temporary' });
    await vi.waitFor(() => expect(runs.snapshot(input.sessionId)?.isRunning).toBe(false));
    expect(vi.mocked(query).mock.calls[1][0].options!.env?.ANTHROPIC_BASE_URL).toBe('https://test.example');
    expect(store.getSession(input.sessionId)).not.toHaveProperty('profile');
  });
  it('freezes a run, then resumes the same conversation with a different env profile', async () => {
    const { store, runs, input } = setup();
    const configuration = new ConfigurationStore(':memory:');
    configuration.saveProfile({ name: 'first', env: { ANTHROPIC_BASE_URL: 'https://first.example', ANTHROPIC_AUTH_TOKEN: 'first-token', ANTHROPIC_MODEL: 'actual-first' } });
    configuration.saveProfile({ name: 'second', env: { ANTHROPIC_BASE_URL: 'https://second.example', ANTHROPIC_AUTH_TOKEN: 'second-token', ANTHROPIC_DEFAULT_OPUS_MODEL: 'actual-second' } });
    const runtime = new ClaudeRuntime(store, runs, configuration);
    let finish = () => {};
    const pending = new Promise<void>(resolve => { finish = resolve; });
    vi.mocked(query).mockImplementationOnce(() => (async function* () { await pending; })() as ReturnType<typeof query>);
    vi.mocked(query).mockImplementation(() => (async function* () {})() as ReturnType<typeof query>);
    runtime.execute(input);
    await Promise.resolve();
    const first = vi.mocked(query).mock.calls[0][0].options!;
    expect(first).toMatchObject({ env: { ANTHROPIC_BASE_URL: 'https://first.example', ANTHROPIC_AUTH_TOKEN: 'first-token', ANTHROPIC_MODEL: 'actual-first' }, settings: { apiKeyHelper: '', env: { ANTHROPIC_MODEL: 'actual-first', ANTHROPIC_API_KEY: '' } } });
    expect(first).not.toHaveProperty('model');
    expect(runs.snapshot(input.sessionId)?.isRunning).toBe(true);
    finish(); await vi.waitFor(() => expect(runs.snapshot(input.sessionId)?.isRunning).toBe(false));
    store.setTranscriptPath(input.sessionId, '/tmp/session.jsonl');
    runtime.execute({ ...input, profile: 'second', effort: 'high' });
    await vi.waitFor(() => expect(runs.snapshot(input.sessionId)?.isRunning).toBe(false));
    const second = vi.mocked(query).mock.calls[1][0].options!;
    expect(second).toMatchObject({ resume: input.sessionId, effort: 'high', env: { ANTHROPIC_BASE_URL: 'https://second.example', ANTHROPIC_AUTH_TOKEN: 'second-token', ANTHROPIC_DEFAULT_OPUS_MODEL: 'actual-second' }, settings: { env: { ANTHROPIC_MODEL: '' } } });
    expect(second).not.toHaveProperty('model');
    expect(second.env).not.toHaveProperty('ANTHROPIC_MODEL');
    for (const key of ['profile', 'effort', 'permissionMode', 'settingsMode']) expect(store.getSession(input.sessionId)).not.toHaveProperty(key);
    expect(configuration.summary(store.getSession(input.sessionId)!)).toMatchObject({ profile: 'first', effort: 'default' });
    runtime.execute(input);
    await vi.waitFor(() => expect(runs.snapshot(input.sessionId)?.isRunning).toBe(false));
    expect(vi.mocked(query).mock.calls[2][0].options!.env?.ANTHROPIC_MODEL).toBe('actual-first');
  });

  it('starts daily sessions with no tools, project settings, MCP, plugins or hooks', async () => {
    const { store, runtime, input, runs } = setup();
    const directory = fs.mkdtempSync(path.join(tmpdir(), 'arvin-runtime-daily-')); directories.push(directory);
    const daily = store.createSession(null, {}, undefined, path.join(directory, 'session'));
    expect(() => runtime.execute({ ...input, sessionId: daily.id, permissionMode: 'bypassPermissions', confirmFullAccess: true })).toThrow('无工具问答');
    expect(query).not.toHaveBeenCalled();
    vi.mocked(query).mockImplementation(() => (async function* () {})() as ReturnType<typeof query>);
    runtime.execute({ ...input, sessionId: daily.id });
    await vi.waitFor(() => expect(runs.snapshot(daily.id)?.isRunning).toBe(false));
    const options = vi.mocked(query).mock.calls[0][0].options!;
    expect(options).toMatchObject({ cwd: daily.projectPath, tools: [], settingSources: [], strictMcpConfig: true, mcpServers: {}, plugins: [], settings: { disableAllHooks: true }, permissionMode: 'default' });
    expect(options.allowDangerouslySkipPermissions).not.toBe(true);
    expect(fs.statSync(daily.projectPath).mode & 0o777).toBe(0o700);
    expect(await options.canUseTool!('Bash', { command: 'pwd' }, { signal: new AbortController().signal, toolUseID: 'blocked-tool' })).toMatchObject({ behavior: 'deny' });
  });

  it('requires consent for temporary full access and still asks business questions', async () => {
    const { runtime, configuration, input, runs, store } = setup();
    expect(() => runtime.execute({ ...input, permissionMode: 'bypassPermissions' })).toThrow('明确确认');
    expect(query).not.toHaveBeenCalled();
    expect(runs.snapshot(input.sessionId)).toBeNull();
    vi.mocked(query).mockImplementation(({ options }) => (async function* () {
      await new Promise<void>(resolve => options!.abortController!.signal.addEventListener('abort', () => resolve(), { once: true }));
    })() as ReturnType<typeof query>);
    runtime.execute({ ...input, permissionMode: 'bypassPermissions', confirmFullAccess: true });
    await Promise.resolve();
    const options = vi.mocked(query).mock.calls[0][0].options!;
    expect(options).toMatchObject({ permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true });
    configuration.saveDefaults('global', { ...configuration.defaults('global'), permissionMode: 'plan' });
    expect(options.permissionMode).toBe('bypassPermissions');
    const hook = options.hooks!.PreToolUse![0].hooks[0];
    const pending = hook({ hook_event_name: 'PreToolUse', session_id: input.sessionId, transcript_path: '', cwd: '/tmp', tool_use_id: 'business-question', tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: '选择哪个方案？' }] } }, 'business-question', { signal: options.abortController!.signal });
    const request = runs.snapshot(input.sessionId)!.permissions![0];
    expect(request.toolName).toBe('AskUserQuestion');
    runtime.respondPermission(input.sessionId, request.requestId, { allow: true, updatedInput: { answers: { '选择哪个方案？': '方案 B' } } });
    expect(await pending).toMatchObject({ hookSpecificOutput: { permissionDecision: 'allow', updatedInput: { answers: { '选择哪个方案？': '方案 B' } } } });
    await runtime.abort(input.sessionId);
    store.setTranscriptPath(input.sessionId, '/tmp/session.jsonl');
    vi.mocked(query).mockImplementation(() => (async function* () {})() as ReturnType<typeof query>);
    runtime.execute(input);
    await vi.waitFor(() => expect(runs.snapshot(input.sessionId)?.isRunning).toBe(false));
    expect(vi.mocked(query).mock.calls[1][0].options).toMatchObject({ resume: input.sessionId, permissionMode: 'plan', allowDangerouslySkipPermissions: false });
    expect(store.getSession(input.sessionId)).not.toHaveProperty('permissionMode');
  });
  it('reserves and identifies a request before starting the SDK and can stop before startup', async () => {
    const { runtime, input, runs } = setup();
    const run = runtime.execute({ ...input, requestId: 'request-123' });
    expect(query).not.toHaveBeenCalled();
    expect(runs.snapshot(input.sessionId)).toMatchObject({ runId: run.runId, requestId: 'request-123', isRunning: true });
    expect(run.events[0]).toMatchObject({ type: 'run.started', payload: { requestId: 'request-123' } });
    await runtime.abort(input.sessionId);
    expect(query).not.toHaveBeenCalled();
    expect(runs.snapshot(input.sessionId)?.isRunning).toBe(false);
  });
  it('settles runs even when setup or transcript discovery fails', async () => {
    const { runtime, input, runs } = setup();
    vi.mocked(query).mockImplementationOnce(() => { throw new Error('invalid environment'); });
    vi.mocked(findSessionTranscript).mockRejectedValueOnce(new Error('missing transcript'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    runtime.execute(input);
    await vi.waitFor(() => expect(runs.get(input.sessionId)?.isRunning).toBe(false));
    expect(runs.snapshot(input.sessionId)?.error).toBe('invalid environment');
    log.mockRestore();
  });

  it('retains the session lock until the aborted SDK iterator is cleaned up', async () => {
    const { runtime, input, runs } = setup();
    let releaseCleanup = () => {};
    const cleanup = new Promise<void>(resolve => { releaseCleanup = resolve; });
    vi.mocked(query).mockImplementation(({ options }) => {
      const iterator = (async function* (): AsyncGenerator<SDKMessage> {
        try { await new Promise<void>(resolve => options?.abortController?.signal.addEventListener('abort', () => resolve(), { once: true })); }
        finally { await cleanup; }
      })();
      return Object.assign(iterator, { close: vi.fn() }) as unknown as ReturnType<typeof query>;
    });
    runtime.execute(input);
    await Promise.resolve();
    const aborted = runtime.abort(input.sessionId);
    expect(() => runtime.execute(input)).toThrow('已有任务');
    expect(runs.get(input.sessionId)?.isRunning).toBe(true);
    releaseCleanup();
    await aborted;
    expect(runs.get(input.sessionId)?.isRunning).toBe(false);
    expect(runs.get(input.sessionId)?.events.filter(event => event.type === 'run.finished')).toHaveLength(1);
  });
});
