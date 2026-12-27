import type { Engine } from './engine';
import type { PNote } from './types';
import { settings } from './db';
import { midi } from './midiio';
import { isBlack, noteName, qAt, tAt, barAt } from './music';

export const COL = { right: '#f2b14c', rightDark: '#c98a2b', left: '#74b4ff', leftDark: '#4a87d1', hit: '#3ddc84', hitDark: '#23a862', bad: '#ff5148', ivory: '#f3ede0', felt: '#7d1b2c', bg: '#101114' };
export interface FreeNote { p: number; t0: number; t1: number | null; v: number }
interface Spark { x: number; y: number; vx: number; vy: number; life: number; c: string }
interface Cross { p: number; at: number; text: string }
const CROSS = new Path2D('M-13 -13L13 13M13 -13L-13 13');

/** Полотно: падающие ноты, фетр и клавиатура. */
export class Stage {
  private g: CanvasRenderingContext2D;
  engine: Engine | null = null;
  free: FreeNote[] | null = null;
  key = 0;
  /** Цвет зажатых клавиш по результату нажатия. */
  mark = new Map<number, 'hit' | 'wrong' | 'free' | null>();
  /** Подсказка вне песни (тренажёр). */
  hint: number[] = [];
  lo = 21; hi = 108;
  fall = true;
  private W = 0; private H = 0; private dpr = 1;
  private sparks: Spark[] = []; private crosses: Cross[] = []; private lastT = 0;
  /** Какую клавишу держит каждый палец (или мышь). */
  private ptrs = new Map<number, number | null>();
  private ro: ResizeObserver;
  private calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(public cv: HTMLCanvasElement) {
    this.g = cv.getContext('2d', { alpha: false })!;
    this.ro = new ResizeObserver(() => this.size()); this.ro.observe(cv); this.size();
    cv.addEventListener('pointerdown', e => { const p = this.keyAt(e.offsetX, e.offsetY); if (p !== null) { cv.setPointerCapture(e.pointerId); this.touch(e.pointerId, p); } });
    cv.addEventListener('pointermove', e => { if (e.buttons && this.ptrs.has(e.pointerId)) this.touch(e.pointerId, this.keyAt(e.offsetX, e.offsetY)); });
    for (const t of ['pointerup', 'pointercancel'] as const) cv.addEventListener(t, e => this.touch(e.pointerId, null));
  }
  dispose() { this.ro.disconnect(); for (const id of this.ptrs.keys()) this.touch(id, null); }
  private touch(id: number, p: number | null) {
    const was = this.ptrs.get(id) ?? null;
    this.ptrs.set(id, p);
    if (p === was) return;
    const at = performance.now(), shared = (k: number) => [...this.ptrs].some(([i, q]) => i !== id && q === k);
    if (was !== null && !shared(was)) midi.emit({ on: false, p: was, v: 0, at, src: 'mouse' });
    if (p !== null && !shared(p)) midi.emit({ on: true, p, v: 0.65, at, src: 'mouse' });
  }
  private size() {
    const r = this.cv.getBoundingClientRect(); if (!r.width || !r.height) return;
    this.dpr = Math.min(2, devicePixelRatio || 1); this.W = r.width; this.H = r.height;
    this.cv.width = Math.round(r.width * this.dpr); this.cv.height = Math.round(r.height * this.dpr);
  }
  setRange(ps: number[] = []) {
    [this.lo, this.hi] = settings.keys === '76' ? [28, 103] : settings.keys === '61' ? [36, 96] : [21, 108];
    if (settings.keys === 'song' && ps.length) {
      let lo = ps.reduce((a, b) => Math.min(a, b)), hi = ps.reduce((a, b) => Math.max(a, b));
      lo = Math.floor(lo / 12) * 12; hi = Math.ceil((hi + 1) / 12) * 12;
      while (hi - lo < 36) { if (lo > 24) lo -= 12; if (hi - lo < 36 && hi < 108) hi += 12; }
      this.lo = Math.max(21, lo); this.hi = Math.min(108, hi);
    }
  }
  private whites() { let n = 0; for (let p = this.lo; p <= this.hi; p++) if (!isBlack(p)) n++; return n; }
  get kh() { return this.fall ? Math.max(92, Math.min(190, this.H * 0.26)) : this.H - 8; }
  get hitY() { return this.H - this.kh - 7; }
  /** Прямоугольник клавиши по горизонтали. */
  kx(p: number): [number, number] {
    const w = this.W / this.whites();
    let i = 0; for (let k = this.lo; k < p; k++) if (!isBlack(k)) i++;
    if (!isBlack(p)) return [i * w, w];
    const shift = ({ 1: -0.08, 3: 0.08, 6: -0.1, 8: 0, 10: 0.1 } as Record<number, number>)[p % 12] ?? 0;
    const bw = w * 0.6; return [i * w - bw / 2 + shift * w, bw];
  }
  private keyAt(x: number, y: number): number | null {
    const top = this.H - this.kh; if (y < top || x < 0 || x >= this.W) return null;
    if (y < top + this.kh * 0.62) for (let p = this.lo; p <= this.hi; p++) if (isBlack(p)) { const [a, w] = this.kx(p); if (x >= a && x < a + w) return p; }
    for (let p = this.lo; p <= this.hi; p++) if (!isBlack(p)) { const [a, w] = this.kx(p); if (x >= a && x < a + w) return p; }
    return null;
  }

