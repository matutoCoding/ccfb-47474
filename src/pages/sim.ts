// 页面 4：溶氧仿真 —— 实时三维 DO 场 + 20 万气泡 + 设备流场；播放/倍速/策略/图层/预警
import { store } from '../data/db';
import { h, clear, toast } from '../ui/dom';
import { icon } from '../ui/icons';
import { DOEngine, SIM_DT } from '../core/engine';
import { BubbleSystem } from '../render/bubbles';
import { OrbitCamera } from '../render/camera';
import { createWebGPUView, type SimView, type ViewFrame } from '../render/webgpu-view';
import { Canvas2DView } from '../render/canvas2d-view';
import { doLevel, WEATHER_INFO } from '../core/model';
import type { Policy } from '../core/engine';
import type { WarningRecord, WeatherKind } from '../core/types';
import { fmtClockHour } from '../ui/dom';

const SPEEDS = [1, 60, 300, 1200, 3600];
const POLICIES: Array<{ id: Policy; label: string; desc: string }> = [
  { id: 'manual', label: '手动开关', desc: '按右侧每台设备的开关状态运行（默认即塘口当前布设）' },
  { id: 'always', label: '全天常开', desc: '所有设备 24h 满开，溶氧最稳、电费最高' },
  { id: 'night', label: '夜间定时', desc: '按设置窗口（默认 20:00–08:00）开启全部设备' },
  { id: 'smart', label: '溶氧联动', desc: '全塘最低 DO 低于开机阈值（4.8）开、高于关机阈值（6.2）停' },
  { id: 'split', label: '两段节能', desc: '黄昏段 + 凌晨高风险段开窗，午夜低谷停开省电' },
];

