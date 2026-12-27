// Проверка собранного приложения: запускает его с отладочным портом и подставляет «пианино Yamaha» на уровне MIDI-байтов.
// Запуск: node scripts/e2e.mjs <путь к exe> <папка для снимков> [аргумент для exe]
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
const [exe, out, arg] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const app = spawn(exe, [...(arg ? [arg] : []), '--remote-debugging-port=9333', `--user-data-dir=${out}/profile`], { stdio: 'ignore' });
const wait = ms => new Promise(r => setTimeout(r, ms));
let page;
for (let i = 0; i < 60 && !page; i++) { await wait(500); try { page = (await (await fetch('http://127.0.0.1:9333/json')).json()).find(t => t.type === 'page' && t.url.startsWith('app:')); } catch { /* ещё не запустилось */ } }
if (!page) { app.kill(); throw new Error('окно не открылось'); }
const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise(r => { ws.onopen = r; });
let id = 0; const pend = new Map(), errors = [];
ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id) pend.get(d.id)?.(d); else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text); else if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') errors.push(d.params.entry.text); };
const send = (method, params = {}) => new Promise(r => { pend.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const ev = async x => { const r = await send('Runtime.evaluate', { expression: `(async()=>{${x}})()`, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description); return r.result.result.value; };
const shot = async n => writeFileSync(`${out}/${n}.png`, Buffer.from((await send('Page.captureScreenshot')).result.data, 'base64'));
await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable'); await wait(1500);
const log = (k, v) => console.log(k + ':', JSON.stringify(v));
try {
  log('настоящий MIDI', await ev(`const a=await navigator.requestMIDIAccess();return {ok:true,in:[...a.inputs.values()].map(i=>i.name),out:[...a.outputs.values()].map(i=>i.name)}`));
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__in={id:'y1',name:'Digital Piano',state:'connected',onmidimessage:null}; window.__sent=[];
    window.__out={id:'y1o',name:'Digital Piano',state:'connected',send(b,t){__sent.push([...b])},clear(){}};
    window.__acc={inputs:new Map([['y1',__in]]),outputs:new Map([['y1o',__out]]),onstatechange:null};
    navigator.requestMIDIAccess=async()=>__acc;
    window.B=(...b)=>__in.onmidimessage({data:new Uint8Array(b),timeStamp:performance.now()});
    window.W=ms=>new Promise(r=>setTimeout(r,ms));` });
  await send('Page.reload'); await wait(2500);
  log('подключение', await ev(`return document.querySelector('.chip').textContent`));
  log('игра', await ev(`[...document.querySelectorAll('.song .open')].find(b=>b.textContent.includes('Ода')).click(); await W(1500);
    const S=()=>document.querySelector('.live').textContent, st=()=>document.querySelector('.status').textContent;
    document.querySelector('.primary.round').click(); await W(1300); B(0xfe); B(0xf8);
    B(0x90,64,80); B(0x91,64,80); B(0x90,48,70); await W(200); const a=S(); B(0x90,64,0); B(0x81,64,0); B(0x80,48,64); await W(700);
    B(0x90,71,90); await W(150); return {двеВерныеСразу:a, послеОшибки:S(), статус:st(), зелёных:document.querySelectorAll('.n-hit').length}`));
  await shot('01-ошибка');
  log('кабель выдернули', await ev(`__in.state='disconnected';__acc.onstatechange();await W(200);const c=document.querySelector('.toast').textContent;__in.state='connected';__acc.onstatechange();await W(200);return [c,document.querySelector('.toast').textContent]`));
  log('в темпе + пробел', await ev(`[...document.querySelectorAll('.seg button')].find(b=>b.textContent==='В темпе').click(); return 1`));
  const key = async (code, k) => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, code, key: k, windowsVirtualKeyCode: 32 }); };
  await key('Space', ' '); await wait(900); await shot('02-отсчёт'); await wait(5500); await shot('03-в-темпе');
  log('темп без игры', await ev(`return document.querySelector('.live').textContent`));
  log('аккомпанемент в пианино', await ev(`const s=JSON.parse(localStorage.getItem('settings')||'{}');s.output='y1o';localStorage.setItem('settings',JSON.stringify(s));return 1`));
  await send('Page.reload'); await wait(2000);
  log('ноты ушли в пианино', await ev(`document.querySelector('.resume').click();await W(1200);[...document.querySelectorAll('.seg button')].find(b=>b.textContent==='Слушать').click();__sent.length=0;document.querySelector('.primary.round').click();await W(2500);const on=__sent.filter(b=>b[0]===0x90).map(b=>b[1]);document.querySelector('.primary.round').click();return on`));
  log('видеокарта', await ev(`const g=document.createElement('canvas').getContext('webgl2');return g.getParameter(g.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL)`));
  // Звук → ноты в собранной версии: синтезируем гамму и «бросаем» файл в окно
  log('распознавание', await ev(`const sr=22050,ps=[60,62,64,65,67,69,71,72],n=sr*5,b=new DataView(new ArrayBuffer(44+n*2)),T=(o,s)=>[...s].forEach((c,i)=>b.setUint8(o+i,c.charCodeAt(0)));
    T(0,'RIFF');b.setUint32(4,36+n*2,true);T(8,'WAVEfmt ');b.setUint32(16,16,true);b.setUint16(20,1,true);b.setUint16(22,1,true);b.setUint32(24,sr,true);b.setUint32(28,sr*2,true);b.setUint16(32,2,true);b.setUint16(34,16,true);T(36,'data');b.setUint32(40,n*2,true);
    for(let i=0;i<n;i++){const k=Math.floor(i/sr/.5),t=i/sr-k*.5;let v=0;if(ps[k]){const f=440*2**((ps[k]-69)/12);for(let h=1;h<6;h++)v+=Math.sin(6.283*f*h*t)/h**1.6*Math.exp(-t*3*h**.5)}b.setInt16(44+i*2,v*9000,true)}
    const dt=new DataTransfer();dt.items.add(new File([b.buffer],'гамма.wav',{type:'audio/wav'}));const t0=performance.now();window.dispatchEvent(new DragEvent('drop',{dataTransfer:dt}));
    while(performance.now()-t0<100000&&!document.querySelector('.toast')?.textContent.startsWith('Готово'))await W(300);return [document.querySelector('.toast')?.textContent,Math.round((performance.now()-t0)/1000)+' с',document.querySelector('dialog')?.innerText??'']`));
  await wait(1200); await shot('04-из-звука');
} catch (e) { console.log('СБОЙ', e.message); await shot('сбой'); process.exitCode = 1; }
log('ошибки страницы', errors);
void send('Browser.close'); await wait(1000); ws.close(); app.kill(); process.exit();
