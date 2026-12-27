// Собирает APK для планшета без Gradle: aapt2 → javac → d8 → zipalign → apksigner.
// Запуск: node scripts/build-apk.mjs [--debug] [--skip-web]
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const debug = process.argv.includes('--debug');
const sdk = process.env.ANDROID_HOME || join(process.env.LOCALAPPDATA ?? '', 'Android/Sdk');
const newest = d => readdirSync(d).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
const bt = join(sdk, 'build-tools', newest(join(sdk, 'build-tools')));
const jar = join(sdk, 'platforms/android-35/android.jar');
const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin/') : '';
const run = (exe, args) => execFileSync(exe, args, { stdio: ['ignore', 'pipe', 'inherit'] });
const tool = (name, args) => run(java + 'java', ['-cp', join(bt, 'lib', name + '.jar'), ...args]);
const files = d => readdirSync(d, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => join(f.parentPath, f.name));

/** Собирает один APK из папки с манифестом, src и (если есть) res. */
export function apk({ src, out, work, assets, version = '1.0', code = 1 }) {
  mkdirSync(join(work, 'classes'), { recursive: true });
  const base = join(work, 'base.apk'), res = join(work, 'res.zip');
  const link = ['link', '-o', base, '-I', jar, '--manifest', join(src, 'AndroidManifest.xml'), '--min-sdk-version', '26', '--target-sdk-version', '35', '--version-code', String(code), '--version-name', version];
  if (debug) link.push('--debug-mode');
  if (existsSync(join(src, 'res'))) { run(join(bt, 'aapt2'), ['compile', '--dir', join(src, 'res'), '-o', res]); link.push(res); }
  run(join(bt, 'aapt2'), link);
  run(java + 'javac', ['-encoding', 'UTF-8', '-Xlint:-options', '--release', '11', '-cp', jar, '-d', join(work, 'classes'), ...files(join(src, 'src')).filter(f => f.endsWith('.java'))]);
  tool('d8', ['com.android.tools.r8.D8', debug ? '--debug' : '--release', '--min-api', '26', '--lib', jar, '--output', work, ...files(join(work, 'classes'))]);
  run(java + 'jar', ['-uf', base, '-C', work, 'classes.dex']);
  // Через aapt2 -A нельзя: на Windows он пишет пути с обратной чертой, и Android не находит файлы.
  if (assets) run(java + 'jar', ['-uf', base, '-C', assets, 'assets']);
  const aligned = join(work, 'aligned.apk');
  run(join(bt, 'zipalign'), ['-f', '-p', '4', base, aligned]);
  // Ключ подписи свой и постоянный: без него новую версию нельзя поставить поверх старой.
  const ks = 'android/keys/piano.jks', pw = 'android/keys/password.txt';
  if (!existsSync(ks)) {
    mkdirSync('android/keys', { recursive: true });
    writeFileSync(pw, randomBytes(18).toString('hex'));
    run(java + 'keytool', ['-genkeypair', '-keystore', ks, '-storepass:file', pw, '-alias', 'piano', '-keyalg', 'RSA', '-keysize', '3072', '-validity', '14600', '-dname', 'CN=Piano']);
  }
  tool('apksigner', ['com.android.apksigner.ApkSignerTool', 'sign', '--ks', ks, '--ks-pass', 'file:' + pw, '--ks-key-alias', 'piano', '--v4-signing-enabled', 'false', '--out', out, aligned]);
  console.log(`${out}: ${(statSync(out).size / 1e6).toFixed(1)} МБ`);
}

const { version } = JSON.parse(readFileSync('package.json', 'utf8')), [a, b, c] = version.split('.').map(Number);
// Рабочая папка целиком создаётся этим скриптом, поэтому её можно очищать.
rmSync('dist-android', { recursive: true, force: true });
mkdirSync('release', { recursive: true });
if (!process.argv.includes('--skip-web')) execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], { stdio: ['ignore', 'ignore', 'inherit'] });
cpSync('dist', 'dist-android/web/assets/www', { recursive: true });
apk({ src: 'android', out: `release/Piano-${version}${debug ? '-debug' : ''}.apk`, work: 'dist-android/app', assets: 'dist-android/web', version, code: a * 10000 + b * 100 + c });
if (debug) apk({ src: 'android/test-piano', out: 'release/test-piano-debug.apk', work: 'dist-android/test' });
