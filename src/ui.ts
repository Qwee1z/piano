import { isTablet, saveFile } from './android';

type Kid =Node | string | number | null | undefined | false | Kid[];
type Attrs = Record<string, unknown>;
/** Короткий конструктор элементов. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, at: Attrs = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(at)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') e.className = v as string;
    else if (k in e && k !== 'list' && k !== 'style') (e as unknown as Attrs)[k] = v;
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  const add = (x: Kid): void => { if (Array.isArray(x)) x.forEach(add); else if (x !== null && x !== undefined && x !== false) e.append(x instanceof Node ? x : String(x)); };
  kids.forEach(add);
  return e;
}
const P: Record<string, string> = {
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>',
  pause: '<path d="M8 5v14M16 5v14" stroke-width="3.4"/>',
  restart: '<path d="M4.5 12a7.5 7.5 0 1 0 2.4-5.5M4.5 4v4.2h4.2"/>',
  back: '<path d="M14.5 5.5 8 12l6.5 6.5"/>',
  upload: '<path d="M12 16V4.5M7 9l5-4.8L17 9M4.5 15.5v4h15v-4"/>',
  metro: '<path d="M8.5 4h7l3 16h-13zM12 15.5 18.5 6M6.4 15.5h11.2"/>',
  loop: '<path d="M4 11V9.5A3.5 3.5 0 0 1 7.5 6H19M16 3l3 3-3 3M20 13v1.5a3.5 3.5 0 0 1-3.5 3.5H5M8 21l-3-3 3-3"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2M5.6 18.4l2.2-2.2M16.2 7.8l2.2-2.2"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3"/>',
  cable: '<path d="M9 3v5M15 3v5M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0zM12 17v4.5"/>',
  save: '<path d="M12 4v11M7.5 11l4.5 4.3L16.5 11M4.5 19.5h15"/>',
  ear: '<path d="M7 9a5 5 0 0 1 10 0c0 4-3.5 4.500-3.500 8a3 3 0 0 1-5.500 1.600M10 9.500a2 2 0 0 1 4 0c0 1.500-2 1.700-2 3.500"/>',
  search: '<circle cx="11" cy="11" r="6.500"/><path d="m16 16 4.500 4.500"/>',
};
export function icon(n: string) {
  const s = document.createElement('span'); s.className = 'ic'; s.ariaHidden = 'true';
  s.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${P[n]}</svg>`;
  return s;
}
export function seg<T extends string>(label: string, opts: [T, string, string?][], val: T, on: (v: T) => void) {
  const root = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label });
  const set = (v: T) => { for (const b of root.children) { const s = (b as HTMLElement).dataset.v === v; b.setAttribute('aria-checked', String(s)); } };
  for (const [v, t, tip] of opts) root.append(h('button', { type: 'button', role: 'radio', 'data-v': v, title: tip ?? '', onclick: () => { set(v); on(v); } }, t));
  set(val);
  return Object.assign(root, { set });
}
export function toggle(label: string, val: boolean, on: (v: boolean) => void, hint?: string) {
  return h('label', { class: 'tog' }, h('input', { type: 'checkbox', checked: val, onchange: (e: Event) => on((e.target as HTMLInputElement).checked) }), h('span', { class: 'sw' }), h('span', {}, label, hint && h('small', {}, hint)));
}
export function select<T extends string>(label: string, opts: [T, string][], val: T, on: (v: T) => void) {
  const s = h('select', { 'aria-label': label, onchange: () => on(s.value as T) }, opts.map(([v, t]) => h('option', { value: v }, t)));
  s.value = val; return s;
}
export function dialog(title: string, body: Kid, actions: Kid = null, o: { wide?: boolean; onclose?: () => void; sticky?: boolean } = {}) {
  const d = h('dialog', { class: o.wide ? 'wide' : '' }, h('h2', {}, title), h('div', { class: 'body' }, body), actions && h('div', { class: 'acts' }, actions));
  d.addEventListener('close', () => { d.remove(); o.onclose?.(); });
  if (o.sticky) d.addEventListener('cancel', e => e.preventDefault());
  else d.addEventListener('click', e => { if (e.target === d) d.close(); });
  document.body.append(d); d.showModal(); return d;
}
let toastEl: HTMLElement | null = null;
export function toast(msg: string, act?: [string, () => void], ms = 5000) {
  toastEl?.remove();
  const t = h('div', { class: 'toast', role: 'status' }, h('span', {}, msg), act && h('button', { onclick: () => { act[1](); t.remove(); } }, act[0]));
  toastEl = t; document.body.append(t); setTimeout(() => t.remove(), ms);
}
export function popover(anchor: HTMLElement, body: Kid) {
  const p = h('div', { class: 'pop', popover: 'auto' }, body);
  p.addEventListener('toggle', e => { if ((e as ToggleEvent).newState === 'closed') p.remove(); });
  document.body.append(p); p.showPopover();
  const r = anchor.getBoundingClientRect(), b = p.getBoundingClientRect();
  p.style.left = Math.max(8, Math.min(innerWidth - b.width - 8, r.right - b.width)) + 'px';
  p.style.top = (r.bottom + b.height + 8 > innerHeight ? Math.max(8, r.top - b.height - 6) : r.bottom + 6) + 'px';
  return p;
}
export async function download(data: BlobPart | Blob, name: string, type = 'application/octet-stream') {
  const b = data instanceof Blob ? data : new Blob([data], { type }), clean = name.replace(/[\\/:*?"<>|]/g, ' ');
  if (isTablet) {
    const ok = await saveFile(b, clean);
    if (ok !== null) toast(ok ? `Сохранено: ${clean}` : 'Не удалось сохранить файл. Выберите другую папку.');
    return;
  }
  const u = URL.createObjectURL(b);
  h('a', { href: u, download: clean }).click(); setTimeout(() => URL.revokeObjectURL(u), 60000);
}
export interface View { el: HTMLElement; frame?(): void; /** Приложение свернули. */ hide?(): void; dispose?(): void; key?(e: KeyboardEvent): boolean | void }
