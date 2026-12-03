// 溶氧空间分布仿真引擎（纯 TypeScript，无 DOM 依赖）
//
// 数值模型：
//  - 三维网格（x 宽 / y 长 / k 水深分层），单元等体积；形状掩码刻画塘口轮廓
//  - 输运：设备诱导流场的一阶迎风格式平流（CFL<1）+ 水平湍流扩散 + 层间交换
//  - 反应：大气复氧、藻类光合/呼吸、虾呼吸（底栖权重）、底质耗氧 SOD、
//          残饵粪便 BOD、增氧机氧转移（SOTR × 温度/亏氧修正，空间核分配）
//  - 2s 固定子步长，保证显式格式稳定；所有阈值判定按步长（±2s 仿真时间）
//  - 事件检测：DO<阈值 的面积占比、连通持续段（Episode）、逐单元低氧累计时长
import {
  Aerator, Episode, FeedingPlan, FieldSnapshot, ForecastSummary, Pond,
  SeriesPoint, Settings, StrategyId, WeatherKind,
} from './types';
import { BOTTOM_INFO, buildGrid, GridSpec, normToWorld, pointInShape } from './geometry';
import {
  AERATOR_SPECS, daylightFactor, doSaturation, q10, shrimpRespirationRate,
  waterTempAt, WEATHER_INFO, tariffPriceAt, FEED_POND_O2_PER_KG,
} from './model';

export const SIM_DT = 2; // 仿真步长（秒）
const SAMPLE_EVERY = 300; // 序列采样间隔（秒）= 5 分钟
const EP_AREA_START = 0.02; // 低氧面积占比超过 2% 判定事件开始
const EP_AREA_END = 0.005; // 回落至 0.5% 以下
const EP_GRACE_SEC = 300; // 持续 5 分钟确认结束

/** 调试开关：true 时每阶段检查 NaN（自检脚本可开启） */
export let DO_DEBUG = false;
export function setDoDebug(v: boolean): void { DO_DEBUG = v; }
function debugFinite(arr: Float32Array, mask: Uint8Array, count: number, phase: string, step: number): void {
  if (!DO_DEBUG) return;
  for (let id = 0; id < count; id++) {
    if (mask[id] && !Number.isFinite(arr[id])) {
      // eslint-disable-next-line no-console
      console.error(`[DO-DEBUG] NaN after ${phase} at step ${step}, id=${id}`);
      throw new Error(`NaN after ${phase} step ${step} id ${id}`);
    }
  }
}

export type Policy = StrategyId | 'manual';

export interface EngineConfig {
  pond: Pond;
  aerators: Aerator[];
  feeding: FeedingPlan;
  settings: Settings;
  weather: WeatherKind;
  tempBase: number;
  policy: Policy;
  /** 起始钟表小时 */
  startHour: number;
  /** 网格目标单元边长 m（预测/对比可用较粗网格提速） */
  cellM?: number;
  nl?: number;
}

interface DeviceField {
  aero: Aerator;
  wx: number; wy: number;
  dirX: number; dirY: number;
  /** 氧源空间分配稀疏表（网格线性索引 + 归一前权重） */
  src: Array<{ id: number; w: number }>;
  srcSum: number;
  /** 当前是否被策略开启 */
  on: boolean;
  /** 该设备折算后的 SOTR kg O2/h（含功率/规格缩放） */
  sotr: number;
  /** 气泡发射速率（粒子/秒，视觉系统用） */
  bubbleRate: number;
  bubbleMm: number;
  kind: Aerator['kind'];
  spec: number;
}

