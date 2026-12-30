import { afterEach, describe, expect, it, vi } from 'vitest';
import { query, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { AgentRuntime as ClaudeRuntime } from '../runtime.js';
import { RunRegistry } from '../run-registry.js';
import { AppStore } from '../store.js';
import { findSessionTranscript } from '../transcript.js';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { ConfigurationStore } from '../configuration.js';
import { commandCatalog, commandCatalogKey } from '../command-catalog.js';
import { AttachmentStore } from '../attachments.js';

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: vi.fn() }));
vi.mock('../transcript.js', async importOriginal => ({ ...await importOriginal<typeof import('../transcript.js')>(), findSessionTranscript: vi.fn().mockResolvedValue(null) }));

const stores: AppStore[] = [];
const directories: string[] = [];
const completed = { type: 'result', subtype: 'success', is_error: false, result: '' } as SDKMessage;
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

function savedTranscript() {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'arvin-runtime-transcript-'));
  directories.push(directory);
  const file = path.join(directory, 'session.jsonl');
  fs.writeFileSync(file, '');
  return file;
}

describe('Claude runtime lifecycle', () => {
  it('sends uploaded image attachments as native Claude image blocks', async () => {
    const { store, configuration, runs, input } = setup();
    const root = fs.mkdtempSync(path.join(tmpdir(), 'arvin-runtime-image-'));
    directories.push(root);
    const attachments = new AttachmentStore(root);
    const image = attachments.create(input.sessionId, 'image/png', Buffer.from('89504e470d0a1a0a', 'hex'));
    const submitted: SDKUserMessage[] = [];
    vi.mocked(query).mockImplementation(({ prompt }) => (async function* () {
      if (typeof prompt !== 'string') for await (const message of prompt) submitted.push(message);
      yield completed;
    })() as ReturnType<typeof query>);
    const runtime = new ClaudeRuntime(store, runs, configuration, attachments);
    runtime.execute({ ...input, text: '请看图', attachments: [{ id: image.id, mimeType: image.mimeType }] });
    await vi.waitFor(() => expect(runs.snapshot(input.sessionId)?.isRunning).toBe(false));
    expect(submitted[0].message.content).toMatchObject([
      { type: 'text', text: '请看图' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png' } },
    ]);
  });

  it('marks submitted text as human input even when the user pastes a task notification', async () => {
    const { runtime, runs, input } = setup();
    const text = '<task-notification><task-id>pasted</task-id><status>stopped</status></task-notification>';
    const submitted: SDKUserMessage[] = [];
    vi.mocked(query).mockImplementation(({ prompt }) => (async function* () {
      if (typeof prompt !== 'string') for await (const message of prompt) submitted.push(message);
      yield completed;
    })() as ReturnType<typeof query>);
    runtime.execute({ ...input, text });
    await vi.waitFor(() => expect(runs.snapshot(input.sessionId)?.isRunning).toBe(false));
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({ origin: { kind: 'human' }, message: { role: 'user', content: text } });
    expect(runs.snapshot(input.sessionId)?.messages?.[0].blocks[0]).toMatchObject({ text });
  });

  it('discovers commands on a real run, refreshes the list, and renders local command output', async () => {
    const { runtime, runs, input, store, profile, configuration } = setup();
    const submitted: string[] = [];
    vi.mocked(query).mockImplementation(({ prompt }) => Object.assign((async function* () {
      if (typeof prompt !== 'string') for await (const message of prompt) submitted.push(String(message.message.content));
      yield { type: 'system', subtype: 'local_command_output', uuid: '00000000-0000-4000-8000-000000000001', session_id: input.sessionId, content: '检查已完成' } as SDKMessage;
      yield { type: 'system', subtype: 'commands_changed', commands: [{ name: 'explain', description: '解释', argumentHint: '' }] } as SDKMessage;
      yield completed;
    })(), { supportedCommands: async () => [{ name: 'review', description: '检查', argumentHint: '<file>' }] }) as ReturnType<typeof query>);
    runtime.execute({ ...input, text: '/review src' });
    await vi.waitFor(() => expect(runs.snapshot(input.sessionId)?.isRunning).toBe(false));
    expect(submitted).toEqual(['/review src']);
    expect(runs.snapshot(input.sessionId)?.messages?.at(-1)?.blocks[0]).toMatchObject({ text: '检查已完成' });
    const key = commandCatalogKey(store.getSession(input.sessionId)!.projectId!, profile.name, 'claude', configuration.prepare(profile.name).env);
    expect(commandCatalog.get(key).commands.map(command => command.name)).toEqual(['explain']);
  });

  it('does not send unsupported or configuration commands to the CLI', async () => {
    const { runtime, runs, input } = setup();
    const submitted: unknown[] = [];
    vi.mocked(query).mockImplementation(({ prompt }) => Object.assign((async function* () {
      if (typeof prompt !== 'string') for await (const message of prompt) submitted.push(message);
    })(), { supportedCommands: async () => [{ name: 'login' }, { name: 'review' }] }) as ReturnType<typeof query>);
    runtime.execute({ ...input, text: '/login' });
    await vi.waitFor(() => expect(runs.snapshot(input.sessionId)?.isRunning).toBe(false));
    expect(submitted).toEqual([]);
    expect(runs.snapshot(input.sessionId)?.error).toContain('未开放 /login');
  });

  it('validates file references before creating a run', () => {
    const { runtime, input, runs } = setup();
    expect(() => runtime.execute({ ...input, text: '检查 @"../outside.txt"' })).toThrow();
    expect(runs.get(input.sessionId)).toBeUndefined();
    expect(query).not.toHaveBeenCalled();
  });
  it('does not start a replacement context after the native transcript disappears', () => {
    const { store, runtime, input, runs } = setup();
    const file = savedTranscript();
    store.setTranscriptPath(input.sessionId, file);
    fs.rmSync(file);
    expect(() => runtime.execute(input)).toThrow('正文已被清理');
    expect(query).not.toHaveBeenCalled();
    expect(runs.snapshot(input.sessionId)).toBeNull();
    expect(store.getSession(input.sessionId)?.jsonlPath).toBe(file);
  });

  it('warns about silence without stopping a task and never warns while waiting for approval', async () => {
    vi.useFakeTimers();
    try {
      const { runtime, input, runs } = setup();
      vi.mocked(query).mockImplementation(({ options }) => (async function* () {
        await new Promise<void>(resolve => options!.abortController!.signal.addEventListener('abort', () => resolve(), { once: true }));
      })() as ReturnType<typeof query>);
      const run = runtime.execute(input);
      await Promise.resolve();
      const decision = runs.requestPermission(run, 'tool', 'Bash', { command: 'pwd' });
      await vi.advanceTimersByTimeAsync(20 * 60_000);
      expect(run.isRunning).toBe(true);
      expect(run.idleWarning).toBe(false);
      const request = run.pending.keys().next().value!;
      runtime.respondPermission(input.sessionId, request, { allow: true });
      await decision;
      await vi.advanceTimersByTimeAsync(15 * 60_000);
      expect(run.isRunning).toBe(true);
      expect(run.idleWarning).toBe(true);
      expect(run.error).toBeUndefined();
      await runtime.abort(input.sessionId);
      expect(run.endReason).toBe('user_stopped');
    } finally { vi.useRealTimers(); }
  });

  it('keeps a frozen run when its profile is removed and uses defaults for a subsequent stale selection', async () => {
    const { configuration, runtime, runs, input, store } = setup();
    configuration.saveProfile({ name: 'temporary', env: { ANTHROPIC_BASE_URL: 'https://temporary.example', ANTHROPIC_MODEL: 'temporary-model' } });
    vi.mocked(query).mockImplementation(() => (async function* () { yield completed; })() as ReturnType<typeof query>);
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
    vi.mocked(query).mockImplementationOnce(() => (async function* () { await pending; yield completed; })() as ReturnType<typeof query>);
    vi.mocked(query).mockImplementation(() => (async function* () { yield completed; })() as ReturnType<typeof query>);
    runtime.execute(input);
    await Promise.resolve();
    const first = vi.mocked(query).mock.calls[0][0].options!;
    expect(first).toMatchObject({ env: { ANTHROPIC_BASE_URL: 'https://first.example', ANTHROPIC_AUTH_TOKEN: 'first-token', ANTHROPIC_MODEL: 'actual-first' }, settings: { apiKeyHelper: '', env: { ANTHROPIC_MODEL: 'actual-first', ANTHROPIC_API_KEY: '' } } });
    expect(first).not.toHaveProperty('model');
    expect(runs.snapshot(input.sessionId)?.isRunning).toBe(true);
    finish(); await vi.waitFor(() => expect(runs.snapshot(input.sessionId)?.isRunning).toBe(false));
    store.setTranscriptPath(input.sessionId, savedTranscript());
    runtime.execute({ ...input, profile: 'second', effort: 'high' });
    await vi.waitFor(() => expect(runs.snapshot(input.sessionId)?.isRunning).toBe(false));
    const second = vi.mocked(query).mock.calls[1][0].options!;
    expect(second).toMatchObject({ resume: input.sessionId, effort: 'high', env: { ANTHROPIC_BASE_URL: 'https://second.example', ANTHROPIC_AUTH_TOKEN: 'second-token', ANTHROPIC_DEFAULT_OPUS_MODEL: 'actual-second' }, settings: { env: { ANTHROPIC_MODEL: '' } } });
    expect(second).not.toHaveProperty('model');
    expect(second.env).not.toHaveProperty('ANTHROPIC_MODEL');
    for (const key of ['profile', 'effort', 'permissionMode', 'settingsMode']) expect(store.getSession(input.sessionId)).not.toHaveProperty(key);
    expect(store.getSession(input.sessionId)?.lastProfile).toBe('second');
    expect(configuration.summary(store.getSession(input.sessionId)!)).toMatchObject({ profile: 'second', effort: 'default' });
    runtime.execute(input);
    await vi.waitFor(() => expect(runs.snapshot(input.sessionId)?.isRunning).toBe(false));
    expect(vi.mocked(query).mock.calls[2][0].options!.env?.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('actual-second');
  });

  it('starts daily sessions with no tools, project settings, MCP, plugins or hooks', async () => {
    const { store, runtime, input, runs } = setup();
    const directory = fs.mkdtempSync(path.join(tmpdir(), 'arvin-runtime-daily-')); directories.push(directory);
    const daily = store.createSession(null, {}, undefined, path.join(directory, 'session'));
    expect(() => runtime.execute({ ...input, sessionId: daily.id, permissionMode: 'bypassPermissions', confirmFullAccess: true })).toThrow('无工具问答');
    expect(query).not.toHaveBeenCalled();
    vi.mocked(query).mockImplementation(() => (async function* () { yield completed; })() as ReturnType<typeof query>);
    runtime.execute({ ...input, sessionId: daily.id });
    await vi.waitFor(() => expect(runs.snapshot(daily.id)?.isRunning).toBe(false));
    const options = vi.mocked(query).mock.calls[0][0].options!;
    expect(options).toMatchObject({ cwd: daily.projectPath, tools: [], settingSources: [], strictMcpConfig: true, mcpServers: {}, plugins: [], settings: { disableAllHooks: true }, permissionMode: 'default' });
    expect(options.allowDangerouslySkipPermissions).not.toBe(true);
    expect(fs.statSync(daily.projectPath).mode & 0o777).toBe(0o700);
    expect(await options.canUseTool!('Bash', { command: 'pwd' }, { signal: new AbortController().signal, toolUseID: 'blocked-tool' })).toMatchObject({ behavior: 'deny' });
  });

  it('remembers confirmed full access, still asks business questions, and can return to inherited permissions', async () => {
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
    store.setTranscriptPath(input.sessionId, savedTranscript());
    vi.mocked(query).mockImplementation(() => (async function* () { yield completed; })() as ReturnType<typeof query>);
    runtime.execute(input);
    await vi.waitFor(() => expect(runs.snapshot(input.sessionId)?.isRunning).toBe(false));
    expect(vi.mocked(query).mock.calls[1][0].options).toMatchObject({ resume: input.sessionId, permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true });
    expect(store.getSession(input.sessionId)?.lastPermissionMode).toBe('bypassPermissions');
    runtime.execute({ ...input, permissionMode: 'default' });
    await vi.waitFor(() => expect(runs.snapshot(input.sessionId)?.isRunning).toBe(false));
    expect(vi.mocked(query).mock.calls[2][0].options).toMatchObject({ permissionMode: 'default', allowDangerouslySkipPermissions: false });
    expect(store.getSession(input.sessionId)?.lastPermissionMode).toBe('default');
    expect(() => runtime.execute({ ...input, permissionMode: 'bypassPermissions' })).toThrow('明确确认');
    runtime.execute({ ...input, permissionMode: null });
    await vi.waitFor(() => expect(runs.snapshot(input.sessionId)?.isRunning).toBe(false));
    expect(vi.mocked(query).mock.calls[3][0].options).toMatchObject({ permissionMode: 'plan', allowDangerouslySkipPermissions: false });
    expect(store.getSession(input.sessionId)).not.toHaveProperty('lastPermissionMode');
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