export function mountSimPage(container: HTMLElement, params: string[]): () => void {
  let alive = true;
  const pondId = params[0] || store.ponds.find((p) => p.id === 'pond-01')?.id || store.ponds[0]?.id;
  const pondFound = store.ponds.find((p) => p.id === pondId);
  if (!pondFound) { container.append(h('div', { class: 'card empty' }, '暂无塘口。')); return () => {}; }
  const pond = pondFound;
  const aerators = store.aeratorsOf(pond.id);
  const feeding = store.feedingMap[pond.id] ?? { pondId: pond.id, densityPerMu: 40000, avgWeightG: 10, feedKgPerDay: 150, mealsPerDay: 3, feedHours: [7, 13, 18.5] };
  const settings = store.settings;

  // ---- 状态 ----
  let policy: Policy = 'manual';
  let playing = true;
  let speed = 1200;
  let mode: '3d' | '2d' = new URLSearchParams(location.search).get('view') === '2d' ? '2d' : '2d'; // 先挂 2D，WebGPU 就绪后自动切 3D
  let layer = -1;
  const show = { do: true, bubbles: true, devices: true };
  let savedEpisodes = 0;
  let alertActive = false;

  const engine = new DOEngine({
    pond, aerators, feeding, settings,
    weather: settings.weather, tempBase: settings.waterTemp,
    policy, startHour: 8, cellM: 2.4, nl: 4,
  });
  const bubbles = new BubbleSystem(200_000);
  bubbles.syncEmitters(engine);
  const camera = new OrbitCamera();
  camera.reset(Math.max(pond.shape.kind === 'circle' ? (pond.shape.radius ?? 50) * 2 : (pond.shape.width ?? 100), pond.shape.kind === 'polygon' ? 80 : (pond.shape.length ?? 80)), pond.depth);

  // ---- 顶栏控件 ----
  const pondSelect = h('select', { style: { maxWidth: '260px' } },
    ...store.ponds.map((p) => h('option', { value: p.id, selected: p.id === pond.id ? 'selected' : undefined, text: `${p.code} ${p.name}` })),
  ) as HTMLSelectElement;
  pondSelect.addEventListener('change', () => { location.hash = `#/sim/${pondSelect.value}`; });

  const weatherSel = h('select', { style: { width: '110px' } },
    ...(Object.keys(WEATHER_INFO) as WeatherKind[]).map((w) => h('option', { value: w, selected: settings.weather === w ? 'selected' : undefined, text: WEATHER_INFO[w].label })),
  ) as HTMLSelectElement;
  const tempI = h('input', { type: 'number', value: String(settings.waterTemp), min: '18', max: '36', step: '0.5', style: { width: '86px' }, title: '基准水温 ℃' }) as HTMLInputElement;
  const applyEnv = (): void => {
    const w = weatherSel.value as WeatherKind;
    const t = Number(tempI.value) || settings.waterTemp;
    engine.updateConfig({ weather: w, tempBase: t });
    void store.saveSettings({ ...store.settings, weather: w, waterTemp: t });
  };
  weatherSel.addEventListener('change', applyEnv);
  tempI.addEventListener('change', applyEnv);

  const head = h('div', { class: 'page-head' },
    h('div', null,
      h('h1', { class: 'page-title' }, `溶氧仿真 · ${pond.name}`),
      h('p', { class: 'page-desc' }, '三维网格实时计算溶氧扩散/对流/氧收支；20 万气泡随设备流场运动。重点关注红色 <4 mg/L 区域的范围与持续时间。'),
    ),
    h('div', { class: 'flex gap-8', style: { flexWrap: 'wrap' } },
      pondSelect,
      h('label', { class: 'flex gap-6', style: { fontSize: '12px', color: 'var(--text-dim)' } }, '天气', weatherSel),
      h('label', { class: 'flex gap-6', style: { fontSize: '12px', color: 'var(--text-dim)' } }, '水温', tempI, '℃'),
    ),
  );

  // ---- 视口 ----
  const webgpuCanvas = h('canvas', { class: 'view-canvas canvas-webgpu' }) as HTMLCanvasElement;
  const c2dCanvas = h('canvas', { class: 'view-canvas canvas-2d' }) as HTMLCanvasElement;
  const viewport = h('div', { class: 'viewport mode-2d' }, c2dCanvas, webgpuCanvas);

  const clockVal = h('span', { text: '08:00' });
  const dayVal = h('span', { class: 'day', text: '第1天' });
  const clockChip = h('div', { class: 'clock-chip' }, icon('clock', 15), clockVal, dayVal);

  const mode3dBtn = h('button', { class: 'vt-btn', onClick: () => setMode('3d') }, '3D WebGPU');
  const mode2dBtn = h('button', { class: 'vt-btn active', onClick: () => setMode('2d') }, '平面分布');
  const layerSel = h('select', { class: 'vt-btn', style: { background: 'rgba(6,16,28,.8)', border: '1px solid var(--line)', color: 'var(--text)', padding: '5px 8px', fontSize: '12px' } },
    h('option', { value: '-1', text: '全部层' }),
    h('option', { value: '0', text: '表层' }),
    h('option', { value: '1', text: '上中层' }),
    h('option', { value: '2', text: '下中层' }),
    h('option', { value: '3', text: '底层' }),
  ) as HTMLSelectElement;
  layerSel.addEventListener('change', () => { layer = Number(layerSel.value); });
  const toggleBtn = (key: 'do' | 'bubbles' | 'devices', label: string, ico: string, on = true): HTMLButtonElement => {
    const b = h('button', { class: `vt-btn ${on ? 'active' : ''}`, onClick: () => { show[key] = !show[key]; b.classList.toggle('active', show[key]); } }, h('span', { text: ico }), label);
    return b;
  };
  const doBtn = toggleBtn('do', '溶氧场', '🎨');
  const bubBtn = toggleBtn('bubbles', '气泡', '🫧');
  const devBtn = toggleBtn('devices', '设备/水流', '⚙');

  const toolbar = h('div', { class: 'viewport-toolbar' },
    h('div', { class: 'vt-group' }, mode3dBtn, mode2dBtn),
    h('div', { class: 'vt-group' }, layerSel),
    h('div', { class: 'vt-group' }, doBtn, bubBtn, devBtn),
    clockChip,
  );
  viewport.append(toolbar);

  // 预警横幅
  const alertBanner = h('div', { class: 'alert-banner', style: { display: 'none' }, onClick: () => { location.hash = '#/warnings'; } },
    icon('warn', 17), h('span', { id: 'alert-text', text: '' }), '查看预警 →');
  viewport.append(alertBanner);

  // 图例
  const legend = h('div', { class: 'legend-box' },
    h('div', { class: 'legend-title' }, h('span', { text: '溶氧 DO (mg/L)' }), h('span', { style: { color: '#fca5a5' }, text: '红线=4' })),
    h('div', { class: 'legend-bar', style: { background: 'linear-gradient(to right, rgb(103,0,31), rgb(239,101,72) 30%, rgb(253,174,97) 40%, rgb(254,224,139) 50%, rgb(217,239,139) 60%, rgb(145,191,219) 70%, rgb(44,123,182) 80%, rgb(8,48,107))' } }),
    h('div', { class: 'legend-ticks' }, h('span', { text: '0' }), h('span', { text: '3' }), h('span', { text: '4' }), h('span', { text: '6' }), h('span', { text: '8+' })),
  );
  viewport.append(legend);

  // HUD
  const hudMin = h('div', { class: 'v', style: { color: '#34d399' }, text: '—' });
  const hudAvg = h('div', { class: 'v', text: '—' });
  const hudLow = h('div', { class: 'v', style: { color: '#34d399' }, text: '0%' });
  const hudFps = h('div', { class: 'v', style: { fontSize: '14px' }, text: '—' });
  const hud = h('div', { class: 'hud-stats' },
    h('div', { class: 'hud-chip' }, h('div', { class: 'k', text: '全塘最低 DO' }), hudMin),
    h('div', { class: 'hud-chip' }, h('div', { class: 'k', text: '平均 DO' }), hudAvg),
    h('div', { class: 'hud-chip' }, h('div', { class: 'k', text: 'DO<4 面积' }), hudLow),
    h('div', { class: 'hud-chip' }, h('div', { class: 'k', text: '渲染/气泡' }), hudFps),
  );
  viewport.append(hud);

  // 底部播放条
  const playBtn = h('button', { class: 'btn btn-primary play-btn', title: '播放/暂停', onClick: () => { playing = !playing; playBtn.append(icon(playing ? 'pause' : 'play', 18)); syncPlayIcon(); } }, icon('pause', 18));
  const syncPlayIcon = (): void => { clear(playBtn); playBtn.append(icon(playing ? 'pause' : 'play', 18)); };
  const speedGroup = h('div', { class: 'speed-group' },
    ...SPEEDS.map((s) => h('button', {
      class: `speed-btn ${s === speed ? 'active' : ''}`,
      onClick: () => { speed = s; speedGroup.querySelectorAll('.speed-btn').forEach((b, i) => b.classList.toggle('active', SPEEDS[i] === s)); },
    }, s === 1 ? '1×' : `${s}×`)),
  );
  const jumpBtn = h('button', {
    class: 'btn btn-warn btn-sm', onClick: async () => {
      toast('正在快进到凌晨高风险时段…', 'info');
      const target = 3; // 凌晨 3 点
      let guard = 0;
      while (alive && guard++ < 20000) {
        engine.step(SIM_DT);
        if (engine.clockHour >= target && engine.clockHour < target + 1.5) break;
        if (guard % 400 === 0) await new Promise((r) => setTimeout(r, 0));
      }
      toast(`已快进到 ${fmtClockHour(engine.clockHour)}`, 'success');
    },
  }, icon('moon', 14), '快进凌晨');
  const resetBtn = h('button', { class: 'btn btn-ghost btn-sm', onClick: () => resetSim() }, icon('reset', 14), '重置');
  const footerBar = h('div', { class: 'viewport-footer' }, playBtn,
    h('span', { class: 'card-hint', text: '倍速' }), speedGroup, jumpBtn, resetBtn,
    h('span', { class: 'card-hint', style: { marginLeft: 'auto' }, text: '拖拽旋转 · 滚轮缩放（3D）' }),
  );

  const viewportCard = h('div', { class: 'card viewport-card' }, viewport, footerBar);

  // ---- 右侧面板 ----
  const levelBadge = h('span', { class: 'badge badge-ok', text: '正常' });
  const smMin = h('div', { class: 'v', style: { color: '#34d399' }, text: '—' });
  const smAvg = h('div', { class: 'v', text: '—' });
  const smBottom = h('div', { class: 'v', text: '—' });
  const smLow = h('div', { class: 'v', style: { color: '#34d399' }, text: '0%' });
  const statusCard = h('div', { class: 'card' },
    h('div', { class: 'card-title' }, icon('sim', 16), '实时状态', levelBadge),
    h('div', { class: 'grid grid-2', style: { gap: '10px' } },
      statMini('最低溶氧', smMin), statMini('平均溶氧', smAvg),
      statMini('底层最低', smBottom), statMini('DO<4 面积', smLow),
    ),
    h('div', { class: 'card-hint', style: { marginTop: '10px' }, id: 'perf-hint', text: '200,000 气泡粒子 · WebGPU / Canvas2D 双后端' }),
  );
  function statMini(k: string, v: HTMLElement): HTMLElement {
    return h('div', { class: 'pond-stat' }, h('div', { class: 'k', text: k }), v);
  }

  // 策略卡
  const policySel = h('select', null, ...POLICIES.map((p) => h('option', { value: p.id, text: p.label }))) as HTMLSelectElement;
  policySel.value = policy;
  const policyDesc = h('p', { class: 'card-hint', style: { margin: '8px 0 0' } }, POLICIES[0].desc);
  policySel.addEventListener('change', () => {
    policy = policySel.value as Policy;
    engine.updateConfig({ policy });
    const def = POLICIES.find((p) => p.id === policy)!;
    policyDesc.textContent = def.desc;
    refreshDeviceSwitches();
    toast(`策略切换：${def.label}`, 'info', 1600);
  });
  const policyCard = h('div', { class: 'card' },
    h('div', { class: 'card-title' }, icon('cost', 16), '开关策略'), policySel, policyDesc,
  );

  // 设备开关卡
  const deviceList = h('div');
  const deviceCard = h('div', { class: 'card' },
    h('div', { class: 'card-title' }, icon('device', 16), '设备即时开关'), deviceList,
    h('p', { class: 'card-hint', style: { marginTop: '6px' }, text: '「手动开关」策略下生效；其他策略由调度规则统一控制。设备位置/参数在「增氧设备」页编辑。' }),
  );
  function refreshDeviceSwitches(): void {
    clear(deviceList);
    const activeIds = new Set(engine.activeAeratorIds());
    for (const a of aerators) {
      const isAuto = policy !== 'manual';
      const checked = isAuto ? activeIds.has(a.id) : a.enabled;
      const sw = h('label', { class: 'switch', title: a.name },
        h('input', {
          type: 'checkbox', checked: checked ? 'checked' : undefined, disabled: isAuto ? 'disabled' : undefined,
          onChange: (e: Event) => { a.enabled = (e.target as HTMLInputElement).checked; void store.upsertAerator(a); },
        }),
        h('span', { class: 'track' }),
      );
      const row = h('div', { class: 'device-row' },
        h('div', { class: 'd-icon', text: a.kind === 'paddle' ? '⚙' : a.kind === 'impeller' ? '✺' : '⋮' }),
        h('div', { class: 'd-info' }, h('div', { class: 'd-name', text: a.name }), h('div', { class: 'd-meta', text: `${a.powerKw}kW · ${a.spec}${a.kind === 'microtube' ? 'm管' : ''}` })),
        sw,
      );
      deviceList.append(row);
    }
  }
  refreshDeviceSwitches();

  // 实时曲线卡
  const chartCanvas = h('canvas', { class: 'chart-canvas', style: { height: '170px' } }) as HTMLCanvasElement;
  const chartCard = h('div', { class: 'card' }, h('div', { class: 'card-title' }, icon('chart', 16), '本轮溶氧曲线（5 分钟采样）'), chartCanvas);

  // 事件日志卡
  const logBox = h('div', { class: 'log-box' });
  const logCard = h('div', { class: 'card' },
    h('div', { class: 'card-title' }, icon('warn', 16), '本次仿真预警事件'), logBox,
    h('div', { class: 'flex gap-8', style: { marginTop: '10px' } },
      h('a', { class: 'btn btn-sm', href: '#/warnings' }, icon('warn', 13), '前往夜间预警'),
      h('button', { class: 'btn btn-sm btn-ghost', onClick: () => { location.hash = '#/warnings'; } }, '导出在预警页'),
    ),
  );

  const side = h('div', { class: 'side-panel' }, statusCard, policyCard, deviceCard, chartCard, logCard);
  const layout = h('div', { class: 'sim-layout' }, viewportCard, side);
  container.append(head, layout);

  // ---- 渲染后端 ----
  let gpuView: SimView | null = null;
  const c2dView = new Canvas2DView(c2dCanvas);
  c2dView.setScene(pond, aerators, engine);
  let activeView: SimView = c2dView;
  let gpuTried = false;
  void createWebGPUView(webgpuCanvas).then((v) => {
    if (!alive || !v) {
      mode3dBtn.title = 'WebGPU 不可用';
      mode3dBtn.disabled = true;
      mode3dBtn.style.opacity = '0.4';
      return;
    }
    gpuView = v;
    v.setScene(pond, aerators, engine);
    gpuTried = true;
    if (mode === '2d' && !new URLSearchParams(location.search).get('view')) setMode('3d'); // WebGPU 就绪后默认 3D
    toast('WebGPU 渲染后端已就绪（20 万气泡）', 'success', 2200);
  }).catch(() => { /* 保持 2D */ });

  function setMode(m: '3d' | '2d'): void {
    if (m === '3d' && !gpuView) { toast('WebGPU 后端不可用，已使用平面模式', 'warn'); return; }
    mode = m;
    viewport.classList.toggle('mode-3d', m === '3d');
    viewport.classList.toggle('mode-2d', m === '2d');
    mode3dBtn.classList.toggle('active', m === '3d');
    mode2dBtn.classList.toggle('active', m === '2d');
    activeView = m === '3d' && gpuView ? gpuView : c2dView;
    if (m === '3d') camera.attach(webgpuCanvas);
    else camera.detach?.(); // OrbitCamera detach removes window listeners; re-attach on 3d
    if (m === '2d') { /* camera listeners removed; canvas hidden anyway */ }
  }

  function resetSim(): void {
    engine.series.length = 0; engine.episodes.length = 0;
    // 重新初始化场：通过新建引擎替换不现实（闭包引用），改为刷新页面路由状态
    location.reload();
  }

  // ---- 实时曲线绘制 ----
  const chartCtx = chartCanvas.getContext('2d')!;
  const drawChart = (): void => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = chartCanvas.clientWidth || 300, H = 170;
    chartCanvas.width = W * dpr; chartCanvas.height = H * dpr;
    chartCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    chartCtx.clearRect(0, 0, W, H);
    const padL = 34, padR = 8, padT = 10, padB = 20;
    const pw = W - padL - padR, ph = H - padT - padB;
    const ser = engine.series;
    const tMax = Math.max(4, ser.length ? ser[ser.length - 1].t : 4);
    const yMax = 10, yMin = 0;
    const X = (t: number) => padL + (t / tMax) * pw;
    const Y = (v: number) => padT + ph - (Math.max(yMin, Math.min(yMax, v)) - yMin) / (yMax - yMin) * ph;
    chartCtx.strokeStyle = 'rgba(255,255,255,.08)'; chartCtx.lineWidth = 1;
    for (let v = 0; v <= 10; v += 2) { chartCtx.beginPath(); chartCtx.moveTo(padL, Y(v)); chartCtx.lineTo(W - padR, Y(v)); chartCtx.stroke(); }
    // 阈值 4
    chartCtx.strokeStyle = 'rgba(248,113,113,.9)'; chartCtx.setLineDash([5, 4]);
    chartCtx.beginPath(); chartCtx.moveTo(padL, Y(4)); chartCtx.lineTo(W - padR, Y(4)); chartCtx.stroke(); chartCtx.setLineDash([]);
    chartCtx.fillStyle = '#fca5a5'; chartCtx.font = '10px system-ui'; chartCtx.textAlign = 'right'; chartCtx.fillText('4', padL - 4, Y(4) + 3);
    // min DO 线
    chartCtx.strokeStyle = '#38bdf8'; chartCtx.lineWidth = 2; chartCtx.beginPath();
    ser.forEach((p, i) => { const x = X(p.t), y = Y(p.min); if (i === 0) chartCtx.moveTo(x, y); else chartCtx.lineTo(x, y); });
    chartCtx.stroke();
    // 低氧面积（红色填充面积映射到 0..10 缩放：frac*10）
    chartCtx.strokeStyle = '#fb923c'; chartCtx.lineWidth = 1.4; chartCtx.beginPath();
    ser.forEach((p, i) => { const x = X(p.t), y = Y(p.lowFrac * 10); if (i === 0) chartCtx.moveTo(x, y); else chartCtx.lineTo(x, y); });
    chartCtx.stroke();
    chartCtx.fillStyle = 'rgba(157,184,210,.8)'; chartCtx.font = '10px system-ui'; chartCtx.textAlign = 'center';
    chartCtx.fillText('0h', padL, H - 6); chartCtx.fillText(`${tMax.toFixed(0)}h`, W - padR - 4, H - 6);
  };
  const chartTimer = window.setInterval(() => { if (alive) drawChart(); }, 800);
  drawChart();

  // ---- 预警落库 ----
  const pushWarning = (epIndex: number): void => {
    const ep = engine.episodes[epIndex];
    const absStart = engine.cfg.startHour + ep.startSec / 3600;
    const day = Math.floor(absStart / 24) + 1;
    const clockH = ((absStart % 24) + 24) % 24;
    const rec: WarningRecord = {
      id: store.nextWarningId(),
      pondId: pond.id, pondName: pond.name,
      time: Date.now(),
      clockLabel: `第${day}天 ${fmtClockHour(clockH)}`,
      level: ep.level,
      minDo: ep.minDo,
      maxLowAreaPct: ep.maxLowFrac,
      maxCritAreaPct: ep.maxCritFrac,
      durationMin: ep.durationMin,
      source: 'live',
      strategyLabel: POLICIES.find((p) => p.id === policy)?.label ?? policy,
    };
    void store.addWarning(rec);
    const line = h('div', null,
      h('span', { class: ep.level === 'critical' ? 'err' : 'warn', text: `● [${rec.clockLabel}] ${ep.level === 'critical' ? '严重' : '预警'} 最低 ${ep.minDo.toFixed(2)} mg/L，<4 面积峰 ${(ep.maxLowFrac * 100).toFixed(0)}%，持续 ${ep.durationMin.toFixed(0)} min` }));
    logBox.prepend(line);
  };

  // ---- 主循环 ----
  let raf = 0;
  let last = performance.now();
  let hudTimer = 0;
  let fpsFrames = 0;
  let fpsWindowStart = performance.now();
  let fpsValue = 60;
  let simAcc = 0;
  const frame = (now: number): void => {
    if (!alive) return;
    const dtReal = Math.min(0.05, (now - last) / 1000);
    last = now;
    fpsFrames++;

    if (playing) {
      // 固定步长累加器：低帧率下仿真时钟仍按 墙钟×倍速 推进（单帧最多补 240 步）
      simAcc += Math.min(dtReal, 0.25) * speed;
      let n = 0;
      while (simAcc >= SIM_DT && n < 240) { engine.step(SIM_DT); simAcc -= SIM_DT; n++; }
      if (n >= 240) simAcc = 0;
    }
    // 气泡（真实时间）
    bubbles.update(dtReal, engine, pond.shape);
    bubbles.setActiveIds(engine.activeAeratorIds());

    const vf: ViewFrame = { engine, bubbles, camera, options: { showDO: show.do, showBubbles: show.bubbles, showDevices: show.devices, layer }, time: now / 1000 };
    try { activeView.render(vf); } catch (e) { console.error('view render error', e); }

    // HUD 10Hz
    hudTimer += dtReal;
    if (hudTimer > 0.1) {
      hudTimer = 0;
      const nowPerf = performance.now();
      const win = (nowPerf - fpsWindowStart) / 1000;
      if (win >= 0.5) { fpsValue = fpsFrames / win; fpsFrames = 0; fpsWindowStart = nowPerf; }
      const st = engine.getStats();
      clockVal.textContent = fmtClockHour(engine.clockHour);
      const absH = engine.cfg.startHour + engine.simSec / 3600;
      dayVal.textContent = `第${Math.floor(absH / 24) + 1}天`;
      hudMin.textContent = st.min.toFixed(2);
      hudMin.style.color = doLevel(st.min, settings.doWarning, settings.doCritical).color;
      hudAvg.textContent = st.avg.toFixed(2);
      smMin.textContent = st.min.toFixed(2);
      smMin.style.color = doLevel(st.min, settings.doWarning, settings.doCritical).color;
      smAvg.textContent = st.avg.toFixed(2);
      smBottom.textContent = st.bottomMin.toFixed(2);
      hudLow.textContent = `${(st.lowFrac * 100).toFixed(1)}%`;
      hudLow.style.color = st.lowFrac > 0.02 ? '#f87171' : '#34d399';
      smLow.textContent = `${(st.lowFrac * 100).toFixed(1)}%`;
      smLow.style.color = st.lowFrac > 0.02 ? '#f87171' : '#34d399';
      hudFps.textContent = `${fpsValue.toFixed(0)} fps · 气泡${bubbles.updateMs.toFixed(1)}ms`;
      const lv = doLevel(st.min, settings.doWarning, settings.doCritical);
      levelBadge.className = `badge badge-${lv.level === 'ok' ? 'ok' : lv.level === 'watch' ? 'watch' : lv.level}`;
      levelBadge.textContent = lv.label;
      const active = st.min < settings.doWarning || st.lowFrac > 0.02;
      alertActive = active;
      alertBanner.style.display = active ? 'flex' : 'none';
      if (active) (alertBanner.querySelector('#alert-text') as HTMLElement).textContent = `当前最低 ${st.min.toFixed(2)} mg/L，${(st.lowFrac * 100).toFixed(0)}% 水体低于 4`;
      // 新关闭的事件 -> 落库
      while (savedEpisodes < engine.episodes.length) { pushWarning(savedEpisodes); savedEpisodes++; }
    }
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);

  // 日志初始行
  logBox.append(h('div', { class: 'ok', text: `仿真已启动：${pond.name}，起始 08:00，策略「${POLICIES.find((p) => p.id === policy)?.label}」，${aerators.length} 台设备，200,000 气泡。` }));

  return () => {
    alive = false;
    cancelAnimationFrame(raf);
    window.clearInterval(chartTimer);
    camera.detach();
    try { gpuView?.dispose(); } catch { /* noop */ }
    c2dView.dispose();
  };
}

// statMini 中 hud 元素复用：上面 statusCard 引用的 hudMin 等同时被 HUD 使用，
// 这里通过 getElementById 风格的局部节点无需额外处理；保留占位导出避免未用告警。
export const __simPageMarker = true;
