// 20 万气泡粒子系统（CPU 确定性积分 + GPU 实例化渲染）
// 坐标约定（渲染世界坐标）：X = 塘口几何 x（宽），Z = 塘口几何 y（长），Y 竖直向上
// （水面 Y=0，塘底 Y=-depth）。气泡受上升浮力 + 引擎流场带动 + 摆动。
import type { DOEngine } from '../core/engine';
import { makeRng } from '../core/engine';
import type { Aerator } from '../core/types';
import { normToWorld, pointInShape } from '../core/geometry';
import { AERATOR_SPECS } from '../core/model';

export const BUBBLE_COUNT = 200_000;

export interface BubbleEmitter {
  id: string;
  kind: Aerator['kind'];
  /** 渲染坐标中心 (x, z)（X=几何x 宽，Z=几何y 长） */
  x: number;
  z: number;
  /** 方向单位向量 */
  dx: number;
  dz: number;
  /** 微孔管段半长 m */
  halfTube: number;
  /** 视觉 Billboard 半尺寸（米，夸张以便可见） */
  visSize: number;
  /** 上升速度 m/s */
  rise: number;
  /** 发射权重（按 bubbleRate/规模） */
  weight: number;
  depth: number;
}

export class BubbleSystem {
  readonly count: number;
  /** GPU 交错缓冲：每粒子 [x, y, z, size] */
  readonly data: Float32Array;
  private rise: Float32Array;
  private phase: Float32Array;
  private rng: () => number;
  private allEmitters: BubbleEmitter[] = [];
  private activeList: BubbleEmitter[] = [];
  private cumWeights: number[] = [];
  private totalWeight = 0;
  private activeIds = new Set<string>();
  private time = 0;
  private flowOut = { u: 0, v: 0 };
  updateMs = 0;

  constructor(count: number = BUBBLE_COUNT, seed = 20261204) {
    this.count = count;
    this.data = new Float32Array(count * 4);
    this.rise = new Float32Array(count);
    this.phase = new Float32Array(count);
    this.rng = makeRng(seed);
    for (let i = 0; i < count; i++) {
      const rMm = 0.8 + this.rng() * 2.6;
      this.rise[i] = 0.09 + rMm * 0.1;
      this.phase[i] = this.rng() * Math.PI * 2;
      this.data[i * 4 + 3] = (0.1 + rMm * 0.055) * 2.1; // Billboard 半尺寸（适度放大保证可见）
      this.data[i * 4 + 1] = -9999;
    }
  }

  /** 依据塘口全部设备构建发射源（设备增删/配置变化后调用） */
  syncEmitters(engine: DOEngine): void {
    const pond = engine.cfg.pond;
    const list: BubbleEmitter[] = [];
    for (const a of engine.cfg.aerators) {
      const w = normToWorld(a.nx, a.ny, pond.shape);
      const spec0 = AERATOR_SPECS[a.kind];
      let scale = a.powerKw / spec0.power;
      if (a.kind === 'paddle') scale *= a.spec / 2;
      else if (a.kind === 'impeller') scale *= a.spec / 70;
      else scale *= a.spec / 24;
      const rMm = spec0.bubbleMm;
      list.push({
        id: a.id, kind: a.kind, x: w.x, z: w.y,
        dx: Math.cos(a.angle), dz: Math.sin(a.angle),
        halfTube: a.kind === 'microtube' ? a.spec / 2 : 0,
        visSize: 0.1 + rMm * 0.055,
        rise: 0.09 + rMm * 0.1,
        weight: spec0.bubbleRate * Math.min(Math.max(scale, 0.4), 2.2),
        depth: pond.depth,
      });
    }
    this.allEmitters = list;
    // 默认按设备 enabled 初始化活跃集合（仿真页随后用引擎 activeAeratorIds 同步）
    this.activeIds = new Set(engine.cfg.aerators.filter((a) => a.enabled).map((a) => a.id));
    this.rebuildActive();
    // 初始铺满水柱
    for (let i = 0; i < this.count; i++) this.spawn(i, true);
  }

