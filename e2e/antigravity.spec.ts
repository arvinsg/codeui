import { expect, test, type Page } from '@playwright/test';
import type { ClientCommand, GatewayConnection, ModelProfile, SessionSummary } from '../shared/types';

const gemini: ModelProfile = { name: '公司 Gemini', engine: 'antigravity', connection: 'openai', environment: [{ key: 'AGY_LLM_GATEWAY_URL', secret: true, unset: false }, { key: 'AGY_LLM_GATEWAY_API_KEY', secret: true, unset: false }, { key: 'AGY_LLM_GATEWAY_MODELS', value: 'ep-first-model', secret: false, unset: false }] };
async function fixture(page: Page, agentSession = false, sessionPatch: Partial<SessionSummary> = {}, connection: GatewayConnection = 'openai') {
  const profiles: ModelProfile[] = [{ name: 'Claude', environment: [] }, { ...gemini, connection }];
  const settings = { profile: agentSession ? gemini.name : 'Claude', effort: 'default', permissionMode: 'default' };
  const session: SessionSummary = { id: 'existing', engine: agentSession ? 'antigravity' : 'claude', projectId: 'project', scope: 'project', projectName: 'Example', title: '原有任务', pinned: false, createdAt: '', updatedAt: '', hasTranscript: true, ...settings, permissionMode: 'default', ...sessionPatch };
  const commands: ClientCommand[] = [];
  const saves: any[] = [];
  const settingsSaves: any[] = [];
  const sessions = [session];
  let dailySettings = { ...settings };
  let checks = 0;
  await page.route('**/api/**', async route => {
    const request = route.request(); const pathname = new URL(request.url()).pathname;
    let body: unknown = {};
    if (pathname === '/api/auth/status') body = { enabled: false, authenticated: true, expiresAt: null };
    else if (pathname === '/api/profiles') {
      if (request.method() === 'POST') {
        const input = request.postDataJSON(); saves.push(input);
        const previous = profiles.find(profile => profile.name === input.previousName);
        const changed = Object.entries(input.env).map(([key, value]) => ({ key, secret: key !== 'AGY_LLM_GATEWAY_MODELS', unset: false, ...(key === 'AGY_LLM_GATEWAY_MODELS' ? { value } : {}) }));
        const result = { name: input.name, engine: input.engine, connection: input.connection, environment: [...(previous?.environment || []).filter(field => !changed.some(change => change.key === field.key)), ...changed] };
        if (previous) profiles.splice(profiles.indexOf(previous), 1, result as ModelProfile); else profiles.push(result as ModelProfile);
        body = { profile: result };
      } else body = { profiles, defaultProfile: 'Claude' };
    } else if (pathname.endsWith('/check')) { checks += 1; body = { version: 'test', loadSession: true, model: 'ep-first-model', modes: ['default', 'plan'], message: '检查通过；未发送模型请求' }; }
    else if (pathname === '/api/projects') body = { projects: [{ id: 'project', path: '/workspace/project', name: 'Example', pinned: false }] };
    else if (pathname === '/api/sessions' || pathname === '/api/projects/project/sessions') body = { sessions };
    else if (pathname.startsWith('/api/sessions/') && request.method() === 'PATCH') {
      const target = sessions.find(item => item.id === pathname.split('/')[3])!;
      const input = request.postDataJSON();
      Object.assign(target, input, input.lastProfile ? { profile: input.lastProfile, configurationError: undefined } : {});
      body = { session: target };
    }
    else if (pathname.startsWith('/api/settings/')) {
      if (request.method() === 'PATCH') { dailySettings = request.postDataJSON(); settingsSaves.push({ target: pathname, ...dailySettings }); }
      body = { settings: pathname.endsWith('/daily') ? dailySettings : settings };
    }
    else if (pathname === '/api/daily/sessions') { const created: SessionSummary = { ...session, ...dailySettings, permissionMode: 'default', id: `daily-${sessions.length}`, engine: undefined, scope: 'daily', projectId: null, title: '新会话', hasTranscript: false, isEmpty: true }; sessions.push(created); body = { session: created }; }
    else if (pathname === '/api/runs') body = { runs: [] };
    else if (pathname.endsWith('/run')) body = { session, run: null };
    else if (pathname.includes('/messages')) body = { messages: [{ id: 'old-answer', sessionId: session.id, role: 'assistant', createdAt: '', blocks: [{ id: 'old-text', kind: 'text', text: '原有上下文保留在这里' }] }], total: 1, hasMore: false, offset: 0, run: null };
    else if (pathname === '/api/prompt-history') body = { history: [] };
    await route.fulfill({ json: body });
  });
  await page.routeWebSocket('**/ws', socket => { socket.onMessage(message => { const command = JSON.parse(String(message)); commands.push(command); if (command.type === 'chat.send') socket.send(JSON.stringify({ type: 'chat.accepted', requestId: command.requestId, session: sessions.find(item => item.id === command.sessionId) })); }); });
  await page.goto('/');
  await expect(page.getByRole('combobox', { name: '消息输入' })).toBeEnabled();
  return { commands, saves, settingsSaves, checks: () => checks };
}

