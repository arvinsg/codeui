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
const sessions = page.locator('.session-row');
if (await sessions.count()) {
  await sessions.first().click();
  await page.waitForTimeout(1200);
}
await page.screenshot({ path: '.dev-data/desktop.png', fullPage: true });
const desktop = await page.evaluate(() => ({
  viewport: window.innerWidth,
  documentWidth: document.documentElement.scrollWidth,
  mainWidth: document.querySelector('.main-panel')?.clientWidth,
  messages: document.querySelectorAll('.message').length,
  tools: document.querySelectorAll('.tool-card').length,
  title: document.querySelector('.topbar-title strong')?.textContent,
}));
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(300);
await page.screenshot({ path: '.dev-data/mobile.png', fullPage: true });
const mobile = await page.evaluate(() => ({
  viewport: window.innerWidth,
  documentWidth: document.documentElement.scrollWidth,
  chatWidth: document.querySelector('.chat-scroll')?.clientWidth,
}));
await page.locator('.mobile-menu').click();
await page.waitForTimeout(200);
await page.screenshot({ path: '.dev-data/mobile-sidebar.png', fullPage: true });
console.log(JSON.stringify({ desktop, mobile, errors }, null, 2));
await browser.close();
