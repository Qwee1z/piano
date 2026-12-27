import '@fontsource-variable/onest';
import './style.css';
import type { Song, Session, SongKind } from './types';
import { h, icon, seg, toggle, select, dialog, toast, popover, download, type View } from './ui';
import { db, settings, setSetting } from './db';
import { midi, initPcKeys } from './midiio';
import { synth, player } from './synth';
import { builtins } from './builtin';
import { importMidi, importAudio, exportMidi, ImportError, type TrackInfo } from './import';
import { importXml } from './musicxml';
import { fmtTime, noteName, plural, bpmOf, trackBeats } from './music';
import { playerView } from './playerview';
import { freeView } from './freeview';
import { trainerView } from './trainerview';
import { isTablet, device, onShell } from './android';

type Tab = 'songs' | 'free' | 'trainer' | 'progress';
let mine: Song[] = [], sessions: Session[] = [], view: View | null = null, tab: Tab = 'songs', query = '';
const host = h('main');
const KIND: Record<SongKind, string> = { builtin: 'Встроенная', midi: 'MIDI', xml: 'MusicXML', audio: 'Из аудио', recording: 'Моя запись' };

function show(v: View) { document.querySelectorAll<HTMLDialogElement>('dialog[open]').forEach(d => d.close()); view?.dispose?.(); view = v; host.replaceChildren(v.el); }
async function go(t: Tab) {
  tab = t; document.body.classList.remove('playing');
  for (const b of nav.querySelectorAll('button')) b.setAttribute('aria-current', b.dataset.t === t ? 'page' : 'false');
  if (t === 'free') return show(freeView(s => { mine.push(s); }));
  if (t === 'trainer') return show(trainerView());
  view?.dispose?.(); view = null;
  // Прошлый экран мог только что записать занятие, читаем свежие данные.
  sessions = await db.sessions();
  show(t === 'songs' ? library() : progress());
}
function open(s: Song) {
  localStorage.setItem('last', s.id); document.body.classList.add('playing'); show(playerView(s, () => void go('songs'), x => { mine.push(x); }));
}

