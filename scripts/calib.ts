// 快速校准：傍晚 18:00 起 16h 夜间推演（预警页场景）+ 全天循环检查
import { buildSeedAerators, buildSeedFeeding, buildSeedPonds, buildSeedSettings } from '../src/core/seed';
import { DOEngine } from '../src/core/engine';
import type { StrategyId, WeatherKind } from '../src/core/types';

const ponds = buildSeedPonds();
const aerators = buildSeedAerators();
const feeding = Object.fromEntries(buildSeedFeeding().map((f) => [f.pondId, f]));
const settings = buildSeedSettings();
const DT = 5;

function run(pondId: string, policy: StrategyId, weather: WeatherKind, hours = 16, startHour = 18) {
  const pond = ponds.find((p) => p.id === pondId)!;
  const aero = aerators.filter((a) => a.pondId === pondId);
  const eng = new DOEngine({ pond, aerators: aero, feeding: feeding[pondId], settings, weather, tempBase: 28.5, policy, startHour, cellM: 3.5, nl: 4 });
  const steps = Math.round((hours * 3600) / DT);
  let minSeen = Infinity, minClock = 0;
  for (let s = 0; s < steps; s++) { eng.step(DT); const st = eng.getStats(); if (st.min < minSeen) { minSeen = st.min; minClock = eng.clockHour; } }
  eng.finishEpisodes();
  return { eng, s: eng.summary(), minSeen, minClock };
}

console.log('=== 夜间推演 18:00→10:00（dt5s, 3.5m网格）天气=多云 ===');
for (const p of ponds) {
  for (const pol of ['night', 'smart', 'always', 'split'] as StrategyId[]) {
    const r = run(p.id, pol, 'cloudy');
    const s = r.s;
    const ep = s.episodes.map((e) => `[${e.startHour.toFixed(1)}-${e.endHour.toFixed(1)} min${e.minDo.toFixed(1)} ${e.durationMin.toFixed(0)}min 峰${(e.maxLowFrac * 100).toFixed(0)}%]`).join(' ');
    console.log(`${p.code} ${pol.padEnd(7)} min=${s.minDo.toFixed(2)}@${r.minClock.toFixed(1)} <4=${s.lowMinutes.toFixed(0)}min <3=${s.critMinutes.toFixed(0)}min 峰面积${(s.maxLowFrac * 100).toFixed(0)}% 电${s.energyKwh.toFixed(0)}kWh ¥${s.cost.toFixed(0)} ${ep}`);
  }
  console.log('');
}

console.log('=== P01 天气敏感性（night）===');
for (const w of ['sunny', 'cloudy', 'overcast', 'rain'] as WeatherKind[]) {
  const r = run('pond-01', 'night', w);
  console.log(`  ${w.padEnd(8)} min=${r.s.minDo.toFixed(2)}@${r.minClock.toFixed(1)} <4=${r.s.lowMinutes.toFixed(0)}min 峰面积${(r.s.maxLowFrac * 100).toFixed(0)}% 事件${r.s.episodes.length}`);
}

console.log('\n=== P02 全天 24h（08:00 起，cloudy，night 策略）逐时 ===');
{
  const pond = ponds[1];
  const aero = aerators.filter((a) => a.pondId === pond.id);
  const eng = new DOEngine({ pond, aerators: aero, feeding: feeding[pond.id], settings, weather: 'cloudy', tempBase: 28.5, policy: 'night', startHour: 8, cellM: 3.5, nl: 4 });
  for (let s = 0; s < Math.round((24 * 3600) / DT); s++) eng.step(DT);
  eng.finishEpisodes();
  for (const q of eng.series.filter((_, i) => i % 12 === 0)) {
    console.log(`  t${q.t.toFixed(0)}h clock${q.hour.toFixed(0)}: min${q.min.toFixed(2)} 均${q.avg.toFixed(2)} 底${q.bottomMin.toFixed(2)} <4占${(q.lowFrac * 100).toFixed(0)}% P${q.powerKw.toFixed(1)}`);
  }
  console.log('  summary min', eng.summary().minDo, '<4min', eng.summary().lowMinutes, 'cost', eng.summary().cost.toFixed(1));
}
console.log('CALIB DONE');
