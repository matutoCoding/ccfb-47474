// WebGPU 路径验证：移除 Puppeteer 默认 --disable-gpu，探测适配器并实际加载 3D 仿真
import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dir = dirname(fileURLToPath(import.meta.url));
const cache = join(__dir, '..', 'node_modules', '.cache');
const SHOT = join(cache, 'shots2');
mkdirSync(SHOT, { recursive: true });
const profile = join(cache, 'chrome-profile3');
rmSync(profile, { recursive: true, force: true });

const logs = [];
const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: true,
  userDataDir: profile,
  ignoreDefaultArgs: ['--disable-gpu'],
  args: [
    '--no-sandbox',
    '--enable-unsafe-webgpu',
    '--use-angle=swiftshader',
    '--enable-features=Vulkan',
    '--disable-dev-shm-usage',
    '--window-size=1600,1000',
  ],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text().slice(0, 400)}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

const probe = await page.evaluate(async () => {
  if (!navigator.gpu) return { has: false };
  try {
    const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!a) return { has: true, adapter: null };
    const d = await a.requestDevice();
    return { has: true, adapter: 'ok', device: !!d, info: { vendor: a.info?.vendor ?? null, architecture: a.info?.architecture ?? null } };
  } catch (e) { return { has: true, err: String(e) }; }
});
console.log('GPU PROBE:', JSON.stringify(probe));

await page.goto('http://127.0.0.1:47474/#/sim/pond-01', { waitUntil: 'networkidle2', timeout: 60000 });
await new Promise((r) => setTimeout(r, 16000));
const state = await page.evaluate(() => ({
  badge: document.querySelector('.gpu-badge')?.textContent?.trim() ?? null,
  vpClass: document.querySelector('.viewport')?.className ?? null,
  activeMode: document.querySelector('.vt-btn.active')?.textContent?.trim() ?? null,
  hud: Array.from(document.querySelectorAll('.hud-chip .v')).map((e) => e.textContent.trim()),
  wgCanvas: (() => { const c = document.querySelector('.canvas-webgpu'); return c ? { w: c.width, h: c.height } : null; })(),
}));
await page.screenshot({ path: join(SHOT, 'sim-3d-gpu.png') });
const report = { probe, state, logs };
writeFileSync(join(cache, 'gpu-report.json'), JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify(state, null, 2));
console.log('LOGS:\n' + logs.join('\n'));
await browser.close();
process.exit(0);
