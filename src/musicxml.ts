import { unzipSync, strFromU8 } from 'fflate';
import type { Song, Bar, Hand } from './types';
import { splitHands, detectKey, tAt } from './music';
import { ImportError, baseName, inRange, finish } from './import';

const num = (e: Element | null | undefined, d = 0) => { const v = parseFloat(e?.textContent ?? ''); return isNaN(v) ? d : v; };
const xml = (s: string) => new DOMParser().parseFromString(s, 'text/xml');

function readText(buf: ArrayBuffer) {
  const u8 = new Uint8Array(buf);
  if (u8[0] !== 0x50 || u8[1] !== 0x4b)
    return new TextDecoder(u8[0] === 0xff ? 'utf-16le' : u8[0] === 0xfe ? 'utf-16be' : 'utf-8').decode(buf);
  // .mxl — это zip, внутри которого лежит обычный MusicXML
  const z = unzipSync(u8);
  const box = Object.keys(z).find(k => k.endsWith('container.xml'));
  const root = box ? xml(strFromU8(z[box])).querySelector('rootfile')?.getAttribute('full-path') ?? '' : '';
  const f = z[root] ?? z[Object.keys(z).find(k => /\.(xml|musicxml)$/i.exec(k) && k !== box) ?? ''];
  if (!f) throw new ImportError('Внутри MXL нет нот.');
  return strFromU8(f);
}

/** Порядок тактов с учётом реприз и вольт. */
export function playOrder(ms: Element[]) {
  const order: number[] = [];
  let start = 0, pass = 1;
  for (let i = 0; i < ms.length && order.length < 4000;) {
    const m = ms[i];
    if (m.querySelector('barline > repeat[direction="forward"]') && start !== i) { start = i; pass = 1; }
    const ending = m.querySelector('barline > ending[type="start"]')?.getAttribute('number');
    if (ending && !ending.split(/[ ,]+/).map(Number).includes(pass)) {
      let j = i;
      while (j < ms.length - 1 && !ms[j].querySelector('barline > ending[type="stop"], barline > ending[type="discontinue"]')) j++;
      i = j + 1; continue;
    }
    order.push(i);
    const back = m.querySelector('barline > repeat[direction="backward"]');
    if (back) {
      const times = parseInt(back.getAttribute('times') ?? '2') || 2;
      if (pass < times) { pass++; i = start; continue; }
      if (!ms[i + 1]?.querySelector('barline > ending[type="start"]')) { pass = 1; start = i + 1; }
    }
    i++;
  }
  return order;
}

