// 塘口形状几何：面积、包围盒、点-in-形状、归一化坐标 <-> 世界米坐标、仿真网格
import type { Pond, PondShape, Pt } from './types';

export const MU_TO_M2 = 666.6667; // 1 亩 = 666.67 m²

export function shapeArea(s: PondShape): number {
  if (s.kind === 'rect') return (s.width ?? 0) * (s.length ?? 0);
  if (s.kind === 'circle') return Math.PI * (s.radius ?? 0) ** 2;
  return polygonArea(s.points ?? []);
}

export function polygonArea(pts: Pt[]): number {
  if (pts.length < 3) return 0;
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a) / 2;
}

export function shapeBBox(s: PondShape): { minX: number; maxX: number; minY: number; maxY: number; w: number; h: number } {
  if (s.kind === 'rect') {
    const w = s.width ?? 0;
    const h = s.length ?? 0;
    return { minX: -w / 2, maxX: w / 2, minY: -h / 2, maxY: h / 2, w, h };
  }
  if (s.kind === 'circle') {
    const r = s.radius ?? 0;
    return { minX: -r, maxX: r, minY: -r, maxY: r, w: 2 * r, h: 2 * r };
  }
  const pts = s.points ?? [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  if (!isFinite(minX)) return { minX: 0, maxX: 1, minY: 0, maxY: 1, w: 1, h: 1 };
  return { minX, maxX, minY, maxY, w: maxX - minX, h: maxY - minY };
}

/** 射线法判断点是否在多边形内 */
export function pointInPolygon(x: number, y: number, pts: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x, yi = pts[i].y;
    const xj = pts[j].x, yj = pts[j].y;
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInShape(x: number, y: number, s: PondShape): boolean {
  if (s.kind === 'rect') {
    return Math.abs(x) <= (s.width ?? 0) / 2 && Math.abs(y) <= (s.length ?? 0) / 2;
  }
  if (s.kind === 'circle') {
    const r = s.radius ?? 0;
    return x * x + y * y <= r * r;
  }
  return pointInPolygon(x, y, s.points ?? []);
}

/** 归一化摆放坐标(0..1，相对包围盒左上) -> 世界坐标（中心原点，y 轴向南为正） */
export function normToWorld(nx: number, ny: number, s: PondShape): Pt {
  const b = shapeBBox(s);
  return { x: b.minX + nx * b.w, y: b.minY + ny * b.h };
}

export function worldToNorm(p: Pt, s: PondShape): { nx: number; ny: number } {
  const b = shapeBBox(s);
  return { nx: (p.x - b.minX) / b.w, ny: (p.y - b.minY) / b.h };
}

export function pondAreaMu(p: Pond): number {
  return p.area / MU_TO_M2;
}

export interface GridSpec {
  nx: number;
  nz: number;
  nl: number;
  dx: number; // 单元 x 方向物理尺寸 m
  dz: number;
  layerThick: number; // 每层厚度 m
  bboxW: number;
  bboxH: number;
  depth: number;
  /** 单元中心世界坐标 */
  cx(i: number): number;
  cz(j: number): number;
  /** 线性索引：层 k 在外？约定 idx = ((k * nz + j) * nx + i) —— x 最快 */
  idx(i: number, j: number, k: number): number;
  iOf(id: number): number;
  jOf(id: number): number;
  kOf(id: number): number;
  count: number;
}

/**
 * 构造仿真网格。目标单元边长约 cellM 米，横向格数限制在 [minN, maxN]。
 * 索引约定：idx = ((k*nz + j)*nx + i)，i 沿 x（宽），j 沿 y（长），k 自表层 0 到底层 nl-1。
 */
export function buildGrid(pond: Pond, opts: { cellM?: number; nl?: number; minN?: number; maxN?: number } = {}): GridSpec {
  const cellM = opts.cellM ?? 2.4;
  const nl = opts.nl ?? 4;
  const b = shapeBBox(pond.shape);
  const nx = Math.max(16, Math.min(opts.maxN ?? 52, Math.round(b.w / cellM)));
  const nz = Math.max(16, Math.min(opts.maxN ?? 52, Math.round(b.h / cellM)));
  const dx = b.w / nx;
  const dz = b.h / nz;
  const layerThick = pond.depth / nl;
  const count = nx * nz * nl;
  return {
    nx, nz, nl, dx, dz, layerThick,
    bboxW: b.w, bboxH: b.h, depth: pond.depth,
    cx: (i) => b.minX + (i + 0.5) * dx,
    cz: (j) => b.minY + (j + 0.5) * dz,
    idx: (i, j, k) => (k * nz + j) * nx + i,
    iOf: (id) => id % nx,
    jOf: (id) => Math.floor(id / nx) % nz,
    kOf: (id) => Math.floor(id / (nx * nz)),
    count,
  };
}

/** 生成形状的二维轮廓点（用于渲染/地图），矩形/圆离散化，多边形原样 */
export function shapeOutline(s: PondShape, seg = 64): Pt[] {  if (s.kind === 'rect') {
    const w = (s.width ?? 0) / 2, h = (s.length ?? 0) / 2;
    return [
      { x: -w, y: -h }, { x: w, y: -h }, { x: w, y: h }, { x: -w, y: h },
    ];
  }
  if (s.kind === 'circle') {
    const r = s.radius ?? 0;
    const out: Pt[] = [];
    for (let i = 0; i < seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      out.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
    }
    return out;
  }
  return (s.points ?? []).map((p) => ({ ...p }));
}

/** 底质耗氧系数（沉积物耗氧 SOD，g O2/m²/h 的基准值）与外观色 */
export const BOTTOM_INFO: Record<Pond['bottom'], { label: string; sod: number; color: string; desc: string }> = {
  mud: { label: '泥底（老塘）', sod: 0.08, color: '#6b4a2f', desc: '有机质厚，底栖耗氧高，易分层' },
  sand: { label: '沙底', sod: 0.04, color: '#c2b280', desc: '渗透性好，底质耗氧中等' },
  concrete: { label: '地膜/硬化底', sod: 0.015, color: '#9aa3ad', desc: '混凝土或地膜，耗氧最低' },
};

/** 有向面积符号（>0 表示逆时针） */
function signedArea2(pts: Pt[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a;
}

function pointInTri(p: Pt, a: Pt, b: Pt, c: Pt): boolean {
  const d1 = (p.x - b.x) * (a.y - b.y) - (a.x - b.x) * (p.y - b.y);
  const d2 = (p.x - c.x) * (b.y - c.y) - (b.x - c.x) * (p.y - c.y);
  const d3 = (p.x - a.x) * (c.y - a.y) - (c.x - a.x) * (p.y - a.y);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

/**
 * 简单多边形耳切三角化（支持凹多边形，如 P04 湾塘）。
 * 返回顶点索引三元组数组（索引对应输入 pts）。
 */
export function triangulatePolygon(pts: Pt[]): number[] {
  const n = pts.length;
  if (n < 3) return [];
  const idx: number[] = pts.map((_, i) => i);
  // 统一为逆时针
  if (signedArea2(pts) < 0) idx.reverse();
  const out: number[] = [];
  let guard = 0;
  while (idx.length > 3 && guard++ < n * n + 10) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const i0 = idx[(i - 1 + idx.length) % idx.length];
      const i1 = idx[i];
      const i2 = idx[(i + 1) % idx.length];
      const a = pts[i0], b = pts[i1], c = pts[i2];
      // 叉积符号：凸耳需为正（CCW）
      const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      if (cross <= 1e-9) continue;
      let ear = true;
      for (const j of idx) {
        if (j === i0 || j === i1 || j === i2) continue;
        if (pointInTri(pts[j], a, b, c)) { ear = false; break; }
      }
      if (ear) {
        out.push(i0, i1, i2);
        idx.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) {
      // 退化/数值问题：退化为扇形（兜底）
      for (let i = 1; i < idx.length - 1; i++) out.push(idx[0], idx[i], idx[i + 1]);
      break;
    }
  }
  if (idx.length === 3) out.push(idx[0], idx[1], idx[2]);
  return out;
}

/** 形状 -> 三角化轮廓索引（矩形/圆用扇形，多边形耳切） */
export function shapeTriangles(s: PondShape, seg = 72): { pts: Pt[]; tris: number[] } {
  const outline = shapeOutline(s, seg);
  if (s.kind === 'polygon') {
    return { pts: outline, tris: triangulatePolygon(outline) };
  }
  // 矩形/圆：中心扇形
  const center: Pt = { x: 0, y: 0 };
  const pts = [center, ...outline];
  const tris: number[] = [];
  for (let i = 1; i <= outline.length; i++) {
    const next = i === outline.length ? 1 : i + 1;
    tris.push(0, i, next);
  }
  return { pts, tris };
}
