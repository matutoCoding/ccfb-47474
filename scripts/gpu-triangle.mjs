// 最小 WebGPU 三角形探针：验证该无头 Chrome 的 WebGPU 渲染能否被页面截图捕获
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dir = dirname(fileURLToPath(import.meta.url));
const SHOT = join(__dir, '..', 'node_modules', '.cache', 'shots2');
mkdirSync(SHOT, { recursive: true });
const logs = [];
const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=900,700'],
  defaultViewport: { width: 900, height: 700 },
});
const page = await browser.newPage();
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text().slice(0, 300)}`));
page.on('pageerror', (e) => logs.push('[pageerror] ' + e.message));
await page.goto('http://127.0.0.1:47474/#/ponds', { waitUntil: 'networkidle2' });
await new Promise((r) => setTimeout(r, 1500));

const result = await page.evaluate(async () => {
  const out = { hasGpu: !!navigator.gpu, steps: [] };
  try {
    const adapter = await navigator.gpu.requestAdapter();
    out.steps.push('adapter:' + (adapter ? 'ok' : 'null'));
    if (!adapter) return out;
    const device = await adapter.requestDevice();
    device.addEventListener('uncapturederror', (e) => { out.uncaptured = String(e.error?.message || e); });
    out.steps.push('device:ok');
    const canvas = document.createElement('canvas');
    canvas.width = 600; canvas.height = 400;
    canvas.style.cssText = 'position:fixed;left:20px;top:20px;z-index:99999;width:600px;height:400px;border:3px solid lime;';
    document.body.appendChild(canvas);
    const ctx = canvas.getContext('webgpu');
    const format = navigator.gpu.getPreferredCanvasFormat();
    ctx.configure({ device, format, alphaMode: 'opaque' });
    const shader = device.createShaderModule({ code: `
      @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4<f32> {
        let p = array<vec2<f32>,3>(vec2<f32>(0.0,0.8), vec2<f32>(-0.8,-0.6), vec2<f32>(0.8,-0.6));
        return vec4<f32>(p[i], 0.0, 1.0);
      }
      @fragment fn fs() -> @location(0) vec4<f32> { return vec4<f32>(1.0, 0.1, 0.1, 1.0); }
    ` });
    const pipe = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module: shader, entryPoint: 'vs' },
      fragment: { module: shader, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [{ view: ctx.getCurrentTexture().createView(), clearValue: { r: 0.02, g: 0.05, b: 0.1, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(pipe);
    pass.draw(3);
    pass.end();
    device.queue.submit([enc.finish()]);
    out.steps.push('submitted');
    await new Promise((r) => setTimeout(r, 800));
    // 尝试 2D 回读
    try {
      const c2 = document.createElement('canvas'); c2.width = 60; c2.height = 40;
      const cx = c2.getContext('2d'); cx.drawImage(canvas, 0, 0, 60, 40);
      const d = cx.getImageData(0, 0, 60, 40).data;
      out.readback = [d[0], d[1], d[2], d[3], d[100], d[101], d[102], d[103]];
    } catch (e) { out.readbackErr = String(e); }
    return out;
  } catch (e) { out.fatal = String(e && e.stack || e); return out; }
});
await new Promise((r) => setTimeout(r, 1000));
await page.screenshot({ path: join(SHOT, 'gpu-triangle.png') });
console.log(JSON.stringify(result, null, 2));
console.log('LOGS:\n' + logs.join('\n'));
await browser.close();
process.exit(0);
