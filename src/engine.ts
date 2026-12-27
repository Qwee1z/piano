import type { Song, Note, PNote } from './types';
import { settings } from './db';
import { player, synth } from './synth';
import { barAt, barEnd, clusters, qAt, tAt } from './music';

export type Mode = 'wait' | 'tempo' | 'listen';
export type Hands = 'both' | 'right' | 'left';
export interface Step { t: number; notes: PNote[] }
export interface Result { acc: number; hits: number; wrong: number; missed: number; combo: number; secs: number; bars: Map<number, number>; total: number; perfect: number }
export interface EngineEvents {
  hit?(n: PNote): void; wrong?(p: number, expected: PNote[]): void; missed?(n: PNote): void;
  end?(r: Result): void; state?(): void; lap?(clean: boolean): void;
}
const WIN = { soft: 0.28, normal: 0.19, strict: 0.11 };
const AHEAD = 0.07; // на сколько секунд вперёд планируем звук

/** Ведёт позицию в песне, сверяет нажатия с нотами и играет то, что не играет ученик. */
export class Engine {
  pos = 0; playing = false; waiting = false;
  mode: Mode = 'wait'; hands: Hands = 'both'; rate = 1; metronome = false; backing = true;
  source: 'piano' | 'original' = 'piano';
  loop: { a: number; b: number } | null = null;
  notes: PNote[] = []; steps: Step[] = []; cur = 0;
  hits = 0; wrong = 0; missedN = 0; perfect = 0; combo = 0; best = 0; secs = 0;
  barErr = new Map<number, number>();
  audio: HTMLAudioElement | null = null;
  private sched = 0; private last = 0; private timer = 0; private lapErr = 0; private missPtr = 0;

  constructor(public song: Song, notes: Note[], public ev: EngineEvents = {}) {
    if (song.audio) { this.audio = new Audio(URL.createObjectURL(song.audio)); this.audio.preload = 'auto'; }
    this.setNotes(notes);
  }
  setNotes(notes: Note[]) {
    this.notes = notes.map((n, id) => ({ ...n, id, state: 'pending' }));
    this.rebuild();
  }
  mine(n: Note) { return this.mode !== 'listen' && (this.hands === 'both' || (this.hands === 'right') === (n.h === 0)); }
  /** Пересобирает шаги после смены режима или руки и ставит на начало. */
  rebuild() {
    this.steps = clusters(this.notes.filter(n => this.mine(n)), 0.055).map(ns => ({ t: ns[0].t, notes: ns }));
    this.restart();
  }
  get start() { return this.loop ? this.loop.a : Math.min(0, this.song.beats[0]); }
  get end() { return this.loop ? this.loop.b : this.song.duration; }
  resetStats() { this.hits = this.wrong = this.missedN = this.perfect = this.combo = this.best = this.secs = 0; this.barErr = new Map(); this.lapErr = 0; }
  restart() { this.resetStats(); this.seek(this.start, true); }

  /** Длина отсчёта перед началом: такт в режиме «в темпе», короткий разбег в остальных. */
  private lead(at: number) {
    const b = this.song.bars[barAt(this.song.bars, qAt(this.song.beats, at + 1e-4))];
    const beat = this.song.beats[1] - this.song.beats[0];
    return this.mode === 'tempo' ? Math.max(1.2 * this.rate, b.num * 4 / b.den * beat) : this.mode === 'wait' ? 0.8 * this.rate : 0.4 * this.rate;
  }
  seek(t: number, lead = false) {
    player.stop();
    const at = t;
    this.pos = this.sched = lead ? t - this.lead(t) : t;
    for (const n of this.notes) { n.state = 'pending'; n.judged = undefined; if (n.t < at - 0.01) n.auto = true; else n.auto = false; }
    const i = this.steps.findIndex(s => s.t >= at - 0.01);
    this.cur = i < 0 ? this.steps.length : i;
    this.missPtr = this.cur;
    this.waiting = false; this.countTo = lead && this.mode === 'tempo' ? at : -Infinity;
    this.syncAudio(true); this.ev.state?.();
  }
  countTo = -Infinity;
  seekBar(i: number) {
    const b = this.song.bars[Math.max(0, Math.min(this.song.bars.length - 1, i))];
    this.seek(tAt(this.song.beats, b.q), false);
  }
  get bar() { return barAt(this.song.bars, qAt(this.song.beats, Math.max(this.pos, this.start) + 0.02)); }
  barRange(i: number, n = 1) {
    const B = this.song.bars, j = Math.min(B.length - 1, i + n - 1);
    return { a: tAt(this.song.beats, B[i].q), b: tAt(this.song.beats, barEnd(B, j)) };
  }

