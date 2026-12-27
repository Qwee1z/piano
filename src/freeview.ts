import { h, icon, toast, type View } from './ui';
import { Stage, type FreeNote } from './stage';
import { midi } from './midiio';
import { synth, echoOn } from './synth';
import { settings, db, onSettings } from './db';
import { chordName, noteName, fmtTime } from './music';
import { songFromRecording } from './import';
import type { Song } from './types';

/** Свободная игра: ноты взлетают вверх, аккорд подписан, последние минуты всегда в памяти. */
export function freeView(onSaved: (s: Song) => void): View {
  const cv = h('canvas', { class: 'stage', 'aria-label': 'Клавиатура и сыгранные ноты' });
  const chord = h('div', { class: 'chord' }), names = h('div', { class: 'cnames' });
  const stage = new Stage(cv); stage.fall = true; stage.setRange();
  let buf: FreeNote[] = [], ped: { t: number; on: boolean }[] = [];
  stage.free = buf;
  let recAt = 0;
  const recB = h('button', { class: 'rec', onclick: () => void toggleRec() }, h('i'), h('span', {}, 'Записать'));
  const now = () => performance.now() / 1000;

  async function store(from: number) {
    const ns = buf.filter(n => n.t0 >= from).map(n => ({ t: n.t0, d: Math.max(0.05, (n.t1 ?? now()) - n.t0), p: n.p, v: n.v, h: 0 as const }));
    if (ns.length < 2) return toast('Пока нечего сохранять. Сыграйте что-нибудь.');
    const t0 = ns[0].t;
    const s = songFromRecording(ns.map(n => ({ ...n, t: n.t - t0 + 0.02 })), 'Запись ' + new Date().toLocaleString('ru', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }), ped.filter(p => p.t >= t0).map(p => ({ ...p, t: p.t - t0 })));
    await db.putSong(s); onSaved(s); toast(`Сохранено в репертуар: ${s.notes.length} нот, ${fmtTime(s.duration)}`);
  }
  async function toggleRec() {
    if (!recAt) { recAt = now(); recB.classList.add('on'); return; }
    const f = recAt; recAt = 0; recB.classList.remove('on'); recB.lastElementChild!.textContent = 'Записать'; await store(f);
  }

  // Метроном с опережающим планированием, чтобы не «плавал».
  let bpm = 90, beat = 0, next = 0, tm = 0;
  const bpmT = h('span', { class: 'num rate' }, '90 уд/мин');
  const mB = h('button', { class: 'tool', 'aria-pressed': 'false', 'aria-label': 'Метроном', title: 'Метроном', onclick: () => {
    if (tm) { clearInterval(tm); tm = 0; } else { synth.resume(); beat = 0; next = synth.ctx.currentTime + 0.1; tm = window.setInterval(() => { while (next < synth.ctx.currentTime + 0.12) { synth.click(next - synth.ctx.currentTime, beat++ % 4 === 0); next += 60 / bpm; } }, 25); }
    mB.setAttribute('aria-pressed', String(!!tm));
  } }, icon('metro'));
  const bI = h('input', { type: 'range', min: '40', max: '200', value: '90', 'aria-label': 'Темп метронома', oninput: () => { bpm = +bI.value; bpmT.textContent = bpm + ' уд/мин'; } });

  const show = () => { const p = midi.held(); chord.textContent = chordName(p) ?? (p.length ? noteName(p[p.length - 1], 0) : ''); names.textContent = p.length > 1 ? p.map(x => noteName(x)).join('  ') : ''; hint.hidden = buf.length > 0; };
  const hint = h('p', { class: 'hint' }, 'Играйте что угодно. Последние пять минут всегда можно сохранить, даже если запись не была включена.');
  const off = midi.onKey(e => {
    if (e.on) {
      if (echoOn(e.src)) synth.on(e.p, e.v);
      buf.push({ p: e.p, t0: now(), t1: null, v: e.v }); stage.mark.set(e.p, 'free');
      const cut = Math.min(now() - 300, recAt || Infinity); if (buf[0].t0 < cut - 30) { buf = buf.filter(n => n.t0 >= cut); stage.free = buf; ped = ped.filter(p => p.t >= cut); }
    } else {
      if (echoOn(e.src)) synth.off(e.p);
      const n = buf.findLast(x => x.p === e.p && x.t1 === null); if (n) n.t1 = now(); stage.mark.set(e.p, null);
    }
    show();
  });
  let alive = true;
  midi.onPedal(on => { if (alive) ped.push({ t: now(), on }); });
  const offS = onSettings(() => stage.setRange());
  if (settings.keys === 'song') stage.setRange();
  return {
    el: h('section', { class: 'free' }, h('div', { class: 'ctl' }, recB, h('button', { onclick: () => void store(now() - 300) }, 'Сохранить последние 5 минут'), h('span', { class: 'grow' }), h('div', { class: 'tempo' }, bI, bpmT), mB), h('div', { class: 'over' }, chord, names, hint), cv),
    frame() { stage.draw(); if (recAt) recB.lastElementChild!.textContent = 'Стоп ' + fmtTime(now() - recAt); },
    key(e) { if (e.code === 'Space') { void toggleRec(); return true; } },
    dispose() { alive = false; if (tm) clearInterval(tm); if (recAt) void toggleRec(); off(); offS(); stage.dispose(); },
  };
}
