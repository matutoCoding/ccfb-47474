// 溶氧生物地球化学模型参数与经验公式
// 单位约定：DO = mg/L（= g/m³）；时间内部统一用秒，对外时钟用小时。
import type { AeratorKind, Settings, StrategyId, WeatherKind } from './types';

/** 标准大气压下淡水饱和溶氧 mg/L（USGS/Carpenter 多项式，T ℃，0~35℃ 精度 ±0.1） */
export function doSaturation(tempC: number, salinity = 0): number {
  const T = clampNum(tempC, -2, 40);
  // 淡水饱和浓度多项式（mg/L，1 atm）
  let cs = 14.652 - 0.41022 * T + 0.007991 * T * T - 0.000077774 * T * T * T;
  if (salinity > 0) {
    // 半咸水修正：盐度升高降低饱和溶氧（S=35 时约为淡水 0.81）
    cs *= Math.exp(-0.0052 * salinity);
  }
  return cs;
}

function clampNum(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** 温度对代谢速率的 Q10 修正（Q10≈2.2，以 28℃ 为基准） */
export function q10(tempC: number, base = 28, q = 2.2): number {
  return Math.pow(q, (tempC - base) / 10);
}

export const WEATHER_INFO: Record<WeatherKind, { label: string; light: number; wind: number; tempOffset: number; rain: boolean; desc: string }> = {
  sunny: { label: '晴', light: 1.0, wind: 0.35, tempOffset: 0, rain: false, desc: '光照足，藻类光合强，夜间耗氧照常' },
  cloudy: { label: '多云', light: 0.55, wind: 0.5, tempOffset: -0.4, rain: false, desc: '光照减半，日间产氧下降' },
  overcast: { label: '阴', light: 0.25, wind: 0.65, tempOffset: -1.0, rain: false, desc: '光合微弱，夜间最易缺氧' },
  rain: { label: '阵雨/雷雨', light: 0.15, wind: 0.9, tempOffset: -2.2, rain: true, desc: '光照极差 + 雨水注入，缺氧风险最高' },
};

/** 设备水力/增氧参数 */
export interface AeratorSpec {
  label: string;
  /** 额定功率 kW（默认规格） */
  power: number;
  /** 标准氧转移效率 SOTR kg O2/h（清水，20℃，满负荷） */
  sotr: number;
  /** 有效混合半径 m（水平） */
  mixRadius: number;
  /** 影响水深比例（0..1，从表层往下） */
  mixDepthFrac: number;
  /** 水流速度峰值 m/s */
  flowSpeed: number;
  /** 气泡发射强度（粒子/秒，满负荷，20 万粒子系统按比例抽样） */
  bubbleRate: number;
  /** 气泡平均半径 mm */
  bubbleMm: number;
  desc: string;
}

export const AERATOR_SPECS: Record<AeratorKind, AeratorSpec> = {
  paddle: {
    label: '水车式增氧机',
    power: 1.5,
    sotr: 2.1,
    mixRadius: 26,
    mixDepthFrac: 0.55,
    flowSpeed: 0.42,
    bubbleRate: 2600,
    bubbleMm: 3.2,
    desc: '叶轮打水形成定向水流，表层增氧强，适合长条塘推水',
  },
  impeller: {
    label: '叶轮式增氧机',
    power: 1.5,
    sotr: 1.7,
    mixRadius: 18,
    mixDepthFrac: 0.85,
    flowSpeed: 0.34,
    bubbleRate: 1800,
    bubbleMm: 2.6,
    desc: '垂直搅水 + 飞溅，上下层混合强，适合方形/近圆塘',
  },
  microtube: {
    label: '微孔曝气管',
    power: 0.75,
    sotr: 1.35,
    mixRadius: 14,
    mixDepthFrac: 1.0,
    flowSpeed: 0.16,
    bubbleRate: 5200,
    bubbleMm: 1.1,
    desc: '底部纳米管释放微气泡，氧转移效率最高，全程气提混合',
  },
};

/** 策略定义 */
export interface StrategyDef {
  id: StrategyId;
  label: string;
  short: string;
  desc: string;
}

export const STRATEGIES: StrategyDef[] = [
  { id: 'always', label: '全天常开', short: '常开', desc: '所有设备 24h 满开，溶氧最稳但电费最高' },
  { id: 'night', label: '夜间定时', short: '夜开', desc: '按设定窗口（默认 20:00–08:00）开启全部设备' },
  { id: 'smart', label: '溶氧联动', short: '联动', desc: '按塘内最低溶氧滞回控制：低于开机阈值开，高于关机阈值停' },
  { id: 'split', label: '两段节能', short: '两段', desc: '黄昏前 + 凌晨高风险段开窗，午夜低谷停开省电' },
];

export const DEFAULT_SETTINGS: Settings = {
  key: 'app-settings',
  tariff: [
    { name: '谷', start: 0, end: 8, price: 0.32 },
    { name: '平', start: 8, end: 10, price: 0.68 },
    { name: '峰', start: 10, end: 15, price: 1.05 },
    { name: '平', start: 15, end: 18, price: 0.68 },
    { name: '峰', start: 18, end: 21, price: 1.05 },
    { name: '平', start: 21, end: 24, price: 0.68 },
  ],
  doWarning: 4.0,
  doCritical: 3.0,
  weather: 'overcast',
  waterTemp: 28.5,
  nightStart: 20,
  nightEnd: 8,
  smartOn: 4.8,
  smartOff: 6.2,
  splitWindows: [[18, 23], [2, 8]],
};

/** 电费按时段价格（小时 h 为 0..23.x） */
export function tariffPriceAt(settings: Settings, hour: number): number {
  const h = ((hour % 24) + 24) % 24;
  for (const p of settings.tariff) {
    if (p.start <= h && h < p.end) return p.price;
  }
  return settings.tariff[settings.tariff.length - 1]?.price ?? 0.7;
}

/** 昼夜光照因子 0..1（6:00 日出，18:00 日落，正弦包络） */
export function daylightFactor(hour: number): number {
  const h = ((hour % 24) + 24) % 24;
  if (h <= 6 || h >= 18) return 0;
  return Math.sin((Math.PI * (h - 6)) / 12);
}

/**
 * 水温日变化：以输入（通常为午后/日均水温）为基准，
 * 凌晨最低约 -1.6℃，午后最高约 +1.2℃（浅塘振幅大）。
 */
export function waterTempAt(baseTemp: number, hour: number, depth: number): number {
  const amp = 0.9 + Math.min(depth, 2.5) * 0.35; // 浅水温差大（约 1.2~1.8℃）
  // 以午后 14:00 水温为基准：14 点取基准值，凌晨 2 点最低 = 基准 - amp
  const phase = (2 * Math.PI * ((hour % 24) - 14)) / 24;
  return baseTemp + (amp * (Math.cos(phase) - 1)) / 2;
}

/**
 * 虾群呼吸耗氧速率 g O2/(kg 虾·h)，随温度/规格变化。
 * 南美白对虾：28℃ 下静息约 0.28~0.34 g/kg/h，摄食/夜间活动上浮。
 */
export function shrimpRespirationRate(tempC: number, avgWeightG: number, feedingActivity = 1): number {
  const sizeFactor = Math.pow(10 / Math.max(avgWeightG, 0.5), 0.18); // 小虾单位耗氧略高
  return 0.32 * q10(tempC, 28, 2.1) * sizeFactor * feedingActivity;
}

/** 塘内残饵/粪便/有机质每日氧负荷系数（kg O2 / kg 投饵）：未吃料+粪便+分解，约 0.15 */
export const FEED_POND_O2_PER_KG = 0.15;

/** 预警等级文案/颜色 */
export function doLevel(doVal: number, warn: number, crit: number): { label: string; color: string; level: 'ok' | 'watch' | 'warning' | 'critical' } {
  if (doVal < crit) return { label: '严重缺氧', color: '#ff3b30', level: 'critical' };
  if (doVal < warn) return { label: '缺氧预警', color: '#ff9500', level: 'warning' };
  if (doVal < warn + 1.2) return { label: '偏低', color: '#ffcc00', level: 'watch' };
  return { label: '正常', color: '#34c759', level: 'ok' };
}
