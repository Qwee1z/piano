import { Renderer, Stave, StaveNote, Voice, Formatter, Accidental } from 'vexflow';
import { h, seg, icon, type View } from './ui';
import { Stage } from './stage';
import { midi } from './midiio';
import { synth, echoOn } from './synth';
import { db } from './db';
import { isBlack, noteName, spell } from './music';

type Drill = 'read' | 'ear' | 'chord';
type Clef = 'treble' | 'bass' | 'both';
const CHORDS: [string, number[]][] = [['', [0, 4, 7]], ['m', [0, 3, 7]]];
const ROOTS = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

/** Три коротких упражнения: чтение нот, угадывание на слух, аккорды. */
export function trainerView(): View {
  const cv = h('canvas', { class: 'stage keys', 'aria-label': 'Клавиатура' }), stage = new Stage(cv);
  stage.fall = false; stage.setRange();
  const card = h('div', { class: 'card' }), msg = h('p', { class: 'dmsg', role: 'status' }), score = h('p', { class: 'num' });
  let drill: Drill = 'read', clef: Clef = 'treble', target: number[] = [], label = '', done = false, miss = 0;
  let ok = 0, bad = 0, streak = 0, t0 = performance.now(), alive = true;
  /** Чем чаще нота путается, тем чаще она выпадает. */
  const weak = new Map<number, number>();
  const pick = (pool: number[]) => {
    const ws = pool.map(p => p === target[0] ? 0 : 1 + 2 * (weak.get(p) ?? 0)); let r = Math.random() * ws.reduce((a, b) => a + b, 0);
    for (let i = 0; i < pool.length; i++) if ((r -= ws[i]) < 0) return pool[i]; return pool[0];
  };
  const whites = (a: number, b: number) => { const o = []; for (let p = a; p <= b; p++) if (!isBlack(p)) o.push(p); return o; };

  function next() {
    if (!alive) return;
    done = false; miss = 0; stage.hint = []; msg.className = 'dmsg';
    if (drill === 'read') {
      const c = clef === 'both' ? (Math.random() < 0.5 ? 'treble' : 'bass') : clef;
      target = [pick(c === 'treble' ? whites(60, 81) : whites(40, 60))]; drawNote(target[0], c); msg.textContent = 'Сыграйте эту ноту';
    } else if (drill === 'ear') {
      target = [pick(whites(60, 72))]; card.replaceChildren(h('button', { class: 'primary', onclick: () => sound() }, icon('ear'), 'Послушать ещё раз')); msg.textContent = 'Найдите услышанную ноту: от «до» первой октавы до следующего «до»'; sound();
    } else {
      const root = Math.floor(Math.random() * 12), c = CHORDS[Math.random() < 0.5 ? 0 : 1]; label = ROOTS[root] + c[0];
      target = c[1].map(i => (root + i) % 12); card.replaceChildren(h('div', { class: 'bigchord' }, label)); msg.textContent = c[0] ? 'Возьмите минорный аккорд, в любом положении' : 'Возьмите мажорный аккорд, в любом положении';
    }
  }
  const sound = () => { synth.resume(); void synth.ready.then(() => { if (alive && drill === 'ear') synth.play(target[0], 0.7, 0.05, 1.4); }); };
  function drawNote(p: number, c: 'treble' | 'bass') {
    card.replaceChildren(); const r = new Renderer(card, Renderer.Backends.SVG); r.resize(320, 210); const x = r.getContext(); x.scale(1.5, 1.5);
    const s = new Stave(8, 12, 196); s.addClef(c).setContext(x).draw();
    const sp = spell(p, 0), n = new StaveNote({ clef: c, keys: [`${sp.letter}${sp.acc}/${sp.octave}`], duration: 'w' });
    const v = new Voice({ numBeats: 4, beatValue: 4 }).addTickables([n]); Accidental.applyAccidentals([v], 'C'); new Formatter().joinVoices([v]).format([v], 110); v.draw(x, s);
  }
  function right() {
    done = true; streak = miss ? 0 : streak + 1; if (!miss) ok++; msg.className = 'dmsg good'; msg.textContent = drill === 'chord' ? `Верно, ${label}` : `Верно, ${noteName(target[0])}`;
    paint(); setTimeout(next, drill === 'chord' ? 900 : 550);
  }
  function wrong(p: number, text: string) {
    if (!miss) { bad++; if (drill !== 'chord') weak.set(target[0], (weak.get(target[0]) ?? 0) + 1); }
    miss++; streak = 0; stage.mark.set(p, 'wrong'); msg.className = 'dmsg bad'; msg.textContent = text;
    if (miss >= 2) stage.hint = drill === 'chord' ? target.map(x => 60 + x) : target; paint();
  }
  const paint = () => { score.textContent = ok + bad ? `Верно с первого раза ${ok} из ${ok + bad}, подряд ${streak}` : ''; };

  const off = midi.onKey(e => {
    if (!e.on) { stage.mark.set(e.p, null); if (echoOn(e.src)) synth.off(e.p); return; }
    if (echoOn(e.src)) synth.on(e.p, e.v);
    stage.mark.set(e.p, 'free'); if (done || document.querySelector('dialog[open]')) return;
    if (drill === 'chord') {
      if (!target.includes(e.p % 12)) return wrong(e.p, `${noteName(e.p)} не входит в ${label}`);
      stage.mark.set(e.p, 'hit'); const got = new Set(midi.held().map(p => p % 12)); if (target.every(x => got.has(x)) && got.size === target.length) right();
    } else if (e.p === target[0]) { stage.mark.set(e.p, 'hit'); right(); }
    else if (e.p % 12 === target[0] % 12) wrong(e.p, `Это ${noteName(e.p)}, но в другой октаве`);
    else wrong(e.p, drill === 'ear' ? (e.p < target[0] ? 'Нужно выше' : 'Нужно ниже') : `Это ${noteName(e.p)}. Попробуйте ещё`);
  });
  const clefs = seg<Clef>('Ключ', [['treble', 'Скрипичный'], ['bass', 'Басовый'], ['both', 'Оба']], clef, v => { clef = v; next(); });
  const drills = seg<Drill>('Упражнение', [['read', 'Чтение нот'], ['ear', 'На слух'], ['chord', 'Аккорды']], drill, v => { drill = v; clefs.hidden = v !== 'read'; card.className = 'card' + (v === 'read' ? '' : ' dark'); next(); });
  void document.fonts.load('30px Bravura').then(next);
  return {
    el: h('section', { class: 'trainer' }, h('div', { class: 'ctl' }, drills, clefs), h('div', { class: 'desk' }, card, msg, score), cv),
    frame() { stage.draw(); },
    dispose() {
      alive = false; off(); stage.dispose();
      if (ok + bad >= 5) void db.addSession({ songId: '', title: { read: 'Чтение нот', ear: 'На слух', chord: 'Аккорды' }[drill], at: Date.now(), mode: 'drill', hands: '', level: '', acc: ok / (ok + bad), hits: ok, wrong: bad, missed: 0, combo: 0, secs: (performance.now() - t0) / 1000, rate: 1 });
    },
  };
}