  play() {
    if (this.playing) return;
    synth.resume();
    if (this.pos >= this.end - 0.01) this.restart();
    this.playing = true; this.last = performance.now(); this.sched = this.pos;
    this.timer = window.setInterval(() => this.tick(), 8);
    this.syncAudio(true); this.ev.state?.();
  }
  pause() {
    if (!this.playing) return;
    this.playing = false; clearInterval(this.timer); player.stop(); this.audio?.pause(); this.ev.state?.();
  }
  toggle() { this.playing ? this.pause() : this.play(); }
  dispose() { this.pause(); if (this.audio) URL.revokeObjectURL(this.audio.src); this.ev = {}; }

  private get useOriginal() { return this.source === 'original' && !!this.audio && this.mode !== 'wait'; }
  private syncAudio(force = false) {
    const a = this.audio; if (!a) return;
    const want = this.playing && this.useOriginal && this.pos >= 0 && this.pos < (a.duration || Infinity);
    a.volume = settings.volume;
    if (!want) { if (!a.paused) a.pause(); return; }
    a.playbackRate = this.rate;
    if (force || a.paused || Math.abs(a.currentTime - this.pos) > 0.12) a.currentTime = this.pos;
    if (a.paused) void a.play().catch(() => undefined);
  }

  tick(now = performance.now()) {
    const dt = Math.min(0.25, (now - this.last) / 1000); this.last = now;
    if (!this.playing) return;
    this.secs += dt;
    const step = this.steps[this.cur];
    let next = this.pos + dt * this.rate, limit = Infinity;
    if (this.mode === 'wait' && step) {
      limit = step.t;
      // Ученик сыграл раньше: быстро догоняем его, чтобы темп задавал он.
      const done = this.cur > 0 ? this.steps[this.cur - 1].t : -Infinity;
      if (done > this.pos) next = Math.min(done, this.pos + dt * Math.max(5, (done - this.pos) * 14));
    }
    const wasWaiting = this.waiting;
    this.waiting = next >= limit;
    if (this.waiting) next = limit;
    if (wasWaiting !== this.waiting) this.ev.state?.();
    this.pos = next;
    this.schedule(Math.min(next + AHEAD * this.rate, this.mode === 'wait' ? limit + 0.001 : Infinity));
    if (this.mode === 'tempo') this.judgeMissed();
    if (this.useOriginal) this.syncAudio();

    if (this.loop && this.pos >= this.loop.b - 1e-3 && !(this.mode === 'wait' && step && step.t < this.loop.b - 1e-3)) {
      this.ev.lap?.(this.lapErr === 0); this.lapErr = 0;
      this.seek(this.loop.a, true); return;
    }
    if (!this.loop && this.pos > this.song.duration + 0.6) this.finish();
  }
  private finish() {
    this.pause();
    const r = this.result();
    this.ev.end?.(r);
  }
  result(): Result {
    const total = this.hits + this.missedN;
    return { acc: this.hits / Math.max(1, total + this.wrong), hits: this.hits, wrong: this.wrong, missed: this.missedN, combo: this.best, secs: this.secs, bars: this.barErr, total, perfect: this.perfect };
  }

  private schedule(to: number) {
    const from = this.sched; if (to <= from) return;
    this.sched = to;
    if (!this.useOriginal) for (const n of this.notes) {
      if (n.t < from) continue; if (n.t >= to) break;
      if (n.auto || this.mine(n) || (!this.backing && this.mode !== 'listen') || (this.loop && n.t >= this.loop.b - 0.01)) continue;
      player.play(n.p, n.v * (this.mode === 'listen' ? 1 : 0.8), (n.t - this.pos) / this.rate, n.d / this.rate);
    }
    // Метроном и отсчёт. Доли идут по сетке песни, до её начала продолжаем сетку назад.
    const counting = from < this.countTo;
    if (this.metronome || counting) {
      const B = this.song.beats, q0 = qAt(B, from), q1 = qAt(B, to);
      const b = this.song.bars[Math.max(0, barAt(this.song.bars, Math.max(0, q0 + 0.01)))], u = 4 / b.den;
      for (let k = Math.ceil((q0 - b.q) / u - 1e-6); b.q + k * u < q1 - 1e-6; k++) {
        const q = b.q + k * u, t = tAt(B, q);
        if (!this.metronome && t >= this.countTo - 1e-3) break;
        synth.click((t - this.pos) / this.rate, ((k % b.num) + b.num) % b.num === 0);
      }
    }
  }

