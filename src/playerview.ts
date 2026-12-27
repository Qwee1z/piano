import type { Song, Note } from './types';
import { h, icon, seg, toggle, popover, dialog, toast, type View } from './ui';
import { Engine, type Mode, type Hands, type Result } from './engine';
import { Stage } from './stage';
import { Sheet } from './sheet';
import { db, settings, setSetting, onSettings } from './db';
import { midi } from './midiio';
import { synth, echoOn } from './synth';
import { simplify, fmtTime, bpmOf, qAt, barAt, plural, type Level } from './music';
import { songFromRecording } from './import';
import { isTablet } from './android';

interface Prefs { mode: Mode; hands: Hands; level: Level; rate: number; metronome: boolean; backing: boolean; source: 'piano' | 'original' }
const DEF: Prefs = { mode: 'wait', hands: 'both', level: 'full', rate: 1, metronome: false, backing: true, source: 'piano' };

export function playerView(song: Song, back: () => void, onSaved: (s: Song) => void): View {
  const store = 'prefs_' + song.id;
  let pf: Prefs = { ...DEF, ...(song.audio ? { source: 'original' as const } : {}) };
  try { pf = { ...pf, ...JSON.parse(localStorage.getItem(store) ?? '{}') }; } catch { /* испорченные настройки не мешают играть */ }
  const save = () => localStorage.setItem(store, JSON.stringify(pf));

  const cv = h('canvas', { class: 'stage', 'aria-label': 'Падающие ноты и клавиатура' });
  const paper = h('div', { class: 'paper' });
  const acc = h('b', {}, '100%'), run = h('b', {}, '0'), mist = h('b', {}, '0');
  const status = h('div', { class: 'status', role: 'status' });
  const playB = h('button', { class: 'primary round', onclick: () => toggleP() });
  const line = h('canvas', { class: 'timeline', title: 'Перейти к месту в песне' });
  const time = h('span', { class: 'num' });
  const stage = new Stage(cv), sheet = new Sheet(paper);
  let rec: (Note & { open?: boolean })[] = [], recPed: { t: number; on: boolean }[] = [], recT0 = 0;
  let speedUp = false, busy = true;

  const eng = new Engine(song, simplify(song, pf.level));
  eng.ev = {
    hit: n => { stage.fxHit(n.p); sheet.mark(n.id, 'n-hit'); stats(); },
    wrong: (p, exp) => { stage.fxWrong(p, exp); sheet.ghost(p); stats(); },
    missed: n => { sheet.mark(n.id, 'n-miss'); stats(); },
    state: () => paintPlay(),
    lap: clean => {
      sheet.clearMarks();
      if (clean && eng.mode !== 'listen' && speedUp && eng.rate < 1) { setRate(Math.min(1, eng.rate + 0.05)); toast(`Чисто! Темп ${Math.round(eng.rate * 100)}%`, undefined, 2000); }
    },
    end: r => finish(r),
  };
  Object.assign(eng, { mode: pf.mode, hands: pf.hands, rate: pf.rate, metronome: pf.metronome, backing: pf.backing, source: song.audio ? pf.source : 'piano' });
  let lastState = '', logged = false;
  stage.engine = eng; stage.key = song.key;

  // ---------- управление ----------
  const levelBtns = seg<Level>('Сложность', [['easy', 'Легко', 'Одна нота в каждой руке'], ['medium', 'Средне', 'Не больше двух нот в руке'], ['full', 'Полностью', 'Все ноты оригинала']], pf.level, v => { pf.level = v; save(); eng.pause(); eng.setNotes(simplify(song, v)); void relayout(); });
  const modeBtns = seg<Mode>('Режим', [['wait', 'Ждать меня', 'Песня стоит, пока не нажмёшь верную ноту'], ['tempo', 'В темпе', 'Песня идёт сама, оценивается попадание в ритм'], ['listen', 'Слушать', 'Приложение играет само']], pf.mode, v => { pf.mode = v; save(); eng.pause(); eng.mode = v; eng.rebuild(); sheet.clearMarks(); stats(); });
  const handBtns = seg<Hands>('Руки', [['left', 'Левая'], ['both', 'Обе'], ['right', 'Правая']], pf.hands, v => { pf.hands = v; save(); eng.pause(); eng.hands = v; eng.rebuild(); sheet.clearMarks(); stats(); });
  const rateI = h('input', { type: 'range', min: '25', max: '150', step: '5', 'aria-label': 'Темп', oninput: () => setRate(+rateI.value / 100) });
  const rateT = h('span', { class: 'num rate' });
  const bpm = bpmOf(song);
  function setRate(r: number) { eng.rate = pf.rate = r; rateI.value = String(Math.round(r * 100)); rateT.replaceChildren(`${Math.round(r * 100)}%`, h('span', { class: 'bpm' }, ` · ${Math.round(bpm * r)} уд/мин`)); save(); }
  const metro = h('button', { class: 'tool', title: 'Метроном', 'aria-label': 'Метроном', 'aria-pressed': String(pf.metronome), onclick: () => { eng.metronome = pf.metronome = !pf.metronome; metro.setAttribute('aria-pressed', String(pf.metronome)); save(); } }, icon('metro'));
  const loopB = h('button', { class: 'tool', title: 'Повторять фрагмент', 'aria-label': 'Повторять фрагмент', 'aria-pressed': 'false', onclick: () => loopPop() }, icon('loop'), h('span', {}));
  const viewB = h('button', { class: 'tool', title: 'Вид и звук', 'aria-label': 'Вид и звук', onclick: () => viewPop() }, icon('eye'));

  function setLoop(i: number, j: number) {
    const n = song.bars.length; i = Math.max(0, Math.min(n - 1, i)); j = Math.max(i, Math.min(n - 1, j));
    const was = eng.playing; eng.pause();
    eng.loop = eng.barRange(i, j - i + 1); sheet.setLoop({ i, j });
    loopB.setAttribute('aria-pressed', 'true'); loopB.lastElementChild!.textContent = i === j ? `такт ${i + 1}` : `${i + 1}–${j + 1}`;
    eng.restart(); sheet.clearMarks(); stats(); if (was) start();
  }
  function clearLoop() { eng.loop = null; sheet.setLoop(null); loopB.setAttribute('aria-pressed', 'false'); loopB.lastElementChild!.textContent = ''; }
  function loopPop() {
    const n = song.bars.length, cur = sheet.loopR ?? { i: eng.bar, j: Math.min(n - 1, eng.bar + 1) };
    const a = h('input', { type: 'number', min: '1', max: String(n), value: String(cur.i + 1) }), b = h('input', { type: 'number', min: '1', max: String(n), value: String(cur.j + 1) });
    const p = popover(loopB, [
      h('div', { class: 'row' }, h('label', {}, 'С такта ', a), h('label', {}, 'по ', b)),
      toggle('Прибавлять темп', speedUp, v => { speedUp = v; }, 'Плюс 5% после каждого чистого повтора, до 100%'),
      h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => { setLoop((+a.value || 1) - 1, (+b.value || 1) - 1); p.hidePopover(); } }, 'Повторять'), eng.loop && h('button', { onclick: () => { clearLoop(); p.hidePopover(); } }, 'Играть всю песню')),
    ]);
  }
  function viewPop() {
    popover(viewB, [
      toggle('Ноты на бумаге', settings.sheet, v => { if (!v && !settings.fall) setSetting('fall', true); setSetting('sheet', v); }),
      toggle('Падающие ноты', settings.fall, v => { if (!v && !settings.sheet) setSetting('sheet', true); setSetting('fall', v); }),
      toggle('Названия на падающих нотах', settings.labels, v => setSetting('labels', v)),
      toggle('Названия под нотами на бумаге', settings.sheetNames, v => setSetting('sheetNames', v)),
      h('hr'),
      toggle('Играть за вторую руку', pf.backing, v => { pf.backing = eng.backing = v; save(); }, 'Когда вы учите одну руку, вторую ведёт приложение'),
      song.audio && toggle('Звук исходной записи', pf.source === 'original', v => { const was = eng.playing; eng.pause(); pf.source = eng.source = v ? 'original' : 'piano'; save(); if (was) eng.play(); }, 'В режимах «В темпе» и «Слушать»'),
    ]);
  }

  function start() {
    if (busy) return;
    if (eng.pos <= eng.start + 0.001 || eng.pos >= eng.end - 0.01) { rec = []; recPed = []; recT0 = performance.now(); sheet.clearMarks(); }
    eng.play();
  }
  const toggleP = () => { if (eng.playing) eng.pause(); else start(); };
  const restart = () => { const was = eng.playing; eng.pause(); eng.restart(); sheet.clearMarks(); stats(); if (was) start(); };
  const jump = (i: number) => { const was = eng.playing; eng.pause(); eng.seekBar(i); sheet.clearMarks(); if (was) eng.play(); };
  sheet.onBar = jump;


  function paintPlay() {
    const st = eng.playing ? 'p' : 's';
    if (st !== lastState) { lastState = st; playB.replaceChildren(icon(eng.playing ? 'pause' : 'play')); playB.ariaLabel = eng.playing ? 'Пауза' : 'Играть'; playB.title = playB.ariaLabel + ' (пробел)'; }
    status.textContent = !eng.playing ? (busy ? 'Готовлю ноты…' : isTablet ? 'Нажмите ▶' : 'Пробел — начать') : eng.waiting ? 'Жду ноту' : eng.pos < eng.countTo ? 'Приготовьтесь' : '';
  }
  function stats() {
    const r = eng.result();
    acc.textContent = r.hits + r.wrong + r.missed ? Math.round(r.acc * 100) + '%' : '–';
    run.textContent = String(eng.combo); mist.textContent = String(r.wrong + r.missed);
  }

  function finish(r: Result) {
    if (eng.mode === 'listen') { eng.restart(); return; }
    if (!r.total) return;
    void db.addSession({ songId: song.id, title: song.title, at: Date.now(), mode: eng.mode, hands: eng.hands, level: pf.level, acc: r.acc, hits: r.hits, wrong: r.wrong, missed: r.missed, combo: r.combo, secs: r.secs, rate: eng.rate });
    logged = true;
    const hard = [...r.bars].sort((a, b) => b[1] - a[1]).slice(0, 3).filter(x => x[1] > 0);
    const pct = Math.round(r.acc * 100), taken = rec.filter(n => n.d > 0);
    const line2 = pct >= 97 ? 'Почти без ошибок. Можно прибавить темп или сложность.' : pct >= 85 ? 'Уверенно. Осталось отработать пару мест.' : pct >= 65 ? 'Песня уже узнаётся. Пройдите трудные такты отдельно.' : 'Попробуйте медленнее или одной рукой, так запомнится быстрее.';
    const d = dialog(song.title, [
      h('p', { class: 'score' }, h('b', {}, pct + '%'), ' точность'),
      h('p', {}, line2),
      h('dl', { class: 'facts' }, h('dt', {}, 'Верных нот'), h('dd', {}, r.hits), h('dt', {}, 'Мимо'), h('dd', {}, r.wrong),
        eng.mode === 'tempo' && [h('dt', {}, 'Пропущено'), h('dd', {}, r.missed), h('dt', {}, 'Точно в ритм'), h('dd', {}, r.perfect)], h('dt', {}, 'Подряд без ошибок'), h('dd', {}, r.combo), h('dt', {}, 'Время'), h('dd', {}, fmtTime(r.secs))),
      hard.length > 0 && h('div', {}, h('h3', {}, 'Трудные места'), h('div', { class: 'row wrap' }, hard.map(([b, n]) => h('button', { onclick: () => { d.close(); setLoop(Math.max(0, b - 1), b); start(); } }, `Такт ${b + 1}: ${n} ${plural(n, 'ошибка', 'ошибки', 'ошибок')}`)))),
    ], [
      h('button', { class: 'primary', onclick: () => { d.close(); restart(); start(); } }, 'Ещё раз'),
      taken.length > 2 && h('button', { onclick: async (e: Event) => { (e.target as HTMLButtonElement).disabled = true; const s = songFromRecording(taken, `${song.title}, моё исполнение`, recPed); await db.putSong(s); onSaved(s); toast('Запись сохранена в репертуар'); } }, 'Сохранить запись'),
      h('button', { onclick: () => { d.close(); back(); } }, 'К репертуару'),
    ], { onclose: () => { if (!eng.playing) { eng.restart(); sheet.clearMarks(); stats(); } logged = false; } });
  }


  // ---------- ввод ----------
  const offKey = midi.onKey(e => {
    const t = (performance.now() - recT0) / 1000;
    if (!e.on) {
      stage.mark.set(e.p, null); if (echoOn(e.src)) synth.off(e.p);
      const o = rec.findLast(n => n.p === e.p && n.open); if (o) { o.open = false; o.d = Math.max(0.04, t - o.t); }
      return;
    }
    if (document.querySelector('dialog[open]')) { if (echoOn(e.src)) synth.on(e.p, e.v); return; }
    if (settings.edgeKeys && e.src === 'midi' && (e.p === 21 || e.p === 108) && !eng.notes.some(n => n.p === e.p)) { if (e.p === 21) toggleP(); else restart(); return; }
    if (echoOn(e.src)) synth.on(e.p, e.v);
    stage.mark.set(e.p, eng.press(e.p));
    if (eng.playing) rec.push({ t, d: 0, p: e.p, v: e.v, h: 0, open: true });
  });
  midi.onPedal(on => { if (eng.playing) recPed.push({ t: (performance.now() - recT0) / 1000, on }); });

  // ---------- шкала песни ----------
  line.addEventListener('click', e => jump(barAt(song.bars, qAt(song.beats, e.offsetX / line.clientWidth * song.duration))));
  function drawLine() {
    const W = line.clientWidth, H = line.clientHeight; if (!W) return;
    const d = devicePixelRatio; if (line.width !== Math.round(W * d)) { line.width = Math.round(W * d); line.height = Math.round(H * d); }
    const g = line.getContext('2d')!; g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, W, H);
    const X = (t: number) => Math.max(0, t) / song.duration * W;
    g.fillStyle = '#2b2d33'; g.fillRect(0, H / 2 - 3, W, 6);
    if (eng.loop) { g.fillStyle = '#5b5e68'; g.fillRect(X(eng.loop.a), H / 2 - 3, X(eng.loop.b) - X(eng.loop.a), 6); }
    g.fillStyle = '#f3ede0'; g.fillRect(0, H / 2 - 3, X(eng.pos), 6);
    for (const [b, n] of eng.barErr) { const r = eng.barRange(b); g.fillStyle = '#ff5148'; g.globalAlpha = Math.min(1, 0.45 + n * 0.2); g.fillRect(X(r.a), H / 2 - 3, Math.max(3, X(r.b) - X(r.a) - 1), 6); }
    g.globalAlpha = 1; g.fillStyle = '#fff'; g.beginPath(); g.arc(Math.max(6, Math.min(W - 6, X(eng.pos))), H / 2, 6, 0, 7); g.fill();
  }

  async function relayout() {
    busy = true; paintPlay();
    paper.hidden = !settings.sheet; stage.fall = settings.fall;
    root.classList.toggle('nofall', !settings.fall);
    stage.setRange(eng.notes.map(n => n.p));
    if (settings.sheet) await sheet.load(song, eng.notes);
    if (sheet.loopR) sheet.setLoop(sheet.loopR); else sheet.setLoop(null);
    for (const n of eng.notes) if (n.state === 'hit') sheet.mark(n.id, 'n-hit');
    busy = false; paintPlay(); stats();
  }
  const offSet = onSettings(() => void relayout());

  const root = h('section', { class: 'player' },
    h('header', { class: 'phead' },
      h('button', { class: 'tool', onclick: back, 'aria-label': 'К репертуару', title: 'К репертуару (Esc)' }, icon('back')),
      h('div', { class: 'ttl' }, h('h1', {}, song.title), song.author && h('span', {}, song.author)),
      status,
      h('div', { class: 'live' }, h('span', {}, 'Точность ', acc), h('span', {}, 'Подряд ', run), h('span', {}, 'Ошибки ', mist))),
    h('div', { class: 'ctl' },
      playB, h('button', { class: 'tool', onclick: restart, title: 'С начала (Home)', 'aria-label': 'С начала' }, icon('restart')),
      modeBtns, handBtns, levelBtns,
      h('div', { class: 'tempo' }, rateI, rateT), metro, loopB, viewB),
    h('div', { class: 'tl' }, line, time),
    paper, cv);
  eng.rebuild(); setRate(pf.rate); void relayout();

  return {
    el: root,
    hide: () => eng.pause(),
    frame() {
      if (!busy && settings.sheet) sheet.update(Math.max(eng.pos, eng.start));
      stage.draw(); drawLine();
      const s = `${fmtTime(eng.pos)} / ${fmtTime(song.duration)} · такт ${eng.bar + 1} из ${song.bars.length}`; if (time.textContent !== s) time.textContent = s;
      if (eng.playing && (eng.countTo > 0 || eng.countTo === 0)) paintPlay();
    },
    key(e) {
      if (e.code === 'Space') { toggleP(); return true; }
      if (e.code === 'Home') { restart(); return true; }
      if (e.code === 'ArrowLeft') { jump(eng.bar - 1); return true; }
      if (e.code === 'ArrowRight') { jump(eng.bar + 1); return true; }
      if (e.code === 'Escape') { back(); return true; }
    },
    dispose() {
      // Незаконченное занятие тоже учитываем в прогрессе, если сыграно достаточно.
      const r = eng.result();
      if (!logged && r.hits >= 8) void db.addSession({ songId: song.id, title: song.title, at: Date.now(), mode: 'part', hands: eng.hands, level: pf.level, acc: r.acc, hits: r.hits, wrong: r.wrong, missed: r.missed, combo: r.combo, secs: r.secs, rate: eng.rate });
      offKey(); offSet(); eng.dispose(); stage.dispose();
    },
  };
}
