import type { Note, Bar, Song, Hand } from './types';
import { settings } from './db';

const RU = ['до', 'до♯', 'ре', 'ре♯', 'ми', 'фа', 'фа♯', 'соль', 'соль♯', 'ля', 'ля♯', 'си'];
const RUF = ['до', 'ре♭', 'ре', 'ми♭', 'ми', 'фа', 'соль♭', 'соль', 'ля♭', 'ля', 'си♭', 'си'];
const EN = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const ENF = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
export const isBlack = (p: number) => [1, 3, 6, 8, 10].includes(((p % 12) + 12) % 12);
export function noteName(p: number, key = 0, octave = false) {
  const flat = tpc(p, key) < 0;
  const n = (settings.naming === 'ru' ? (flat ? RUF : RU) : (flat ? ENF : EN))[p % 12];
  return octave ? n + (Math.floor(p / 12) - 1) : n;
}
/** Место звука на квинтовом круге (до = 0, фа = −1, соль = 1…), ближайшее к тональности. */
export function tpc(p: number, key: number) {
  let f = ((p * 7) % 12 + 12) % 12;
  const lo = key - 2;
  while (f < lo) f += 12;
  while (f > lo + 11) f -= 12;
  return f;
}
const LET = ['f', 'c', 'g', 'd', 'a', 'e', 'b'];
/** Правописание ноты: буква, знак, октава. */
export function spell(p: number, key: number) {
  const f = tpc(p, key) + 1;
  const letter = LET[((f % 7) + 7) % 7];
  const acc = Math.floor(f / 7);
  const natural = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 }[letter]!;
  const octave = Math.round((p - acc - natural) / 12) - 1;
  return { letter, acc: acc > 0 ? '#'.repeat(acc) : 'b'.repeat(-acc), octave };
}
export const MAJOR = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
export const keyName = (k: number) => MAJOR[Math.max(-7, Math.min(7, k)) + 7];

// ---------- время ↔ четверти ----------
export function qAt(b: number[], t: number) {
  const n = b.length;
  if (t <= b[0]) return (t - b[0]) / (b[1] - b[0]);
  if (t >= b[n - 1]) return n - 1 + (t - b[n - 1]) / (b[n - 1] - b[n - 2]);
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (b[m] <= t) lo = m; else hi = m; }
  return lo + (t - b[lo]) / (b[hi] - b[lo]);
}
export function tAt(b: number[], q: number) {
  const n = b.length;
  const i = Math.max(0, Math.min(n - 2, Math.floor(q)));
  return b[i] + (q - i) * (b[i + 1] - b[i]);
}
export const barLen = (b: Bar) => b.num * 4 / b.den;
export function barEnd(bars: Bar[], i: number) { return i + 1 < bars.length ? bars[i + 1].q : bars[i].q + barLen(bars[i]); }
export function barAt(bars: Bar[], q: number) {
  let lo = 0, hi = bars.length;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (bars[m].q <= q + 1e-6) lo = m; else hi = m; }
  return lo;
}
export function makeBars(sigs: Bar[], endQ: number): Bar[] {
  const s = sigs.length ? sigs : [{ q: 0, num: 4, den: 4 }];
  const out: Bar[] = [];
  let q = 0, i = 0;
  while (q < endQ - 1e-6 || !out.length) {
    while (i + 1 < s.length && s[i + 1].q <= q + 1e-3) i++;
    out.push({ q, num: s[i].num, den: s[i].den });
    q += barLen(s[i]);
    if (out.length > 5000) break;
  }
  return out;
}
export function bpmOf(song: Song) {
  const n = song.beats.length - 1;
  return Math.round(60 * n / (song.beats[n] - song.beats[0]));
}
export const songEnd = (notes: Note[]) => notes.reduce((m, n) => Math.max(m, n.t + n.d), 0);
export const sortNotes = <T extends Note>(n: T[]) => n.sort((a, b) => a.t - b.t || a.p - b.p);

/** Собирает ноты в аккорды: всё, что началось почти одновременно. */
export function clusters<T extends Note>(notes: T[], eps = 0.045): T[][] {
  const out: T[][] = [];
  for (const n of notes) {
    const c = out[out.length - 1];
    if (c && n.t - c[0].t <= eps) c.push(n); else out.push([n]);
  }
  return out;
}

