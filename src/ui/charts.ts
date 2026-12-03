// 轻量 Canvas 图表：折线图（多序列 + 阈值线 + 时间轴）与柱状图，自绘无依赖
import { h } from './dom';

export interface LineSeries {
  label: string;
  color: string;
  points: Array<[number, number]>; // [x(小时), y]
  width?: number;
  fill?: boolean;
}

export interface LineChartOptions {
  series: LineSeries[];
  xMin?: number; xMax?: number;
  yMin?: number; yMax?: number;
  thresholds?: Array<{ y: number; color: string; label?: string; dash?: number[] }>;
  xTicks?: number;
  yTicks?: number;
  xLabel?: (x: number) => string;
  yLabel?: (y: number) => string;
  height?: number;
  legend?: boolean;
}

export function lineChart(opts: LineChartOptions): HTMLCanvasElement {
  const canvas = h('canvas', { class: 'chart-canvas' }) as HTMLCanvasElement;
  const H = opts.height ?? 220;
  canvas.style.height = `${H}px`;
  const draw = (): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = canvas.clientWidth || 600;
    canvas.width = Math.floor(W * dpr); canvas.height = Math.floor(H * dpr);
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const padL = 46, padR = 14, padT = 12, padB = 26;
    const pw = W - padL - padR, ph = H - padT - padB;
    const allY = opts.series.flatMap((s) => s.points.map((p) => p[1]));
    let yMin = opts.yMin ?? Math.min(0, ...allY);
    let yMax = opts.yMax ?? Math.max(1, ...allY);
    if (opts.thresholds) for (const t of opts.thresholds) { yMin = Math.min(yMin, t.y); yMax = Math.max(yMax, t.y); }
    const yPad = (yMax - yMin) * 0.08 || 1;
    yMin -= yPad; yMax += yPad;
    const xMin = opts.xMin ?? Math.min(...opts.series.flatMap((s) => s.points.map((p) => p[0])), 0);
    const xMax = opts.xMax ?? Math.max(...opts.series.flatMap((s) => s.points.map((p) => p[0])), 1);
    const X = (x: number) => padL + ((x - xMin) / (xMax - xMin || 1)) * pw;
    const Y = (y: number) => padT + ph - ((y - yMin) / (yMax - yMin || 1)) * ph;

    // 网格 + Y 轴刻度
    ctx.font = '10px system-ui'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    const yTicks = opts.yTicks ?? 5;
    for (let i = 0; i <= yTicks; i++) {
      const y = yMin + ((yMax - yMin) * i) / yTicks;
      const py = Y(y);
      ctx.strokeStyle = 'rgba(255,255,255,0.08)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(padL, py); ctx.lineTo(W - padR, py); ctx.stroke();
      ctx.fillStyle = 'rgba(210,228,245,0.75)';
      ctx.fillText(opts.yLabel ? opts.yLabel(y) : y.toFixed(1), padL - 6, py);
    }
    // X 轴刻度
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    const xTicks = opts.xTicks ?? 6;
    for (let i = 0; i <= xTicks; i++) {
      const x = xMin + ((xMax - xMin) * i) / xTicks;
      const px = X(x);
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.beginPath(); ctx.moveTo(px, padT); ctx.lineTo(px, padT + ph); ctx.stroke();
      ctx.fillStyle = 'rgba(210,228,245,0.75)';
      ctx.fillText(opts.xLabel ? opts.xLabel(x) : x.toFixed(0), px, padT + ph + 7);
    }
    // 阈值线
    for (const t of opts.thresholds ?? []) {
      ctx.strokeStyle = t.color; ctx.lineWidth = 1.4; ctx.setLineDash(t.dash ?? [6, 4]);
      ctx.beginPath(); ctx.moveTo(padL, Y(t.y)); ctx.lineTo(W - padR, Y(t.y)); ctx.stroke();
      ctx.setLineDash([]);
      if (t.label) {
        ctx.fillStyle = t.color; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom'; ctx.font = '10px system-ui';
        ctx.fillText(t.label, W - padR - 2, Y(t.y) - 2);
      }
    }
    // 序列
    for (const s of opts.series) {
      if (s.points.length < 2) continue;
      if (s.fill) {
        ctx.beginPath();
        s.points.forEach((p, i) => { const px = X(p[0]), py = Y(p[1]); if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py); });
        ctx.lineTo(X(s.points[s.points.length - 1][0]), padT + ph);
        ctx.lineTo(X(s.points[0][0]), padT + ph);
        ctx.closePath();
        const grad = ctx.createLinearGradient(0, padT, 0, padT + ph);
        grad.addColorStop(0, s.color + '55'); grad.addColorStop(1, s.color + '05');
        ctx.fillStyle = grad; ctx.fill();
      }
      ctx.strokeStyle = s.color; ctx.lineWidth = s.width ?? 2; ctx.lineJoin = 'round';
      ctx.beginPath();
      s.points.forEach((p, i) => { const px = X(p[0]), py = Y(p[1]); if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py); });
      ctx.stroke();
    }
    // 图例
    if (opts.legend !== false) {
      let lx = padL + 8;
      ctx.font = '11px system-ui'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
      for (const s of opts.series) {
        ctx.fillStyle = s.color; ctx.fillRect(lx, 6, 12, 3);
        ctx.fillStyle = 'rgba(230,242,255,0.9)';
        ctx.fillText(s.label, lx + 16, 8);
        lx += ctx.measureText(s.label).width + 34;
      }
    }
  };
  draw();
  const ro = new ResizeObserver(() => draw());
  ro.observe(canvas);
  (canvas as unknown as { _ro?: ResizeObserver })._ro = ro;
  return canvas;
}

