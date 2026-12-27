import type { Song, Session } from './types';

let dbp: Promise<IDBDatabase> | null = null;
function open() {
  return dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('panpiano', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('songs', { keyPath: 'id' });
      r.result.createObjectStore('sessions', { keyPath: 'id', autoIncrement: true });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function run<T>(store: string, mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((res, rej) => {
    const tx = db.transaction(store, mode);
    const rq = f(tx.objectStore(store));
    tx.oncomplete = () => res(rq.result);
    tx.onerror = tx.onabort = () => rej(tx.error ?? rq.error);
  });
}
export const db = {
  /** Скрытые песни не показываем: их содержимое уже очищено. */
  songs: async () => (await run<(Song & { hidden?: boolean })[]>('songs', 'readonly', s => s.getAll())).filter(x => !x.hidden),
  putSong: (x: Song) => run('songs', 'readwrite', s => s.put(x)),
  /** Убирает песню из репертуара: на её месте остаётся пустая метка без нот и звука. */
  hideSong: (id: string) => run('songs', 'readwrite', s => s.put({ id, hidden: true })),
  sessions: () => run<Session[]>('sessions', 'readonly', s => s.getAll()),
  addSession: (x: Session) => run('sessions', 'readwrite', s => s.add(x)),
};

export interface Settings {
  naming: 'ru' | 'en'; labels: boolean; keys: '88' | '76' | '61' | 'song'; sheet: boolean; fall: boolean;
  sheetNames: boolean; echo: 'auto' | 'on' | 'off'; output: string; input: string; volume: number;
  pcKeys: boolean; edgeKeys: boolean; window: 'soft' | 'normal' | 'strict';
}
const DEF: Settings = {
  naming: 'ru', labels: true, keys: '88', sheet: true, fall: true, sheetNames: false, echo: 'auto',
  output: 'laptop', input: 'all', volume: 0.8, pcKeys: true, edgeKeys: false, window: 'normal',
};
function load(): Settings {
  try { return { ...DEF, ...JSON.parse(localStorage.getItem('settings') || '{}') }; } catch { return { ...DEF }; }
}
export const settings: Settings = load();
let subs: (() => void)[] = [];
export function setSetting<K extends keyof Settings>(k: K, v: Settings[K]) {
  settings[k] = v; localStorage.setItem('settings', JSON.stringify(settings)); subs.forEach(f => f());
}
export const onSettings = (f: () => void) => { subs.push(f); return () => { subs = subs.filter(x => x !== f); }; };
