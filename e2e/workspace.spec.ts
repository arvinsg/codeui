import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import type { ClientCommand, ModelProfile, DisplayMessage, RunEvent, RunSnapshot, ServerFrame, SessionSummary, SettingsView } from '../shared/types';
import { applyMessageEvent } from '../shared/message-state';
import { readFile } from 'node:fs/promises';

async function workspace(page: Page, options: { url?: string; rejectSend?: boolean; activeRun?: boolean; disconnectOnSend?: boolean; rejectPreferences?: boolean; manySessions?: boolean; manyTurns?: boolean; turnCount?: number; paged?: boolean; omitAck?: boolean; omitEvents?: boolean; unknownSend?: boolean } = {}) {
  const projects = [{ id: 'alpha', name: 'arvinui', path: '/workspace/arvinui', pinned: false }, { id: 'beta', name: 'design-system', path: '/workspace/design-system', pinned: false }];
  const session = (id: string, projectId: string | null, title: string): SessionSummary => ({ id, projectId, scope: projectId ? 'project' : 'daily', title, pinned: false, profile: '默认模型', effort: 'default', permissionMode: 'default', createdAt: '2026-11-28T07:00:00Z', updatedAt: '2026-11-28T07:00:00Z', projectName: projects.find(project => project.id === projectId)?.name || '日常会话', hasTranscript: id === 'review' });
  const profiles: ModelProfile[] = [{ name: '默认模型', environment: [] }, { name: 'gateway-model', environment: [] }];
  const defaults: Record<string, SettingsView> = { global: { profile: '默认模型', effort: 'default', permissionMode: 'default' } };
  const settings = (key: string): SettingsView => {
    const value = { ...(defaults[key] || defaults.global), ...(key === 'daily' ? { permissionMode: 'default' as const } : {}) };
    if (!profiles.some(profile => profile.name === value.profile)) value.profile = defaults.global.profile;
    return value;
  };
  const summary = (item: SessionSummary): SessionSummary => ({ ...item, projectName: projects.find(project => project.id === item.projectId)?.name || '日常会话', ...settings(item.projectId || 'daily'), defaultPermissionMode: settings(item.projectId || 'daily').permissionMode, ...(item.projectId && item.lastPermissionMode ? { permissionMode: item.lastPermissionMode } : {}), ...(profiles.some(profile => profile.name === item.lastProfile) ? { profile: item.lastProfile! } : {}), ...(profiles.length ? {} : { configurationError: '请先在左下角设置中添加并选择模型' }) });
  const sessions = [session('new', 'alpha', '新会话'), session('review', 'alpha', '梳理会话与流式消息流程'), session('other', 'beta', '组件库的可访问性检查')];
  if (options.manySessions) sessions.push(...Array.from({ length: 10 }, (_, index) => ({ ...session(`older-${index + 1}`, 'alpha', `历史任务 ${index + 1}`), updatedAt: `2026-11-${String(20 - index).padStart(2, '0')}T07:00:00Z` })));
  const archived = new Set<string>();
  const visibleProjects = () => projects.filter(project => !archived.has(project.id)).sort((first, second) => Number(second.pinned) - Number(first.pinned));
  const visibleSessions = () => sessions.filter(item => !item.projectId || !archived.has(item.projectId)).map(summary).sort((first, second) => Number(second.pinned) - Number(first.pinned) || second.updatedAt.localeCompare(first.updatedAt));
  const messages: DisplayMessage[] = [
    { id: 'prompt', sessionId: 'review', role: 'user', createdAt: '', blocks: [{ id: 'prompt:0', kind: 'text', text: '检查会话恢复与工具调用，优先修复影响体验的问题。' }] },
    { id: 'answer', sessionId: 'review', role: 'assistant', createdAt: '', blocks: [
      { id: 'answer:0', kind: 'text', text: '我先检查了会话的完整生命周期，定位到两处可以复现的问题。' },
      { id: 'answer:1', kind: 'tool', toolUseId: 'tool', name: 'Bash', input: { command: 'npm test' }, output: '43 tests passed', status: 'complete' },
      { id: 'answer:2', kind: 'tool', toolUseId: 'edit', name: 'Edit', input: { file_path: '/workspace/arvinui/src/sessionReducer.ts', old_string: 'return current;', new_string: 'return restored;' }, output: 'Updated', status: 'complete' },
      { id: 'answer:3', kind: 'text', text: '### 已完成\n\n- 恢复运行中的消息与待确认权限。\n- 避免工具完成事件生成重复卡片。\n\n```ts\nconst snapshot = runs.snapshot(sessionId);\n```\n\n所有回归测试通过，可以继续验证界面交互。' },
    ] },
  ];
  if (options.manyTurns) {
    messages.length = 0;
    for (let turn = 1; turn <= (options.turnCount || 10); turn += 1) messages.push(
      { id: `prompt-${turn}`, sessionId: 'review', role: 'user', createdAt: '', blocks: [{ id: `prompt-${turn}:0`, kind: 'text', text: `第 ${turn} 个任务：检查项目的会话管理、权限与流式回复。` }] },
      { id: `answer-${turn}`, sessionId: 'review', role: 'assistant', createdAt: '', blocks: [{ id: `answer-${turn}:0`, kind: 'text', text: `### 第 ${turn} 轮检查结果\n\n` + Array.from({ length: 4 }, () => '项目保留了原来的 CLI 环境配置。本轮检查覆盖了会话恢复与工具输出，并为相关流程添加回归验证。接下来会继续检查交互细节，让长时间工作的上下文更容易查找。').join('\n\n') }] },
    );
  }
  const runs = new Map<string, RunSnapshot>();
  if (options.activeRun) runs.set('new', { runId: 'active', isRunning: true, lastSeq: 6000, messages: [{ id: 'live', sessionId: 'new', role: 'assistant', createdAt: '', blocks: [{ id: 'live:0', kind: 'text', text: '断线前的分析已经恢复。' }] }], permissions: [{ requestId: 'permission-1', sessionId: 'new', toolUseId: 'tool', toolName: 'AskUserQuestion', input: { questions: [{ question: '接下来怎么做？', header: '下一步', options: [{ label: '检查代码', description: '只读分析' }, { label: '运行测试' }] }] } }] });
  const commands: ClientCommand[] = [];
  const createdProjects: string[] = [];
  let socket: WebSocketRoute;
  let connectionCount = 0;
  let historyRequests = 0;
  const send = (frame: ServerFrame) => socket.send(JSON.stringify(frame));
  await page.route('**/api/**', async route => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    let body: unknown = {};
    if (pathname === '/api/auth/status') body = { enabled: false, authenticated: true, expiresAt: null, instance: { name: 'dev', kind: 'server' } };
    else if (pathname === '/api/storage') body = { configurationPath: '/home/test/.arvinui/config.json', statePath: '/home/test/.arvinui/state.json', transcriptDirectory: '/home/test/.claude/projects', agentDirectory: '/home/test/.arvinui/agents', dailyDirectory: '/home/test/.arvinui/daily' };
    else if (pathname === '/api/profiles') {
      if (request.method() === 'POST') {
        const input = request.postDataJSON();
        const index = profiles.findIndex(item => item.name === input.previousName);
        const old = profiles[index];
        const environment = (old?.environment || []).filter(field => !input.removeKeys?.includes(field.key) && !(field.key in input.env));
        const profile: ModelProfile = { name: input.name, ...(input.engine ? { engine: input.engine, ...(input.connection ? { connection: input.connection } : {}) } : {}), environment: [...environment, ...Object.entries(input.env).map(([key, value]) => ({ key, ...(['AGY_LLM_GATEWAY_MODELS', 'CODEX_MODEL'].includes(key) ? { value: String(value) } : {}), secret: !['AGY_LLM_GATEWAY_MODELS', 'CODEX_MODEL'].includes(key), unset: value === null }))] };
        if (index >= 0) profiles.splice(index, 1, profile); else profiles.push(profile);
        for (const item of Object.values(defaults)) if (item.profile === input.previousName) item.profile = input.name;
        body = { profile };
      } else body = { profiles, defaultProfile: defaults.global.profile };
    } else if (pathname.startsWith('/api/profiles/') && request.method() === 'DELETE') {
      const name = decodeURIComponent(pathname.slice('/api/profiles/'.length));
      const replacement = request.postDataJSON()?.replacement;
      if (name === defaults.global.profile && profiles.length > 1 && !replacement) { await route.fulfill({ status: 400, json: { error: '请选择替代默认模型' } }); return; }
      profiles.splice(profiles.findIndex(profile => profile.name === name), 1);
      for (const settings of Object.values(defaults)) if (settings.profile === name) settings.profile = replacement || (profiles.some(profile => profile.name === defaults.global.profile) ? defaults.global.profile : '');
      body = { ok: true };
    } else if (pathname.startsWith('/api/settings/')) {
      const key = pathname.split('/')[3];
      if (request.method() === 'PATCH') defaults[key] = { ...settings(key), ...request.postDataJSON() };
      body = { settings: settings(key) };
    } else if (pathname === '/api/daily/sessions') {
      const created = { ...session(`daily-${sessions.length}`, null, '新会话'), isEmpty: true };
      sessions.unshift(created); body = { session: summary(created) };
    } else if (pathname === '/api/projects' && request.method() === 'POST') {
      const project = projects.find(item => item.path === request.postDataJSON().path)!;
      archived.delete(project.id);
      body = { project };
    }
    else if (pathname === '/api/projects' || pathname === '/api/projects/refresh') body = { projects: visibleProjects() };
    else if (pathname === '/api/sessions') body = { sessions: visibleSessions() };
    else if (pathname === '/api/prompt-history') body = { history: [] };
    else if (pathname.endsWith('/commands')) body = { discovered: true, commands: [{ name: 'review', description: '检查项目代码', argumentHint: '<path>' }, { name: 'explain', description: '解释实现', argumentHint: '<path>' }] };
    else if (pathname.endsWith('/files')) {
      const query = new URL(request.url()).searchParams.get('q') || '';
      body = { entries: [{ path: 'src/components/', kind: 'directory' }, { path: 'src/components/Composer.tsx', kind: 'file' }, { path: 'docs/中文 空格.md', kind: 'file' }].filter(entry => entry.path.toLowerCase().includes(query.toLowerCase())), truncated: false };
    }
    else if (pathname === '/api/runs') body = { runs: [...runs.entries()].filter(([, run]) => run.isRunning).map(([sessionId, run]) => ({ sessionId, runId: run.runId, lastSeq: run.lastSeq, isRunning: true })) };
    else if (pathname.endsWith('/run')) { const id = pathname.split('/')[3]; const item = sessions.find(item => item.id === id); body = { session: item ? summary(item) : undefined, run: runs.get(id) || null }; }
    else if (pathname.endsWith('/messages')) {
      historyRequests += 1;
      const id = pathname.split('/')[3];
      const older = new URL(request.url()).searchParams.has('before');
      const pageMessages = id !== 'review' ? [] : !options.paged ? messages : older ? messages.slice(0, 4) : messages.slice(4);
      body = { messages: pageMessages, run: runs.get(id) || null, total: id === 'review' ? messages.length : 0, hasMore: id === 'review' && options.paged && !older, offset: older ? messages.length : pageMessages.length };
    } else if (request.method() === 'POST' && pathname.startsWith('/api/projects/') && pathname.endsWith('/sessions')) {
      const projectId = pathname.split('/')[3];
      const created = { ...session(`created-${sessions.length}`, projectId, '新会话'), isEmpty: true };
      sessions.unshift(created);
      createdProjects.push(projectId);
      body = { session: summary(created) };
    } else if (request.method() === 'PATCH' && pathname.startsWith('/api/projects/')) {
      const target = projects.find(item => item.id === pathname.split('/')[3])!;
      Object.assign(target, request.postDataJSON());
      body = { project: target, projects: visibleProjects() };
    } else if (request.method() === 'DELETE' && pathname.startsWith('/api/projects/')) {
      archived.add(pathname.split('/')[3]);
      body = { ok: true };
    } else if (request.method() === 'POST' && pathname.endsWith('/fork')) {
      const target = sessions.find(item => item.id === pathname.split('/')[3])!;
      const forked = { ...target, id: 'forked', title: `${target.title} · 分支`, pinned: false };
      sessions.push(forked);
      body = { session: forked };
    } else if (request.method() === 'DELETE' && pathname.startsWith('/api/sessions/')) {
      sessions.splice(sessions.findIndex(item => item.id === pathname.split('/')[3]), 1);
      body = { ok: true };
    } else if (request.method() === 'PATCH') {
      if (options.rejectPreferences) { await route.fulfill({ status: 503, json: { error: '保存偏好暂时失败' } }); return; }
      const target = sessions.find(item => item.id === pathname.split('/')[3])!;
      const { confirmFullAccess: _confirmFullAccess, ...input } = request.postDataJSON();
      Object.assign(target, input);
      if (input.lastPermissionMode === null) delete target.lastPermissionMode;
      if (input.title || input.pinned) target.isEmpty = false;
      body = { session: summary(target) };
    }
    await route.fulfill({ json: body });
  });
  await page.routeWebSocket('**/ws', connection => {
    socket = connection;
    connectionCount += 1;
    connection.onMessage(raw => {
      const command = JSON.parse(String(raw)) as ClientCommand;
      commands.push(command);
      if (command.type === 'chat.subscribe') send({ type: 'subscription.current', sessionId: command.sessionId, run: runs.get(command.sessionId) || null });
      if (command.type === 'chat.send') {
        if (options.disconnectOnSend) { socket.close(); return; }
        if (options.rejectSend) { send({ type: 'error', requestId: command.requestId, message: '模型不可用，请检查配置' }); return; }
        if (options.unknownSend) return;
        const target = sessions.find(item => item.id === command.sessionId)!;
        Object.assign(target, { title: command.title || target.title, isEmpty: false, lastProfile: command.profile || summary(target).profile });
        if (command.permissionMode === null) delete target.lastPermissionMode;
        else if (target.projectId && command.permissionMode !== undefined) target.lastPermissionMode = command.permissionMode;
        const runId = `run-${command.requestId}`;
        const user: DisplayMessage = { id: runId, sessionId: target.id, role: 'user', createdAt: '', blocks: [{ id: `${runId}:0`, kind: 'text', text: command.text }] };
        runs.set(target.id, { runId, requestId: command.requestId, isRunning: true, lastSeq: 2, messages: [user], permissions: [] });
        setTimeout(() => {
          if (!options.omitEvents) {
            send({ type: 'event', event: { sessionId: target.id, runId, seq: 1, type: 'run.started', payload: { profile: command.profile || summary(target).profile, effort: command.effort || summary(target).effort, requestId: command.requestId } } });
            send({ type: 'event', event: { sessionId: target.id, runId, seq: 2, type: 'message.user', payload: { message: user } } });
          }
          if (!options.omitAck) send({ type: 'chat.accepted', requestId: command.requestId, session: summary(target) });
        }, 120);
      }
      if (command.type === 'permission.respond') {
        const run = runs.get(command.sessionId)!;
        run.permissions = [];
        run.lastSeq += 1;
        send({ type: 'event', event: { sessionId: command.sessionId, runId: run.runId, seq: run.lastSeq, type: 'permission.resolved', payload: { requestId: command.requestId, allow: command.allow } } });
      }
      if (command.type === 'chat.abort') {
        const run = runs.get(command.sessionId)!;
        run.isRunning = false;
        run.stopped = true;
        run.success = false;
        run.idleWarning = false;
        run.endReason = 'user_stopped';
        run.lastSeq += 1;
        send({ type: 'event', event: { sessionId: command.sessionId, runId: run.runId, seq: run.lastSeq, type: 'run.finished', payload: { success: false, stopped: true, endReason: 'user_stopped' } } });
      }
    });
  });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(options.url || '/');
  await expect.poll(() => connectionCount).toBeGreaterThan(0);
  await expect(page.locator('.connection-banner')).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: '消息输入' })).toBeEnabled();
  return { commands, createdProjects, errors, send, runs, sessions, profiles, defaults, projects, get connectionCount() { return connectionCount; }, get historyRequests() { return historyRequests; }, emit: (event: RunEvent) => send({ type: 'event', event }) };
}

