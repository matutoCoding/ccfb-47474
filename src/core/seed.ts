// 五个测试塘的示例数据：塘口 / 设备摆放 / 投喂密度 / 历史预警
// 设计意图：
//  P01 东一号(事故塘)：14.4亩高密度泥底老塘，设备集中在一端，远端形成死角 —— 对应“半夜全浮头”
//  P02 东二号(标准精养)：8.1亩，水车+微孔管均匀布置，策略对比的“省钱安全”样板
//  P03 西一号(圆塘)：4.8亩沙底圆塘，叶轮环形布置，混合均匀
//  P04 西二号(不规则湾塘)：多边形带湾角，地膜底，湾角为永久弱水区
//  P05 南三号(深水高产)：10.5亩深水泥底，微孔管+叶轮重配置，常开基准
import type { Aerator, FeedingPlan, Pond, Settings, WarningRecord } from './types';
import { shapeArea, MU_TO_M2 } from './geometry';
import { DEFAULT_SETTINGS } from './model';

const NOW = Date.now();
const H = 3600 * 1000;
const D = 24 * H;

function pond(
  id: string, code: string, name: string,
  shape: Pond['shape'], depth: number, bottom: Pond['bottom'], note: string,
): Pond {
  const area = shapeArea(shape);
  return {
    id, code, name, shape, depth, bottom, area,
    volume: Math.round(area * depth),
    createdAt: NOW - 40 * D,
    note,
  };
}

export function buildSeedPonds(): Pond[] {
  return [
    pond('pond-01', 'A1', '东一号塘',
      { kind: 'rect', width: 120, length: 80 }, 1.8, 'mud',
      '14.4亩老泥塘，密度高；增氧机集中在西端，东端远角常年水流弱，去年凌晨曾整塘浮头。'),
    pond('pond-02', 'A2', '东二号塘',
      { kind: 'rect', width: 90, length: 60 }, 1.6, 'mud',
      '8.1亩标准精养塘，水车推水 + 底部微孔管，设备沿长边对置。'),
    pond('pond-03', 'B1', '西一号圆塘',
      { kind: 'circle', radius: 32 }, 2.0, 'sand',
      '直径64m圆塘约4.8亩，沙底；两台叶轮居中偏置形成环流，微孔管补底。'),
    pond('pond-04', 'B2', '西二号湾塘',
      {
        kind: 'polygon',
        points: [
          { x: -38, y: -24 }, { x: 30, y: -24 }, { x: 38, y: -8 },
          { x: 30, y: 6 }, { x: 12, y: 10 }, { x: 10, y: 26 },
          { x: -14, y: 26 }, { x: -18, y: 10 }, { x: -38, y: 8 },
        ],
      }, 1.4, 'concrete',
      '不规则多边形约4.2亩，地膜底；东北湾角狭长，换水/增氧难达，是固定死角。'),
    pond('pond-05', 'C1', '南三号深塘',
      { kind: 'rect', width: 100, length: 70 }, 2.2, 'mud',
      '10.5亩深水塘，水深2.2m；4组微孔管全覆盖 + 2台叶轮，高产重配置。'),
  ];
}

let aSeq = 0;
function aero(
  pondId: string, kind: Aerator['kind'], name: string,
  nx: number, ny: number, angle: number, powerKw: number, spec: number, enabled = true,
  ageDays = 30,
): Aerator {
  aSeq++;
  return {
    id: `${pondId}-a${aSeq.toString().padStart(2, '0')}`,
    pondId, kind, name, nx, ny, angle, powerKw, spec, enabled,
    createdAt: NOW - ageDays * D,
  };
}

export function buildSeedAerators(): Aerator[] {
  aSeq = 0;
  return [
    // P01 事故塘：设备全堆在西端（nx 小），朝向 +x 推水但射程够不到东端；
    // 3号叶轮长期备用停机（默认 enabled=false），实际夜间只有 2 台水车 —— 典型“开少了+布局差”
    aero('pond-01', 'paddle', '1号水车', 0.10, 0.26, 0, 1.5, 2),
    aero('pond-01', 'paddle', '2号水车', 0.10, 0.74, 0, 1.5, 2),
    aero('pond-01', 'impeller', '3号叶轮(备用)', 0.42, 0.50, 0, 1.5, 70, false),
    // P02 样板塘：长边对置水车 + 三条微孔管（两条纵向 + 一条中心横向），覆盖充分
    aero('pond-02', 'paddle', '1号水车', 0.16, 0.30, 0, 1.5, 2),
    aero('pond-02', 'paddle', '2号水车', 0.84, 0.70, Math.PI, 1.5, 2),
    aero('pond-02', 'microtube', '1号微孔管', 0.50, 0.20, Math.PI / 2, 0.75, 36),
    aero('pond-02', 'microtube', '2号微孔管', 0.50, 0.80, Math.PI / 2, 0.75, 36),
    aero('pond-02', 'microtube', '3号微孔管', 0.50, 0.50, 0, 0.75, 44),
    // P03 圆塘：叶轮偏置对置造环流 + 中心微管
    aero('pond-03', 'impeller', '1号叶轮', 0.34, 0.38, 0, 1.5, 70),
    aero('pond-03', 'impeller', '2号叶轮', 0.66, 0.62, Math.PI, 1.5, 70),
    aero('pond-03', 'microtube', '1号微孔管', 0.50, 0.50, 0.4, 0.75, 40),
    // P04 湾塘：设备集中在主水体中南部，东北狭长湾角（y>10 的北臂）无设备、
    // 仅经窄颈与主塘交换 → 湾角为固定弱水区（地图上应能看到局部 <4）
    aero('pond-04', 'paddle', '1号水车', 0.22, 0.30, 0.12, 1.5, 2),
    aero('pond-04', 'paddle', '2号水车', 0.52, 0.32, -0.1, 1.1, 2),
    aero('pond-04', 'microtube', '1号微孔管', 0.38, 0.50, 0, 0.55, 22),
    // P05 深塘：4 微管 + 2 叶轮
    aero('pond-05', 'microtube', '1号微管', 0.22, 0.28, 0, 0.75, 30),
    aero('pond-05', 'microtube', '2号微管', 0.22, 0.72, 0, 0.75, 30),
    aero('pond-05', 'microtube', '3号微管', 0.78, 0.28, 0, 0.75, 30),
    aero('pond-05', 'microtube', '4号微管', 0.78, 0.72, 0, 0.75, 30),
    aero('pond-05', 'impeller', '1号叶轮', 0.50, 0.30, 0, 1.5, 80),
    aero('pond-05', 'impeller', '2号叶轮', 0.50, 0.70, 0, 1.5, 80),
  ];
}

