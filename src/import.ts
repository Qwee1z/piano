import { Midi } from '@tonejs/midi';
import type { Note, Song, Bar, Hand } from './types';
import { splitHands, trackBeats, detectKey, makeBars, songEnd, sortNotes, uid, MAJOR } from './music';

export class ImportError extends Error {}
export interface TrackInfo { i: number; name: string; count: number; lo: number; hi: number; piano: boolean }
export type PickTracks = (tracks: TrackInfo[]) => Promise<number[] | null>;
export const baseName = (n: string) => n.replace(/\.[^.]+$/, '').replaceAll('_', ' ').trim() || 'Без названия';
export const inRange = (p: number) => p >= 21 && p <= 108;

/** Убирает повторы одной клавиши, которые накладываются друг на друга. */
export function dedupe(notes: Note[]) {
  sortNotes(notes);
  const last = new Map<number, Note>(), out: Note[] = [];
  for (const n of notes) {
    const l = last.get(n.p);
    if (l) {
      if (n.t - l.t < 0.03) { l.d = Math.max(l.d, n.d); l.v = Math.max(l.v, n.v); continue; }
      if (l.t + l.d > n.t - 0.01) l.d = Math.max(0.03, n.t - l.t - 0.02);
    }
    last.set(n.p, n); out.push(n);
  }
  return out;
}
export function finish(s: Omit<Song, 'id' | 'addedAt' | 'duration'>): Song {
  s.notes = dedupe(s.notes);
  if (!s.notes.length) throw new ImportError('В файле не нашлось ни одной ноты в диапазоне пианино.');
  return { ...s, id: uid(), addedAt: Date.now(), duration: songEnd(s.notes) };
}

export async function importMidi(buf: ArrayBuffer, name: string, pick: PickTracks): Promise<Song> {
  let m: Midi;
  try { m = new Midi(buf); } catch { throw new ImportError('Файл повреждён или это не MIDI.'); }
  const ppq = m.header.ppq;
  const tr = m.tracks.map((t, i) => ({ t, i })).filter(x => x.t.notes.length && !x.t.instrument.percussion);
  if (!tr.length) throw new ImportError('В этом MIDI нет мелодических дорожек.');
  let use = tr;
  if (tr.length > 2) {
    const ids = await pick(tr.map(x => {
      const ps = x.t.notes.map(n => n.midi);
      return {
        i: x.i, name: x.t.name || x.t.instrument.name || 'Дорожка ' + (x.i + 1), count: ps.length,
        lo: ps.reduce((a, b) => Math.min(a, b)), hi: ps.reduce((a, b) => Math.max(a, b)), piano: x.t.instrument.number < 8,
      };
    }));
    if (!ids) throw new ImportError('');
    use = tr.filter(x => ids.includes(x.i));
  }
  const avg = (x: typeof tr[0]) => x.t.notes.reduce((s, n) => s + n.midi, 0) / x.t.notes.length;
  const two = use.length === 2 && Math.abs(avg(use[0]) - avg(use[1])) > 4;
  const right = two ? (avg(use[0]) > avg(use[1]) ? use[0] : use[1]) : null;
  const notes: Note[] = [];
  for (const x of use) for (const n of x.t.notes) if (inRange(n.midi))
    notes.push({ t: n.time, d: Math.max(0.04, n.duration), p: n.midi, v: n.velocity || 0.6, h: (x === right ? 0 : 1) as Hand });
  if (!two) splitHands(notes);
  const endQ = Math.ceil(use.reduce((a, x) => x.t.notes.reduce((b, n) => Math.max(b, (n.ticks + n.durationTicks) / ppq), a), 1) - 0.05);
  const bars: Bar[] = makeBars(m.header.timeSignatures.map(s => ({ q: s.ticks / ppq, num: s.timeSignature[0], den: s.timeSignature[1] })), endQ);
  const last = bars[bars.length - 1], total = Math.ceil(last.q + last.num * 4 / last.den);
  const beats = Array.from({ length: total + 1 }, (_, i) => m.header.ticksToSeconds(i * ppq));
  let key = detectKey(notes);
  const k = MAJOR.indexOf(m.header.keySignatures[0]?.key ?? '');
  // В большинстве MIDI «до мажор» стоит по умолчанию, поэтому ему верим меньше, чем самим нотам.
  if (k >= 0 && k !== 7) key = k - 7;
  const named = m.name && !/^(untitled|track|piano|right|left|new|midi)/i.exec(m.name) && !/[^\x20-\x7e\u0400-\u04ff]/.exec(m.name);
  return finish({ title: named ? m.name.trim() : baseName(name), kind: 'midi', notes, beats, bars, key });
}

