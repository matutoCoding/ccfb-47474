// 极简线性图标（内联 SVG，currentColor）
import { h } from './dom';

const PATHS: Record<string, string> = {
  pond: '<path d="M3 12c2.5-2 5-2 7.5 0s5 2 7.5 0"/><path d="M3 17c2.5-2 5-2 7.5 0s5 2 7.5 0"/><path d="M3 7c2.5-2 5-2 7.5 0s5 2 7.5 0"/>',
  device: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9L17 7M7 17l-2.1 2.1"/>',
  feed: '<path d="M6 3h12l-1.5 7a4.5 4.5 0 0 1-9 0L6 3z"/><path d="M12 14v7M9 21h6"/>',
  sim: '<path d="M3 12h3l2.5-7 4 14L15 12h6"/>',
  warn: '<path d="M12 3 2.5 20h19L12 3z"/><path d="M12 10v4M12 17.5v.5"/>',
  cost: '<path d="M13 2 4 14h6l-1 8 9-12h-6l1-8z"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M14 6l4 4"/>',
  play: '<path d="M7 4l13 8-13 8V4z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  reset: '<path d="M3 12a9 9 0 1 0 3-6.7M3 4v5h5"/>',
  download: '<path d="M12 3v12m0 0 4-4m-4 4-4-4M4 21h16"/>',
  map: '<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2z"/><path d="M9 4v14M15 6v14"/>',
  layers: '<path d="M12 3 2 8l10 5 10-5-10-5z"/><path d="M2 13l10 5 10-5"/>',
  bubble: '<circle cx="9" cy="15" r="5"/><circle cx="17" cy="8" r="3"/><circle cx="18" cy="16" r="1.6"/>',
  fish: '<path d="M3 12c3-5 9-6 13-3l5-3v12l-5-3c-4 3-10 2-13-3z"/><circle cx="15" cy="11" r="1"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M19 5l-1.5 1.5M6.5 17.5 5 19"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"/>',
  export: '<path d="M12 3v12m0 0 4-4m-4 4-4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  check: '<path d="M5 12l5 5L20 7"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  move: '<path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>',
};

export function icon(name: keyof typeof PATHS | string, size = 16): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.innerHTML = PATHS[name] ?? '';
  return svg;
}

export function iconBtn(name: string, label: string, onClick: () => void, cls = 'btn btn-icon btn-ghost'): HTMLButtonElement {
  const b = h('button', { class: cls, title: label, 'aria-label': label, onClick }, icon(name, 16));
  return b;
}