async function openProjectSettings(page: Page) {
  await page.getByRole('button', { name: '工作台设置' }).click();
  await page.getByRole('tab', { name: '项目设置', exact: true }).click();
}

async function startReviewTurn(page: Page, fixture: Awaited<ReturnType<typeof workspace>>) {
  const input = page.getByRole('combobox', { name: '消息输入' });
  await input.fill('继续检查阅读和执行体验');
  await input.press('Enter');
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  const run = fixture.runs.get('review')!;
  return (type: RunEvent['type'], payload: RunEvent['payload']) => {
    const event = { type, payload, sessionId: 'review', runId: run.runId, seq: ++run.lastSeq } as RunEvent;
    run.messages = applyMessageEvent(run.messages || [], event);
    if (event.type === 'run.idle') run.idleWarning = event.payload.idle;
    if (event.type === 'run.finished') { run.isRunning = false; run.stopped = event.payload.stopped; run.error = event.payload.error; run.success = event.payload.success; run.endReason = event.payload.endReason; run.idleWarning = false; }
    fixture.emit(event);
  };
}

test('quiet-task warnings preserve running work, survive reload and allow manual stopping', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  const emit = await startReviewTurn(page, fixture);
  emit('run.idle', { idle: true });
  await expect(page.locator('.run-warning')).toContainText('平台未自动停止');
  await expect(page.getByRole('button', { name: '停止任务' })).toBeEnabled();
  await expect(page.locator('.run-error')).toHaveCount(0);
  await expect(page.locator('.user-bubble').filter({ hasText: '较长时间未收到' })).toHaveCount(0);
  expect(fixture.commands.filter(command => command.type === 'chat.abort')).toHaveLength(0);
  const sends = fixture.commands.filter(command => command.type === 'chat.send').length;
  await page.screenshot({ path: testInfo.outputPath('quiet-task-desktop.png'), fullPage: true });
  await page.reload();
  await expect(page.locator('.run-warning')).toContainText('任务可能仍在运行');
  await expect(page.getByRole('button', { name: '停止任务' })).toBeEnabled();
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(sends);
  emit('run.idle', { idle: false });
  await expect(page.locator('.run-warning')).toHaveCount(0);
  emit('run.idle', { idle: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('.run-warning')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('quiet-task-mobile.png'), fullPage: true });
  await page.getByRole('button', { name: '停止任务' }).click();
  await expect(page.locator('.run-warning')).toHaveCount(0);
  await expect(page.locator('.run-outcome')).toContainText('已停止');
  expect(fixture.commands.filter(command => command.type === 'chat.abort')).toHaveLength(1);
  await page.reload();
  await expect(page.locator('.run-outcome')).toContainText('已停止');
  await expect(page.locator('.run-error')).toHaveCount(0);
});

test('a server shutdown is shown as a stopped run rather than a successful completion', async ({ page }) => {
  const fixture = await workspace(page);
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  const emit = await startReviewTurn(page, fixture);
  emit('run.idle', { idle: true });
  emit('run.finished', { success: false, stopped: true, endReason: 'server_shutdown' });
  await expect(page.locator('.run-warning')).toHaveCount(0);
  await expect(page.locator('.run-outcome')).toContainText('服务关闭，本轮已停止');
  await page.reload();
  await expect(page.locator('.run-outcome')).toContainText('服务关闭，本轮已停止');
  expect(fixture.commands.filter(command => command.type === 'chat.abort')).toHaveLength(0);
});

test('conversation streaming preserves code and table DOM, scroll and copy feedback', async ({ page }) => {
  const fixture = await workspace(page);
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  await expect(page).toHaveTitle('[dev] 梳理会话与流式消息流程');
  const emit = await startReviewTurn(page, fixture);
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => undefined } }));
  const code = Array.from({ length: 50 }, (_, index) => `const value${index} = "${'readable source '.repeat(14)}";`).join('\n');
  const columns = Array.from({ length: 12 }, (_, index) => `column${index}`);
  const content = `\`\`\`ts\n${code}\n\`\`\`\n\n|${columns.join('|')}|\n|${columns.map(() => '---').join('|')}|\n|${columns.join('|')}|\n\n继续回复`;
  emit('message.start', { message: { id: 'streaming', sessionId: 'review', role: 'assistant', createdAt: '', blocks: [{ id: 'streaming:text', kind: 'text', text: content }] } });
  const answer = page.locator('[data-message-id="streaming"]');
  const pre = answer.locator('pre');
  await expect(pre).toContainText('value49');
  await answer.getByRole('button', { name: '复制代码' }).click();
  const codeNode = await pre.elementHandle();
  const tableNode = await answer.locator('.table-scroll').elementHandle();
  await codeNode!.evaluate(element => { element.scrollTop = 140; element.scrollLeft = 110; });
  await tableNode!.evaluate(element => { element.scrollLeft = 90; });
  emit('block.delta', { messageId: 'streaming', blockId: 'streaming:text', delta: '，不重建已有代码。' });
  await expect(answer).toContainText('不重建已有代码');
  expect(await codeNode!.evaluate(element => ({ connected: element.isConnected, top: element.scrollTop, left: element.scrollLeft }))).toEqual({ connected: true, top: 140, left: 110 });
  expect(await tableNode!.evaluate(element => ({ connected: element.isConnected, left: element.scrollLeft }))).toEqual({ connected: true, left: 90 });
  await expect(answer.getByRole('button', { name: '已复制' })).toBeVisible();
  emit('run.finished', { success: true });
  await expect(pre.locator('.hljs-keyword').first()).toBeAttached();
  expect(await codeNode!.evaluate(element => ({ connected: element.isConnected, top: element.scrollTop, left: element.scrollLeft }))).toEqual({ connected: true, top: 140, left: 110 });
  await answer.getByLabel('代码显示选项').click();
  await answer.getByRole('button', { name: '自动换行' }).click();
  await expect(answer.locator('.code-block')).toHaveClass(/code-wrapped/);
  await answer.getByRole('button', { name: '完整展开' }).click();
  await expect(answer.locator('.code-block')).toHaveClass(/code-expanded/);
  expect(fixture.errors).toEqual([]);
});

