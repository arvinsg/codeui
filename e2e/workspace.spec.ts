import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import type { ClientCommand, ModelProfile, DisplayMessage, RunEvent, RunSnapshot, ServerFrame, SessionSummary, SettingsView } from '../shared/types';

async function workspace(page: Page, options: { rejectSend?: boolean; activeRun?: boolean; disconnectOnSend?: boolean; rejectPreferences?: boolean; manySessions?: boolean; manyTurns?: boolean; turnCount?: number; paged?: boolean; omitAck?: boolean; omitEvents?: boolean; unknownSend?: boolean } = {}) {
  const projects = [{ id: 'alpha', name: 'arvinui', path: '/workspace/arvinui', pinned: false }, { id: 'beta', name: 'design-system', path: '/workspace/design-system', pinned: false }];
  const session = (id: string, projectId: string | null, title: string): SessionSummary => ({ id, projectId, scope: projectId ? 'project' : 'daily', title, pinned: false, profile: '默认模型', effort: 'default', permissionMode: 'default', createdAt: '2026-11-28T07:00:00Z', updatedAt: '2026-11-28T07:00:00Z', projectName: projects.find(project => project.id === projectId)?.name || '日常会话', hasTranscript: id === 'review' });
  const profiles: ModelProfile[] = [{ name: '默认模型', environment: [] }, { name: 'gateway-model', environment: [] }];
  const defaults: Record<string, SettingsView> = { global: { profile: '默认模型', effort: 'default', permissionMode: 'default' } };
  const settings = (key: string): SettingsView => {
    const value = { ...(defaults[key] || defaults.global), ...(key === 'daily' ? { permissionMode: 'default' as const } : {}) };
    if (!profiles.some(profile => profile.name === value.profile)) value.profile = defaults.global.profile;
    return value;
  };
  const summary = (item: SessionSummary): SessionSummary => ({ ...item, projectName: projects.find(project => project.id === item.projectId)?.name || '日常会话', ...settings(item.projectId || 'daily'), ...(profiles.length ? {} : { configurationError: '请先在左下角设置中添加并选择模型' }) });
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
    if (pathname === '/api/auth/status') body = { enabled: false, authenticated: true, expiresAt: null };
    else if (pathname === '/api/storage') body = { configurationPath: '/home/test/.arvinui/config.json', statePath: '/home/test/.arvinui/state.json', transcriptDirectory: '/home/test/.claude/projects', dailyDirectory: '/home/test/.arvinui/daily' };
    else if (pathname === '/api/profiles') {
      if (request.method() === 'POST') {
        const input = request.postDataJSON();
        const index = profiles.findIndex(item => item.name === input.previousName);
        const old = profiles[index];
        const environment = (old?.environment || []).filter(field => !input.removeKeys?.includes(field.key) && !(field.key in input.env));
        const profile: ModelProfile = { name: input.name, environment: [...environment, ...Object.entries(input.env).map(([key, value]) => ({ key, secret: true, unset: value === null }))] };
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
    else if (pathname === '/api/runs') body = { runs: [...runs.entries()].filter(([, run]) => run.isRunning).map(([sessionId, run]) => ({ sessionId, runId: run.runId, lastSeq: run.lastSeq, isRunning: true })) };
    else if (pathname.endsWith('/run')) { const id = pathname.split('/')[3]; body = { session: sessions.find(item => item.id === id), run: runs.get(id) || null }; }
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
      const input = request.postDataJSON();
      Object.assign(target, input);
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
        Object.assign(target, { title: command.title || target.title, isEmpty: false });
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
        run.lastSeq += 1;
        send({ type: 'event', event: { sessionId: command.sessionId, runId: run.runId, seq: run.lastSeq, type: 'run.finished', payload: { success: true } } });
      }
    });
  });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await expect.poll(() => connectionCount).toBeGreaterThan(0);
  await expect(page.locator('.connection-banner')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: '消息输入' })).toBeEnabled();
  return { commands, createdProjects, errors, send, runs, sessions, profiles, defaults, projects, get connectionCount() { return connectionCount; }, get historyRequests() { return historyRequests; }, emit: (event: RunEvent) => send({ type: 'event', event }) };
}

async function openProjectSettings(page: Page) {
  await page.getByRole('button', { name: '工作台设置' }).click();
  await page.getByRole('tab', { name: '项目设置', exact: true }).click();
}

