import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import type { InstanceIdentity } from '../shared/types';

const token = 'browser-test-token-with-at-least-32-characters';

async function mockAuthentication(page: Page, available = true, instance: InstanceIdentity = { name: 'zero', kind: 'server' }) {
  let authenticated = false;
  let enabled = true;
  let online = available;
  let expiresAt = Date.now() + 7 * 86_400_000;
  let connection: WebSocketRoute | undefined;
  const privateRequests: string[] = [];
  const commands: unknown[] = [];
  let loginCount = 0;
  await page.route('**/api/**', async route => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/auth/status') {
      if (!online) { await route.fulfill({ status: 503, json: { error: '访问安全配置无效，请检查配置文件' } }); return; }
      if (expiresAt <= Date.now()) authenticated = false;
      await route.fulfill({ json: { enabled, authenticated: !enabled || authenticated, expiresAt: authenticated ? expiresAt : null, instance } });
    } else if (pathname === '/api/auth/login') {
      loginCount += 1;
      expect(request.headers()['x-arvin-request']).toBe('1');
      if (request.postDataJSON().token !== token) { await route.fulfill({ status: 401, json: { error: '访问 Token 不正确' } }); return; }
      authenticated = true;
      await route.fulfill({ json: { enabled, authenticated, expiresAt, instance } });
    } else if (pathname === '/api/auth/logout') {
      authenticated = false;
      await route.fulfill({ json: { ok: true } });
    } else {
      privateRequests.push(pathname);
      if (enabled && !authenticated) { await route.fulfill({ status: 401, json: { error: '请先登录工作台' } }); return; }
      const json = pathname === '/api/profiles' ? { profiles: [], defaultProfile: '' }
        : pathname === '/api/projects' ? { projects: [] }
          : pathname === '/api/sessions' ? { sessions: [] }
            : pathname === '/api/runs' ? { runs: [] }
              : pathname.startsWith('/api/settings/') ? { settings: { profile: '', effort: 'default', permissionMode: 'default' } }
                : { history: [] };
      await route.fulfill({ json });
    }
  });
  await page.routeWebSocket('**/ws', socket => { connection = socket; socket.onMessage(message => commands.push(JSON.parse(String(message)))); });
  return {
    privateRequests, commands, loginCount: () => loginCount,
    setAvailable: (value: boolean) => { online = value; },
    disable: () => { enabled = false; },
    expire: () => { authenticated = false; expiresAt = Date.now() - 1; connection?.close({ code: 4401, reason: '登录已失效' }); },
    renew: () => { expiresAt = Date.now() + 7 * 86_400_000; },
  };
}

async function signIn(page: Page) {
  await page.getByLabel('访问 Token', { exact: true }).fill(token);
  await page.getByRole('button', { name: '进入工作台' }).click();
  await expect(page.locator('.app-shell')).toBeVisible();
}

test('requires login before fetching private data and does not persist the access token in browser storage', async ({ page }, testInfo) => {
  const server = await mockAuthentication(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '登录 Arvin' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('login-desktop.png'), fullPage: true });
  expect(server.privateRequests).toEqual([]);
  await expect(page.getByLabel('访问 Token', { exact: true })).toHaveAttribute('type', 'password');
  await page.getByLabel('访问 Token', { exact: true }).fill('wrong-token');
  await page.getByRole('button', { name: '进入工作台' }).click();
  await expect(page.getByRole('alert')).toHaveText('访问 Token 不正确');
  expect(server.privateRequests).toEqual([]);
  await signIn(page);
  await expect(page.getByRole('button', { name: '退出登录' })).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }))).not.toContain(token);
  expect(page.url()).not.toContain(token);
  await page.reload();
  await expect(page.getByRole('button', { name: '退出登录' })).toBeVisible();
  expect(server.loginCount()).toBe(2);
});

