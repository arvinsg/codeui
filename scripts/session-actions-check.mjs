import { chromium } from '@playwright/test';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
await page.goto('http://127.0.0.1:4310', { waitUntil: 'networkidle' });
let blank = page.locator('.session-row').filter({ hasText: '新会话' }).first();
if (!(await blank.count())) {
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  blank = page.locator('.session-row').filter({ hasText: '新会话' }).first();
}
await blank.waitFor();
const blankTitle = await blank.textContent();
const forkDisabled = await page.getByRole('button', { name: 'Fork 新会话', exact: true }).first().isDisabled();
await page.getByRole('button', { name: '重命名 新会话', exact: true }).first().click();
await page.locator('.session-dialog input').fill('Arvin 操作测试（可删除）');
await page.getByRole('button', { name: '保存标题' }).click();
await page.locator('.session-dialog').waitFor({ state: 'hidden' });
const renamed = await page.locator('.topbar-title strong').textContent();
await page.getByRole('button', { name: '删除 Arvin 操作测试（可删除）', exact: true }).click();
await page.getByRole('button', { name: '永久删除会话' }).click();
await page.locator('.session-dialog').waitFor({ state: 'hidden' });
const removed = !(await page.getByText('Arvin 操作测试（可删除）', { exact: true }).count());
await page.screenshot({ path: '.dev-data/project-tree.png', fullPage: true });
await page.getByRole('button', { name: '历史会话', exact: true }).click();
await page.locator('.history-project-title').first().waitFor();
const historyProjects = await page.locator('.history-project-title').count();
await page.screenshot({ path: '.dev-data/history-grouped.png', fullPage: true });
console.log(JSON.stringify({ blankTitle, forkDisabled, renamed, removed, historyProjects, errors }, null, 2));
await browser.close();