  fxHit(p: number) {
    if (this.calm || !this.fall) return;
    const [x, w] = this.kx(p);
    for (let i = 0; i < 12; i++) this.sparks.push({ x: x + w * Math.random(), y: this.hitY, vx: (Math.random() - 0.5) * 130, vy: -80 - Math.random() * 230, life: 1, c: Math.random() < 0.7 ? COL.hit : COL.ivory });
  }
  fxWrong(p: number, expected: PNote[]) {
    const want = expected.length ? [...expected].sort((a, b) => Math.abs(a.p - p) - Math.abs(b.p - p))[0] : null;
    const nm = (x: number) => noteName(x, this.key, !!want && want.p % 12 === p % 12);
    this.crosses = this.crosses.filter(c => c.p !== p);
    this.crosses.push({ p, at: performance.now(), text: want ? `${nm(p)}, а нужно ${nm(want.p)}` : nm(p) });
  }

  draw() {
    const g = this.g, now = performance.now(), dt = Math.min(0.05, (now - this.lastT) / 1000); this.lastT = now;
    if (!this.W) return this.size();
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.fillStyle = COL.bg; g.fillRect(0, 0, this.W, this.H);
    if (this.fall) {
      this.lanes();
      if (this.engine) this.falling(this.engine);
      if (this.free) this.rising(this.free, now / 1000);
      this.drawSparks(dt);
    }
    this.keyboard();
    this.drawCrosses(now);
  }

