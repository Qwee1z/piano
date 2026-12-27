import { Renderer, Stave, StaveNote, Voice, Formatter, Beam, Accidental, Dot, StaveTie, StaveConnector, Tuplet } from 'vexflow';
import type { Song, PNote, Bar } from './types';
import { settings } from './db';
import { barAt, barEnd, clusters, keyName, noteName, qAt, spell } from './music';

const TPQ = 12; // тиков в четверти: шестнадцатая = 3, триольная восьмая = 4
const DUR: [number, string, number][] = [[48, 'w', 0], [36, 'h', 1], [24, 'h', 0], [18, 'q', 1], [12, 'q', 0], [9, '8', 1], [6, '8', 0], [3, '16', 0]];
export interface Item { tick: number; len: number; notes: PNote[] | null; tieIn: boolean; tieOut: boolean; tup?: number }
interface BarLayout { items: [Item[], Item[]]; ticks: number; start: number; w: number; x: number }
interface Drawn { el: HTMLDivElement; anchors: [number, number][]; heads: Map<number, Element[]> }
const beatTicks = (b: Bar) => b.den === 8 && b.num % 3 === 0 ? 18 : TPQ * 4 / b.den;

/** Разбивает длительность на части, которые можно записать одной нотой. */
export function pieces(rel: number, len: number, beat: number): number[] {
  const out: number[] = [];
  while (len >= 3) {
    const off = rel % beat, room = off ? Math.min(len, beat - off) : len;
    const d = DUR.find(x => x[0] <= room && (off || x[0] <= beat || x[0] % beat === 0 || beat === 12))!;
    out.push(d[0]); rel += d[0]; len -= d[0];
  }
  return out;
}

/** Переводит время в тактовую сетку: длительности, паузы, лиги, триоли. */
export function quantize(song: Song, notes: PNote[]): { start: number; ticks: number; items: [Item[], Item[]] }[] {
  const B = song.bars;
  const starts = B.map(b => Math.round(b.q * TPQ / 3) * 3);
  const endTick = Math.round(barEnd(B, B.length - 1) * TPQ / 3) * 3;
  const bars = B.map((_, i) => ({ start: starts[i], ticks: (starts[i + 1] ?? endTick) - starts[i], items: [[], []] as [Item[], Item[]] }));
  for (const h of [0, 1]) {
    type Ev = { s: number; e: number; notes: PNote[]; tb: number };
    // Группируем атаки по долям и выбираем для каждой сетку: шестнадцатые или триоль.
    const beats = new Map<string, { bar: number; beat: number; f: number; c: PNote[] }[]>();
    for (const c of clusters(notes.filter(n => n.h === h), 0.05)) {
      const q = qAt(song.beats, c.reduce((s, n) => s + n.t, 0) / c.length);
      const bar = barAt(B, q + 0.08), rel = Math.max(0, q - B[bar].q), beat = Math.floor(rel + 0.08);
      const k = bar + '_' + beat; if (!beats.has(k)) beats.set(k, []);
      beats.get(k)!.push({ bar, beat, f: Math.max(0, rel - beat), c });
    }
    const evs: Ev[] = [];
    for (const g of beats.values()) {
      const err = (n: number) => g.reduce((s, x) => s + Math.abs(x.f * n - Math.round(x.f * n)) / n, 0) / g.length;
      const b = B[g[0].bar], base = starts[g[0].bar] + g[0].beat * TPQ;
      const tri = b.den === 4 && g.length >= 2 && g.length <= 3 && err(3) < 0.05 && err(3) < err(4) * 0.6 && base + 12 <= starts[g[0].bar] + bars[g[0].bar].ticks;
      for (const x of g) {
        const s = base + (tri ? Math.min(2, Math.round(x.f * 3)) * 4 : Math.round(x.f * 4) * 3);
        const e = Math.round(qAt(song.beats, x.c.reduce((m, n) => Math.max(m, n.t + n.d), 0)) * TPQ / 3) * 3;
        const prev = evs[evs.length - 1];
        if (prev && prev.s === s) { for (const n of x.c) if (!prev.notes.some(o => o.p === n.p)) prev.notes.push(n); prev.e = Math.max(prev.e, e); }
        else evs.push({ s, e, notes: [...x.c], tb: tri ? base : -1 });
      }
    }
    evs.sort((a, b) => a.s - b.s);
    evs.forEach((v, i) => {
      const nx = evs[i + 1];
      let lim = nx ? nx.s : endTick;
      if (v.tb >= 0) lim = Math.min(lim, v.tb + 12); else if (nx && nx.tb >= 0) lim = Math.min(lim, nx.tb);
      const gap = lim - v.s;
      let len = Math.max(3, Math.min(v.e - v.s, gap));
      if (gap - len <= 3 && gap <= 48 || len >= gap * 0.7 || v.tb >= 0) len = gap;
      v.e = v.s + len;
    });
    // Раскладываем по тактам
    let ei = 0;
    let carry: Ev | null = null;
    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i], out = bar.items[h], bt = beatTicks(B[i]), end = bar.start + bar.ticks;
      let c = bar.start;
      const rest = (to: number) => { let r = c - bar.start; for (const d of pieces(r, to - c, bt)) { out.push({ tick: r, len: d, notes: null, tieIn: false, tieOut: false }); r += d; } c = to; };
      const put = (v: Ev, from: number) => {
        const to = Math.min(v.e, end); let r = from - bar.start; const ps = pieces(r, to - from, bt);
        ps.forEach((d, k) => { out.push({ tick: r, len: d, notes: v.notes, tieIn: k > 0 || from > v.s, tieOut: k < ps.length - 1 || v.e > end }); r += d; });
        c = to;
      };
      if (carry) { put(carry, c); carry = carry.e > end ? carry : null; }
      while (ei < evs.length && evs[ei].s < end) {
        const v = evs[ei];
        if (v.tb >= 0) {
          if (c < v.tb) rest(v.tb);
          const id = v.tb; let t = id;
          while (ei < evs.length && evs[ei].tb === id) {
            const w = evs[ei++];
            for (; t < w.s; t += 4) out.push({ tick: t - bar.start, len: 4, notes: null, tieIn: false, tieOut: false, tup: id });
            out.push({ tick: w.s - bar.start, len: w.e - w.s, notes: w.notes, tieIn: false, tieOut: false, tup: id }); t = w.e;
          }
          c = id + 12; continue;
        }
        ei++;
        if (v.s < c) continue;
        if (c < v.s) rest(v.s);
        put(v, v.s);
        if (v.e > end) carry = v;
      }
      if (c < end && out.length) rest(end);
    }
  }
  return bars;
}

