'use strict';
const { app, BrowserWindow, ipcMain, session, desktopCapturer, shell, Menu, screen, globalShortcut, Tray, protocol, dialog } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawn } = require('child_process');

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
/* 통화 중에는 게임이 CPU 를 다 써도 목소리가 밀리지 않게 황스코드의 순서를 앞당긴다. 통화가 끝나면 되돌린다.
   크로미움이 스스로 순위를 되돌리거나 새 프로세스를 만들 수 있어 3초마다 다시 본다. 그래픽 쪽은 원래 순위가 높아 손대지 않는다 */
let boosting = null;
const boosted = new Map(); // pid -> 원래 순위
function boostCall(on) {
  clearInterval(boosting); boosting = null;
  if (process.platform !== 'win32') return;
  const { PRIORITY_HIGH } = os.constants.priority;
  if (!on) {
    for (const [pid, was] of boosted) try { if (os.getPriority(pid) === PRIORITY_HIGH) os.setPriority(pid, was); } catch {}
    return boosted.clear();
  }
  const lift = () => {
    const live = app.getAppMetrics().filter((m) => ['Browser', 'Tab', 'Utility'].includes(m.type)).map((m) => m.pid);
    for (const pid of boosted.keys()) if (!live.includes(pid)) boosted.delete(pid);
    for (const pid of live) try { const was = os.getPriority(pid); if (was !== PRIORITY_HIGH) { os.setPriority(pid, PRIORITY_HIGH); if (!boosted.has(pid)) boosted.set(pid, was); } } catch {}
  };
  lift(); boosting = setInterval(lift, 3000);
}
let win, tray, quitting = false, sources = new Map(), sounds = new Set(), picked = null;
const build = Number(os.release().split('.')[2]) || 0;
/* 화면 공유의 "출력 소리만": 소리를 내는 프로그램을 지켜보다가 하나씩 따로 잡는다 (Windows 11).
   윈도우가 마이크를 되울리는 소리(svchost)와 아래 이름의 마이크, 믹서 프로그램은 뺀다. 그래서 내 목소리가 공유 소리에 섞이지 않는다 */