export interface CellStats {
  min: number;
  avg: number;
  bottomMin: number;
  lowFrac: number;
  critFrac: number;
  nActive: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** 确定性伪随机（mulberry32），供气泡系统/测试使用 */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class DOEngine {
  readonly cfg: EngineConfig;
  readonly grid: GridSpec;
  readonly mask: Uint8Array;
  C: Float32Array;
  private tmp: Float32Array;

  // 流场/混合系数（按网格索引）
  private u: Float32Array;
  private v: Float32Array;
  private dh: Float32Array;
  private kv: Float32Array;
  private devices: DeviceField[] = [];
  private fieldSig = '';
  private flowSig = '';

  // 时间与统计
  simSec = 0;
  readonly startHour: number;
  clockHour: number;
  series: SeriesPoint[] = [];
  episodes: Episode[] = [];
  lowDurationMin: Float32Array;
  energyKwh = 0;
  cost = 0;
  energyByHour = new Float64Array(24);
  deviceOnMinutes: Record<string, number> = {};
  smartOn = false;

  private nextSample = 0;
  private epActive = false;
  private epStartSec = 0;
  private epMin = Infinity;
  private epMinSec = 0;
  private epMaxLow = 0;
  private epMaxCrit = 0;
  private epPeakMask: Uint8Array | null = null;
  private lastLowSec = -1e9;
  private stepCount = 0;

  // 预计算生物量
  private shrimpBiomassKg = 0;
  private fert = 1;
  private layerW: number[] = [];
  private nCol = 0;

  constructor(cfg: EngineConfig) {
    this.cfg = cfg;
    this.startHour = cfg.startHour;
    this.clockHour = cfg.startHour % 24;
    this.grid = buildGrid(cfg.pond, { cellM: cfg.cellM ?? 2.4, nl: cfg.nl ?? 4 });
    const g = this.grid;
    const n = g.count;
    this.mask = new Uint8Array(n);
    this.C = new Float32Array(n);
    this.tmp = new Float32Array(n);
    this.u = new Float32Array(n);
    this.v = new Float32Array(n);
    this.dh = new Float32Array(n);
    this.kv = new Float32Array(n);
    this.lowDurationMin = new Float32Array(n);

    // 形状掩码（水平柱所有层一致）
    let nCol = 0;
    for (let j = 0; j < g.nz; j++) {
      for (let i = 0; i < g.nx; i++) {
        if (pointInShape(g.cx(i), g.cz(j), cfg.pond.shape)) {
          nCol++;
          for (let k = 0; k < g.nl; k++) this.mask[g.idx(i, j, k)] = 1;
        }
      }
    }
    this.nCol = nCol;

    // 虾生物量与层权重（底栖：越底层权重越大）
    const f = cfg.feeding;
    this.shrimpBiomassKg = (f.densityPerMu * cfg.pond.area) / 666.6667 * (f.avgWeightG / 1000);
    const fw = (cfg.feeding.feedKgPerDay / cfg.pond.area) / 0.025; // 相对集约投喂强度
    this.fert = clamp(fw, 0.5, 1.8);
    this.layerW = [];
    let wsum = 0;
    for (let k = 0; k < g.nl; k++) {
      const w = 1 + 3 * Math.pow(k / Math.max(g.nl - 1, 1), 2);
      this.layerW.push(w); wsum += w;
    }
    this.layerW = this.layerW.map((w) => w / wsum);

    this.initField();
    this.rebuildDeviceFields(true);
    // 按初始策略解析开关并构建流场
    const ons0 = this.resolveOn();
    let sig0 = '';
    this.devices.forEach((d, i) => { d.on = !!ons0[i]; sig0 += d.on ? '1' : '0'; });
    this.flowSig = sig0;
    this.rebuildFlow();
    this.recordSample(true);
  }

  // ---------- 初始化 ----------
  private initField(): void {
    const g = this.grid;
    const wi = WEATHER_INFO[this.cfg.weather];
    const T0 = waterTempAt(this.cfg.tempBase + wi.tempOffset * 0.3, this.startHour, this.cfg.pond.depth);
    const cs0 = doSaturation(T0, 15);
    // 初始场代表“起始时刻”的实际 DO：按天气晴雨给出傍晚/日间基线
    // 晴好午后藻类产氧可接近过饱和；阴雨约为饱和的 0.9 倍；底层略低（分层）
    const baseFactor = 0.88 + 0.2 * wi.light; // 晴1.08 / 多云0.99 / 阴0.93 / 雨0.91
    for (let k = 0; k < g.nl; k++) {
      const layerFactor = 1 - 0.06 * k; // 表高底低
      const c = clamp(cs0 * baseFactor * layerFactor, 0.5, 13);
      for (let j = 0; j < g.nz; j++) {
        for (let i = 0; i < g.nx; i++) {
          const id = g.idx(i, j, k);
          if (this.mask[id]) this.C[id] = c;
        }
      }
    }
  }

  /** 外部更新配置（设备开关/策略/天气/水温/电价） */
  updateConfig(patch: Partial<EngineConfig>): void {
    Object.assign(this.cfg, patch);
    this.rebuildDeviceFields(false);
    // 重建设备场后重新解析策略开关，保证流场与当前开关一致
    const ons = this.resolveOn();
    let sig = '';
    this.devices.forEach((d, i) => { d.on = !!ons[i]; sig += d.on ? '1' : '0'; });
    this.flowSig = sig;
    this.rebuildFlow();
  }

  // ---------- 设备场构建 ----------
  private deviceSignature(): string {
    return this.cfg.aerators
      .map((a) => `${a.id}:${a.nx.toFixed(4)},${a.ny.toFixed(4)},${a.angle.toFixed(3)},${a.powerKw},${a.spec},${a.enabled ? 1 : 0}`)
      .join('|') + `#${this.cfg.policy}`;
  }

  private rebuildDeviceFields(force: boolean): void {
    const sig = this.deviceSignature();
    if (!force && sig === this.fieldSig) return;
    this.fieldSig = sig;
    const pond = this.cfg.pond;
    const fields: DeviceField[] = [];
    for (const a of this.cfg.aerators) {
      const w = normToWorld(a.nx, a.ny, pond.shape);
      const spec0 = AERATOR_SPECS[a.kind];
      let scale = a.powerKw / spec0.power;
      if (a.kind === 'paddle') scale *= a.spec / 2;
      else if (a.kind === 'impeller') scale *= a.spec / 70;
      else scale *= a.spec / 24; // 微孔管按管长比例
      const sotr = spec0.sotr * scale;
      const df: DeviceField = {
        aero: a, wx: w.x, wy: w.y,
        dirX: Math.cos(a.angle), dirY: Math.sin(a.angle),
        src: [], srcSum: 0, on: false, sotr,
        bubbleRate: spec0.bubbleRate * clamp(scale, 0.4, 2.2),
        bubbleMm: spec0.bubbleMm, kind: a.kind, spec: a.spec,
      };
      // 氧源空间核
      const g = this.grid;
      const R = spec0.mixRadius * clamp(Math.sqrt(scale), 0.7, 1.5);
      const sigma = a.kind === 'microtube' ? 2.4 : R * 0.32;
      const reach = R * 1.6;
      const halfTube = a.kind === 'microtube' ? a.spec / 2 : 0;
      for (let k = 0; k < g.nl; k++) {
        const zf = (k + 0.5) / g.nl;
        const depthProf = a.kind === 'paddle'
          ? Math.exp(-zf * 1.6)
          : a.kind === 'impeller' ? 0.6 + 0.4 * (1 - zf)
          : 0.75 + 0.25 * (1 - zf);
        for (let j = 0; j < g.nz; j++) {
          const cy = g.cz(j);
          for (let i = 0; i < g.nx; i++) {
            const id = g.idx(i, j, k);
            if (!this.mask[id]) continue;
            const cx = g.cx(i);
            let kern = 0;
            if (a.kind === 'microtube') {
              // 到管段的距离
              const t = clamp(((cx - df.wx) * df.dirX + (cy - df.wy) * df.dirY) / Math.max(halfTube, 1e-3), -1, 1);
              const px = df.wx + df.dirX * t * halfTube;
              const py = df.wy + df.dirY * t * halfTube;
              const d = Math.hypot(cx - px, cy - py);
              if (d < reach) kern = Math.exp(-(d * d) / (2 * sigma * sigma)) * (0.5 + 0.5 * (1 - Math.abs(t)));
            } else {
              const d = Math.hypot(cx - df.wx, cy - df.wy);
              if (d < reach) kern = Math.exp(-(d * d) / (2 * sigma * sigma));
            }
            if (kern > 0.02) {
              const wgt = kern * depthProf;
              df.src.push({ id, w: wgt });
              df.srcSum += wgt;
            }
          }
        }
      }
      fields.push(df);
    }
    this.devices = fields;
  }

  /** 依据设备位置/朝向重建流场与混合系数 */
  private rebuildFlow(): void {
    const g = this.grid;
    this.u.fill(0); this.v.fill(0); this.dh.fill(0); this.kv.fill(0);
    const wind = WEATHER_INFO[this.cfg.weather].wind;
    const windAng = 0.7;
    const wdx = Math.cos(windAng), wdy = Math.sin(windAng);

    for (let k = 0; k < g.nl; k++) {
      const zf = (k + 0.5) / g.nl;
      for (let j = 0; j < g.nz; j++) {
        const cy = g.cz(j);
        for (let i = 0; i < g.nx; i++) {
          const id = g.idx(i, j, k);
          if (!this.mask[id]) continue;
          const cx = g.cx(i);
          // 背景风致表层流 + 背景扩散
          const surf = Math.exp(-zf * 3.2);
          this.u[id] += wdx * 0.028 * wind * surf;
          this.v[id] += wdy * 0.028 * wind * surf;
          this.dh[id] = 0.004 + 0.008 * wind;
          this.kv[id] = 0.002;

          for (const d of this.devices) {
            if (!d.on) continue;
            const sp = AERATOR_SPECS[d.kind];
            const scale = d.sotr / sp.sotr; // 综合规模比
            const Vmax = sp.flowSpeed * clamp(Math.sqrt(scale), 0.7, 1.6);
            const R = sp.mixRadius * clamp(Math.sqrt(scale), 0.7, 1.5);
            let infl = 0;
            if (d.kind === 'paddle') {
              const dx = cx - d.wx, dy = cy - d.wy;
              const along = dx * d.dirX + dy * d.dirY;
              const perp = -dx * d.dirY + dy * d.dirX;
              const lf = Math.exp(-zf * (3.6 - 2 * sp.mixDepthFrac));
              const jet = Vmax * Math.exp(-(perp * perp) / (2 * 5.5 * 5.5))
                * Math.exp(-Math.max(along, 0) / (R * 1.15))
                * (along >= -8 ? 1 : Math.exp((along + 8) / 6)) * lf;
              this.u[id] += d.dirX * jet;
              this.v[id] += d.dirY * jet;
              infl = clamp(jet / Math.max(Vmax, 1e-6), 0, 1);
            } else if (d.kind === 'impeller') {
              const dx = cx - d.wx, dy = cy - d.wy;
              const r = Math.hypot(dx, dy);
              const q = r / (R * 0.75);
              const prof = q * Math.exp(1 - q); // 中心 0，q=1 处峰值
              const lf = 1 - 0.25 * zf;
              const ur = Vmax * prof * lf;
              if (r > 1e-6) {
                this.u[id] += (dx / r) * ur;
                this.v[id] += (dy / r) * ur;
              }
              infl = clamp(prof * lf, 0, 1);
            } else {
              // 微孔管：沿管段的气泡羽流
              const halfTube = d.spec / 2;
              const t = clamp(((cx - d.wx) * d.dirX + (cy - d.wy) * d.dirY) / Math.max(halfTube, 1e-3), -1, 1);
              const px = d.wx + d.dirX * t * halfTube;
              const py = d.wy + d.dirY * t * halfTube;
              const dx = cx - px, dy = cy - py;
              const dist = Math.hypot(dx, dy);
              const plume = Vmax * Math.exp(-(dist * dist) / (2 * 2.2 * 2.2)) * (0.55 + 0.45 * (1 - Math.abs(t)))
                * (0.6 + 0.4 * (1 - zf));
              this.u[id] += d.dirX * plume * 0.5;
              this.v[id] += d.dirY * plume * 0.5;
              if (dist > 0.01) {
                this.u[id] += (dx / dist) * plume * 0.35;
                this.v[id] += (dy / dist) * plume * 0.35;
              }
              infl = clamp(plume / Math.max(Vmax, 1e-6), 0, 1);
            }
            this.dh[id] = Math.min(0.1, this.dh[id] + infl * (d.kind === 'microtube' ? 0.07 : 0.05));
            this.kv[id] = Math.min(0.04, this.kv[id] + infl * (d.kind === 'microtube' ? 0.03 : d.kind === 'impeller' ? 0.022 : 0.016));
          }
        }
      }
    }
  }

  /** 当前策略解析后处于开启状态的设备 id（供气泡发射/渲染同步） */
  activeAeratorIds(): string[] {
    return this.devices.filter((d) => d.on).map((d) => d.aero.id);
  }

  /** 气泡系统采样流场（世界坐标 x,y 米，depthFrac 0表→1底） */
  sampleFlow(wx: number, wy: number, depthFrac: number, out: { u: number; v: number }): void {
    const g = this.grid;
    const b = g.bboxW, h = g.bboxH;
    // 世界中心原点 -> 网格浮点坐标
    const fi = (wx + b / 2) / g.dx - 0.5;
    const fj = (wy + h / 2) / g.dz - 0.5;
    const i = clamp(Math.round(fi), 0, g.nx - 1);
    const j = clamp(Math.round(fj), 0, g.nz - 1);
    const k = clamp(Math.floor(depthFrac * g.nl), 0, g.nl - 1);
    const id = g.idx(i, j, k);
    if (this.mask[id]) { out.u = this.u[id]; out.v = this.v[id]; }
    else { out.u = 0; out.v = 0; }
  }

  /** 当前各设备是否开启（策略解析后） */
  resolveOn(): boolean[] {
    const hour = this.clockHour;
    const pol = this.cfg.policy;
    const ons: boolean[] = [];
    if (pol === 'manual') {
      for (const a of this.cfg.aerators) ons.push(a.enabled);
      return ons;
    }
    if (pol === 'always') {
      for (const a of this.cfg.aerators) ons.push(true);
      return ons;
    }
    if (pol === 'night') {
      const s = this.cfg.settings.nightStart, e = this.cfg.settings.nightEnd;
      const on = s <= e ? (hour >= s && hour < e) : (hour >= s || hour < e);
      for (const a of this.cfg.aerators) ons.push(on);
      return ons;
    }
    if (pol === 'split') {
      let on = false;
      for (const [s, e] of this.cfg.settings.splitWindows) {
        if (s <= e ? (hour >= s && hour < e) : (hour >= s || hour < e)) on = true;
      }
      for (const a of this.cfg.aerators) ons.push(on);
      return ons;
    }
    // smart：按全塘最低 DO 滞回控制整组设备
    const st = this.getStats();
    if (!this.smartOn) {
      if (st.min < this.cfg.settings.smartOn) this.smartOn = true;
    } else if (st.min > this.cfg.settings.smartOff) {
      this.smartOn = false;
    }
    for (const a of this.cfg.aerators) ons.push(this.smartOn);
    return ons;
  }

  // ---------- 主步进 ----------
  step(dt: number = SIM_DT): void {
    const g = this.grid;
    const dtH = dt / 3600;
    this.simSec += dt;
    this.stepCount++;
    const absHour = this.startHour + this.simSec / 3600;
    this.clockHour = ((absHour % 24) + 24) % 24;
    const hour = this.clockHour;

    // 策略 -> 设备开关
    const ons = this.resolveOn();
    let flowSig = '';
    for (let di = 0; di < this.devices.length; di++) {
      const d = this.devices[di];
      const on = !!ons[di];
      d.on = on;
      flowSig += on ? '1' : '0';
      if (on) {
        const id = d.aero.id;
        this.deviceOnMinutes[id] = (this.deviceOnMinutes[id] ?? 0) + dt / 60;
      }
    }
    if (flowSig !== this.flowSig) {
      this.flowSig = flowSig;
      this.rebuildFlow();
    }

    // 能耗/电费（按实际开启功率）
    let power = 0;
    for (let di = 0; di < this.devices.length; di++) {
      if (this.devices[di].on) power += this.devices[di].aero.powerKw * 0.92; // 负载率
    }
    this.energyKwh += (power * dt) / 3600;
    this.energyByHour[Math.floor(hour) % 24] += (power * dt) / 3600;
    this.cost += (power * dt) / 3600 * tariffPriceAt(this.cfg.settings, hour);

    // 环境
    const wi = WEATHER_INFO[this.cfg.weather];
    const T = waterTempAt(this.cfg.tempBase + wi.tempOffset * 0.3, hour, this.cfg.pond.depth);
    const cs = doSaturation(T, 15);
    const light = daylightFactor(hour) * wi.light;
    const qT = q10(T, 28, 2.1);
    const fert = this.fert;
    // 藻类总光合峰值（表层 mg/L/h，强光）：集约塘绿水可达 2.5~3.5
    const photoMax = 3.4 * fert;
    // 藻类/浮游生物夜间与全天呼吸（约 0.08~0.15 mg/L/h）
    const plankR = 0.1 * fert * q10(T, 28, 2.0);
    const shrimpRPerKg = shrimpRespirationRate(T, this.cfg.feeding.avgWeightG, 1);
    // 投喂后摄食活动脉冲 + 夜间活动增强
    let act = 1;
    for (const fh of this.cfg.feeding.feedHours) {
      const since = (hour - fh + 24) % 24;
      if (since < 2.5) act = Math.max(act, 1.22 - 0.22 * (since / 2.5));
    }
    if (daylightFactor(hour) === 0) act *= 1.1;
    const shrimpTotalGH = this.shrimpBiomassKg * shrimpRPerKg * act;
    const cellVol = g.dx * g.dz * g.layerThick;
    const sodBase = BOTTOM_INFO[this.cfg.pond.bottom].sod * (0.8 + 0.4 * fert);
    const feedWasteGH = (this.cfg.feeding.feedKgPerDay * 1000 * FEED_POND_O2_PER_KG) / 24;
    const kLaAtm = 0.04 + 0.12 * wi.wind + (this.cfg.weather === 'rain' ? 0.05 : 0);
    const tempOTR = Math.pow(1.024, T - 20);

    const C = this.C;
    const warn = this.cfg.settings.doWarning;
    const crit = this.cfg.settings.doCritical;
    const nActiveCells = this.nCol * g.nl;

    // ===== 1) 反应项（原地） =====
    for (let k = 0; k < g.nl; k++) {
      const zc = (k + 0.5) * g.layerThick;
      const lightAtten = Math.exp(-1.15 * zc);
      const isBottom = k === g.nl - 1;
      // 该层每个单元分到的虾呼吸浓度速率：总耗氧 × 层权重 /（该层柱数 × 单元体积）
      const shrimpRateCell = (shrimpTotalGH * this.layerW[k]) / (this.nCol * cellVol);
      for (let j = 0; j < g.nz; j++) {
        for (let i = 0; i < g.nx; i++) {
          const id = g.idx(i, j, k);
          if (!this.mask[id]) continue;
          let rate = 0; // mg/L/h
          // 大气复氧（表层）
          if (k === 0) rate += kLaAtm * (cs - C[id]);
          // 藻类光合（有光）
          if (light > 0) rate += photoMax * light * lightAtten * q10(T, 28, 1.8);
          // 藻类/浮游生物呼吸（全天，表层略高）
          rate -= plankR * (0.85 + 0.15 * lightAtten);
          // 虾呼吸（底栖层权重）
          rate -= shrimpRateCell;
          // 底质耗氧
          if (isBottom) rate -= sodBase / g.layerThick;
          // 残饵粪便 BOD：55% 沉底（按底单元分摊），45% 水柱（所有单元均匀）
          if (isBottom) rate -= (feedWasteGH * 0.55) / this.nCol / cellVol;
          rate -= (feedWasteGH * 0.45) / nActiveCells / cellVol;
          C[id] = clamp(C[id] + rate * dtH, 0, 14);
        }
      }
    }
    // 增氧机源（稀疏核，按当地亏氧逐单元）
    for (const d of this.devices) {
      if (!d.on || d.srcSum <= 0) continue;
      const otrGH = d.sotr * 1000 * tempOTR; // kg/h -> g/h
      for (const e of d.src) {
        const deficit = clamp((cs - C[e.id]) / cs, 0.03, 1);
        const massGH = otrGH * (e.w / d.srcSum) * deficit; // 分配到该单元的 g/h
        C[e.id] = clamp(C[e.id] + (massGH / cellVol) * dtH, 0, 14);
      }
    }
    debugFinite(C, this.mask, g.count, 'reaction', this.stepCount);

    // ===== 2) 水平平流：半拉格朗日 + 掩码感知双线性插值（低数值扩散、稳定） =====
    {
      const T = this.tmp;
      const nx = g.nx, nz = g.nz, nl = g.nl;
      for (let k = 0; k < nl; k++) {
        for (let j = 0; j < nz; j++) {
          for (let i = 0; i < nx; i++) {
            const id = g.idx(i, j, k);
            if (!this.mask[id]) { T[id] = C[id]; continue; }
            // 反向轨迹：单元中心坐标以 i/j 为整数中心
            const gx = i - (this.u[id] * dt) / g.dx;
            const gy = j - (this.v[id] * dt) / g.dz;
            let x0 = Math.floor(gx), y0 = Math.floor(gy);
            const fx = gx - x0, fy = gy - y0;
            // 夹到网格范围
            const cx0 = clamp(x0, 0, nx - 1), cx1 = clamp(x0 + 1, 0, nx - 1);
            const cy0 = clamp(y0, 0, nz - 1), cy1 = clamp(y0 + 1, 0, nz - 1);
            // 双线性权重（越界节点权重并入夹取节点）
            const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
            let sum = 0, acc = 0;
            const nodes: Array<[number, number, number]> = [
              [cx0, cy0, w00], [cx1, cy0, w10], [cx0, cy1, w01], [cx1, cy1, w11],
            ];
            for (const [ni, nj, w] of nodes) {
              const nid = g.idx(ni, nj, k);
              if (w > 0 && this.mask[nid]) { acc += C[nid] * w; sum += w; }
            }
            T[id] = sum > 1e-6 ? acc / sum : C[id];
          }
        }
      }
      this.C = T; this.tmp = C;
      debugFinite(this.C, this.mask, g.count, 'advection', this.stepCount);
    }

    // ===== 3) 水平扩散（保守） + 层间保守交换（界面成对通量） =====
    {
      const src = this.C;
      const dst = this.tmp;
      const nx = g.nx, nz = g.nz, nl = g.nl;
      // 3a) 水平扩散：dst 先写入 源场 + 水平扩散增量
      for (let k = 0; k < nl; k++) {
        for (let j = 0; j < nz; j++) {
          for (let i = 0; i < nx; i++) {
            const id = g.idx(i, j, k);
            if (!this.mask[id]) { dst[id] = src[id]; continue; }
            const c = src[id];
            let lap = 0;
            const dh = this.dh[id];
            if (i > 0 && this.mask[g.idx(i - 1, j, k)]) lap += (src[g.idx(i - 1, j, k)] - c) / (g.dx * g.dx);
            if (i < nx - 1 && this.mask[g.idx(i + 1, j, k)]) lap += (src[g.idx(i + 1, j, k)] - c) / (g.dx * g.dx);
            if (j > 0 && this.mask[g.idx(i, j - 1, k)]) lap += (src[g.idx(i, j - 1, k)] - c) / (g.dz * g.dz);
            if (j < nz - 1 && this.mask[g.idx(i, j + 1, k)]) lap += (src[g.idx(i, j + 1, k)] - c) / (g.dz * g.dz);
            dst[id] = c + dh * lap * dt;
          }
        }
      }
      // 3b) 层间交换：每个界面 k|k+1 做等质量成对增减（单元等体积，浓度增量相反）
      for (let k = 0; k < nl - 1; k++) {
        for (let j = 0; j < nz; j++) {
          for (let i = 0; i < nx; i++) {
            const idA = g.idx(i, j, k);
            const idB = g.idx(i, j, k + 1);
            if (!this.mask[idA] || !this.mask[idB]) continue;
            const kvf = 0.5 * (this.kv[idA] + this.kv[idB]);
            const flux = kvf * (src[idB] - src[idA]) * dt;
            dst[idA] += flux;
            dst[idB] -= flux;
          }
        }
      }
      // 统一截断到物理范围
      for (let id = 0; id < g.count; id++) {
        if (this.mask[id]) dst[id] = clamp(dst[id], 0, 14);
      }
      this.C = dst; this.tmp = src;
      debugFinite(this.C, this.mask, g.count, 'diffusion', this.stepCount);
    }

    // ===== 4) 统计 / 事件 / 低氧累计 =====
    const st = this.getStats();
    if (st.min < warn) {
      for (let id = 0; id < g.count; id++) {
        if (this.mask[id] && this.C[id] < warn) this.lowDurationMin[id] += dt / 60;
      }
    }
    this.updateEpisode(st, warn, crit);

    if (this.simSec >= this.nextSample) {
      this.recordSample(false, st);
      this.nextSample += SAMPLE_EVERY;
    }
  }

  private updateEpisode(st: CellStats, warn: number, crit: number): void {
    const low = st.lowFrac;
    if (!this.epActive) {
      if (low >= EP_AREA_START && st.min < warn) {
        this.epActive = true;
        this.epStartSec = this.simSec;
        this.epMin = st.min; this.epMinSec = this.simSec;
        this.epMaxLow = low; this.epMaxCrit = st.critFrac;
        this.epPeakMask = this.buildLowMask(warn);
        this.lastLowSec = this.simSec;
      }
    } else {
      if (low > EP_AREA_END) this.lastLowSec = this.simSec;
      if (st.min < this.epMin) { this.epMin = st.min; this.epMinSec = this.simSec; }
      if (low > this.epMaxLow) { this.epMaxLow = low; this.epPeakMask = this.buildLowMask(warn); }
      if (st.critFrac > this.epMaxCrit) this.epMaxCrit = st.critFrac;
      if (this.simSec - this.lastLowSec >= EP_GRACE_SEC) this.closeEpisode();
    }
    void crit;
  }

  private buildLowMask(warn: number): Uint8Array {
    const m = new Uint8Array(this.grid.count);
    for (let id = 0; id < this.grid.count; id++) if (this.mask[id] && this.C[id] < warn) m[id] = 1;
    return m;
  }

  private closeEpisode(): void {
    if (!this.epActive) return;
    const g = this.grid;
    const mkHour = (sec: number) => (this.startHour + sec / 3600) % 24;
    const ep: Episode = {
      startSec: this.epStartSec,
      endSec: this.simSec,
      startHour: mkHour(this.epStartSec),
      endHour: mkHour(this.simSec),
      minDo: this.epMin,
      minHour: mkHour(this.epMinSec),
      maxLowFrac: this.epMaxLow,
      maxCritFrac: this.epMaxCrit,
      durationMin: (this.simSec - this.epStartSec) / 60,
      level: this.epMin < this.cfg.settings.doCritical ? 'critical' : 'warning',
      peakMask: this.epPeakMask ?? undefined,
    };
    this.episodes.push(ep);
    this.epActive = false;
    this.epPeakMask = null;
    void g;
  }

  /** 运行结束时收口未关闭事件 */
  finishEpisodes(): void {
    if (this.epActive) this.closeEpisode();
    if (this.series.length === 0 || this.series[this.series.length - 1].t < this.simSec / 3600 - 1e-6) {
      this.recordSample(false);
    }
  }

  getStats(): CellStats {
    const g = this.grid;
    let min = Infinity, sum = 0, bottomMin = Infinity, n = 0;
    let lowN = 0, critN = 0;
    const warn = this.cfg.settings.doWarning;
    const crit = this.cfg.settings.doCritical;
    const bottomK = g.nl - 1;
    for (let k = 0; k < g.nl; k++) {
      for (let j = 0; j < g.nz; j++) {
        for (let i = 0; i < g.nx; i++) {
          const id = g.idx(i, j, k);
          if (!this.mask[id]) continue;
          const c = this.C[id];
          n++; sum += c;
          if (c < min) min = c;
          if (k === bottomK && c < bottomMin) bottomMin = c;
          if (c < warn) lowN++;
          if (c < crit) critN++;
        }
      }
    }
    if (n === 0) return { min: 0, avg: 0, bottomMin: 0, lowFrac: 0, critFrac: 0, nActive: 0 };
    return {
      min, avg: sum / n, bottomMin: bottomMin === Infinity ? min : bottomMin,
      lowFrac: lowN / n, critFrac: critN / n, nActive: n,
    };
  }

  private recordSample(initial: boolean, st?: CellStats): void {
    const s = st ?? this.getStats();
    const t = this.simSec / 3600;
    let power = 0;
    for (const d of this.devices) if (d.on) power += d.aero.powerKw * 0.92;
    this.series.push({
      t,
      hour: (this.startHour + t) % 24,
      min: s.min, avg: s.avg, bottomMin: s.bottomMin,
      lowFrac: s.lowFrac, critFrac: s.critFrac,
      powerKw: power, energyKwh: this.energyKwh,
    });
    if (initial) this.nextSample = SAMPLE_EVERY;
  }

  snapshot(): FieldSnapshot {
    return {
      nx: this.grid.nx, nz: this.grid.nz, nl: this.grid.nl,
      dx: this.grid.dx, dz: this.grid.dz, layerThick: this.grid.layerThick,
      bboxW: this.grid.bboxW, bboxH: this.grid.bboxH,
      c: this.C.slice(), mask: this.mask.slice(),
      lowDurationMin: this.lowDurationMin.slice(),
      clockHour: this.clockHour,
    };
  }

  summary(): ForecastSummary {
    const s = this.getStats();
    let minDo = Infinity, minHour = 0;
    let firstLowHour: number | null = null;
    let lowMinutes = 0, critMinutes = 0;
    for (const p of this.series) {
      if (p.min < minDo) { minDo = p.min; minHour = p.hour; }
      if (p.lowFrac > 0.005) {
        if (firstLowHour === null) firstLowHour = p.t; // 距起点小时（调用方按 startHour 换算）
        lowMinutes += SAMPLE_EVERY / 60;
      }
      if (p.critFrac > 0.005) critMinutes += SAMPLE_EVERY / 60;
    }
    // 用事件时长修正（采样可能漏掉短段）：优先用 episodes 累计
    const epLow = this.episodes.reduce((a, e) => a + e.durationMin, 0);
    const epCrit = this.episodes.filter((e) => e.level === 'critical').reduce((a, e) => a + e.durationMin, 0);
    return {
      minDo: isFinite(minDo) ? minDo : s.min,
      minHour,
      firstLowHour,
      lowMinutes: Math.max(lowMinutes, epLow),
      critMinutes: Math.max(critMinutes, epCrit),
      maxLowFrac: this.episodes.reduce((a, e) => Math.max(a, e.maxLowFrac), s.lowFrac),
      maxCritFrac: this.episodes.reduce((a, e) => Math.max(a, e.maxCritFrac), s.critFrac),
      episodes: this.episodes.map((e) => ({ ...e, peakMask: undefined })),
      energyKwh: this.energyKwh,
      energyByHour: Array.from(this.energyByHour),
      cost: this.cost,
      deviceOnMinutes: { ...this.deviceOnMinutes },
    };
  }
}

/** 同步跑完整段预测（自检/校准用） */
export function runForecastSync(cfg: EngineConfig, durationHours: number, dt: number = SIM_DT): ForecastResultLike {
  const eng = new DOEngine(cfg);
  const steps = Math.round((durationHours * 3600) / dt);
  for (let s = 0; s < steps; s++) eng.step(dt);
  eng.finishEpisodes();
  return { engine: eng, series: eng.series, summary: eng.summary(), field: eng.snapshot() };
}

export interface ForecastResultLike {
  engine: DOEngine;
  series: SeriesPoint[];
  summary: ForecastSummary;
  field: FieldSnapshot;
}

/** 异步分块跑预测（UI 用，可报告进度并让出主线程） */
export async function runForecast(
  cfg: EngineConfig,
  durationHours: number,
  onProgress?: (p: number) => void,
  dt: number = SIM_DT,
): Promise<ForecastResultLike> {
  const eng = new DOEngine(cfg);
  const steps = Math.round((durationHours * 3600) / dt);
  const chunk = 240; // 每块 480 仿真秒
  for (let s = 0; s < steps; s++) {
    eng.step(dt);
    if (s % chunk === 0) {
      onProgress?.(s / steps);
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  eng.finishEpisodes();
  onProgress?.(1);
  return { engine: eng, series: eng.series, summary: eng.summary(), field: eng.snapshot() };
}
