import { buildSeedAerators, buildSeedFeeding, buildSeedPonds, buildSeedSettings } from '../src/core/seed';
import { DOEngine, SIM_DT } from '../src/core/engine';

const ponds = buildSeedPonds();
const aerators = buildSeedAerators();
const feeding = Object.fromEntries(buildSeedFeeding().map((f) => [f.pondId, f]));
const settings = buildSeedSettings();
const p = ponds[0];
const aero = aerators.filter((a) => a.pondId === p.id);

for (const [cellM, dt] of [[2.6, 2], [3.2, 4], [4.0, 4]] as const) {
  const eng = new DOEngine({
    pond: p, aerators: aero, feeding: feeding[p.id], settings,
    weather: 'overcast', tempBase: 28.5, policy: 'night', startHour: 12, cellM, nl: 4,
  });
  const n = eng.grid.count;
  const steps = Math.round((24 * 3600) / dt);
  const t0 = process.hrtime.bigint();
  for (let s = 0; s < steps; s++) eng.step(dt);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const st = eng.getStats();
  console.log(`cellM=${cellM} dt=${dt} cells=${n} steps=${steps} time=${ms.toFixed(0)}ms (${(ms / steps).toFixed(3)}ms/step) min=${st.min.toFixed(2)} avg=${st.avg.toFixed(2)} lowFrac=${(st.lowFrac * 100).toFixed(1)}%`);
}
