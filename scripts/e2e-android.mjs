// Проверка APK на эмуляторе или планшете: отладочная сборка + «тестовое пианино» через системный MIDI Android.
// Сначала: node scripts/build-apk.mjs --debug, установить оба APK. Запуск: node scripts/e2e-android.mjs <папка для снимков> [номер устройства]
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [out, serial] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const adbExe = join(process.env.ANDROID_HOME || join(process.env.LOCALAPPDATA ?? '', 'Android/Sdk'), 'platform-tools/adb');
const adb = (...a) => execFileSync(adbExe, [...(serial ? ['-s', serial] : []), ...a], { maxBuffer: 1 << 26 });
const sh = c => adb('shell', c).toString().trim();
const wait = ms => new Promise(r => setTimeout(r, ms));
const play = hex => sh(`am broadcast -a app.piano.PLAY --es hex ${hex}`);

sh('settings put secure immersive_mode_confirmations confirmed'); // системная подсказка при первом запуске перехватывает кнопку «Назад»
sh('am force-stop app.piano.tablet'); sh('logcat -c'); sh('am start -W -n app.piano.tablet/.MainActivity');
let pid = ''; for (let i = 0; i < 20 && !pid; i++) { await wait(500); try { pid = sh('pidof app.piano.tablet'); } catch { /* ещё запускается */ } }
adb('forward', 'tcp:9444', `localabstract:webview_devtools_remote_${pid}`);
let page; for (let i = 0; i < 40 && !page; i++) { await wait(500); try { page = (await (await fetch('http://127.0.0.1:9444/json')).json()).find(t => t.type === 'page'); } catch { /* ещё не готово */ } }
if (!page) throw new Error('страница не открылась');
const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise(r => { ws.onopen = r; });
let id = 0, bad = 0; const pend = new Map(), errors = [];
ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id) pend.get(d.id)?.(d); else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text); else if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') errors.push(d.params.entry.text); };
const send = (method, params = {}) => new Promise(r => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const ev = async x => { const r = await send('Runtime.evaluate', { expression: `(async()=>{${x}})()`, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description); return r.result.result.value; };
const shot = async n => writeFileSync(join(out, n + '.png'), Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64'));
const check = (name, ok, info) => { if (!ok) bad++; console.log(ok ? 'да ' : 'НЕТ', name, JSON.stringify(info ?? '')); };
const until = async (x, ms = 5000) => { for (const t = Date.now(); Date.now() - t < ms; await wait(100)) if (await ev(`return !!(${x})`)) return true; return false; };
const click = t => ev(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim().startsWith(${JSON.stringify(t)})).click()`);
/** Настоящее касание экрана по центру элемента. */
const tap = async sel => { const [x, y] = await ev(`const r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(),d=devicePixelRatio;return [(r.x+r.width/2)*d,(r.y+r.height/2)*d]`); sh(`input tap ${Math.round(x)} ${Math.round(y)}`); };
const live = () => ev(`return document.querySelector('.live').textContent`);
await send('Runtime.enable'); await send('Log.enable');

try {
  await until(`document.querySelector('.song')`, 15000);
  console.log('экран', await ev(`return [innerWidth,innerHeight,devicePixelRatio,navigator.userAgent.match(/Chrome.\\d+/)[0]]`));
  check('пианино подключилось', await until(`document.querySelector('.chip').classList.contains('on')`), await ev(`return document.querySelector('.chip').textContent`));
  await shot('01-репертуар');
  await ev(`[...document.querySelectorAll('.song .open')].find(b=>b.textContent.includes('Ода')).click()`); await wait(2500);
  await tap('.primary.round'); await until(`document.querySelector('.status').textContent==='Жду ноту'`);
  // Одним куском две ноты, служебные байты и «бегущий статус» — так шлют настоящие инструменты.
  play('fef890405030466480 4000'.replace(' ', '')); play('904050'); await wait(400);
  const a = await live(); play('90405030 46'.replace(' ', '')); await wait(700); const b = await live();
  check('верные ноты приняты', /Подряд\s*[2-9]/.test(b), [a, b]);
  play('9047 5a'.replace(' ', '')); await wait(250); await shot('02-ошибка'); const c = await live();
  check('ошибка посчитана', /Ошибки\s*[1-9]/.test(c), c);
  play('804000'); play('803000'); play('804700');
  sh('input keyevent 4'); check('кнопка «Назад» вернула к списку', await until(`!document.body.classList.contains('playing')`));

  await ev(`document.querySelector('[aria-label="Настройки"]').click()`); await wait(400); await shot('03-настройки');
  const opts = await ev(`return [...document.querySelector('[aria-label="Аккомпанемент"]').options].map(o=>o.textContent)`);
  check('пианино есть среди выходов', opts.length > 1, opts);
  await ev(`const s=document.querySelector('[aria-label="Аккомпанемент"]');s.selectedIndex=1;s.dispatchEvent(new Event('change'))`);
  sh('input keyevent 4'); check('«Назад» закрыла настройки', await until(`!document.querySelector('dialog')`));
  await ev(`[...document.querySelectorAll('.song .open')].find(b=>b.textContent.includes('Сияй')).click()`); await wait(1500);
  await click('Слушать'); await tap('.primary.round'); await wait(3500); await shot('04-слушать');
  await tap('.primary.round'); await wait(300);
  const got = sh('logcat -d -s FakePiano:I | grep "got 90" || true').split('\n').filter(Boolean);
  check('аккомпанемент ушёл в пианино', got.length > 2, got.slice(0, 3).map(l => l.split('FakePiano:')[1]));
  await ev(`const s=JSON.parse(localStorage.getItem('settings'));s.output='laptop';localStorage.setItem('settings',JSON.stringify(s))`);

  sh('input keyevent 4'); await wait(600);

  await click('Свободная игра'); await wait(600);
  // Аккорд тремя пальцами по нарисованным клавишам
  const pts = await ev(`const r=document.querySelector('canvas.stage').getBoundingClientRect(),w=r.width/52;return [23,25,27].map(i=>({x:r.x+(i+.5)*w,y:r.bottom-14}))`);
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts.map((p, i) => ({ ...p, id: i })) }); await wait(300);
  const chord = await ev(`return [document.querySelector('.chord').textContent,document.querySelector('.cnames').textContent]`); await shot('05-аккорд');
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await wait(200);
  check('аккорд пальцами', chord[1].trim().split(/\s+/).length === 3, chord);
  check('пальцы отпущены', (await ev(`return document.querySelector('.cnames').textContent`)) === '');
  await click('Тренажёр'); await wait(900); await shot('06-тренажёр');
  await click('Репертуар'); await wait(500);

  // Звук → ноты: гамма, как в проверке для ноутбука
  await ev(`const sr=22050,ps=[60,62,64,65,67,69,71,72],n=sr*5,b=new DataView(new ArrayBuffer(44+n*2)),T=(o,s)=>[...s].forEach((c,i)=>b.setUint8(o+i,c.charCodeAt(0)));
    T(0,'RIFF');b.setUint32(4,36+n*2,true);T(8,'WAVEfmt ');b.setUint32(16,16,true);b.setUint16(20,1,true);b.setUint16(22,1,true);b.setUint32(24,sr,true);b.setUint32(28,sr*2,true);b.setUint16(32,2,true);b.setUint16(34,16,true);T(36,'data');b.setUint32(40,n*2,true);
    for(let i=0;i<n;i++){const k=Math.floor(i/sr/.5),t=i/sr-k*.5;let v=0;if(ps[k]){const f=440*2**((ps[k]-69)/12);for(let h=1;h<6;h++)v+=Math.sin(6.283*f*h*t)/h**1.6*Math.exp(-t*3*h**.5)}b.setInt16(44+i*2,v*9000,true)}
    const dt=new DataTransfer();dt.items.add(new File([b.buffer],'гамма.wav',{type:'audio/wav'}));window.dispatchEvent(new DragEvent('drop',{dataTransfer:dt}))`);
  const t0 = Date.now(), okA = await until(`document.querySelector('.toast')?.textContent.startsWith('Готово')`, 100000);
  check('распознавание звука', okA, [await ev(`return document.querySelector('.toast')?.textContent??document.querySelector('dialog')?.textContent`), Math.round((Date.now() - t0) / 1000) + ' с']);
  await wait(800); await shot('07-из-звука');

  // Сворачивание в конце: эмулятор Android 17 иногда падает, когда снимает миниатюру окна
  await click('Слушать'); await tap('.primary.round'); await wait(1300); sh('input keyevent 3'); await wait(1500);
  const p1 = await ev(`return document.querySelector('.tl .num').textContent`); await wait(1200);
  const p2 = await ev(`return document.querySelector('.tl .num').textContent`);
  check('в фоне музыка остановилась', p1 === p2 && !p1.startsWith('0:00'), [p1, p2]);
  sh('am start -W -n app.piano.tablet/.MainActivity'); await wait(1200);
  check('после возврата экран на месте', await ev(`return document.body.classList.contains('playing')`));
} catch (e) { bad++; console.log('СБОЙ', e.message); await shot('сбой'); }
check('ошибок на странице нет', !errors.length, errors.slice(0, 5));
ws.close(); console.log(bad ? `НЕ ПРОШЛО: ${bad}` : 'ВСЁ ПРОШЛО'); process.exit(bad ? 1 : 0);
