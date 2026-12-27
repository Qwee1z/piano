import { settings, onSettings } from './db';
import { midi } from './midiio';
import type { Note } from './types';

// Сэмплы рояля Yamaha C5 (Salamander Grand Piano, Alexander Holm, CC BY 3.0): по одному на каждые три полутона.
const NAMES = ['C', 'Cs', 'D', 'Ds', 'E', 'F', 'Fs', 'G', 'Gs', 'A', 'As', 'B'];
const ROOTS = Array.from({ length: 30 }, (_, i) => 21 + i * 3);
interface Voice { p: number; src: AudioBufferSourceNode; g: GainNode; end: number; user: boolean; held: boolean }

function voice(ctx: BaseAudioContext, out: AudioNode, bufs: Map<number, AudioBuffer>, p: number, v: number, when: number) {
  const root = Math.max(21, Math.min(108, 21 + Math.round((p - 21) / 3) * 3));
  const buf = bufs.get(root); if (!buf) return null;
  const src = ctx.createBufferSource(); src.buffer = buf; src.playbackRate.value = 2 ** ((p - root) / 12);
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = Math.min(18000, 900 + 15000 * v * v + p * 25);
  const g = ctx.createGain(); g.gain.value = 0.12 + 0.95 * v ** 1.7;
  src.connect(lp).connect(g).connect(out); src.start(when);
  return { src, g };
}
function release(g: GainNode, src: AudioBufferSourceNode, at: number, tail = 0.12) {
  g.gain.setTargetAtTime(0, at, tail); src.stop(at + tail * 7);
}

class Synth {
  ctx = new AudioContext({ latencyHint: 'interactive' });
  master = this.ctx.createGain();
  bufs = new Map<number, AudioBuffer>();
  ready: Promise<void>;
  private voices: Voice[] = [];
  private pedal = false;
  constructor() {
    const comp = this.ctx.createDynamicsCompressor(); comp.threshold.value = -12; comp.ratio.value = 4;
    this.master.connect(comp).connect(this.ctx.destination);
    this.setVol(); onSettings(() => this.setVol());
    this.ready = Promise.all(ROOTS.map(async r => {
      const f = `piano/${NAMES[r % 12]}${Math.floor(r / 12) - 1}.mp3`;
      const b = await (await fetch(new URL(f, document.baseURI))).arrayBuffer();
      this.bufs.set(r, await this.ctx.decodeAudioData(b));
    })).then(() => undefined);
    this.ready.catch(() => console.error('Не загрузились звуки рояля'));
  }
  private setVol() { this.master.gain.value = settings.volume ** 1.5; }
  /** Планшет свернул приложение: звук замолкает, а не доигрывает в фоне. */
  sleep() { this.stopAuto(); void this.ctx.suspend(); }
  resume() { if (this.ctx.state !== 'running') void this.ctx.resume(); }

