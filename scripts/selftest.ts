// 模型校准自检：npm run selftest
import { buildSeedAerators, buildSeedFeeding, buildSeedPonds, buildSeedSettings } from '../src/core/seed';
import { DOEngine } from '../src/core/engine';
import type { StrategyId, WeatherKind } from '../src/core/types';

const ponds = buildSeedPonds();
const aerators = buildSeedAerators();
const feeding = Object.fromEntries(buildSeedFeeding().map((f) => [f.pondId, f]));
const settings = buildSeedSettings();
const DT = 4;

function asciiMapFrom(C: Float32Array, eng: DOEngine, k: number): string {
  const g = eng.grid;
  const chars = ' .:-=+*#%@';
  let out = '';
  for (let j = 0; j < g.nz; j++) {
    let line = '';
    for (let i = 0; i < g.nx; i++) {
      const id = g.idx(i, j, k);
      if (!eng.mask[id]) { line += ' '; continue; }
      const c = C[id];
      line += chars[Math.max(0, Math.min(9, Math.round((c / 9) * 9)))];
    }
    out += line.trimEnd() + '\n';
  }
  return out;
}

interface RunOut { eng: DOEngine; sum: ReturnType<DOEngine['summary']>; minSeen: number; minClock: number; minField?: Float32Array }

function runCase(pondId: string, policy: StrategyId | 'manual', weather: WeatherKind, hours: number, startHour: number, dump = false): RunOut {
  const pond = ponds.find((p) => p.id === pondId)!;
  const aero = aerators.filter((a) => a.pondId === pondId);
  const eng = new DOEngine({
    pond, aerators: aero, feeding: feeding[pondId], settings,
    weather, tempBase: 28.5, policy, startHour, cellM: 3.0, nl: 4,
  });
  const steps = Math.round((hours * 3600) / DT);
  let minSeen = Infinity, minClock = 0, minField: Float32Array | undefined;
  for (let s = 0; s < steps; s++) {
    eng.step(DT);
    const st = eng.getStats();
    if (st.min < minSeen) { minSeen = st.min; minClock = eng.clockHour; if (dump) minField = eng.C.slice(); }
  }
  eng.finishEpisodes();
  return { eng, sum: eng.summary(), minSeen, minClock, minField };
}

console.log('=== 矩阵：5塘 × 4策略 × 24h（阴 28.5℃，12:00起，dt=4s，网格3m）===');
const strategies: StrategyId[] = ['night', 'smart', 'always', 'split'];
for (const p of ponds) {
  const nAero = aerators.filter((a) => a.pondId === p.id).length;
  console.log(`\n#### ${p.code} ${p.name} ${(p.area / 666.67).toFixed(1)}亩 深${p.depth}m ${p.bottom} 密度${feeding[p.id].densityPerMu} 投喂${feeding[p.id].feedKgPerDay}kg 设备${nAero}台`);
  for (const pol of strategies) {
    const r = runCase(p.id, pol, 'overcast', 24, 12, p.id === 'pond-01' && pol === 'night');
    const s = r.sum;
    const ep = s.episodes.map((e) =>
      `[${e.startHour.toFixed(1)}→${e.endHour.toFixed(1)}h min${e.minDo.toFixed(2)}@${e.minHour.toFixed(1)} ${e.durationMin.toFixed(0)}min 面积峰${(e.maxLowFrac * 100).toFixed(0)}% ${e.level[0]}]`).join(' ');
    console.log(`  ${pol.padEnd(7)} min=${s.minDo.toFixed(2)}@${r.minClock.toFixed(1)} <4=${s.lowMinutes.toFixed(0)}min <3=${s.critMinutes.toFixed(0)}min 峰面积${(s.maxLowFrac * 100).toFixed(0)}% 电${s.energyKwh.toFixed(0)}kWh ¥${s.cost.toFixed(0)} 事件${s.episodes.length} ${ep}`);
    if (r.minField) {
      console.log(`  P01/night 最低点 ${r.minSeen.toFixed(2)}@${r.minClock.toFixed(2)}h 底层DO图（亮=高DO；x:0→120m 西→东，y:0→80m）:`);
      console.log(asciiMapFrom(r.minField, r.eng, r.eng.grid.nl - 1));
      // 逐时曲线
      const ser = r.eng.series;
      const line = ser.filter((_, i) => i % 12 === 0).map((q) =>
        `${q.hour.toFixed(0)}h:min${q.min.toFixed(1)}/均${q.avg.toFixed(1)}/<4占${(q.lowFrac * 100).toFixed(0)}%/P${q.powerKw.toFixed(1)}`).join('  ');
      console.log('  逐时: ' + line);
    }
  }
}

console.log('\n=== P01 天气敏感性（16h 晚推演 16:00→10:00，night）===');
for (const w of ['sunny', 'cloudy', 'overcast', 'rain'] as WeatherKind[]) {
  const r = runCase('pond-01', 'night', w, 16, 16);
  const s = r.sum;
  console.log(`  ${w.padEnd(8)} min=${s.minDo.toFixed(2)}@${r.minClock.toFixed(1)} <4=${s.lowMinutes.toFixed(0)}min 峰面积${(s.maxLowFrac * 100).toFixed(0)}% 事件${s.episodes.length} ¥${s.cost.toFixed(0)}`);
}

console.log('\n=== 各塘 smart 策略 16h 晚推演（阴）：验证联动省电且安全 ===');
for (const p of ponds) {
  const r = runCase(p.id, 'smart', 'overcast', 16, 16);
  const s = r.sum;
  const onMin = Object.values(s.deviceOnMinutes).reduce((a, b) => a + b, 0);
  console.log(`  ${p.code} ${p.name}: min=${s.minDo.toFixed(2)} <4=${s.lowMinutes.toFixed(0)}min 峰面积${(s.maxLowFrac * 100).toFixed(0)}% 电${s.energyKwh.toFixed(1)}kWh ¥${s.cost.toFixed(1)} 设备总开机${onMin.toFixed(0)}min`);
}
console.log('\nSELFTEST DONE');
