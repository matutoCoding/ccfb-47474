// 应用入口：顶栏导航 + 哈希路由 + 页面挂载/清理 + WebGPU 状态徽标
import './styles.css';
import { store } from './data/db';
import { h } from './ui/dom';
import { icon } from './ui/icons';
import { mountPondsPage } from './pages/ponds';
import { mountEquipmentPage } from './pages/equipment';
import { mountFeedingPage } from './pages/feeding';
import { mountSimPage } from './pages/sim';
import { mountWarningsPage } from './pages/warnings';
import { mountCostPage } from './pages/cost';

type Cleaner = () => void;
interface Route {
  match: (hash: string) => { page: string; params: string[] } | null;
  mount: (el: HTMLElement, params: string[]) => Cleaner;
  nav: string; // 导航高亮前缀
  label: string;
  icon: string;
}

const routes: Route[] = [
  { match: (h2) => (/^#\/ponds\/?$/.test(h2) ? { page: 'ponds', params: [] } : null), mount: mountPondsPage, nav: '#/ponds', label: '塘口', icon: 'pond' },
  { match: (h2) => { const m = h2.match(/^#\/equipment(?:\/([\w-]+))?\/?$/); return m ? { page: 'equipment', params: [m[1] ?? ''] } : null; }, mount: mountEquipmentPage, nav: '#/equipment', label: '增氧设备', icon: 'device' },
  { match: (h2) => { const m = h2.match(/^#\/feeding(?:\/([\w-]+))?\/?$/); return m ? { page: 'feeding', params: [m[1] ?? ''] } : null; }, mount: mountFeedingPage, nav: '#/feeding', label: '投喂密度', icon: 'feed' },
  { match: (h2) => { const m = h2.match(/^#\/sim(?:\/([\w-]+))?\/?$/); return m ? { page: 'sim', params: [m[1] ?? ''] } : null; }, mount: mountSimPage, nav: '#/sim', label: '溶氧仿真', icon: 'sim' },
  { match: (h2) => (/^#\/warnings\/?$/.test(h2) ? { page: 'warnings', params: [] } : null), mount: mountWarningsPage, nav: '#/warnings', label: '夜间预警', icon: 'warn' },
  { match: (h2) => (/^#\/cost\/?$/.test(h2) ? { page: 'cost', params: [] } : null), mount: mountCostPage, nav: '#/cost', label: '电费策略', icon: 'cost' },
];

function buildShell(gpuBadge: HTMLElement): { pageEl: HTMLElement; navEl: HTMLElement } {
  const brand = h('div', { class: 'brand' },
    h('div', { class: 'brand-logo' }, icon('bubble', 20)),
    h('div', null,
      h('div', { class: 'brand-title', text: '虾塘溶氧仿真系统' }),
      h('div', { class: 'brand-sub', text: 'SHRIMP POND · DO & AERATION SIM' }),
    ),
  );
  const navEl = h('nav', { class: 'nav' });
  for (const r of routes) {
    const a = h('a', { href: r.nav, 'data-nav': r.nav }, icon(r.icon, 15), r.label);
    navEl.append(a);
  }
  const topbar = h('header', { class: 'topbar' }, brand, navEl,
    h('div', { class: 'topbar-right' }, gpuBadge),
  );
  const pageEl = h('main', { class: 'page', id: 'page' });
  const footer = h('div', { class: 'footer-note' },
    '本系统为养殖决策辅助仿真：溶氧场为机理模型近似（网格输运 + 氧收支），参数已按南美白对虾高密度精养塘标定；',
    h('br'),
    '实际生产请以在线溶氧仪/巡塘为准 · 塘口数据仅保存在本机浏览器 IndexedDB',
  );
  const app = document.getElementById('app')!;
  app.append(topbar, pageEl, footer);
  return { pageEl, navEl };
}

async function probeWebGPU(badge: HTMLElement): Promise<void> {
  try {
    if (!navigator.gpu) throw new Error('no gpu');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('no adapter');
    badge.className = 'gpu-badge ok';
    badge.innerHTML = '<span class="dot"></span>WebGPU 就绪 · 20万气泡';
  } catch {
    badge.className = 'gpu-badge fallback';
    badge.innerHTML = '<span class="dot"></span>WebGPU 不可用 · Canvas2D 模式';
  }
}

async function main(): Promise<void> {
  await store.ready;
  if (!location.hash) location.hash = '#/ponds';
  const gpuBadge = h('span', { class: 'gpu-badge' }, h('span', { class: 'dot' }), '检测渲染后端…');
  const { pageEl, navEl } = buildShell(gpuBadge);
  void probeWebGPU(gpuBadge);

  let cleaner: Cleaner | null = null;
  const renderRoute = (): void => {
    if (cleaner) { try { cleaner(); } catch (e) { console.error(e); } cleaner = null; }
    const hash = location.hash || '#/ponds';
    let matched: Route | null = null; let info: { page: string; params: string[] } | null = null;
    for (const r of routes) { const m = r.match(hash); if (m) { matched = r; info = m; break; } }
    if (!matched || !info) { location.hash = '#/ponds'; return; }
    for (const a of navEl.querySelectorAll('a')) {
      a.classList.toggle('active', (a as HTMLElement).dataset.nav === matched!.nav);
    }
    pageEl.replaceChildren();
    try {
      cleaner = matched.mount(pageEl, info.params);
    } catch (e) {
      console.error('page mount failed', e);
      pageEl.append(h('div', { class: 'card' }, h('h3', { text: '页面加载失败' }), h('p', { class: 'muted', text: String(e) })));
    }
    window.scrollTo(0, 0);
  };
  window.addEventListener('hashchange', renderRoute);
  renderRoute();
}

void main();