const SCALE = 1.12, TY = 14, BY = 108, HEIGHT = 226;
const PRE = 6;

/** Бегущая нотная бумага: такты рисуются по мере приближения. */
export class Sheet {
  private strip = document.createElement('div');
  private clef = document.createElement('div');
  private cursor = document.createElement('div');
  private shade = document.createElement('div');
  private bars: BarLayout[] = [];
  private drawn: (Drawn | null)[] = [];
  private song!: Song; private x = 0; private snap = true;
  private marks = new Map<number, string>();
  private ready: Promise<unknown>;
  private ok = false;
  onBar: (i: number) => void = () => undefined;
  constructor(public root: HTMLElement) {
    this.strip.className = 'strip'; this.clef.className = 'clef'; this.cursor.className = 'cursor'; this.shade.className = 'shade';
    this.strip.append(this.shade); root.append(this.strip, this.cursor, this.clef);
    root.style.height = Math.round(HEIGHT * SCALE) + 'px';
    this.strip.style.height = HEIGHT + 'px'; this.strip.style.scale = String(SCALE);
    this.strip.addEventListener('click', e => { const b = (e.target as Element).closest<HTMLElement>('[data-bar]'); if (b) this.onBar(+b.dataset.bar!); });
    this.ready = document.fonts.load('30px Bravura').catch(() => undefined);
  }
  async load(song: Song, notes: PNote[]) {
    await this.ready;
    this.song = song; this.snap = true; this.marks.clear();
    for (const d of this.drawn) d?.el.remove();
    let x = 0;
    this.bars = quantize(song, notes).map(b => {
      const n = Math.max(b.items[0].length, b.items[1].length, 1);
      const acc = b.items.flat().some(i => i.notes?.some(p => spell(p.p, song.key).acc)) ? 14 : 0;
      const w = Math.max(110, 34 + n * 33 + acc), o = { ...b, w, x }; x += w; return o;
    });
    this.drawn = this.bars.map(() => null);
    this.drawClef(); this.ok = true;
  }
  private drawClef() {
    this.clef.replaceChildren();
    const k = Math.abs(this.song.key), w = 68 + k * 11 + 26;
    const r = new Renderer(this.clef, Renderer.Backends.SVG); r.resize(w * SCALE, HEIGHT * SCALE);
    const c = r.getContext(); c.scale(SCALE, SCALE);
    const b = this.song.bars[this.song.bars.length > 1 ? 1 : 0], sig = b.num + '/' + b.den;
    const t = new Stave(18, TY, w - 18), s = new Stave(18, BY, w - 18);
    t.addClef('treble').addKeySignature(keyName(this.song.key)).addTimeSignature(sig).setContext(c).draw();
    s.addClef('bass').addKeySignature(keyName(this.song.key)).addTimeSignature(sig).setContext(c).draw();
    new StaveConnector(t, s).setType('brace').setContext(c).draw();
    new StaveConnector(t, s).setType('singleLeft').setContext(c).draw();
    this.clefW = w * SCALE;
  }
  private clefW = 100;