test('conversation scrolling follows resizing and sending but protects history reading', async ({ page }) => {
  const fixture = await workspace(page, { manyTurns: true, turnCount: 12 });
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  const scroll = page.locator('.chat-scroll');
  const gap = () => scroll.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop);
  await expect.poll(gap).toBeLessThan(2);
  const input = page.getByRole('combobox', { name: '消息输入' });
  await input.fill(Array.from({ length: 12 }, (_, index) => `第 ${index + 1} 行草稿`).join('\n'));
  await expect.poll(gap).toBeLessThan(2);
  await scroll.evaluate(element => { element.scrollTop = 500; });
  await expect(page.getByRole('button', { name: '回到最新', exact: true })).toBeVisible();
  const emit = await startReviewTurn(page, fixture);
  await expect.poll(gap).toBeLessThan(2);
  await expect(page.getByRole('button', { name: '复制回复', exact: true })).toHaveCount(12);
  emit('message.start', { message: { id: 'fresh', sessionId: 'review', role: 'assistant', createdAt: '', blocks: [{ id: 'fresh:text', kind: 'text', text: '最新回复' }] } });
  await expect(page.locator('[data-message-id="fresh"]')).toBeVisible();
  await scroll.evaluate(element => { element.scrollTop = 500; });
  await expect(page.getByRole('button', { name: '回到最新', exact: true })).toBeVisible();
  emit('block.delta', { messageId: 'fresh', blockId: 'fresh:text', delta: '\n\n' + '持续输出，不打断阅读。'.repeat(100) });
  await expect(page.getByRole('button', { name: '回到最新', exact: true })).toContainText('有新内容');
  expect(await scroll.evaluate(element => element.scrollTop)).toBe(500);
  await input.fill('在读历史时\n继续写草稿\n不移动阅读位置');
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(500);
  const firstTurn = page.getByRole('navigation', { name: '对话定位' }).getByRole('button', { name: /^第 1 条提问/ });
  await firstTurn.click();
  await expect(firstTurn).toHaveAttribute('aria-current', 'location');
  const position = await scroll.evaluate(element => element.scrollTop);
  emit('block.delta', { messageId: 'fresh', blockId: 'fresh:text', delta: '\n\n定位期间继续更新。' });
  await expect(page.locator('[data-message-id="fresh"]')).toContainText('定位期间继续更新');
  expect(await scroll.evaluate(element => element.scrollTop)).toBe(position);
  await expect(firstTurn).toHaveAttribute('aria-current', 'location');
  await page.getByRole('button', { name: '回到最新', exact: true }).click();
  await expect.poll(gap).toBeLessThan(2);
  await page.getByRole('button', { name: '停止任务' }).click();
  await expect(page.getByRole('status').filter({ hasText: '已停止' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(fixture.errors).toEqual([]);
});

test('conversation late image sizing follows the bottom without moving a history reader', async ({ page }) => {
  const fixture = await workspace(page, { manyTurns: true });
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  const emit = await startReviewTurn(page, fixture);
  const releases: Array<() => void> = [];
  await page.route('**/reading-image-*.svg', async route => {
    await new Promise<void>(resolve => releases.push(resolve));
    await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="#94a3b8"/></svg>' });
  });
  const scroll = page.locator('.chat-scroll');
  emit('message.start', { message: { id: 'images', sessionId: 'review', role: 'assistant', createdAt: '', blocks: [{ id: 'images:text', kind: 'text', text: '![第一张图片](/reading-image-1.svg)' }] } });
  await expect.poll(() => releases.length).toBe(1);
  releases[0]();
  await expect.poll(() => page.getByAltText('第一张图片').evaluate((element: HTMLImageElement) => element.naturalHeight)).toBe(480);
  await expect.poll(() => scroll.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2);
  emit('block.delta', { messageId: 'images', blockId: 'images:text', delta: '\n\n![第二张图片](/reading-image-2.svg)' });
  await expect.poll(() => releases.length).toBe(2);
  await scroll.evaluate(element => { element.scrollTop = 650; });
  await expect(page.getByRole('button', { name: '回到最新', exact: true })).toBeVisible();
  releases[1]();
  await expect.poll(() => page.getByAltText('第二张图片').evaluate((element: HTMLImageElement) => element.naturalHeight)).toBe(480);
  expect(await scroll.evaluate(element => element.scrollTop)).toBe(650);
  expect(fixture.errors).toEqual([]);
});

test('conversation tool inspection survives growth past the compact step limit', async ({ page }) => {
  const fixture = await workspace(page);
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  const emit = await startReviewTurn(page, fixture);
  const tools = Array.from({ length: 5 }, (_, index) => ({ id: `growing-${index}`, toolUseId: `growing-${index}`, kind: 'tool' as const, name: 'Bash', input: { command: `command-${index}` }, status: 'complete' as const, output: `result-${index}` }));
  emit('message.start', { message: { id: 'growing', sessionId: 'review', role: 'assistant', createdAt: '', blocks: tools } });
  const turn = page.locator('.conversation-turn').last();
  await turn.getByRole('button', { name: /command-0/ }).click();
  await expect(turn.getByText('result-0', { exact: true })).toBeVisible();
  emit('block.start', { messageId: 'growing', block: { ...tools[0], id: 'growing-5', toolUseId: 'growing-5', status: 'running', input: { command: 'command-5' }, output: undefined } });
  await expect(turn.locator('.tool-card')).toHaveCount(6);
  await expect(turn.getByText('result-0', { exact: true })).toBeVisible();
  emit('run.finished', { success: true });
  await expect(turn.getByText('result-0', { exact: true })).toBeVisible();
  expect(fixture.errors).toEqual([]);
});

test('conversation scroll positions survive switching through an empty draft', async ({ page }) => {
  const fixture = await workspace(page, { manyTurns: true });
  const openReview = () => page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  await openReview();
  const scroll = page.locator('.chat-scroll');
  await expect(page.locator('[data-message-id="answer-10"]')).toBeAttached();
  await scroll.evaluate(element => { element.scrollTop = 700; });
  await expect(page.getByRole('button', { name: '回到最新', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  await expect(page.getByRole('heading', { name: '今天，想构建什么？' })).toBeVisible();
  await openReview();
  await expect.poll(() => scroll.evaluate(element => element.scrollTop)).toBe(700);
  await page.getByRole('button', { name: '回到最新', exact: true }).click();
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  await openReview();
  await expect.poll(() => scroll.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2);
  await expect(page.getByRole('button', { name: '回到最新', exact: true })).toHaveCount(0);
  expect(fixture.errors).toEqual([]);
});

test('conversation groups completed tool work across messages and never hides failed steps', async ({ page }) => {
  const fixture = await workspace(page);
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  const emit = await startReviewTurn(page, fixture);
  const tools = Array.from({ length: 7 }, (_, index) => ({ id: `step-${index}`, toolUseId: `step-${index}`, kind: 'tool' as const, name: 'Bash', input: { command: `task-${index}` }, status: index === 0 ? 'error' as const : index === 6 ? 'running' as const : 'complete' as const, output: index === 0 ? 'failed command' : 'done' }));
  emit('message.start', { message: { id: 'process', sessionId: 'review', role: 'assistant', createdAt: '', blocks: [{ id: 'thinking', kind: 'thinking', text: '先检查边界\n现在验证工具调用' }] } });
  await expect(page.locator('.running-note')).toHaveText('思考中');
  emit('message.complete', { message: { id: 'process', sessionId: 'review', role: 'assistant', createdAt: '', blocks: tools } });
  await expect(page.locator('.running-note')).toHaveText('正在执行工具');
  await expect(page.locator('.tool-card.error').getByRole('button')).toBeVisible();
  emit('permission.request', { request: { requestId: 'confirmation', sessionId: 'review', toolUseId: 'step-6', toolName: 'Bash', input: { command: 'task-6' } } });
  await expect(page.locator('.running-note')).toHaveText('等待你的确认');
  await expect(page.getByRole('region', { name: '工具权限确认' })).toBeVisible();
  emit('permission.resolved', { requestId: 'confirmation', allow: true });
  emit('tool.result', { toolUseId: 'step-6', output: 'done', isError: false });
  emit('message.start', { message: { id: 'final', sessionId: 'review', role: 'assistant', createdAt: '', blocks: [{ id: 'final:text', kind: 'text', text: '最终结论保持展开。' }] } });
  await expect(page.locator('.running-note')).toHaveText('正在回复');
  emit('run.finished', { success: true });
  const turn = page.locator('.conversation-turn').last();
  await expect(turn.locator('.process-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(turn.getByText('最终结论保持展开。')).toBeVisible();
  await expect(turn.locator('.tool-card.error').getByRole('button')).toBeVisible();
  await expect(turn.locator('.tool-card.complete').first()).not.toBeVisible();
  await turn.locator('.process-toggle').click();
  await turn.getByRole('button', { name: '展开全部 7 步' }).click();
  await expect(turn.locator('.tool-card')).toHaveCount(7);
  expect(fixture.errors).toEqual([]);
});

test('conversation preserves manually expanded tools after completion and fits dark mobile layouts', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  const emit = await startReviewTurn(page, fixture);
  emit('message.start', { message: { id: 'work', sessionId: 'review', role: 'assistant', createdAt: '', blocks: [{ id: 'inspect', toolUseId: 'inspect', kind: 'tool', name: 'Read', input: { file_path: 'src/App.tsx' }, status: 'complete', output: '保持当前展开的工具输出' }] } });
  const turn = page.locator('.conversation-turn').last();
  await turn.getByRole('button', { name: /读取文件/ }).click();
  await expect(turn.getByText('保持当前展开的工具输出', { exact: true })).toBeVisible();
  emit('message.start', { message: { id: 'result', sessionId: 'review', role: 'assistant', createdAt: '', blocks: [{ id: 'result:text', kind: 'text', text: '## 检查完成\n\n过程展开状态会保留。\n\n```python\ndef greet(name):\n    return f"Hello, {name}"\n```' }] } });
  emit('run.finished', { success: true });
  await expect(turn.locator('.process-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(turn.getByText('保持当前展开的工具输出', { exact: true })).toBeVisible();
  await expect(turn.locator('.hljs-keyword').first()).toBeAttached();
  await page.screenshot({ path: testInfo.outputPath('conversation-light.png'), fullPage: true });
  await page.getByRole('button', { name: '外观主题' }).click();
  await page.getByRole('menuitemradio', { name: /^深色/ }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await expect(turn.getByRole('button', { name: '复制代码' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('conversation-dark-mobile.png'), fullPage: true });
  expect(fixture.errors).toEqual([]);
});

test('composer lists engine skills before the first message and never offers new or model actions', async ({ page }) => {
  const fixture = await workspace(page);
  const input = page.getByRole('combobox', { name: '消息输入' });
  await input.fill('/');
  await expect(page.getByRole('option', { name: /\/review/ })).toBeVisible();
  await expect(page.getByRole('option', { name: /^\/new\b/ })).toHaveCount(0);
  await expect(page.getByRole('option', { name: /^\/model\b/ })).toHaveCount(0);
  await input.fill('/rev');
  await expect(page.getByRole('option', { name: /\/review/ })).toBeVisible();
  await input.press('Enter');
  await expect(input).toHaveValue('/review ');
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(0);
  expect(fixture.createdProjects).toHaveLength(0);
  await input.fill('/model');
  await input.press('Enter');
  await expect(page.getByRole('menu', { name: '模型与推理强度' })).toHaveCount(0);
  await expect(input).toHaveValue('/model');
  await input.fill('/new');
  await input.press('Enter');
  await expect(input).toHaveValue('/new');
  expect(fixture.createdProjects).toHaveLength(0);
  await page.reload();
  await input.fill('/rev');
  await expect(page.getByRole('option', { name: /\/review/ })).toBeVisible();
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(0);
  await input.fill('/review src');
  await input.press('Enter');
  await expect.poll(() => fixture.commands.filter(command => command.type === 'chat.send').length).toBe(1);
  expect(fixture.commands.find(command => command.type === 'chat.send')).toMatchObject({ text: '/review src' });
});

test('composer file references support folders, spaces, undo and keyboard selection', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  const input = page.getByRole('combobox', { name: '消息输入' });
  await input.fill('参考 @com');
  await expect(page.getByRole('option', { name: /src\/components\// }).first()).toBeVisible();
  await input.press('Tab');
  await expect(input).toHaveValue('参考 @"src/components/" ');
  await input.press('ControlOrMeta+z');
  await expect(input).toHaveValue('参考 @com');
  await input.fill('检查 @docs');
  await expect(page.getByRole('option', { name: /中文 空格/ })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('file-completion-light.png') });
  await input.press('Enter');
  await expect(input).toHaveValue('检查 @"docs/中文 空格.md" ');
  expect(fixture.createdProjects).toHaveLength(0);
  await input.press('Shift+Enter');
  await expect(input).toHaveValue('检查 @"docs/中文 空格.md" \n');
  await input.press('Enter');
  await expect.poll(() => fixture.commands.filter(command => command.type === 'chat.send').length).toBe(1);
});

test('composer preserves text around a mid-draft completion and respects IME and repeated Enter', async ({ page }) => {
  const fixture = await workspace(page);
  const input = page.getByRole('combobox', { name: '消息输入' });
  await input.fill('检查 @components 后面的文字');
  await input.press('Home');
  for (let step = 0; step < 7; step++) await input.press('ArrowRight');
  await expect(page.getByRole('option', { name: /src\/components\// }).first()).toBeVisible();
  await input.press('Enter');
  await expect(input).toHaveValue('检查 @"src/components/" 后面的文字');
  await input.fill('/rev');
  await input.dispatchEvent('compositionstart');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229, bubbles: true });
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(0);
  await input.dispatchEvent('compositionend');
  await expect(page.getByRole('option', { name: /\/review/ })).toBeVisible();
  await input.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await input.fill('下一条问题');
  await input.dispatchEvent('keydown', { key: 'Enter', repeat: true, bubbles: true });
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(0);
});

test('composer expands in dark and narrow layouts and daily chat never searches project files', async ({ page }, testInfo) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 390, height: 844 });
  await workspace(page);
  const input = page.getByRole('combobox', { name: '消息输入' });
  await input.fill('一份较长的任务草稿');
  await page.getByRole('button', { name: '展开输入框' }).click();
  await expect(input).toHaveValue('一份较长的任务草稿');
  await expect(page.getByRole('button', { name: '收起输入框' })).toBeVisible();
  await input.fill('/');
  await expect(page.getByRole('listbox', { name: '命令候选' })).toBeVisible();
  const bounds = await page.locator('.composer-completions').boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(844);
  await page.screenshot({ path: testInfo.outputPath('commands-mobile-dark.png') });
  await input.press('Escape');
  await input.press('Escape');
  await expect(page.getByRole('button', { name: '展开输入框' })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('tab', { name: '日常', exact: true }).click();
  let fileRequests = 0;
  page.on('request', request => { if (request.url().includes('/files?')) fileRequests += 1; });
  await page.getByRole('button', { name: '新建日常会话', exact: true }).click();
  await page.getByRole('combobox', { name: '消息输入' }).fill('@');
  await expect(page.getByText('日常会话没有文件工具，请在项目会话中引用文件或目录')).toBeVisible();
  expect(fileRequests).toBe(0);
});

test('user messages copy their full text rather than a folded preview', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { (window as unknown as { copied: string }).copied = text; } } }); });
  await workspace(page);
  await page.getByText('梳理会话与流式消息流程', { exact: true }).click();
  const longText = '完整原文'.repeat(300);
  await page.route('**/api/sessions/review/messages?**', route => route.fulfill({ json: { messages: [{ id: 'long-user', sessionId: 'review', role: 'user', createdAt: '', blocks: [{ id: 'long-text', kind: 'text', text: longText }] }], total: 1, hasMore: false, offset: 1, run: null } }));
  await page.reload();
  await expect(page.locator('.user-bubble')).toContainText('展开');
  await page.locator('.user-bubble').hover();
  await page.getByRole('button', { name: '复制消息', exact: true }).click();
  await expect(page.getByRole('button', { name: '已复制', exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { copied: string }).copied)).toBe(longText);
});

test('composer ignores stale search responses and preserves drafts on lookup failures', async ({ page }) => {
  const fixture = await workspace(page);
  let release = () => {};
  let started = false;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/projects/alpha/files?**', async route => {
    const query = new URL(route.request().url()).searchParams.get('q');
    if (query === 'slow') {
      started = true;
      await pending;
      await route.fulfill({ json: { entries: [{ path: 'slow-old.ts', kind: 'file' }], truncated: false } }).catch(() => {});
    } else if (query === 'fail') await route.fulfill({ status: 503, json: { error: '目录暂不可访问，请稍后重试' } });
    else await route.fulfill({ json: { entries: [{ path: 'fast-new.ts', kind: 'file' }], truncated: false } });
  });
  const input = page.getByRole('combobox', { name: '消息输入' });
  await input.fill('检查 @slow');
  await expect.poll(() => started).toBe(true);
  await input.fill('检查 @fast');
  await expect(page.getByRole('option', { name: /fast-new/ })).toBeVisible();
  release();
  await expect(page.getByRole('option', { name: /slow-old/ })).toHaveCount(0);
  await input.fill('检查 @fail');
  await expect(page.getByText('目录暂不可访问，请稍后重试')).toBeVisible();
  await input.press('Enter');
  await expect(input).toHaveValue('检查 @fail');
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(0);
  await input.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
});

test('composer shows empty discovery honestly and refreshes skills after changing models', async ({ page }) => {
  const fixture = await workspace(page);
  let calls = 0;
  await page.route('**/api/projects/alpha/commands?**', route => {
    calls += 1;
    const profile = new URL(route.request().url()).searchParams.get('profile');
    return route.fulfill({ json: profile === 'gateway-model' ? { discovered: true, commands: [{ name: 'gateway-skill', description: '网关技能', argumentHint: '' }] } : { commands: [], discovered: true } });
  });
  const input = page.getByRole('combobox', { name: '消息输入' });
  await input.fill('/');
  await expect(page.getByText('当前引擎未发现可调用的技能或命令，请检查 CLI 的技能安装与项目配置')).toBeVisible();
  await expect(page.getByRole('option')).toHaveCount(0);
  expect(fixture.createdProjects).toHaveLength(0);
  await input.press('Escape');
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await page.getByRole('menuitemradio', { name: 'gateway-model' }).click();
  await input.fill('/gateway');
  await expect(page.getByRole('option', { name: /gateway-skill/ })).toBeVisible();
  expect(calls).toBe(2);
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(0);
});

test('composer shares discovery while typing and can retry failure without sending a message', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  let calls = 0;
  let finish = () => {};
  const wait = new Promise<void>(resolve => { finish = resolve; });
  await page.route('**/api/projects/alpha/commands?**', async route => {
    calls += 1;
    if (calls === 1) {
      await wait;
      await route.fulfill({ status: 400, json: { error: 'CLI 暂时不可用，请重新打开 / 菜单' } });
    } else await route.fulfill({ json: { discovered: true, commands: [{ name: 'docx', description: '处理 Word 文档', argumentHint: '<file>' }, { name: 'plugin:review', description: '插件代码检查', argumentHint: '' }] } });
  });
  const input = page.getByRole('combobox', { name: '消息输入' });
  await input.fill('/');
  await expect(page.getByText('正在读取引擎技能…')).toBeVisible();
  await expect.poll(() => calls).toBe(1);
  await input.pressSequentially('doc');
  expect(calls).toBe(1);
  finish();
  await expect(page.getByText('CLI 暂时不可用，请重新打开 / 菜单')).toBeVisible();
  await expect(page.getByRole('option')).toHaveCount(0);
  await input.press('Escape');
  await input.fill('/docx');
  await expect(page.getByRole('option', { name: /\/docx/ })).toBeVisible();
  expect(calls).toBe(2);
  expect(fixture.createdProjects).toHaveLength(0);
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(0);
  await input.fill('/');
  await expect(page.getByRole('option', { name: /plugin:review/ })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('skills-menu.png') });
});

test('user message copy failure is visible and does not change the message', async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new Error('clipboard unavailable'); } } }); });
  await workspace(page);
  await page.getByText('梳理会话与流式消息流程', { exact: true }).click();
  await page.locator('.user-bubble').hover();
  await page.getByRole('button', { name: '复制消息', exact: true }).click();
  await expect(page.getByText('请手动复制', { exact: true })).toBeVisible();
  await expect(page.locator('.user-bubble')).toHaveText('检查会话恢复与工具调用，优先修复影响体验的问题。');
});

