// 页面 2：增氧设备 —— 塘口平面图上摆放/拖拽 水车/叶轮/微孔管，属性编辑与开关
import { store } from '../data/db';
import { h, clear, toast, confirmDialog } from '../ui/dom';
import { icon } from '../ui/icons';
import { Aerator, AeratorKind, Pond } from '../core/types';
import { pointInShape, shapeBBox } from '../core/geometry';
import { AERATOR_SPECS } from '../core/model';

type Tool = 'select' | AeratorKind;

const KIND_META: Record<AeratorKind, { label: string; ico: string; color: string; defaultPower: number; defaultSpec: number; specLabel: string }> = {
  paddle: { label: '水车式', ico: '⚙', color: '#e0533d', defaultPower: 1.5, defaultSpec: 2, specLabel: '叶轮组数（2/4）' },
  impeller: { label: '叶轮式', ico: '✺', color: '#f0b93e', defaultPower: 1.5, defaultSpec: 70, specLabel: '叶轮直径（cm）' },
  microtube: { label: '微孔管', ico: '⋮', color: '#38bdf8', defaultPower: 0.75, defaultSpec: 26, specLabel: '管段长度（m）' },
};

export function mountEquipmentPage(container: HTMLElement, params: string[]): () => void {
  let alive = true;
  const pondId = params[0] || store.ponds.find((p) => p.id === 'pond-01')?.id || store.ponds[0]?.id;
  const pondFound = store.ponds.find((p) => p.id === pondId);
  if (!pondFound) {
    container.append(h('div', { class: 'card empty' }, h('span', { class: 'big', text: '🗺' }), '暂无塘口，请先在「塘口」页新建。'));
    return () => {};
  }
  const pond: Pond = pondFound;

  let selectedId: string | null = null;
  let tool: Tool = 'select';
  let cleanupEditor: (() => void) | null = null;

  // ---- 顶部：塘口切换 + 说明 ----
  const pondSelect = h('select', { style: { maxWidth: '320px' } },
    ...store.ponds.map((p) => h('option', { value: p.id, selected: p.id === pond.id ? 'selected' : undefined, text: `${p.code} ${p.name}（${(p.area / 666.67).toFixed(1)}亩）` })),
  ) as HTMLSelectElement;
  pondSelect.addEventListener('change', () => { location.hash = `#/equipment/${pondSelect.value}`; });

  const head = h('div', { class: 'page-head' },
    h('div', null,
      h('h1', { class: 'page-title' }, '增氧设备布设'),
      h('p', { class: 'page-desc' }, '在塘口平面图上选择设备类型后点击水面放置；拖动可调整位置，右侧编辑功率/规格/朝向。设备位置直接决定仿真中的水流场与溶氧空间分布。'),
    ),
    h('div', { class: 'flex gap-8' }, pondSelect,
      h('a', { class: 'btn btn-primary', href: `#/sim/${pond.id}` }, icon('sim', 15), '去仿真'),
    ),
  );

  // ---- 工具栏 ----
  const toolBtns: Record<string, HTMLButtonElement> = {};
  const toolBar = h('div', { class: 'map-toolbar' });
  const selectToolBtn = h('button', {
    class: 'tool-btn active', onClick: () => { tool = 'select'; syncToolBtns(); editor.setTool('select'); },
  }, icon('move', 15), '选择/拖动');
  toolBtns['select'] = selectToolBtn;
  toolBar.append(selectToolBtn);
  for (const kind of ['paddle', 'impeller', 'microtube'] as AeratorKind[]) {
    const meta = KIND_META[kind];
    const b = h('button', {
      class: 'tool-btn', onClick: () => { tool = kind; syncToolBtns(); editor.setTool(kind); toast(`已选择${meta.label}：点击塘面放置`, 'info', 1800); },
    }, h('span', { style: { color: meta.color, fontSize: '17px', lineHeight: 1 }, text: meta.ico }), meta.label);
    toolBtns[kind] = b;
    toolBar.append(b);
  }
  const hint = h('span', { class: 'card-hint', text: '提示：微孔管沿朝向铺设为管段；水车朝向=推水方向（箭头）。' });
  toolBar.append(hint);

  function syncToolBtns(): void {
    for (const [k, b] of Object.entries(toolBtns)) b.classList.toggle('active', k === tool);
  }

  // ---- 地图画布 ----
  const mapCanvas = h('canvas', { class: 'map-canvas' }) as HTMLCanvasElement;
  const editor = createMapEditor(mapCanvas, pond, () => store.aeratorsOf(pond.id), {
    getTool: () => tool,
    getSelected: () => selectedId,
    onSelect: (id) => { selectedId = id; refreshPanel(); editor.redraw(); },
    onPlace: (a) => { void store.upsertAerator(a); selectedId = a.id; refreshPanel(); },
    onDragEnd: (a) => { void store.upsertAerator(a); },
    onDragMove: () => { /* 编辑器内已直接改坐标并重绘 */ },
  });
  cleanupEditor = editor.attach();

  const mapCard = h('div', { class: 'card map-editor-wrap', style: { padding: '14px' } }, toolBar, mapCanvas);

  // ---- 右侧：设备列表 + 属性 ----
  const listBox = h('div');
  const propBox = h('div');
  const summaryBox = h('div');

  const side = h('div', { class: 'side-panel' },
    h('div', { class: 'card' }, h('div', { class: 'card-title' }, icon('device', 16), '设备清单'), listBox),
    h('div', { class: 'card' }, h('div', { class: 'card-title' }, icon('edit', 16), '属性编辑'), propBox),
    h('div', { class: 'card' }, h('div', { class: 'card-title' }, icon('chart', 16), '配置概览'), summaryBox),
  );

  const layout = h('div', { class: 'sim-layout' }, mapCard, side);
  container.append(head, layout);

  function refreshList(): void {
    clear(listBox);
    const aeros = store.aeratorsOf(pond.id);
    if (aeros.length === 0) {
      listBox.append(h('div', { class: 'empty', style: { padding: '20px' } }, '还没有设备，用上方工具放置第一台。'));
      return;
    }
    for (const a of aeros) {
      const meta = KIND_META[a.kind];
      const row = h('div', {
        class: 'device-row', style: selectedId === a.id ? { outline: '2px solid var(--accent)' } : undefined,
      },
        h('div', { class: 'd-icon', style: { color: meta.color, background: meta.color + '22' }, text: meta.ico }),
        h('div', { class: 'd-info' },
          h('div', { class: 'd-name', text: a.name }),
          h('div', { class: 'd-meta', text: `${meta.label} · ${a.powerKw}kW · ${meta.specLabel.replace('（', '').replace('）', '')} ${a.spec}` }),
        ),
        (() => {
          const sw = h('label', { class: 'switch', title: a.enabled ? '点击停机' : '点击开机' },
            h('input', { type: 'checkbox', checked: a.enabled ? 'checked' : undefined, onChange: (e: Event) => {
              a.enabled = (e.target as HTMLInputElement).checked;
              void store.upsertAerator(a);
              refreshPanel();
            } }),
            h('span', { class: 'track' }),
          );
          return sw;
        })(),
        h('button', {
          class: 'btn btn-icon btn-ghost btn-sm', title: '定位', onClick: () => { selectedId = a.id; refreshPanel(); editor.redraw(); mapCanvas.scrollIntoView({ behavior: 'smooth', block: 'center' }); },
        }, icon('map', 15)),
      );
      row.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('.switch,button,input')) return;
        selectedId = a.id; refreshPanel(); editor.redraw();
      });
      listBox.append(row);
    }
  }

  function refreshProps(): void {
    clear(propBox);
    const a = store.aeratorsOf(pond.id).find((x) => x.id === selectedId);
    if (!a) {
      propBox.append(h('div', { class: 'card-hint', style: { padding: '6px 2px' } }, '在地图或清单中选择一台设备进行编辑。'));
      return;
    }
    const meta = KIND_META[a.kind];
    const nameI = h('input', { type: 'text', value: a.name }) as HTMLInputElement;
    const powerI = h('input', { type: 'number', value: String(a.powerKw), min: '0.2', max: '6', step: '0.1' }) as HTMLInputElement;
    const specI = h('input', { type: 'number', value: String(a.spec), min: '1', max: '200', step: '1' }) as HTMLInputElement;
    const angleI = h('input', { type: 'range', min: '0', max: '360', value: String(Math.round((a.angle * 180) / Math.PI)) }) as HTMLInputElement;
    const angleVal = h('span', { class: 'mono', style: { minWidth: '44px', textAlign: 'right' }, text: `${Math.round((a.angle * 180) / Math.PI)}°` });
    const enabledC = h('input', { type: 'checkbox', checked: a.enabled ? 'checked' : undefined }) as HTMLInputElement;

    const persist = (): void => { void store.upsertAerator(a); };
    nameI.addEventListener('change', () => { a.name = nameI.value.trim() || a.name; persist(); refreshList(); });
    powerI.addEventListener('change', () => { a.powerKw = Math.max(0.2, Number(powerI.value) || a.powerKw); persist(); refreshList(); refreshSummary(); });
    specI.addEventListener('change', () => { a.spec = Math.max(1, Number(specI.value) || a.spec); persist(); refreshList(); refreshSummary(); });
    angleI.addEventListener('input', () => {
      a.angle = (Number(angleI.value) * Math.PI) / 180;
      angleVal.textContent = `${angleI.value}°`;
      editor.redraw();
    });
    angleI.addEventListener('change', persist);
    enabledC.addEventListener('change', () => { a.enabled = enabledC.checked; persist(); refreshList(); });

    propBox.append(
      h('div', { class: 'field' }, h('label', { text: '设备名称' }), nameI),
      h('div', { class: 'form-row' },
        h('div', { class: 'field' }, h('label', { text: '额定功率 kW' }), powerI),
        h('div', { class: 'field' }, h('label', { text: meta.specLabel }), specI),
      ),
      h('div', { class: 'field' },
        h('label', { text: a.kind === 'microtube' ? '管段朝向' : '推水/叶轮朝向' }),
        h('div', { class: 'flex' }, angleI, angleVal),
      ),
      h('label', { class: 'check-row', style: { marginBottom: '12px' } }, enabledC, '设备启用（参与仿真）'),
      h('div', { class: 'flex gap-8' },
        h('button', {
          class: 'btn btn-danger btn-sm', onClick: async () => {
            const ok = await confirmDialog('删除设备', `删除「${a.name}」？`, '删除', true);
            if (ok) { await store.deleteAerator(a.id); selectedId = null; refreshPanel(); toast('设备已删除', 'success'); }
          },
        }, icon('trash', 14), '删除设备'),
        h('a', { class: 'btn btn-primary btn-sm', href: `#/sim/${pond.id}` }, icon('sim', 14), '在仿真中查看'),
      ),
    );
  }

  function refreshSummary(): void {
    clear(summaryBox);
    const aeros = store.aeratorsOf(pond.id);
    const kw = aeros.reduce((s, a) => s + a.powerKw, 0);
    const onKw = aeros.filter((a) => a.enabled).reduce((s, a) => s + a.powerKw, 0);
    let sotr = 0;
    for (const a of aeros) {
      const s0 = AERATOR_SPECS[a.kind];
      let scale = a.powerKw / s0.power;
      if (a.kind === 'paddle') scale *= a.spec / 2;
      else if (a.kind === 'impeller') scale *= a.spec / 70;
      else scale *= a.spec / 24;
      sotr += s0.sotr * scale;
    }
    const mu = pond.area / 666.67;
    summaryBox.append(
      h('div', { class: 'kv-list' },
        h('span', { class: 'k', text: '设备总数' }), h('span', { class: 'v', text: `${aeros.length} 台/组` }),
        h('span', { class: 'k', text: '总装机功率' }), h('span', { class: 'v', text: `${kw.toFixed(2)} kW（${(kw / mu).toFixed(2)} kW/亩）` }),
        h('span', { class: 'k', text: '当前启用功率' }), h('span', { class: 'v', style: { color: 'var(--good)' }, text: `${onKw.toFixed(2)} kW` }),
        h('span', { class: 'k', text: '估算清水增氧能力' }), h('span', { class: 'v', style: { color: 'var(--accent)' }, text: `≈ ${sotr.toFixed(1)} kg O₂/h` }),
      ),
      h('p', { class: 'card-hint', style: { marginTop: '10px' }, text: '实际增氧受水温、亏氧程度与混合覆盖影响；布局死角请在「溶氧仿真」页用底层 DO 图核查。' }),
    );
  }
  function refreshPanel(): void { refreshList(); refreshProps(); refreshSummary(); }

  const unsub = store.subscribe(() => { if (alive) { editor.redraw(); refreshList(); refreshSummary(); } });
  refreshPanel();

  return () => { alive = false; unsub(); cleanupEditor?.(); };
}