test('desktop workspace, saved drafts, themes and keyboard navigation', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  await expect(page.getByRole('heading', { name: '今天，想构建什么？' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('desktop-light.png'), fullPage: true });
  await page.getByRole('button', { name: '了解这个项目' }).click();
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue(/请先阅读这个项目/);
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(0);
  await page.reload();
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue(/请先阅读这个项目/);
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
  await expect(page.locator('.brand')).toHaveText('Arvin');
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/favicon.svg?v=2');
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
  await expect(page.getByRole('textbox', { name: '消息输入' })).toBeFocused();
  await page.getByRole('textbox', { name: '消息输入' }).fill('未发送的项目草稿');
  for (let click = 0; click < 3; click++) await page.getByRole('button', { name: '新建对话', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue('未发送的项目草稿');
  await expect(page.getByRole('textbox', { name: '消息输入' })).toBeFocused();
  await expect(page.locator('.session-row')).toHaveCount(rows);
  await page.reload();
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue('未发送的项目草稿');
  await page.getByRole('button', { name: '刷新 Claude 历史' }).click();
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue('未发送的项目草稿');
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue('未发送的项目草稿');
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
  const input = page.getByRole('textbox', { name: '消息输入' });
  await input.fill('第一条真正发送的消息');
  await input.press('Enter');
  await expect.poll(() => creates).toBe(1);
  await input.press('Enter');
  await expect(page.getByRole('button', { name: '发送消息' })).toBeDisabled();
  await input.fill('发送等待期间继续写的内容');
  release();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue('发送等待期间继续写的内容');
  await expect(page.getByRole('button', { name: '第一条真正发送的消息', exact: true })).toBeVisible();
  expect(fixture.createdProjects).toEqual(['alpha']);
  expect(fixture.commands.filter(command => command.type === 'chat.send')).toHaveLength(1);
  expect(fixture.commands.find(command => command.type === 'chat.send')).toMatchObject({ sessionId: 'created-3', profile: 'gateway-model', effort: 'high', permissionMode: 'plan', text: '第一条真正发送的消息' });
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toHaveText('gateway-model · High');
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('计划模式 · 临时');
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
  await page.getByRole('textbox', { name: '消息输入' }).fill('第一个项目的草稿');
  await page.getByRole('button', { name: '项目操作：design-system' }).click();
  await page.getByRole('menuitem', { name: '新建对话', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue('');
  await page.getByRole('textbox', { name: '消息输入' }).fill('第二个项目的草稿');
  await page.reload();
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue('第二个项目的草稿');
  await page.getByRole('button', { name: '项目操作：arvinui' }).click();
  await page.getByRole('menuitem', { name: '新建对话', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue('第一个项目的草稿');
  expect(fixture.createdProjects).toEqual([]);
  expect(fixture.sessions).toHaveLength(3);
});

test('a rejected first send retains its draft and retry does not create another session', async ({ page }) => {
  const fixture = await workspace(page, { rejectSend: true });
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  await page.getByRole('textbox', { name: '消息输入' }).fill('模型报错也不能丢草稿');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('alert')).toContainText('模型不可用');
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue('模型报错也不能丢草稿');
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
  await page.getByRole('textbox', { name: '消息输入' }).fill('在后台开始新对话');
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
  await page.getByRole('textbox', { name: '消息输入' }).fill('项目草稿，不应带到日常');
  await page.getByRole('tab', { name: '日常', exact: true }).click();
  await expect(page.getByRole('heading', { name: '随时聊，不必先选项目。' })).toBeVisible();
  await page.getByRole('button', { name: '新建日常会话', exact: true }).click();
  await expect(page.getByRole('heading', { name: '今天，想聊点什么？' })).toBeVisible();
  await expect(page.getByRole('button', { name: '权限模式', exact: true })).toHaveCount(0);
  await expect(page.getByText('无文件、终端和联网工具', { exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: '消息输入' }).fill('日常问题草稿');
  await page.reload();
  await expect(page.getByRole('tab', { name: '日常', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue('日常问题草稿');
  await page.screenshot({ path: testInfo.outputPath('daily-light.png'), fullPage: true });
  await page.getByRole('button', { name: '工作台设置' }).click();
  await page.getByRole('tab', { name: '日常默认', exact: true }).click();
  await expect(page.getByRole('tab', { name: '当前会话', exact: true })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: '权限', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '关闭设置' }).click();
  await page.getByRole('tab', { name: '项目', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue('项目草稿，不应带到日常');
  await page.getByRole('tab', { name: '日常', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue('日常问题草稿');
  expect(fixture.sessions.filter(session => session.projectId === null)).toHaveLength(0);
  expect(fixture.errors).toEqual([]);
});

test('an outdated backend daily route shows restart guidance and can recover after restart', async ({ page }) => {
  const fixture = await workspace(page);
  await page.getByRole('textbox', { name: '消息输入' }).fill('保留原项目草稿');
  let createRequests = 0;
  await page.route('**/api/daily/sessions', async route => {
    createRequests += 1;
    await route.fulfill({ status: 404, contentType: 'text/html', body: '<html>Cannot POST /api/daily/sessions</html>' });
  });
  await page.getByRole('tab', { name: '日常', exact: true }).click();
  await page.getByRole('button', { name: '新建日常会话', exact: true }).click();
  expect(createRequests).toBe(0);
  await page.getByRole('textbox', { name: '消息输入' }).fill('保留未发送的日常问题');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('alert')).toContainText('当前后端未提供 /api/daily/sessions 接口');
  await expect(page.getByRole('alert')).toContainText('停止并重新启动后端');
  expect(createRequests).toBe(1);
  expect(fixture.sessions.filter(session => session.projectId === null)).toHaveLength(0);
  await expect(page.getByRole('button', { name: '新建日常会话', exact: true })).toBeEnabled();
  await page.unroute('**/api/daily/sessions');
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue('保留未发送的日常问题');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.getByRole('tab', { name: '项目', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue('保留原项目草稿');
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
  await expect(page.getByRole('textbox', { name: '消息输入' })).toBeEnabled();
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

test('temporary session permissions survive turns but not switching or reload, and never write preferences', async ({ page }) => {
  const fixture = await workspace(page);
  const mutations: string[] = [];
  page.on('request', request => { if (['PATCH', 'POST', 'DELETE'].includes(request.method())) mutations.push(request.url()); });
  const defaultsBefore = JSON.stringify(fixture.defaults);
  await page.getByRole('button', { name: '会话访问权限' }).click();
  await page.getByRole('menuitemradio', { name: /^计划模式 / }).click();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('计划模式 · 临时');
  for (const text of ['临时权限检查', '保持临时权限']) {
    await page.getByRole('textbox', { name: '消息输入' }).fill(text);
    await page.getByRole('button', { name: '发送消息' }).click();
    await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
    expect(fixture.commands.filter(command => command.type === 'chat.send').at(-1)).toMatchObject({ permissionMode: 'plan' });
    await page.getByRole('button', { name: '停止任务' }).click();
    await expect(page.getByRole('button', { name: '发送消息' })).toBeVisible();
  }
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('标准权限');
  await page.getByRole('button', { name: '临时权限检查', exact: true }).click();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('标准权限');
  await page.getByRole('button', { name: '会话访问权限' }).click();
  await page.getByRole('menuitemradio', { name: /^自动编辑 / }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('标准权限');
  expect(mutations).toEqual([]);
  expect(JSON.stringify(fixture.defaults)).toBe(defaultsBefore);
  expect(fixture.sessions.every(session => session.permissionMode === 'default')).toBe(true);
  expect(fixture.errors).toEqual([]);
});

test('temporary full access needs consent, cancellation is safe and later turns do not re-prompt', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  await page.getByRole('textbox', { name: '消息输入' }).fill('保留权限草稿');
  await page.getByRole('button', { name: '会话访问权限' }).click();
  await page.getByRole('menuitemradio', { name: /^完全访问 / }).click();
  await expect(page.getByRole('button', { name: '开启完全访问', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('标准权限');
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue('保留权限草稿');
  await page.getByRole('button', { name: '会话访问权限' }).click();
  await page.getByRole('menuitemradio', { name: /^完全访问 / }).click();
  await page.getByRole('checkbox', { name: '我理解风险，并允许当前打开的会话临时使用完全访问' }).check();
  await page.screenshot({ path: testInfo.outputPath('temporary-full-access.png'), fullPage: true });
  await page.getByRole('button', { name: '开启完全访问', exact: true }).click();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('完全访问 · 临时');
  await expect(page.getByText('完全访问已开启', { exact: false })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('full-access-without-banner.png'), fullPage: true });
  for (const text of ['确认后的临时完全访问', '连续一轮无需再次确认']) {
    await page.getByRole('textbox', { name: '消息输入' }).fill(text);
    await page.getByRole('button', { name: '发送消息' }).click();
    await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
    expect(fixture.commands.filter(command => command.type === 'chat.send').at(-1)).toMatchObject({ permissionMode: 'bypassPermissions', confirmFullAccess: true });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('完全访问 · 临时');
    await expect(page.getByText('完全访问已开启', { exact: false })).toHaveCount(0);
    await page.getByRole('button', { name: '停止任务' }).click();
    await expect(page.getByRole('button', { name: '发送消息' })).toBeVisible();
  }
  await page.getByRole('button', { name: '会话访问权限' }).click();
  await page.getByRole('menuitemradio', { name: /^标准权限 / }).click();
  await expect(page.getByText('完全访问已开启', { exact: false })).toHaveCount(0);
  await page.getByRole('textbox', { name: '消息输入' }).fill('下一轮限制权限');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  expect(fixture.commands.filter(command => command.type === 'chat.send').at(-1)).toMatchObject({ permissionMode: 'default' });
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
  await page.getByRole('textbox', { name: '消息输入' }).fill('显式降低权限');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  expect(fixture.commands.find(command => command.type === 'chat.send')).toMatchObject({ permissionMode: 'default' });
  await page.getByRole('button', { name: '停止任务' }).click();
  await page.getByRole('button', { name: '会话访问权限' }).click();
  await page.getByRole('menuitemradio', { name: /^跟随项目默认 / }).click();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveText('完全访问');
  await page.getByRole('textbox', { name: '消息输入' }).fill('使用项目默认权限');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  expect(fixture.commands.filter(command => command.type === 'chat.send').at(-1)).not.toHaveProperty('permissionMode');
  await page.getByRole('tab', { name: '日常', exact: true }).click();
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '消息输入' })).toBeEnabled();
  await expect(page.getByRole('button', { name: '会话访问权限' })).toHaveCount(0);
  await expect(page.getByText('完全访问已开启', { exact: false })).toHaveCount(0);
  await page.getByRole('textbox', { name: '消息输入' }).fill('日常问答不继承临时权限');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  expect(fixture.commands.filter(command => command.type === 'chat.send').at(-1)).not.toHaveProperty('permissionMode');
});

test('changing temporary permissions during a run preserves its pending approvals and affects only the next send', async ({ page }) => {
  const fixture = await workspace(page, { activeRun: true });
  await page.getByRole('button', { name: '会话访问权限' }).click();
  await page.getByRole('menuitemradio', { name: /^计划模式 / }).click();
  await expect(page.getByRole('region', { name: '工具权限确认' })).toBeVisible();
  await expect(page.getByText('断线前的分析已经恢复。')).toBeVisible();
  await expect(page.getByText('模型与权限切换在下一轮生效')).toBeVisible();
  expect(fixture.commands.filter(command => command.type === 'chat.abort')).toHaveLength(0);
  expect(fixture.runs.get('new')?.runId).toBe('active');
  await page.getByRole('button', { name: '停止任务' }).click();
  await page.getByRole('textbox', { name: '消息输入' }).fill('下一轮采用计划模式');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  expect(fixture.commands.find(command => command.type === 'chat.send')).toMatchObject({ permissionMode: 'plan' });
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
  await page.getByRole('checkbox', { name: '我理解风险，并允许当前打开的会话临时使用完全访问' }).check();
  await page.getByRole('button', { name: '开启完全访问', exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('permission-confirmation-mobile.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(permissions).toBeFocused();
  await expect(permissions).toHaveText('标准权限');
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
  await expect(page.getByRole('textbox', { name: '消息输入' })).toBeEnabled();
  const messages = await page.locator('.message').count();
  expect(messages).toBeGreaterThan(0);
  await page.getByRole('textbox', { name: '消息输入' }).fill('保留这个草稿');
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await expect(page.getByRole('menu').getByRole('group')).toHaveCount(2);
  await expect(page.getByRole('group', { name: '模型', exact: true })).toBeVisible();
  await expect(page.getByRole('group', { name: '推理强度', exact: true })).toBeVisible();
  await page.getByRole('menuitemradio', { name: '另一个模型', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toContainText('另一个模型');
  expect(fixture.sessions.find(session => session.id === 'review')!.profile).toBe('默认模型');
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue('保留这个草稿');
  await expect(page.locator('.message')).toHaveCount(messages);
  await page.reload();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toContainText('默认模型');
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await expect(page.getByRole('menuitemradio', { name: '另一个模型', exact: true })).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByRole('menuitemradio', { name: '默认模型', exact: true })).toHaveAttribute('aria-checked', 'true');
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
  await page.getByRole('textbox', { name: '消息输入' }).fill('在组件库开始新任务');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect.poll(() => fixture.createdProjects).toEqual(['beta']);
  expect(fixture.errors).toEqual([]);
});

test('a send is acknowledged once and stop remains available', async ({ page }) => {
  const fixture = await workspace(page);
  const input = page.getByRole('textbox', { name: '消息输入' });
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
  const input = page.getByRole('textbox', { name: '消息输入' });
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
  await page.getByRole('textbox', { name: '消息输入' }).fill('保留这个任务');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect.poll(() => fixture.commands.filter(command => command.type === 'chat.send').length).toBe(1);
  await expect.poll(() => fixture.connectionCount).toBeGreaterThan(connectionsBeforeSend);
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue('保留这个任务');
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

test('temporary model and effort choices last for this open conversation only', async ({ page }, testInfo) => {
  const fixture = await workspace(page);
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await page.screenshot({ path: testInfo.outputPath('model-menu.png'), fullPage: true });
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitemradio', { name: /gateway-model/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await page.getByRole('menuitemradio', { name: /^High / }).click();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toContainText('gateway-model · High');
  await page.getByRole('textbox', { name: '消息输入' }).fill('使用临时模型');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  expect(fixture.commands.find(command => command.type === 'chat.send')).toMatchObject({ profile: 'gateway-model', effort: 'high' });
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toContainText('gateway-model · High');
  await page.getByRole('button', { name: '停止任务' }).click();
  await page.getByRole('button', { name: '梳理会话与流式消息流程', exact: true }).click();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toHaveText('默认模型');
  await page.getByRole('button', { name: '使用临时模型', exact: true }).click();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toHaveText('默认模型');
  await page.reload();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toHaveText('默认模型');
});

test('model choices need no metadata writes and work even when metadata saves fail', async ({ page }) => {
  const fixture = await workspace(page, { rejectPreferences: true });
  let writes = 0;
  page.on('request', request => { if (request.method() === 'PATCH' && request.url().includes('/api/sessions/')) writes += 1; });
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await page.getByRole('menuitemradio', { name: 'gateway-model', exact: true }).click();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toContainText('gateway-model');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.getByRole('textbox', { name: '消息输入' }).fill('不用保存会话模型');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect(page.getByRole('button', { name: '停止任务' })).toBeVisible();
  expect(fixture.commands.find(command => command.type === 'chat.send')).toMatchObject({ profile: 'gateway-model' });
  expect(writes).toBe(0);
});

test('a failed pin does not block sending with unchanged model permissions', async ({ page }) => {
  const fixture = await workspace(page, { rejectPreferences: true });
  await page.getByRole('button', { name: '会话操作：新会话', exact: true }).click();
  await page.getByRole('menuitem', { name: '置顶会话', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('保存偏好暂时失败');
  await page.getByRole('textbox', { name: '消息输入' }).fill('正常发送，不更改权限');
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
  await page.getByRole('textbox', { name: '消息输入' }).fill('已删除模型后继续');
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
  await expect(page.getByRole('textbox', { name: '消息输入' })).toBeEnabled();
  const messages = await page.locator('.message').count();
  await page.getByRole('textbox', { name: '消息输入' }).fill('继续之前的问题');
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
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue('继续之前的问题');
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
  await expect(page.getByRole('textbox', { name: '消息输入' })).toBeEnabled();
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
  const composer = page.getByRole('textbox', { name: '消息输入' });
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
  await page.getByRole('textbox', { name: '消息输入' }).fill('移除不应该销毁草稿');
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
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveValue('移除不应该销毁草稿');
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
  await page.getByRole('textbox', { name: '消息输入' }).fill('菜单中新任务');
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
  const input = page.getByRole('textbox', { name: '消息输入' });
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
  const input = page.getByRole('textbox', { name: '消息输入' });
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
  const input = page.getByRole('textbox', { name: '消息输入' });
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
  const input = page.getByRole('textbox', { name: '消息输入' });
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
