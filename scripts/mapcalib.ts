// 空间分布校准：打印最低点 + 黎明6点 底层 DO 平面图
import { buildSeedAerators, buildSeedFeeding, buildSeedPonds, buildSeedSettings } from '../src/core/seed';
import { DOEngine } from '../src/core/engine';
import type { StrategyId } from '../src/core/types';

const ponds = buildSeedPonds();
const aerators = buildSeedAerators();
const feeding = Object.fromEntries(buildSeedFeeding().map((f) => [f.pondId, f]));
const settings = buildSeedSettings();
const DT = 4;
type Pol = StrategyId | 'manual';

function renderMap(eng: DOEngine, C: Float32Array, k: number, warn = 4): string {
  const g = eng.grid;
  const ramp = ' .:-=+*#%@';
  let out = '';
  for (let j = 0; j < g.nz; j++) {
    let line = '';
    for (let i = 0; i < g.nx; i++) {
      const id = g.idx(i, j, k);
      if (!eng.mask[id]) { line += '·'; continue; }
      const c = C[id];
      if (c < 3) line += 'X';
      else if (c < warn) line += '#';
      else line += ramp[Math.max(0, Math.min(9, Math.round((c / 10) * 9)))];
    }
    out += line.trimEnd() + '\n';
  }
  return out;
}

function runMap(pondId: string, policy: Pol, weather: any, hours = 16, startHour = 18) {
  const pond = ponds.find((p) => p.id === pondId)!;
  const aero = aerators.filter((a) => a.pondId === pondId);
  const eng = new DOEngine({ pond, aerators: aero, feeding: feeding[pondId], settings, weather, tempBase: 28.5, policy, startHour, cellM: 2.6, nl: 4 });
  const steps = Math.round((hours * 3600) / DT);
  let minSeen = Infinity, minClock = 0, minC: Float32Array | null = null;
  let dawnC: Float32Array | null = null, dawnClock = -1;
  for (let s = 0; s < steps; s++) {
    eng.step(DT);
    const st = eng.getStats();
    if (st.min < minSeen) { minSeen = st.min; minClock = eng.clockHour; minC = eng.C.slice(); }
    // 捕获黎明 5:30-6:30 之间第一次
    if (dawnC === null && eng.clockHour >= 5.5 && eng.clockHour <= 6.5) { dawnC = eng.C.slice(); dawnClock = eng.clockHour; }
  }
  eng.finishEpisodes();
  const sm = eng.summary();
  console.log(`\n===== ${pond.code} ${pond.name} | ${policy} ${weather} | 全局min=${minSeen.toFixed(2)}@${minClock.toFixed(1)} | 黎明快照@${dawnClock?.toFixed(1)} | <4=${sm.lowMinutes.toFixed(0)}min 峰面积${(sm.maxLowFrac * 100).toFixed(0)}% 事件${sm.episodes.length} =====`);
  console.log('图例 X=<3  #=3~4  字符=≥4（越亮越高） ·=塘外；图为底层 k=3');
  console.log('--- 黎明底层图 ---');
  if (dawnC) console.log(renderMap(eng, dawnC, 3));
  console.log('--- 全局最低点底层图 ---');
  if (minC) console.log(renderMap(eng, minC, 3));
}

runMap('pond-01', 'manual', 'overcast');
runMap('pond-01', 'night', 'overcast');
runMap('pond-04', 'manual', 'cloudy');
runMap('pond-02', 'night', 'cloudy');
console.log('\nMAPCALIB2 DONE');