// ================= 地图编辑器 =================
interface EditorCallbacks {
  getTool: () => Tool;
  getSelected: () => string | null;
  onSelect: (id: string | null) => void;
  onPlace: (a: Aerator) => void;
  onDragEnd: (a: Aerator) => void;
  onDragMove: () => void;
}

function createMapEditor(
  canvas: HTMLCanvasElement,
  pond: Pond,
  getAeros: () => Aerator[],
  cb: EditorCallbacks,
): { attach: () => () => void; redraw: () => void; setTool: (t: Tool) => void } {
  const ctx = canvas.getContext('2d')!;
  let dpr = 1, cw = 0, ch = 0, scale = 1, ox = 0, oy = 0;
  let tool: Tool = cb.getTool();
  let dragId: string | null = null;
  let dragMoved = false;
  let ro: ResizeObserver | null = null;

  const b = shapeBBox(pond.shape);
  const pad = 34;
  const resize = (): void => {
    cw = canvas.clientWidth || 700; ch = canvas.clientHeight || 520;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(cw * dpr); canvas.height = Math.floor(ch * dpr);
    scale = Math.min((cw - pad * 2) / b.w, (ch - pad * 2) / b.h);
    ox = cw / 2; oy = ch / 2;
    redraw();
  };
  const w2p = (x: number, y: number): [number, number] => [ox + x * scale, oy + y * scale];
  const p2w = (px: number, py: number): { x: number; y: number } => ({ x: (px - ox) / scale, y: (py - oy) / scale });
  const eventPos = (e: PointerEvent | MouseEvent): [number, number] => {
    const r = canvas.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * cw, ((e.clientY - r.top) / r.height) * ch];
  };

  function redraw(): void {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    // 形状水面
    const pts = pond.shape.kind === 'polygon' ? pond.shape.points! :
      pond.shape.kind === 'circle' ? Array.from({ length: 72 }, (_, i) => { const a = (i / 72) * Math.PI * 2; const r = pond.shape.radius!; return { x: Math.cos(a) * r, y: Math.sin(a) * r }; }) :
      [
        { x: -(pond.shape.width ?? 0) / 2, y: -(pond.shape.length ?? 0) / 2 },
        { x: (pond.shape.width ?? 0) / 2, y: -(pond.shape.length ?? 0) / 2 },
        { x: (pond.shape.width ?? 0) / 2, y: (pond.shape.length ?? 0) / 2 },
        { x: -(pond.shape.width ?? 0) / 2, y: (pond.shape.length ?? 0) / 2 },
      ];
    ctx.beginPath();
    pts.forEach((p, i) => { const [x, y] = w2p(p.x, p.y); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, oy - b.h * scale / 2, 0, oy + b.h * scale / 2);
    grad.addColorStop(0, 'rgba(16,64,96,0.55)'); grad.addColorStop(1, 'rgba(8,32,52,0.75)');
    ctx.fillStyle = grad; ctx.fill();
    ctx.strokeStyle = '#7dd3fc'; ctx.lineWidth = 2; ctx.stroke();

    // 米制参考网格标注
    ctx.fillStyle = 'rgba(157,184,210,0.7)'; ctx.font = '10px system-ui'; ctx.textAlign = 'left';
    ctx.fillText(`${b.w.toFixed(0)}m × ${b.h.toFixed(0)}m`, 10, 16);

    // 设备
    const aeros = getAeros();
    for (const a of aeros) drawAero(a, cb.getSelected() === a.id);
    // 放置预览
    if (tool !== 'select' && hoverWorld) {
      const inside = pointInShape(hoverWorld.x, hoverWorld.y, pond.shape);
      const [hx, hy] = w2p(hoverWorld.x, hoverWorld.y);
      ctx.globalAlpha = 0.5;
      drawAeroShape(tool, hx, hy, 0, KIND_META[tool].defaultSpec * scale, true);
      ctx.globalAlpha = 1;
      if (!inside) { ctx.strokeStyle = '#ef4444'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(hx, hy, 12, 0, Math.PI * 2); ctx.stroke(); }
    }
  }

  let hoverWorld: { x: number; y: number } | null = null;

  function drawAero(a: Aerator, selected: boolean): void {
    const w = b.minX + a.nx * b.w, wy = b.minY + a.ny * b.h;
    const [px, py] = w2p(w, wy);
    if (selected) {
      ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 2; ctx.setLineDash([5, 4]);
      ctx.beginPath(); ctx.arc(px, py, 22, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.save();
    ctx.globalAlpha = a.enabled ? 1 : 0.4;
    drawAeroShape(a.kind, px, py, a.angle, (a.spec ?? 1) * scale, false, a);
    ctx.restore();
    ctx.fillStyle = '#e8f4ff'; ctx.font = '11px system-ui'; ctx.textAlign = 'center';
    ctx.fillText(a.name, px, py + 30);
  }

  function drawAeroShape(kind: AeratorKind, px: number, py: number, angle: number, specPx: number, ghost: boolean, a?: Aerator): void {
    const meta = KIND_META[kind];
    const s = Math.max(8, scale * 1.7);
    ctx.save(); ctx.translate(px, py);
    if (kind === 'microtube') {
      const half = Math.max(10, specPx / 2);
      const dx = Math.cos(angle) * half, dy = Math.sin(angle) * half;
      ctx.strokeStyle = ghost ? '#7dd3fc' : '#22303c'; ctx.lineWidth = Math.max(4, scale * 0.55);
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(-dx, -dy); ctx.lineTo(dx, dy); ctx.stroke();
      ctx.strokeStyle = meta.color; ctx.lineWidth = 1.6; ctx.setLineDash([5, 4]);
      ctx.beginPath(); ctx.moveTo(-dx, -dy); ctx.lineTo(dx, dy); ctx.stroke(); ctx.setLineDash([]);
    } else if (kind === 'paddle') {
      ctx.rotate(angle);
      ctx.fillStyle = meta.color;
      roundRectPath(-s * 1.6, -s * 1.0, s * 3.2, s * 0.6, 3); ctx.fill();
      roundRectPath(-s * 1.6, s * 0.4, s * 3.2, s * 0.6, 3); ctx.fill();
      ctx.strokeStyle = '#d7dce3'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(0, 0, s * 0.8, 0, Math.PI * 2); ctx.stroke();
      const rot = a?.enabled ? performance.now() / 1000 * 7 : 0;
      for (let i = 0; i < 6; i++) { const th = rot + (i / 6) * Math.PI * 2; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(th) * s * 0.8, Math.sin(th) * s * 0.8); ctx.stroke(); }
      ctx.fillStyle = '#26323e'; ctx.beginPath(); ctx.arc(0, 0, s * 0.24, 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.fillStyle = meta.color; ctx.beginPath(); ctx.arc(0, 0, s * 0.9, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#26323e'; ctx.lineWidth = 2;
      const rot = a?.enabled ? performance.now() / 1000 * 9 : 0;
      for (let i = 0; i < 6; i++) { const th = rot + (i / 6) * Math.PI * 2; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(Math.cos(th) * s * 0.72, Math.sin(th) * s * 0.72); ctx.stroke(); }
      ctx.fillStyle = '#2f4858'; ctx.beginPath(); ctx.arc(0, 0, s * 0.32, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  function roundRectPath(x: number, y: number, w: number, h: number, r: number): void {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }

  function hitTest(wx: number, wy: number): Aerator | null {
    const aeros = getAeros();
    for (let i = aeros.length - 1; i >= 0; i--) {
      const a = aeros[i];
      const ax = b.minX + a.nx * b.w, ay = b.minY + a.ny * b.h;
      if (a.kind === 'microtube') {
        const half = a.spec / 2;
        const t = Math.max(-1, Math.min(1, ((wx - ax) * Math.cos(a.angle) + (wy - ay) * Math.sin(a.angle)) / Math.max(half, 1e-3)));
        const px = ax + Math.cos(a.angle) * t * half, py = ay + Math.sin(a.angle) * t * half;
        if (Math.hypot(wx - px, wy - py) < Math.max(1.6, 14 / scale)) return a;
      } else if (Math.hypot(wx - ax, wy - ay) < Math.max(2.2, 20 / scale)) return a;
    }
    return null;
  }

  const onDown = (e: PointerEvent): void => {
    const [px, py] = eventPos(e);
    const wpt = p2w(px, py);
    const hit = hitTest(wpt.x, wpt.y);
    if (hit) {
      dragId = hit.id; dragMoved = false;
      cb.onSelect(hit.id);
      canvas.setPointerCapture?.(e.pointerId);
      return;
    }
    if (tool !== 'select') {
      if (!pointInShape(wpt.x, wpt.y, pond.shape)) { toast('请放置在塘口形状范围内', 'warn'); return; }
      const meta = KIND_META[tool];
      const count = getAeros().filter((x) => x.kind === tool).length + 1;
      const a: Aerator = {
        id: `aero-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4).toString(36)}`,
        pondId: pond.id, kind: tool,
        name: `${meta.label}${count}号`,
        nx: (wpt.x - b.minX) / b.w, ny: (wpt.y - b.minY) / b.h,
        angle: tool === 'microtube' ? 0 : 0,
        powerKw: meta.defaultPower, spec: meta.defaultSpec, enabled: true,
        createdAt: Date.now(),
      };
      cb.onPlace(a);
      return;
    }
    cb.onSelect(null);
  };
  const onMove = (e: PointerEvent): void => {
    const [px, py] = eventPos(e);
    const wpt = p2w(px, py);
    hoverWorld = wpt;
    if (dragId) {
      const a = getAeros().find((x) => x.id === dragId);
      if (a) {
        if (pointInShape(wpt.x, wpt.y, pond.shape)) {
          const nx = (wpt.x - b.minX) / b.w, ny = (wpt.y - b.minY) / b.h;
          if (Math.abs(nx - a.nx) > 0.001 || Math.abs(ny - a.ny) > 0.001) dragMoved = true;
          a.nx = Math.max(0, Math.min(1, nx)); a.ny = Math.max(0, Math.min(1, ny));
          cb.onDragMove(); redraw();
        }
        return;
      }
    }
    redraw();
  };
  const onUp = (): void => {
    if (dragId) {
      const a = getAeros().find((x) => x.id === dragId);
      if (a && dragMoved) cb.onDragEnd(a);
      dragId = null;
    }
  };

  function attach(): () => void {
    ro = new ResizeObserver(() => resize());
    ro.observe(canvas);
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    resize();
    // 转子动画重绘
    let raf = 0;
    const loop = (): void => { redraw(); raf = requestAnimationFrame(loop); };
    raf = requestAnimationFrame(loop);
    return () => { ro?.disconnect(); cancelAnimationFrame(raf); canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
  }
  return { attach, redraw, setTool: (t) => { tool = t; } };
}
