// Canvas2D 平面分布视图：DO 热力图（ImageData 平滑放大）+ 4/3 阈值等值线
// + 流场箭头 + 设备俯视图标（开关/转子动画）+ 气泡抽样；也是 WebGPU 不可用时的回退渲染器。
import type { DOEngine } from '../core/engine';
import type { BubbleSystem } from './bubbles';
import type { OrbitCamera } from './camera';
import type { Aerator, Pond } from '../core/types';
import { shapeBBox } from '../core/geometry';
import { doColor } from './colormap';
import type { SimView, ViewFrame } from './webgpu-view';

export class Canvas2DView implements SimView {
  readonly kind = 'canvas2d' as const;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private off: HTMLCanvasElement;
  private offCtx: CanvasRenderingContext2D;
  private img: ImageData | null = null;
  private pond: Pond | null = null;
  private aerators: Aerator[] = [];
  private engine: DOEngine | null = null;
  private dpr = 1;
  private viewW = 0;
  private viewH = 0;
  private scale = 1;
  private ox = 0;
  private oy = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas2D unavailable');
    this.ctx = ctx;
    this.off = document.createElement('canvas');
    const octx = this.off.getContext('2d');
    if (!octx) throw new Error('Offscreen 2D unavailable');
    this.offCtx = octx;
  }

  setScene(pond: Pond, aerators: Aerator[], engine: DOEngine): void {
    this.pond = pond;
    this.aerators = aerators;
    this.engine = engine;
    const g = engine.grid;
    this.off.width = g.nx; this.off.height = g.nz;
    this.img = this.offCtx.createImageData(g.nx, g.nz);
    this.resize();
  }

  resize(): void {
    const cw = this.canvas.clientWidth || this.canvas.parentElement?.clientWidth || 800;
    const ch = this.canvas.clientHeight || this.canvas.parentElement?.clientHeight || 600;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.viewW = cw; this.viewH = ch;
    this.canvas.width = Math.floor(cw * this.dpr);
    this.canvas.height = Math.floor(ch * this.dpr);
    if (this.pond) {
      const b = shapeBBox(this.pond.shape);
      const pad = 46;
      this.scale = Math.min((cw - pad * 2) / b.w, (ch - pad * 2) / b.h);
      this.ox = cw / 2; this.oy = ch / 2;
    }
  }

  /** 世界米坐标 -> 画布 CSS 像素（中心原点；Z/几何 y 向下为正） */
  private w2p(x: number, y: number): [number, number] {
    return [this.ox + x * this.scale, this.oy + y * this.scale];
  }

  render(f: ViewFrame): void {
    const { engine, bubbles, options, time } = f;
    if (this.engine !== engine) this.engine = engine;
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.viewW, this.viewH);
    if (!this.pond || !this.img) return;
    const g = engine.grid;
    const b = shapeBBox(this.pond.shape);

    // ---- DO 热力图 ----
    const layer = options.layer;
    const data = this.img.data;
    const rgb: [number, number, number] = [0, 0, 0];
    for (let j = 0; j < g.nz; j++) {
      for (let i = 0; i < g.nx; i++) {
        const px = j * g.nx + i;
        let c: number;
        if (layer < 0) {
          let sum = 0;
          for (let k = 0; k < g.nl; k++) sum += engine.C[g.idx(i, j, k)];
          c = sum / g.nl;
        } else {
          c = engine.C[g.idx(i, j, layer)];
        }
        const id0 = g.idx(i, j, 0);
        const masked = engine.mask[id0] === 1;
        doColor(c, rgb);
        data[px * 4 + 0] = rgb[0]; data[px * 4 + 1] = rgb[1]; data[px * 4 + 2] = rgb[2];
        data[px * 4 + 3] = masked ? 235 : 0;
      }
    }
    this.offCtx.putImageData(this.img, 0, 0);
    const [rx0, ry0] = this.w2p(b.minX, b.minY);
    const rw = b.w * this.scale, rh = b.h * this.scale;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.off, rx0, ry0, rw, rh);

    // ---- 阈值等值线（扫描网格边） ----
    this.drawContour(engine, layer, engine.cfg.settings.doWarning, 'rgba(255,60,40,0.95)', 1.6);
    this.drawContour(engine, layer, engine.cfg.settings.doCritical, 'rgba(255,255,255,0.85)', 1.2);

    // ---- 塘口轮廓 ----
    this.drawOutline('#9fd8ff', 1.5);

    // ---- 气泡俯视（低密度、低透明度，先于设备绘制避免遮挡图标） ----
    if (options.showBubbles) {
      bubbles.forTopDown(14, (x, z, _s, alpha) => {
        const [px, py] = this.w2p(x, z);
        if (px < -5 || py < -5 || px > this.viewW + 5 || py > this.viewH + 5) return;
        ctx.fillStyle = `rgba(190,230,255,${(alpha * 0.32).toFixed(3)})`;
        ctx.fillRect(px - 0.6, py - 0.6, 1.3, 1.3);
      });
    }

    // ---- 流场箭头 ----
    if (options.showDevices) this.drawFlowArrows(engine, layer, time);

    // ---- 设备（最上层，保证图标/标签清晰） ----
    if (options.showDevices) this.drawAerators(engine, time);
  }

  private fieldValue(engine: DOEngine, i: number, j: number, layer: number): number {
    const g = engine.grid;
    if (layer < 0) {
      let s = 0;
      for (let k = 0; k < g.nl; k++) s += engine.C[g.idx(i, j, k)];
      return s / g.nl;
    }
    return engine.C[g.idx(i, j, layer)];
  }

  private drawContour(engine: DOEngine, layer: number, level: number, color: string, width: number): void {
    const g = engine.grid;
    const ctx = this.ctx;
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.beginPath();
    const seg = (i0: number, j0: number, i1: number, j1: number) => {
      const c0 = this.fieldValue(engine, i0, j0, layer);
      const c1 = this.fieldValue(engine, i1, j1, layer);
      if ((c0 - level) * (c1 - level) > 0) return;
      const t = (level - c0) / (c1 - c0 || 1e-9);
      const gi = i0 + (i1 - i0) * t, gj = j0 + (j1 - j0) * t;
      const wx = g.bboxW ? -g.bboxW / 2 + (gi + 0.5) * g.dx : 0;
      const wy = -g.bboxH / 2 + (gj + 0.5) * g.dz;
      const [px, py] = this.w2p(wx, wy);
      // 边的另一端点方向由调用顺序决定，这里用小线段近似：沿网格边中点连线
      ctx.moveTo(px, py);
      ctx.lineTo(px + (i1 - i0) * g.dx * this.scale * 0.5, py + (j1 - j0) * g.dz * this.scale * 0.5);
    };
    for (let j = 0; j < g.nz; j++) {
      for (let i = 0; i < g.nx; i++) {
        if (!engine.mask[g.idx(i, j, 0)]) continue;
        if (i < g.nx - 1 && engine.mask[g.idx(i + 1, j, 0)]) seg(i, j, i + 1, j);
        if (j < g.nz - 1 && engine.mask[g.idx(i, j + 1, 0)]) seg(i, j, i, j + 1);
      }
    }
    ctx.stroke();
  }

  private drawOutline(color: string, width: number): void {
    if (!this.pond) return;
    const outline = shapeBBox(this.pond.shape); // unused guard
    void outline;
    // 直接用形状轮廓点
    const pts = this.pond.shape.kind === 'polygon' ? this.pond.shape.points! :
      (this.pond.shape.kind === 'circle' ? Array.from({ length: 72 }, (_, i) => {
        const a = (i / 72) * Math.PI * 2; const r = this.pond!.shape.radius!;
        return { x: Math.cos(a) * r, y: Math.sin(a) * r };
      }) : [
        { x: -(this.pond.shape.width ?? 0) / 2, y: -(this.pond.shape.length ?? 0) / 2 },
        { x: (this.pond.shape.width ?? 0) / 2, y: -(this.pond.shape.length ?? 0) / 2 },
        { x: (this.pond.shape.width ?? 0) / 2, y: (this.pond.shape.length ?? 0) / 2 },
        { x: -(this.pond.shape.width ?? 0) / 2, y: (this.pond.shape.length ?? 0) / 2 },
      ]);
    const ctx = this.ctx;
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.beginPath();
    pts.forEach((p, i) => { const [px, py] = this.w2p(p.x, p.y); if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py); });
    ctx.closePath(); ctx.stroke();
  }

  private drawFlowArrows(engine: DOEngine, layer: number, time: number): void {
    const g = engine.grid;
    const k = layer < 0 ? g.nl - 1 : Math.min(layer, g.nl - 1);
    const ctx = this.ctx;
    const stride = 5;
    ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 1;
    const out = { u: 0, v: 0 };
    for (let j = 2; j < g.nz - 2; j += stride) {
      for (let i = 2; i < g.nx - 2; i += stride) {
        const id = g.idx(i, j, k);
        if (!engine.mask[id]) continue;
        engine.sampleFlow(g.cx(i), g.cz(j), (k + 0.5) / g.nl, out);
        const sp = Math.hypot(out.u, out.v);
        if (sp < 0.02) continue;
        const wx = g.cx(i), wy = g.cz(j);
        const [px, py] = this.w2p(wx, wy);
        const len = Math.min(26, 6 + sp * 42) * (0.7 + 0.3 * Math.sin(time * 2 + i + j));
        const dx = (out.u / sp) * len, dy = (out.v / sp) * len;
        ctx.beginPath(); ctx.moveTo(px - dx / 2, py - dy / 2); ctx.lineTo(px + dx / 2, py + dy / 2); ctx.stroke();
        const ang = Math.atan2(dy, dx);
        ctx.beginPath();
        ctx.moveTo(px + dx / 2, py + dy / 2);
        ctx.lineTo(px + dx / 2 - 5 * Math.cos(ang - 0.4), py + dy / 2 - 5 * Math.sin(ang - 0.4));
        ctx.lineTo(px + dx / 2 - 5 * Math.cos(ang + 0.4), py + dy / 2 - 5 * Math.sin(ang + 0.4));
        ctx.closePath(); ctx.fill();
      }
    }
  }

  private drawAerators(engine: DOEngine, time: number): void {
    const ctx = this.ctx;
    const onIds = new Set(engine.activeAeratorIds());
    for (const a of this.aerators) {
      // 归一化 -> 世界
      const b = shapeBBox(this.pond!.shape);
      const wx = b.minX + a.nx * b.w, wy = b.minY + a.ny * b.h;
      const [px, py] = this.w2p(wx, wy);
      const on = onIds.has(a.id);
      const s = Math.max(7, this.scale * 1.6);
      ctx.save();
      ctx.translate(px, py);
      ctx.globalAlpha = on ? 1 : 0.45;
      if (a.kind === 'microtube') {
        const half = (a.spec / 2) * this.scale;
        const dx = Math.cos(a.angle) * half, dy = Math.sin(a.angle) * half;
        ctx.strokeStyle = '#22303c'; ctx.lineWidth = Math.max(3, this.scale * 0.5);
        ctx.beginPath(); ctx.moveTo(-dx, -dy); ctx.lineTo(dx, dy); ctx.stroke();
        ctx.strokeStyle = '#5fd0ff'; ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 4]); ctx.lineDashOffset = -time * 12;
        ctx.beginPath(); ctx.moveTo(-dx, -dy); ctx.lineTo(dx, dy); ctx.stroke();
        ctx.setLineDash([]);
      } else if (a.kind === 'paddle') {
        ctx.rotate(a.angle);
        // 浮筒
        ctx.fillStyle = '#d8492f';
        this.roundRect(-s * 1.5, -s * 0.9, s * 3, s * 0.55, 3); ctx.fill();
        this.roundRect(-s * 1.5, s * 0.35, s * 3, s * 0.55, 3); ctx.fill();
        // 转轮
        ctx.strokeStyle = '#d7dce3'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(0, 0, s * 0.75, 0, Math.PI * 2); ctx.stroke();
        const rot = on ? time * 7 : 0;
        for (let i = 0; i < 6; i++) {
          const th = rot + (i / 6) * Math.PI * 2;
          ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(th) * s * 0.75, Math.sin(th) * s * 0.75); ctx.stroke();
        }
        ctx.fillStyle = '#26323e'; ctx.beginPath(); ctx.arc(0, 0, s * 0.22, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.fillStyle = '#f0b93e';
        ctx.beginPath(); ctx.arc(0, 0, s * 0.85, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#26323e'; ctx.lineWidth = 2;
        const rot = on ? time * 9 : 0;
        for (let i = 0; i < 6; i++) {
          const th = rot + (i / 6) * Math.PI * 2;
          ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(th) * s * 0.7, Math.sin(th) * s * 0.7); ctx.stroke();
        }
        ctx.fillStyle = '#2f4858'; ctx.beginPath(); ctx.arc(0, 0, s * 0.3, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
      // 标签
      ctx.globalAlpha = on ? 0.9 : 0.5;
      ctx.fillStyle = '#e8f4ff'; ctx.font = '11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(a.name, px, py + s * 1.5 + 10);
      ctx.globalAlpha = 1;
    }
  }

  private roundRect(x: number, y: number, w: number, h: number, r: number): void {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  dispose(): void { /* no GPU resources */ }
}
