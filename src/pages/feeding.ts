// 页面 3：投喂与虾群密度 —— 录入密度/规格/日投喂/餐次时刻，实时估算生物量与夜间氧负荷
import { store } from '../data/db';
import { h, clear, toast } from '../ui/dom';
import { icon } from '../ui/icons';
import { statCard, barChart } from '../ui/charts';
import { FeedingPlan, Pond } from '../core/types';
import { MU_TO_M2 } from '../core/geometry';
import { shrimpRespirationRate, FEED_POND_O2_PER_KG } from '../core/model';

export function mountFeedingPage(container: HTMLElement, params: string[]): () => void {
  let alive = true;
  const pondId = params[0] || store.ponds.find((p) => p.id === 'pond-01')?.id || store.ponds[0]?.id;
  const pondFound = store.ponds.find((p) => p.id === pondId);
  if (!pondFound) { container.append(h('div', { class: 'card empty' }, '暂无塘口。')); return () => {}; }
  const pond: Pond = pondFound;
  const mu = pond.area / MU_TO_M2;
  const plan: FeedingPlan = store.feedingMap[pond.id] ?? {
    pondId: pond.id, densityPerMu: 42000, avgWeightG: 10, feedKgPerDay: Math.round(mu * 22),
    mealsPerDay: 3, feedHours: [7, 13, 18.5],
  };

  const pondSelect = h('select', { style: { maxWidth: '320px' } },
    ...store.ponds.map((p) => h('option', { value: p.id, selected: p.id === pond.id ? 'selected' : undefined, text: `${p.code} ${p.name}（${(p.area / MU_TO_M2).toFixed(1)}亩）` })),
  ) as HTMLSelectElement;
  pondSelect.addEventListener('change', () => { location.hash = `#/feeding/${pondSelect.value}`; });

  const densityI = h('input', { type: 'number', value: String(plan.densityPerMu), min: '1000', max: '150000', step: '1000' }) as HTMLInputElement;
  const weightI = h('input', { type: 'number', value: String(plan.avgWeightG), min: '0.5', max: '60', step: '0.5' }) as HTMLInputElement;
  const feedI = h('input', { type: 'number', value: String(plan.feedKgPerDay), min: '0', max: '2000', step: '1' }) as HTMLInputElement;
  const mealsI = h('input', { type: 'number', value: String(plan.mealsPerDay), min: '1', max: '6', step: '1' }) as HTMLInputElement;
  const hoursBox = h('div', { class: 'form-row-3' });

  const derivedBox = h('div', { class: 'grid grid-2', style: { gap: '12px' } });
  const budgetBox = h('div');

  function buildHourInputs(): void {
    clear(hoursBox);
    const n = Math.max(1, Math.min(6, Number(mealsI.value) || 3));
    for (let i = 0; i < n; i++) {
      const hv = plan.feedHours[i] ?? [7, 11, 15.5, 19][i] ?? 12 + i * 3;
      const inp = h('input', { type: 'number', min: '0', max: '24', step: '0.5', value: String(hv) }) as HTMLInputElement;
      inp.dataset.idx = String(i);
      hoursBox.append(h('div', { class: 'field' }, h('label', { text: `第 ${i + 1} 餐时刻（小时，如 18.5）` }), inp));
    }
  }
  mealsI.addEventListener('change', buildHourInputs);
  buildHourInputs();

  function readPlan(): FeedingPlan {
    const hours = Array.from(hoursBox.querySelectorAll('input')).map((i) => Number((i as HTMLInputElement).value) || 0);
    return {
      pondId: pond.id,
      densityPerMu: Math.max(0, Number(densityI.value) || 0),
      avgWeightG: Math.max(0.1, Number(weightI.value) || 1),
      feedKgPerDay: Math.max(0, Number(feedI.value) || 0),
      mealsPerDay: Math.max(1, Math.min(6, Number(mealsI.value) || 3)),
      feedHours: hours.length ? hours : plan.feedHours,
    };
  }

  function refreshDerived(): void {
    const p = readPlan();
    const tails = p.densityPerMu * mu;
    const biomassKg = (tails * p.avgWeightG) / 1000;
    const feedRate = biomassKg > 0 ? (p.feedKgPerDay / biomassKg) * 100 : 0; // % 体重/天
    const respGH = biomassKg * shrimpRespirationRate(28.5, p.avgWeightG, 1.1);
    const feedO2GH = (p.feedKgPerDay * 1000 * FEED_POND_O2_PER_KG) / 24;
    const areaM2 = pond.area;
    const volM3 = pond.volume;
    clear(derivedBox);
    derivedBox.append(
      statCard('在塘虾数', tails >= 10000 ? `${(tails / 10000).toFixed(1)} 万尾` : `${tails.toFixed(0)} 尾`, `密度 ${p.densityPerMu.toLocaleString()} 尾/亩`, '#7dd3fc'),
      statCard('估算存塘生物量', `${biomassKg.toFixed(0)} kg`, `平均规格 ${p.avgWeightG} g/尾`, '#34d399'),
      statCard('投饵率', `${feedRate.toFixed(1)} %`, '占存塘体重/天（精养通常 2%~6%）', feedRate > 6 ? '#f87171' : '#fbbf24'),
      statCard('夜间氧耗估算', `${(respGH / 1000).toFixed(1)} kg/h`, `虾呼吸（28.5℃）；残饵分解另加 ≈ ${(feedO2GH / 1000).toFixed(2)} kg/h`, '#fb923c'),
    );
    clear(budgetBox);
    const demandNight = (respGH * 12 * 1.1 + feedO2GH * 12 + areaM2 * 0.08 * 12) / 1000; // 约12h夜间 + 泥底SOD粗估
    budgetBox.append(
      h('div', { class: 'kv-list' },
        h('span', { class: 'k', text: '水体体积' }), h('span', { class: 'v', text: `${volM3.toLocaleString()} m³` }),
        h('span', { class: 'k', text: '虾群夜间耗氧（约12h）' }), h('span', { class: 'v', text: `${((respGH * 12 * 1.1) / 1000).toFixed(1)} kg` }),
        h('span', { class: 'k', text: '残饵/粪便夜间耗氧' }), h('span', { class: 'v', text: `${((feedO2GH * 12) / 1000).toFixed(1)} kg` }),
        h('span', { class: 'k', text: '底质耗氧（粗估）' }), h('span', { class: 'v', text: `${((areaM2 * (pond.bottom === 'mud' ? 0.08 : pond.bottom === 'sand' ? 0.04 : 0.015) * 12) / 1000).toFixed(1)} kg` }),
        h('span', { class: 'k', text: '夜间总耗氧量级' }), h('span', { class: 'v', style: { color: demandNight > 60 ? 'var(--danger)' : 'var(--warn)' }, text: `≈ ${demandNight.toFixed(0)} kg O₂` }),
      ),
      h('p', { class: 'card-hint', style: { marginTop: '10px' } }, '以上为稳态量级估算；空间仿真引擎会把这些负荷分配到三维网格并计算逐时/逐区溶氧，详见「溶氧仿真」与「夜间预警」。'),
    );
  }
  [densityI, weightI, feedI, mealsI].forEach((i) => i.addEventListener('input', refreshDerived));
  hoursBox.addEventListener('input', refreshDerived);
  refreshDerived();

  const saveBtn = h('button', {
    class: 'btn btn-primary', onClick: async () => {
      const p = readPlan();
      await store.saveFeeding(p);
      toast(`已保存 ${pond.name} 的投喂与密度方案`, 'success');
    },
  }, icon('check', 15), '保存投喂方案');

  const formCard = h('div', { class: 'card' },
    h('div', { class: 'card-title' }, icon('feed', 16), '投喂与虾群参数'),
    h('div', { class: 'form-row' },
      h('div', { class: 'field' }, h('label', { text: '放苗/现存密度（尾/亩）' }), densityI, h('span', { class: 'hint', text: '南美白对虾高密度精养 3万~6万尾/亩' })),
      h('div', { class: 'field' }, h('label', { text: '平均规格（g/尾）' }), weightI, h('span', { class: 'hint', text: '影响单位体重耗氧与投饵率' })),
    ),
    h('div', { class: 'form-row' },
      h('div', { class: 'field' }, h('label', { text: '日投喂量（kg/天）' }), feedI),
      h('div', { class: 'field' }, h('label', { text: '日投喂餐次' }), mealsI),
    ),
    h('div', { class: 'field' }, h('label', { text: '投喂时刻' }), hoursBox),
    h('div', { class: 'flex gap-8', style: { marginTop: '6px' } }, saveBtn,
      h('a', { class: 'btn', href: `#/sim/${pond.id}` }, icon('sim', 15), '用该参数去仿真'),
    ),
  );

  // 五塘密度对比图
  const compareItems = store.ponds.map((p) => {
    const f = store.feedingMap[p.id];
    return { label: p.code, value: f ? f.densityPerMu / 10000 : 0, color: p.id === pond.id ? '#38bdf8' : '#33566f', sub: `${(p.area / MU_TO_M2).toFixed(1)}亩` };
  });
  const compareCard = h('div', { class: 'card' },
    h('div', { class: 'card-title' }, icon('chart', 16), '五个塘口密度对比（万尾/亩）'),
    barChart(compareItems, { unit: '万', height: 240 }),
  );

  const budgetCard = h('div', { class: 'card' }, h('div', { class: 'card-title' }, icon('cost', 16), '氧负荷估算'), budgetBox);

  const grid = h('div', { class: 'grid', style: { gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: '16px' } },
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '16px' } }, formCard, compareCard),
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '16px' } },
      h('div', { class: 'card' }, h('div', { class: 'card-title' }, icon('fish', 16), `${pond.name} · 实时派生`), derivedBox),
      budgetCard),
  );
  if (window.innerWidth < 1000) grid.style.gridTemplateColumns = '1fr';

  const head = h('div', { class: 'page-head' },
    h('div', null, h('h1', { class: 'page-title' }, '投喂量与虾密度'),
      h('p', { class: 'page-desc' }, '投喂量决定残饵/粪便 BOD 负荷，虾密度与规格决定呼吸耗氧——两者是夜间溶氧下降的主要驱动力。修改后保存，仿真与预警推演即采用新参数。')),
    pondSelect,
  );
  container.append(head, grid);

  const unsub = store.subscribe(() => { /* 数据由本页表单持有；跨页变更在重进时生效 */ });
  return () => { alive = false; unsub(); };
}
