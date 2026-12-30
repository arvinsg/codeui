import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { config } from './config.js';
import { AcpClient, type AcpObject } from './acp-client.js';
import { AgentHistory } from './agent-history.js';
import { DAILY_AGENT, DAILY_TOOL_ERROR, prepareDailyAntigravity } from './antigravity-daily.js';
import { slashCommandName } from '../shared/prompt-input.js';
import { assertCommandAvailable, commandCatalog, commandCatalogKey, normalizeCommands } from './command-catalog.js';
import { startGeminiBridge } from './gemini-bridge.js';
import { gatewayConnections, gatewayWireProtocol } from '../shared/gateway-connection.js';
import type { PreparedProfile } from './configuration.js';
import type { SessionRecord, AppStore } from './store.js';
import type { RunRegistry, ChatRun } from './run-registry.js';
import type { AgentCheck, AgentSettings, DisplayBlock, PermissionMode, ToolBlock } from '../shared/types.js';
import type { StoredImageAttachment } from './attachments.js';

export function checkAdminGateway(profile: PreparedProfile, files = [path.join(homedir(), '.gemini/config/admin_settings.json'), '/Library/Application Support/Antigravity/admin_settings.json', '/etc/antigravity/admin_settings.json']): void {
  const protocol = gatewayWireProtocol(profile.connection);
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    let policy: AcpObject;
    try { policy = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error('Antigravity 管理员配置不可读，请在服务端检查 admin_settings.json'); }
    const gateway = policy.gateway;
    if (!gateway) continue;
    const conflictingAddress = gateway.url && (profile.connection === 'openai' || gateway.url.replace(/\/$/, '') !== profile.env.AGY_LLM_GATEWAY_URL?.replace(/\/$/, ''));
    if (gateway.enabled === false || (gateway.wireProtocol && gateway.wireProtocol !== protocol) || conflictingAddress) throw new Error(`Antigravity 管理员网关策略与此配置冲突。当前连接方式需要 ${protocol}；管理员策略优先于环境变量，Arvin 不会覆盖它，请由管理员对齐网关策略`);
    if (gateway.apiKey && (profile.connection === 'openai' || gateway.apiKey !== profile.env.AGY_LLM_GATEWAY_API_KEY)) throw new Error('Antigravity 管理员网关密钥覆盖了此模型配置，请在服务端对齐策略');
  }
}

