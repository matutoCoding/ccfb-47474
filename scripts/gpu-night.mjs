// 终验：WebGPU 3D 模式下 3600× 快进到凌晨，拍摄 DO<4 死区的 3D 画面
import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dir = dirname(fileURLToPath(import.meta.url));
const cache = join(__dir, '..', 'node_modules', '.cache');
const SHOT = join(cache, 'shots2');
mkdirSync(SHOT, { recursive: true });
const profile = join(cache, 'chrome-profile6');
rmSync(profile, { recursive: true, force: true });
const logs = [];
const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: true, userDataDir: profile,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=1600,1000'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
page.on('console', (m) => { if (m.type() === 'error') logs.push(m.text().slice(0, 400)); });
page.on('pageerror', (e) => logs.push('[pageerror] ' + e.message));

await page.goto('http://127.0.0.1:47474/#/sim/pond-01', { waitUntil: 'networkidle2', timeout: 60000 });
await new Promise((r) => setTimeout(r, 12000)); // 等 WebGPU 3D 初始化并自动切换
// 切到 3600×
await page.evaluate(() => {
  const btns = [...document.querySelectorAll('.speed-btn')];
  const b = btns.find((x) => x.textContent.includes('3600'));
  b?.click();
});
await new Promise((r) => setTimeout(r, 24000)); // 快进到凌晨
const state = await page.evaluate(() => ({
  vpClass: document.querySelector('.viewport')?.className,
  clock: document.querySelector('.clock-chip')?.textContent?.trim(),
  hud: Array.from(document.querySelectorAll('.hud-chip .v')).map((e) => e.textContent.trim()),
  alert: getComputedStyle(document.querySelector('.alert-banner')).display,
  alertText: document.querySelector('#alert-text')?.textContent ?? null,
  badge: document.querySelector('.gpu-badge')?.textContent?.trim(),
}));
await page.screenshot({ path: join(SHOT, 'sim-3d-night.png') });
writeFileSync(join(cache, 'gpu-night-report.json'), JSON.stringify(state, null, 2));
console.log(JSON.stringify(state, null, 2));
console.log('ERRORS:\n' + logs.join('\n'));
await browser.close();
process.exit(0);