test('Antigravity sessions support Markdown export even though native forks are disabled', async ({ page }) => {
  const server = await fixture(page, true);
  await page.route('**/api/sessions/existing/export', route => route.fulfill({ contentType: 'text/markdown', body: '# Gemini 会话\n\n用户问题与助手答案' }));
  await page.getByRole('button', { name: '会话操作：原有任务' }).click();
  await expect(page.getByRole('menuitem', { name: '创建分支' })).toBeDisabled();
  await expect(page.getByRole('menuitem', { name: '导出 Markdown' })).toBeEnabled();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: '导出 Markdown' }).click();
  expect((await download).suggestedFilename()).toBe('conversation.md');
  expect(server.commands.some(command => command.type === 'chat.send')).toBe(false);
});

test('defaults a new Antigravity model to direct OpenAI with only three gateway fields', async ({ page }, testInfo) => {
  const server = await fixture(page);
  await page.setViewportSize({ width: 390, height: 844 }); await page.emulateMedia({ colorScheme: 'dark' });
  await page.getByRole('button', { name: '打开侧栏' }).click();
  await page.getByRole('button', { name: '工作台设置' }).click();
  await page.getByRole('button', { name: '添加模型', exact: true }).click();
  await page.getByLabel('模型名称', { exact: true }).fill('Gemini 新模型');
  await page.getByRole('combobox', { name: '执行引擎', exact: true }).selectOption('antigravity');
  await page.getByLabel('网关地址', { exact: true }).fill('https://gateway.example/api/gateway');
  await page.getByLabel('API Key', { exact: true }).fill('e2e-not-a-real-key');
  await page.getByLabel('模型 ID', { exact: true }).fill('ep-next-model');
  await expect(page.getByRole('combobox', { name: '连接方式', exact: true })).toHaveValue('openai-direct');
  await expect(page.locator('.gateway-conversion')).toContainText('不启动本地转换');
  await expect(page.getByRole('combobox', { name: '连接方式', exact: true }).getByRole('option')).toHaveCount(3);
  await expect(page.getByText('添加变量', { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('gemini-settings-mobile.png'), fullPage: true });
  await page.getByRole('button', { name: '保存模型', exact: true }).click();
  await expect.poll(() => server.saves.length).toBe(1);
  expect(server.saves[0]).toMatchObject({ engine: 'antigravity', connection: 'openai-direct', env: { AGY_LLM_GATEWAY_MODELS: 'ep-next-model' } });
  await page.locator('.connection-profile', { hasText: 'Gemini 新模型' }).getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page.getByLabel('API Key', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('模型 ID', { exact: true })).toHaveValue('ep-next-model');
  await expect(page.getByRole('combobox', { name: '连接方式', exact: true })).toHaveValue('openai-direct');
  await page.getByRole('button', { name: '检查已保存配置' }).click();
  await expect(page.locator('.settings-success')).toContainText('未发送模型请求');
  expect(server.checks()).toBe(1);
  expect(server.commands.some(command => command.type === 'chat.send')).toBe(false);
});

for (const connection of ['genai', 'openai-direct'] as const) test(`switches a legacy model to ${connection} with consent and preserves credentials`, async ({ page }) => {
  const server = await fixture(page, true);
  await expect(page.getByRole('note')).toContainText('不提供原生 Google 搜索');
  await page.getByRole('button', { name: '工作台设置' }).click();
  await page.locator('.connection-profile', { hasText: '公司 Gemini' }).getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '连接方式', exact: true })).toHaveValue('openai');
  await expect(page.locator('.gateway-conversion')).toContainText('保留旧连接方式');
  await page.getByRole('combobox', { name: '连接方式', exact: true }).selectOption(connection);
  await expect(page.locator('.gateway-conversion')).toContainText('不启动本地转换');
  await expect(page.getByRole('button', { name: '保存模型', exact: true })).toBeDisabled();
  await page.getByRole('checkbox', { name: '我知道修改服务地址可能将已有上下文发送给新的服务商' }).check();
  await page.getByRole('button', { name: '保存模型', exact: true }).click();
  await expect.poll(() => server.saves.length).toBe(1);
  expect(server.saves[0]).toMatchObject({ previousName: '公司 Gemini', connection, env: {}, removeKeys: [], confirmProviderChange: true });
  await expect(page.locator('.connection-profile', { hasText: '公司 Gemini' })).toContainText(connection === 'genai' ? 'Gemini 原生直连' : 'OpenAI 兼容直连');
  await page.locator('.connection-profile', { hasText: '公司 Gemini' }).getByRole('button', { name: '编辑', exact: true }).click();
  await expect(page.getByRole('combobox', { name: '连接方式', exact: true })).toHaveValue(connection);
  await page.getByRole('button', { name: '关闭设置' }).click();
  if (connection === 'genai') await expect(page.getByRole('note')).toHaveCount(0);
  else await expect(page.getByRole('note')).toContainText('OpenAI 兼容直连，不使用内置转换');
});

