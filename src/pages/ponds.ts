// 页面 1：塘口管理 —— 按形状/水深/底质建塘，五个测试塘总览，新建/编辑/删除/重置
import { store } from '../data/db';
import { h, clear, openModal, confirmDialog, toast } from '../ui/dom';
import { icon } from '../ui/icons';
import { statCard } from '../ui/charts';
import {
  Pond, PondShape, Pt, BottomKind, ShapeKind,
} from '../core/types';
import { shapeArea, polygonArea, MU_TO_M2, BOTTOM_INFO, shapeBBox } from '../core/geometry';
import { buildSeedPonds } from '../core/seed';

const SHAPE_LABEL: Record<ShapeKind, string> = { rect: '矩形', circle: '圆形', polygon: '不规则多边形' };
const BOTTOM_LABEL: Record<BottomKind, string> = { mud: '泥底', sand: '沙底', concrete: '地膜/硬化' };

function shapeSummary(s: PondShape): string {
  if (s.kind === 'rect') return `矩形 ${s.width}×${s.length} m`;
  if (s.kind === 'circle') return `圆形 半径 ${s.radius} m`;
  return `多边形 ${s.points?.length ?? 0} 顶点`;
}

/** 多边形绘制编辑器：点击加顶点，坐标单位米 */
function polygonEditor(initial: Pt[]): { getPoints: () => Pt[]; el: HTMLElement } {
  const points: Pt[] = initial.map((p) => ({ ...p }));
  const W = 460, H = 300;
  const canvas = h('canvas', { class: 'map-canvas', style: { height: '300px', cursor: 'crosshair' } }) as HTMLCanvasElement;
  canvas.width = W * 2; canvas.height = H * 2;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(2, 2);
  // 坐标范围：按初始点或默认 ±45/±30
  let minX = -45, maxX = 45, minY = -30, maxY = 30;
  if (points.length) {
    const b = shapeBBox({ kind: 'polygon', points });
    const pad = 6;
    minX = b.minX - pad; maxX = b.maxX + pad; minY = b.minY - pad; maxY = b.maxY + pad;
  }
  const toPx = (p: Pt): [number, number] => [
    ((p.x - minX) / (maxX - minX)) * W,
    ((p.y - minY) / (maxY - minY)) * H,
  ];
  const toWorld = (px: number, py: number): Pt => ({
    x: minX + (px / W) * (maxX - minX),
    y: minY + (py / H) * (maxY - minY),
  });

  const draw = (): void => {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(8,20,34,0.9)'; ctx.fillRect(0, 0, W, H);
    // 网格
    ctx.strokeStyle = 'rgba(120,180,230,0.12)'; ctx.lineWidth = 1;
    for (let gx = 0; gx <= W; gx += 23) { ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, H); ctx.stroke(); }
    for (let gy = 0; gy <= H; gy += 20) { ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(W, gy); ctx.stroke(); }
    if (points.length >= 2) {
      ctx.beginPath();
      points.forEach((p, i) => { const [x, y] = toPx(p); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
      if (points.length >= 3) ctx.closePath();
      ctx.fillStyle = 'rgba(56,189,248,0.22)'; ctx.fill();
      ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 2; ctx.stroke();
    }
    points.forEach((p, i) => {
      const [x, y] = toPx(p);
      ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = i === 0 ? '#34d399' : '#7dd3fc'; ctx.fill();
      ctx.fillStyle = '#04222e'; ctx.font = 'bold 9px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(i + 1), x, y + 0.5);
    });
    const area = polygonArea(points);
    areaLabel.textContent = points.length >= 3 ? `面积 ≈ ${area.toFixed(0)} m²（${(area / MU_TO_M2).toFixed(2)} 亩）` : `已加 ${points.length} 个顶点（至少 3 个）`;
  };
  const areaLabel = h('div', { class: 'card-hint', style: { marginTop: '6px' } });
  canvas.addEventListener('click', (e) => {
    const r = canvas.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const py = ((e.clientY - r.top) / r.height) * H;
    if (points.length >= 14) { toast('最多 14 个顶点', 'warn'); return; }
    points.push(toWorld(px, py)); draw();
  });
  const undo = h('button', { class: 'btn btn-sm btn-ghost', onClick: () => { points.pop(); draw(); } }, icon('reset', 13), '撤销顶点');
  const clearBtn = h('button', { class: 'btn btn-sm btn-ghost', onClick: () => { points.length = 0; draw(); } }, icon('trash', 13), '清空');
  const preset = h('button', {
    class: 'btn btn-sm btn-ghost', onClick: () => {
      const seed = buildSeedPonds().find((p) => p.shape.kind === 'polygon')!;
      points.length = 0; points.push(...(seed.shape.points ?? []).map((p) => ({ ...p })));
      draw();
    },
  }, '填入示例湾塘');
  const el = h('div', null,
    h('div', { class: 'flex gap-8', style: { marginBottom: '8px', flexWrap: 'wrap' } }, undo, clearBtn, preset),
    canvas, areaLabel,
  );
  draw();
  return { el, getPoints: () => points };
}

function pondForm(editing: Pond | null): Promise<Pond | null> {
  return new Promise((resolve) => {
    const nameInput = h('input', { type: 'text', value: editing?.name ?? '', placeholder: '如：东一号塘' }) as HTMLInputElement;
    const codeInput = h('input', { type: 'text', value: editing?.code ?? '', placeholder: '如 A1' }) as HTMLInputElement;
    const shapeSel = h('select', null,
      h('option', { value: 'rect', text: '矩形' }),
      h('option', { value: 'circle', text: '圆形' }),
      h('option', { value: 'polygon', text: '不规则多边形' }),
    ) as HTMLSelectElement;
    if (editing) shapeSel.value = editing.shape.kind;
    const widthInput = h('input', { type: 'number', value: String(editing?.shape.width ?? 90), min: '10', max: '500' }) as HTMLInputElement;
    const lengthInput = h('input', { type: 'number', value: String(editing?.shape.length ?? 60), min: '10', max: '500' }) as HTMLInputElement;
    const radiusInput = h('input', { type: 'number', value: String(editing?.shape.radius ?? 30), min: '5', max: '200' }) as HTMLInputElement;
    const depthInput = h('input', { type: 'number', value: String(editing?.depth ?? 1.7), min: '0.5', max: '6', step: '0.1' }) as HTMLInputElement;
    const bottomSel = h('select', null,
      h('option', { value: 'mud', text: '泥底（老塘，耗氧高）' }),
      h('option', { value: 'sand', text: '沙底' }),
      h('option', { value: 'concrete', text: '地膜/硬化底' }),
    ) as HTMLSelectElement;
    if (editing) bottomSel.value = editing.bottom;
    const noteInput = h('textarea', { rows: '2', placeholder: '塘口备注（可选）', text: editing?.note ?? '' }) as HTMLTextAreaElement;

    const rectFields = h('div', { class: 'form-row' },
      h('div', { class: 'field' }, h('label', { text: '宽（x，米）' }), widthInput),
      h('div', { class: 'field' }, h('label', { text: '长（y，米）' }), lengthInput),
    );
    const circleFields = h('div', { class: 'field' }, h('label', { text: '半径（米）' }), radiusInput);
    const polyHolder = h('div');
    let polyEditor: ReturnType<typeof polygonEditor> | null = null;

    const refreshShapeFields = (): void => {
      rectFields.style.display = shapeSel.value === 'rect' ? '' : 'none';
      circleFields.style.display = shapeSel.value === 'circle' ? '' : 'none';
      polyHolder.style.display = shapeSel.value === 'polygon' ? '' : 'none';
      if (shapeSel.value === 'polygon' && !polyEditor) {
        polyEditor = polygonEditor(editing?.shape.points ?? []);
        polyHolder.append(polyEditor.el);
      }
    };
    shapeSel.addEventListener('change', refreshShapeFields);
    refreshShapeFields();

    const areaPreview = h('div', { class: 'stat-sub', style: { marginTop: '4px' } });
    const updatePreview = (): void => {
      const shape = collectShape();
      if (!shape) { areaPreview.textContent = '请完善形状参数'; return; }
      const a = shapeArea(shape);
      areaPreview.textContent = `面积 ${a.toFixed(0)} m² ≈ ${(a / MU_TO_M2).toFixed(2)} 亩；按水深 ${depthInput.value}m 计水体 ≈ ${(a * Number(depthInput.value || 0)).toFixed(0)} m³`;
    };
    function collectShape(): PondShape | null {
      const k = shapeSel.value as ShapeKind;
      if (k === 'rect') {
        const w = Number(widthInput.value), l = Number(lengthInput.value);
        if (w <= 0 || l <= 0) return null;
        return { kind: 'rect', width: w, length: l };
      }
      if (k === 'circle') {
        const r = Number(radiusInput.value);
        if (r <= 0) return null;
        return { kind: 'circle', radius: r };
      }
      const pts = polyEditor?.getPoints() ?? [];
      if (pts.length < 3) return null;
      return { kind: 'polygon', points: pts };
    }
    [widthInput, lengthInput, radiusInput, depthInput].forEach((i) => i.addEventListener('input', updatePreview));
    updatePreview();

    const body = h('div', null,
      h('div', { class: 'form-row' },
        h('div', { class: 'field' }, h('label', { text: '塘口名称 *' }), nameInput),
        h('div', { class: 'field' }, h('label', { text: '塘号/编码 *' }), codeInput),
      ),
      h('div', { class: 'form-row' },
        h('div', { class: 'field' }, h('label', { text: '形状 *' }), shapeSel),
        h('div', { class: 'field' }, h('label', { text: '底质' }), bottomSel),
      ),
      rectFields, circleFields, polyHolder,
      h('div', { class: 'field' }, h('label', { text: '平均水深（米）' }), depthInput),
      areaPreview,
      h('div', { class: 'field', style: { marginTop: '10px' } }, h('label', { text: '备注' }), noteInput),
    );
    const footer = h('div', { class: 'modal-footer' },
      h('button', { class: 'btn btn-ghost', onClick: () => { m.close(); resolve(null); } }, '取消'),
      h('button', {
        class: 'btn btn-primary', onClick: async () => {
          const name = nameInput.value.trim(), code = codeInput.value.trim();
          const shape = collectShape();
          const depth = Number(depthInput.value);
          if (!name || !code) { toast('请填写名称和塘号', 'warn'); return; }
          if (!shape) { toast('形状参数不完整（多边形至少 3 个顶点）', 'warn'); return; }
          if (!(depth > 0)) { toast('水深需大于 0', 'warn'); return; }
          const area = shapeArea(shape);
          const pond: Pond = {
            id: editing?.id ?? `pond-${Date.now().toString(36)}`,
            name, code, shape, depth,
            bottom: bottomSel.value as BottomKind,
            area: Math.round(area * 10) / 10,
            volume: Math.round(area * depth),
            createdAt: editing?.createdAt ?? Date.now(),
            note: noteInput.value.trim() || undefined,
          };
          await store.upsertPond(pond);
          if (!editing && !store.feedingMap[pond.id]) {
            await store.saveFeeding({ pondId: pond.id, densityPerMu: 42000, avgWeightG: 10, feedKgPerDay: Math.round(pond.area / MU_TO_M2 * 22), mealsPerDay: 3, feedHours: [7, 13, 18.5] });
          }
          m.close(); resolve(pond);
          toast(editing ? '塘口已更新' : `已建塘：${name}（${(area / MU_TO_M2).toFixed(1)} 亩）`, 'success');
        },
      }, icon('check', 15), '保存塘口'),
    );
    const m = openModal(editing ? `编辑塘口 · ${editing.name}` : '新建塘口', body, { footer, wide: shapeSel.value === 'polygon' });
  });
}

export function mountPondsPage(container: HTMLElement): () => void {
  let alive = true;
  const render = (): void => {
    if (!alive) return;
    clear(container);
    const ponds = [...store.ponds].sort((a, b) => a.code.localeCompare(b.code));
    const totalMu = ponds.reduce((s, p) => s + p.area / MU_TO_M2, 0);
    const totalVol = ponds.reduce((s, p) => s + p.volume, 0);
    const totalAero = store.aerators.length;
    const activeWarn = store.warnings.filter((w) => !w.acknowledged).length;

    const head = h('div', { class: 'page-head' },
      h('div', null,
        h('h1', { class: 'page-title' }, '塘口管理'),
        h('p', { class: 'page-desc' }, '按形状、水深、底质建立养殖塘；五个示例测试塘已预置设备、投喂密度与历史预警。所有数据保存在本机 IndexedDB。'),
      ),
      h('div', { class: 'flex gap-8' },
        h('button', {
          class: 'btn btn-ghost', onClick: async () => {
            const ok = await confirmDialog('重置示例数据', '将清空当前全部塘口/设备/投喂/预警并恢复五个测试塘（P01 东一号为典型半夜缺氧事故塘）。确定继续？', '恢复五个测试塘', false);
            if (ok) { await store.seedAll(); toast('已恢复五个测试塘', 'success'); render(); }
          },
        }, icon('reset', 15), '重置示例'),
        h('button', { class: 'btn btn-primary', onClick: async () => { await pondForm(null); render(); } }, icon('add', 16), '新建塘口'),
      ),
    );

    const stats = h('div', { class: 'grid grid-4', style: { marginBottom: '16px' } },
      statCard('塘口数量', String(ponds.length), `总水面 ${totalMu.toFixed(1)} 亩`, '#5fd0ff'),
      statCard('总水体', totalVol.toLocaleString(), 'm³（面积×水深）', '#38bdf8'),
      statCard('增氧设备', String(totalAero), '水车 / 叶轮 / 微孔管', '#34d399'),
      statCard('未确认预警', String(activeWarn), `历史记录 ${store.warnings.length} 条`, activeWarn ? '#f87171' : '#9db8d2'),
    );

    const grid = h('div', { class: 'grid grid-3' });
    for (const p of ponds) {
      const mu = p.area / MU_TO_M2;
      const feeding = store.feedingMap[p.id];
      const aeros = store.aeratorsOf(p.id);
      const kw = aeros.reduce((s, a) => s + a.powerKw, 0);
      const latestWarn = store.warnings.find((w) => w.pondId === p.id);
      const warnBadge = latestWarn
        ? h('span', { class: `badge badge-${latestWarn.level === 'critical' ? 'critical' : 'warning'}` },
          icon('warn', 12), latestWarn.level === 'critical' ? `最近严重 ${latestWarn.minDo.toFixed(1)}` : `最近预警 ${latestWarn.minDo.toFixed(1)}`)
        : h('span', { class: 'badge badge-ok' }, icon('check', 12), '无预警记录');
      const card = h('div', { class: 'card pond-card' },
        h('div', { class: 'pond-card-head' },
          h('div', { class: 'pond-code', text: p.code }),
          h('div', { style: { minWidth: '0', flex: '1' } },
            h('div', { class: 'pond-name', text: p.name }),
            h('div', { class: 'pond-meta', text: `${shapeSummary(p.shape)} · 水深 ${p.depth}m · ${BOTTOM_LABEL[p.bottom]}` }),
          ),
        ),
        h('div', { class: 'pond-stats' },
          h('div', { class: 'pond-stat' }, h('div', { class: 'v', text: `${mu.toFixed(1)}亩` }), h('div', { class: 'k', text: '水面面积' })),
          h('div', { class: 'pond-stat' }, h('div', { class: 'v', text: feeding ? `${(feeding.densityPerMu / 10000).toFixed(1)}万` : '—' }), h('div', { class: 'k', text: '尾/亩' })),
          h('div', { class: 'pond-stat' }, h('div', { class: 'v', text: `${aeros.length}台/${kw.toFixed(1)}kW` }), h('div', { class: 'k', text: '增氧配置' })),
        ),
        h('div', { class: 'flex-between' }, warnBadge,
          h('span', { class: 'card-hint', text: p.note ? (p.note.length > 34 ? p.note.slice(0, 34) + '…' : p.note) : '' })),
        h('div', { class: 'pond-actions' },
          h('a', { class: 'btn btn-primary btn-sm', href: `#/sim/${p.id}` }, icon('sim', 13), '进入仿真'),
          h('a', { class: 'btn btn-sm', href: `#/equipment/${p.id}` }, icon('device', 13), '设备'),
          h('a', { class: 'btn btn-sm', href: `#/feeding/${p.id}` }, icon('feed', 13), '投喂'),
          h('button', { class: 'btn btn-sm btn-ghost', title: '编辑塘口', onClick: async () => { await pondForm(p); render(); } }, icon('edit', 14)),
          h('button', {
            class: 'btn btn-sm btn-ghost', title: '删除塘口', onClick: async () => {
              const ok = await confirmDialog('删除塘口', `确定删除「${p.name}」及其全部设备、投喂配置吗？历史预警记录会保留。`, '删除', true);
              if (ok) { await store.deletePond(p.id); toast('塘口已删除', 'success'); render(); }
            },
          }, icon('trash', 14)),
        ),
      );
      grid.append(card);
    }

    container.append(head, stats, grid);
  };
  const unsub = store.subscribe(render);
  render();
  return () => { alive = false; unsub(); };
}