  private render(i: number) {
    const L = this.bars[i], bar = this.song.bars[i];
    const el = document.createElement('div'); el.className = 'bar'; el.dataset.bar = String(i); el.style.left = L.x + 'px'; el.style.width = L.w + 'px';
    this.strip.append(el);
    const heads = new Map<number, Element[]>(), anchors: [number, number][] = [];
    const r = new Renderer(el, Renderer.Backends.SVG); r.resize(L.w, HEIGHT);
    const c = r.getContext();
    const staves = [new Stave(0, TY, L.w), new Stave(0, BY, L.w)];
    staves[0].setMeasure(i + 1);
    const ties: StaveTie[] = [], beams: Beam[] = [], tups: Tuplet[] = [], voices: Voice[] = [], all: { sn: StaveNote; it: Item; h: number }[] = [];
    for (const h of [0, 1]) {
      const items = L.items[h].length ? L.items[h] : [{ tick: 0, len: -1, notes: null, tieIn: false, tieOut: false } as Item];
      const clef = h ? 'bass' : 'treble', sns: StaveNote[] = [], groups = new Map<number, StaveNote[]>();
      items.forEach(it => {
        const inTup = it.tup !== undefined;
        const [, code, dot] = it.len < 0 ? [0, 'w', 0] as const : inTup ? (it.len === 12 ? [0, 'q', 1] as const : it.len === 8 ? [0, 'q', 0] as const : [0, '8', 0] as const) : DUR.find(d => d[0] === it.len)!;
        const ps = it.notes ? [...it.notes].sort((a, b) => a.p - b.p) : null;
        const sn = new StaveNote({
          clef, autoStem: true, alignCenter: it.len < 0, dots: dot,
          keys: ps ? ps.map(n => { const s = spell(n.p, this.song.key); return `${s.letter}${s.acc}/${s.octave}`; }) : [h ? 'd/3' : 'b/4'],
          duration: code + (ps ? '' : 'r'),
        });
        if (dot) Dot.buildAndAttach([sn], { all: true });
        if (ps) it.notes = ps;
        if (inTup && it.len < 12) { if (!groups.has(it.tup!)) groups.set(it.tup!, []); groups.get(it.tup!)!.push(sn); }
        const prev = all[all.length - 1];
        if (ps && it.tieIn) { const idx = ps.map((_, k) => k); ties.push(new StaveTie({ firstNote: prev && prev.h === h && prev.it.tieOut ? prev.sn : null, lastNote: sn, firstIndexes: idx, lastIndexes: idx })); }
        if (ps && it.tieOut && it === items[items.length - 1]) { const idx = ps.map((_, k) => k); ties.push(new StaveTie({ firstNote: sn, lastNote: null, firstIndexes: idx, lastIndexes: idx })); }
        sns.push(sn); all.push({ sn, it, h });
      });
      const v = new Voice({ numBeats: bar.num, beatValue: bar.den }).setMode(Voice.Mode.SOFT).addTickables(sns);
      Accidental.applyAccidentals([v], keyName(this.song.key));
      beams.push(...Beam.generateBeams(sns, { groups: Beam.getDefaultBeamGroups(bar.num + '/' + bar.den), maintainStemDirections: false }));
      for (const g of groups.values()) tups.push(new Tuplet(g, { numNotes: 3, notesOccupied: 2 }));
      voices.push(v);
    }
    const f = new Formatter(); voices.forEach(v => f.joinVoices([v])); f.format(voices, L.w - PRE - 30);
    staves.forEach((s, h) => { s.setNoteStartX(PRE + 12); s.setContext(c).draw(); voices[h].draw(c, s); });
    new StaveConnector(staves[0], staves[1]).setType('singleRight').setContext(c).draw();
    beams.forEach(b => b.setContext(c).draw()); tups.forEach(t => t.setContext(c).draw()); ties.forEach(t => t.setContext(c).draw());
    const seen = new Set<number>();
    const svg = el.querySelector('svg')!;
    for (const { sn, it, h } of all) {
      if (it.len < 0) continue;
      if (!seen.has(it.tick)) { seen.add(it.tick); anchors.push([it.tick, sn.getAbsoluteX() + 6]); }
      if (!it.notes) continue;
      it.notes.forEach((n, k) => { const e = sn.noteHeads[k]?.getSVGElement(); if (e) { if (!heads.has(n.id)) heads.set(n.id, []); heads.get(n.id)!.push(e); } });
      if (settings.sheetNames && !it.tieIn) {
        const t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        t.setAttribute('x', String(sn.getAbsoluteX() + 6)); t.setAttribute('y', String(h ? HEIGHT - 6 : BY + 8)); t.setAttribute('class', 'nm');
        t.textContent = noteName(h ? it.notes[0].p : it.notes[it.notes.length - 1].p, this.song.key); svg.append(t);
      }
    }
    anchors.sort((a, b) => a[0] - b[0]);
    this.drawn[i] = { el, anchors, heads };
    for (const id of heads.keys()) { const m = this.marks.get(id); if (m) heads.get(id)!.forEach(e => e.classList.add(m)); }
  }
  mark(id: number, cls: 'n-hit' | 'n-miss' | 'n-bad' | '') {
    this.marks.set(id, cls);
    for (const d of this.drawn) { const hs = d?.heads.get(id); if (hs) for (const e of hs) { e.classList.remove('n-hit', 'n-miss', 'n-bad'); if (cls) e.classList.add(cls); } }
  }
  clearMarks() {
    this.marks.clear(); this.snap = true;
    for (const e of this.strip.querySelectorAll('.n-hit,.n-miss,.n-bad')) e.classList.remove('n-hit', 'n-miss', 'n-bad');
  }
  /** Показывает, куда на самом деле попал палец: красная нота на своей линейке. */
  ghost(p: number) {
    if (!this.ok) return;
    const s = spell(p, this.song.key), idx = s.octave * 7 + 'cdefgab'.indexOf(s.letter), tre = p >= 60;
    const bottom = (tre ? TY : BY) + 40 + 40; // нижняя линейка: отступ VexFlow 4 промежутка + 4 промежутка стана
    const y = bottom - (idx - (tre ? 30 : 18)) * 5;
    const e = document.createElement('div'); e.className = 'ghost'; e.style.left = this.cx + 'px'; e.style.top = y * SCALE + 'px';
    e.innerHTML = '<svg viewBox="-14 -10 28 20" width="34" height="24"><ellipse rx="7" ry="5" transform="rotate(-20)" fill="#d3312b"/><path d="M-11 -8L11 8M11 -8L-11 8" stroke="#d3312b" stroke-width="2.4" stroke-linecap="round"/></svg>';
    this.root.append(e); setTimeout(() => e.remove(), 900);
  }
  private get cx() { return Math.max(this.clefW + 70, this.root.clientWidth * 0.27); }
  setLoop(r: { i: number; j: number } | null) {
    this.loopR = r;
    this.shade.hidden = !r;
    if (r && this.bars[r.i]) { const a = this.bars[r.i], b = this.bars[r.j]; this.shade.style.left = a.x + 'px'; this.shade.style.width = b.x + b.w - a.x + 'px'; }
  }
  loopR: { i: number; j: number } | null = null;