// ---------- разделение на руки ----------
/** Ищет плавно меняющуюся границу между руками (динамическое программирование). */
export function splitHands(notes: Note[]) {
  sortNotes(notes);
  const cl = clusters(notes);
  if (!cl.length) return;
  const LO = 43, N = 36;
  let cost = new Float64Array(N);
  const back: Uint8Array[] = [];
  for (const c of cl) {
    const best = new Float64Array(N), bk = new Uint8Array(N);
    for (let j = 0; j < N; j++) {
      let m = Infinity, a = 0;
      for (let i = 0; i < N; i++) { const x = cost[i] + Math.abs(i - j) * 0.35; if (x < m) { m = x; a = i; } }
      const s = LO + j;
      let loR = 999, hiR = 0, loL = 999, hiL = 0, near = 99;
      for (const n of c) {
        if (n.p >= s) { loR = Math.min(loR, n.p); hiR = Math.max(hiR, n.p); } else { loL = Math.min(loL, n.p); hiL = Math.max(hiL, n.p); }
        near = Math.min(near, Math.abs(n.p + 0.5 - s));
      }
      let e = Math.abs(s - 60) * 0.06;
      if (hiR) e += Math.max(0, hiR - loR - 12) * 2;
      if (hiL) e += Math.max(0, hiL - loL - 12) * 2;
      if (near < 3) e += (3 - near) * 0.5;
      best[j] = m + e; bk[j] = a;
    }
    cost = best; back.push(bk);
  }
  let j = cost.indexOf(Math.min(...cost));
  for (let i = cl.length - 1; i >= 0; i--) {
    for (const n of cl[i]) n.h = (n.p >= LO + j ? 0 : 1) as Hand;
    j = back[i][j];
  }
}

// ---------- темп и доли по сыгранным нотам ----------
/** Находит доли в живом исполнении: автокорреляция атак, затем трекинг (Ellis, 2007). */
export function trackBeats(notes: Note[], fix: { bpm?: number; num?: number } = {}): { beats: number[]; bars: Bar[] } {
  sortNotes(notes);
  const FPS = 100, end = songEnd(notes);
  const n = Math.ceil((end + 1) * FPS);
  const env = new Float64Array(n);
  for (const x of notes) {
    const w = (0.4 + x.v) * (x.p < 52 ? 1.4 : 1), c = Math.round(x.t * FPS);
    for (let k = -4; k <= 4; k++) if (c + k >= 0 && c + k < n) env[c + k] += w * Math.exp(-k * k / 5);
  }
  for (let i = 0; i < n; i++) env[i] = Math.sqrt(env[i]);
  const acs = new Map<number, number>();
  const A = (lag: number) => {
    let v = acs.get(lag);
    if (v === undefined) { let s = 0; for (let i = 0; i + lag < n; i++) s += env[i] * env[i + lag]; acs.set(lag, v = s / Math.max(200, n - lag)); }
    return v;
  };
  let P = 60, bestV = -1;
  for (let lag = 30; lag <= 125; lag++) { // 48–200 уд/мин
    const o = Math.log2((6000 / lag) / 100);
    const v = (A(lag) + 0.5 * A(lag * 2) + 0.25 * A(lag * 4)) * Math.exp(-0.5 * (o / 0.7) ** 2);
    if (v > bestV) { bestV = v; P = lag; }
  }
  if (fix.bpm) P = Math.round(6000 / fix.bpm);
  const score = new Float64Array(n), prev = new Int32Array(n).fill(-1);
  const pen = new Float64Array(2 * P + 1);
  for (let l = 1; l <= 2 * P; l++) pen[l] = 60 * Math.log(l / P) ** 2;
  for (let i = 0; i < n; i++) {
    let m = 0, a = -1;
    for (let l = Math.ceil(P / 2); l <= 2 * P && l <= i; l++) { const v = score[i - l] - pen[l]; if (v > m) { m = v; a = i - l; } }
    score[i] = env[i] + m; prev[i] = a;
  }
  let e = Math.max(0, n - 2 * P);
  for (let i = e; i < n; i++) if (score[i] > score[e]) e = i;
  const bf: number[] = [];
  for (let i = e; i >= 0; i = prev[i]) bf.push(i);
  let beats = bf.reverse().map(f => f / FPS);
  const T = P / FPS, first = notes[0]?.t ?? 0;
  if (beats.length < 2) beats = [first, first + T];
  while (beats[0] > first + 0.06) beats.unshift(beats[0] - T);
  while (beats.length > 2 && beats[1] <= first + 0.06) beats.shift();
  while (beats[beats.length - 1] < end) beats.push(beats[beats.length - 1] + T);
  // Где сильная доля: там чаще бас и более громкие ноты.
  const st = beats.map(() => 0);
  for (const x of notes) {
    const q = qAt(beats, x.t), i = Math.round(q);
    if (i >= 0 && i < st.length && Math.abs(q - i) < 0.2) st[i] += x.v * (x.p < 50 ? 2.2 : 0.7) * Math.min(1.5, 0.5 + x.d);
  }
  let best = { v: -1, m: 4, ph: 0 };
  const all = st.reduce((a, b) => a + b, 0) / st.length + 1e-9;
  const lastOn = Math.round(qAt(beats, notes[notes.length - 1]?.t ?? 0)); // хвост после последней ноты не считаем
  for (const m of fix.num ? [fix.num] : [4, 3]) for (let ph = 0; ph < m; ph++) {
    let s = 0, c = 0;
    st.forEach((x, i) => { if (i % m === ph && i <= lastOn) { s += x; c++; } });
    const v = (s / Math.max(1, c)) / all * (m === 4 ? 1.12 : 1) * (ph === 0 ? 1.25 : 1); // при прочих равных музыка начинается с сильной доли
    if (v > best.v) best = { v, m, ph };
  }
  // Неполный первый такт (затакт) дополняем паузами.
  for (let k = 0; k < (best.m - best.ph) % best.m; k++) beats.unshift(beats[0] - T);
  return { beats, bars: makeBars([{ q: 0, num: best.m, den: 4 }], beats.length - 1) };
}

