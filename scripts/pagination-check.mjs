import { chromium } from '@playwright/test';

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
await page.goto('http://127.0.0.1:4310', { waitUntil: 'networkidle' });
await page.getByRole('button', { name: '历史会话', exact: true }).click();
await page.locator('.history-search input').fill('Claude Code mcp__* permissions');
await page.locator('button.history-row').first().click();
await page.locator('.older-messages button').waitFor();
const before = await page.locator('.message').count();
const firstBefore = await page.locator('.message').first().evaluate(element => element.getAttribute('class'));
await page.locator('.older-messages button').click();
await page.waitForTimeout(1200);
const result = {
  before,
  after: await page.locator('.message').count(),
  firstBefore,
  firstAfter: await page.locator('.message').first().evaluate(element => element.getAttribute('class')),
  scrollTop: await page.locator('.chat-scroll').evaluate(element => element.scrollTop),
  errors,
};
console.log(JSON.stringify(result, null, 2));
await browser.close();
