// 浏览器端到端冒烟：node scripts/browser-check.mjs
import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dir = dirname(fileURLToPath(import.meta.url));
const SHOT = join(__dir, '..', 'node_modules', '.cache', 'shots');
mkdirSync(SHOT, { recursive: true });
const BASE = 'http://127.0.0.1:47474';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const logs = [];
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  userDataDir: join(__dir, '..', 'node_modules', '.cache', 'chrome-profile'),
  args: [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--enable-unsafe-webgpu',
    '--use-angle=swiftshader',
    '--disable-dev-shm-usage',
    '--window-size=1600,1000',
  ],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[console.${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
page.on('requestfailed', (r) => logs.push(`[reqfail] ${r.url()} ${r.errorText()}`));

const report = { steps: {}, errors: [] };
async function shot(name, full = false) {
  await new Promise((r) => setTimeout(r, 900));
  await page.screenshot({ path: join(SHOT, name), fullPage: full });
  logs.push(`[shot] ${name}`);
}
async function goto(hash, query = '') {
  await page.goto(`${BASE}/${query}#${hash.replace(/^#/, '')}`, { waitUntil: 'networkidle2', timeout: 60000 });
  await new Promise((r) => setTimeout(r, 1200));
}

try {
  // 1) 塘口页 + IndexedDB
  await goto('/ponds');
  await page.waitForSelector('.pond-card', { timeout: 20000 });
  const cardCount = await page.$$eval('.pond-card', (els) => els.length);
  const idb = await page.evaluate(() => new Promise((resolve) => {
    const req = indexedDB.open('shrimp-do-sim-db');
    req.onsuccess = () => {
      const db = req.result;
      const out = {};
      const stores = ['ponds', 'aerators', 'feeding', 'warnings'];
      let pending = stores.length;
      for (const s of stores) {
        const r = db.transaction(s).objectStore(s).count();
        r.onsuccess = () => { out[s] = r.result; if (--pending === 0) resolve(out); };
        r.onerror = () => { out[s] = -1; if (--pending === 0) resolve(out); };
      }
    };
    req.onerror = () => resolve({ error: String(req.error) });
  }));
  report.steps.ponds = { cardCount, idb };
  await shot('01-ponds.png', true);

  // 2) 设备页
  await goto('/equipment/pond-01');
  await page.waitForSelector('.map-canvas', { timeout: 15000 });
  await new Promise((r) => setTimeout(r, 2500));
  const aeroRows = await page.$$eval('.device-row', (els) => els.length);
  report.steps.equipment = { aeroRows };
  await shot('02-equipment.png', true);

  // 3) 投喂页
  await goto('/feeding/pond-01');
  await page.waitForSelector('.stat-card', { timeout: 15000 });
  const statTexts = await page.$$eval('.stat-card .stat-value', (els) => els.slice(0, 4).map((e) => e.textContent));
  report.steps.feeding = { statTexts };
  await shot('03-feeding.png', true);

  // 4) 仿真页 2D 模式（强制）
  await goto('/sim/pond-01', '?view=2d');
  await page.waitForSelector('.viewport', { timeout: 15000 });
  await new Promise((r) => setTimeout(r, 9000)); // 让引擎快跑 + 气泡更新
  const simHud = await page.evaluate(() => {
    const q = (sel) => document.querySelector(sel)?.textContent?.trim() ?? null;
    const canvas = document.querySelector('.canvas-2d');
    let nonBlank = 0;
    try {
      const c = document.createElement('canvas'); c.width = 64; c.height = 64;
      const cx = c.getContext('2d'); cx.drawImage(canvas, 0, 0, 64, 64);
      const d = cx.getImageData(0, 0, 64, 64).data;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) nonBlank++;
    } catch (e) { nonBlank = -1; }
    return {
      clock: q('.clock-chip'), min: q('.hud-stats .hud-chip .v'),
      chips: Array.from(document.querySelectorAll('.hud-chip .v')).map((e) => e.textContent.trim()),
      badge: q('.gpu-badge'), nonBlankPixels: nonBlank,
      bubbleCanvas: !!document.querySelector('.canvas-webgpu'),
    };
  });
  report.steps.sim2d = simHud;
  await shot('04-sim-2d.png');

  // 5) 预警页（种子记录）
  await goto('/warnings');
  await page.waitForSelector('table.data tbody tr', { timeout: 15000 });
  const warnRows = await page.$$eval('table.data tbody tr', (els) => els.length);
  report.steps.warningsSeedRows = warnRows;
  await shot('05-warnings.png', true);

  // 6) 运行夜间推演（P01 + manual + overcast 默认）
  const runWarnBtn = await page.$$eval('button', (els) => els.find((b) => b.textContent.includes('运行夜间推演'))?.outerHTML?.slice(0, 60) ?? null);
  await page.evaluate(() => { [...document.querySelectorAll('button')].find((b) => b.textContent.includes('运行夜间推演'))?.click(); });
  try {
    await page.waitForFunction(() => {
      const bar = document.querySelector('#prog-bar');
      const txt = document.querySelector('#prog-text')?.textContent ?? '';
      return (bar && bar.style.width === '100%') || txt.includes('完成') || document.querySelector('.card .badge');
    }, { timeout: 120000 });
  } catch (e) { logs.push(`[warn-run-wait] ${e.message}`); }
  await new Promise((r) => setTimeout(r, 2500));
  const warnResult = await page.evaluate(() => ({
    stats: Array.from(document.querySelectorAll('#resultBox, .card .stat-card .stat-value')).map((e) => e.textContent.trim()).slice(0, 8),
    epRows: document.querySelectorAll('.card table.data tbody tr').length,
    toast: document.querySelector('.toast')?.textContent ?? null,
  }));
  report.steps.warningRun = warnResult;
  await shot('06-warning-result.png', true);

  // 7) 电费对比
  await goto('/cost');
  await page.waitForSelector('button', { timeout: 15000 });
  await page.evaluate(() => { [...document.querySelectorAll('button')].find((b) => b.textContent.includes('运行四策略'))?.click(); });
  try {
    await page.waitForFunction(() => (document.querySelector('#cost-prog-text')?.textContent ?? '').includes('对比完成'), { timeout: 240000 });
  } catch (e) { logs.push(`[cost-run-wait] ${e.message}`); }
  await new Promise((r) => setTimeout(r, 2000));
  const costRows = await page.$$eval('.card table.data tbody tr', (els) => els.length).catch(() => 0);
  const costTexts = await page.evaluate(() => Array.from(document.querySelectorAll('.card table.data tbody tr')).map((tr) => tr.innerText.replace(/\s+/g, ' ').slice(0, 160)));
  report.steps.cost = { costRows, costTexts: costTexts.slice(0, 4) };
  await shot('07-cost.png', true);

  // 8) WebGPU 3D 仿真探测
  await goto('/sim/pond-01');
  await new Promise((r) => setTimeout(r, 12000));
  const gpuInfo = await page.evaluate(async () => {
    const has = !!navigator.gpu;
    let adapter = null;
    if (has) { try { const a = await navigator.gpu.requestAdapter(); adapter = a ? 'ok' : 'null'; } catch (e) { adapter = 'err:' + e.message; } }
    const badge = document.querySelector('.gpu-badge')?.textContent?.trim() ?? null;
    const vpClass = document.querySelector('.viewport')?.className ?? null;
    const wgCanvas = document.querySelector('.canvas-webgpu');
    let wgPixels = 0;
    try {
      const c = document.createElement('canvas'); c.width = 64; c.height = 64;
      const cx = c.getContext('2d'); cx.drawImage(wgCanvas, 0, 0, 64, 64);
      const d = cx.getImageData(0, 0, 64, 64).data;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) wgPixels++;
    } catch (e) { wgPixels = -2; }
    return { hasGpu: has, adapter, badge, vpClass, wgPixels, wgW: wgCanvas?.width, wgH: wgCanvas?.height };
  });
  report.steps.webgpu = gpuInfo;
  await shot('08-sim-3d.png');
} catch (e) {
  report.errors.push(String(e && e.stack || e));
  logs.push(`[fatal] ${e?.message}`);
  try { await page.screenshot({ path: join(SHOT, '99-error.png') }); } catch {}
}

report.consoleLogs = logs;
writeFileSync(join(__dir, '..', 'node_modules', '.cache', 'browser-report.json'), JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify(report, null, 2));
await browser.close();
process.exit(0);