export function buildSeedFeeding(): FeedingPlan[] {
  return [
    { pondId: 'pond-01', densityPerMu: 60000, avgWeightG: 9, feedKgPerDay: 330, mealsPerDay: 4, feedHours: [6.5, 10.5, 15, 19.5] },
    { pondId: 'pond-02', densityPerMu: 46000, avgWeightG: 11, feedKgPerDay: 185, mealsPerDay: 4, feedHours: [7, 11, 15.5, 19] },
    { pondId: 'pond-03', densityPerMu: 52000, avgWeightG: 8, feedKgPerDay: 150, mealsPerDay: 3, feedHours: [7.5, 13, 18] },
    { pondId: 'pond-04', densityPerMu: 34000, avgWeightG: 12, feedKgPerDay: 84, mealsPerDay: 3, feedHours: [7, 12.5, 18.5] },
    { pondId: 'pond-05', densityPerMu: 58000, avgWeightG: 10, feedKgPerDay: 265, mealsPerDay: 4, feedHours: [6.8, 11, 15.2, 19.2] },
  ];
}

export function buildSeedSettings(): Settings {
  return { ...DEFAULT_SETTINGS };
}

/** 历史预警记录（让预警页/导出在首次打开就有真实数据） */
export function buildSeedWarnings(ponds: Pond[]): WarningRecord[] {
  const p1 = ponds.find((p) => p.id === 'pond-01')!;
  const p2 = ponds.find((p) => p.id === 'pond-02')!;
  const p4 = ponds.find((p) => p.id === 'pond-04')!;
  return [
    {
      id: 'warn-seed-01', pondId: p1.id, pondName: p1.name,
      time: NOW - 3 * D - 2 * H, clockLabel: '第62天 03:12',
      level: 'critical', minDo: 1.7, maxLowAreaPct: 0.63, maxCritAreaPct: 0.41,
      durationMin: 215, source: 'seed', strategyLabel: '夜间定时（仅开2台水车）',
      acknowledged: true,
    },
    {
      id: 'warn-seed-02', pondId: p1.id, pondName: p1.name,
      time: NOW - 8 * D - 5 * H, clockLabel: '第57天 04:05',
      level: 'critical', minDo: 2.3, maxLowAreaPct: 0.48, maxCritAreaPct: 0.22,
      durationMin: 168, source: 'seed', strategyLabel: '夜间定时',
      acknowledged: true,
    },
    {
      id: 'warn-seed-03', pondId: p1.id, pondName: p1.name,
      time: NOW - 1 * D - 7 * H, clockLabel: '第64天 02:48',
      level: 'warning', minDo: 3.4, maxLowAreaPct: 0.27, maxCritAreaPct: 0.05,
      durationMin: 96, source: 'seed', strategyLabel: '手动（设备全开）',
      acknowledged: false,
    },
    {
      id: 'warn-seed-04', pondId: p4.id, pondName: p4.name,
      time: NOW - 2 * D - 3 * H, clockLabel: '第41天 05:20',
      level: 'warning', minDo: 3.1, maxLowAreaPct: 0.18, maxCritAreaPct: 0.03,
      durationMin: 74, source: 'seed', strategyLabel: '夜间定时',
      acknowledged: true,
    },
    {
      id: 'warn-seed-05', pondId: p2.id, pondName: p2.name,
      time: NOW - 6 * D, clockLabel: '第30天 04:30',
      level: 'warning', minDo: 3.8, maxLowAreaPct: 0.06, maxCritAreaPct: 0,
      durationMin: 22, source: 'seed', strategyLabel: '溶氧联动',
      acknowledged: true,
    },
  ];
}

export function pondAreaMu(p: Pond): number {
  return p.area / MU_TO_M2;
}