  update(pos: number) {
    if (!this.ok || !this.bars.length) return;
    const q = qAt(this.song.beats, pos), i = q < 0 ? 0 : barAt(this.song.bars, q), L = this.bars[i];
    const W = this.root.clientWidth / SCALE;
    // Рисуем не больше двух тактов за кадр, чтобы не было рывков.
    let budget = this.drawn[i] ? 2 : 99;
    for (let k = Math.max(0, i - 3); k < this.bars.length && this.bars[k].x < L.x + L.w + W; k++) if (!this.drawn[k] && budget-- > 0) this.render(k);
    this.drawn.forEach((d, k) => { if (d && (k < i - 8 || k > i + 24)) { d.el.remove(); this.drawn[k] = null; } });
    const A = this.drawn[i]!.anchors, rel = q * TPQ - L.start;
    let x: number;
    if (rel <= 0 || !A.length) x = L.x + (A[0]?.[1] ?? 20) + Math.min(0, rel) * 3;
    else {
      const pts: [number, number][] = [...A, [L.ticks, L.w + (this.drawn[i + 1]?.anchors[0]?.[1] ?? 18)]];
      let k = 0; while (k < pts.length - 2 && pts[k + 1][0] <= rel) k++;
      const [t0, x0] = pts[k], [t1, x1] = pts[k + 1] ?? pts[k];
      x = L.x + (rel < t0 ? x0 : x0 + (x1 - x0) * Math.min(1, (rel - t0) / Math.max(1, t1 - t0)));
    }
    this.x = this.snap || Math.abs(x - this.x) > 500 ? x : this.x + (x - this.x) * 0.35; this.snap = false;
    this.strip.style.translate = `${this.cx - this.x * SCALE}px 0`;
    this.cursor.style.translate = this.cx + 'px 0';
  }
}
