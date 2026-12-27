/** Связь с оболочкой для планшета (android/src). На ноутбуке этот файл ничего не делает. */
interface Bridge {
  midiStart(): void;
  midiSend(id: string, hex: string, delayMs: number): void;
  midiFlush(id: string): void;
  saveBegin(): boolean;
  saveChunk(b64: string): boolean;
  saveEnd(name: string, type: string): boolean;
}
const w = window as unknown as {
  Android?: Bridge;
  __midi?: { state(l: { id: string; name: string; dir: 'in' | 'out' }[] | null): void; data(id: string, age: number, b: number[]): void };
  __saved?: (ok: boolean | null) => void; __back?: () => boolean; __shown?: (on: boolean) => void;
};
const A = w.Android;
export const isTablet = !!A;
/** Слово для подписей: «ноутбук» или «планшет» в нужном падеже. */
export const device = isTablet ? { gen: 'планшета', prep: 'планшете', acc: 'планшет' } : { gen: 'ноутбука', prep: 'ноутбуке', acc: 'ноутбук' };

/** Делит поток байтов на отдельные сообщения: Android может прислать несколько нот одним куском или разрезать сообщение. */
export function splitter() {
  let st = 0, buf: number[] = [];
  return (bytes: number[]) => {
    const out: number[][] = [];
    for (const b of bytes) {
      if (b >= 0xf8) continue;
      if (b >= 0x80) { st = b < 0xf0 ? b : 0; buf = []; continue; }
      if (!st) continue; // данные SysEx
      buf.push(b);
      const need = (st & 0xe0) === 0xc0 ? 1 : 2;
      if (buf.length === need) { out.push([st, ...buf]); buf = []; }
    }
    return out;
  };
}

interface Port { id: string; name: string; state: string }
interface In extends Port { onmidimessage: ((e: MIDIMessageEvent) => void) | null; split: ReturnType<typeof splitter> }
/** То же, что navigator.requestMIDIAccess в браузере, но через мост. */
export function androidMidi(): Promise<MIDIAccess> {
  const inputs = new Map<string, In>(), outputs = new Map<string, Port>();
  const acc = { inputs, outputs, onstatechange: null as (() => void) | null };
  return new Promise((res, rej) => {
    w.__midi = {
      state(l) {
        if (!l) return rej(new Error('MIDI'));
        for (const m of [inputs, outputs]) for (const p of m.values()) p.state = 'disconnected';
        for (const { id, name, dir } of l) {
          const old = dir === 'in' ? inputs.get(id) : outputs.get(id);
          if (old) { old.state = 'connected'; continue; }
          if (dir === 'in') inputs.set(id, { id, name, state: 'connected', onmidimessage: null, split: splitter() });
          else outputs.set(id, Object.assign({ id, name, state: 'connected' }, {
            send: (d: Iterable<number>, t = 0) => A!.midiSend(id, [...d].map(x => x.toString(16).padStart(2, '0')).join(''), t ? Math.max(0, t - performance.now()) : 0),
            clear: () => A!.midiFlush(id),
          }));
        }
        res(acc as unknown as MIDIAccess); acc.onstatechange?.();
      },
      data(id, age, b) {
        const i = inputs.get(id); if (!i) return;
        for (const m of i.split(b)) i.onmidimessage?.({ data: new Uint8Array(m), timeStamp: performance.now() - age } as MIDIMessageEvent);
      },
    };
    A!.midiStart();
  });
}

/** Сохраняет файл через системное окно Android. true — сохранён, null — передумали. */
export async function saveFile(b: Blob, name: string): Promise<boolean | null> {
  if (!A!.saveBegin()) return false;
  const STEP = 3 << 18;
  for (let i = 0; i < b.size; i += STEP) {
    const url = await new Promise<string>((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result as string); r.onerror = () => no(r.error); r.readAsDataURL(b.slice(i, i + STEP)); });
    if (!A!.saveChunk(url.slice(url.indexOf(',') + 1))) return false;
  }
  return new Promise(res => { w.__saved = res; if (!A!.saveEnd(name, b.type || 'application/octet-stream')) res(false); });
}

/** Кнопка «Назад» (вернуть true, если обработали сами) и уход в фон. */
export function onShell(back: () => boolean, shown: (on: boolean) => void) { w.__back = back; w.__shown = shown; }
