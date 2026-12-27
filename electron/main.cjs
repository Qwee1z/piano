const { app, BrowserWindow, protocol, session, net, powerSaveBlocker, shell, Menu } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');

// Свой протокол вместо file://: нужен для загрузки модели, звуков и постоянного хранилища.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

const ROOT = path.join(__dirname, '..', 'dist');
const DEV = process.env.PANPIANO_DEV_URL;
// Electron спрашивает доступ к пианино под именем midiSysex, даже если SysEx не нужен.
const ALLOWED = new Set(['midi', 'midiSysex', 'fullscreen']);
let win = null;

function isOurs(url) {
  return !!url && (url.startsWith('app://panpiano') || (!!DEV && url.startsWith(DEV)));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1000, minHeight: 640,
    backgroundColor: '#101114', title: 'Piano', show: false,
    icon: path.join(ROOT, 'icon.png'),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!isOurs(url)) e.preventDefault(); });
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') win.setFullScreen(!win.isFullScreen());
  });
  win.on('closed', () => { win = null; });
  win.loadURL(DEV || 'app://panpiano/index.html');
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    protocol.handle('app', (req) => {
      const rel = decodeURIComponent(new URL(req.url).pathname).replace(/^\/+/, '') || 'index.html';
      const file = path.normalize(path.join(ROOT, rel));
      if (!file.startsWith(ROOT + path.sep)) return new Response('Forbidden', { status: 403 });
      return net.fetch(pathToFileURL(file).toString());
    });
    session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(ALLOWED.has(perm) && isOurs(wc.getURL())));
    session.defaultSession.setPermissionCheckHandler((_wc, perm, origin) => ALLOWED.has(perm) && isOurs(origin));
    Menu.setApplicationMenu(null);
    // Во время занятия пользователь трогает пианино, а не мышь: экран не должен гаснуть.
    powerSaveBlocker.start('prevent-display-sleep');
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
