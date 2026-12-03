// 最终冒烟：逐路由加载 + 控制台错误采集 + 仿真时钟推进检查
import puppeteer from 'puppeteer-core';
import { writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dir = dirname(fileURLToPath(import.meta.url));
const cache = join(__dir, '..', 'node_modules', '.cache');
const profile = join(cache, 'chrome-profile4');
rmSync(profile, { recursive: true, force: true });
const errors = [];
const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: true, userDataDir: profile,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=1600,1000'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)); });
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));

const routes = ['/ponds', '/equipment/pond-02', '/feeding/pond-03', '/warnings', '/cost'];
const out = {};
for (const r of routes) {
  await page.goto(`http://127.0.0.1:47474/#${r}`, { waitUntil: 'networkidle2', timeout: 60000 });
  await new Promise((res) => setTimeout(res, 2200));
  out[r] = await page.evaluate(() => ({
    h1: document.querySelector('.page-title')?.textContent ?? null,
    cards: document.querySelectorAll('.card').length,
    bodyLen: document.querySelector('#page')?.children.length ?? 0,
  }));
}
// 仿真 2D + 时间推进
await page.goto('http://127.0.0.1:47474/?view=2d#/sim/pond-01', { waitUntil: 'networkidle2' });
await new Promise((r) => setTimeout(r, 10000));
out.sim = await page.evaluate(() => ({
  clock: document.querySelector('.clock-chip')?.textContent?.trim(),
  chips: Array.from(document.querySelectorAll('.hud-chip .v')).map((e) => e.textContent.trim()),
  canvases: document.querySelectorAll('canvas').length,
}));
await page.screenshot({ path: join(cache, 'shots2', 'final-sim.png') });
const report = { out, errors: errors.filter((e) => !e.includes('favicon')) };
writeFileSync(join(cache, 'smoke-report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await browser.close();
process.exit(0);