  /** Нота с известной длиной (аккомпанемент, демонстрация). */
  play(p: number, v: number, delay: number, dur: number) {
    const t = this.ctx.currentTime + Math.max(0, delay);
    const x = voice(this.ctx, this.master, this.bufs, p, v, t); if (!x) return;
    release(x.g, x.src, t + dur);
    this.voices = this.voices.filter(o => o.end > this.ctx.currentTime);
    this.voices.push({ p, ...x, end: t + dur + 1, user: false, held: false });
  }
  on(p: number, v: number) {
    this.resume(); this.off(p, true);
    const x = voice(this.ctx, this.master, this.bufs, p, v, this.ctx.currentTime);
    if (x) this.voices.push({ p, ...x, end: Infinity, user: true, held: true });
  }
  off(p: number, force = false) {
    for (const o of this.voices) if (o.user && o.p === p && o.end === Infinity) {
      o.held = false;
      if (!this.pedal || force) { o.end = this.ctx.currentTime + 1; release(o.g, o.src, this.ctx.currentTime); }
    }
  }
  setPedal(on: boolean) { this.pedal = on; if (!on) for (const o of this.voices) if (o.user && !o.held && o.end === Infinity) { o.end = this.ctx.currentTime + 1; release(o.g, o.src, this.ctx.currentTime); } }
  /** Обрывает аккомпанемент; то, что держит сам играющий, не трогает. */
  stopAuto() {
    const t = this.ctx.currentTime;
    for (const o of this.voices) if (!o.user && o.end > t) { o.g.gain.cancelScheduledValues(t); o.g.gain.setTargetAtTime(0, t, 0.03); o.src.stop(t + 0.25); o.end = t; }
  }
  click(delay: number, accent: boolean) {
    const t = this.ctx.currentTime + Math.max(0, delay), o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'triangle'; o.frequency.value = accent ? 1760 : 1175;
    g.gain.setValueAtTime(accent ? 0.5 : 0.3, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + 0.07);
  }
  tone(kind: 'good' | 'bad') {
    const t = this.ctx.currentTime, o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = 'sine'; o.frequency.setValueAtTime(kind === 'good' ? 880 : 180, t); if (kind === 'good') o.frequency.setValueAtTime(1320, t + 0.07);
    g.gain.setValueAtTime(0.14, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.25); o.connect(g).connect(this.master); o.start(t); o.stop(t + 0.26);
  }
  /** Сводит ноты в WAV тем же роялем. */
  async renderWav(notes: Note[], pedal: { t: number; on: boolean }[] = []): Promise<Blob> {
    await this.ready;
    const end = notes.reduce((m, n) => Math.max(m, n.t + n.d), 0) + 3, sr = 44100;
    const oc = new OfflineAudioContext(2, Math.ceil(end * sr), sr);
    const m = oc.createGain(); m.gain.value = 0.6; const comp = oc.createDynamicsCompressor(); m.connect(comp).connect(oc.destination);
    // Ноты подключаем порциями перед звучанием и отключаем после: иначе каждая обсчитывается до конца песни.
    const STEP = 2, order = [...notes].sort((a, b) => a.t - b.t); let next = 0, live: { g: GainNode; end: number }[] = [];
    const add = (n: Note) => {
      const x = voice(oc, m, this.bufs, n.p, n.v, n.t); if (!x) return;
      let off = n.t + n.d;
      let down = false; for (const p of pedal) { if (p.t > off) break; down = p.on; }
      if (down) off = pedal.find(p => p.t > off && !p.on)?.t ?? end - 1;
      release(x.g, x.src, off); live.push({ g: x.g, end: off + 1 });
    };
    const feed = (t: number) => {
      for (const v of live) if (v.end < t) v.g.disconnect();
      live = live.filter(v => v.end >= t);
      while (next < order.length && order[next].t < t + STEP + 0.1) add(order[next++]);
    };
    feed(0);
    for (let t = STEP; t < end; t += STEP) void oc.suspend(t).then(() => { feed(t); return oc.resume(); });
    const b = await oc.startRendering(), L = b.getChannelData(0), R = b.getChannelData(1);
    const dv = new DataView(new ArrayBuffer(44 + L.length * 4));
    const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); dv.setUint32(4, 36 + L.length * 4, true); str(8, 'WAVEfmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true);
    dv.setUint32(24, sr, true); dv.setUint32(28, sr * 4, true); dv.setUint16(32, 4, true); dv.setUint16(34, 16, true); str(36, 'data'); dv.setUint32(40, L.length * 4, true);
    const s16 = (x: number) => Math.max(-1, Math.min(1, x)) * 32767;
    for (let i = 0; i < L.length; i++) { dv.setInt16(44 + i * 4, s16(L[i]), true); dv.setInt16(46 + i * 4, s16(R[i]), true); }
    return new Blob([dv.buffer], { type: 'audio/wav' });
  }
}
export const synth = new Synth();

/** Куда звучит аккомпанемент: динамики ноутбука или само пианино. */
export const player = {
  out() { return settings.output === 'laptop' ? null : midi.outputs().find(o => o.id === settings.output) ?? null; },
  play(p: number, v: number, delay: number, dur: number) {
    const o = this.out();
    if (!o) return synth.play(p, v, delay, dur);
    const t = performance.now() + Math.max(0, delay) * 1000;
    o.send([0x90, p, Math.max(1, Math.round(v * settings.volume * 127))], t);
    o.send([0x80, p, 0], t + Math.max(30, dur * 1000 - 5));
  },
  stop() {
    synth.stopAuto();
    const o = this.out() as (MIDIOutput & { clear?: () => void }) | null;
    if (o) { o.clear?.(); for (let p = 21; p <= 108; p++) o.send([0x80, p, 0]); o.send([0xb0, 123, 0]); }
  },
};
/** Свои нажатия озвучиваем, только если пианино не звучит само. */
export const echoOn = (src: string) => settings.echo === 'on' || (settings.echo === 'auto' && src !== 'midi');