const NOSOUND = '^(svchost|audiodg|explorer|Hwangscode|obs(32|64)?|voicemeeter.*|VBCABLE.*|NVIDIA Broadcast.*|NVIDIA RTX Voice.*|SteelSeries.*|WaveLink.*|GoXLR.*|Rtk.*|RAVCpl64|Nahimic.*|Razer.*|lghub.*|iCUE.*|Voicemod.*|krisp.*|AudioRelay.*)$';
const LISTEN = `$ErrorActionPreference='Stop'
Add-Type -TypeDefinition 'using System;using System.Collections.Generic;using System.Linq;using System.Runtime.InteropServices;using System.Text.RegularExpressions;
public class HwSnd{
[ComImport,Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]class Mm{}
[ComImport,Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]interface IEn{[PreserveSig]int All(int f,int m,out ICo c);}
[ComImport,Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]interface ICo{[PreserveSig]int Count(out uint n);[PreserveSig]int Item(uint i,out IDe d);}
[ComImport,Guid("D666063F-1587-4E43-81F1-B948E807363F"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]interface IDe{[PreserveSig]int Activate(ref Guid g,int c,IntPtr p,[MarshalAs(UnmanagedType.IUnknown)]out object o);}
[ComImport,Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]interface IMa{void a();void b();[PreserveSig]int Sessions(out ISe e);}
[ComImport,Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]interface ISe{[PreserveSig]int Count(out int n);[PreserveSig]int Get(int i,[MarshalAs(UnmanagedType.IUnknown)]out object s);}
[ComImport,Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]interface ISc{void a();void b();void c();void d();void e();void f();void g();void h();void i();void j();void k();[PreserveSig]int Pid(out uint p);[PreserveSig]int IsSystem();}
[StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]struct Pe{public uint size,use,pid;public IntPtr heap;public uint mod,threads,parent;public int pri;public uint flags;[MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)]public string exe;}
[DllImport("kernel32.dll")]static extern IntPtr CreateToolhelp32Snapshot(uint f,uint p);
[DllImport("kernel32.dll",CharSet=CharSet.Unicode)]static extern bool Process32FirstW(IntPtr h,ref Pe e);
[DllImport("kernel32.dll",CharSet=CharSet.Unicode)]static extern bool Process32NextW(IntPtr h,ref Pe e);
[DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr h);
static HashSet<uint> seen=new HashSet<uint>();
public static string List(string no,uint own){
var par=new Dictionary<uint,uint>();var name=new Dictionary<uint,string>();
var h=CreateToolhelp32Snapshot(2,0);var pe=new Pe();pe.size=(uint)Marshal.SizeOf(typeof(Pe));
for(bool ok=Process32FirstW(h,ref pe);ok;ok=Process32NextW(h,ref pe)){par[pe.pid]=pe.parent;name[pe.pid]=Regex.Replace(pe.exe,"[.]exe$","",RegexOptions.IgnoreCase);}
CloseHandle(h);if(!par.ContainsKey(own))return null;
ICo co;var en=(IEn)new Mm();
if(en.All(0,1,out co)==0){uint n;co.Count(out n);for(uint i=0;i<n;i++)try{IDe d;co.Item(i,out d);object o;var g=typeof(IMa).GUID;if(d.Activate(ref g,23,IntPtr.Zero,out o)!=0)continue;ISe se;if(((IMa)o).Sessions(out se)!=0)continue;int k;se.Count(out k);for(int j=0;j<k;j++){object x;if(se.Get(j,out x)!=0)continue;var c=(ISc)x;uint p;c.Pid(out p);if(p!=0&&c.IsSystem()!=0)seen.Add(p);}}catch(Exception){}}
seen.RemoveWhere(p=>!par.ContainsKey(p));
Func<uint,List<uint>> up=p=>{var l=new List<uint>();uint q;while(par.TryGetValue(p,out q)&&q!=0&&l.Count<40&&!l.Contains(q)){l.Add(q);p=q;}return l;};
var bad=seen.Where(p=>Regex.IsMatch(name[p],no,RegexOptions.IgnoreCase)||up(p).Contains(own)).ToList();bad.Add(own);
var block=new HashSet<uint>(bad.Concat(bad.SelectMany(up)));
var good=seen.Where(p=>!block.Contains(p)).ToList();
var r=good.Where(p=>!up(p).Any(q=>good.Contains(q))).OrderBy(p=>p).Select(p=>p.ToString()).ToArray();
GC.Collect();return "="+string.Join(",",r);}}' -ReferencedAssemblies System.Core
$last=''
while($true){ $x=[HwSnd]::List('${NOSOUND}',${process.pid}); if($null -eq $x){ break }; if($x -ne $last){ $last=$x; [Console]::Out.WriteLine($x); [Console]::Out.Flush() }; Start-Sleep -Milliseconds 1200 }`;
let listener = null;
function stopSounds() { if (listener) { const p = listener; listener = null; sounds = new Set(); p.kill(); } }
function startSounds() {
  stopSounds();
  if (process.platform !== 'win32' || build < 22000) return false;
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((done) => {
    const p = listener = spawn(exe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(LISTEN, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const fail = () => { if (listener === p) stopSounds(); done(false); }, t = setTimeout(fail, 9000);
    let buf = '';
    p.on('error', fail); p.on('exit', fail);
    p.stdout.on('data', (d) => {
      const rows = (buf += d).split(/\r?\n/); buf = rows.pop();
      for (const r of rows) if (r[0] === '=' && listener === p) {
        clearTimeout(t);
        const list = r.slice(1).split(',').filter(Boolean).map(Number); sounds = new Set(list);
        if (win) win.webContents.send('sounds', list);
        done(true);
      }
    });
  });
}
const fromApp = (e) => !!e.senderFrame && e.senderFrame.url.split(/[?#]/)[0] === PAGE_URL;

function createWindow() {
  const a = screen.getPrimaryDisplay().workAreaSize; // 작은 모니터에서는 화면의 95% 까지만
  win = new BrowserWindow({
    width: Math.min(1762, Math.round(a.width * 0.95)), height: Math.min(979, Math.round(a.height * 0.95)), minWidth: 820, minHeight: 540,
    backgroundColor: '#070909', title: '황스코드', autoHideMenuBar: true, show: !process.argv.includes('--hidden'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  Menu.setApplicationMenu(null);
  win.loadURL(PAGE_URL);
  win.webContents.on('will-navigate', (e) => { if (e.url.split(/[?#]/)[0] !== PAGE_URL) e.preventDefault(); }); // 서버에서 나갈 때 앱 화면을 새로 여는 것만 허용
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (frameName === 'pip' && url === 'about:blank') return { action: 'allow', overrideBrowserWindowOptions: {
      frame: false, show: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, resizable: false, thickFrame: false, maximizable: false, minimizable: false, fullscreenable: false,
      minWidth: 240, minHeight: 135, backgroundColor: '#000000', title: '황스코드 PIP', ...pipBounds(),
      webPreferences: { backgroundThrottling: false } } };
    if (frameName === 'overlay' && url === 'about:blank') return { action: 'allow', overrideBrowserWindowOptions: {
      frame: false, transparent: true, show: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, resizable: false, hasShadow: false,
      title: '황스코드 말하는 사람', ...overBounds(), webPreferences: { backgroundThrottling: false } } };
    if (/^alert\d+$/.test(frameName) && url === 'about:blank') { // 채팅 알림: 주 모니터 왼쪽 위
      const a = screen.getPrimaryDisplay().bounds;
      return { action: 'allow', overrideBrowserWindowOptions: {
        frame: false, transparent: true, show: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, resizable: false, hasShadow: false,
        title: '황스코드 알림', x: a.x + 16, y: a.y + 16, width: 420, height: 460, webPreferences: { backgroundThrottling: false } } };
    }
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', (w, d) => { if (d.frameName === 'pip') setupPip(w); if (d.frameName === 'overlay' || /^alert\d+$/.test(d.frameName)) setupOverlay(w); if (/^alert\d+$/.test(d.frameName)) alertWin = w; });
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
  const a = screen.getPrimaryDisplay().bounds, width = 210, height = 640, gap = 16;
  return { width, height, x: overAt[1] === 'r' ? a.x + a.width - width - gap : a.x + gap, y: overAt[0] === 'b' ? a.y + a.height - height - gap : a.y + gap };
}
/* 알림 창에서 빈 곳은 클릭이 뒤의 게임으로 통과한다. 알림이 떠 있는 동안만 마우스 위치를 보고, 알림 위에 있을 때만 클릭을 받는다 */
let alertWin = null, alertTimer = null, alertIn = false;
function watchAlert(on) {
  clearInterval(alertTimer); alertTimer = null; alertIn = false;
  const w = alertWin && !alertWin.isDestroyed() ? alertWin : null;
  if (w) w.setIgnoreMouseEvents(true);
  if (!on || !w) return;
  alertTimer = setInterval(() => {
    if (w.isDestroyed() || !win) return watchAlert(false);
    const p = screen.getCursorScreenPoint(), b = w.getBounds(), x = p.x - b.x, y = p.y - b.y, inside = x >= 0 && y >= 0 && x < b.width && y < b.height;
    if (inside || alertIn) win.webContents.send('alert-at', inside ? x : -1, inside ? y : -1);
    alertIn = inside;
  }, 50);
}
ipcMain.on('alert-live', (e, on) => { if (fromApp(e)) watchAlert(!!on); });
ipcMain.on('alert-hit', (e, on) => { if (fromApp(e) && alertTimer && !alertWin.isDestroyed()) alertWin.setIgnoreMouseEvents(!on); });
ipcMain.on('show-win', (e) => { if (fromApp(e)) showWin(); });
function setupOverlay(w) {
  w.setAlwaysOnTop(true, 'screen-saver'); w.setContentProtection(true); w.setIgnoreMouseEvents(true);
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.showInactive();
}

/* ---------- PIP: 다른 창 위에 뜨는 작은 창. 게임에는 손대지 않는 일반 창이다 ---------- */
let pip = null, pipOpt = { corner: 'tr', size: '480', op: 100, bounds: null }, aspect = 16 / 9;
let locked = false, placed = false, before = null, dragAt = null; // placed: 직접 옮기거나 크기를 바꿨다, before: 전체화면이 되기 전 자리
const tell = (type, v) => { if (win) win.webContents.send('pip', type, v); };
function pipBounds() {
  const b = pipOpt.bounds;
  const a = screen.getPrimaryDisplay().bounds, gap = 16, c = pipOpt.corner;
  const width = pipOpt.size === 'free' && b ? b.width : Number(pipOpt.size) || 480, height = Math.round(width / aspect);
  return { width, height, x: c[1] === 'l' ? a.x + gap : a.x + a.width - width - gap, y: c[0] === 'b' ? a.y + a.height - height - gap : a.y + gap };
}
function setLock(on) { // 고정하면 클릭이 뒤의 게임으로 통과한다
  if (!pip || before) return;
  locked = on; pip.setIgnoreMouseEvents(on);
  if (!pip.isVisible()) { pip.showInactive(); tell('visible', true); }
  tell('lock', on);
}
function setPipFull(on) {
  if (!pip || on === !!before) return;
  if (on) {
    before = pip.getBounds();
    pip.setOpacity(1); pip.setAlwaysOnTop(false); // Alt+Tab 으로 다른 창에 갈 수 있게
    pip.setFocusable(true); pip.setSkipTaskbar(false);
    pip.setBounds(screen.getDisplayMatching(before).bounds); pip.focus();
  } else {
    const b = before; before = null;
    pip.setFocusable(false); pip.setSkipTaskbar(true);
    pip.setAlwaysOnTop(true, 'screen-saver'); pip.setOpacity(pipOpt.op / 100);
    pip.setBounds({ ...b, height: Math.round(b.width / aspect) });
  }
  tell('full', on);
}
// 설정이나 영상 비율이 바뀌었을 때. 직접 옮긴 뒤에는 그 자리를 지킨다
function placePip() {
  if (before || !pip) return;
  if (!placed) return pip.setBounds(pipBounds());
  const b = pip.getBounds(), a = screen.getDisplayMatching(b).workArea, { width, height } = pipBounds();
  pip.setBounds({ width, height, x: Math.max(a.x, Math.min(b.x, a.x + a.width - width)), y: Math.max(a.y, Math.min(b.y, a.y + a.height - height)) });
}
function setupPip(w) {
  pip = w;
  w.setAlwaysOnTop(true, 'screen-saver');
  w.setContentProtection(true); // 내 화면공유에 PIP 가 찍히지 않게
  w.setOpacity(pipOpt.op / 100);
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  locked = placed = false; before = null;
  w.setBounds(pipBounds()); w.showInactive();
  const okP = globalShortcut.register('Control+Shift+P', () => { if (!pip) return; setPipFull(false); const v = !pip.isVisible(); v ? pip.showInactive() : pip.hide(); tell('visible', v); });
  const okL = globalShortcut.register('Control+Shift+L', () => setLock(!locked));
  if (!okP || !okL) console.warn('PIP 단축키를 다른 프로그램이 쓰고 있습니다');
  w.on('closed', () => { if (pip === w) { pip = before = null; globalShortcut.unregister('Control+Shift+P'); globalShortcut.unregister('Control+Shift+L'); } });
}
function readOpt(o) {
  const n = (v, lo, hi) => Math.min(hi, Math.max(lo, Math.round(Number(v)) || 0));
  pipOpt = {
    corner: ['tr', 'tl', 'br', 'bl'].includes(o.corner) ? o.corner : 'tr',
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
  ipcMain.on('in-call', (e, on) => { if (fromApp(e)) boostCall(!!on); });
  ipcMain.handle('pip-prepare', (e, o) => { if (fromApp(e)) readOpt(o); });
  ipcMain.on('pip-set', (e, o) => {
    if (!fromApp(e)) return;
    const { corner, size } = pipOpt; readOpt(o);
    if (!pip) return;
    if (!before) pip.setOpacity(pipOpt.op / 100);
    if (corner !== pipOpt.corner) placed = false; // 위치를 새로 고르면 그 자리로 간다
    if (corner !== pipOpt.corner || size !== pipOpt.size) placePip();
  });
  ipcMain.on('pip-drag', (e, phase, edge) => { // 잡은 곳이 커서를 그대로 따라오게 진짜 커서 위치로 계산한다
    if (!fromApp(e) || !pip || before) return;
    const c = screen.getCursorScreenPoint();
    if (phase === 'start') { dragAt = { c, b: pip.getBounds(), edge: /^[ns]?[we]?$/.test(edge) ? edge : '' }; return; }
    if (!dragAt) return;
    const { b, edge: g } = dragAt, dx = c.x - dragAt.c.x, dy = c.y - dragAt.c.y;
    placed = true;
    if (!g) pip.setBounds({ ...b, x: b.x + dx, y: b.y + dy });
    else { // 영상 비율을 지키며 잡은 쪽 반대편은 그대로 둔다
      const byX = g.includes('e') ? dx : g.includes('w') ? -dx : 0, byY = (g[0] === 's' ? dy : g[0] === 'n' ? -dy : 0) * aspect;
      const width = Math.round(Math.max(240, Math.min(screen.getDisplayMatching(b).bounds.width, b.width + (Math.abs(byX) > Math.abs(byY) ? byX : byY)))), height = Math.round(width / aspect);
      pip.setBounds({ width, height, x: g.includes('w') ? b.x + b.width - width : b.x, y: g[0] === 'n' ? b.y + b.height - height : b.y });
      if (phase === 'end') { pipOpt.bounds = pip.getBounds(); pipOpt.size = 'free'; tell('bounds', pipOpt.bounds); }
    }
    if (phase === 'end') dragAt = null;
  });
  ipcMain.on('pip-full', (e, on) => { if (fromApp(e)) setPipFull(!!on); });
  ipcMain.on('pip-aspect', (e, a) => {
    if (!fromApp(e) || !(a > 0.2 && a < 6) || Math.abs(a - aspect) < 0.01) return;
    aspect = a; placePip();
  });
  ipcMain.handle('pick', (e, id, audio) => {
    if (!fromApp(e) || !sources.has(id)) return false;
    picked = { video: sources.get(id), audio: audio ? 'loopback' : null };
    return true;
  });
  ipcMain.handle('sounds', (e, on) => { if (!fromApp(e)) return false; if (on) return startSounds(); stopSounds(); return true; });
  // 프로그램 하나의 소리 잡기. 영상은 필요 없어 앱 화면을 대신 주고 바로 끈다. 버튼을 누른 것으로 쳐야 허락되므로 여기서 부른다
  ipcMain.handle('grab', (e, pid) => {
    if (!fromApp(e) || !sounds.has(pid)) return false;
    picked = { video: e.senderFrame, audio: 'applicationLoopback:' + pid };
    return e.sender.executeJavaScript(`grabApp(${pid})`, true);
  });
  ses.setDisplayMediaRequestHandler((req, cb) => {
    const p = picked; picked = null;
    if (!p) { try { cb({}); } catch {} return; }
    // 화면 쪽에서 restrictOwnAudio 를 요청하므로 Windows 11 에서는 황스코드 자신의 소리가 빠진다
    cb(p.audio && process.platform === 'win32' ? { video: p.video, audio: p.audio } : { video: p.video });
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
  let next = '', pct = null; // 받는 중인 버전과 진행률. 왼쪽 아래 업데이트 칸에 보여 준다
  const tellPct = () => { if (win) win.webContents.send('update-progress', next, pct); };
  up.on('update-available', (i) => { next = i.version; pct ??= 0; tellPct(); });
  up.on('download-progress', (p) => { const n = Math.max(0, Math.min(100, Math.floor(p.percent) || 0)); if (n !== pct) { pct = n; tellPct(); } });
  up.on('error', (e) => { pct = null; console.warn('업데이트 확인 실패', e.message); if (win) win.webContents.send('update-error'); });
  up.on('update-downloaded', (i) => { pct = null; upReady = i.version; if (win) win.webContents.send('update', i.version); });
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
ipcMain.on('build', (e) => { e.returnValue = build; });
app.on('second-instance', showWin);
app.on('will-quit', () => { globalShortcut.unregisterAll(); stopSounds(); });
app.on('window-all-closed', () => app.quit());
