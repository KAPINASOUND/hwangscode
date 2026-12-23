'use strict';
const { app, BrowserWindow, ipcMain, session, desktopCapturer, shell, Menu, screen, globalShortcut, Tray, protocol, dialog } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');

if (!app.requestSingleInstanceLock()) app.exit(0);
app.setAppUserModelId('app.hwangscode.desktop');
// 통화 상대 소리가 클릭 없이도 재생되도록
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// 화면공유: AV1 도 그래픽카드로 압축하고, 찍은 화면을 CPU 로 옮기지 않고 그래픽카드 안에서 바로 넘긴다
app.commandLine.appendSwitch('enable-features', 'WebRtcAV1HWEncode,WebRtcAllowWgcUsingTexture');

// 앱 화면은 hwangs://app/ 이라는 내부 주소로 연다 (파일로 바로 열면 소리 처리 기능이 막힌다)
const PUB = path.join(__dirname, 'server', 'public');
const PAGE_URL = 'hwangs://app/index.html';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.woff': 'font/woff' };
protocol.registerSchemesAsPrivileged([{ scheme: 'hwangs', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
let win, tray, quitting = false, sources = new Map(), picked = null;
const fromApp = (e) => !!e.senderFrame && e.senderFrame.url.split(/[?#]/)[0] === PAGE_URL;

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 820, minHeight: 540,
    backgroundColor: '#070909', title: '황스코드', autoHideMenuBar: true, show: !process.argv.includes('--hidden'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  Menu.setApplicationMenu(null);
  win.loadURL(PAGE_URL);
  win.webContents.on('will-navigate', (e) => { if (e.url.split(/[?#]/)[0] !== PAGE_URL) e.preventDefault(); }); // 서버에서 나갈 때 앱 화면을 새로 여는 것만 허용
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (frameName === 'pip' && url === 'about:blank') return { action: 'allow', overrideBrowserWindowOptions: {
      frame: false, show: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, resizable: true, maximizable: false, minimizable: false, fullscreenable: false,
      minWidth: 240, minHeight: 135, backgroundColor: '#000000', title: '황스코드 PIP', ...pipBounds(),
      webPreferences: { backgroundThrottling: false } } };
    if (frameName === 'overlay' && url === 'about:blank') return { action: 'allow', overrideBrowserWindowOptions: {
      frame: false, transparent: true, show: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, resizable: false, hasShadow: false,
      title: '황스코드 말하는 사람', ...overBounds(), webPreferences: { backgroundThrottling: false } } };
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', (w, d) => { if (d.frameName === 'pip') setupPip(w); if (d.frameName === 'overlay') setupOverlay(w); });
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); askClose(); } });
  win.on('closed', () => { win = null; if (pip && !pip.isDestroyed()) pip.close(); });
}

/* ---------- 닫기(X)를 누르면 최소화할지 종료할지 묻는다. 창은 화면(index.html 의 dQuit)이 그린다 ---------- */
let asking = false, askTimer = null;
function askClose() {
  if (asking || askTimer) return;
  showWin();
  askTimer = setTimeout(askPlain, 1500); // 화면이 멈춰 대답이 없으면 윈도우 기본 창으로 묻는다
  win.webContents.send('ask-close');
}
function closeAs(what) {
  if (what === 'hide' && win) win.hide(); // 통화는 이어지고 작업 표시줄 아이콘으로 다시 연다
  if (what === 'quit') app.quit();
}
async function askPlain() {
  askTimer = null; asking = true;
  try {
    const { response } = await dialog.showMessageBox(win, { type: 'question', title: '황스코드', message: '황스코드를 종료할까요?', buttons: ['최소화', '종료', '취소'], defaultId: 0, cancelId: 2, noLink: true });
    closeAs(['hide', 'quit'][response]);
  } finally { asking = false; }
}
ipcMain.on('ask-shown', (e) => { if (fromApp(e)) { clearTimeout(askTimer); askTimer = null; } });
ipcMain.on('close-as', (e, what) => { if (fromApp(e)) closeAs(what); });
/* ---------- 말하는 사람 이름 표시 ---------- */
let overAt = 'tl';
function overBounds() {
  const a = screen.getPrimaryDisplay().bounds, width = 210, height = 180, gap = 16;
  return { width, height, x: overAt[1] === 'r' ? a.x + a.width - width - gap : a.x + gap, y: overAt[0] === 'b' ? a.y + a.height - height - gap : a.y + gap };
}
function setupOverlay(w) {
  w.setAlwaysOnTop(true, 'screen-saver'); w.setContentProtection(true); w.setIgnoreMouseEvents(true);
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.showInactive();
}

/* ---------- PIP: 게임 위에 뜨는 작은 창. 게임에는 손대지 않는 일반 창이다 ---------- */
let pip = null, pipOpt = { corner: 'tr', size: '480', op: 100, bounds: null }, aspect = 16 / 9, adjusting = false;
const tell = (type, v) => { if (win) win.webContents.send('pip', type, v); };
function pipBounds() {
  const b = pipOpt.bounds;
  if (pipOpt.corner === 'free' && b) { // 모니터가 빠졌을 때 화면 밖에 남지 않게
    const a = screen.getDisplayMatching(b).workArea;
    const width = pipOpt.size === 'free' ? b.width : Number(pipOpt.size), height = Math.round(width / aspect);
    return { width, height, x: Math.max(a.x, Math.min(b.x, a.x + a.width - width)), y: Math.max(a.y, Math.min(b.y, a.y + a.height - height)) };
  }
  const a = screen.getPrimaryDisplay().bounds, gap = 16, c = pipOpt.corner;
  const width = pipOpt.size === 'free' && b ? b.width : Number(pipOpt.size) || 480, height = Math.round(width / aspect);
  return { width, height, x: c[1] === 'l' ? a.x + gap : a.x + a.width - width - gap, y: c[0] === 'b' ? a.y + a.height - height - gap : a.y + gap };
}
function setAdjust(on) {
  adjusting = on;
  if (!pip) return;
  pip.setIgnoreMouseEvents(!on); // 평소에는 클릭이 게임으로 통과한다
  tell('adjust', on);
  if (!on) return;
  if (!pip.isVisible()) { pip.showInactive(); tell('visible', true); }
}
function setupPip(w) {
  pip = w;
  w.setAlwaysOnTop(true, 'screen-saver');
  w.setContentProtection(true); // 내 화면공유에 PIP 가 찍히지 않게
  w.setOpacity(pipOpt.op / 100);
  w.setAspectRatio(aspect);
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  setAdjust(false);
  w.showInactive();
  const moved = () => { if (adjusting && !w.isDestroyed()) { pipOpt.bounds = w.getBounds(); pipOpt.corner = pipOpt.size = 'free'; tell('bounds', pipOpt.bounds); } };
  w.on('moved', moved); w.on('resized', moved);
  const okP = globalShortcut.register('Control+Shift+P', () => { if (!pip) return; const v = !pip.isVisible(); v ? pip.showInactive() : pip.hide(); tell('visible', v); });
  const okL = globalShortcut.register('Control+Shift+L', () => setAdjust(!adjusting));
  if (!okP || !okL) console.warn('PIP 단축키를 다른 프로그램이 쓰고 있습니다');
  w.on('closed', () => { if (pip === w) { pip = null; adjusting = false; globalShortcut.unregister('Control+Shift+P'); globalShortcut.unregister('Control+Shift+L'); } });
}
function readOpt(o) {
  const n = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(v)) || 0));
  pipOpt = {
    corner: ['tr', 'tl', 'br', 'bl', 'free'].includes(o.corner) ? o.corner : 'tr',
    size: o.size === 'free' && o.bounds ? 'free' : String(n(o.size, 240, 1280) || 480), op: n(o.op, 30, 100),
    bounds: o.bounds ? { x: n(o.bounds.x, -20000, 20000), y: n(o.bounds.y, -20000, 20000), width: n(o.bounds.width, 240, 3840), height: n(o.bounds.height, 135, 2160) } : null,
  };
}

app.whenReady().then(() => {
  protocol.handle('hwangs', async (req) => {
    const f = path.join(PUB, path.basename(new URL(req.url).pathname) || 'index.html');
    try { return new Response(await fs.promises.readFile(f), { headers: { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' } }); }
    catch { return new Response('', { status: 404 }); }
  });
  const ses = session.defaultSession;
  const allowed = new Set(['media', 'display-capture', 'notifications', 'fullscreen', 'speaker-selection', 'clipboard-sanitized-write']);
  ses.setPermissionRequestHandler((_wc, perm, cb) => cb(allowed.has(perm)));
  ses.setPermissionCheckHandler((_wc, perm) => allowed.has(perm));

  ipcMain.handle('sources', async (e) => {
    if (!fromApp(e)) return [];
    const list = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 } });
    sources = new Map(list.map((s) => [s.id, s]));
    return list.map((s) => ({ id: s.id, name: s.name, thumb: s.thumbnail.toDataURL(), screen: s.id.startsWith('screen:') }));
  });
  ipcMain.handle('pip-prepare', (e, o) => { if (fromApp(e)) readOpt(o); });
  ipcMain.on('pip-set', (e, o) => { if (!fromApp(e)) return; readOpt(o); if (pip) { pip.setOpacity(pipOpt.op / 100); pip.setBounds(pipBounds()); } });
  ipcMain.on('pip-aspect', (e, a) => {
    if (!fromApp(e) || !(a > 0.2 && a < 6) || Math.abs(a - aspect) < 0.01) return;
    aspect = a; if (pip) { pip.setAspectRatio(a); pip.setBounds(pipBounds()); }
  });
  ipcMain.handle('pick', (e, id, audio) => {
    if (!fromApp(e) || !sources.has(id)) return false;
    picked = { video: sources.get(id), audio: !!audio };
    return true;
  });
  ses.setDisplayMediaRequestHandler((req, cb) => {
    const p = picked; picked = null;
    if (!p) { try { cb({}); } catch {} return; }
    // 화면 쪽에서 restrictOwnAudio 를 요청하므로 Windows 11 에서는 황스코드 자신의 소리가 빠진다
    cb(p.audio && process.platform === 'win32' ? { video: p.video, audio: 'loopback' } : { video: p.video });
  });
  let muteKey = '';
  ipcMain.handle('mute-key', (e, key) => {
    if (!fromApp(e)) return false;
    if (muteKey) globalShortcut.unregister(muteKey);
    muteKey = ['Control+Shift+M', 'Alt+M', 'F9'].includes(key) ? key : '';
    if (!muteKey) return true;
    const ok = globalShortcut.register(muteKey, () => { if (win) win.webContents.send('mute'); });
    if (!ok) muteKey = '';
    return ok;
  });
  ipcMain.handle('over-prepare', (e, c) => { if (fromApp(e) && ['tl', 'tr', 'bl', 'br'].includes(c)) overAt = c; });
  ipcMain.on('autostart', (e, on) => { if (fromApp(e) && app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!on, args: ['--hidden'] }); });
  createWindow();
  tray = new Tray(path.join(__dirname, 'server', 'public', 'icon.png'));
  tray.setToolTip('황스코드');
  tray.setContextMenu(Menu.buildFromTemplate([{ label: '열기', click: showWin }, { label: '끝내기', click: () => app.quit() }]));
  tray.on('click', showWin);
  setupUpdate();
});
function showWin() { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } }

/* ---------- 자동 업데이트: GitHub Releases 에서 받아 두고, 다시 시작할 때 적용 ---------- */
let checkNow = async () => ({ state: 'fail' }), upReady = '';
ipcMain.on('version', (e) => { e.returnValue = app.getVersion(); });
ipcMain.handle('check-update', (e) => (fromApp(e) ? checkNow() : { state: 'fail' })); // 설정 창의 "업데이트 확인"
function setupUpdate() {
  if (!app.isPackaged) return;
  let up;
  try { up = require('electron-updater').autoUpdater; } catch (e) { return console.warn('업데이트 모듈 없음', e.message); }
  up.autoDownload = true; up.autoInstallOnAppQuit = true;
  up.on('error', (e) => { console.warn('업데이트 확인 실패', e.message); if (win) win.webContents.send('update-error'); });
  up.on('update-downloaded', (i) => { upReady = i.version; if (win) win.webContents.send('update', i.version); });
  ipcMain.on('install', (e) => { if (fromApp(e)) { quitting = true; up.quitAndInstall(true, true); } });
  checkNow = async () => {
    if (upReady) return { state: 'ready', version: upReady };
    try {
      const r = await up.checkForUpdates();
      if (!r) return { state: 'fail' };
      if (r.downloadPromise) r.downloadPromise.catch(() => {}); // 받다가 실패하면 위의 error 에서 알린다
      if (upReady) return { state: 'ready', version: upReady };
      return r.isUpdateAvailable ? { state: 'loading', version: r.updateInfo.version } : { state: 'latest' };
    } catch (e) { return { state: /app-update\.yml/.test(e.message) ? 'local' : 'fail' }; } // local: Releases 에서 받지 않고 직접 만든 앱
  };
  const check = () => checkNow();
  setTimeout(check, 5000); setInterval(check, 4 * 3600e3);
}
app.on('before-quit', () => { quitting = true; });
ipcMain.on('build', (e) => { e.returnValue = Number(os.release().split('.')[2]) || 0; });
app.on('second-instance', showWin);
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
