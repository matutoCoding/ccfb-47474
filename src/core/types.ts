// 领域模型类型定义 —— 塘口 / 增氧设备 / 投喂 / 预警 / 电价
// 所有核心仿真模块只依赖本文件与 geometry，不接触 DOM / IndexedDB。

export type ShapeKind = 'rect' | 'circle' | 'polygon';
export type BottomKind = 'mud' | 'sand' | 'concrete';
export type AeratorKind = 'paddle' | 'impeller' | 'microtube';
export type WeatherKind = 'sunny' | 'cloudy' | 'overcast' | 'rain';
export type WarnLevel = 'warning' | 'critical';
export type WarnSource = 'seed' | 'live' | 'forecast';
export type StrategyId = 'always' | 'night' | 'smart' | 'split';

/** 平面点（米，以塘口包围盒中心为原点；多边形直接使用该坐标系） */
export interface Pt {
  x: number;
  y: number;
}

export interface PondShape {
  kind: ShapeKind;
  /** 矩形：宽（x 方向，米） */
  width?: number;
  /** 矩形：长（y 方向，米） */
  length?: number;
  /** 圆形：半径（米） */
  radius?: number;
  /** 多边形顶点（米，中心坐标系，≥3 点） */
  points?: Pt[];
}

export interface Pond {
  id: string;
  name: string;
  code: string;
  shape: PondShape;
  /** 平均水深（米） */
  depth: number;
  /** 底质 */
  bottom: BottomKind;
  /** 面积 m²（由形状计算后冗余存储便于展示） */
  area: number;
  /** 水体体积 m³ */
  volume: number;
  createdAt: number;
  note?: string;
}

export interface Aerator {
  id: string;
  pondId: string;
  kind: AeratorKind;
  name: string;
  /** 归一化位置 0..1（相对包围盒，x 向右、y 向下/向北映射由视图决定） */
  nx: number;
  ny: number;
  /** 朝向角（弧度）：水车=水流方向；微孔管=管段方向 */
  angle: number;
  /** 额定功率 kW */
  powerKw: number;
  /** 规格：水车=叶轮数(2/4)；叶轮=叶轮直径 cm；微孔管=管长 m */
  spec: number;
  /** 当前是否开启（实时仿真手动状态） */
  enabled: boolean;
  createdAt: number;
}

export interface FeedingPlan {
  pondId: string;
  /** 放苗密度 尾/亩 */
  densityPerMu: number;
  /** 平均规格 g/尾 */
  avgWeightG: number;
  /** 日投喂量 kg/天 */
  feedKgPerDay: number;
  /** 日投喂餐次 */
  mealsPerDay: number;
  /** 投喂时刻（小时，0..24），长度与餐次对应 */
  feedHours: number[];
}

export interface WarningRecord {
  id: string;
  pondId: string;
  pondName: string;
  /** 记录时间（epoch ms） */
  time: number;
  /** 仿真钟标签，如 “第2天 03:40” */
  clockLabel: string;
  level: WarnLevel;
  /** 过程最低溶氧 mg/L */
  minDo: number;
  /** 峰值低氧面积占比 0..1（DO<阈值） */
  maxLowAreaPct: number;
  /** 峰值严重低氧面积占比（DO<临界值） */
  maxCritAreaPct: number;
  /** 持续时长（分钟） */
  durationMin: number;
  source: WarnSource;
  /** 触发时使用的策略名 */
  strategyLabel?: string;
  acknowledged?: boolean;
}

export interface TariffPeriod {
  name: '峰' | '平' | '谷';
  /** 起始小时 0..23 */
  start: number;
  /** 结束小时（不含），可等于 24 */
  end: number;
  /** 电价 元/kWh */
  price: number;
}

export interface Settings {
  key: 'app-settings';
  tariff: TariffPeriod[];
  doWarning: number;
  doCritical: number;
  weather: WeatherKind;
  waterTemp: number;
  /** 夜间定时策略窗口 */
  nightStart: number;
  nightEnd: number;
  /** 智能联动滞回阈值 */
  smartOn: number;
  smartOff: number;
  /** 节能分段窗口（两段） */
  splitWindows: Array<[number, number]>;
}

/** 一条时间序列采样点 */
export interface SeriesPoint {
  /** 距仿真起点的小时数 */
  t: number;
  /** 钟表小时（0..24，可超 24 表示次日） */
  hour: number;
  min: number;
  avg: number;
  bottomMin: number;
  /** DO<警告阈值 的水体体积占比 */
  lowFrac: number;
  /** DO<临界阈值 占比 */
  critFrac: number;
  /** 瞬时运行功率 kW */
  powerKw: number;
  /** 累计电量 kWh */
  energyKwh: number;
}

export interface Episode {
  startSec: number;
  endSec: number;
  startHour: number;
  endHour: number;
  minDo: number;
  minHour: number;
  maxLowFrac: number;
  maxCritFrac: number;
  /** 持续时长（分钟） */
  durationMin: number;
  level: WarnLevel;
  /** 峰值时低氧掩码（网格索引），可选 */
  peakMask?: Uint8Array;
}

export interface ForecastSummary {
  minDo: number;
  minHour: number;
  /** 首次低于警告阈值的小时 */
  firstLowHour: number | null;
  /** 低于警告阈值累计分钟 */
  lowMinutes: number;
  /** 低于临界阈值累计分钟 */
  critMinutes: number;
  maxLowFrac: number;
  maxCritFrac: number;
  episodes: Episode[];
  energyKwh: number;
  energyByHour: number[];
  cost: number;
  /** 各设备开机分钟 */
  deviceOnMinutes: Record<string, number>;
}

export interface ForecastResult {
  series: SeriesPoint[];
  summary: ForecastSummary;
  /** 结束时刻网格场（用于展示） */
  field?: FieldSnapshot;
}

export interface FieldSnapshot {
  nx: number;
  nz: number;
  nl: number;
  dx: number;
  dz: number;
  layerThick: number;
  bboxW: number;
  bboxH: number;
  /** 网格中心 DO，长度 nx*nz*nl，层优先还是 x 优先见 engine 索引约定 */
  c: Float32Array;
  /** 有效水体单元掩码 */
  mask: Uint8Array;
  /** 累计低氧时长（分钟） */
  lowDurationMin: Float32Array;
  clockHour: number;
}