  /** 同步当前策略下开启的设备 id（每帧或状态变化时调用，成本极低） */
  setActiveIds(ids: Iterable<string>): void {
    const next = new Set(ids);
    let changed = next.size !== this.activeIds.size;
    if (!changed) for (const id of next) if (!this.activeIds.has(id)) { changed = true; break; }
    this.activeIds = next;
    if (changed) this.rebuildActive();
  }

  private rebuildActive(): void {
    this.activeList = this.allEmitters.filter((e) => this.activeIds.has(e.id));
    this.cumWeights = [];
    let acc = 0;
    for (const e of this.activeList) { acc += e.weight; this.cumWeights.push(acc); }
    this.totalWeight = acc;
    if (this.activeList.length === 0) {
      for (let i = 0; i < this.count; i++) this.data[i * 4 + 1] = -9999;
    }
  }

  private pickEmitter(): BubbleEmitter | null {
    if (this.activeList.length === 0) return null;
    const r = this.rng() * this.totalWeight;
    for (let i = 0; i < this.cumWeights.length; i++) if (r <= this.cumWeights[i]) return this.activeList[i];
    return this.activeList[this.activeList.length - 1];
  }

  /** 在发射源处生成/重生粒子；initialFill 时随机铺在整个水柱 */
  private spawn(i: number, initialFill: boolean): void {
    const d = this.data;
    const e = this.pickEmitter();
    if (!e) { d[i * 4 + 1] = -9999; return; }
    let x = e.x, z = e.z, y: number;
    const jitter = () => this.rng() - 0.5;
    if (e.kind === 'microtube') {
      const t = this.rng() * 2 - 1;
      x = e.x + e.dx * t * e.halfTube + jitter() * 1.2;
      z = e.z + e.dz * t * e.halfTube + jitter() * 1.2;
      y = -e.depth + 0.12 + this.rng() * 0.3;
    } else if (e.kind === 'paddle') {
      x += jitter() * 1.6; z += jitter() * 1.6;
      y = -0.15 - this.rng() * 0.55;
    } else {
      x += jitter() * 1.0; z += jitter() * 1.0;
      y = -0.35 - this.rng() * 0.35;
    }
    if (initialFill) {
      y = -this.rng() * e.depth;
      const spread = e.kind === 'microtube' ? 2.5 : 6;
      x += jitter() * spread; z += jitter() * spread;
    }
    d[i * 4] = x; d[i * 4 + 1] = y; d[i * 4 + 2] = z;
  }

  /** 推进全部粒子（dt 为真实帧间隔秒，已截断） */
  update(dt: number, engine: DOEngine, shape: DOEngine['cfg']['pond']['shape']): void {
    const t0 = performance.now();
    this.time += dt;
    const d = this.data;
    const t = this.time;
    const depth = engine.cfg.pond.depth;
    const flow = this.flowOut;
    const active = this.activeList.length > 0;
    for (let i = 0; i < this.count; i++) {
      const o = i * 4;
      const y0 = d[o + 1];
      if (y0 < -1000) {
        if (active) this.spawn(i, false);
        continue;
      }
      let x = d[o], y = y0, z = d[o + 2];
      y += this.rise[i] * dt;
      const df = Math.min(1, Math.max(0, -y / depth));
      engine.sampleFlow(x, z, df, flow);
      const ph = this.phase[i];
      x += (flow.u + Math.sin(t * 3.1 + ph) * 0.1) * dt;
      z += (flow.v + Math.cos(t * 2.7 + ph * 1.7) * 0.09) * dt;
      if (y > -0.03 || !pointInShape(x, z, shape)) {
        this.spawn(i, false);
        continue;
      }
      d[o] = x; d[o + 1] = y; d[o + 2] = z;
    }
    this.updateMs = performance.now() - t0;
  }

  /** Canvas2D 俯视模式抽样 */
  forTopDown(step: number, cb: (x: number, z: number, size: number, alpha: number) => void): void {
    const d = this.data;
    for (let i = 0; i < this.count; i += step) {
      const o = i * 4;
      if (d[o + 1] < -100) continue;
      const depthFrac = Math.min(1, -d[o + 1] / 2);
      cb(d[o], d[o + 2], d[o + 3], 0.25 + 0.5 * (1 - depthFrac));
    }
  }
}
