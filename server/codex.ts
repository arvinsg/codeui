import { createHash } from 'node:crypto';
import { config } from './config.js';
import { CodexClient, type CodexObject } from './codex-client.js';
import { CodexProjector } from './codex-projector.js';
import { AgentHistory } from './agent-history.js';
import type { PreparedProfile } from './configuration.js';
import type { AppStore, SessionRecord } from './store.js';
import type { ChatRun, RunRegistry } from './run-registry.js';
import type { AgentCheck, AgentSettings, PermissionMode } from '../shared/types.js';
import { slashCommandName } from '../shared/prompt-input.js';
import type { StoredImageAttachment } from './attachments.js';

type Connection = {
  client: CodexClient;
  fingerprint: string;
  busy: boolean;
  threadId?: string;
  notify?: (method: string, params: CodexObject) => void;
  request?: (method: string, params: CodexObject) => Promise<CodexObject>;
};

export function codexPolicy(mode: PermissionMode) {
  if (mode === 'bypassPermissions') return { approvalPolicy: 'never', sandbox: 'danger-full-access' };
  if (mode === 'plan') return { approvalPolicy: 'never', sandbox: 'read-only' };
  return { approvalPolicy: mode === 'acceptEdits' ? 'on-request' : 'untrusted', sandbox: 'workspace-write' };
}

function overrides(profile: PreparedProfile): CodexObject {
  const base = profile.env.OPENAI_BASE_URL;
  return {
    ...(base ? { model_provider: 'arvin_gateway', 'model_providers.arvin_gateway': { name: 'Arvin gateway', base_url: base.replace(/\/$/, ''), env_key: 'ARVIN_CODEX_API_KEY', wire_api: 'responses', requires_openai_auth: false, request_max_retries: 0, stream_max_retries: 0 } } : {}),
    ...(profile.env.CODEX_MODEL ? { model: profile.env.CODEX_MODEL } : {}),
  };
}

function spawnClient(profile: PreparedProfile, cwd: string, notify: (method: string, params: CodexObject) => void, request: (method: string, params: CodexObject) => Promise<CodexObject>): CodexClient {
  const args = ['app-server', '--listen', 'stdio://'];
  for (const [key, value] of Object.entries(overrides(profile))) args.push('-c', `${key}=${tomlValue(value)}`);
  const env = { ...profile.env };
  if (env.OPENAI_BASE_URL) {
    env.ARVIN_CODEX_API_KEY = env.OPENAI_API_KEY;
    delete env.OPENAI_API_KEY;
    delete env.OPENAI_BASE_URL;
  }
  delete env.CODEX_MODEL;
  return new CodexClient(config.codexPath, args, cwd, env, notify, request);
}

function tomlValue(value: unknown): string {
  if (value && typeof value === 'object') return `{ ${Object.entries(value).map(([key, entry]) => `${key} = ${tomlValue(entry)}`).join(', ')} }`;
  return JSON.stringify(value);
}

async function initialize(client: CodexClient): Promise<CodexObject> {
  const result = await client.call('initialize', { clientInfo: { name: 'arvinui', title: 'Arvin UI', version: '0.1.0' }, capabilities: { experimentalApi: true } });
  client.notify('initialized');
  return result;
}

export async function checkCodex(profile: PreparedProfile): Promise<AgentCheck> {
  if (profile.engine !== 'codex') throw new Error('请选择 Codex 模型配置');
  const client = spawnClient(profile, config.dataDirectory, () => {}, async () => { throw new Error('检查期间不允许工具请求'); });
  try {
    const initialized = await initialize(client);
    const account = await client.call('account/read', { refreshToken: false });
    if (!profile.env.OPENAI_BASE_URL && account.requiresOpenaiAuth && !account.account) throw new Error('Codex 尚未登录，请在运行 WebUI 的主机执行 codex login，或配置自定义网关');
    return { version: String(initialized.userAgent || 'Codex App Server'), loadSession: true, model: profile.env.CODEX_MODEL || '跟随主机配置', modes: ['default', 'acceptEdits', 'plan', 'bypassPermissions'], message: 'App Server 协议与认证配置检查通过；未发送模型请求，未验证网关或模型推理能力' };
  } finally { await client.close(); }
}

export class CodexAgents {
  private readonly connections = new Map<string, Connection>();