  private err(t: number) { const i = barAt(this.song.bars, qAt(this.song.beats, Math.max(0, t)) + 0.02); this.barErr.set(i, (this.barErr.get(i) ?? 0) + 1); this.lapErr++; }
  private good(n: PNote, off = 0) {
    n.state = 'hit'; const a = Math.abs(off);
    n.judged = a <= 0.06 ? 'perfect' : a <= 0.12 ? 'good' : 'ok';
    if (n.judged === 'perfect') this.perfect++;
    this.hits++; this.combo++; this.best = Math.max(this.best, this.combo); this.ev.hit?.(n);
  }
  private bad(p: number, exp: PNote[]) { this.wrong++; this.combo = 0; this.err(exp[0]?.t ?? this.pos); this.ev.wrong?.(p, exp); }

  /** Ученик нажал клавишу. Возвращает оценку для подсветки клавиатуры. */
  press(p: number): 'hit' | 'wrong' | 'free' {
    if (!this.playing || this.mode === 'listen') return 'free';
    if (this.mode === 'wait') {
      const s = this.steps[this.cur]; if (!s) return 'free';
      const n = s.notes.find(x => x.p === p && x.state === 'pending');
      if (n) {
        this.good(n);
        if (s.notes.every(x => x.state === 'hit')) this.cur++;
        return 'hit';
      }
      if (s.notes.some(x => x.p === p)) return 'hit'; // повторно задел уже взятую ноту аккорда
      if ((s.t - this.pos) / this.rate > 1.5) return 'free'; // до ноты ещё далеко, можно размяться
      this.bad(p, s.notes.filter(x => x.state === 'pending')); return 'wrong';
    }
    const w = WIN[settings.window] * this.rate;
    let best: PNote | null = null;
    const near: PNote[] = [];
    for (let i = this.missPtr; i < this.steps.length && this.steps[i].t <= this.pos + w; i++)
      for (const n of this.steps[i].notes) {
        if (Math.abs(n.t - this.pos) > w || n.state !== 'pending') continue;
        near.push(n);
        if (n.p === p && (!best || Math.abs(n.t - this.pos) < Math.abs(best.t - this.pos))) best = n;
      }
    if (best) { this.good(best, (best.t - this.pos) / this.rate); return 'hit'; }
    if (this.pos < this.start - w) return 'free';
    if (!near.length) { const s = this.steps.find(x => x.t > this.pos); if (s) near.push(...s.notes); }
    this.bad(p, near); return 'wrong';
  }
  private judgeMissed() {
    const w = WIN[settings.window] * this.rate;
    while (this.missPtr < this.steps.length && this.steps[this.missPtr].notes[this.steps[this.missPtr].notes.length - 1].t < this.pos - w) {
      for (const n of this.steps[this.missPtr].notes) if (n.state === 'pending') { n.state = 'missed'; this.missedN++; this.combo = 0; this.err(n.t); this.ev.missed?.(n); }
      this.missPtr++;
    }
    this.cur = this.missPtr;
  }
  /** Какие клавиши подсветить сейчас. */
  expected(): PNote[] {
    if (this.mode === 'listen') return [];
    const s = this.steps[this.cur]; if (!s) return [];
    if (this.mode === 'wait') return s.t - this.pos < 0.5 * this.rate ? s.notes.filter(n => n.state === 'pending') : [];
    const out: PNote[] = [];
    for (let i = this.cur; i < this.steps.length && this.steps[i].t < this.pos + 0.25 * this.rate; i++) out.push(...this.steps[i].notes.filter(n => n.state === 'pending'));
    return out;
  }
}
