import { query, type Options as SDKOptions, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import fs from 'node:fs';
import { config } from './config.js';
import { RunRegistry, type ChatRun, type PermissionDecision } from './run-registry.js';
import { StreamProjector } from './stream-projector.js';
import { AppStore } from './store.js';
import type { SessionRecord } from './store.js';
import { ENV_KEYS, type ConfigurationStore } from './configuration.js';
import { findSessionTranscript } from './transcript.js';
import type { AgentSettings, ChatSendInput } from '../shared/types.js';

export class ClaudeRuntime {
  private readonly activeTasks = new Map<string, Promise<void>>();

  constructor(
    private readonly store: AppStore,
    readonly runs: RunRegistry,
    private readonly configuration: ConfigurationStore,
  ) {}

  execute(input: ChatSendInput & { requestId?: string }): ChatRun {
    const text = input.text.trim();
    if (!text) throw new Error('消息不能为空');
    if (text.length > 100_000) throw new Error('单条消息不能超过 100,000 个字符');
    const session = this.store.getSession(input.sessionId);
    if (!session) throw new Error('Session not found');
    const { env: environment, ...settings } = this.configuration.resolve(session, input);
    const run = this.runs.start(session.id, input.requestId);
    try {
      this.store.updateSession(session.id, { title: session.title === '新会话' ? (input.title || text).replace(/\s+/g, ' ').slice(0, 72) : undefined });
    } catch (error) {
      this.runs.finish(run, false, '无法保存会话信息');
      throw error;
    }
    this.runs.emit(run, 'run.started', { profile: settings.profile, effort: settings.effort, requestId: input.requestId });
    this.runs.emit(run, 'message.user', {
      message: {
        id: run.runId,
        sessionId: session.id,
        role: 'user',
        createdAt: new Date().toISOString(),
        blocks: [{ id: `${run.runId}:0`, kind: 'text', text }],
      },
    });
    const task = Promise.resolve().then(() => this.runQuery(run, { ...input, ...settings }, text, session, environment)).finally(() => this.activeTasks.delete(session.id));
    this.activeTasks.set(session.id, task);
    return run;
  }

  async abort(sessionId: string): Promise<boolean> {
    const run = this.runs.get(sessionId);
    if (!run?.isRunning) return false;
    run.aborted = true;
    this.runs.cancelPending(run, '用户停止了当前任务');
    run.abortController.abort();
    run.query?.close?.();
    await this.activeTasks.get(sessionId);
    return true;
  }

  respondPermission(sessionId: string, requestId: string, decision: PermissionDecision): boolean {
    return this.runs.respond(sessionId, requestId, decision);
  }

  async shutdown(): Promise<void> {
    await Promise.allSettled([...this.activeTasks.keys()].map(sessionId => this.abort(sessionId)));
  }

  private async runQuery(run: ChatRun, input: ChatSendInput & AgentSettings, text: string, session: SessionRecord, environment: NodeJS.ProcessEnv): Promise<void> {
    let resultError = '';
    try {
      if (run.aborted) return;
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

      const prompt = (async function* (): AsyncGenerator<SDKUserMessage> {
        yield {
          type: 'user',
          uuid: run.runId as SDKUserMessage['uuid'],
          message: { role: 'user' as const, content: text },
          parent_tool_use_id: null,
          timestamp: new Date().toISOString(),
        };
      })();

      const instance = query({ prompt, options });
      run.query = instance;
      const projector = new StreamProjector(this.runs, run);
      let boundSignature = '';
      for await (const message of instance) {
        if (run.aborted) break;
        const raw = message as SDKMessage & { session_id?: string; model?: string };
        const signature = raw.session_id ? `${raw.session_id}:${raw.model || ''}` : '';
        if (raw.session_id && signature !== boundSignature) {
          boundSignature = signature;
          this.runs.emit(run, 'session.bound', { cliSessionId: raw.session_id, model: raw.model });
        }
        if (raw.type === 'result' && raw.is_error) {
          resultError = 'errors' in raw && Array.isArray(raw.errors) ? raw.errors.join('\n') : `Claude 执行失败：${raw.subtype}`;
        }
        projector.project(message);
      }
    } catch (error) {
      resultError = error instanceof Error ? error.message : String(error);
      if (!run.aborted) console.error('[claude runtime]', resultError);
    } finally {
      try {
        run.query?.close?.();
        await this.persistTranscriptLocation(input.sessionId);
      } catch (error) {
        resultError ||= error instanceof Error ? error.message : String(error);
      }
      run.query = null;
      this.runs.finish(run, run.aborted || !resultError, run.aborted ? undefined : resultError || undefined);
    }
  }

  private async persistTranscriptLocation(sessionId: string): Promise<void> {
    const transcript = await findSessionTranscript(sessionId);
    if (transcript) this.store.setTranscriptPath(sessionId, transcript);
  }
}