  async fork(session: SessionRecord, settings: AgentSettings & PreparedProfile): Promise<string> {
    if (!session.cliSessionId) throw new Error('Codex 原生会话 ID 缺失，无法创建分支');
    const client = spawnClient(settings, session.projectPath, () => {}, async () => { throw new Error('Codex 分支操作不支持工具请求'); });
    try {
      await initialize(client);
      const result = await client.call('thread/fork', { threadId: session.cliSessionId, excludeTurns: true });
      const nativeId = result.thread?.id;
      if (typeof nativeId !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(nativeId) || nativeId === session.cliSessionId) throw new Error('Codex 未返回有效的分支会话 ID；未创建替代会话');
      if (settings.env.CODEX_MODEL && result.model && result.model !== settings.env.CODEX_MODEL) throw new Error('Codex 分支未使用指定模型，已取消创建；不会自动替换模型');
      return nativeId;
    } finally { await client.close(); }
  }

  async release(sessionId: string): Promise<void> {
    const connection = this.connections.get(sessionId);
    if (!connection) return;
    this.connections.delete(sessionId);
    await connection.client.close();
  }

  async shutdown(): Promise<void> { await Promise.allSettled([...this.connections.keys()].map(id => this.release(id))); }

  private async connect(session: SessionRecord, settings: AgentSettings & PreparedProfile): Promise<Connection> {
    const fingerprint = createHash('sha256').update(JSON.stringify([config.codexPath, session.projectPath, settings.env])).digest('hex');
    let connection = this.connections.get(session.id);
    if (connection && (connection.fingerprint !== fingerprint || connection.client.error)) { await this.release(session.id); connection = undefined; }
    if (connection) { connection.busy = true; this.connections.delete(session.id); this.connections.set(session.id, connection); return connection; }
    while (this.connections.size >= 8) {
      const idle = [...this.connections.entries()].find(([, entry]) => !entry.busy);
      if (!idle) throw new Error('Codex 会话进程已满，请等待其他任务完成');
      await this.release(idle[0]);
    }
    const next: Connection = { client: undefined!, fingerprint, busy: true };
    next.client = spawnClient(settings, session.projectPath, (method, params) => next.notify?.(method, params), async (method, params) => {
      if (!next.request) throw new Error('当前没有等待中的 Codex 任务');
      return next.request(method, params);
    });
    this.connections.set(session.id, next);
    try { await initialize(next.client); return next; }
    catch (error) { await this.release(session.id); throw error; }
  }

