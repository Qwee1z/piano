import { settings } from './db';
import { isTablet, androidMidi } from './android';

export interface KeyEvent { on: boolean; p: number; v: number; at: number; src: 'midi' | 'pc' | 'mouse' }
type Sub = (e: KeyEvent) => void;

/** Связь с пианино по USB-MIDI плюс запасной ввод с клавиатуры компьютера и мышью. */
class MidiIO {
  access: MIDIAccess | null = null;
  error = '';
  pedal = false;
  /** Нажатые сейчас клавиши. */
  down = new Map<number, number>();
  lastSeen = 0;
  private subs: Sub[] = [];
  private pedals: ((on: boolean) => void)[] = [];
  private states: (() => void)[] = [];

  async start() {
    if (!isTablet && !navigator.requestMIDIAccess) { this.error = 'Эта система не поддерживает MIDI.'; return this.changed(); }
    try {
      this.access = await (isTablet ? androidMidi() : navigator.requestMIDIAccess({ sysex: false }));
      this.access.onstatechange = () => this.bind();
      this.bind();
    } catch { this.error = isTablet ? 'Этот планшет не умеет работать с MIDI-устройствами. Играть можно по клавишам на экране.' : 'Нет доступа к MIDI. Перезапустите приложение.'; this.changed(); }
  }
  private bind() {
    for (const i of this.access!.inputs.values()) i.onmidimessage = e => { if (settings.input === 'all' || settings.input === i.id) this.message(e); };
    // Кабель выдернули с зажатой клавишей: отпускаем всё, чтобы ноты не «залипли».
    if (!this.inputs().length) for (const [p, v] of this.down) if (v > 0) this.emit({ on: false, p, v: 0, at: performance.now(), src: 'midi' });
    this.changed();
  }
  private message(e: MIDIMessageEvent) {
    const d = e.data; if (!d || d[0] >= 0xf0) return; // служебные байты Yamaha (Active Sensing, Clock)
    const cmd = d[0] & 0xf0, at = e.timeStamp || performance.now();
    this.lastSeen = at;
    if (cmd === 0x90 && d[2] > 0) {
      // В режиме Dual/Split пианино шлёт одну клавишу сразу по двум каналам.
      if (!this.down.get(d[1])) this.emit({ on: true, p: d[1], v: d[2] / 127, at, src: 'midi' });
    } else if (cmd === 0x80 || cmd === 0x90) {
      if (this.down.get(d[1])) this.emit({ on: false, p: d[1], v: 0, at, src: 'midi' });
    } else if (cmd === 0xb0 && d[1] === 64) {
      const on = d[2] >= 64;
      if (on !== this.pedal) { this.pedal = on; this.pedals.forEach(f => f(on)); }
    }
  }
  emit(e: KeyEvent) { this.down.set(e.p, e.on ? e.v : 0); for (const f of this.subs) f(e); }
  isDown(p: number) { return !!this.down.get(p); }
  held() { return [...this.down].filter(x => x[1] > 0).map(x => x[0]).sort((a, b) => a - b); }
  inputs() { return this.access ? [...this.access.inputs.values()].filter(i => i.state === 'connected') : []; }
  outputs() { return this.access ? [...this.access.outputs.values()].filter(i => i.state === 'connected' && !/wavetable|mapper/i.exec(i.name ?? '')) : []; }
  get connected() { return this.inputs().length > 0; }
  private changed() { this.states.forEach(f => f()); }
  onKey(f: Sub) { this.subs.push(f); return () => { this.subs = this.subs.filter(x => x !== f); }; }
  onPedal(f: (on: boolean) => void) { this.pedals.push(f); }
  onState(f: () => void) { this.states.push(f); }
}
export const midi = new MidiIO();

// Два ряда клавиш компьютера: Z…M — с «до» малой октавы + 1, Q…P — октавой выше.
const PCMAP: Record<string, number> = {};
['KeyZ', 'KeyS', 'KeyX', 'KeyD', 'KeyC', 'KeyV', 'KeyG', 'KeyB', 'KeyH', 'KeyN', 'KeyJ', 'KeyM'].forEach((k, i) => PCMAP[k] = 48 + i);
['KeyQ', 'Digit2', 'KeyW', 'Digit3', 'KeyE', 'KeyR', 'Digit5', 'KeyT', 'Digit6', 'KeyY', 'Digit7', 'KeyU', 'KeyI', 'Digit9', 'KeyO', 'Digit0', 'KeyP'].forEach((k, i) => PCMAP[k] = 60 + i);
export function initPcKeys() {
  const typing = (e: Event) => e.target instanceof HTMLElement && !!e.target.closest('input:not([type=range]):not([type=checkbox]), select, textarea');
  addEventListener('keydown', e => {
    const p = PCMAP[e.code];
    if (p === undefined || !settings.pcKeys || e.repeat || e.ctrlKey || e.altKey || e.metaKey || typing(e) || midi.isDown(p)) return;
    midi.emit({ on: true, p, v: 0.65, at: performance.now(), src: 'pc' });
  });
  addEventListener('keyup', e => { const p = PCMAP[e.code]; if (p !== undefined && midi.isDown(p)) midi.emit({ on: false, p, v: 0, at: performance.now(), src: 'pc' }); });
  addEventListener('blur', () => { if (!midi.connected) for (const p of midi.held()) midi.emit({ on: false, p, v: 0, at: performance.now(), src: 'pc' }); });
}