const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
export function detectKey(notes: Note[]) {
  const h: number[] = new Array(12).fill(0);
  for (const n of notes) h[n.p % 12] += Math.min(n.d, 2);
  const corr = (pr: number[], r: number) => {
    const a = h.reduce((x, y) => x + y, 0) / 12, b = pr.reduce((x, y) => x + y, 0) / 12;
    let s = 0, x2 = 0, y2 = 0;
    for (let i = 0; i < 12; i++) { const x = h[(i + r) % 12] - a, y = pr[i] - b; s += x * y; x2 += x * x; y2 += y * y; }
    return s / Math.sqrt(x2 * y2 + 1e-9);
  };
  let best = -2, key = 0;
  for (let r = 0; r < 12; r++) for (const m of [0, 1]) {
    const c = corr(m ? MIN : MAJ, r);
    if (c > best) { best = c; const root = m ? (r + 3) % 12 : r; key = (root * 7) % 12; if (key > 6) key -= 12; }
  }
  return key;
}

// ---------- упрощение ----------
export type Level = 'full' | 'medium' | 'easy';
export function simplify(song: Song, level: Level): Note[] {
  const src = sortNotes(song.notes.map(n => ({ ...n })));
  if (level === 'full') return src;
  const out: Note[] = [];
  for (const h of [0, 1] as Hand[]) {
    const kept: { q: number; ns: Note[] }[] = [];
    for (const c of clusters(src.filter(n => n.h === h))) {
      const q = qAt(song.beats, c[0].t);
      const off = Math.abs(q - Math.round(q));
      if (level === 'easy' && h && off > 0.12) continue;
      const minGap = level === 'medium' ? 0.24 : h ? 0.95 : 0.45;
      const last = kept[kept.length - 1];
      if (last && q - last.q < minGap - 0.03) {
        // Нота на доле важнее проходящей перед ней.
        const lastOff = Math.abs(last.q - Math.round(last.q));
        if (level === 'easy' && off < 0.08 && lastOff > 0.12) kept.pop(); else continue;
      }
      const top = c.reduce((a, b) => b.p > a.p ? b : a), low = c.reduce((a, b) => b.p < a.p ? b : a);
      let ns: Note[];
      if (level === 'easy') ns = [h ? low : top];
      else if (h) ns = top !== low && top.p - low.p <= 12 ? [low, top] : [low];
      else { const o = c.find(x => top.p - x.p <= 9 && top.p - x.p >= 3); ns = o ? [top, o] : [top]; }
      kept.push({ q, ns });
    }
    // Нота тянется до следующей в той же руке, чтобы не было дыр после прореживания.
    kept.forEach((k, i) => {
      const nx = kept[i + 1]?.ns[0].t ?? Infinity;
      for (const n of k.ns) { const gap = nx - n.t; n.d = Math.max(0.08, Math.min(Math.max(n.d, Math.min(gap, 1.2)), gap - 0.02)); out.push(n); }
    });
  }
  return sortNotes(out);
}

// ---------- аккорды ----------
const CH: [string, number[]][] = [
  ['maj7', [0, 4, 7, 11]], ['7', [0, 4, 7, 10]], ['m7', [0, 3, 7, 10]], ['m7♭5', [0, 3, 6, 10]], ['dim7', [0, 3, 6, 9]], ['mMaj7', [0, 3, 7, 11]],
  ['6', [0, 4, 7, 9]], ['m6', [0, 3, 7, 9]], ['add9', [0, 2, 4, 7]], ['', [0, 4, 7]], ['m', [0, 3, 7]], ['dim', [0, 3, 6]], ['aug', [0, 4, 8]], ['sus4', [0, 5, 7]], ['sus2', [0, 2, 7]], ['5', [0, 7]],
];
export function chordName(ps: number[], key = 0): string | null {
  if (ps.length < 2) return null;
  const bass = Math.min(...ps) % 12;
  const set = [...new Set(ps.map(p => p % 12))];
  if (set.length < 2) return null;
  const nm = (x: number) => (tpc(x, key) < 0 ? ENF : EN)[x];
  for (const root of [bass, ...set.filter(x => x !== bass)]) {
    const rel = set.map(x => (x - root + 12) % 12).sort((a, b) => a - b).join();
    const m = CH.find(c => c[1].join() === rel);
    if (m) return nm(root) + m[0] + (root !== bass ? '/' + nm(bass) : '');
  }
  return null;
}
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
export function fmtTime(s: number) { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
export function plural(n: number, a: string, b: string, c: string) {
  const d = n % 10, h = n % 100;
  return d === 1 && h !== 11 ? a : d >= 2 && d <= 4 && (h < 12 || h > 14) ? b : c;
}
