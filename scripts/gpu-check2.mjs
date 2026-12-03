// WebGPU 3D 实路径验证：默认 Chrome 启动参数（已证实可拿到 adapter），直接进 3D 仿真
import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dir = dirname(fileURLToPath(import.meta.url));
const cache = join(__dir, '..', 'node_modules', '.cache');
const SHOT = join(cache, 'shots2');
mkdirSync(SHOT, { recursive: true });
const profile = join(cache, 'chrome-profile5');
rmSync(profile, { recursive: true, force: true });
const logs = [];
const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: true, userDataDir: profile,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=1600,1000'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text().slice(0, 500)}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto('http://127.0.0.1:47474/#/sim/pond-01', { waitUntil: 'networkidle2', timeout: 60000 });
// 等待自动切到 3D（WebGPU 初始化 + 场景构建）
await new Promise((r) => setTimeout(r, 18000));
const state = await page.evaluate(async () => {
  const gpu = !!navigator.gpu;
  let adapter = null;
  if (navigator.gpu) { try { const a = await navigator.gpu.requestAdapter(); adapter = a ? 'ok' : 'null'; } catch (e) { adapter = 'err'; } }
  const wg = document.querySelector('.canvas-webgpu');
  let pixels = 0, sample = null;
  try {
    const c = document.createElement('canvas'); c.width = 120; c.height = 80;
    const cx = c.getContext('2d'); cx.drawImage(wg, 0, 0, 120, 80);
    const d = cx.getImageData(0, 0, 120, 80).data;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 || d[i] > 12) pixels++;
    sample = [d[0], d[1], d[2], d[3], d[4000], d[4001], d[4002]];
  } catch (e) { pixels = -1; }
  return {
    gpu, adapter,
    badge: document.querySelector('.gpu-badge')?.textContent?.trim(),
    vpClass: document.querySelector('.viewport')?.className,
    activeMode: document.querySelector('.vt-btn.active')?.textContent?.trim(),
    hud: Array.from(document.querySelectorAll('.hud-chip .v')).map((e) => e.textContent.trim()),
    wgSize: wg ? [wg.width, wg.height] : null,
    wgPixels: pixels, sample,
  };
});
await page.screenshot({ path: join(SHOT, 'sim-3d-real.png') });
const report = { state, logs };
writeFileSync(join(cache, 'gpu-report2.json'), JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify(state, null, 2));
console.log('LOGS:\n' + logs.join('\n'));
await browser.close();
process.exit(0);