export function importXml(buf: ArrayBuffer, name: string): Song {
  const doc = xml(readText(buf));
  const parts = [...doc.querySelectorAll('score-partwise > part')];
  if (!parts.length) throw new ImportError('Не удалось прочитать MusicXML. Нужен файл вида score-partwise, его сохраняют MuseScore, Sibelius и Finale.');
  const piano = parts.find(p => p.querySelector('note > staff, attributes > staves')) ?? null;
  const use = piano ? [piano] : parts.slice(0, 2);
  const order = playOrder([...use[0].querySelectorAll(':scope > measure')]);

  type Q = { q: number; dq: number; p: number; v: number; h: Hand };
  const qs: Q[] = [], bars: Bar[] = [], tempos: { q: number; bpm: number }[] = [];
  let key: number | null = null;
  use.forEach((part, pi) => {
    const ms = [...part.querySelectorAll(':scope > measure')];
    // Атрибуты действуют «вперёд», собираем их в исходном порядке.
    let div = 1, n = 4, d = 4, transpose = 0;
    const st = ms.map(m => {
      for (const a of m.querySelectorAll(':scope > attributes')) {
        div = num(a.querySelector('divisions'), div);
        n = num(a.querySelector('time > beats'), n); d = num(a.querySelector('time > beat-type'), d);
        transpose = num(a.querySelector('transpose > chromatic'), transpose);
        const f = a.querySelector('key > fifths'); if (f && key === null) key = num(f);
      }
      return { div, n, d, transpose };
    });
    const ties = new Map<string, Q | null>();
    let q0 = 0;
    order.forEach((src, oi) => {
      const m = ms[src]; if (!m) return;
      const s = st[src];
      if (pi) q0 = bars[oi]?.q ?? q0;
      let pos = 0, max = 0, lastOn = 0, vel = 0.65;
      for (const el of m.children) {
        const dur = num(el.querySelector(':scope > duration')) / s.div;
        if (el.tagName === 'backup') pos -= dur;
        else if (el.tagName === 'forward') pos += dur;
        else if (el.tagName === 'direction' || el.tagName === 'sound') {
          const snd = el.tagName === 'sound' ? el : el.querySelector('sound');
          const bpm = parseFloat(snd?.getAttribute('tempo') ?? '');
          if (bpm > 0 && !pi) tempos.push({ q: q0 + pos, bpm });
          else if (!pi && el.querySelector('metronome > per-minute')) {
            const u = el.querySelector('metronome > beat-unit')?.textContent ?? 'quarter', dot = el.querySelector('metronome > beat-unit-dot') ? 1.5 : 1;
            const b = num(el.querySelector('metronome > per-minute')) * (({ half: 2, quarter: 1, eighth: 0.5 } as Record<string, number>)[u] ?? 1) * dot;
            if (b > 0) tempos.push({ q: q0 + pos, bpm: b });
          }
          const dyn = parseFloat(snd?.getAttribute('dynamics') ?? ''); if (dyn > 0) vel = Math.min(1, dyn * 0.9 / 127);
        } else if (el.tagName === 'note') {
          if (el.querySelector(':scope > grace')) continue;
          const chord = !!el.querySelector(':scope > chord');
          const on = chord ? lastOn : pos;
          if (!chord) { lastOn = pos; pos += dur; }
          const pt = el.querySelector(':scope > pitch');
          if (pt) {
            const step = ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 } as Record<string, number>)[pt.querySelector('step')!.textContent!.trim()];
            const p = 12 * (num(pt.querySelector('octave')) + 1) + step + num(pt.querySelector('alter')) + s.transpose;
            const staff = piano ? num(el.querySelector(':scope > staff'), 1) : pi + 1;
            const tk = p + '_' + staff;
            const types = [...el.querySelectorAll(':scope > tie')].map(t => t.getAttribute('type'));
            const open = ties.get(tk);
            if (types.includes('stop') && open) { open.dq = q0 + on + dur - open.q; if (!types.includes('start')) ties.set(tk, null); }
            else if (inRange(p)) {
              const x: Q = { q: q0 + on, dq: dur, p, v: vel, h: (staff >= 2 ? 1 : 0) as Hand };
              qs.push(x); if (types.includes('start')) ties.set(tk, x);
            }
          }
        }
        max = Math.max(max, pos);
      }
      if (!pi) { bars.push({ q: q0, num: s.n, den: s.d }); q0 += max > 0 ? max : s.n * 4 / s.d; }
    });
  });
  if (!qs.length) throw new ImportError('В этом файле нет нот.');
  if (!tempos.length || tempos[0].q > 0) tempos.unshift({ q: 0, bpm: tempos[0]?.bpm ?? 100 });
  tempos.sort((a, b) => a.q - b.q);
  const last = bars[bars.length - 1], total = Math.ceil(last.q + last.num * 4 / last.den);
  const sec = (q: number) => {
    let t = 0;
    for (let i = 0; i < tempos.length; i++) { const a = tempos[i], e = tempos[i + 1]?.q ?? Infinity; if (q <= a.q) break; t += (Math.min(q, e) - a.q) * 60 / a.bpm; }
    return t;
  };
  const beats = Array.from({ length: total + 1 }, (_, i) => sec(i));
  const notes = qs.map(x => { const t = tAt(beats, x.q); return { t, d: Math.max(0.05, (tAt(beats, x.q + x.dq) - t) * 0.96), p: x.p, v: x.v, h: x.h }; });
  if (!notes.some(n => n.h === 1)) splitHands(notes);
  const title = doc.querySelector('work > work-title')?.textContent?.trim() || doc.querySelector('movement-title')?.textContent?.trim() || baseName(name);
  const author = doc.querySelector('identification > creator[type="composer"]')?.textContent?.trim();
  return finish({ title, author, kind: 'xml', notes, beats, bars, key: key ?? detectKey(notes) });
}
