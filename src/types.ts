/** Рука: 0 — правая, 1 — левая. */
export type Hand = 0 | 1;
export interface Note { t: number; d: number; p: number; v: number; h: Hand }
export interface Bar { q: number; num: number; den: number }
export type SongKind = 'builtin' | 'midi' | 'xml' | 'audio' | 'recording';
export interface Song {
  id: string; title: string; author?: string; kind: SongKind;
  notes: Note[];
  /** Время (сек) каждой целой четверти: beats[i] соответствует i четвертям от начала. */
  beats: number[];
  bars: Bar[];
  /** Тональность: число диезов (+) или бемолей (−). */
  key: number;
  duration: number;
  addedAt: number;
  audio?: Blob;
  pedal?: { t: number; on: boolean }[];
}
export interface Session {
  id?: number; songId: string; title: string; at: number; mode: string; hands: string; level: string;
  acc: number; hits: number; wrong: number; missed: number; combo: number; secs: number; rate: number;
}
export type NoteState = 'pending' | 'hit' | 'missed';
export interface PNote extends Note { id: number; state: NoteState; judged?: 'perfect' | 'good' | 'ok'; auto?: boolean }