test('logout and revoked websocket sessions return to login without sending an abort command', async ({ page }) => {
  const server = await mockAuthentication(page);
  await page.goto('/');
  await signIn(page);
  await page.getByRole('button', { name: '退出登录' }).click();
  await expect(page.getByRole('heading', { name: '登录 Arvin' })).toBeVisible();
  await signIn(page);
  server.expire();
  await expect(page.getByRole('heading', { name: '登录 Arvin' })).toBeVisible();
  await expect(page.getByText('关闭页面或登录过期，不会取消已提交的后台任务。')).toBeVisible();
  expect(server.commands).not.toEqual(expect.arrayContaining([expect.objectContaining({ type: 'chat.abort' })]));
  server.renew();
  await signIn(page);
});

test('fails closed when authentication configuration cannot be read, and permits an explicit retry', async ({ page }) => {
  const server = await mockAuthentication(page, false);
  await page.goto('/');
  await expect(page.getByRole('alert')).toHaveText('访问安全配置无效，请检查配置文件');
  expect(server.privateRequests).toEqual([]);
  server.setAvailable(true);
  await page.getByRole('button', { name: '重新连接' }).click();
  await expect(page.getByRole('heading', { name: '登录 Arvin' })).toBeVisible();
});

test('keeps the unauthenticated local workflow when auth is disabled', async ({ page }) => {
  const server = await mockAuthentication(page);
  server.disable();
  await page.goto('/');
  await expect(page.getByRole('button', { name: '工作台设置' })).toBeVisible();
  await expect(page.getByRole('button', { name: '退出登录' })).toHaveCount(0);
});

test('login stays usable on a narrow screen and respects the existing dark theme', async ({ page }, testInfo) => {
  await mockAuthentication(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '登录 Arvin' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('login-mobile.png'), fullPage: true });
});

test('keeps a stable server badge and favicon through login, refresh, sidebar collapse and logout', async ({ page }, testInfo) => {
  await mockAuthentication(page);
  await page.goto('/');
  await expect(page.getByLabel('当前实例：zero')).toBeVisible();
  await expect(page).toHaveTitle('[zero] 登录 Arvin');
  const favicon = page.locator('link[rel="icon"]');
  await expect(favicon).toHaveAttribute('href', /^data:image\/svg\+xml,/);
  const icon = await favicon.getAttribute('href');
  expect(decodeURIComponent(icon!)).toContain('fill="#3b82f6"');
  await signIn(page);
  await expect(page.locator('.sidebar .instance-badge')).toHaveText('zero');
  await expect(page.locator('.sidebar .instance-badge')).toHaveAttribute('title', /http:\/\/127.0.0.1:5432/);
  await expect(page).toHaveTitle('[zero] 日常会话');
  await page.screenshot({ path: testInfo.outputPath('instance-desktop.png') });
  await page.getByRole('button', { name: '收起侧栏', exact: true }).first().click();
  await expect(page.locator('.topbar .instance-badge')).toBeVisible();
  await page.reload();
  await expect(page.locator('.topbar .instance-badge')).toBeVisible();
  await expect(favicon).toHaveAttribute('href', icon!);
  await page.getByRole('button', { name: '展开侧栏', exact: true }).click();
  await page.getByRole('button', { name: '退出登录' }).click();
  await expect(page).toHaveTitle('[zero] 登录 Arvin');
  await expect(page.getByLabel('当前实例：zero')).toBeVisible();
  await expect(favicon).toHaveAttribute('href', icon!);
});

test('long server names stay visible without overflowing dark mobile layouts', async ({ page }, testInfo) => {
  const name = '长名称工作台'.repeat(8);
  await mockAuthentication(page, true, { name, kind: 'server' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  await expect(page.getByLabel(`当前实例：${name}`)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await signIn(page);
  await expect(page.locator('.topbar .instance-badge')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('instance-mobile.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: '打开侧栏' }).click();
  await expect(page.locator('.sidebar .instance-badge')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('local instances keep the original favicon and do not masquerade as remote servers', async ({ page }) => {
  const server = await mockAuthentication(page, true, { name: '本地', kind: 'local' });
  server.disable();
  await page.goto('/');
  await expect(page).toHaveTitle('[本地] 日常会话');
  await expect(page.locator('.sidebar .instance-badge')).toHaveText('本地');
  const icon = await page.locator('link[rel="icon"]').getAttribute('href');
  expect(decodeURIComponent(icon!)).not.toContain('<circle');
});
