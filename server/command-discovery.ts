import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { query, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { config } from './config.js';
import { ENV_KEYS, type PreparedProfile } from './configuration.js';
import { openAntigravity } from './antigravity.js';

async function untilAborted<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort = () => {};
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(new Error('读取引擎技能已取消或超时，请检查 CLI 后重新打开 / 菜单'));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
  try { return await Promise.race([operation, cancelled]); }
  finally { signal.removeEventListener('abort', abort); }
}

async function claudeCommands(directory: string, profile: PreparedProfile, signal: AbortSignal): Promise<unknown> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  let finishInput = () => {};
  const inputFinished = new Promise<void>(resolve => { finishInput = resolve; });
  const prompt = (async function* (): AsyncGenerator<SDKUserMessage> { await inputFinished; })();
  let instance: Query | undefined;
  try {
    signal.throwIfAborted();
    instance = query({ prompt, options: {
      cwd: directory,
      pathToClaudeCodeExecutable: config.cliPath,
      env: { ...profile.env, DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
      abortController: controller,
      persistSession: false,
      settingSources: ['user', 'project', 'local'],
      tools: [],
      strictMcpConfig: true,
      mcpServers: {},
      settings: { disableAllHooks: true, apiKeyHelper: '', env: Object.fromEntries([...ENV_KEYS, 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'].map(key => [key, profile.env[key] || ''])) },
      canUseTool: async () => ({ behavior: 'deny', message: '技能列表读取期间禁止工具调用' }),
    } });
    return await untilAborted(instance.supportedCommands(), signal);
  } finally {
    instance?.close();
    finishInput();
    signal.removeEventListener('abort', abort);
  }
}

async function antigravityCommands(directory: string, profile: PreparedProfile, signal: AbortSignal): Promise<unknown> {
  const temporary = await fs.mkdtemp(path.join(tmpdir(), 'arvin-command-discovery-'));
  let agent: Awaited<ReturnType<typeof openAntigravity>> | undefined;
  let notify = () => {};
  const catalogs = new Map<string, unknown>();
  try {
    signal.throwIfAborted();
    agent = await openAntigravity(profile, temporary, directory, 'default', signal, params => {
      if (typeof params.sessionId !== 'string' || params.update?.sessionUpdate !== 'available_commands_update') return;
      if (catalogs.size >= 4 && !catalogs.has(params.sessionId)) return;
      catalogs.set(params.sessionId, params.update.availableCommands);
      notify();
    }, async () => ({ outcome: { outcome: 'cancelled' } }));
    const response = await untilAborted(agent.client.call('session/new', { cwd: directory, mcpServers: [] }), signal);
    if (typeof response.sessionId !== 'string') throw new Error('Antigravity 未返回有效的技能发现会话');
    if (!catalogs.has(response.sessionId)) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await untilAborted(new Promise<void>(resolve => {
          notify = () => { if (catalogs.has(response.sessionId)) resolve(); };
          timer = setTimeout(resolve, 2000);
          notify();
        }), signal);
      } finally { clearTimeout(timer); }
    }
    if (!catalogs.has(response.sessionId)) throw new Error('当前 Antigravity CLI 未提供技能或命令列表；未使用其他引擎的技能替代');
    return catalogs.get(response.sessionId);
  } finally {
    await agent?.close();
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

export async function discoverCommands(directory: string, profile: PreparedProfile, parentSignal: AbortSignal): Promise<unknown> {
  if (profile.engine === 'codex') return [];
  const controller = new AbortController();
  const abort = () => controller.abort();
  parentSignal.addEventListener('abort', abort, { once: true });
  if (parentSignal.aborted) abort();
  const timer = setTimeout(abort, 15_000);
  try {
    return await (profile.engine === 'claude' ? claudeCommands(directory, profile, controller.signal) : antigravityCommands(directory, profile, controller.signal));
  } finally { clearTimeout(timer); parentSignal.removeEventListener('abort', abort); }
}
