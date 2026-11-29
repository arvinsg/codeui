import { chromium } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
await mkdir('.dev-data', { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
await page.goto('http://127.0.0.1:4310', { waitUntil: 'networkidle' });

await page.getByRole('button', { name: '新建对话', exact: true }).first().click();
await page.locator('.new-chat-layout').waitFor();
const focused = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === '消息输入');
await page.getByRole('button', { name: '模型与推理强度' }).click();
await page.locator('.select-dropdown').waitFor();
await page.screenshot({ path: '.dev-data/composer-menu.png', fullPage: true });
await page.getByRole('menuitemradio').filter({ hasText: 'High' }).first().click();
await page.getByRole('button', { name: '权限模式', exact: true }).click();
await page.getByRole('menuitemradio').filter({ hasText: '计划模式' }).click();
const composer = {
  focused,
  modelTrigger: await page.getByRole('button', { name: '模型与推理强度' }).textContent(),
  permissionTrigger: await page.getByRole('button', { name: '权限模式', exact: true }).textContent(),
};
await page.screenshot({ path: '.dev-data/new-chat.png', fullPage: true });

await page.getByRole('button', { name: '历史会话', exact: true }).click();
await page.locator('.history-dialog').waitFor();
await page.locator('.history-row').first().waitFor();
const historyCounts = await page.locator('.history-group h3').allTextContents();
await page.locator('.history-search input').fill('Claude');
await page.waitForTimeout(200);
const searchResults = await page.locator('button.history-row').count();
await page.locator('.history-search input').fill('');
await page.screenshot({ path: '.dev-data/history.png', fullPage: true });
await page.locator('button.history-row').first().click();
await page.waitForTimeout(1000);

let paging = null;
const older = page.locator('.older-messages button');
if (await older.count()) {
  const before = await page.locator('.message').count();
  const previousAnchor = await page.locator('.message').first().getAttribute('class');
  await older.click();
  await page.waitForTimeout(1000);
  paging = {
    before,
    after: await page.locator('.message').count(),
    previousAnchor,
    scrollTop: await page.locator('.chat-scroll').evaluate(element => element.scrollTop),
  };
}

await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(200);
const mobile = await page.evaluate(() => ({ viewport: innerWidth, documentWidth: document.documentElement.scrollWidth }));
await page.screenshot({ path: '.dev-data/mobile-refined.png', fullPage: true });
console.log(JSON.stringify({ composer, historyCounts, searchResults, paging, mobile, errors }, null, 2));
await browser.close();
