import type { Song, Note, Hand, Bar } from './types';
import { makeBars, songEnd, sortNotes, tAt } from './music';

const PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** Запись «E4 F4:0.5 C3E3G3:2 r:1»: ноты, длительность в четвертях (по умолчанию 1). */
function parse(src: string, h: Hand, out: { q: number; dq: number; p: number; h: Hand }[]) {
  let q = 0;
  for (const tok of src.replaceAll('|', ' ').split(/\s+/).filter(Boolean)) {
    const [body, len] = tok.split(':');
    const dq = len ? parseFloat(len) : 1;
    if (body !== 'r') for (const m of body.matchAll(/([A-G])(#|b)?(\d)/g))
      out.push({ q, dq, h, p: 12 * (+m[3] + 1) + PC[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) });
    q += dq;
  }
  return q;
}
interface Def { id: string; title: string; author: string; bpm: number; key: number; sig: [number, number]; pickup?: number; rh: string; lh: string }

const elise = 'E5:.25 D#5:.25 E5:.25 B4:.25 D5:.25 C5:.25 | A4:.5 r:.25 C4:.25 E4:.25 A4:.25 | B4:.5 r:.25 E4:.25 G#4:.25 B4:.25 | C5:.5 r:.25 E4:.25 E5:.25 D#5:.25 | E5:.25 D#5:.25 E5:.25 B4:.25 D5:.25 C5:.25 | A4:.5 r:.25 C4:.25 E4:.25 A4:.25 | B4:.5 r:.25 E4:.25 C5:.25 B4:.25 |';
const eliseL = 'r:1.5 | A2:.25 E3:.25 A3:.25 r:.75 | E2:.25 E3:.25 G#3:.25 r:.75 | A2:.25 E3:.25 A3:.25 r:.75 | r:1.5 | A2:.25 E3:.25 A3:.25 r:.75 | E2:.25 E3:.25 G#3:.25 r:.75 |';
const minA = 'D5 G4:.5 A4:.5 B4:.5 C5:.5 | D5 G4 G4 | E5 C5:.5 D5:.5 E5:.5 F#5:.5 | G5 G4 G4 | C5 D5:.5 C5:.5 B4:.5 A4:.5 | B4 C5:.5 B4:.5 A4:.5 G4:.5 |';
const prel = [['C4', 'E4', 'G4', 'C5', 'E5'], ['C4', 'D4', 'A4', 'D5', 'F5'], ['B3', 'D4', 'G4', 'D5', 'F5'], ['C4', 'E4', 'G4', 'C5', 'E5'], ['C4', 'E4', 'A4', 'E5', 'A5'], ['C4', 'D4', 'F#4', 'A4', 'D5'], ['B3', 'D4', 'G4', 'D5', 'G5'], ['B3', 'C4', 'E4', 'G4', 'C5'], ['A3', 'C4', 'E4', 'G4', 'C5'], ['D3', 'A3', 'D4', 'F#4', 'C5'], ['G3', 'B3', 'D4', 'G4', 'B4']];
const up = (o: number) => ['C', 'D', 'E', 'F', 'G', 'A', 'B'].map(n => n + o);
const scale = (o: number) => { const u = [...up(o), ...up(o + 1), 'C' + (o + 2)]; return [...u, ...u.slice(0, -1).reverse()].map((n, i, a) => n + (i === a.length - 1 ? ':2' : ':.5')).join(' '); };

const DEFS: Def[] = [
  {
    id: 'b-twinkle', title: 'Сияй, сияй, звёздочка', author: 'Народная', bpm: 90, key: 0, sig: [4, 4],
    rh: 'C4 C4 G4 G4 | A4 A4 G4:2 | F4 F4 E4 E4 | D4 D4 C4:2 | G4 G4 F4 F4 | E4 E4 D4:2 | G4 G4 F4 F4 | E4 E4 D4:2 | C4 C4 G4 G4 | A4 A4 G4:2 | F4 F4 E4 E4 | D4 D4 C4:2',
    lh: 'C3:2 E3:2 | F3:2 E3:2 | D3:2 C3:2 | G2:2 C3:2 | E3:2 D3:2 | C3:2 G2:2 | E3:2 D3:2 | C3:2 G2:2 | C3:2 E3:2 | F3:2 E3:2 | D3:2 C3:2 | G2:2 C3:2',
  },
  {
    id: 'b-ode', title: 'Ода к радости', author: 'Людвиг ван Бетховен', bpm: 100, key: 0, sig: [4, 4],
    rh: 'E4 E4 F4 G4 | G4 F4 E4 D4 | C4 C4 D4 E4 | E4:1.5 D4:.5 D4:2 | E4 E4 F4 G4 | G4 F4 E4 D4 | C4 C4 D4 E4 | D4:1.5 C4:.5 C4:2 | D4 D4 E4 C4 | D4 E4:.5 F4:.5 E4 C4 | D4 E4:.5 F4:.5 E4 D4 | C4 D4 G3:2 | E4 E4 F4 G4 | G4 F4 E4 D4 | C4 C4 D4 E4 | D4:1.5 C4:.5 C4:2',
    lh: 'C3:4 | G2:4 | C3:4 | G2:4 | C3:4 | G2:4 | C3:2 E3:2 | G2:2 C3:2 | G2:2 C3:2 | G2:2 C3:2 | G2:2 C3:2 | A2:2 G2:2 | C3:4 | G2:4 | C3:2 E3:2 | G2:2 C3:2',
  },
  {
    id: 'b-jingle', title: 'Джингл белс', author: 'Джеймс Пьерпонт', bpm: 130, key: 0, sig: [4, 4],
    rh: 'E4 E4 E4:2 | E4 E4 E4:2 | E4 G4 C4:1.5 D4:.5 | E4:4 | F4 F4 F4:1.5 F4:.5 | F4 E4 E4 E4:.5 E4:.5 | E4 D4 D4 E4 | D4:2 G4:2 | E4 E4 E4:2 | E4 E4 E4:2 | E4 G4 C4:1.5 D4:.5 | E4:4 | F4 F4 F4:1.5 F4:.5 | F4 E4 E4 E4:.5 E4:.5 | G4 G4 F4 D4 | C4:4',
    lh: 'C3 E3G3 C3 E3G3 | C3 E3G3 C3 E3G3 | C3 E3G3 C3 E3G3 | C3 E3G3 C3 E3G3 | F2 A2C3 F2 A2C3 | C3 E3G3 C3 E3G3 | D3 F#3A3 D3 F#3A3 | G2 B2D3 G2:2 | C3 E3G3 C3 E3G3 | C3 E3G3 C3 E3G3 | C3 E3G3 C3 E3G3 | C3 E3G3 C3 E3G3 | F2 A2C3 F2 A2C3 | C3 E3G3 C3 E3G3 | G2 B2D3 G2 B2D3 | C3E3G3:4',
  },
  {
    id: 'b-birthday', title: 'С днём рождения', author: 'Милдред и Пэтти Хилл', bpm: 105, key: 0, sig: [3, 4], pickup: 1,
    rh: 'G4:.75 G4:.25 | A4 G4 C5 | B4:2 G4:.75 G4:.25 | A4 G4 D5 | C5:2 G4:.75 G4:.25 | G5 E5 C5 | B4 A4 F5:.75 F5:.25 | E5 C5 D5 | C5:3',
    lh: 'r | C3 E3G3 E3G3 | G2 D3F3 D3F3 | G2 D3F3 D3F3 | C3 E3G3 E3G3 | C3 E3G3 E3G3 | F2 C3A3 C3A3 | G2 E3G3 F3G3 | C3E3G3:3',
  },
  { id: 'b-scale', title: 'Гамма до мажор, две октавы', author: 'Упражнение', bpm: 80, key: 0, sig: [4, 4], rh: scale(4), lh: scale(2) },
  {
    id: 'b-minuet', title: 'Менуэт соль мажор', author: 'Кристиан Петцольд', bpm: 112, key: 1, sig: [3, 4],
    rh: minA + 'F#4 G4:.5 A4:.5 B4:.5 G4:.5 | A4:3 |' + minA + 'A4 B4:.5 A4:.5 G4:.5 F#4:.5 | G4:3',
    lh: 'G3B3D4:2 A3 | B3:3 | C4:3 | B3:3 | A3:3 | G3:3 | D4 B3 G3 | D4 D3:.5 C4:.5 B3:.5 A3:.5 | B3:2 A3 | G3 B3 G3 | C4:3 | B3 C4:.5 B3:.5 A3:.5 G3:.5 | A3:2 F#3 | G3:2 B3 | C4 D4 D3 | G3:2 G2',
  },
  {
    id: 'b-elise', title: 'К Элизе, главная тема', author: 'Людвиг ван Бетховен', bpm: 68, key: 0, sig: [3, 8], pickup: 0.5,
    rh: 'E5:.25 D#5:.25 |' + elise + 'A4:.5 r:.5 E5:.25 D#5:.25 |' + elise + 'A4:1.5',
    lh: 'r:.5 |' + eliseL + 'A2:.25 E3:.25 A3:.25 r:.75 |' + eliseL + 'A2:.25 E3:.25 A3:1',
  },
  {
    id: 'b-prelude', title: 'Прелюдия до мажор, начало', author: 'Иоганн Себастьян Бах', bpm: 66, key: 0, sig: [4, 4],
    rh: prel.map(c => (`r:.5 ${[2, 3, 4, 2, 3, 4].map(i => c[i] + ':.25').join(' ')} `).repeat(2)).join('|') + '| E4G4C5:4',
    lh: prel.map(c => `${c[0]}:.25 ${c[1]}:1.75 `.repeat(2)).join('|') + '| C3:4',
  },
];

export const builtins: Song[] = DEFS.map((d, i) => {
  const raw: { q: number; dq: number; p: number; h: Hand }[] = [];
  const endQ = Math.max(parse(d.rh, 0, raw), parse(d.lh, 1, raw));
  let bars: Bar[] = makeBars([{ q: 0, num: d.sig[0], den: d.sig[1] }], endQ - (d.pickup ?? 0));
  if (d.pickup) bars = [{ q: 0, num: d.sig[0], den: d.sig[1] }, ...bars.map(b => ({ ...b, q: b.q + d.pickup! }))];
  const last = bars[bars.length - 1];
  const beats = Array.from({ length: Math.ceil(last.q + last.num * 4 / last.den) + 1 }, (_, k) => k * 60 / d.bpm);
  const notes: Note[] = sortNotes(raw.map(r => {
    const t = tAt(beats, r.q);
    return { t, d: (tAt(beats, r.q + r.dq) - t) * 0.94, p: r.p, h: r.h, v: (r.h ? 0.5 : 0.68) + (Math.abs(r.q - Math.round(r.q)) < 0.01 ? 0.05 : 0) };
  }));
  return { id: d.id, title: d.title, author: d.author, kind: 'builtin', notes, beats, bars, key: d.key, duration: songEnd(notes), addedAt: -i };
});