export async function openAntigravity(profile: PreparedProfile, directory: string, cwd: string, permissionMode: PermissionMode, signal: AbortSignal, update: (params: AcpObject) => void, request: (method: string, params: AcpObject) => Promise<AcpObject>, daily = false) {
  checkAdminGateway(profile);
  if (daily && permissionMode !== 'default') throw new Error('日常会话仅支持无工具问答');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  let client: AcpClient;
  const bridge = profile.connection === 'openai' ? await startGeminiBridge(profile.env.AGY_LLM_GATEWAY_URL!, profile.env.AGY_LLM_GATEWAY_API_KEY!, profile.env.AGY_LLM_GATEWAY_MODELS!, signal, () => { void client?.close(); }) : null;
  const environment: NodeJS.ProcessEnv = { ...profile.env, AGY_LLM_GATEWAY_WIRE_PROTOCOL: gatewayWireProtocol(profile.connection), AGY_ACP_ENABLE_GATEWAY_AUTH: 'true', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
  if (bridge) { environment.AGY_LLM_GATEWAY_URL = bridge.url; environment.AGY_LLM_GATEWAY_API_KEY = bridge.credential; }
  const args = ['acp', '--stdio', '--gemini-dir', path.join(directory, 'native'), '--app-data-dir', 'antigravity-cli', '--disable-telemetry', '--include-default-customizations=false'];
  if (daily) args.push('--agent', DAILY_AGENT);
  if (permissionMode === 'bypassPermissions') args.push('--dangerously-skip-permissions');
  client = new AcpClient(config.agyPath, args, cwd, environment, update, request);
  const abort = () => { void client.close(); };
  signal.addEventListener('abort', abort, { once: true });
  const close = async () => { signal.removeEventListener('abort', abort); await client.close(); await bridge?.close(); };
  try {
    if (signal.aborted) throw new Error('任务已停止');
    const initialization = await client.call('initialize', { protocolVersion: 1, clientInfo: { name: 'Arvin', version: '0.1.0' }, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
    if (initialization.protocolVersion !== 1) throw new Error('Antigravity ACP 协议版本不受支持');
    return { client, initialization, close, bridgeError: () => bridge?.error() };
  } catch (error) { await close(); throw error; }
}

async function configureSession(client: AcpClient, response: AcpObject, sessionId: string, model: string, permission: PermissionMode) {
  const models = response.models?.availableModels;
  if (!Array.isArray(models) || !models.some(entry => entry.modelId === model)) throw new Error(`Antigravity 未提供配置中的模型 ID（${model}）。CLI 可选 ID 必须与网关调用 ID 一致，请检查 CLI 模型目录、网关连接方式和管理员策略；未自动选择其他模型`);
  await client.call('session/set_model', { sessionId, modelId: model });
  const mode = permission === 'acceptEdits' ? 'accept-edits' : permission === 'plan' ? 'plan' : 'default';
  if (!response.modes?.availableModes?.some((entry: AcpObject) => entry.id === mode)) throw new Error('当前 Antigravity 不支持所选权限模式');
  await client.call('session/set_mode', { sessionId, modeId: mode });
}

export async function checkAntigravity(profile: PreparedProfile): Promise<AgentCheck> {
  if (profile.engine !== 'antigravity') throw new Error('此检查仅适用于 Antigravity 配置');
  checkAdminGateway(profile);
  fs.mkdirSync(config.agentDirectory, { recursive: true, mode: 0o700 });
  const directory = fs.mkdtempSync(path.join(config.agentDirectory, '.check-'));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  let agent: Awaited<ReturnType<typeof openAntigravity>> | undefined;
  try {
    agent = await openAntigravity(profile, directory, directory, 'default', controller.signal, () => {}, async () => { throw new Error('检查期间禁止工具'); });
    const response = await agent.client.call('session/new', { cwd: directory, mcpServers: [] });
    if (typeof response.sessionId !== 'string') throw new Error('Antigravity 未创建有效会话');
    await configureSession(agent.client, response, response.sessionId, profile.env.AGY_LLM_GATEWAY_MODELS!, 'default');
    return { version: String(agent.initialization.agentInfo?.version || 'unknown'), loadSession: agent.initialization.agentCapabilities?.loadSession === true, model: profile.env.AGY_LLM_GATEWAY_MODELS!, modes: response.modes.availableModes.map((entry: AcpObject) => String(entry.id)), message: `${gatewayConnections[profile.connection].label}：CLI、ACP 和模型选择检查通过；未发送模型请求，实际网关与工具调用仍需首轮验证` };
  } finally { clearTimeout(timer); await agent?.close(); fs.rmSync(directory, { recursive: true, force: true }); }
}

class AntigravityProjector {
  private messageId: string;
  private blockSequence = 0;
  private currentText: { id: string; kind: 'text' | 'thinking' } | undefined;
  private started = false;
  private readonly tools = new Map<string, ToolBlock>();
  constructor(private readonly registry: RunRegistry, private readonly run: ChatRun) { this.messageId = `${run.runId}:assistant`; }

  project(update: AcpObject): void {
    if (this.run.aborted) return;
    if (!['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update'].includes(update.sessionUpdate)) return;
    if (!this.started) {
      this.registry.emit(this.run, 'message.start', { message: { id: this.messageId, sessionId: this.run.sessionId, role: 'assistant', createdAt: new Date().toISOString(), blocks: [] } });
      this.started = true;
    }
    if (['agent_message_chunk', 'agent_thought_chunk'].includes(update.sessionUpdate)) {
      if (update.content?.type !== 'text' || typeof update.content.text !== 'string') return;
      const kind = update.sessionUpdate === 'agent_thought_chunk' ? 'thinking' : 'text';
      if (!this.currentText || this.currentText.kind !== kind) {
        this.currentText = { id: `${this.messageId}:${++this.blockSequence}`, kind };
        this.registry.emit(this.run, 'block.start', { messageId: this.messageId, block: { ...this.currentText, text: '' } });
      }
      this.registry.emit(this.run, 'block.delta', { messageId: this.messageId, blockId: this.currentText.id, delta: update.content.text });
    } else if (['tool_call', 'tool_call_update'].includes(update.sessionUpdate) && typeof update.toolCallId === 'string') {
      this.currentText = undefined;
      const previous = this.tools.get(update.toolCallId);
      const block: ToolBlock = { id: previous?.id || `${this.messageId}:tool:${update.toolCallId}`, kind: 'tool', toolUseId: update.toolCallId, name: update.title || previous?.name || 'Agent 工具', input: update.rawInput && typeof update.rawInput === 'object' ? update.rawInput : previous?.input || {}, status: update.status === 'failed' ? 'error' : update.status === 'completed' ? 'complete' : previous?.status || 'running' };
      const content = Array.isArray(update.content) ? update.content : [];
      const diff = content.find((item: AcpObject) => item.type === 'diff');
      if (diff) { block.name = 'Edit'; block.input = { ...block.input, file_path: diff.path, old_string: diff.oldText || '', new_string: diff.newText || '' }; }
      const output = content.filter((item: AcpObject) => item.type === 'content' && item.content?.type === 'text').map((item: AcpObject) => item.content.text).join('\n');
      if (output || update.rawOutput !== undefined) block.output = output || JSON.stringify(update.rawOutput);
      if (previous?.output && block.output === undefined) block.output = previous.output;
      this.tools.set(update.toolCallId, block);
      if (!previous) this.registry.emit(this.run, 'block.start', { messageId: this.messageId, block });
      else {
        const current = this.run.messages.find(message => message.id === this.messageId)!;
        const blocks: DisplayBlock[] = current.blocks.map(item => item.id === block.id ? block : item);
        this.registry.emit(this.run, 'message.complete', { message: { ...current, blocks } });
      }
      if (block.status !== 'running') this.registry.emit(this.run, 'tool.result', { toolUseId: block.toolUseId, output: block.output || '', isError: block.status === 'error' });
    }
  }
}

export async function runAntigravity(run: ChatRun, text: string, attachments: StoredImageAttachment[], session: SessionRecord, settings: AgentSettings & PreparedProfile, store: AppStore, registry: RunRegistry): Promise<void> {
  const history = new AgentHistory(session.id);
  const projector = new AntigravityProjector(registry, run);
  let agent: Awaited<ReturnType<typeof openAntigravity>> | undefined;
  let replaying = false;
  let cliSessionId = session.cliSessionId;
  const daily = session.scope === 'daily';
  const catalogKey = commandCatalogKey(session.projectId!, settings.profile, 'antigravity', settings.env, settings.connection);
  const discovered = new Map<string, unknown>();
  let commandsChanged = () => {};
  let dailyToolError = '';
  try {
    history.append(run.messages);
    run.userMessagePersisted = true;
    const cwd = daily ? prepareDailyAntigravity(history.directory) : session.projectPath;
    agent = await openAntigravity(settings, history.directory, cwd, settings.permissionMode, run.abortController.signal, params => {
      registry.recordActivity(run);
      if (!daily && params.update?.sessionUpdate === 'available_commands_update' && typeof params.sessionId === 'string') {
        if (discovered.size < 4 || discovered.has(params.sessionId)) discovered.set(params.sessionId, params.update.availableCommands);
        if (params.sessionId === cliSessionId) {
          commandCatalog.update(catalogKey, params.update.availableCommands);
          commandsChanged();
        }
        return;
      }
      if (daily && !replaying && params.sessionId === cliSessionId && ['tool_call', 'tool_call_update'].includes(params.update?.sessionUpdate)) {
        dailyToolError = DAILY_TOOL_ERROR;
        void agent?.client.close();
        return;
      }
      if (!replaying && params.sessionId === cliSessionId) projector.project(params.update || {});
    }, async (method, params) => {
      registry.recordActivity(run);
      if (method !== 'session/request_permission' || params.sessionId !== cliSessionId || replaying) throw new Error('不支持的 Agent 客户端请求');
      if (daily) return { outcome: { outcome: 'cancelled' } };
      if (run.aborted) return { outcome: { outcome: 'cancelled' } };
      const tool = params.toolCall || {};
      const options: AcpObject[] = Array.isArray(params.options) ? params.options : [];
      if (!options.some(option => option.kind === 'allow_once')) return { outcome: { outcome: 'cancelled' } };
      const decision = await registry.requestPermission(run, String(tool.toolCallId || params.requestId || 'agy-permission'), `Antigravity · ${String(tool.title || '工具')}`, { ...(tool.rawInput || {}), description: String(tool.title || 'Antigravity 工具'), ...(tool.content ? { content: tool.content } : {}) });
      const option = options.find(option => option.kind === (decision.allow ? 'allow_once' : 'reject_once'));
      return { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } };
    }, daily);
    if (cliSessionId && agent.initialization.agentCapabilities?.loadSession !== true) throw new Error('当前 Antigravity 不支持原生续聊，未新建会话替代旧上下文');
    replaying = Boolean(cliSessionId);
    const response = await agent.client.call(cliSessionId ? 'session/load' : 'session/new', { ...(cliSessionId ? { sessionId: cliSessionId } : {}), cwd, mcpServers: [] });
    replaying = false;
    cliSessionId ||= response.sessionId;
    if (!cliSessionId || !/^[a-zA-Z0-9_-]{1,200}$/.test(cliSessionId)) throw new Error('Antigravity 未返回有效的原生会话 ID');
    store.bindEngine(session.id, 'antigravity', cliSessionId);
    await configureSession(agent.client, response, cliSessionId, settings.env.AGY_LLM_GATEWAY_MODELS!, settings.permissionMode);
    if (discovered.has(cliSessionId)) commandCatalog.update(catalogKey, discovered.get(cliSessionId));
    const commandName = slashCommandName(text);
    if (commandName) {
      if (!discovered.has(cliSessionId)) {
        await new Promise<void>(resolve => {
          const finish = () => { clearTimeout(timer); run.abortController.signal.removeEventListener('abort', finish); resolve(); };
          const timer = setTimeout(finish, 2000);
          commandsChanged = finish;
          run.abortController.signal.addEventListener('abort', finish, { once: true });
          if (run.abortController.signal.aborted) finish();
        });
      }
      assertCommandAvailable(commandName, normalizeCommands(discovered.get(cliSessionId)));
    }
    if (run.aborted) return;
    registry.emit(run, 'session.bound', { cliSessionId, model: settings.env.AGY_LLM_GATEWAY_MODELS });
    const prompt = [
      ...(text ? [{ type: 'text', text }] : []),
      ...attachments.map(attachment => ({ type: 'image', data: attachment.data.toString('base64'), mimeType: attachment.mimeType })),
    ];
    const result = await agent.client.call('session/prompt', { sessionId: cliSessionId, prompt }, 0);
    if (dailyToolError) throw new Error(dailyToolError);
    if (agent.bridgeError()) throw new Error(agent.bridgeError());
    if (!['end_turn', 'max_tokens', 'stop_sequence', 'cancelled'].includes(result.stopReason)) throw new Error('Antigravity 未正常完成任务，请检查网关或模型；未自动重试');
    if (result.stopReason === 'cancelled' && !run.aborted) throw new Error('Antigravity 取消了当前任务');
  } catch (error) { throw new Error(dailyToolError || agent?.bridgeError() || (error instanceof Error ? error.message : 'Antigravity 运行失败')); }
  finally { await agent?.close(); }
}