// ---------- репертуар ----------
function library(): View {
  const list = h('div', { class: 'list' });
  const input = h('input', { type: 'search', placeholder: 'Найти песню', value: query, 'aria-label': 'Найти песню', oninput: () => { query = input.value; fill(); } });
  const last = [...mine, ...builtins].find(s => s.id === localStorage.getItem('last'));
  const best = (id: string) => sessions.filter(x => x.songId === id && x.mode !== 'part').reduce((m, x) => Math.max(m, x.acc), -1);
  const row = (s: Song) => {
    const b = best(s.id);
    return h('div', { class: 'song' },
      h('button', { class: 'open', onclick: () => open(s) }, h('span', { class: 'nm' }, h('b', {}, s.title), h('small', {}, s.author ?? KIND[s.kind])),
        h('span', { class: 'num' }, fmtTime(s.duration)), h('span', { class: 'num' }, bpmOf(s) + ' уд/мин'), h('span', { class: 'num' }, s.notes.length + ' ' + plural(s.notes.length, 'нота', 'ноты', 'нот')),
        h('span', { class: 'best num' + (b >= 0.9 ? ' top' : '') }, b < 0 ? 'Ещё не играли' : 'Лучшее ' + Math.round(b * 100) + '%')),
      h('button', { class: 'tool', 'aria-label': 'Действия: ' + s.title, title: 'Действия', onclick: (e: Event) => menu(e.currentTarget as HTMLElement, s) }, icon('more')));
  };
  function fill() {
    const q = query.trim().toLowerCase(), f = (s: Song) => !q || (s.title + ' ' + (s.author ?? '')).toLowerCase().includes(q);
    const a = mine.filter(f).sort((x, y) => y.addedAt - x.addedAt), b = builtins.filter(f);
    list.replaceChildren(...[
      a.length ? h('h2', {}, 'Моя музыка') : null, ...a.map(row),
      !mine.length && !q ? h('button', { class: 'drop', onclick: pickFile }, icon('upload'), h('span', {}, h('b', {}, isTablet ? 'Нажмите, чтобы выбрать музыку' : 'Перетащите сюда музыку или нажмите, чтобы выбрать файл'), h('small', {}, 'Ноты: MIDI, MusicXML, MXL. Звук: MP3, WAV, FLAC, OGG, M4A, MP4. Точнее всего получается из MIDI и MusicXML, а из звука — если играет одно пианино.'))) : null,
      b.length ? h('h2', {}, 'Для начала, от простого к сложному') : null, ...b.map(row),
      !a.length && !b.length ? h('p', { class: 'empty' }, `По запросу «${query}» ничего нет. Проверьте написание или загрузите песню файлом.`) : null,
    ].filter(x => x !== null));
  }
  fill();
  return {
    el: h('section', { class: 'page' }, h('div', { class: 'top' }, h('h1', {}, 'Репертуар'), h('label', { class: 'find' }, icon('search'), input), h('button', { class: 'primary', onclick: pickFile }, icon('upload'), 'Загрузить музыку')),
      last && h('button', { class: 'resume', onclick: () => open(last) }, icon('play'), h('span', {}, 'Продолжить: ', h('b', {}, last.title))), list),
  };
}
function menu(a: HTMLElement, s: Song) {
  const act = (t: string, f: () => void) => h('button', { class: 'mitem', onclick: () => { p.hidePopover(); f(); } }, t);
  const p = popover(a, [
    act('Сохранить как MIDI', () => download(exportMidi(s) as Uint8Array<ArrayBuffer>, s.title + '.mid', 'audio/midi')),
    act('Сохранить звук (WAV)', async () => { toast('Свожу звук…', undefined, 60000); const b = await synth.renderWav(s.notes, s.pedal); toast('Звук готов'); await download(b, s.title + '.wav'); }),
    s.kind === 'audio' && s.audio && act('Распознать заново…', () => reAudio(s)),
    (s.kind === 'audio' || s.kind === 'recording') && act('Темп и размер…', () => regrid(s)),
    s.kind !== 'builtin' && act('Переименовать…', () => {
      const i = h('input', { type: 'text', value: s.title, 'aria-label': 'Название' });
      const ok = async () => { const t = i.value.trim(); if (t) { s.title = t; await db.putSong(s); } d.close(); void go('songs'); };
      const d = dialog('Название песни', i, [h('button', { class: 'primary', onclick: ok }, 'Сохранить'), h('button', { onclick: () => d.close() }, 'Отмена')]);
      i.addEventListener('keydown', e => { if (e.key === 'Enter') void ok(); }); i.select();
    }),
    s.kind !== 'builtin' && act('Убрать из репертуара', async () => {
      await db.hideSong(s.id); mine = mine.filter(x => x !== s); void go('songs');
      toast(`«${s.title}» убрана`, ['Вернуть', async () => { await db.putSong(s); mine.push(s); if (tab === 'songs') void go('songs'); }], 9000);
    }),
  ]);
}