  private lanes() {
    const g = this.g, y = this.hitY;
    for (let p = this.lo; p <= this.hi; p++) {
      const [x, w] = this.kx(p);
      if (isBlack(p)) { g.fillStyle = 'rgba(0,0,0,.22)'; g.fillRect(x, 0, w, y); }
      else if (p % 12 === 0 || p % 12 === 5) { g.fillStyle = p % 12 ? 'rgba(243,237,224,.035)' : 'rgba(243,237,224,.09)'; g.fillRect(Math.round(x), 0, 1, y); }
    }
  }
  private falling(e: Engine) {
    const g = this.g, H = this.hitY, pps = H / (3.4 * Math.max(0.5, Math.min(1, e.rate))), pos = e.pos, top = pos + H / pps;
    const Y = (t: number) => H - (t - pos) * pps;
    if (e.loop) {
      g.fillStyle = 'rgba(243,237,224,.045)'; const a = Math.min(H, Y(e.loop.a)), b = Math.max(0, Y(e.loop.b));
      if (a > b) g.fillRect(0, b, this.W, a - b);
    }
    // Тактовые линии
    const S = e.song; g.font = '500 12px "Onest Variable"'; g.textAlign = 'left'; g.textBaseline = 'bottom';
    for (let i = barAt(S.bars, Math.max(0, qAt(S.beats, pos))); i < S.bars.length; i++) {
      const t = tAt(S.beats, S.bars[i].q); if (t > top) break; if (t < pos) continue;
      const y = Math.round(Y(t)); g.fillStyle = 'rgba(243,237,224,.13)'; g.fillRect(0, y, this.W, 1);
      g.fillStyle = 'rgba(243,237,224,.5)'; g.fillText(String(i + 1), 8, y - 3);
    }
    // Сначала белые, затем чёрные, чтобы узкие не прятались под широкими.
    for (const blk of [false, true]) for (const n of e.notes) {
      if (n.t > top) break;
      if (isBlack(n.p) !== blk || n.t + n.d < pos - 0.4 || n.p < this.lo || n.p > this.hi) continue;
      const mine = e.mine(n) || e.mode === 'listen';
      const [x, w] = this.kx(n.p), y1 = Math.min(H, Y(n.t)), y0 = Y(n.t + n.d) + 2;
      if (y1 - y0 < 1 || y1 < 0) continue;
      const live = n.t <= pos + 0.02;
      let c = n.h ? (blk ? COL.leftDark : COL.left) : (blk ? COL.rightDark : COL.right);
      g.globalAlpha = mine ? 1 : 0.32;
      if (n.state === 'hit') c = blk ? COL.hitDark : COL.hit;
      else if (n.state === 'missed') { c = COL.bad; g.globalAlpha = 0.6; }
      else if (n.auto) g.globalAlpha = 0.18;
      const m = Math.min(2, w * 0.08), hgt = Math.max(5, y1 - y0);
      g.fillStyle = c; g.beginPath(); g.roundRect(x + m, y1 - hgt, w - m * 2, hgt, Math.min(6, w / 3, hgt / 2)); g.fill();
      if (live && mine && n.state !== 'missed') { g.globalAlpha = 0.35; g.fillStyle = '#fff'; g.fill(); }
      if (settings.labels && mine && !live && hgt > 15) {
        const s = noteName(n.p, this.key), fs = Math.min(15, w * (s.length > 4 ? 0.3 : s.length > 2 ? 0.4 : 0.56));
        if (fs >= 7) { g.globalAlpha = 1; g.fillStyle = '#17130a'; g.font = `700 ${fs}px "Onest Variable"`; g.textAlign = 'center'; g.fillText(s, x + w / 2, y1 - 4); }
      }
    }
    g.globalAlpha = 1;
    // Отсчёт перед началом
    if (e.playing && e.pos < e.countTo) {
      const q = qAt(S.beats, e.countTo) - qAt(S.beats, e.pos), den = S.bars[0].den / 4, n = Math.ceil(q * den - 1e-3);
      g.fillStyle = COL.ivory; g.font = `700 ${Math.min(150, H * 0.4)}px "Onest Variable"`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(n), this.W / 2, H * 0.42);
    }
  }
  private rising(list: FreeNote[], now: number) {
    const g = this.g, H = this.hitY, pps = H / 4.5;
    for (const n of list) {
      const y1 = H - (n.t1 === null ? 0 : (now - n.t1) * pps), y0 = H - (now - n.t0) * pps;
      if (y1 < 0) continue;
      const [x, w] = this.kx(n.p), b = isBlack(n.p);
      g.globalAlpha = (0.45 + 0.55 * n.v) * Math.min(1, Math.max(0.12, y1 / H * 1.6));
      g.fillStyle = n.p < 60 ? (b ? COL.leftDark : COL.left) : (b ? COL.rightDark : COL.right);
      const h = Math.max(5, y1 - y0); g.beginPath(); g.roundRect(x + 1, y1 - h, w - 2, h, Math.min(6, w / 3, h / 2)); g.fill();
    }
    g.globalAlpha = 1;
  }
  private keyboard() {
    const g = this.g, top = this.H - this.kh, e = this.engine;
    const tint = new Map<number, string>(), names = new Set<number>(), down = new Set<number>();
    if (e) {
      if (e.playing || e.pos > 0) for (const n of e.notes) {
        if (n.t > e.pos) break;
        if (n.t + n.d > e.pos && !e.mine(n) && !n.auto && (e.mode === 'listen' || e.backing)) tint.set(n.p, n.h ? COL.left : COL.right);
      }
      const pulse = this.calm ? 0.75 : 0.62 + 0.38 * Math.sin(performance.now() / 170);
      if (e.playing) for (const n of e.expected()) { tint.set(n.p, (n.h ? COL.left : COL.right) + (e.waiting ? Math.round(255 * Math.max(0.35, pulse)).toString(16).padStart(2, '0') : '88')); names.add(n.p); }
    }
    for (const p of this.hint) { tint.set(p, COL.right); names.add(p); }
    for (const [p, m] of this.mark) if (m) { tint.set(p, m === 'hit' ? COL.hit : m === 'wrong' ? COL.bad : p < 60 ? COL.left : COL.right); names.add(p); down.add(p); }
    g.fillStyle = '#050506'; g.fillRect(0, top - 8, this.W, this.kh + 8);
    g.fillStyle = COL.felt; g.fillRect(0, top - 7, this.W, 6);
    const ww = this.W / this.whites();
    g.textAlign = 'center'; g.textBaseline = 'bottom';
    for (let p = this.lo; p <= this.hi; p++) if (!isBlack(p)) {
      const [x, w] = this.kx(p), t = tint.get(p), dn = down.has(p);
      g.fillStyle = COL.ivory; g.beginPath(); g.roundRect(x + 0.6, top, w - 1.2, this.kh - (dn ? 2 : 6), [0, 0, 4, 4]); g.fill();
      if (t) { g.fillStyle = t; g.fill(); }
      if (!dn) { g.fillStyle = 'rgba(70,55,30,.28)'; g.fillRect(x + 1, this.H - 9, w - 2, 3); }
      if (names.has(p) || p % 12 === 0) {
        g.fillStyle = names.has(p) ? '#17130a' : 'rgba(40,34,24,.72)';
        const s = names.has(p) ? noteName(p, this.key) : noteName(p, 0, true);
        g.font = `${names.has(p) ? 700 : 500} ${Math.max(8, Math.min(15, ww * (s.length > 3 ? 0.36 : 0.46)))}px "Onest Variable"`; g.fillText(s, x + w / 2, this.H - 13);
      }
    }
    for (let p = this.lo; p <= this.hi; p++) if (isBlack(p)) {
      const [x, w] = this.kx(p), h = this.kh * 0.62, t = tint.get(p), dn = down.has(p);
      g.fillStyle = '#08080a'; g.beginPath(); g.roundRect(x, top, w, h, [0, 0, 3, 3]); g.fill();
      g.fillStyle = '#26272c'; g.beginPath(); g.roundRect(x + w * 0.13, top, w * 0.74, h - (dn ? 4 : 9), [0, 0, 3, 3]); g.fill();
      if (t) { g.fillStyle = t; g.fill(); }
      if (names.has(p)) { const s = noteName(p, this.key); g.fillStyle = '#17130a'; g.font = `700 ${Math.max(7, Math.min(12, w * (s.length > 3 ? 0.36 : 0.5)))}px "Onest Variable"`; g.fillText(s, x + w / 2, top + h - 13); }
    }
  }
  private drawSparks(dt: number) {
    const g = this.g;
    this.sparks = this.sparks.filter(s => (s.life -= dt * 2) > 0);
    for (const s of this.sparks) { s.vy += 420 * dt; s.x += s.vx * dt; s.y += s.vy * dt; if (s.y > this.hitY) continue; g.globalAlpha = s.life; g.fillStyle = s.c; g.beginPath(); g.arc(s.x, s.y, 1 + 1.8 * s.life, 0, 7); g.fill(); }
    g.globalAlpha = 1;
  }
  private drawCrosses(now: number) {
    const g = this.g;
    this.crosses = this.crosses.filter(c => now - c.at < 1100);
    for (const c of this.crosses) {
      const k = (now - c.at) / 1100, [x, w] = this.kx(c.p), cx = x + w / 2, y = (this.fall ? this.hitY - 34 : 70) - (this.calm ? 0 : 16 * (1 - (1 - k) ** 4));
      g.globalAlpha = k > 0.7 ? (1 - k) / 0.3 : 1;
      g.strokeStyle = COL.bad; g.lineWidth = 5; g.lineCap = 'round';
      g.save(); g.translate(cx, y); g.stroke(CROSS); g.restore();
      g.font = '700 16px "Onest Variable"'; g.textAlign = 'center'; g.textBaseline = 'middle';
      const tw = g.measureText(c.text).width + 22, tx = Math.max(tw / 2 + 6, Math.min(this.W - tw / 2 - 6, cx));
      g.fillStyle = '#3a1113'; g.beginPath(); g.roundRect(tx - tw / 2, y - 54, tw, 30, 7); g.fill();
      g.fillStyle = '#ffd9d5'; g.fillText(c.text, tx, y - 38);
    }
    g.globalAlpha = 1;
  }
}
