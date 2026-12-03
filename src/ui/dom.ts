// 极简 DOM 构建辅助 + Toast / Modal
export type Child = Node | string | number | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> | null = null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class' || k === 'className') el.className = String(v);
      else if (k === 'style' && typeof v === 'object') {
        Object.assign((el as HTMLElement).style, v as Record<string, string>);
      } else if (k === 'dataset' && typeof v === 'object') {
        Object.assign(el.dataset, v);
      } else if (k === 'html') {
        el.innerHTML = String(v);
      } else if (k.startsWith('on') && typeof v === 'function') {
        el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      } else if (k === 'value') {
        (el as HTMLInputElement).value = String(v);
      } else if (k === 'checked') {
        (el as HTMLInputElement).checked = Boolean(v);
      } else if (k === 'disabled') {
        (el as HTMLButtonElement).disabled = Boolean(v);
      } else if (k === 'text') {
        el.textContent = String(v);
      } else {
        el.setAttribute(k, String(v));
      }
    }
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function clear(el: HTMLElement): void {
  el.replaceChildren();
}

export function fmtTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => n.toString().padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fmtClockHour(h: number): string {
  const hh = Math.floor(((h % 24) + 24) % 24);
  const mm = Math.floor((h - Math.floor(h)) * 60);
  return `${hh.toString().padStart(2, '0')}:${mm.toString().padStart(2, '0')}`;
}

// ---------- Toast ----------
let toastRoot: HTMLDivElement | null = null;
function ensureToastRoot(): HTMLDivElement {
  if (!toastRoot) {
    toastRoot = h('div', { class: 'toast-root' });
    document.body.append(toastRoot);
  }
  return toastRoot;
}

export function toast(message: string, kind: 'info' | 'success' | 'error' | 'warn' = 'info', ms = 3200): void {
  const root = ensureToastRoot();
  const t = h('div', { class: `toast toast-${kind}` }, message);
  root.append(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 300);
  }, ms);
}

// ---------- Modal ----------
export interface ModalHandle { close: () => void; body: HTMLElement; }

export function openModal(title: string, content: Child | HTMLElement, opts: { wide?: boolean; footer?: HTMLElement | null } = {}): ModalHandle {
  const root = h('div', { class: 'modal-mask' });
  const card = h('div', { class: `modal-card${opts.wide ? ' wide' : ''}` });
  const head = h('div', { class: 'modal-head' }, h('h3', { text: title }));
  const closeBtn = h('button', { class: 'modal-close', onClick: () => handle.close(), 'aria-label': '关闭' }, '×');
  head.append(closeBtn);
  const body = h('div', { class: 'modal-body' });
  if (content instanceof Node) body.append(content);
  else if (content) body.append(document.createTextNode(String(content)));
  card.append(head, body);
  if (opts.footer) card.append(opts.footer);
  root.append(card);
  document.body.append(root);
  const handle: ModalHandle = {
    body,
    close: () => { root.classList.add('closing'); setTimeout(() => root.remove(), 180); },
  };
  root.addEventListener('click', (e) => { if (e.target === root) handle.close(); });
  return handle;
}

export function confirmDialog(title: string, message: string, confirmText = '确认删除', danger = true): Promise<boolean> {
  return new Promise((resolve) => {
    const footer = h('div', { class: 'modal-footer' });
    const cancel = h('button', { class: 'btn btn-ghost', onClick: () => { m.close(); resolve(false); } }, '取消');
    const ok = h('button', {
      class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`,
      onClick: () => { m.close(); resolve(true); },
    }, confirmText);
    footer.append(cancel, ok);
    const m = openModal(title, h('p', { class: 'confirm-msg', text: message }), { footer });
  });
}

/** 下载文本文件（CSV/JSON 导出） */
export function downloadText(filename: string, content: string, mime = 'text/plain'): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** CSV 转义 */
export function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
