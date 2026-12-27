import * as tf from '@tensorflow/tfjs';
import { setWasmPaths } from '@tensorflow/tfjs-backend-wasm';
import { outputToNotesPoly } from '@spotify/basic-pitch';

// Нейросеть Basic Pitch (Spotify), работает на самом устройстве без интернета.
// Считаем процессором (WASM), а не видеокартой: на планшетах видеокарта часто считает с половинной точностью,
// и модель не слышит ничего, а на ноутбуке дольше «прогревается», чем процессор обрабатывает короткую песню.
// Цикл обработки свой: библиотечный не освобождает память. Окна идут строго по одному:
// модель нормирует громкость по всему пакету, и на пакете из нескольких окон сигнал длительности проседает в разы.
const SR = 22050, HOP = 256, WIN = SR * 2 - HOP, OVER = 30, PAD = OVER / 2 * HOP, STEP = WIN - OVER * HOP;
let model: Promise<tf.GraphModel> | null = null;
setWasmPaths(new URL('wasm/', document.baseURI).href);
// Единственная операция модели, которой нет в WASM: деление, где x / 0 = 0.
tf.registerKernel({ kernelName: 'DivNoNan', backendName: 'wasm', kernelFunc: ({ inputs }) => {
  const a = tf.engine().makeTensorFromTensorInfo(inputs.a as tf.TensorInfo), b = tf.engine().makeTensorFromTensorInfo(inputs.b as tf.TensorInfo);
  return tf.tidy(() => { const z = tf.equal(b, 0); return tf.where(z, tf.zerosLike(a), tf.div(a, tf.where(z, tf.onesLike(b), b))); });
} });

export interface Heard { frames: number[][]; onsets: number[][]; per: number }

export async function analyze(mono: Float32Array, progress: (p: number) => void): Promise<Heard> {
  await tf.setBackend('wasm');
  model ??= tf.loadGraphModel(new URL('model/model.json', document.baseURI).href);
  const m = await model, total = Math.ceil(mono.length / STEP);
  const frames: number[][] = [], onsets: number[][] = [];
  let per = 0;
  for (let w = 0; w < total; w++) {
    progress(w / total);
    await new Promise(r => setTimeout(r)); // даём экрану обновиться и сработать кнопке «Отмена»
    const buf = new Float32Array(WIN), from = w * STEP - PAD, a = Math.max(0, from);
    buf.set(mono.subarray(a, Math.max(a, Math.min(mono.length, from + WIN))), a - from);
    const [f, o] = tf.tidy(() => {
      const [x, y] = m.execute(tf.tensor3d(buf, [1, WIN, 1]), ['Identity_1', 'Identity_2']) as tf.Tensor3D[];
      const cut = (t: tf.Tensor3D) => t.slice([0, OVER / 2, 0], [-1, t.shape[1] - OVER, -1]);
      return [cut(x), cut(y)];
    });
    const [fd, od] = await Promise.all([f.data(), o.data()]);
    per = f.shape[1]; const P = f.shape[2];
    f.dispose(); o.dispose();
    for (let i = 0; i < per; i++) { frames.push(Array.from(fd.subarray(i * P, (i + 1) * P))); onsets.push(Array.from(od.subarray(i * P, (i + 1) * P))); }
  }
  return { frames, onsets, per };
}

/** Чувствительность 0…1: выше — больше тихих нот, но и больше лишних. */
export function extract(h: Heard, sens: number, infer = false) {
  const on = 0.75 - 0.5 * sens, fr = 0.42 - 0.26 * sens;
  const time = (f: number) => (Math.floor(f / h.per) * STEP + f % h.per * HOP) / SR;
  return outputToNotesPoly(h.frames.map(r => r.slice()), h.onsets.map(r => r.slice()), on, fr, 6, infer, null, null, false)
    .map(n => ({ t: time(n.startFrame), d: time(n.startFrame + n.durationFrames) - time(n.startFrame), p: n.pitchMidi, v: n.amplitude }));
}
export const transcribe = async (mono: Float32Array, sens: number, progress: (p: number) => void) => extract(await analyze(mono, progress), sens);