  async run(run: ChatRun, text: string, attachments: StoredImageAttachment[], session: SessionRecord, settings: AgentSettings & PreparedProfile, store: AppStore, registry: RunRegistry): Promise<void> {
    if (session.scope === 'daily') throw new Error('Codex 当前仅支持项目会话');
    if (slashCommandName(text)) throw new Error('Codex 暂未开放 / 命令，请直接描述任务；不会执行 Claude 或 Antigravity 命令');
    let connection: Connection | undefined;
    let turnId: string | undefined;
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribeFailure = () => {};
    let starting = true;
    let queuedBytes = 0;
    const queued: Array<[string, CodexObject]> = [];
    let complete!: (turn: CodexObject) => void;
    const completed = new Promise<CodexObject>(resolve => { complete = resolve; });
    const projector = new CodexProjector(run, registry);
    const stop = () => {
      if (!connection) { void this.release(session.id); return; }
      if (stopTimer) return;
      stopTimer = setTimeout(() => { void this.release(session.id); }, 5000);
      if (turnId) void connection.client.call('turn/interrupt', { threadId: connection.threadId, turnId }, 4000).catch(() => { if (run.isRunning && this.connections.get(session.id) === connection) return this.release(session.id); });
      else void this.release(session.id);
    };
    run.abortController.signal.addEventListener('abort', stop, { once: true });
    try {
      if (run.aborted) return;
      connection = await this.connect(session, settings);
      if (run.aborted) { await this.release(session.id); return; }
      const client = connection.client;
      const disconnected = new Promise<Error>(resolve => { unsubscribeFailure = client.onFailure(resolve); });
      const policy = codexPolicy(settings.permissionMode);
      const threadParams = { cwd: session.projectPath, ...policy, ...(settings.env.CODEX_MODEL ? { model: settings.env.CODEX_MODEL } : {}), config: overrides(settings) };
      if (!connection.threadId) {
        const result = await client.call(session.cliSessionId ? 'thread/resume' : 'thread/start', { ...threadParams, ...(session.cliSessionId ? { threadId: session.cliSessionId, excludeTurns: true } : {}) });
        const nativeId = result.thread?.id;
        if (typeof nativeId !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(nativeId) || (session.cliSessionId && nativeId !== session.cliSessionId)) throw new Error('Codex 原生会话 ID 无效或续聊不匹配；未新建会话替代上下文');
        if (settings.env.CODEX_MODEL && result.model !== settings.env.CODEX_MODEL) throw new Error('Codex 未使用指定模型，已取消发送；不会自动替换模型');
        store.bindEngine(session.id, 'codex', nativeId);
        connection.threadId = nativeId;
      }
      registry.emit(run, 'session.bound', { cliSessionId: connection.threadId, ...(settings.env.CODEX_MODEL ? { model: settings.env.CODEX_MODEL } : {}) });
      connection.request = async (method, params) => {
        registry.recordActivity(run);
        if (params.threadId !== connection!.threadId || (turnId && params.turnId !== turnId) || run.aborted) throw new Error('请求不属于当前任务');
        const toolId = String(params.itemId || 'codex-request');
        if (method === 'item/tool/requestUserInput') {
          const questions: CodexObject[] = Array.isArray(params.questions) ? params.questions : [];
          if (!questions.length || questions.some(question => typeof question.id !== 'string' || typeof question.question !== 'string' || question.isSecret)) throw new Error('不支持此类输入请求');
          const decision = await registry.requestPermission(run, toolId, 'AskUserQuestion', { questions });
          const answers = decision.updatedInput?.answers as Record<string, unknown> | undefined;
          return { answers: Object.fromEntries(questions.map(question => [question.id, { answers: decision.allow && typeof answers?.[question.question] === 'string' ? [answers[question.question]] : [] }])) };
        }
        if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(method)) {
          if (settings.permissionMode === 'plan') return { decision: 'decline' };
          const decision = await registry.requestPermission(run, toolId, method.includes('commandExecution') ? 'Codex · 执行命令' : 'Codex · 文件修改', { ...params, description: params.reason || 'Codex 请求本次操作权限' });
          return { decision: decision.allow ? 'accept' : 'decline' };
        }
        if (method === 'item/permissions/requestApproval') {
          if (settings.permissionMode === 'plan') return { permissions: {}, scope: 'turn' };
          const decision = await registry.requestPermission(run, toolId, 'Codex · 追加访问权限', { ...params, description: params.reason || '为当前轮次申请访问权限' });
          return { permissions: decision.allow ? Object.fromEntries(Object.entries(params.permissions || {}).filter(([, value]) => value !== null)) : {}, scope: 'turn' };
        }
        throw new Error('未支持的 Codex 客户端请求，已拒绝');
      };
      const project = (method: string, params: CodexObject) => {
        if (params.threadId !== connection!.threadId || (params.turnId && params.turnId !== turnId)) return;
        if (method === 'turn/completed') { if (params.turn?.id === turnId) complete(params.turn); return; }
        projector.project(method, params);
      };
      connection.notify = (method, params) => {
        registry.recordActivity(run);
        if (starting) {
          queuedBytes += JSON.stringify(params).length;
          if (queuedBytes > 16 * 1024 * 1024) { void this.release(session.id); return; }
          queued.push([method, params]);
        } else project(method, params);
      };
      const history = new AgentHistory(session.id);
      history.append(run.messages.filter(message => message.role === 'user'));
      run.userMessagePersisted = true;
      const turnInput = [
        ...(text ? [{ type: 'text', text, text_elements: [] }] : []),
        ...attachments.map(attachment => ({ type: 'localImage', path: attachment.filePath })),
      ];
      const result = await client.call('turn/start', {
        threadId: connection.threadId,
        input: turnInput,
        approvalPolicy: policy.approvalPolicy,
        sandboxPolicy: policy.sandbox === 'danger-full-access' ? { type: 'dangerFullAccess' } : policy.sandbox === 'read-only' ? { type: 'readOnly', networkAccess: false } : { type: 'workspaceWrite', writableRoots: [session.projectPath], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true },
        ...(settings.env.CODEX_MODEL ? { model: settings.env.CODEX_MODEL } : {}),
        ...(settings.effort !== 'default' ? { effort: settings.effort } : {}),
      });
      turnId = result.turn?.id;
      if (typeof turnId !== 'string' || !turnId) throw new Error('Codex 未返回有效任务 ID；未自动重试');
      starting = false;
      for (const [method, params] of queued) project(method, params);
      queued.length = 0;
      const resultTurn = await Promise.race([completed, disconnected.then(error => { throw error; })]);
      if (resultTurn.status !== 'completed' && !run.aborted) throw new Error(resultTurn.status === 'interrupted' ? 'Codex 任务被中断，未确认完成' : client.safeError(resultTurn.error?.message || `Codex 任务未正常完成：${resultTurn.status}`));
    } catch (error) {
      if (connection?.client.error && !run.aborted) run.endReason = 'agent_exited';
      await this.release(session.id);
      throw error;
    } finally {
      clearTimeout(stopTimer);
      unsubscribeFailure();
      run.abortController.signal.removeEventListener('abort', stop);
      if (connection) { connection.busy = false; connection.notify = undefined; connection.request = undefined; }
    }
  }
}