// ---------- загрузка ----------
const file = h('input', { type: 'file', hidden: true, multiple: true, accept: '.mid,.midi,.kar,.xml,.musicxml,.mxl,.mp3,.wav,.flac,.ogg,.opus,.m4a,.aac,.mp4,.webm', onchange: () => { void take([...file.files ?? []]); file.value = ''; } });
const pickFile = () => file.click();
function pickTracks(tr: TrackInfo[]): Promise<number[] | null> {
  return new Promise(res => {
    const anyPiano = tr.some(t => t.piano); let out: number[] | null = null;
    const boxes = tr.map(t => [t.i, h('input', { type: 'checkbox', checked: anyPiano ? t.piano : true })] as const);
    const d = dialog('Какие дорожки играть на пианино?', [h('p', {}, 'В файле несколько инструментов. Отметьте то, что хотите разучить. Обычно это пианино или мелодия с басом.'),
      h('div', { class: 'tracks' }, tr.map((t, k) => h('label', { class: 'tog' }, boxes[k][1], h('span', { class: 'sw' }), h('span', {}, t.name, h('small', {}, `${t.count} ${plural(t.count, 'нота', 'ноты', 'нот')}, от ${noteName(t.lo, 0, true)} до ${noteName(t.hi, 0, true)}`)))))],
    [h('button', { class: 'primary', onclick: () => { const s = boxes.filter(b => b[1].checked).map(b => b[0]); if (!s.length) return toast('Отметьте хотя бы одну дорожку'); out = s; d.close(); } }, 'Готово'), h('button', { onclick: () => d.close() }, 'Отмена')], { onclose: () => res(out) });
  });
}
async function audioDialog(f: Blob, name: string, sens?: number) {
  let stop = false;
  const bar = h('progress', { max: 1, value: 0 }), lab = h('p', {}, 'Читаю звук');
  const d = dialog('Превращаю звук в ноты', [bar, lab, h('p', { class: 'dim' }, `Всё считается на этом ${device.prep}, интернет не нужен.${isTablet ? ' Не сворачивайте приложение, пока идёт работа.' : ''}`)], h('button', { onclick: () => { stop = true; lab.textContent = 'Останавливаю…'; } }, 'Отмена'), { sticky: true });
  try { return await importAudio(f, name, (p, l) => { bar.value = p; lab.textContent = `${l}, ${Math.round(p * 100)}%`; }, sens, () => stop); } finally { d.close(); }
}
let importing = false;
async function take(files: File[]) {
  if (importing) return toast('Подождите, предыдущий файл ещё загружается');
  if (!files.length) return;
  importing = true; const got: Song[] = [];
  for (const f of files) try {
    const ext = f.name.split('.').pop()!.toLowerCase();
    const s = ['mid', 'midi', 'kar'].includes(ext) ? await importMidi(await f.arrayBuffer(), f.name, pickTracks)
      : ['xml', 'musicxml', 'mxl'].includes(ext) ? importXml(await f.arrayBuffer(), f.name)
      : ['mp3', 'wav', 'flac', 'ogg', 'opus', 'm4a', 'aac', 'mp4', 'webm'].includes(ext) ? await audioDialog(f, f.name)
      : (() => { throw new ImportError(`Формат .${ext} не поддерживается. Подойдут MIDI, MusicXML и звук: MP3, WAV, FLAC, OGG, M4A.`); })();
    // Копируем звук в память: исходный файл могут потом перенести.
    if (s.audio) s.audio = new Blob([await f.arrayBuffer()], { type: f.type });
    await db.putSong(s); mine.push(s); got.push(s);
  } catch (e) {
    if (e instanceof ImportError) { if (e.message) dialog(f.name, h('p', {}, e.message)); }
    else { console.error(e); dialog(f.name, h('p', {}, 'Не получилось загрузить файл: ' + (e instanceof Error ? e.message : String(e)))); }
  }
  importing = false;
  if (got.length === 1) { open(got[0]); toast(`Готово: ${got[0].notes.length} ${plural(got[0].notes.length, 'нота', 'ноты', 'нот')}. Если сложно, выберите «Легко».`); }
  else if (got.length) { void go('songs'); toast(`Загружено песен: ${got.length}`); }
}
/** Такты в живом исполнении угадываются на слух; если не угадались, задаём вручную. */
function regrid(s: Song) {
  const b = h('input', { type: 'number', min: '30', max: '240', value: String(bpmOf(s)), 'aria-label': 'Ударов в минуту' });
  let num = String(s.bars[0].num);
  const d = dialog('Темп и размер', [h('p', {}, 'Поменяйте, если такты на бумаге не совпадают с музыкой. Сами ноты останутся прежними.'),
    h('div', { class: 'field' }, 'Ударов в минуту', b), h('div', { class: 'field' }, 'Размер', seg('Размер', [['2', '2/4'], ['3', '3/4'], ['4', '4/4']], num, v => { num = v; }))],
  [h('button', { class: 'primary', onclick: async () => { Object.assign(s, trackBeats(s.notes, { bpm: Math.max(30, Math.min(240, +b.value || 100)), num: +num })); await db.putSong(s); d.close(); open(s); } }, 'Применить'), h('button', { onclick: () => d.close() }, 'Отмена')]);
}
function reAudio(s: Song) {
  const go2 = async (v: number) => { d.close(); try { const n = await audioDialog(s.audio!, s.title + '.x', v); Object.assign(s, { notes: n.notes, beats: n.beats, bars: n.bars, key: n.key, duration: n.duration }); await db.putSong(s); open(s); toast(`Теперь нот: ${s.notes.length}`); } catch (e) { if (e instanceof ImportError && e.message) toast(e.message); } };
  const d = dialog('Распознать заново', h('p', {}, `Сейчас нот: ${s.notes.length}. Если слышны лишние ноты, возьмите поменьше; если мелодии не хватает, побольше.`), [h('button', { onclick: () => void go2(0) }, 'Меньше нот'), h('button', { onclick: () => void go2(0.12) }, 'Обычно'), h('button', { onclick: () => void go2(0.4) }, 'Больше нот')]);
}
addEventListener('dragover', e => { e.preventDefault(); if (e.dataTransfer?.types.includes('Files')) document.body.classList.add('drag'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('drag'); });
addEventListener('drop', e => { e.preventDefault(); document.body.classList.remove('drag'); void take([...e.dataTransfer?.files ?? []]); });

// ---------- прогресс ----------
function progress(): View {
  const day = (t: number) => new Date(t).toLocaleDateString('sv'), per = new Map<string, number>();
  for (const s of sessions) per.set(day(s.at), (per.get(day(s.at)) ?? 0) + s.secs / 60);
  const days = Array.from({ length: 14 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() - 13 + i); return d; });
  let streak = 0; for (let i = per.has(day(Date.now())) ? 0 : 1; ; i++) { const d = new Date(); d.setDate(d.getDate() - i); if (!per.has(day(+d))) break; streak++; }
  const max = Math.max(10, ...days.map(d => per.get(day(+d)) ?? 0)), total = sessions.reduce((a, s) => a + s.secs, 0) / 60;
  const mode: Record<string, string> = { wait: 'Ждать меня', tempo: 'В темпе', part: 'Не до конца', drill: 'Упражнение' };
  return {
    el: h('section', { class: 'page' }, h('div', { class: 'top' }, h('h1', {}, 'Прогресс')), sessions.length ? [
      h('p', { class: 'lead' }, total < 1 ? 'Всего за пианино меньше минуты. ' : `Всего за пианино ${Math.round(total)} ${plural(Math.round(total), 'минута', 'минуты', 'минут')}. `, streak > 1 ? `Занимаетесь ${streak} ${plural(streak, 'день', 'дня', 'дней')} подряд.` : streak === 1 ? 'Сыграйте и завтра, чтобы начать серию.' : 'Сыграйте сегодня, чтобы начать серию.'),
      h('h2', {}, 'Минуты по дням'),
      h('div', { class: 'chart', role: 'img', 'aria-label': 'Минуты занятий за 14 дней' }, days.map(d => { const v = per.get(day(+d)) ?? 0; return h('div', { title: `${d.toLocaleDateString('ru')}: ${Math.round(v)} мин` }, h('span', { class: 'num' }, v >= 0.5 ? Math.round(v) : ''), h('i', { style: `height:${Math.round(v / max * 120)}px` }), h('small', {}, d.getDate())); })),
      h('h2', {}, 'Последние занятия'),
      h('table', {}, h('thead', {}, h('tr', {}, ['Что', 'Когда', 'Режим', 'Темп', 'Точность'].map(t => h('th', {}, t)))), h('tbody', {}, [...sessions].reverse().slice(0, 40).map(s => h('tr', {}, h('td', {}, s.title), h('td', {}, new Date(s.at).toLocaleString('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })), h('td', {}, mode[s.mode] ?? s.mode), h('td', { class: 'num' }, s.mode === 'tempo' ? Math.round(s.rate * 100) + '%' : '–'), h('td', { class: 'num' }, Math.round(s.acc * 100) + '%'))))),
    ] : h('p', { class: 'empty' }, 'Здесь появятся минуты занятий и точность. Сыграйте любую песню из репертуара, и первая запись сохранится сама.')),
  };
}

// ---------- настройки ----------
function openSettings() {
  const heard = h('b', {}, 'нажмите любую клавишу'), off = midi.onKey(e => { if (e.on) heard.textContent = `${noteName(e.p, 0, true)}, сила ${Math.round(e.v * 100)}%`; });
  const field = (t: string, c: Node, hint?: string) => h('div', { class: 'field' }, h('div', {}, t, hint && h('small', {}, hint)), c);
  const ins: [string, string][] = [['all', 'Любое устройство'], ...midi.inputs().map(i => [i.id, i.name ?? 'MIDI'] as [string, string])];
  const outs: [string, string][] = [['laptop', 'Динамики ' + device.gen], ...midi.outputs().map(o => [o.id, 'Само пианино: ' + (o.name ?? 'MIDI')] as [string, string])];
  dialog('Настройки', [
    h('h3', {}, 'Пианино'),
    midi.connected ? h('p', {}, 'Подключено: ' + midi.inputs().map(i => i.name).join(', ')) : h('div', { class: 'help' }, h('p', {}, midi.error || 'Пианино пока не видно. Проверьте по порядку:'), h('ol', {}, (isTablet ? [
      'Кабель USB идёт из гнезда «USB TO HOST» на пианино в планшет. Если разъёмы не совпадают, нужен переходник OTG.', 'Пианино включено.',
      'На некоторых планшетах OTG включают отдельно: откройте настройки и найдите «OTG».', 'Другие музыкальные приложения закрыты. Если не помогло, выньте кабель и вставьте снова.',
    ] : [
      'Кабель USB идёт из гнезда «USB TO HOST» на пианино в ноутбук.', 'Пианино включено.',
      'Другие музыкальные программы закрыты: в Windows пианино часто занимает только одна.', 'Если не помогло, поставьте с сайта Yamaha «Yamaha Steinberg USB Driver» и перезагрузите ноутбук.',
    ]).map(t => h('li', {}, t)))),
    h('p', {}, 'Проверка связи: ', heard),
    field('Слушать', select('Слушать', ins, ins.some(i => i[0] === settings.input) ? settings.input : 'all', v => setSetting('input', v))),
    field('Аккомпанемент звучит через', select('Аккомпанемент', outs, outs.some(o => o[0] === settings.output) ? settings.output : 'laptop', v => { player.stop(); setSetting('output', v); })),
    field('Озвучивать мои нажатия', seg('Озвучивать', [['auto', 'Авто'], ['on', 'Да'], ['off', 'Нет']], settings.echo, v => setSetting('echo', v)), 'Авто: молчим, если играет само пианино'),
    toggle('Управлять с пианино', settings.edgeKeys, v => setSetting('edgeKeys', v), 'Самая нижняя клавиша: старт и пауза. Самая верхняя: сначала.'),
    !isTablet && toggle('Играть с клавиатуры ноутбука', settings.pcKeys, v => setSetting('pcKeys', v), 'Ряд Z–M и ряд Q–P. Удобно, пока пианино не под рукой.'),
    h('h3', {}, 'Экран и оценка'),
    field('Названия нот', seg('Названия нот', [['ru', 'до ре ми'], ['en', 'C D E']], settings.naming, v => setSetting('naming', v))),
    field('Клавиш на экране', seg('Клавиш на экране', [['88', '88'], ['76', '76'], ['61', '61'], ['song', 'По песне']], settings.keys, v => setSetting('keys', v))),
    field('Строгость ритма', seg('Строгость ритма', [['soft', 'Мягко'], ['normal', 'Обычно'], ['strict', 'Строго']], settings.window, v => setSetting('window', v)), 'Для режима «В темпе»'),
    field('Громкость', h('input', { type: 'range', min: '0', max: '100', value: String(settings.volume * 100), 'aria-label': 'Громкость', oninput: (e: Event) => setSetting('volume', +(e.target as HTMLInputElement).value / 100) })),
    h('p', { class: 'dim' }, 'Звук рояля: Salamander Grand Piano, Alexander Holm, CC BY 3.0. Распознавание: Basic Pitch, Spotify, Apache 2.0.'),
  ], h('button', { class: 'primary', onclick: (e: Event) => (e.target as HTMLElement).closest('dialog')!.close() }, 'Готово'), { wide: true, onclose: off });
}

// ---------- каркас ----------
const nav = h('nav', { 'aria-label': 'Разделы' }, ([['songs', 'Репертуар'], ['free', 'Свободная игра'], ['trainer', 'Тренажёр'], ['progress', 'Прогресс']] as [Tab, string][]).map(([t, n]) => h('button', { 'data-t': t, onclick: () => void go(t) }, n)));
const chip = h('button', { class: 'chip', onclick: openSettings });
let known = false;
midi.onState(() => {
  chip.classList.toggle('on', midi.connected); chip.replaceChildren(icon('cable'), midi.connected ? midi.inputs()[0].name ?? 'Пианино' : 'Пианино не подключено');
  if (midi.connected && !known) toast(`${midi.inputs()[0].name ?? 'Пианино'}: подключено`); else if (!midi.connected && known) toast('Пианино отключилось. Проверьте кабель.');
  known = midi.connected;
});
midi.onPedal(on => synth.setPedal(on));
document.body.append(h('div', { class: 'appbar' }, h('span', { class: 'logo' }, 'Piano'), nav, h('span', { class: 'grow' }), chip, h('button', { class: 'tool', onclick: openSettings, 'aria-label': 'Настройки', title: 'Настройки' }, icon('gear'))), host, file);
initPcKeys();
addEventListener('keydown', e => {
  if (document.querySelector('dialog[open], .pop') || (e.target instanceof HTMLElement && e.target.closest('input:not([type=range]):not([type=checkbox]), select, textarea'))) return;
  if (view?.key?.(e)) e.preventDefault();
});
// Пробел на кнопке, по которой щёлкнули мышью, не должен нажимать её второй раз.
addEventListener('pointerup', () => { const a = document.activeElement; if (a instanceof HTMLElement && a.closest('.ctl, .phead') && a.tagName !== 'SELECT') a.blur(); });
addEventListener('pointerdown', () => synth.resume(), { once: true });
if (isTablet) {
  document.documentElement.classList.add('tablet');
  onShell(() => {
    const pop = document.querySelector<HTMLElement>('.pop'), d = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].pop();
    if (pop) pop.hidePopover();
    else if (d) { if (d.dispatchEvent(new Event('cancel', { cancelable: true }))) d.close(); }
    else if (document.body.classList.contains('playing') || tab !== 'songs') void go('songs');
    else return false;
    return true;
  }, on => { if (on) synth.resume(); else { view?.hide?.(); synth.sleep(); } });
}
(function loop() { requestAnimationFrame(loop); (view as View | null)?.frame?.(); })();
void midi.start();
db.songs().then(s => { mine = s; }).catch(() => toast('Не удалось открыть сохранённую музыку')).finally(() => void go('songs'));
if (import.meta.env.DEV) Object.assign(window, { __pp: { midi, take, open, builtins, go, get mine() { return mine; } } });