test('offers Gemini in a new daily conversation and sends through the selected agent', async ({ page }) => {
  const server = await fixture(page, false, {}, 'openai-direct');
  await page.getByRole('tab', { name: '日常', exact: true }).click();
  await page.getByRole('button', { name: '新建日常会话', exact: true }).click();
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await page.getByRole('menuitemradio', { name: /公司 Gemini/ }).click();
  await expect(page.getByRole('dialog', { name: '切换执行引擎' })).toHaveCount(0);
  await expect(page.locator('.topbar-title')).toContainText('Antigravity');
  await expect(page.getByRole('note')).toHaveCount(0);
  await expect(page.locator('.composer-options')).not.toContainText('标准权限');
  await page.getByRole('combobox', { name: '消息输入' }).fill('解释一下什么是彩虹');
  await page.getByRole('button', { name: '发送消息' }).click();
  await expect.poll(() => server.commands.filter(command => command.type === 'chat.send').length).toBe(1);
  expect(server.commands.find(command => command.type === 'chat.send')).toMatchObject({ sessionId: 'daily-1', profile: '公司 Gemini', effort: 'default', text: '解释一下什么是彩虹' });
});

test('saves Gemini as the daily default while keeping tools disabled', async ({ page }) => {
  const server = await fixture(page);
  await page.getByRole('button', { name: '工作台设置' }).click();
  await page.getByRole('tab', { name: '日常默认', exact: true }).click();
  await page.getByRole('combobox', { name: '模型', exact: true }).selectOption('公司 Gemini');
  await expect(page.getByRole('combobox', { name: '推理强度', exact: true })).toBeDisabled();
  await expect(page.getByRole('combobox', { name: '权限', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '保存默认配置' }).click();
  await expect.poll(() => server.settingsSaves.length).toBe(1);
  expect(server.settingsSaves[0]).toMatchObject({ target: '/api/settings/daily', profile: '公司 Gemini', effort: 'default', permissionMode: 'default' });
  await page.getByRole('button', { name: '关闭设置' }).click();
  await page.getByRole('tab', { name: '日常', exact: true }).click();
  await page.getByRole('button', { name: '新建日常会话', exact: true }).click();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toContainText('公司 Gemini');
});

test('switching engines explicitly opens a draft and never moves history or aborts the original task', async ({ page }) => {
  const server = await fixture(page);
  await page.getByRole('combobox', { name: '消息输入' }).fill('下一项任务');
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await page.getByRole('menuitemradio', { name: /公司 Gemini/ }).click();
  await expect(page.getByRole('dialog', { name: '切换执行引擎' })).toBeVisible();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByText('原有上下文保留在这里')).toBeVisible();
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('下一项任务');
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await page.getByRole('menuitemradio', { name: /公司 Gemini/ }).click();
  await page.getByRole('button', { name: '新建会话并选择模型' }).click();
  await expect(page.getByRole('button', { name: '模型与推理强度' })).toContainText('公司 Gemini');
  await expect(page.getByRole('combobox', { name: '消息输入' })).toHaveValue('下一项任务');
  await expect(page.getByText('原有上下文保留在这里')).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('arvin-drafts') || '{}').existing)).toBe('下一项任务');
  expect(server.commands.some(command => ['chat.send', 'chat.abort'].includes(command.type))).toBe(false);
});

test('does not offer unsupported effort or native forks for an Antigravity conversation', async ({ page }) => {
  await fixture(page, true);
  await page.getByRole('button', { name: '模型与推理强度' }).click();
  await expect(page.getByRole('menuitemradio', { name: '高', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '会话操作：原有任务' }).click();
  await expect(page.getByRole('menuitem', { name: '创建分支' })).toBeDisabled();
});

for (const warning of [
  { text: '此会话的执行引擎与所选模型不匹配，请选择同引擎模型或新建会话', resolved: true },
  { text: '配置文件不可读', resolved: false },
]) {
  test(`explicit compatible selection only resolves an engine warning: ${warning.resolved}`, async ({ page }) => {
    await fixture(page, true, { profile: 'Claude', configurationError: warning.text });
    await expect(page.locator('.configuration-warning')).toContainText(warning.text);
    await page.getByRole('button', { name: '模型与推理强度' }).click();
    await page.getByRole('menuitemradio', { name: /公司 Gemini/ }).click();
    await expect(page.locator('.configuration-warning')).toHaveCount(warning.resolved ? 0 : 1);
    await expect(page.getByRole('dialog', { name: '切换执行引擎' })).toHaveCount(0);
  });
}
