// 页面 5：夜间预警 —— 按天气/水温/策略推演傍晚到次日上午的夜间最低溶氧，
// 生成/查看/导出预警记录（CSV / JSON）
import { store } from '../data/db';
import { h, clear, toast, confirmDialog, downloadText, csvCell, fmtTime, fmtClockHour } from '../ui/dom';
import { icon } from '../ui/icons';
import { lineChart, statCard } from '../ui/charts';
import { runForecast } from '../core/engine';
import { WEATHER_INFO, doLevel } from '../core/model';
import type { WarningRecord, WeatherKind, StrategyId, ForecastResult } from '../core/types';

const FORECAST_STRATEGIES: Array<{ id: StrategyId | 'manual'; label: string }> = [
  { id: 'manual', label: '当前设备开关（手动）' },
  { id: 'night', label: '夜间定时 20:00–08:00' },
  { id: 'smart', label: '溶氧联动 4.8/6.2' },
  { id: 'always', label: '全天常开' },
  { id: 'split', label: '两段节能' },
];

export function mountWarningsPage(container: HTMLElement): () => void {
  let alive = true;
  const pondSel = h('select', null,
    ...store.ponds.map((p) => h('option', { value: p.id, selected: p.id === 'pond-01' ? 'selected' : undefined, text: `${p.code} ${p.name}` })),
  ) as HTMLSelectElement;
  const weatherSel = h('select', null,
    ...(Object.keys(WEATHER_INFO) as WeatherKind[]).map((w) => h('option', { value: w, selected: store.settings.weather === w ? 'selected' : undefined, text: `${WEATHER_INFO[w].label}（光照${(WEATHER_INFO[w].light * 100).toFixed(0)}%）` })),
  ) as HTMLSelectElement;
  const tempI = h('input', { type: 'number', value: String(store.settings.waterTemp), min: '18', max: '36', step: '0.5' }) as HTMLInputElement;
  const stratSel = h('select', null, ...FORECAST_STRATEGIES.map((s) => h('option', { value: s.id, selected: s.id === 'manual' ? 'selected' : undefined, text: s.label }))) as HTMLSelectElement;
  const warnThI = h('input', { type: 'number', value: String(store.settings.doWarning), min: '2', max: '7', step: '0.1' }) as HTMLInputElement;
  const critThI = h('input', { type: 'number', value: String(store.settings.doCritical), min: '1', max: '5', step: '0.1' }) as HTMLInputElement;
  const startSel = h('select', null,
    h('option', { value: '16', text: '16:00 傍晚' }),
    h('option', { value: '18', selected: 'selected', text: '18:00 黄昏' }),
    h('option', { value: '20', text: '20:00 入夜' }),
  ) as HTMLSelectElement;

  const runBtn = h('button', { class: 'btn btn-primary', onClick: () => void runForecastNow() }, icon('warn', 15), '运行夜间推演');
  const progressBox = h('div', { style: { display: 'none', marginTop: '12px' } },
    h('div', { class: 'flex-between', style: { marginBottom: '6px' } }, h('span', { class: 'card-hint', id: 'prog-text', text: '正在求解溶氧场…' }), h('span', { class: 'card-hint spin' })),
    h('div', { class: 'progress' }, h('div', { id: 'prog-bar', style: { width: '0%' } })),
  );
  const resultBox = h('div', { id: 'result-box' });

  const configCard = h('div', { class: 'card' },
    h('div', { class: 'card-title' }, icon('moon', 16), '夜间最低溶氧推演'),
    h('div', { class: 'form-row-3' },
      field('塘口', pondSel), field('天气', weatherSel), field('基准水温 ℃', tempI),
    ),
    h('div', { class: 'form-row-3' },
      field('起始时刻', startSel), field('预警阈值 mg/L', warnThI), field('临界阈值 mg/L', critThI),
    ),
    h('div', { class: 'field' }, h('label', { text: '增氧策略' }), stratSel),
    h('div', { class: 'flex gap-8', style: { flexWrap: 'wrap' } }, runBtn, progressBox),
    h('p', { class: 'card-hint', style: { marginTop: '10px' }, text: '推演时长 16 小时（起始时刻 → 次日上午），采用与实时仿真相同的三维机理模型（dt=4s、约 3m 网格）。完成后事件自动写入预警记录。' }),
  );

  // ---- 记录表 ----
  const tableBox = h('div');
  const filterPond = h('select', { style: { width: '170px' } }, h('option', { value: '', text: '全部塘口' }),
    ...store.ponds.map((p) => h('option', { value: p.id, text: p.name }))) as HTMLSelectElement;
  const filterLevel = h('select', { style: { width: '130px' } },
    h('option', { value: '', text: '全部等级' }), h('option', { value: 'critical', text: '严重 (<3)' }), h('option', { value: 'warning', text: '预警 (<4)' })) as HTMLSelectElement;
  const filterSource = h('select', { style: { width: '130px' } },
    h('option', { value: '', text: '全部来源' }), h('option', { value: 'seed', text: '历史示例' }),
    h('option', { value: 'live', text: '实时仿真' }), h('option', { value: 'forecast', text: '夜间推演' })) as HTMLSelectElement;
  filterPond.addEventListener('change', renderTable);
  filterLevel.addEventListener('change', renderTable);
  filterSource.addEventListener('change', renderTable);

  const exportCsvBtn = h('button', { class: 'btn btn-sm btn-success', onClick: exportCsv }, icon('download', 14), '导出 CSV');
  const exportJsonBtn = h('button', { class: 'btn btn-sm', onClick: exportJson }, icon('export', 14), '导出 JSON');
  const clearBtn = h('button', {
    class: 'btn btn-sm btn-danger', onClick: async () => {
      const ok = await confirmDialog('清空预警记录', '将删除全部预警记录（含历史示例），且不可恢复。确定？', '全部清空', true);
      if (ok) { await store.clearWarnings(); toast('预警记录已清空', 'success'); renderTable(); }
    },
  }, icon('trash', 14), '清空');

  const recordsCard = h('div', { class: 'card' },
    h('div', { class: 'flex-between', style: { marginBottom: '12px', flexWrap: 'wrap', gap: '10px' } },
      h('div', { class: 'card-title', style: { margin: 0 } }, icon('warn', 16), '预警记录'),
      h('div', { class: 'flex gap-8', style: { flexWrap: 'wrap' } }, filterPond, filterLevel, filterSource, exportCsvBtn, exportJsonBtn, clearBtn),
    ),
    tableBox,
  );

  const head = h('div', { class: 'page-head' },
    h('div', null, h('h1', { class: 'page-title' }, '夜间预警与记录导出'),
      h('p', { class: 'page-desc' }, '基于天气、水温、投喂负荷与增氧策略，推演傍晚到黎明的溶氧低谷，精确给出 DO<4 区域面积与持续时间；记录可导出 CSV/JSON 供巡塘与归档。')),
  );
  container.append(head, h('div', { class: 'grid', style: { gridTemplateColumns: 'minmax(0,1fr)', gap: '16px' } }, configCard, resultBox, recordsCard));

  function field(label: string, input: HTMLElement): HTMLElement {
    return h('div', { class: 'field' }, h('label', { text: label }), input);
  }

  async function runForecastNow(): Promise<void> {
    const pond = store.ponds.find((p) => p.id === pondSel.value);
    if (!pond) return;
    const warn = Number(warnThI.value) || 4;
    const crit = Number(critThI.value) || 3;
    const settings = { ...store.settings, weather: weatherSel.value as WeatherKind, waterTemp: Number(tempI.value) || 28.5, doWarning: warn, doCritical: crit };
    await store.saveSettings(settings);
    const strat = stratSel.value as StrategyId | 'manual';
    const startHour = Number(startSel.value);
    const aerators = store.aeratorsOf(pond.id);
    const feeding = store.feedingMap[pond.id] ?? { pondId: pond.id, densityPerMu: 40000, avgWeightG: 10, feedKgPerDay: 150, mealsPerDay: 3, feedHours: [7, 13, 18.5] };

    runBtn.disabled = true;
    progressBox.style.display = '';
    const bar = document.getElementById('prog-bar') as HTMLElement;
    const txt = document.getElementById('prog-text') as HTMLElement;
    bar.style.width = '2%';
    try {
      const result: ForecastResult = await runForecast(
        { pond, aerators, feeding, settings, weather: settings.weather, tempBase: settings.waterTemp, policy: strat, startHour, cellM: 3.0, nl: 4 },
        16,
        (p) => { bar.style.width = `${(p * 100).toFixed(0)}%`; txt.textContent = `求解中 ${(p * 100).toFixed(0)}%`; },
        4,
      );
      bar.style.width = '100%'; txt.textContent = '推演完成';
      renderResult(pond.name, startHour, settings, strat, result);
      // 事件落库
      const recs: WarningRecord[] = result.summary.episodes.map((ep) => {
        const absStart = startHour + ep.startSec / 3600;
        const day = Math.floor(absStart / 24) + 1;
        return {
          id: store.nextWarningId(), pondId: pond.id, pondName: pond.name, time: Date.now(),
          clockLabel: `第${day}天 ${fmtClockHour(((absStart % 24) + 24) % 24)}`,
          level: ep.level, minDo: ep.minDo, maxLowAreaPct: ep.maxLowFrac, maxCritAreaPct: ep.maxCritFrac,
          durationMin: ep.durationMin, source: 'forecast',
          strategyLabel: FORECAST_STRATEGIES.find((s) => s.id === strat)?.label ?? strat,
        };
      });
      if (recs.length) { await store.addWarnings(recs); toast(`推演完成，已写入 ${recs.length} 条预警记录`, recs.some((r) => r.level === 'critical') ? 'error' : 'warn', 4200); }
      else toast('推演完成：夜间全塘溶氧保持在阈值以上，无预警事件', 'success', 4200);
      renderTable();
    } catch (e) {
      console.error(e); toast('推演失败：' + String(e), 'error');
    } finally {
      runBtn.disabled = false;
      setTimeout(() => { progressBox.style.display = 'none'; }, 800);
    }
  }

  function renderResult(pondName: string, startHour: number, settings: typeof store.settings, strat: string, result: ForecastResult): void {
    clear(resultBox);
    const s = result.summary;
    const lv = doLevel(s.minDo, settings.doWarning, settings.doCritical);
    const firstLow = s.firstLowHour !== null ? fmtClockHour((startHour + s.firstLowHour) % 24) : '无';
    const head = h('div', { class: 'card' },
      h('div', { class: 'card-title' }, icon('chart', 16), `${pondName} · 夜间推演结果（${FORECAST_STRATEGIES.find((x) => x.id === strat)?.label ?? strat}）`,
        h('span', { class: `badge badge-${lv.level === 'ok' ? 'ok' : lv.level === 'watch' ? 'watch' : lv.level}` }, lv.label)),
      h('div', { class: 'grid grid-4', style: { marginBottom: '14px' } },
        statCard('夜间最低 DO', `${s.minDo.toFixed(2)} mg/L`, `出现于 ${fmtClockHour(s.minHour)}`, lv.color),
        statCard('首次 <4 时刻', firstLow, s.lowMinutes > 0 ? `累计 <4 约 ${s.lowMinutes.toFixed(0)} 分钟` : '全程未低于 4', s.lowMinutes > 0 ? '#fb923c' : '#34d399'),
        statCard('最大低氧面积', `${(s.maxLowFrac * 100).toFixed(0)}%`, `DO<4 水体占比峰值；<3 峰值 ${(s.maxCritFrac * 100).toFixed(0)}%`, s.maxLowFrac > 0.2 ? '#f87171' : '#fbbf24'),
        statCard('推演电费', `¥${s.cost.toFixed(1)}`, `耗电 ${s.energyKwh.toFixed(1)} kWh`, '#5fd0ff'),
      ),
      lineChart({
        height: 260,
        xMin: 0, xMax: 16,
        xTicks: 8,
        xLabel: (x) => fmtClockHour((startHour + x) % 24),
        yTicks: 5,
        thresholds: [
          { y: settings.doWarning, color: 'rgba(248,113,113,.95)', label: `预警 ${settings.doWarning}` },
          { y: settings.doCritical, color: 'rgba(255,255,255,.7)', dash: [3, 3], label: `临界 ${settings.doCritical}` },
        ],
        series: [
          { label: '最低 DO', color: '#38bdf8', points: result.series.map((p) => [p.t, p.min]), width: 2.2 },
          { label: '平均 DO', color: '#9db8d2', points: result.series.map((p) => [p.t, p.avg]), width: 1.4 },
          { label: '<4 面积×10', color: '#fb923c', points: result.series.map((p) => [p.t, p.lowFrac * 10]), width: 1.6 },
        ],
      }),
    );
    const epCard = h('div', { class: 'card', style: { marginTop: '16px' } }, h('div', { class: 'card-title' }, icon('warn', 16), `识别到 ${s.episodes.length} 个低氧事件（区域/时段）`));
    if (s.episodes.length === 0) {
      epCard.append(h('div', { class: 'empty' }, h('span', { class: 'big', text: '✓' }), '该策略与天气条件下未出现 DO<4 事件。可尝试更差天气、减少设备或调整布局后再推演。'));
    } else {
      const wrap = h('div', { class: 'table-wrap' });
      const tbl = h('table', { class: 'data' });
      tbl.append(h('thead', null, h('tr', null,
        h('th', { text: '时段（钟表）' }), h('th', { text: '等级' }), h('th', { class: 'num', text: '最低 DO' }),
        h('th', { class: 'num', text: '持续' }), h('th', { class: 'num', text: '<4 面积峰' }), h('th', { class: 'num', text: '<3 面积峰' }))));
      const tb = h('tbody');
      for (const ep of s.episodes) {
        tb.append(h('tr', null,
          h('td', { class: 'mono', text: `${fmtClockHour(ep.startHour)} – ${fmtClockHour(ep.endHour)}` }),
          h('td', null, h('span', { class: `badge badge-${ep.level}` }, ep.level === 'critical' ? '严重' : '预警')),
          h('td', { class: 'num', style: { color: ep.minDo < 3 ? '#f87171' : '#fb923c' }, text: ep.minDo.toFixed(2) }),
          h('td', { class: 'num', text: `${ep.durationMin.toFixed(0)} min` }),
          h('td', { class: 'num', text: `${(ep.maxLowFrac * 100).toFixed(0)}%` }),
          h('td', { class: 'num', text: `${(ep.maxCritFrac * 100).toFixed(0)}%` }),
        ));
      }
      tbl.append(tb); wrap.append(tbl); epCard.append(wrap);
    }
    resultBox.append(head, epCard);
  }

  function filteredRecords(): WarningRecord[] {
    const p = filterPond.value, l = filterLevel.value, src = filterSource.value;
    return store.warnings.filter((w) => (!p || w.pondId === p) && (!l || w.level === l) && (!src || w.source === src));
  }

  function renderTable(): void {
    clear(tableBox);
    const recs = filteredRecords();
    if (recs.length === 0) { tableBox.append(h('div', { class: 'empty' }, h('span', { class: 'big', text: '📋' }), '没有符合筛选条件的预警记录。运行夜间推演或在仿真页触发事件后会自动记录。')); return; }
    const wrap = h('div', { class: 'table-wrap' });
    const tbl = h('table', { class: 'data' });
    tbl.append(h('thead', null, h('tr', null,
      h('th', { text: '记录时间' }), h('th', { text: '塘口' }), h('th', { text: '仿真时段' }), h('th', { text: '等级' }),
      h('th', { class: 'num', text: '最低DO' }), h('th', { class: 'num', text: '持续' }), h('th', { class: 'num', text: '<4面积' }),
      h('th', { text: '来源/策略' }), h('th', { text: '操作' }))));
    const tb = h('tbody');
    for (const w of recs) {
      const srcLabel = w.source === 'seed' ? '历史示例' : w.source === 'live' ? '实时仿真' : '夜间推演';
      tb.append(h('tr', null,
        h('td', { class: 'mono', style: { whiteSpace: 'nowrap' }, text: fmtTime(w.time) }),
        h('td', { style: { fontWeight: '700' }, text: w.pondName }),
        h('td', { class: 'mono', text: w.clockLabel }),
        h('td', null, h('span', { class: `badge badge-${w.level}${w.acknowledged ? '' : ''}` }, w.level === 'critical' ? '严重' : '预警')),
        h('td', { class: 'num', style: { color: w.minDo < 3 ? '#f87171' : '#fb923c', fontWeight: '800' }, text: w.minDo.toFixed(2) }),
        h('td', { class: 'num', text: `${w.durationMin.toFixed(0)}min` }),
        h('td', { class: 'num', text: `${(w.maxLowAreaPct * 100).toFixed(0)}%` }),
        h('td', null, h('div', { class: 'card-hint', text: srcLabel }), h('div', { class: 'card-hint', text: w.strategyLabel ?? '' })),
        h('td', null, h('div', { class: 'flex gap-8' },
          w.acknowledged
            ? h('span', { class: 'badge badge-ok' }, icon('check', 12), '已处理')
            : h('button', { class: 'btn btn-sm btn-ghost', title: '标记已处理', onClick: () => void store.ackWarning(w.id) }, icon('check', 14)),
          h('button', {
            class: 'btn btn-sm btn-ghost', title: '删除', onClick: async () => { await store.deleteWarning(w.id); renderTable(); },
          }, icon('trash', 14)),
        )),
      ));
    }
    tbl.append(tb); wrap.append(tbl); tableBox.append(wrap);
  }

  function exportCsv(): void {
    const recs = filteredRecords();
    if (!recs.length) { toast('没有可导出的记录', 'warn'); return; }
    const header = ['记录时间', '塘口', '塘号ID', '仿真时钟', '等级', '最低溶氧mg/L', '持续分钟', '低氧面积峰值%', '临界面积峰值%', '来源', '策略', '是否已处理'];
    const rows = recs.map((w) => [
      fmtTime(w.time), w.pondName, w.pondId, w.clockLabel,
      w.level === 'critical' ? '严重(<3)' : '预警(<4)',
      w.minDo.toFixed(2), w.durationMin.toFixed(0), (w.maxLowAreaPct * 100).toFixed(1), (w.maxCritAreaPct * 100).toFixed(1),
      w.source, w.strategyLabel ?? '', w.acknowledged ? '是' : '否',
    ].map(csvCell).join(','));
    const csv = '﻿' + [header.map(csvCell).join(','), ...rows].join('\r\n');
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    downloadText(`预警记录_${stamp}.csv`, csv, 'text/csv');
    toast(`已导出 ${recs.length} 条预警记录（CSV）`, 'success');
  }

  function exportJson(): void {
    const recs = filteredRecords();
    if (!recs.length) { toast('没有可导出的记录', 'warn'); return; }
    const payload = { exportedAt: new Date().toISOString(), threshold: { warning: store.settings.doWarning, critical: store.settings.doCritical }, count: recs.length, records: recs };
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    downloadText(`预警记录_${stamp}.json`, JSON.stringify(payload, null, 2), 'application/json');
    toast(`已导出 ${recs.length} 条预警记录（JSON）`, 'success');
  }

  const unsub = store.subscribe(() => { if (alive) renderTable(); });
  renderTable();
  return () => { alive = false; unsub(); };
}
