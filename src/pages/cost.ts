// 页面 6：电费与策略对比 —— 峰谷电价编辑；四种开关策略各跑 24h 仿真，
// 对比电量/电费与溶氧风险，给出推荐；支持导出对比 CSV
import { store } from '../data/db';
import { h, clear, toast, downloadText, csvCell } from '../ui/dom';
import { icon } from '../ui/icons';
import { barChart, lineChart, statCard } from '../ui/charts';
import { runForecast } from '../core/engine';
import { WEATHER_INFO, doLevel } from '../core/model';
import type { ForecastResult, StrategyId, TariffPeriod, WeatherKind } from '../core/types';

const STRATS: Array<{ id: StrategyId; label: string; short: string }> = [
  { id: 'always', label: '全天常开', short: '常开' },
  { id: 'night', label: '夜间定时', short: '夜开' },
  { id: 'smart', label: '溶氧联动', short: '联动' },
  { id: 'split', label: '两段节能', short: '两段' },
];

export function mountCostPage(container: HTMLElement): () => void {
  let alive = true;
  const pondSel = h('select', null,
    ...store.ponds.map((p) => h('option', { value: p.id, selected: p.id === 'pond-01' ? 'selected' : undefined, text: `${p.code} ${p.name}` })),
  ) as HTMLSelectElement;
  const weatherSel = h('select', null,
    ...(Object.keys(WEATHER_INFO) as WeatherKind[]).map((w) => h('option', { value: w, selected: store.settings.weather === w ? 'selected' : undefined, text: WEATHER_INFO[w].label })),
  ) as HTMLSelectElement;
  const tempI = h('input', { type: 'number', value: String(store.settings.waterTemp), min: '18', max: '36', step: '0.5', style: { width: '80px' } }) as HTMLInputElement;

  // ---- 电价表 ----
  const tariffBox = h('div');
  const tariffRows: Array<{ name: HTMLSelectElement; start: HTMLInputElement; end: HTMLInputElement; price: HTMLInputElement; el: HTMLElement }> = [];
  function addTariffRow(p: TariffPeriod): void {
    const name = h('select', null,
      h('option', { value: '峰', selected: p.name === '峰' ? 'selected' : undefined, text: '峰' }),
      h('option', { value: '平', selected: p.name === '平' ? 'selected' : undefined, text: '平' }),
      h('option', { value: '谷', selected: p.name === '谷' ? 'selected' : undefined, text: '谷' }),
    ) as HTMLSelectElement;
    const start = h('input', { type: 'number', value: String(p.start), min: '0', max: '23', step: '1', style: { width: '64px' } }) as HTMLInputElement;
    const end = h('input', { type: 'number', value: String(p.end), min: '1', max: '24', step: '1', style: { width: '64px' } }) as HTMLInputElement;
    const price = h('input', { type: 'number', value: String(p.price), min: '0', max: '3', step: '0.01', style: { width: '86px' } }) as HTMLInputElement;
    const del = h('button', { class: 'btn btn-icon btn-ghost btn-sm', title: '删除时段', onClick: () => {
      row.remove();
      const i = tariffRows.findIndex((r) => r.el === row);
      if (i >= 0) tariffRows.splice(i, 1);
    } }, icon('trash', 14));
    const row = h('div', { class: 'flex gap-8', style: { marginBottom: '8px', flexWrap: 'wrap', alignItems: 'center' } },
      h('span', { class: 'card-hint', style: { width: '34px' }, text: '时段' }), name,
      h('span', { class: 'card-hint', text: '起' }), start, h('span', { class: 'card-hint', text: '时' }),
      h('span', { class: 'card-hint', text: '止' }), end, h('span', { class: 'card-hint', text: '时' }),
      h('span', { class: 'card-hint', text: '电价' }), price, h('span', { class: 'card-hint', text: '元/kWh' }), del,
    );
    tariffRows.push({ name, start, end, price, el: row });
    tariffBox.append(row);
  }
  store.settings.tariff.forEach(addTariffRow);
  const addPeriodBtn = h('button', { class: 'btn btn-sm btn-ghost', onClick: () => addTariffRow({ name: '平', start: 0, end: 24, price: 0.68 }) }, icon('add', 13), '添加时段');
  const saveTariffBtn = h('button', {
    class: 'btn btn-sm btn-primary', onClick: async () => {
      const tariff = readTariff();
      if (!tariff) { toast('电价时段需覆盖 0–24 且价格有效', 'warn'); return; }
      const settings = { ...store.settings, tariff, weather: weatherSel.value as WeatherKind, waterTemp: Number(tempI.value) || 28.5 };
      await store.saveSettings(settings);
      toast('电价与环境参数已保存', 'success');
    },
  }, icon('check', 13), '保存电价');

  function readTariff(): TariffPeriod[] | null {
    const rows = tariffRows.map((r) => ({
      name: r.name.value as TariffPeriod['name'],
      start: Number(r.start.value), end: Number(r.end.value), price: Number(r.price.value),
    }));
    if (rows.some((r) => !(r.start >= 0) || !(r.end > r.start) || r.end > 24 || !(r.price >= 0))) return null;
    return rows;
  }

  const tariffCard = h('div', { class: 'card' },
    h('div', { class: 'card-title' }, icon('cost', 16), '峰谷电价（农业生产电价可按当地调整）'),
    tariffBox,
    h('div', { class: 'flex gap-8' }, addPeriodBtn, saveTariffBtn),
    h('p', { class: 'card-hint', style: { marginTop: '10px' }, text: '电费按设备实际运行功率（含 0.92 负载率）与所属时段电价逐秒累计；对比推演使用当前表格中的电价（未保存也会采用）。' }),
  );

  // ---- 运行对比 ----
  const runBtn = h('button', { class: 'btn btn-primary', onClick: () => void runCompare() }, icon('chart', 15), '运行四策略 24h 对比');
  const progressBox = h('div', { style: { display: 'none', marginTop: '12px' } },
    h('div', { class: 'flex-between', style: { marginBottom: '6px' } }, h('span', { class: 'card-hint', id: 'cost-prog-text', text: '准备…' })),
    h('div', { class: 'progress' }, h('div', { id: 'cost-prog-bar', style: { width: '0%' } })),
  );
  const resultBox = h('div');

  const ctrlCard = h('div', { class: 'card' },
    h('div', { class: 'card-title' }, icon('chart', 16), '策略对比条件'),
    h('div', { class: 'form-row-3' },
      h('div', { class: 'field' }, h('label', { text: '对比塘口' }), pondSel),
      h('div', { class: 'field' }, h('label', { text: '天气' }), weatherSel),
      h('div', { class: 'field' }, h('label', { text: '基准水温 ℃' }), tempI),
    ),
    runBtn, progressBox,
    h('p', { class: 'card-hint', style: { marginTop: '10px' }, text: '每个策略各跑 24 小时（12:00 起，覆盖下午光合、整夜耗氧与次日黎明），输出电量、电费、最低 DO、<4 时长与低氧面积。' }),
  );

  const head = h('div', { class: 'page-head' },
    h('div', null, h('h1', { class: 'page-title' }, '增氧策略 · 电费对比'),
      h('p', { class: 'page-desc' }, '同一个塘口、同一套设备与生物负荷，比较「全天常开 / 夜间定时 / 溶氧联动 / 两段节能」的电费与溶氧风险，找到省电与防浮头的平衡点。')),
  );
  container.append(head, h('div', { class: 'grid', style: { gridTemplateColumns: 'minmax(0,420px) minmax(0,1fr)', gap: '16px', alignItems: 'start' } },
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: '16px' } }, tariffCard, ctrlCard),
    resultBox,
  ));
  if (window.innerWidth < 1100) (container.lastElementChild as HTMLElement).style.gridTemplateColumns = '1fr';

  let lastResults: Array<{ strat: StrategyId; result: ForecastResult }> | null = null;

  async function runCompare(): Promise<void> {
    const pond = store.ponds.find((p) => p.id === pondSel.value);
    if (!pond) return;
    const tariff = readTariff() ?? store.settings.tariff;
    const settings = { ...store.settings, tariff, weather: weatherSel.value as WeatherKind, waterTemp: Number(tempI.value) || 28.5 };
    const aerators = store.aeratorsOf(pond.id);
    const feeding = store.feedingMap[pond.id] ?? { pondId: pond.id, densityPerMu: 40000, avgWeightG: 10, feedKgPerDay: 150, mealsPerDay: 3, feedHours: [7, 13, 18.5] };
    runBtn.disabled = true;
    progressBox.style.display = '';
    const bar = document.getElementById('cost-prog-bar') as HTMLElement;
    const txt = document.getElementById('cost-prog-text') as HTMLElement;
    const results: Array<{ strat: StrategyId; result: ForecastResult }> = [];
    try {
      for (let i = 0; i < STRATS.length; i++) {
        const st = STRATS[i];
        txt.textContent = `正在推演「${st.label}」（${i + 1}/${STRATS.length}）…`;
        const r = await runForecast(
          { pond, aerators, feeding, settings, weather: settings.weather, tempBase: settings.waterTemp, policy: st.id, startHour: 12, cellM: 3.6, nl: 4 },
          24,
          (p) => { bar.style.width = `${((i + p) / STRATS.length) * 100}%`; },
          5,
        );
        results.push({ strat: st.id, result: r });
      }
      bar.style.width = '100%'; txt.textContent = '对比完成';
      lastResults = results;
      renderResults(pond.name, settings, results);
      toast('四策略对比完成', 'success');
    } catch (e) {
      console.error(e); toast('对比失败：' + String(e), 'error');
    } finally {
      runBtn.disabled = false;
      setTimeout(() => { progressBox.style.display = 'none'; }, 800);
    }
  }

  function renderResults(pondName: string, settings: typeof store.settings, results: Array<{ strat: StrategyId; result: ForecastResult }>): void {
    clear(resultBox);
    const warn = settings.doWarning;
    // 推荐：minDo>=warn 且 <4 时长最短前提下电费最低
    const scored = results.map((r) => ({ ...r, safe: r.result.summary.minDo >= warn && r.result.summary.lowMinutes < 60 }));
    const safeOnes = scored.filter((r) => r.safe);
    const rec = (safeOnes.length ? [...safeOnes].sort((a, b) => a.result.summary.cost - b.result.summary.cost)[0]
      : [...scored].sort((a, b) => b.result.summary.minDo - a.result.summary.minDo)[0]);

    // 推荐卡
    const recStrat = STRATS.find((s) => s.id === rec.strat)!;
    const recCard = h('div', { class: 'card', style: { borderColor: 'rgba(52,211,153,.5)', boxShadow: '0 0 0 1px rgba(52,211,153,.3)' } },
      h('div', { class: 'card-title' }, icon('check', 16), '推荐策略',
        h('span', { class: 'badge badge-ok' }, rec.safe ? '安全且最省' : '风险最低（仍需增配）')),
      h('div', { style: { fontSize: '20px', fontWeight: '800', margin: '4px 0 6px' }, text: `${pondName} · ${recStrat.label}` }),
      h('p', { class: 'card-hint', style: { margin: 0 }, text: rec.safe
        ? `该策略下夜间最低 DO ${rec.result.summary.minDo.toFixed(2)} mg/L（≥${warn}），<4 累计 ${rec.result.summary.lowMinutes.toFixed(0)} 分钟，日电费 ¥${rec.result.summary.cost.toFixed(1)}，约合月电费 ¥${(rec.result.summary.cost * 30).toFixed(0)}。`
        : `所有策略在当前配置/天气下都出现低氧；最优的「${recStrat.label}」最低仅 ${rec.result.summary.minDo.toFixed(2)} mg/L。建议增加/调整设备（见设备页布局）或降低密度投喂。` }),
    );

    // 指标卡
    const cards = h('div', { class: 'grid grid-4', style: { margin: '16px 0' } },
      statCard('最低电费', `¥${Math.min(...results.map((r) => r.result.summary.cost)).toFixed(1)}`, `「${STRATS.find((s) => s.id === [...results].sort((a, b) => a.result.summary.cost - b.result.summary.cost)[0].strat)?.label}」`, '#34d399'),
      statCard('最高电费', `¥${Math.max(...results.map((r) => r.result.summary.cost)).toFixed(1)}`, '全天常开', '#f87171'),
      statCard('电费极差', `¥${(Math.max(...results.map((r) => r.result.summary.cost)) - Math.min(...results.map((r) => r.result.summary.cost))).toFixed(1)}`, '每日可节省空间', '#fbbf24'),
      statCard('安全策略数', `${safeOnes.length}/${results.length}`, `最低 DO ≥ ${warn} 且低氧<60min`, '#5fd0ff'),
    );

    // 对比表
    const wrap = h('div', { class: 'table-wrap' });
    const tbl = h('table', { class: 'data' });
    tbl.append(h('thead', null, h('tr', null,
      h('th', { text: '策略' }), h('th', { class: 'num', text: '电量 kWh' }), h('th', { class: 'num', text: '日电费 ¥' }),
      h('th', { class: 'num', text: '月电费估算' }), h('th', { class: 'num', text: '最低 DO' }),
      h('th', { class: 'num', text: '<4 时长' }), h('th', { class: 'num', text: '<4 面积峰' }), h('th', { text: '风险' }), h('th', { text: '结论' }))));
    const tb = h('tbody');
    for (const r of results) {
      const s = r.result.summary;
      const lv = doLevel(s.minDo, warn, settings.doCritical);
      const isRec = r.strat === rec.strat;
      tb.append(h('tr', { style: isRec ? { background: 'rgba(52,211,153,.07)' } : undefined },
        h('td', { style: { fontWeight: '800' } }, r.strat === rec.strat ? h('span', { class: 'flex gap-8' }, icon('check', 14), STRATS.find((x) => x.id === r.strat)!.label) : STRATS.find((x) => x.id === r.strat)!.label),
        h('td', { class: 'num', text: s.energyKwh.toFixed(1) }),
        h('td', { class: 'num', style: { fontWeight: '800', color: '#fcd34d' }, text: s.cost.toFixed(1) }),
        h('td', { class: 'num muted', text: (s.cost * 30).toFixed(0) }),
        h('td', { class: 'num', style: { color: lv.color, fontWeight: '800' }, text: s.minDo.toFixed(2) }),
        h('td', { class: 'num', text: `${s.lowMinutes.toFixed(0)} min` }),
        h('td', { class: 'num', text: `${(s.maxLowFrac * 100).toFixed(0)}%` }),
        h('td', null, h('span', { class: `badge badge-${lv.level === 'ok' ? 'ok' : lv.level === 'watch' ? 'watch' : lv.level}` }, lv.label)),
        h('td', null, isRec ? h('span', { class: 'badge badge-ok', text: '推荐' }) : (s.minDo < warn ? h('span', { class: 'badge badge-warning', text: '有缺氧风险' }) : h('span', { class: 'badge badge-info', text: '安全' }))),
      ));
    }
    tbl.append(tb); wrap.append(tbl);
    const tableCard = h('div', { class: 'card' }, h('div', { class: 'card-title' }, icon('chart', 16), '策略指标对比'), wrap,
      h('div', { style: { marginTop: '12px', textAlign: 'right' } },
        h('button', { class: 'btn btn-sm btn-success', onClick: exportCompare }, icon('download', 14), '导出对比 CSV')));

    // 图表
    const costBars = barChart(results.map((r) => ({
      label: STRATS.find((s) => s.id === r.strat)!.short,
      value: r.result.summary.cost,
      color: r.strat === rec.strat ? '#34d399' : r.result.summary.minDo < warn ? '#f87171' : '#38bdf8',
      sub: `¥/天`,
    })), { unit: '元', height: 230 });
    const costCard = h('div', { class: 'card' }, h('div', { class: 'card-title' }, icon('cost', 16), '日电费对比（元）'), costBars);

    const doLines = lineChart({
      height: 280, xMin: 0, xMax: 24, xTicks: 8,
      xLabel: (x) => fmtH((12 + x) % 24), yMin: 0, yMax: 10, yTicks: 5,
      thresholds: [{ y: warn, color: 'rgba(248,113,113,.9)', label: `预警 ${warn}` }],
      series: results.map((r, i) => ({
        label: STRATS.find((s) => s.id === r.strat)!.label,
        color: ['#34d399', '#38bdf8', '#fbbf24', '#fb923c'][i],
        points: r.result.series.map((p) => [p.t, p.min]), width: 2,
      })),
    });
    const doCard = h('div', { class: 'card' }, h('div', { class: 'card-title' }, icon('sim', 16), '各策略全天真塘最低 DO 曲线'), doLines);

    resultBox.append(recCard, cards, tableCard, h('div', { class: 'grid grid-2', style: { marginTop: '16px' } }, costCard, doCard));
  }

  function fmtH(h: number): string { return `${Math.floor(h).toString().padStart(2, '0')}:00`; }

  function exportCompare(): void {
    if (!lastResults) return;
    const header = ['策略', '电量kWh', '日电费元', '月电费估算元', '最低DO', '最低出现时刻', '<4时长min', '<3时长min', '<4面积峰值%', '<3面积峰值%', '预警事件数'];
    const rows = lastResults.map((r) => {
      const s = r.result.summary;
      return [
        STRATS.find((x) => x.id === r.strat)!.label,
        s.energyKwh.toFixed(1), s.cost.toFixed(2), (s.cost * 30).toFixed(0),
        s.minDo.toFixed(2), fmtH(s.minHour), s.lowMinutes.toFixed(0), s.critMinutes.toFixed(0),
        (s.maxLowFrac * 100).toFixed(1), (s.maxCritFrac * 100).toFixed(1), s.episodes.length,
      ].map(csvCell).join(',');
    });
    const csv = '﻿' + [header.map(csvCell).join(','), ...rows].join('\r\n');
    downloadText(`策略电费对比_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.csv`, csv, 'text/csv');
    toast('对比结果已导出 CSV', 'success');
  }

  return () => { alive = false; };
}