export interface BarItem { label: string; value: number; color: string; sub?: string }

export function barChart(items: BarItem[], opts: { height?: number; unit?: string; max?: number; horizontal?: boolean } = {}): HTMLCanvasElement {
  const canvas = h('canvas', { class: 'chart-canvas' }) as HTMLCanvasElement;
  const H = opts.height ?? 220;
  canvas.style.height = `${H}px`;
  const draw = (): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = canvas.clientWidth || 600;
    canvas.width = Math.floor(W * dpr); canvas.height = Math.floor(H * dpr);
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const padL = 46, padR = 16, padT = 16, padB = 40;
    const pw = W - padL - padR, ph = H - padT - padB;
    const max = opts.max ?? Math.max(1, ...items.map((i) => i.value)) * 1.15;
    ctx.font = '10px system-ui';
    // 网格
    for (let i = 0; i <= 4; i++) {
      const y = padT + ph - (ph * i) / 4;
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
      ctx.fillStyle = 'rgba(210,228,245,0.7)'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(((max * i) / 4).toFixed(0), padL - 6, y);
    }
    const n = items.length;
    const slot = pw / n;
    const bw = Math.min(54, slot * 0.56);
    items.forEach((it, idx) => {
      const cx = padL + slot * idx + slot / 2;
      const bh = (it.value / max) * ph;
      const y = padT + ph - bh;
      const grad = ctx.createLinearGradient(0, y, 0, padT + ph);
      grad.addColorStop(0, it.color); grad.addColorStop(1, it.color + '88');
      ctx.fillStyle = grad;
      const r = 5;
      ctx.beginPath();
      ctx.moveTo(cx - bw / 2, padT + ph);
      ctx.lineTo(cx - bw / 2, y + r);
      ctx.arcTo(cx - bw / 2, y, cx - bw / 2 + r, y, r);
      ctx.lineTo(cx + bw / 2 - r, y);
      ctx.arcTo(cx + bw / 2, y, cx + bw / 2, y + r, r);
      ctx.lineTo(cx + bw / 2, padT + ph);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#eaf4ff'; ctx.font = 'bold 11px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.fillText(`${it.value.toFixed(it.value >= 100 ? 0 : 1)}${opts.unit ?? ''}`, cx, y - 3);
      ctx.fillStyle = 'rgba(220,235,250,0.9)'; ctx.font = '11px system-ui'; ctx.textBaseline = 'top';
      ctx.fillText(it.label, cx, padT + ph + 8);
      if (it.sub) { ctx.fillStyle = 'rgba(160,190,220,0.75)'; ctx.font = '10px system-ui'; ctx.fillText(it.sub, cx, padT + ph + 22); }
    });
  };
  draw();
  const ro = new ResizeObserver(() => draw());
  ro.observe(canvas);
  return canvas;
}

/** 迷你环形/数字指标卡 */
export function statCard(label: string, value: string, sub = '', color = '#5fd0ff'): HTMLElement {
  return h('div', { class: 'stat-card' },
    h('div', { class: 'stat-label', text: label }),
    h('div', { class: 'stat-value', style: { color } }, value),
    h('div', { class: 'stat-sub', text: sub }),
  );
}
