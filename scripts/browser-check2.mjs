// 二轮聚焦验证：预警推演完整流程 + 仿真 2D 视觉修复 + 设备页 + WebGPU 探测
import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dir = dirname(fileURLToPath(import.meta.url));
const cache = join(__dir, '..', 'node_modules', '.cache');
const SHOT = join(cache, 'shots2');
mkdirSync(SHOT, { recursive: true });
const profile = join(cache, 'chrome-profile2');
rmSync(profile, { recursive: true, force: true });
const BASE = 'http://127.0.0.1:47474';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const logs = [];
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, userDataDir: profile,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--enable-unsafe-webgpu', '--use-angle=swiftshader',
    '--enable-features=Vulkan', '--disable-dev-shm-usage', '--window-size=1600,1000'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
page.on('console', (m) => { if (m.type() === 'error') logs.push(`[console.error] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
const report = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(name, full = false) { await sleep(800); await page.screenshot({ path: join(SHOT, name), fullPage: full }); }
async function gotoHash(hash, query = '') {
  await page.goto(`${BASE}/${query}#${hash}`, { waitUntil: 'networkidle2', timeout: 60000 });
  await sleep(1200);
}

try {
  // 1) 预警页：跑 P01 manual overcast 推演，等待结果卡
  await gotoHash('/warnings');
  await page.waitForSelector('table.data tbody tr', { timeout: 20000 });
  const seedRows = await page.$$eval('table.data tbody tr', (e) => e.length);
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.includes('运行夜间推演'))?.click());
  await page.waitForSelector('#result-box .stat-card', { timeout: 150000 });
  await sleep(1500);
  report.warning = await page.evaluate(() => ({
    stats: Array.from(document.querySelectorAll('#result-box .stat-card .stat-value')).map((e) => e.textContent.trim()),
    epRows: document.querySelectorAll('#result-box .card table.data tbody tr').length,
    tableRows: document.querySelectorAll('table.data tbody tr').length,
    toast: document.querySelector('.toast')?.textContent ?? null,
    firstEp: document.querySelector('#result-box .card table.data tbody tr')?.innerText?.replace(/\s+/g, ' ') ?? null,
  }));
  await shot('warnings-result.png', true);

  // 2) 仿真 2D（修复后）
  await gotoHash('/sim/pond-01', '?view=2d');
  await page.waitForSelector('.viewport', { timeout: 15000 });
  await sleep(12000);
  report.sim2d = await page.evaluate(() => ({
    clock: document.querySelector('.clock-chip')?.textContent?.trim(),
    chips: Array.from(document.querySelectorAll('.hud-chip .v')).map((e) => e.textContent.trim()),
    alert: getComputedStyle(document.querySelector('.alert-banner')).display,
    chartPoints: (() => { const c = document.querySelector('.chart-canvas'); return c ? [c.width, c.height] : null; })(),
  }));
  await shot('sim-2d-fixed.png');

  // 3) 设备页
  await gotoHash('/equipment/pond-01');
  await page.waitForSelector('.map-canvas', { timeout: 15000 });
  await sleep(2500);
  report.equipment = await page.evaluate(() => ({
    rows: document.querySelectorAll('.device-row').length,
    tools: Array.from(document.querySelectorAll('.tool-btn')).map((b) => b.textContent.trim()),
    summary: document.querySelector('.kv-list')?.innerText?.replace(/\n/g, ' | ') ?? null,
  }));
  await shot('equipment.png', true);

  // 4) WebGPU 3D 探测（无 query，自动尝试 3D）
  await gotoHash('/sim/pond-01');
  await sleep(14000);
  report.webgpu = await page.evaluate(async () => {
    let adapter = 'no-navigator';
    if (navigator.gpu) { try { const a = await navigator.gpu.requestAdapter(); adapter = a ? 'adapter-ok' : 'adapter-null'; } catch (e) { adapter = 'err:' + e.message; } }
    return {
      adapter,
      badge: document.querySelector('.gpu-badge')?.textContent?.trim() ?? null,
      vpClass: document.querySelector('.viewport')?.className ?? null,
      mode3dActive: document.querySelector('.vt-btn.active')?.textContent?.trim() ?? null,
    };
  });
  await shot('sim-3d-probe.png');
} catch (e) {
  report.fatal = String(e?.stack || e);
  logs.push(`[fatal] ${e?.message}`);
  try { await page.screenshot({ path: join(SHOT, 'error.png') }); } catch {}
}
report.consoleErrors = logs;
writeFileSync(join(cache, 'browser-report2.json'), JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify(report, null, 2));
await browser.close();
process.exit(0);