test('non-local HTTP supports sending, configuration rows and copying without secure-context APIs', async ({ page }) => {
  const origin = 'http://arvin-private.test:5432';
  await page.route(`${origin}/**`, async route => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith('/api/')) { await route.fallback(); return; }
    url.hostname = '127.0.0.1';
    await route.fulfill({ response: await route.fetch({ url: url.toString() }) });
  });
  const fixture = await workspace(page, { url: origin });
  expect(await page.evaluate(() => ({ secure: isSecureContext, uuid: typeof crypto.randomUUID, clipboard: typeof navigator.clipboard }))).toEqual({ secure: false, uuid: 'undefined', clipboard: 'undefined' });
  await page.getByText('梳理会话与流式消息流程', { exact: true }).click();
  await page.evaluate(() => {
    document.execCommand = command => {
      if (command !== 'copy') return false;
      (window as unknown as { copied: string }).copied = (document.activeElement as HTMLTextAreaElement).value;
      return true;
    };
  });
  await page.locator('.user-bubble').hover();
  await page.getByRole('button', { name: '复制消息', exact: true }).click();
  await expect(page.getByRole('button', { name: '已复制', exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { copied: string }).copied)).toBe('检查会话恢复与工具调用，优先修复影响体验的问题。');
  await expect(page.locator('body > textarea')).toHaveCount(0);
  await page.getByRole('button', { name: '工作台设置' }).click();
  await page.getByRole('button', { name: '添加模型', exact: true }).click();
  await page.getByRole('button', { name: '添加变量', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '变量 1 名称' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('combobox', { name: '消息输入' }).fill('从内网 HTTP 发送');
  await page.getByRole('combobox', { name: '消息输入' }).press('Enter');
  await expect.poll(() => fixture.commands.filter(command => command.type === 'chat.send').length).toBe(1);
  expect(fixture.commands.find(command => command.type === 'chat.send')).toMatchObject({ text: '从内网 HTTP 发送', requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  expect(fixture.errors).toEqual([]);
});

test.describe('touch composer', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test('tap selects references without losing focus and user copy actions remain visible', async ({ page }) => {
    await workspace(page);
    const input = page.getByRole('combobox', { name: '消息输入' });
    await input.fill('检查 @docs');
    await page.getByRole('option', { name: /中文 空格/ }).tap();
    await expect(input).toHaveValue('检查 @"docs/中文 空格.md" ');
    await expect(input).toBeFocused();
    await page.getByRole('button', { name: '打开侧栏' }).tap();
    await page.getByText('梳理会话与流式消息流程', { exact: true }).tap();
    await expect(page.locator('.user-message-actions')).toHaveCSS('opacity', '1');
    await expect(page.getByRole('button', { name: '复制消息', exact: true })).toBeVisible();
  });
});

test('desktop workspace, saved drafts, themes and keyboard navigation', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  await expect(page.getByRole('heading', { name: '今天，想构建什么？' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('desktop-light.png'), fullPage: true });
  await page.getByRole('button', { name: '了解这个项目' }).click();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue(/请先阅读这个项目/);
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(0);
  await page.reload();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue(/请先阅读这个项目/);
  await page.getByRole('button', { name: '外观主题' }).click();
  await page.getByRole('menuitemradio', { name: /^深色/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.screenshot({ path: testInfo.outputPath('desktop-dark.png'), fullPage: true });
  await page.locator('.sidebar').getByRole('button', { name: '收起侧栏' }).click();
  await expect(page.locator('.sidebar')).not.toBeVisible();
  await page.getByRole('button', { name: '展开侧栏' }).click();
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog', { name: '历史会话', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('textbox', { name: '筛选项目与会话' }).fill('组件库');
  await expect(page.getByRole('button', { name: '组件库的可访问性检查', exact: true })).toBeVisible();
  expect(fixture.errors).toEqual([]);
});

test('brand and navigation icons stay legible in light, dark and mobile layouts', async ({ page }, testInfo) => {
  await page.emulateMedia({ colorScheme: 'light' });
  const fixture = await workspace(page);
  const mark = page.locator('.brand .brand-mark');
  await expect(mark).toHaveAttribute('aria-hidden', 'true');
  await expect(mark.locator('rect')).toHaveCSS('fill', 'rgb(45, 52, 60)');
  await expect(mark.locator('path')).toHaveCSS('fill', 'rgb(245, 246, 247)');
  await expect(page.locator('.brand strong')).toHaveText('Arvin');
  await expect(page.locator('.brand .instance-badge')).toHaveText('dev');
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', /^data:image\/svg\+xml,/);
  await expect(page.getByRole('button', { name: '新建对话', exact: true }).locator('svg')).toHaveCount(1);
  await expect(page.locator('.new-session-button svg')).toHaveCSS('stroke-width', '1.75px');
  await expect(page.getByRole('tab', { name: '日常', exact: true }).locator('.lucide-messages-square')).toHaveCount(1);
  await expect(page.getByRole('button', { name: '导入项目', exact: true }).locator('.lucide-folder-plus')).toHaveCount(1);
  const project = page.locator('.project-row', { hasText: 'arvinui' });
  await expect(project.locator('.lucide-folder-open')).toHaveCount(1);
  await project.click();
  await expect(project.locator('.lucide-folder')).toHaveCount(1);
  await project.click();
  await expect(project.locator('.lucide-folder-open')).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath('icons-project-light.png'), fullPage: true });
  await page.getByRole('button', { name: '外观主题' }).click();
  await page.getByRole('menuitemradio', { name: /^深色/ }).click();
  await expect(mark.locator('rect')).toHaveCSS('fill', 'rgb(220, 226, 232)');
  await expect(mark.locator('path')).toHaveCSS('fill', 'rgb(38, 44, 51)');
  await page.screenshot({ path: testInfo.outputPath('icons-project-dark.png'), fullPage: true });
  await page.getByRole('tab', { name: '日常', exact: true }).click();
  await expect(page.locator('.welcome-brand')).toBeVisible();
  await page.getByRole('button', { name: '新建日常会话', exact: true }).click();
  await expect(page.getByRole('button', { name: '解释一个概念 从直觉到例子' }).locator('.lucide-book-open')).toHaveCount(1);
  await expect(page.getByRole('button', { name: '一起想一想 梳理思路与不同选择' }).locator('.lucide-lightbulb')).toHaveCount(1);
  await expect(page.getByRole('button', { name: '润色一段文字 表达更准确、更自然' }).locator('.lucide-file-pen-line')).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath('icons-daily-dark.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '打开侧栏' }).click();
  await expect(mark).toBeVisible();
  await expect(page.locator('.sidebar-seat')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
  await page.screenshot({ path: testInfo.outputPath('icons-mobile-dark.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(fixture.errors).toEqual([]);
});

test('favicon is a local vector that follows the browser color scheme', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  const response = await page.goto('/favicon.svg?v=2');
  expect(response?.status()).toBe(200);
  expect(response?.headers()['content-type']).toContain('image/svg+xml');
  await expect(page.locator('svg rect')).toHaveCSS('fill', 'rgb(45, 52, 60)');
  await expect(page.locator('svg path')).toHaveCSS('fill', 'rgb(245, 246, 247)');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('svg rect')).toHaveCSS('fill', 'rgb(220, 226, 232)');
  await expect(page.locator('svg path')).toHaveCSS('fill', 'rgb(38, 44, 51)');
});

test('new conversation clicks open one reusable local draft without creating history', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  const sessionsBefore = JSON.stringify(fixture.sessions);
  const rows = await page.locator('.session-row').count();
  const mutations: string[] = [];
  const draftRequests: string[] = [];
  page.on('request', request => {
    if (request.method() !== 'GET') mutations.push(request.url());
    if (request.url().includes('/api/sessions/draft:')) draftRequests.push(request.url());
  });
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  await expect(page.getByRole('heading', { name: '今天，想构建什么？' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toBeFocused();
  await page.getByRole('combobox', { name: '消息输入' }).fill('未发送的项目草稿');
  for (let click = 0; click < 3; click++) await page.getByRole('button', { name: '新建对话', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('未发送的项目草稿');
  await expect(page.getByRole('combobox', { name: '消息输入' })).toBeFocused();
  await expect(page.locator('.session-row')).toHaveCount(rows);
  await page.reload();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('未发送的项目草稿');
  await page.getByRole('button', { name: '刷新 Claude 历史' }).click();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('未发送的项目草稿');
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('未发送的项目草稿');
  await page.getByRole('button', { name: '历史会话', exact: true }).click();
  await expect(page.locator('.history-open')).toHaveCount(fixture.sessions.length);
  await page.getByRole('button', { name: '关闭历史会话' }).click();
  await page.screenshot({ path: testInfo.outputPath('local-draft-without-history.png'), fullPage: true });
  expect(fixture.createdProjects).toEqual([]);
  expect(JSON.stringify(fixture.sessions)).toBe(sessionsBefore);
  expect(mutations.filter(url => !url.endsWith('/api/projects/refresh'))).toEqual([]);
  expect(draftRequests).toEqual([]);
  expect(fixture.commands.some(command => command.sessionId.startsWith('draft:'))).toBe(false);
});

test('first send creates once and carries temporary model, effort and permission choices into the conversation', async ({ page }) => {
  const fixture = await workspace(page);
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await page.getByRole('menuitemradio', { name: 'gateway-model', exact: true }).click();
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await page.getByRole('menuitemradio', { name: /^High / }).click();
  await page.getByRole('button', { name: '会话访问权限' }).click();
  await page.getByRole('menuitemradio', { name: /^计划模式 / }).click();
  let release = () => {};
  const pending = new Promise<void>(resolve => { release = resolve; });
  let creates = 0;
  await page.route('**/api/projects/alpha/sessions', async route => { creates++; await pending; await route.fallback(); });
  const input = page.getByRole('combobox', { name: '消息输入' });
  await input.fill('第一条真正发送的消息');
  await input.press('Enter');
  await expect.poll(() => creates).toBe(1);
  await input.press('Enter');
  await expect(page.getByRole('button', { name: '发送消息' })).toBeDisabled();
  await input.fill('发送等待期间继续写的内容');
  release();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('发送等待期间继续写的内容');
  await expect(page.getByRole('button', { name: '第一条真正发送的消息', exact: true })).toBeVisible();
  expect(fixture.createdProjects).toEqual(['alpha']);
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(1);
  expect(fixture.commands.find(command => command.type === 'chat.send')).toMatchObject({ sessionId: 'created-3', profile: 'gateway-model', effort: 'high', permissionMode: 'plan', text: '第一条真正发送的消息' });
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toHaveText('gateway-model · High');
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('计划模式');
  await page.getByRole('button', { name: '停止任务' }).click();
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  expect(creates).toBe(1);
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(2);
});

test('older empty records disappear from lists but drafts, pinned, renamed and transcript-backed sessions remain', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  const empty = fixture.sessions.find(session => session.id === 'new')!;
  empty.isEmpty = true;
  fixture.sessions.push(
    { ...empty, id: 'empty-2' },
    { ...empty, id: 'saved-draft' },
    { ...empty, id: 'pinned-empty', pinned: true, isEmpty: false },
    { ...empty, id: 'renamed-empty', isEmpty: false },
    { ...empty, id: 'transcript-empty', hasTranscript: true, isEmpty: false },
  );
  await page.evaluate(() => sessionStorage.setItem('arvin-drafts', JSON.stringify({ 'saved-draft': '不能丢掉的历史草稿' })));
  const before = JSON.stringify(fixture.sessions);
  await page.reload();
  await expect(page.getByRole('heading', { name: '今天，想构建什么？' })).toBeVisible();
  await expect(page.locator('.session-row', { hasText: '新会话' })).toHaveCount(4);
  await expect(page.locator('.project-row', { hasText: 'arvinui' }).locator('.project-session-count')).toHaveText('5');
  await page.getByRole('button', { name: '历史会话', exact: true }).click();
  await expect(page.locator('.history-open')).toHaveCount(6);
  await page.getByRole('button', { name: '关闭历史会话' }).click();
  await page.screenshot({ path: testInfo.outputPath('empty-history-filtered.png'), fullPage: true });
  expect(JSON.stringify(fixture.sessions)).toBe(before);
});

test('new drafts in separate projects remain independent and recover without server records', async ({ page }) => {
  const fixture = await workspace(page);
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  await page.getByRole('combobox', { name: '消息输入' }).fill('第一个项目的草稿');
  await page.getByRole('button', { name: '项目操作：design-system' }).click();
  await page.getByRole('menuitem', { name: '新建对话', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('');
  await page.getByRole('combobox', { name: '消息输入' }).fill('第二个项目的草稿');
  await page.reload();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('第二个项目的草稿');
  await page.getByRole('button', { name: '项目操作：arvinui' }).click();
  await page.getByRole('menuitem', { name: '新建对话', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('第一个项目的草稿');
  expect(fixture.createdProjects).toEqual([]);
  expect(fixture.sessions).toHaveLength(3);
});

test('a rejected first send retains its draft and retry does not create another session', async ({ page }) => {
  const fixture = await workspace(page, { rejectSend: true });
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  await page.getByRole('combobox', { name: '消息输入' }).fill('模型报错也不能丢草稿');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('alert')).toContainText('模型不可用');
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('模型报错也不能丢草稿');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect.poll(() => fixture.commands.filter(command => command.type === 'chat.send').length).toBe(2);
  expect(fixture.createdProjects).toEqual(['alpha']);
  expect(fixture.commands.filter(command => command.type === 'chat.send').every(command => command.sessionId === 'created-3')).toBe(true);
});

test('navigating away while creating does not pull the user back into the pending conversation', async ({ page }) => {
  const fixture = await workspace(page);
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  let release = () => {};
  const pending = new Promise<void>(resolve => { release = resolve; });
  let creates = 0;
  await page.route('**/api/projects/alpha/sessions', async route => { creates++; await pending; await route.fallback(); });
  await page.getByRole('combobox', { name: '消息输入' }).fill('在后台开始新对话');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect.poll(() => creates).toBe(1);
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  release();
  await expect.poll(() => fixture.commands.filter(command => command.type === 'chat.send').length).toBe(1);
  await expect(page.locator('.topbar-title')).toContainText('梳理会话与流式消息流程');
  await expect(page.getByRole('button', { name: '在后台开始新对话', exact: true })).toBeVisible();
});

test('daily and project spaces keep independent selections and drafts across reloads', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  await page.getByRole('combobox', { name: '消息输入' }).fill('项目草稿，不应带到日常');
  await page.getByRole('tab', { name: '日常', exact: true }).click();
  await expect(page.getByRole('heading', { name: '随时聊，不必先选项目。' })).toBeVisible();
  await page.getByRole('button', { name: '新建日常会话', exact: true }).click();
  await expect(page.getByRole('heading', { name: '今天，想聊点什么？' })).toBeVisible();
  await expect(page.getByRole('button', { name: '权限模式', exact: true })).toHaveCount(0);
  await expect(page.getByText('无文件、终端和联网工具', { exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: '消息输入' }).fill('日常问题草稿');
  await page.reload();
  await expect(page.getByRole('tab', { name: '日常', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('日常问题草稿');
  await page.screenshot({ path: testInfo.outputPath('daily-light.png'), fullPage: true });
  await page.getByRole('button', { name: '工作台设置' }).click();
  await page.getByRole('tab', { name: '日常默认', exact: true }).click();
  await expect(page.getByRole('tab', { name: '当前会话', exact: true })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: '权限', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '关闭设置' }).click();
  await page.getByRole('tab', { name: '项目', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('项目草稿，不应带到日常');
  await page.getByRole('tab', { name: '日常', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('日常问题草稿');
  expect(fixture.sessions.filter(session => session.projectId === null)).toHaveLength(0);
  expect(fixture.errors).toEqual([]);
});

test('an outdated backend daily route shows restart guidance and can recover after restart', async ({ page }) => {
  const fixture = await workspace(page);
  await page.getByRole('combobox', { name: '消息输入' }).fill('保留原项目草稿');
  let createRequests = 0;
  await page.route('**/api/daily/sessions', async route => {
    createRequests += 1;
    await route.fulfill({ status: 404, contentType: 'text/html', body: '<html>Cannot POST /api/daily/sessions</html>' });
  });
  await page.getByRole('tab', { name: '日常', exact: true }).click();
  await page.getByRole('button', { name: '新建日常会话', exact: true }).click();
  expect(createRequests).toBe(0);
  await page.getByRole('combobox', { name: '消息输入' }).fill('保留未发送的日常问题');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('alert')).toContainText('当前后端未提供 /api/daily/sessions 接口');
  await expect(page.getByRole('alert')).toContainText('停止并重新启动后端');
  expect(createRequests).toBe(1);
  expect(fixture.sessions.filter(session => session.projectId === null)).toHaveLength(0);
  await expect(page.getByRole('button', { name: '新建日常会话', exact: true })).toBeEnabled();
  await page.unroute('**/api/daily/sessions');
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('保留未发送的日常问题');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.getByRole('tab', { name: '项目', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('保留原项目草稿');
  expect(fixture.errors).toEqual([]);
});

test('HTML from an unavailable profiles endpoint fails clearly instead of corrupting startup state', async ({ page }) => {
  const fixture = await workspace(page);
  await page.route('**/api/profiles', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<html><div id="root"></div></html>' }));
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('当前后端未提供 /api/profiles 接口');
  expect(fixture.errors).toEqual([]);
  await page.unroute('**/api/profiles');
  await page.reload();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('project permission defaults require confirmation without a persisted current-session settings layer', async ({ page }) => {
  const fixture = await workspace(page);
  await expect(page.getByRole('button', { name: '会话访问权限', exact: true })).toHaveText('标准权限');
  await openProjectSettings(page);
  await expect(page.getByRole('tab', { name: '当前会话', exact: true })).toHaveCount(0);
  await page.getByRole('combobox', { name: '权限', exact: true }).selectOption('bypassPermissions');
  await expect(page.getByRole('button', { name: '保存默认配置' })).toBeDisabled();
  await page.getByRole('checkbox', { name: '我理解风险，并允许此配置使用完全访问' }).check();
  await page.getByRole('button', { name: '保存默认配置' }).click();
  await expect(page.getByText('已保存，下次请求生效。')).toBeVisible();
  await page.getByRole('button', { name: '关闭设置' }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('完全访问');
  await expect(page.getByText('完全访问已开启', { exact: false })).toHaveCount(0);
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('完全访问');
  await expect(page.getByText('完全访问已开启', { exact: false })).toHaveCount(0);
  expect(fixture.defaults.global.permissionMode).toBe('default');
});

test('session permissions survive turns, switching and reload without changing project defaults', async ({ page }) => {
  const fixture = await workspace(page);
  const mutations: string[] = [];
  page.on('request', request => { if (['PATCH', 'POST', 'DELETE'].includes(request.method())) mutations.push(request.url()); });
  const defaultsBefore = JSON.stringify(fixture.defaults);
  await page.getByRole('button', { name: '会话访问权限' }).click();
  await page.getByRole('menuitemradio', { name: /^计划模式 / }).click();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('计划模式');
  for (const text of ['临时权限检查', '保持临时权限']) {
    await page.getByRole('combobox', { name: '消息输入' }).fill(text);
    await page.getByRole('button', { name: '发送消息' }).click();
    await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
    expect(fixture.sessions.find(session => session.id === 'new')?.lastPermissionMode).toBe('plan');
    await page.getByRole('button', { name: '停止任务' }).click();
    await expect(page.getByRole('button', { name: '发送消息' })).toBeVisible();
  }
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('标准权限');
  await page.getByRole('button', { name: '临时权限检查', exact: true }).click();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('计划模式');
  await page.getByRole('button', { name: '会话访问权限' }).click();
  await page.getByRole('menuitemradio', { name: /^自动编辑 / }).click();
  await expect.poll(() => fixture.sessions.find(session => session.id === 'new')?.lastPermissionMode).toBe('acceptEdits');
  await page.reload();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('自动编辑');
  expect(mutations).toHaveLength(2);
  expect(mutations.every(url => url.endsWith('/api/sessions/new'))).toBe(true);
  expect(JSON.stringify(fixture.defaults)).toBe(defaultsBefore);
  expect(fixture.sessions.every(session => session.permissionMode === 'default')).toBe(true);
  expect(fixture.errors).toEqual([]);
});

test('full access requires consent and restores after switching or reload without re-prompting', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  await page.getByRole('combobox', { name: '消息输入' }).fill('保留权限草稿');
  await page.getByRole('button', { name: '会话访问权限' }).click();
  await page.getByRole('menuitemradio', { name: /^完全访问 / }).click();
  await expect(page.getByRole('button', { name: '开启完全访问', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('标准权限');
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('保留权限草稿');
  await page.getByRole('button', { name: '会话访问权限' }).click();
  await page.getByRole('menuitemradio', { name: /^完全访问 / }).click();
  await page.getByRole('checkbox', { name: '我理解风险，并允许此会话使用完全访问，直到我修改权限' }).check();
  await page.screenshot({ path: testInfo.outputPath('temporary-full-access.png'), fullPage: true });
  await page.getByRole('button', { name: '开启完全访问', exact: true }).click();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('完全访问');
  await expect.poll(() => fixture.sessions.find(session => session.id === 'new')?.lastPermissionMode).toBe('bypassPermissions');
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('标准权限');
  await page.getByRole('button', { name: '新会话', exact: true }).click();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('完全访问');
  await page.reload();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('完全访问');
  await expect(page.getByText('完全访问已开启', { exact: false })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('full-access-without-banner.png'), fullPage: true });
  for (const text of ['确认后的临时完全访问', '连续一轮无需再次确认']) {
    await page.getByRole('combobox', { name: '消息输入' }).fill(text);
    await page.getByRole('button', { name: '发送消息' }).click();
    await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
    expect(fixture.sessions.find(session => session.id === 'new')?.lastPermissionMode).toBe('bypassPermissions');
    expect(fixture.commands.filter(command => command.type === 'chat.send').at(-1)).not.toHaveProperty('confirmFullAccess');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('完全访问');
    await expect(page.getByText('完全访问已开启', { exact: false })).toHaveCount(0);
    await page.getByRole('button', { name: '停止任务' }).click();
    await expect(page.getByRole('button', { name: '发送消息' })).toBeVisible();
  }
  await page.getByRole('button', { name: '会话访问权限' }).click();
  await page.getByRole('menuitemradio', { name: /^标准权限 / }).click();
  await expect(page.getByText('完全访问已开启', { exact: false })).toHaveCount(0);
  await page.getByRole('combobox', { name: '消息输入' }).fill('下一轮限制权限');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  expect(fixture.sessions.find(session => session.id === 'new')?.lastPermissionMode).toBe('default');
  expect(fixture.commands.filter(command => command.type === 'chat.send').at(-1)).not.toHaveProperty('confirmFullAccess');
  expect(fixture.defaults.global.permissionMode).toBe('default');
});

test('explicit lower permissions override full-access defaults and can return to following defaults', async ({ page }) => {
  const fixture = await workspace(page);
  fixture.defaults.global.permissionMode = 'bypassPermissions';
  await page.reload();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('完全访问');
  await page.getByRole('button', { name: '会话访问权限' }).click();
  await page.getByRole('menuitemradio', { name: /^标准权限 / }).click();
  await page.getByRole('combobox', { name: '消息输入' }).fill('显式降低权限');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  expect(fixture.sessions.find(session => session.id === 'new')?.lastPermissionMode).toBe('default');
  await page.getByRole('button', { name: '停止任务' }).click();
  await page.getByRole('button', { name: '会话访问权限' }).click();
  await page.getByRole('menuitemradio', { name: /^跟随项目默认 / }).click();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('完全访问');
  await page.getByRole('combobox', { name: '消息输入' }).fill('使用项目默认权限');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  expect(fixture.commands.filter(command => command.type === 'chat.send').at(-1)).not.toHaveProperty('permissionMode');
  await page.getByRole('tab', { name: '日常', exact: true }).click();
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toBeEnabled();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveCount(0);
  await expect(page.getByText('完全访问已开启', { exact: false })).toHaveCount(0);
  await page.getByRole('combobox', { name: '消息输入' }).fill('日常问答不继承临时权限');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  expect(fixture.commands.filter(command => command.type === 'chat.send').at(-1)).not.toHaveProperty('permissionMode');
});

test('failed permission persistence is visible and does not silently restore full access on send', async ({ page }) => {
  const fixture = await workspace(page, { rejectPreferences: true });
  fixture.defaults.global.permissionMode = 'bypassPermissions';
  await page.reload();
  await page.getByRole('button', { name: '会话访问权限' }).click();
  await page.getByRole('menuitemradio', { name: /^标准权限 / }).click();
  await expect(page.getByRole('alert')).toContainText('权限选择未保存');
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('标准权限');
  await page.getByRole('combobox', { name: '消息输入' }).fill('保存失败时仍按显式限制执行');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  expect(fixture.commands.find(command => command.type === 'chat.send')).toMatchObject({ permissionMode: 'default' });
  expect(fixture.defaults.global.permissionMode).toBe('bypassPermissions');
});

test('changing remembered permissions during a run preserves its pending approvals and affects only the next send', async ({ page }) => {
  const fixture = await workspace(page, { activeRun: true });
  await page.getByRole('button', { name: '会话访问权限' }).click();
  await page.getByRole('menuitemradio', { name: /^计划模式 / }).click();
  await expect(page.getByRole('region', { name: '工具权限确认' })).toBeVisible();
  await expect(page.getByText('断线前的分析已经恢复。')).toBeVisible();
  await expect(page.getByText('模型与权限切换在下一轮生效')).toBeVisible();
  expect(fixture.commands.filter(command => command.type === 'chat.abort')).toHaveLength(0);
  expect(fixture.runs.get('new')?.runId).toBe('active');
  await page.getByRole('button', { name: '停止任务' }).click();
  await page.getByRole('combobox', { name: '消息输入' }).fill('下一轮采用计划模式');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  expect(fixture.sessions.find(session => session.id === 'new')?.lastPermissionMode).toBe('plan');
});

test('permission menu and full-access confirmation fit small screens and keep model selection separate', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 360, height: 640 });
  const fixture = await workspace(page);
  fixture.profiles.push({ name: '特别长的模型显示名称-Opus-Reasoning-1M', environment: [] });
  await page.reload();
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await page.getByRole('menuitemradio', { name: '特别长的模型显示名称-Opus-Reasoning-1M', exact: true }).click();
  const permissions = page.getByRole('button', { name: '会话访问权限' });
  const bounds = await permissions.boundingBox();
  expect(bounds!.x + bounds!.width).toBeLessThan(360);
  await permissions.click();
  await expect(page.getByRole('menu', { name: '会话访问权限' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('permissions-mobile.png'), fullPage: true });
  await page.getByRole('menuitemradio', { name: /^完全访问 / }).click();
  await page.getByRole('checkbox', { name: '我理解风险，并允许此会话使用完全访问，直到我修改权限' }).check();
  await page.getByRole('button', { name: '开启完全访问', exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('permission-confirmation-mobile.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(permissions).toBeFocused();
  await expect(permissions).toHaveText('标准权限');
});

test('Codex host configuration stays simple and exposes only supported project options', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  await page.getByRole('button', { name: '工作台设置' }).click();
  await page.getByRole('button', { name: '添加模型', exact: true }).click();
  await page.getByRole('textbox', { name: '模型名称', exact: true }).fill('我的 Codex');
  await page.getByRole('combobox', { name: '执行引擎' }).selectOption('codex');
  await expect(page.getByLabel('使用自定义 Responses 网关')).not.toBeChecked();
  await expect(page.getByLabel('Responses 网关地址', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('codex-host-settings.png'), fullPage: true });
  await page.getByRole('button', { name: '保存模型', exact: true }).click();
  await expect.poll(() => fixture.profiles.find(profile => profile.name === '我的 Codex')?.engine).toBe('codex');
  await page.getByRole('tab', { name: '日常默认', exact: true }).click();
  await expect(page.getByRole('option', { name: '我的 Codex · Codex（仅项目）' })).toBeDisabled();
  await page.getByRole('button', { name: '关闭设置' }).click();
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await page.getByRole('menuitemradio', { name: /我的 Codex/ }).click();
  await expect(page.locator('.topbar-title')).toContainText('Codex');
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await expect(page.getByRole('menuitemradio', { name: /^Max / })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('combobox', { name: '消息输入' }).fill('检查项目，暂时不要修改');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect.poll(() => fixture.commands.find(command => command.type === 'chat.send')).toMatchObject({ effort: 'default' });
  expect(fixture.sessions.find(session => session.id === 'new')?.lastProfile).toBe('我的 Codex');
  expect(fixture.errors).toEqual([]);
});

test('Codex gateway credentials remain masked and changing providers requires confirmation', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  await page.getByRole('button', { name: '工作台设置' }).click();
  await page.getByRole('button', { name: '添加模型', exact: true }).click();
  await page.getByRole('textbox', { name: '模型名称', exact: true }).fill('Codex 网关');
  await page.getByRole('combobox', { name: '执行引擎' }).selectOption('codex');
  await page.getByLabel('使用自定义 Responses 网关').check();
  await page.getByLabel('模型 ID（留空跟随主机配置）').fill('endpoint-test');
  await page.getByLabel('Responses 网关地址', { exact: true }).fill('https://gateway.example/v1');
  await page.getByLabel('API Key', { exact: true }).fill('test-key-only');
  await page.getByRole('button', { name: '保存模型', exact: true }).click();
  await page.locator('.connection-profile', { hasText: 'Codex 网关' }).getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page.getByLabel('API Key', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('模型 ID（留空跟随主机配置）')).toHaveValue('endpoint-test');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: testInfo.outputPath('codex-gateway-mobile.png'), fullPage: true });
  await page.getByLabel('使用自定义 Responses 网关').uncheck();
  await expect(page.getByRole('button', { name: '保存模型', exact: true })).toBeDisabled();
  await page.getByLabel('我知道修改服务地址可能将已有上下文发送给新的服务商').check();
  await page.getByRole('button', { name: '保存模型', exact: true }).click();
  await expect.poll(() => fixture.profiles.find(profile => profile.name === 'Codex 网关')?.environment.map(field => field.key)).toEqual(['CODEX_MODEL']);
  expect(fixture.errors).toEqual([]);
});

test('Codex bound conversations require a new conversation when switching engines', async ({ page }) => {
  const fixture = await workspace(page);
  fixture.profiles.push({ name: 'Codex 项目', engine: 'codex', environment: [] });
  Object.assign(fixture.sessions.find(session => session.id === 'review')!, { engine: 'codex', lastProfile: 'Codex 项目' });
  await page.reload();
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toContainText('Codex 项目');
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await page.getByRole('menuitemradio', { name: '默认模型', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '切换执行引擎' })).toBeVisible();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toContainText('Codex 项目');
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(0);
});

test('model setup uses name and env; all conversations open with the project defaults', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  await page.getByRole('button', { name: '工作台设置' }).click();
  await page.getByRole('button', { name: '添加模型', exact: true }).click();
  await page.getByRole('textbox', { name: '模型名称', exact: true }).fill('工作模型');
  await expect(page.getByLabel('模型 1 实际模型 ID')).toHaveCount(0);
  await page.getByLabel('变量 1 值', { exact: true }).fill('https://gateway.example');
  await page.getByLabel('变量 2 值', { exact: true }).fill('private-key');
  await page.getByRole('button', { name: '保存模型', exact: true }).click();
  await page.locator('.connection-profile', { hasText: '工作模型' }).getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page.getByLabel('变量 2 值', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('变量 2 值', { exact: true })).toBeDisabled();
  await page.getByRole('tab', { name: '项目设置', exact: true }).click();
  await page.getByRole('combobox', { name: '模型', exact: true }).selectOption('工作模型');
  await page.getByRole('combobox', { name: '权限', exact: true }).selectOption('plan');
  await page.getByRole('button', { name: '保存默认配置' }).click();
  await expect(page.getByText('已保存，下次请求生效。')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('project-defaults-light.png'), fullPage: true });
  await page.getByRole('button', { name: '关闭设置' }).click();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toContainText('工作模型');
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toContainText('工作模型');
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await page.getByRole('menuitemradio', { name: 'gateway-model', exact: true }).click();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toContainText('gateway-model');
  await page.reload();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toContainText('工作模型');
  expect(fixture.errors).toEqual([]);
});

test('settings fit mobile and dark mode without horizontal overflow', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.getByRole('button', { name: '打开侧栏' }).click();
  await page.getByRole('button', { name: '工作台设置' }).click();
  await page.getByRole('button', { name: '添加模型' }).click();
  await expect(page.getByRole('button', { name: '保存模型', exact: true })).toBeVisible();
  expect(await page.locator('.configuration-body').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('settings-mobile-dark.png'), fullPage: true });
  await page.getByRole('button', { name: '关闭设置' }).click();
  expect(fixture.errors).toEqual([]);
});

test('the model menu contains only models and effort and switches a conversation without a settings dialog', async ({ page }) => {
  const fixture = await workspace(page);
  fixture.profiles.push({ name: '另一个模型', environment: [] });
  await page.reload();
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toBeEnabled();
  const messages = await page.locator('.message').count();
  expect(messages).toBeGreaterThan(0);
  await page.getByRole('combobox', { name: '消息输入' }).fill('保留这个草稿');
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await expect(page.getByRole('menu').getByRole('group')).toHaveCount(2);
  await expect(page.getByRole('group', { name: '模型', exact: true })).toBeVisible();
  await expect(page.getByRole('group', { name: '推理强度', exact: true })).toBeVisible();
  await page.getByRole('menuitemradio', { name: '另一个模型', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toContainText('另一个模型');
  await expect.poll(() => fixture.sessions.find(session => session.id === 'review')!.lastProfile).toBe('另一个模型');
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('保留这个草稿');
  await expect(page.locator('.message')).toHaveCount(messages);
  await page.reload();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toContainText('另一个模型');
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await expect(page.getByRole('menuitemradio', { name: '另一个模型', exact: true })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByRole('menuitemradio', { name: '默认模型', exact: true })).toHaveAttribute('aria-checked', 'false');
  expect(fixture.errors).toEqual([]);
});

test('storage settings explain editable JSON and the Claude transcript boundary', async ({ page }) => {
  const fixture = await workspace(page);
  await page.getByRole('button', { name: '工作台设置' }).click();
  await expect(page.getByText('CLI / 原有配置', { exact: true })).toHaveCount(0);
  await page.getByRole('tab', { name: '数据与存储' }).click();
  await expect(page.getByText('/home/test/.arvinui/config.json', { exact: true })).toBeVisible();
  await expect(page.getByText('/home/test/.claude/projects', { exact: true })).toBeVisible();
  await expect(page.getByText(/不使用数据库/)).toBeVisible();
  expect(fixture.errors).toEqual([]);
});

test('switching sessions also changes the project used for new conversations', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  await page.locator('.project-row', { hasText: 'design-system' }).click();
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  await expect(page.locator('.topbar-title')).toContainText('arvinui');
  await page.screenshot({ path: testInfo.outputPath('conversation.png'), fullPage: true });
  await page.getByRole('button', { name: '组件库的可访问性检查', exact: true }).click();
  await expect(page.locator('.topbar-title')).toContainText('design-system');
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  expect(fixture.createdProjects).toEqual([]);
  await page.reload();
  await expect(page.locator('.topbar-title')).toContainText('design-system');
  await page.getByRole('combobox', { name: '消息输入' }).fill('在组件库开始新任务');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect.poll(() => fixture.createdProjects).toEqual(['beta']);
  expect(fixture.errors).toEqual([]);
});

test('a send is acknowledged once and stop remains available', async ({ page }) => {
  const fixture = await workspace(page);
  const input = page.getByRole('combobox', { name: '消息输入' });
  await input.fill('检查项目');
  await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(0);
  await input.press('Enter');
  await input.press('Enter');
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  await expect(input).toHaveValue('');
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(1);
  await page.getByRole('button', { name: '停止任务' }).click();
  await expect(page.getByRole('button', { name: '发送消息' })).toBeVisible();
  expect(fixture.errors).toEqual([]);
});

test('rejected sends keep the draft and errors can be dismissed', async ({ page }) => {
  const fixture = await workspace(page, { rejectSend: true });
  const input = page.getByRole('combobox', { name: '消息输入' });
  await input.fill('不要丢失我的输入');
  await input.press('Enter');
  await expect(page.getByRole('alert')).toContainText('模型不可用');
  await expect(input).toHaveValue('不要丢失我的输入');
  await page.getByRole('button', { name: '关闭错误' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(1);
});

test('disconnect does not automatically resend a potentially accepted command', async ({ page }) => {
  const fixture = await workspace(page, { disconnectOnSend: true });
  const connectionsBeforeSend = fixture.connectionCount;
  await page.getByRole('combobox', { name: '消息输入' }).fill('保留这个任务');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect.poll(() => fixture.commands.filter(command => command.type === 'chat.send').length).toBe(1);
  await expect.poll(() => fixture.connectionCount).toBeGreaterThan(connectionsBeforeSend);
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('保留这个任务');
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(1);
});

test('overflow recovery preserves current messages and approval state', async ({ page }, testInfo) => {
  const fixture = await workspace(page, { activeRun: true });
  await expect(page.getByText('断线前的分析已经恢复。')).toBeVisible();
  await expect(page.getByRole('region', { name: '工具权限确认' })).toBeVisible();
  fixture.send({ type: 'subscription.reset', sessionId: 'new', reason: 'buffer overflow' });
  await expect.poll(() => fixture.commands.filter(command => command.type === 'chat.subscribe' && command.lastSeq === 6000).length).toBeGreaterThanOrEqual(2);
  await expect(page.getByText('断线前的分析已经恢复。')).toHaveCount(1);
  await page.getByRole('textbox', { name: '下一步：其他回答' }).fill('先给我一份方案');
  await page.screenshot({ path: testInfo.outputPath('approval.png'), fullPage: true });
  await page.getByRole('button', { name: '提交回答' }).click();
  await expect(page.getByRole('region', { name: '工具权限确认' })).toHaveCount(0);
  const answer = fixture.commands.find(command => command.type === 'permission.respond');
  expect(answer).toMatchObject({ updatedInput: { answers: { '接下来怎么做？': '先给我一份方案' } } });
  fixture.emit({ sessionId: 'new', runId: 'active', seq: 6002, type: 'permission.request', payload: { request: { requestId: 'next-permission', sessionId: 'new', toolUseId: 'next-tool', toolName: 'AskUserQuestion', input: { questions: [{ question: '接下来怎么做？', header: '下一步', options: [{ label: '修改代码' }] }] } } } });
  await expect(page.getByRole('textbox', { name: '下一步：其他回答' })).toHaveValue('');
  await expect(page.getByRole('button', { name: '提交回答' })).toBeDisabled();
  expect(fixture.historyRequests).toBeLessThan(8);
  expect(fixture.errors).toEqual([]);
});

test('mobile layout fits the viewport and exposes the project drawer', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await workspace(page);
  await expect(page.getByRole('heading', { name: '今天，想构建什么？' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await expect(page.locator('.theme-menu .dropdown-trigger-icon')).toBeVisible();
  await page.getByRole('button', { name: '外观主题' }).click();
  await expect(page.getByRole('menuitemradio', { name: /^跟随系统/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.screenshot({ path: testInfo.outputPath('mobile.png'), fullPage: true });
  await page.getByRole('button', { name: '打开侧栏' }).click();
  await expect(page.getByRole('textbox', { name: '筛选项目与会话' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('mobile-sidebar.png'), fullPage: true, animations: 'disabled' });
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  await expect(page.locator('.topbar-title')).toContainText('梳理会话');
  await page.screenshot({ path: testInfo.outputPath('mobile-conversation.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('model choices survive switching and reload while effort remains temporary', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await page.screenshot({ path: testInfo.outputPath('model-menu.png'), fullPage: true });
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitemradio', { name: /gateway-model/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await page.getByRole('menuitemradio', { name: /^High / }).click();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toContainText('gateway-model · High');
  await page.getByRole('combobox', { name: '消息输入' }).fill('使用临时模型');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  expect(fixture.commands.find(command => command.type === 'chat.send')).toMatchObject({ effort: 'high' });
  expect(fixture.sessions.find(session => session.id === 'new')?.lastProfile).toBe('gateway-model');
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toContainText('gateway-model · High');
  await page.getByRole('button', { name: '停止任务' }).click();
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toHaveText('默认模型');
  await page.getByRole('button', { name: '使用临时模型', exact: true }).click();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toHaveText('gateway-model');
  await page.reload();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toHaveText('gateway-model');
});

test('failed model memory saves are visible and the explicit choice can still be sent', async ({ page }) => {
  const fixture = await workspace(page, { rejectPreferences: true });
  let writes = 0;
  page.on('request', request => { if (request.method() === 'PATCH' && request.url().includes('/api/sessions/')) writes += 1; });
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await page.getByRole('menuitemradio', { name: 'gateway-model', exact: true }).click();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toContainText('gateway-model');
  await expect(page.getByRole('alert')).toContainText('模型选择未保存');
  await page.getByRole('combobox', { name: '消息输入' }).fill('不用保存会话模型');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  expect(fixture.commands.find(command => command.type === 'chat.send')).toMatchObject({ profile: 'gateway-model' });
  expect(writes).toBe(1);
});

test('a failed pin does not block sending with unchanged model permissions', async ({ page }) => {
  const fixture = await workspace(page, { rejectPreferences: true });
  await page.getByRole('button', { name: '会话操作：新会话', exact: true }).click();
  await page.getByRole('menuitem', { name: '置顶会话', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('保存偏好暂时失败');
  await page.getByRole('combobox', { name: '消息输入' }).fill('正常发送，不更改权限');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  expect(fixture.sessions.find(session => session.id === 'new')!.permissionMode).toBe('default');
});

test('sending refreshes model availability before dispatch and prevents duplicate submissions', async ({ page }) => {
  const fixture = await workspace(page);
  let release = () => {};
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await page.getByRole('menuitemradio', { name: 'gateway-model', exact: true }).click();
  fixture.profiles.splice(1, 1);
  await page.route('**/api/profiles', async route => { await pending; await route.fallback(); });
  await page.getByRole('combobox', { name: '消息输入' }).fill('已删除模型后继续');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '发送消息' })).toBeDisabled();
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(0);
  release();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toHaveText('默认模型');
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(1);
  expect(fixture.commands.find(command => command.type === 'chat.send')!.profile).toBeUndefined();
});

test('switching a model during a run preserves that run, its messages and pending questions', async ({ page }) => {
  const fixture = await workspace(page, { activeRun: true });
  await expect(page.getByText('断线前的分析已经恢复。')).toBeVisible();
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await page.getByRole('menuitemradio', { name: 'gateway-model', exact: true }).click();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toContainText('gateway-model');
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  await expect(page.getByRole('region', { name: '工具权限确认' })).toBeVisible();
  await expect(page.getByText('断线前的分析已经恢复。')).toBeVisible();
  expect(fixture.commands.filter(command => command.type === 'chat.abort')).toHaveLength(0);
  expect(fixture.runs.get('new')?.runId).toBe('active');
});

test('deleting a previously chosen model restores the default without losing messages or drafts', async ({ page }) => {
  const fixture = await workspace(page);
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toBeEnabled();
  const messages = await page.locator('.message').count();
  await page.getByRole('combobox', { name: '消息输入' }).fill('继续之前的问题');
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await page.getByRole('menuitemradio', { name: 'gateway-model', exact: true }).click();
  await page.getByRole('button', { name: '工作台设置' }).click();
  await expect(page.getByRole('tab', { name: '当前会话', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '删除模型 gateway-model', exact: true }).click();
  await page.getByRole('button', { name: '确认删除模型', exact: true }).click();
  await expect(page.getByRole('button', { name: '删除模型 gateway-model', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '关闭设置' }).click();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toHaveText('默认模型');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('继续之前的问题');
  await expect(page.locator('.message')).toHaveCount(messages);
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  expect(fixture.commands.find(command => command.type === 'chat.send')).toMatchObject({ sessionId: 'review' });
});

test('deleting the global default explicitly chooses a replacement without changing project permissions', async ({ page }) => {
  const fixture = await workspace(page);
  fixture.defaults.alpha = { profile: '默认模型', effort: 'high', permissionMode: 'plan' };
  await page.reload();
  await page.getByRole('button', { name: '工作台设置' }).click();
  await page.getByRole('button', { name: '删除模型 默认模型', exact: true }).click();
  await expect(page.getByRole('button', { name: '确认删除模型', exact: true })).toBeDisabled();
  await page.getByRole('combobox', { name: '替代默认模型', exact: true }).selectOption('gateway-model');
  await page.getByRole('button', { name: '确认删除模型', exact: true }).click();
  await expect(page.getByRole('button', { name: '删除模型 默认模型', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '关闭设置' }).click();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toHaveText('gateway-model · High');
  expect(fixture.defaults.alpha).toMatchObject({ profile: 'gateway-model', effort: 'high', permissionMode: 'plan' });
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('deleting the final model leaves history available and asks for configuration instead of reusing a stale name', async ({ page }) => {
  const fixture = await workspace(page);
  fixture.profiles.splice(1, 1);
  await page.reload();
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toBeEnabled();
  const messages = await page.locator('.message').count();
  await page.getByRole('button', { name: '工作台设置' }).click();
  await page.getByRole('button', { name: '删除模型 默认模型', exact: true }).click();
  await page.getByRole('button', { name: '确认删除模型', exact: true }).click();
  await expect(page.getByText('还没有模型配置。添加后即可开始聊天。')).toBeVisible();
  await page.getByRole('button', { name: '关闭设置' }).click();
  await expect(page.getByRole('alert')).toContainText('添加并选择模型');
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toHaveText('选择模型');
  await expect(page.getByRole('button', { name: '发送消息' })).toBeDisabled();
  await expect(page.locator('.message')).toHaveCount(messages);
});

test('exports saved Markdown from a session menu without changing selection or calling the model', async ({ page }) => {
  const fixture = await workspace(page);
  const heading = await page.locator('.topbar-title strong').textContent();
  const body = '# 完整会话\n\n' + Array.from({ length: 720 }, (_, index) => `## ${index + 1}. ${index % 2 ? '助手' : '用户'}\n\n正文 ${index}\n\n`).join('');
  let requests = 0;
  await page.route('**/api/sessions/review/export', async route => {
    requests += 1;
    await route.fulfill({ contentType: 'text/markdown; charset=utf-8', headers: { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('会话-dev-2026-11-29.md')}` }, body });
  });
  await page.getByRole('button', { name: '会话操作：新会话', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: '导出 Markdown' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '会话操作：梳理会话与流式消息流程' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: '导出 Markdown' }).click();
  const result = await download;
  expect(result.suggestedFilename()).toBe('会话-dev-2026-11-29.md');
  expect(await readFile((await result.path())!, 'utf8')).toBe(body);
  await expect(page.locator('.export-notice')).toContainText('其他 AI');
  await expect(page.locator('.topbar-title strong')).toHaveText(heading!);
  expect(requests).toBe(1);
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(0);
  expect(fixture.errors).toEqual([]);
});

test('history exports prevent duplicate downloads, support cancellation and show failures without closing history', async ({ page }) => {
  await workspace(page);
  let release: () => void = () => {};
  const pending = new Promise<void>(resolve => { release = resolve; });
  let requests = 0;
  let downloads = 0;
  page.on('download', () => downloads += 1);
  await page.route('**/api/sessions/review/export', async route => {
    requests += 1;
    await pending;
    await route.fulfill({ contentType: 'text/markdown', body: '# cancelled' }).catch(() => {});
  });
  await page.getByRole('button', { name: '历史会话', exact: true }).click();
  const history = page.getByRole('dialog', { name: '历史会话', exact: true });
  await history.getByRole('button', { name: '会话操作：梳理会话与流式消息流程' }).click();
  await page.getByRole('menuitem', { name: '导出 Markdown' }).click();
  await expect(history.locator('.export-notice')).toContainText('正在导出');
  await history.getByRole('button', { name: '会话操作：梳理会话与流式消息流程' }).click();
  await expect(page.getByRole('menuitem', { name: '正在导出…' })).toBeDisabled();
  await expect(page.getByRole('menuitem', { name: '创建分支' })).toBeDisabled();
  await expect(page.getByRole('menuitem', { name: '删除会话' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await history.getByRole('button', { name: '取消导出' }).click();
  release();
  await expect(history.locator('.export-notice')).toContainText('已取消');
  expect(requests).toBe(1);
  expect(downloads).toBe(0);
  await page.route('**/api/sessions/review/export', route => route.fulfill({ status: 404, json: { error: '会话历史记录已被清理' } }));
  await history.getByRole('button', { name: '会话操作：梳理会话与流式消息流程' }).click();
  await page.getByRole('menuitem', { name: '导出 Markdown' }).click();
  await expect(history.getByRole('alert')).toHaveText(/已被清理/);
  expect(downloads).toBe(0);
});

test('export stays disabled while the session is running', async ({ page }) => {
  const fixture = await workspace(page);
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  await startReviewTurn(page, fixture);
  await page.getByRole('button', { name: '会话操作：梳理会话与流式消息流程' }).click();
  await expect(page.getByRole('menuitem', { name: '导出 Markdown' })).toBeDisabled();
  await expect(page.getByText('请等待回复结束或停止任务后再导出')).toBeVisible();
});

test('export menu and feedback fit a dark mobile viewport', async ({ page }, testInfo) => {
  await workspace(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.route('**/api/sessions/review/export', route => route.fulfill({ contentType: 'text/markdown', body: '# 可上传的正文\n\n你好' }));
  await page.getByRole('button', { name: '打开侧栏' }).click();
  await expect(page.locator('.sidebar-seat')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
  await page.getByRole('button', { name: '会话操作：梳理会话与流式消息流程' }).click();
  await expect(page.getByRole('menuitem', { name: '导出 Markdown' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('export-menu-mobile.png') });
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: '导出 Markdown' }).click();
  await download;
  await expect(page.locator('.export-notice')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('export-feedback-mobile.png') });
});

test('session actions live in one accessible menu with keyboard and right-click support', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  await expect(page.getByRole('button', { name: /重命名|删除会话|创建分支/ })).toHaveCount(0);
  const trigger = page.getByRole('button', { name: '会话操作：新会话', exact: true });
  await trigger.click();
  await expect(page.getByRole('menuitem', { name: '置顶会话' })).toBeFocused();
  await expect(page.getByRole('menuitem', { name: '创建分支' })).toBeDisabled();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: '重命名' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: '创建分支' })).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('session-context-menu.png'), fullPage: true });
  await page.getByRole('menuitem', { name: '重命名' }).click();
  await page.getByRole('textbox', { name: '会话标题' }).fill('重命名后的项目检查');
  await page.getByRole('button', { name: '保存标题' }).click();
  await expect(page.getByRole('button', { name: '重命名后的项目检查', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '会话操作：重命名后的项目检查' }).click();
  await page.getByRole('menuitem', { name: '创建分支' }).click();
  await expect(page.locator('.topbar-title')).toContainText('重命名后的项目检查 · 分支');
  await page.getByRole('button', { name: '会话操作：重命名后的项目检查 · 分支' }).click();
  await page.getByRole('menuitem', { name: '删除会话' }).click();
  await page.getByRole('button', { name: '永久删除会话' }).click();
  await expect(page.getByRole('button', { name: '会话操作：重命名后的项目检查 · 分支' })).toHaveCount(0);
  expect(fixture.errors).toEqual([]);
});

test('custom project names stay in sync with history, settings and drafts after refresh', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  const originalSessions = structuredClone(fixture.sessions);
  const originalDefaults = structuredClone(fixture.defaults);
  await page.getByRole('button', { name: '项目操作：arvinui' }).click();
  await page.getByRole('menuitem', { name: '置顶项目' }).click();
  await page.getByRole('button', { name: '项目操作：arvinui' }).click();
  await page.getByRole('menuitem', { name: '新建对话' }).click();
  const composer = page.getByRole('combobox', { name: '消息输入' });
  await composer.fill('项目改名不应丢失草稿');
  await page.getByRole('button', { name: '项目操作：arvinui' }).click();
  await page.getByRole('menuitem', { name: '重命名项目' }).click();
  const dialog = page.getByRole('dialog', { name: '重命名项目' });
  const input = dialog.getByRole('textbox', { name: '项目名称' });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('arvinui');
  await expect(dialog).toContainText('/workspace/arvinui');
  await input.fill('  我的研发工作台  ');
  await page.screenshot({ path: testInfo.outputPath('rename-project-desktop.png'), fullPage: true });
  await dialog.getByRole('button', { name: '保存名称' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.topbar-title')).toContainText('我的研发工作台');
  await expect(page.locator('.workspace-chip')).toContainText('我的研发工作台');
  await expect(composer).toHaveValue('项目改名不应丢失草稿');
  await expect(page.getByRole('button', { name: '项目操作：我的研发工作台' })).toBeVisible();
  expect(fixture.projects[0]).toEqual({ id: 'alpha', name: '我的研发工作台', path: '/workspace/arvinui', pinned: true });
  expect(fixture.sessions).toEqual(originalSessions);
  expect(fixture.defaults).toEqual(originalDefaults);
  expect(fixture.createdProjects).toEqual([]);
  await page.getByRole('textbox', { name: '筛选项目与会话' }).fill('我的研发');
  await expect(page.locator('.project-row')).toHaveCount(1);
  await page.getByRole('textbox', { name: '筛选项目与会话' }).fill('');
  await page.getByRole('button', { name: '历史会话', exact: true }).click();
  const history = page.getByRole('dialog', { name: '历史会话', exact: true });
  await history.getByPlaceholder('搜索会话标题、项目或路径…').fill('我的研发');
  await expect(history.locator('.history-row')).toHaveCount(2);
  await expect(history).toContainText('我的研发工作台');
  await page.keyboard.press('Escape');
  await openProjectSettings(page);
  await expect(page.getByRole('dialog', { name: '工作台设置' })).toContainText('我的研发工作台');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '刷新 Claude 历史' }).click();
  await page.reload();
  await expect(page.locator('.topbar-title')).toContainText('我的研发工作台');
  await expect(composer).toHaveValue('项目改名不应丢失草稿');
  await expect(page.getByLabel('已置顶项目')).toHaveCount(1);
  expect(fixture.errors).toEqual([]);
});

test('project rename can be cancelled, rejects blank names and retains input on failed saves', async ({ page }) => {
  const fixture = await workspace(page);
  let attempts = 0;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/projects/alpha', async route => {
    attempts += 1;
    if (attempts === 1) await route.fulfill({ status: 503, json: { error: '保存名称暂时失败' } });
    else { await pending; await route.fallback(); }
  });
  const openRename = async () => {
    await page.getByRole('button', { name: '项目操作：arvinui' }).click();
    await page.getByRole('menuitem', { name: '重命名项目' }).click();
  };
  await openRename();
  const dialog = page.getByRole('dialog', { name: '重命名项目' });
  const input = dialog.getByRole('textbox', { name: '项目名称' });
  await input.fill('   ');
  await expect(dialog.getByRole('button', { name: '保存名称' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(attempts).toBe(0);
  expect(fixture.projects[0].name).toBe('arvinui');
  await openRename();
  await input.fill('保留输入后重试');
  await dialog.getByRole('button', { name: '保存名称' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('保存名称暂时失败');
  await expect(input).toHaveValue('保留输入后重试');
  expect(fixture.projects[0].name).toBe('arvinui');
  await dialog.getByRole('button', { name: '保存名称' }).click();
  await expect(dialog.getByRole('button', { name: '保存中…' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: '取消' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  release();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: '项目操作：保留输入后重试' })).toBeVisible();
  expect(attempts).toBe(2);
  expect(fixture.errors).toEqual([]);
});

test('renaming a project does not interrupt its active conversation', async ({ page }) => {
  const fixture = await workspace(page, { activeRun: true });
  const active = structuredClone(fixture.runs.get('new'));
  await page.getByRole('button', { name: '项目操作：arvinui' }).click();
  await page.getByRole('menuitem', { name: '重命名项目' }).click();
  await page.getByRole('textbox', { name: '项目名称' }).fill('运行中的工作台');
  await page.getByRole('button', { name: '保存名称' }).click();
  await expect(page.locator('.topbar-title')).toContainText('运行中的工作台');
  await expect(page.getByText('断线前的分析已经恢复。', { exact: true })).toBeVisible();
  expect(fixture.runs.get('new')).toEqual(active);
  expect(fixture.commands.filter(command => command.type === 'chat.abort' || command.type === 'chat.send')).toEqual([]);
  expect(fixture.errors).toEqual([]);
});

test('project rename dialog supports narrow screens and long custom names', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await workspace(page);
  await page.getByRole('button', { name: '打开侧栏' }).click();
  await page.getByRole('button', { name: '项目操作：arvinui' }).click();
  await page.getByRole('menuitem', { name: '重命名项目' }).click();
  const name = '这是可以自定义的中文项目名称'.repeat(5);
  await page.getByRole('textbox', { name: '项目名称' }).fill(name);
  await page.screenshot({ path: testInfo.outputPath('rename-project-mobile.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole('button', { name: '保存名称' }).click();
  await expect(page.getByRole('button', { name: `项目操作：${name}` })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(fixture.errors).toEqual([]);
});

test('project and session pins persist, reorder, and stay in sync with history', async ({ page }) => {
  const fixture = await workspace(page);
  const staleSession = { ...fixture.sessions.find(session => session.id === 'review')! };
  await page.getByRole('button', { name: '项目操作：design-system' }).click();
  await page.getByRole('menuitem', { name: '置顶项目' }).click();
  await expect(page.locator('.project-row').first()).toContainText('design-system');
  await page.getByRole('button', { name: '会话操作：梳理会话与流式消息流程' }).click();
  await page.getByRole('menuitem', { name: '置顶会话' }).click();
  await expect(page.locator('.session-row').first()).toContainText('梳理会话');
  fixture.send({ type: 'chat.accepted', requestId: 'delayed-ack', session: staleSession });
  await expect(page.getByLabel('已置顶会话')).toHaveCount(1);
  await page.reload();
  await expect(page.locator('.project-row').first()).toContainText('design-system');
  await expect(page.locator('.session-row').first()).toContainText('梳理会话');
  await page.getByRole('button', { name: '历史会话', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '历史会话', exact: true });
  await dialog.getByRole('button', { name: '会话操作：梳理会话与流式消息流程' }).click();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '会话操作：梳理会话与流式消息流程' }).press('Shift+F10');
  await page.getByRole('menuitem', { name: '取消置顶' }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('已置顶会话')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.session-row').first()).toContainText('新会话');
  await page.getByRole('button', { name: '项目操作：design-system' }).click();
  await page.getByRole('menuitem', { name: '取消置顶' }).click();
  await expect(page.locator('.project-row').first()).toContainText('arvinui');
  expect(fixture.errors).toEqual([]);
});

test('long project lists collapse while pinned and selected older sessions remain visible', async ({ page }, testInfo) => {
  const fixture = await workspace(page, { manySessions: true });
  await expect(page.locator('.session-row')).toHaveCount(5);
  await page.getByRole('button', { name: '显示更多（7）' }).click();
  await expect(page.locator('.session-row')).toHaveCount(12);
  await page.getByRole('button', { name: '会话操作：历史任务 9', exact: true }).click();
  await page.getByRole('menuitem', { name: '置顶会话' }).click();
  await page.getByRole('button', { name: '收起会话' }).click();
  await expect(page.locator('.session-row')).toHaveCount(5);
  await expect(page.locator('.session-row').first()).toContainText('历史任务 9');
  await page.getByRole('textbox', { name: '筛选项目与会话' }).fill('历史任务 10');
  await page.getByRole('button', { name: '历史任务 10', exact: true }).click();
  await page.getByRole('button', { name: '清除筛选' }).click();
  await expect(page.getByRole('button', { name: '历史任务 10', exact: true })).toBeVisible();
  await expect(page.locator('.session-row')).toHaveCount(5);
  await page.screenshot({ path: testInfo.outputPath('collapsed-sessions.png'), fullPage: true });
  await page.getByRole('textbox', { name: '筛选项目与会话' }).fill('不存在的标题');
  await expect(page.getByText('没有匹配的项目或会话')).toBeVisible();
  expect(fixture.errors).toEqual([]);
});

test('removing a project hides its sessions, survives refresh, and reimport restores pins and drafts', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  await page.getByRole('combobox', { name: '消息输入' }).fill('移除不应该销毁草稿');
  await page.getByRole('button', { name: '会话操作：新会话', exact: true }).click();
  await page.getByRole('menuitem', { name: '置顶会话' }).click();
  await page.getByRole('button', { name: '项目操作：arvinui' }).click();
  await page.getByRole('menuitem', { name: '移除项目' }).click();
  const dialog = page.getByRole('dialog', { name: '移除项目' });
  await expect(dialog).toContainText('不会删除项目文件或 Claude CLI 聊天记录');
  await page.screenshot({ path: testInfo.outputPath('remove-project.png'), fullPage: true });
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(page.getByRole('button', { name: '项目操作：arvinui' })).toBeVisible();
  await page.getByRole('button', { name: '项目操作：arvinui' }).click();
  await page.getByRole('menuitem', { name: '移除项目' }).click();
  await dialog.getByRole('button', { name: '移除项目', exact: true }).click();
  await expect(page.getByRole('button', { name: '项目操作：arvinui' })).toHaveCount(0);
  await expect(page.locator('.topbar-title')).toContainText('design-system');
  await page.getByRole('button', { name: '刷新 Claude 历史' }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: '项目操作：arvinui' })).toHaveCount(0);
  await page.getByRole('button', { name: '历史会话', exact: true }).click();
  await expect(page.locator('.history-row')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '导入项目', exact: true }).click();
  await page.getByRole('textbox', { name: '项目绝对路径' }).fill('/workspace/arvinui');
  await page.getByRole('dialog').getByRole('button', { name: '导入项目', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('移除不应该销毁草稿');
  await expect(page.getByLabel('已置顶会话')).toHaveCount(1);
  expect(fixture.errors).toEqual([]);
});

test('running projects cannot be removed and project menus create in the correct directory', async ({ page }) => {
  const fixture = await workspace(page, { activeRun: true });
  await page.getByRole('button', { name: '项目操作：arvinui' }).click();
  await expect(page.getByRole('menuitem', { name: '移除项目' })).toBeDisabled();
  await expect(page.getByText('请先停止项目中的任务')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '项目操作：design-system' }).click();
  await page.getByRole('menuitem', { name: '新建对话' }).click();
  expect(fixture.createdProjects).toEqual([]);
  await expect(page.locator('.topbar-title')).toContainText('design-system');
  await page.getByRole('combobox', { name: '消息输入' }).fill('菜单中新任务');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect.poll(() => fixture.createdProjects).toEqual(['beta']);
  expect(fixture.errors).toEqual([]);
});

test('conversation rail previews prompts, follows scroll and navigates without window scrolling', async ({ page }, testInfo) => {
  const fixture = await workspace(page, { manyTurns: true });
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  const rail = page.getByRole('navigation', { name: '对话定位' });
  await expect(rail.locator('.message-nav-mark')).toHaveCount(10);
  await expect(rail.getByRole('button', { name: /^第 10 条提问/ })).toHaveAttribute('aria-current', 'location');
  const first = rail.getByRole('button', { name: /^第 1 条提问/ });
  await first.hover();
  await expect(page.getByRole('tooltip')).toContainText('第 1 个任务');
  await first.click();
  await expect(first).toHaveAttribute('aria-current', 'location');
  await expect.poll(() => page.locator('.chat-scroll').evaluate(element => element.scrollTop)).toBeLessThan(80);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await rail.getByRole('button', { name: /^第 5 条提问/ }).click();
  await expect(rail.getByRole('button', { name: /^第 5 条提问/ })).toHaveAttribute('aria-current', 'location');
  await rail.getByRole('button', { name: /^第 5 条提问/ }).hover();
  await page.screenshot({ path: testInfo.outputPath('conversation-navigation.png'), fullPage: true });
  await page.getByRole('button', { name: '回到最新' }).click();
  await expect(rail.getByRole('button', { name: /^第 10 条提问/ })).toHaveAttribute('aria-current', 'location');
  await page.getByRole('button', { name: '会话操作：梳理会话与流式消息流程' }).click();
  await page.screenshot({ path: testInfo.outputPath('conversation-actions.png'), fullPage: true });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '外观主题' }).click();
  await page.getByRole('menuitemradio', { name: /^深色/ }).click();
  await page.getByRole('button', { name: '会话操作：梳理会话与流式消息流程' }).click();
  await page.screenshot({ path: testInfo.outputPath('conversation-actions-dark.png'), fullPage: true });
  expect(fixture.errors).toEqual([]);
});

test('failed pinning stays visible inside history and does not change local state', async ({ page }) => {
  const fixture = await workspace(page, { rejectPreferences: true });
  await page.getByRole('button', { name: '历史会话', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '历史会话', exact: true });
  await dialog.getByRole('button', { name: '会话操作：新会话', exact: true }).click();
  await page.getByRole('menuitem', { name: '置顶会话' }).click();
  await expect(dialog.getByRole('alert')).toContainText('保存偏好暂时失败');
  await expect(dialog.getByLabel('已置顶会话')).toHaveCount(0);
  await expect(dialog.locator('.history-row')).toHaveCount(3);
  expect(fixture.errors).toEqual([]);
});

test('a large conversation rail scrolls independently and supports keyboard navigation', async ({ page }) => {
  const fixture = await workspace(page, { manyTurns: true, turnCount: 60 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  const rail = page.getByRole('navigation', { name: '对话定位' });
  const last = rail.getByRole('button', { name: /^第 60 条提问/ });
  await expect(last).toHaveAttribute('aria-current', 'location');
  await expect(last).toBeInViewport();
  await last.focus();
  await page.keyboard.press('Home');
  const first = rail.getByRole('button', { name: /^第 1 条提问/ });
  await expect(first).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(first).toHaveAttribute('aria-current', 'location');
  await expect(first).toBeInViewport();
  await expect.poll(() => page.locator('.chat-scroll').evaluate(element => element.scrollTop)).toBeLessThan(80);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  expect(fixture.errors).toEqual([]);
});

test('loading earlier turns preserves the scroll anchor and adds navigation marks on mobile', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const fixture = await workspace(page, { manyTurns: true, paged: true });
  await page.getByRole('button', { name: '打开侧栏' }).click();
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  const rail = page.getByRole('navigation', { name: '对话定位' });
  await expect(rail.locator('.message-nav-mark')).toHaveCount(8);
  await rail.getByRole('button', { name: /^第 1 条提问/ }).click();
  await expect.poll(() => page.locator('.chat-scroll').evaluate(element => element.scrollTop)).toBeLessThan(140);
  const anchor = page.locator('[data-message-id="prompt-3"]');
  const top = await anchor.evaluate(element => element.getBoundingClientRect().top);
  await rail.getByRole('button', { name: '加载更早的对话定位' }).click();
  await expect(rail.locator('.message-nav-mark')).toHaveCount(10);
  await expect.poll(() => anchor.evaluate(element => element.getBoundingClientRect().top)).toBeCloseTo(top, 0);
  await expect(rail.getByRole('button', { name: /^第 3 条提问/ })).toHaveAttribute('aria-current', 'location');
  await rail.getByRole('button', { name: /^第 1 条提问/ }).click();
  await expect(rail.getByRole('button', { name: /^第 1 条提问/ })).toHaveAttribute('aria-current', 'location');
  await expect.poll(() => page.locator('.chat-scroll').evaluate(element => element.scrollTop)).toBeLessThan(80);
  await page.screenshot({ path: testInfo.outputPath('mobile-navigation.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  expect(fixture.errors).toEqual([]);
});

test('a missing session disappears on refresh and a long conversation has a recoverable message window', async ({ page }) => {
  const fixture = await workspace(page);
  const messages: DisplayMessage[] = Array.from({ length: 600 }, (_, index) => ({ id: `long-${index}`, sessionId: 'review', role: 'user', createdAt: '', blocks: [{ id: `long-text-${index}`, kind: 'text', text: `历史问题 ${index}` }] }));
  await page.route('**/api/sessions/review/messages*', async route => {
    const before = new URL(route.request().url()).searchParams.get('before');
    const end = before ? messages.findIndex(message => message.id === before) : messages.length;
    const start = Math.max(0, end - 100);
    await route.fulfill({ json: { messages: messages.slice(start, end), hasMore: start > 0, offset: messages.length - start, total: messages.length, run: null } });
  });
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  await expect(page.locator('.message')).toHaveCount(100);
  for (const count of [200, 300, 300]) {
    await page.getByRole('button', { name: '加载更早消息', exact: true }).click();
    await expect(page.locator('.message')).toHaveCount(count);
  }
  await expect(page.locator('[data-message-id="long-200"]')).toBeVisible();
  await page.getByRole('button', { name: '回到最新', exact: true }).click();
  await expect(page.locator('.message')).toHaveCount(100);
  await expect(page.locator('[data-message-id="long-599"]')).toBeVisible();
  fixture.sessions.splice(fixture.sessions.findIndex(session => session.id === 'review'), 1);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true })).toHaveCount(0);
  await expect(page.locator('.message')).toHaveCount(0);
  expect(fixture.errors).toEqual([]);
});

test('theme follows system changes by default and manual preference persists', async ({ page }, testInfo) => {
  await page.emulateMedia({ colorScheme: 'light' });
  const fixture = await workspace(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'system');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('.sidebar-footer')).toContainText('Arvin 工作台');
  await expect(page.locator('.sidebar-footer')).not.toContainText('环境变量');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.screenshot({ path: testInfo.outputPath('system-dark.png'), fullPage: true });
  await page.getByRole('button', { name: '外观主题' }).click();
  await expect(page.getByRole('menuitemradio', { name: /^跟随系统/ })).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({ path: testInfo.outputPath('theme-menu.png'), fullPage: true });
  await page.getByRole('menuitemradio', { name: /^浅色/ }).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('html')).toHaveAttribute('data-theme-preference', 'light');
  await page.getByRole('button', { name: '外观主题' }).click();
  await page.getByRole('menuitemradio', { name: /^跟随系统/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(fixture.errors).toEqual([]);
});

test('correlated task startup acknowledges a send even when the acknowledgement frame is missing', async ({ page }) => {
  const fixture = await workspace(page, { omitAck: true });
  await page.clock.install();
  const input = page.getByRole('combobox', { name: '消息输入' });
  await input.fill('已经运行就不应该报确认超时');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  await expect(input).toHaveValue('');
  await page.clock.fastForward(16_000);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.send-status-banner')).toHaveCount(0);
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(1);
  expect(fixture.errors).toEqual([]);
});

test('slow confirmation reconciles the exact request over HTTP without resending', async ({ page }) => {
  const fixture = await workspace(page, { omitAck: true, omitEvents: true });
  await page.clock.install();
  const input = page.getByRole('combobox', { name: '消息输入' });
  await input.fill('核对任务是否已经启动');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect.poll(() => fixture.runs.get('new')?.isRunning).toBe(true);
  await page.clock.fastForward(16_000);
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  await expect(input).toHaveValue('');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.send-status-banner')).toHaveCount(0);
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(1);
  expect(fixture.errors).toEqual([]);
});

test('uncertain sends preserve drafts, ignore unrelated runs and reconcile late receipts', async ({ page }, testInfo) => {
  const fixture = await workspace(page, { unknownSend: true });
  await page.clock.install();
  const input = page.getByRole('combobox', { name: '消息输入' });
  await input.fill('不能丢失这一条草稿');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect.poll(() => fixture.commands.filter(command => command.type === 'chat.send').length).toBe(1);
  const command = fixture.commands.find(command => command.type === 'chat.send')!;
  if (command.type !== 'chat.send') throw new Error('Expected send command');
  fixture.runs.set('new', { requestId: 'unrelated-request', runId: 'unrelated', isRunning: true, lastSeq: 0 });
  await page.clock.fastForward(16_000);
  await expect(page.locator('.send-status-banner')).toContainText('不代表执行失败');
  await expect(input).toHaveValue('不能丢失这一条草稿');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: '检查发送状态' }).click();
  await expect(page.getByRole('button', { name: '检查发送状态' })).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('unconfirmed-send.png'), fullPage: true });
  await input.fill('确认期间写下的新问题也要保留');
  fixture.send({ type: 'chat.accepted', requestId: command.requestId, session: fixture.sessions.find(item => item.id === 'other')! });
  await expect(page.locator('.send-status-banner')).toBeVisible();
  fixture.send({ type: 'chat.accepted', requestId: command.requestId, session: fixture.sessions.find(item => item.id === 'new')! });
  await expect(page.locator('.send-status-banner')).toHaveCount(0);
  await expect(input).toHaveValue('确认期间写下的新问题也要保留');
  expect(fixture.commands.filter(item => item.type === 'chat.send')).toHaveLength(1);
  expect(fixture.errors).toEqual([]);
});

test('HTTP reconciliation also confirms a request that has already finished', async ({ page }) => {
  const fixture = await workspace(page, { omitAck: true, omitEvents: true });
  await page.clock.install();
  const input = page.getByRole('combobox', { name: '消息输入' });
  await input.fill('很快完成的任务也要正确确认');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect.poll(() => fixture.runs.has('new')).toBe(true);
  fixture.runs.get('new')!.isRunning = false;
  await page.clock.fastForward(16_000);
  await expect(input).toHaveValue('');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.send-status-banner')).toHaveCount(0);
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(1);
  expect(fixture.errors).toEqual([]);
});