export async function importAudio(file: Blob, name: string, progress: (p: number, label: string) => void, sens = 0.12, cancelled: () => boolean = () => false): Promise<Song> {
  progress(0, 'Читаю звук');
  const ctx = new OfflineAudioContext(1, 1, 44100);
  let a: AudioBuffer;
  try { a = await ctx.decodeAudioData(await file.arrayBuffer()); } catch { throw new ImportError('Не удалось прочитать звук. Подойдут MP3, WAV, FLAC, OGG, M4A и видео MP4.'); }
  if (a.duration > 15 * 60) throw new ImportError('Запись длиннее 15 минут. Обрежьте её до одной композиции.');
  const oc = new OfflineAudioContext(1, Math.ceil(a.duration * 22050), 22050);
  const src = oc.createBufferSource(); src.buffer = a; src.connect(oc.destination); src.start();
  const mono = (await oc.startRendering()).getChannelData(0);
  let pk = 0; for (const x of mono) pk = Math.max(pk, Math.abs(x));
  if (pk < 1e-4) throw new ImportError('В записи тишина.');
  for (let i = 0; i < mono.length; i++) mono[i] *= 0.9 / pk;
  progress(0.02, 'Готовлю распознавание, в первый раз это до минуты');
  const { transcribe } = await import('./transcribe');
  const raw = await transcribe(mono, sens, p => { if (cancelled()) throw new ImportError(''); if (p > 0) progress(0.03 + p * 0.92, 'Слушаю и записываю ноты'); });
  progress(0.96, 'Расставляю такты и руки');
  await new Promise(r => setTimeout(r, 30));
  let notes: Note[] = sortNotes(raw.filter(n => inRange(n.p) && n.d > 0.05).map(n => ({ ...n, h: 0 as Hand })));
  // Призвуки-обертоны: тихая нота через октаву-две над громкой, начавшейся в тот же миг.
  const ghost = (n: Note, o: Note) => [12, 19, 24, 28].includes(n.p - o.p) && n.v < o.v * 0.55;
  notes = notes.filter((n, i) => {
    for (let j = i - 1; j >= 0 && n.t - notes[j].t < 0.05; j--) if (ghost(n, notes[j])) return false;
    for (let j = i + 1; j < notes.length && notes[j].t - n.t < 0.05; j++) if (ghost(n, notes[j])) return false;
    return true;
  });
  if (notes.length < 3) throw new ImportError('Не расслышал нот. Лучше всего распознаётся запись одного пианино без голоса и ударных.');
  const mx = notes.reduce((m, n) => Math.max(m, n.v), 0);
  for (const n of notes) n.v = Math.min(1, 0.3 + 0.6 * n.v / mx);
  notes = dedupe(notes);
  splitHands(notes);
  const { beats, bars } = trackBeats(notes);
  progress(1, 'Готово');
  return { ...finish({ title: baseName(name), kind: 'audio', notes, beats, bars, key: detectKey(notes) }), audio: file };
}

export function songFromRecording(notes: Note[], title: string, pedal?: { t: number; on: boolean }[]): Song {
  const t0 = notes.reduce((m, n) => Math.min(m, n.t), Infinity) - 0.02;
  const ns = notes.map(n => ({ ...n, t: n.t - t0 }));
  splitHands(ns);
  const { beats, bars } = trackBeats(ns);
  return { ...finish({ title, kind: 'recording', notes: ns, beats, bars, key: detectKey(ns) }), pedal: pedal?.map(p => ({ ...p, t: Math.max(0, p.t - t0) })) };
}

export function exportMidi(song: Song, notes = song.notes): Uint8Array {
  const m = new Midi();
  const ppq = m.header.ppq, t0 = song.beats[0];
  // Темп по долям, чтобы такты в файле совпали с тактами на экране.
  let bpm0 = 0;
  song.beats.slice(0, -1).forEach((b, i) => {
    const bpm = 60 / Math.max(0.05, song.beats[i + 1] - b);
    if (Math.abs(bpm - bpm0) > 0.01) m.header.tempos.push({ ticks: i * ppq, bpm });
    bpm0 = bpm;
  });
  let prev = '';
  for (const b of song.bars) {
    const k = b.num + ':' + b.den;
    if (k !== prev) m.header.timeSignatures.push({ ticks: Math.round(b.q * ppq), timeSignature: [b.num, b.den] });
    prev = k;
  }
  m.header.keySignatures.push({ ticks: 0, key: MAJOR[song.key + 7], scale: 'major' });
  m.header.update();
  m.header.name = song.title.replace(/[^\x20-\x7e]/g, '').trim() || 'Piano';
  for (const h of [0, 1]) {
    const tr = m.addTrack(); tr.name = h ? 'Left' : 'Right'; tr.channel = h;
    for (const n of notes) if (n.h === h) tr.addNote({ midi: n.p, time: Math.max(0, n.t - t0), duration: n.d, velocity: n.v });
    if (!h) for (const p of song.pedal ?? []) tr.addCC({ number: 64, value: p.on ? 1 : 0, time: Math.max(0, p.t - t0) });
  }
  return m.toArray();
}
