import { query, type Options as SDKOptions, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { RunRegistry, type ChatRun, type PermissionDecision } from './run-registry.js';
import { StreamProjector } from './stream-projector.js';
import { AppStore } from './store.js';
import type { SessionRecord } from './store.js';
import { ENV_KEYS, type ConfigurationStore, type PreparedProfile } from './configuration.js';
import { checkAdminGateway, runAntigravity } from './antigravity.js';
import { agentDirectory, AgentHistory } from './agent-history.js';
import { findSessionTranscript } from './transcript.js';
import type { AgentSettings, ChatSendInput } from '../shared/types.js';
import { slashCommandName } from '../shared/prompt-input.js';
import { validatePromptReferences } from './project-files.js';
import { assertCommandAvailable, commandCatalog, commandCatalogKey } from './command-catalog.js';
import { CodexAgents } from './codex.js';
import { AttachmentStore, type StoredImageAttachment } from './attachments.js';

export class AgentRuntime {
  private readonly activeTasks = new Map<string, Promise<void>>();
  private readonly codex = new CodexAgents();

  constructor(
    private readonly store: AppStore,
    readonly runs: RunRegistry,
    private readonly configuration: ConfigurationStore,
    private readonly attachments = new AttachmentStore(),
  ) {}

  execute(input: ChatSendInput & { requestId?: string }): ChatRun {
    const text = input.text.trim();
    const attachments = this.attachments.resolve(input.sessionId, input.attachments);
    if (!text && !attachments.length) throw new Error('消息不能为空');
    if (text.length > 100_000) throw new Error('单条消息不能超过 100,000 个字符');
    const session = this.store.getSession(input.sessionId);
    if (!session) throw new Error('Session not found');
    validatePromptReferences(session.projectPath, text, session.scope === 'daily');
    if (session.scope === 'daily' && slashCommandName(text)) throw new Error('日常会话未开放工具和技能，请切换到项目会话');
    const source = session.engine === 'antigravity' && session.cliSessionId ? path.join(agentDirectory(session.id), 'native') : session.jsonlPath;
    if (source) {
      try { fs.statSync(source); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('无法访问原生会话记录，请检查目录权限；未新建会话');
        throw new Error(session.engine === 'antigravity' ? '原生上下文已缺失，已有聊天记录仍可查看，但无法续聊；请新建会话' : '会话正文已被清理，对应状态将在同步时移除；请新建会话');
      }
    }
    const { env: environment, ...settings } = this.configuration.resolve(session, input);
    if (settings.engine === 'antigravity') checkAdminGateway({ ...settings, env: environment });
    if (attachments.length && settings.engine === 'antigravity' && settings.connection !== 'genai') throw new Error('当前 Antigravity 兼容连接暂不支持图片输入，请选择 Gemini 原生直连');
    const run = this.runs.start(session.id, input.requestId);
    try {
      this.store.bindEngine(session.id, settings.engine);
      this.store.updateSession(session.id, { title: session.title === '新会话' ? (input.title || text).replace(/\s+/g, ' ').slice(0, 72) : undefined, lastProfile: settings.profile, ...(session.scope !== 'daily' && input.permissionMode !== undefined ? { lastPermissionMode: input.permissionMode } : {}) });
    } catch (error) {
      this.runs.finish(run, false, '无法保存会话信息');
      throw error;
    }
    this.attachments.bindMessage(attachments, run.runId);
    const blocks = [
      ...(text ? [{ id: `${run.runId}:0`, kind: 'text' as const, text }] : []),
      ...attachments.map((attachment, index) => ({ id: `${run.runId}:image:${index}`, kind: 'image' as const, attachmentId: attachment.id, mimeType: attachment.mimeType })),
    ];
    this.runs.emit(run, 'run.started', { profile: settings.profile, effort: settings.effort, requestId: input.requestId });
    this.runs.emit(run, 'message.user', {
      message: {
        id: run.runId,
        sessionId: session.id,
        role: 'user',
        createdAt: new Date().toISOString(),
        blocks,
      },
    });
    const task = Promise.resolve().then(() => this.runQuery(run, { ...input, ...settings }, text, session, environment, attachments)).finally(() => this.activeTasks.delete(session.id));
    this.activeTasks.set(session.id, task);
    return run;
  }

  async abort(sessionId: string, reason: 'user_stopped' | 'server_shutdown' = 'user_stopped'): Promise<boolean> {
    const run = this.runs.get(sessionId);
    if (!run?.isRunning) return false;
    if (!run.aborted) {
      run.aborted = true;
      run.endReason = reason;
      this.runs.cancelPending(run, reason === 'server_shutdown' ? '服务关闭，当前任务已停止' : '用户停止了当前任务');
      run.abortController.abort();
      run.query?.close?.();
    }
    await this.activeTasks.get(sessionId);
    return true;
  }

  respondPermission(sessionId: string, requestId: string, decision: PermissionDecision): boolean {
    return this.runs.respond(sessionId, requestId, decision);
  }

  async shutdown(): Promise<void> {
    await Promise.allSettled([...this.activeTasks.keys()].map(sessionId => this.abort(sessionId, 'server_shutdown')));
    await this.codex.shutdown();
  }

  async releaseSession(sessionId: string): Promise<void> { await this.codex.release(sessionId); }

  async forkCodexSession(source: SessionRecord, title: string): Promise<SessionRecord> {
    const settings = this.configuration.resolve(source);
    if (settings.engine !== 'codex') throw new Error('当前会话不是 Codex 会话，不能创建 Codex 分支');
    const forked = this.store.createSession(source.projectId, { title, lastProfile: source.lastProfile, lastPermissionMode: source.lastPermissionMode });
    try {
      new AgentHistory(source.id).copyTo(forked.id);
      this.attachments.copyTo(source.id, forked.id);
      const nativeId = await this.codex.fork(source, settings);
      this.store.bindEngine(forked.id, 'codex', nativeId);
      return this.store.getSession(forked.id)!;
    } catch (error) {
      new AgentHistory(forked.id).remove();
      this.attachments.removeSession(forked.id);
      this.store.deleteSession(forked.id);
      throw error;
    }
  }

  private async runQuery(run: ChatRun, input: ChatSendInput & AgentSettings & Omit<PreparedProfile, 'env'>, text: string, session: SessionRecord, environment: NodeJS.ProcessEnv, attachments: StoredImageAttachment[]): Promise<void> {
    let resultError = '';
    const idleTimer = setInterval(() => this.runs.warnIfIdle(run), 30_000);
    idleTimer.unref();
    try {
      if (run.aborted) return;
      if (input.engine === 'codex') {
        await this.codex.run(run, text, attachments, session, { ...input, env: environment }, this.store, this.runs);
        return;
      }
      if (input.engine === 'antigravity') {
        await runAntigravity(run, text, attachments, session, { ...input, env: environment }, this.store, this.runs);
        return;
      }
      const daily = session.scope === 'daily';
      if (daily) fs.mkdirSync(session.projectPath, { recursive: true, mode: 0o700 });
      const options: SDKOptions = {
        abortController: run.abortController,
        cwd: session.projectPath,
        env: environment,
        pathToClaudeCodeExecutable: config.cliPath,
        systemPrompt: daily ? '你是日常问答助手，帮助用户思考、学习和写作。当前没有文件、终端、网页或其他工具，不要声称已经访问或修改本地文件。' : { type: 'preset', preset: 'claude_code', append: '不要修改用户原有的 Claude Code 配置、认证文件或登录状态。模型连接由 Arvin 管理，不要通过修改 Claude Code 配置来切换模型。' },
        tools: daily ? [] : { type: 'preset', preset: 'claude_code' },
        settingSources: daily ? [] : ['user', 'project', 'local'],
        ...(daily ? { strictMcpConfig: true, mcpServers: {}, plugins: [], permissionMode: 'default' as const } : { permissionMode: input.permissionMode, allowDangerouslySkipPermissions: input.permissionMode === 'bypassPermissions' }),
        settings: { env: Object.fromEntries([...ENV_KEYS, 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'].map(key => [key, environment[key] || ''])), apiKeyHelper: '', ...(daily ? { disableAllHooks: true } : {}) },
        includePartialMessages: true,
        promptSuggestions: false,
        effort: input.effort === 'default' ? undefined : input.effort as SDKOptions['effort'],
        canUseTool: async (toolName, toolInput, context) => {
          if (run.aborted) return { behavior: 'deny', message: '用户停止了当前任务' };
          if (daily) return { behavior: 'deny', message: '日常会话未开放工具访问' };
          const decision = await this.runs.requestPermission(run, context.toolUseID, toolName, toolInput);
          if (decision.allow) return { behavior: 'allow', updatedInput: decision.updatedInput ?? toolInput };
          return { behavior: 'deny', message: decision.message || '用户拒绝了工具调用' };
        },
      };
      if (session.jsonlPath) options.resume = session.id;
      else options.sessionId = session.id;
      if (!daily && input.permissionMode === 'bypassPermissions') options.hooks = { PreToolUse: [{ matcher: 'AskUserQuestion', hooks: [async hook => {
        if (hook.hook_event_name !== 'PreToolUse' || hook.tool_name !== 'AskUserQuestion') return {};
        const decision = await this.runs.requestPermission(run, hook.tool_use_id, hook.tool_name, hook.tool_input as Record<string, unknown>);
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision.allow ? 'allow' : 'deny', permissionDecisionReason: decision.allow ? undefined : '用户取消回答', updatedInput: decision.allow ? decision.updatedInput ?? hook.tool_input as Record<string, unknown> : undefined } };
      }] }] };

      const commandName = slashCommandName(text);
      const catalogKey = commandCatalogKey(session.projectId!, input.profile, input.engine, environment);
      let releasePrompt = () => {};
      const promptReady = new Promise<void>(resolve => { releasePrompt = resolve; });
      let commandAllowed = !commandName;
      const prompt = (async function* (): AsyncGenerator<SDKUserMessage> {
        await promptReady;
        if (!commandAllowed) throw new Error('引擎命令尚未通过验证，未发送');
        yield {
          type: 'user',
          uuid: run.runId as SDKUserMessage['uuid'],
          origin: { kind: 'human' },
          message: { role: 'user' as const, content: attachments.length ? [
            ...(text ? [{ type: 'text' as const, text }] : []),
            ...attachments.map(attachment => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: attachment.mimeType as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif', data: attachment.data.toString('base64') } })),
          ] : text },
          parent_tool_use_id: null,
          timestamp: new Date().toISOString(),
        };
      })();

      const instance = query({ prompt, options });
      run.query = instance;
      try {
        const commands = !daily && instance.supportedCommands ? commandCatalog.update(catalogKey, await instance.supportedCommands()) : [];
        if (commandName) { assertCommandAvailable(commandName, commands); commandAllowed = true; }
      } finally { releasePrompt(); }
      const projector = new StreamProjector(this.runs, run);
      let boundSignature = '';
      let receivedResult = false;
      for await (const message of instance) {
        if (run.aborted) break;
        this.runs.recordActivity(run);
        const raw = message as SDKMessage & { session_id?: string; model?: string };
        if (!daily && raw.type === 'system' && raw.subtype === 'commands_changed') commandCatalog.update(catalogKey, raw.commands);
        const signature = raw.session_id ? `${raw.session_id}:${raw.model || ''}` : '';
        if (raw.session_id && signature !== boundSignature) {
          boundSignature = signature;
          this.runs.emit(run, 'session.bound', { cliSessionId: raw.session_id, model: raw.model });
        }
        if (raw.type === 'result') {
          receivedResult = true;
          if (raw.is_error || raw.subtype !== 'success') {
            const details = 'errors' in raw && Array.isArray(raw.errors) ? raw.errors.join('\n').trim() : '';
            resultError ||= details || `Claude 执行失败：${raw.subtype}`;
          }
        }
        if (commandName && raw.type === 'result' && !raw.is_error && 'result' in raw && raw.result && !run.messages.some(message => message.role === 'assistant' && message.blocks.some(block => block.kind === 'text' && block.text))) {
          projector.project({ type: 'system', subtype: 'local_command_output', uuid: `${run.runId}:command-result`, session_id: session.id, content: raw.result } as SDKMessage);
        }
        projector.project(message);
      }
      if (!run.aborted && !receivedResult) {
        run.endReason = 'agent_exited';
        throw new Error('Claude CLI 连接已结束，但未收到最终执行结果；本轮未确认完成，未自动重试');
      }
    } catch (error) {
      resultError ||= error instanceof Error ? error.message : String(error);
      if (!run.aborted) console.error(`[${input.engine} runtime]`, resultError);
    } finally {
      clearInterval(idleTimer);
      try {
        run.query?.close?.();
        if (input.engine === 'claude') await this.persistTranscriptLocation(input.sessionId);
      } catch (error) {
        resultError ||= error instanceof Error ? error.message : String(error);
      }
      run.query = null;
      if (input.engine === 'antigravity' || input.engine === 'codex') {
        try { new AgentHistory(session.id).append(run.messages.filter(message => message.role !== 'user' || !run.userMessagePersisted).map(message => ({ ...message, blocks: message.blocks.map(block => block.kind === 'tool' && block.status === 'running' ? { ...block, status: run.aborted ? 'stopped' : resultError ? 'error' : 'complete' } : block) }))); }
        catch { resultError = '无法保存 Agent 聊天记录，请检查数据目录权限和磁盘空间'; }
      }
      this.runs.finish(run, run.aborted || !resultError, run.aborted ? undefined : resultError || undefined);
      console.info('[agent run finished]', JSON.stringify({ endedAt: new Date().toISOString(), sessionId: run.sessionId, runId: run.runId, engine: input.engine, endReason: run.endReason, success: run.success }));
    }
  }

  private async persistTranscriptLocation(sessionId: string): Promise<void> {
    const transcript = await findSessionTranscript(sessionId);
    if (transcript) this.store.setTranscriptPath(sessionId, transcript);
  }
}
